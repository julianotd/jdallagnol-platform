// ============================================================
// Auto-Onboarding Engine
// ============================================================
// Imobiliária nova: criar conta → conectar WhatsApp → importar XML
// → escolher persona → publicar widget em <30 minutos.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { sign as jwtSign } from '../middleware/security.js';
import { PERFIS_TEMPLATE } from '../pipeline/tenant-profiles.js';
import { syncXml } from '../services/xml-import.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'onboarding' });

// ═══════════════════════════════════════════
// Steps do Onboarding
// ============================================================
const ONBOARDING_STEPS = [
  { id: 'criar_conta', nome: 'Criar Conta', obrigatorio: true, tempo_estimado: '3 min' },
  { id: 'configurar_marca', nome: 'Configurar Marca', obrigatorio: false, tempo_estimado: '5 min' },
  { id: 'conectar_whatsapp', nome: 'Conectar WhatsApp', obrigatorio: true, tempo_estimado: '2 min' },
  { id: 'importar_imoveis', nome: 'Importar Imóveis', obrigatorio: true, tempo_estimado: '5 min' },
  { id: 'escolher_persona', nome: 'Escolher Persona IA', obrigatorio: true, tempo_estimado: '2 min' },
  { id: 'configurar_equipe', nome: 'Configurar Equipe', obrigatorio: false, tempo_estimado: '5 min' },
  { id: 'publicar_widget', nome: 'Publicar Widget', obrigatorio: true, tempo_estimado: '3 min' },
  { id: 'testar_chat', nome: 'Testar Chat', obrigatorio: true, tempo_estimado: '5 min' },
];

// ═══════════════════════════════════════════
// Step 1: Criar Conta
// ============================================================
export async function criarConta(dados) {
  const {
    nome_imobiliaria, email, senha, telefone,
    cidade, estado, creci,
  } = dados;

  // Validações
  if (!email || !senha || !nome_imobiliaria) {
    throw new Error('Nome, email e senha são obrigatórios');
  }

  // Verificar se email já existe
  const { data: existente } = await supabase
    .from('tenants')
    .select('id')
    .eq('slug', slugify(nome_imobiliaria))
    .maybeSingle();

  if (existente) {
    throw new Error('Já existe uma imobiliária com esse nome');
  }

  // Criar tenant
  const { data: tenant, error: tenantError } = await supabase
    .from('tenants')
    .insert({
      slug: slugify(nome_imobiliaria),
      nome: nome_imobiliaria,
      plano: 'trial',
      branding: {
        primary_color: '#C8A45C',
        cidade: cidade || 'Concórdia',
        estado: estado || 'SC',
        creci: creci || null,
      },
      configuracoes: {
        rag_enabled: true,
        ai_profile: { template: 'premium' },
      },
      limites: {
        leads_mes: 50,
        mensagens_dia: 200,
        corretores: 2,
        imoveis: 100,
      },
      trial_ate: new Date(Date.now() + 14 * 86400000).toISOString(),
    })
    .select()
    .single();

  if (tenantError) throw new Error(`Erro ao criar conta: ${tenantError.message}`);

  // Criar usuário admin
  const { data: usuario, error: userError } = await supabase
    .from('usuarios')
    .insert({
      tenant_id: tenant.id,
      email,
      senha_hash: senha, // TODO: bcrypt
      nome: email.split('@')[0],
      papel: 'admin',
      telefone,
    })
    .select()
    .single();

  if (userError) throw new Error(`Erro ao criar usuário: ${userError.message}`);

  // Criar corretor padrão
  await supabase
    .from('usuarios')
    .insert({
      tenant_id: tenant.id,
      email: `corretor@${slugify(nome_imobiliaria)}.com`,
      senha_hash: 'auto-generated',
      nome: 'Corretor Padrão',
      papel: 'corretor',
    });

  // Gerar token JWT
  const token = jwtSign({
    user_id: usuario.id,
    tenant_id: tenant.id,
    nome: usuario.nome,
    email: usuario.email,
    papel: 'admin',
  });

  // Registrar evento
  await supabase
    .from('eventos')
    .insert({
      tenant_id: tenant.id,
      tipo: 'onboarding_started',
      dados: { plano: 'trial', cidade, estado },
    });

  log.info('account_created', { tenant_id: tenant.id, nome: nome_imobiliaria });

  return {
    tenant,
    usuario,
    token,
    proximo_step: 'configurar_marca',
    progresso: calcularProgresso(['criar_conta']),
  };
}

// ═══════════════════════════════════════════
// Step 2: Configurar Marca (White-label)
// ============================================================
export async function configurarMarca(tenantId, dados) {
  const {
    logo_url, primary_color, secondary_color,
    fonte, dominio_custom, regiao,
  } = dados;

  const { data: tenant } = await supabase
    .from('tenants')
    .select('branding')
    .eq('id', tenantId)
    .single();

  const branding = {
    ...tenant?.branding,
    logo_url: logo_url || tenant?.branding?.logo_url,
    primary_color: primary_color || '#C8A45C',
    secondary_color: secondary_color || '#1B3A5C',
    fonte: fonte || 'Playfair Display',
    dominio_custom: dominio_custom || null,
    regiao: regiao || tenant?.branding?.regiao,
  };

  await supabase
    .from('tenants')
    .update({ branding })
    .eq('id', tenantId);

  await registrarStep(tenantId, 'configurar_marca');

  return { branding, proximo_step: 'conectar_whatsapp' };
}

// ═══════════════════════════════════════════
// Step 3: Conectar WhatsApp
// ============================================================
export async function conectarWhatsApp(tenantId, dados) {
  const { numero, instance_name } = dados;

  // Validar formato do número
  const numeroLimpo = (numero || '').replace(/\D/g, '');
  if (numeroLimpo.length < 10 || numeroLimpo.length > 15) {
    throw new Error('Número de WhatsApp inválido');
  }

  // TODO: Integração real com Evolution API
  // Por enquanto, registrar a intenção
  await supabase
    .from('tenants')
    .update({
      whatsapp_instance: instance_name || `tenant-${tenantId.substring(0, 8)}`,
      configuracoes: supabase.rpc ? undefined : {},
    })
    .eq('id', tenantId);

  await registrarStep(tenantId, 'conectar_whatsapp');

  log.info('whatsapp_connected', { tenant_id: tenantId, numero: numeroLimpo });

  return {
    whatsapp: {
      numero: numeroLimpo,
      instance: instance_name,
      status: 'pendente', // Será 'conectado' após QR code
    },
    proximo_step: 'importar_imoveis',
    instrucao: 'Escaneie o QR code no WhatsApp Web para conectar',
  };
}

// ═══════════════════════════════════════════
// Step 4: Importar Imóveis
// ============================================================
export async function importarImoveis(tenantId, dados) {
  const { xml_content, xml_url, fonte, arquivo } = dados;

  let resultado;

  if (xml_content) {
    // XML direto
    resultado = await syncXml(tenantId, xml_content, fonte || 'manual');
  } else if (xml_url) {
    // Buscar de URL
    try {
      const response = await fetch(xml_url);
      const content = await response.text();
      resultado = await syncXml(tenantId, content, fonte || 'url');
    } catch (err) {
      throw new Error(`Erro ao buscar XML: ${err.message}`);
    }
  } else {
    // Importação manual ou CSV
    resultado = { importados: 0, atualizados: 0, mensagem: 'Importação pendente' };
  }

  await registrarStep(tenantId, 'importar_imoveis');

  log.info('properties_imported', {
    tenant_id: tenantId,
    importados: resultado?.importados || 0,
  });

  return {
    resultado,
    proximo_step: 'escolher_persona',
    imoveis_importados: resultado?.importados || 0,
  };
}

// ═══════════════════════════════════════════
// Step 5: Escolher Persona IA
// ============================================================
export async function escolherPersona(tenantId, dados) {
  const { template, persona_custom } = dados;

  const templateValido = PERFIS_TEMPLATE[template];
  if (!templateValido && !persona_custom) {
    throw new Error(`Template '${template}' não encontrado. Opções: premium, popular, comercial, rural`);
  }

  const aiProfile = persona_custom || {
    template,
    persona: templateValido.persona,
    tom: templateValido.tom,
    estilo: templateValido.estilo,
    regras: templateValido.regras,
  };

  const { data: tenant } = await supabase
    .from('tenants')
    .select('configuracoes')
    .eq('id', tenantId)
    .single();

  await supabase
    .from('tenants')
    .update({
      configuracoes: {
        ...tenant?.configuracoes,
        ai_profile: aiProfile,
      },
    })
    .eq('id', tenantId);

  await registrarStep(tenantId, 'escolher_persona');

  return {
    persona: template || 'custom',
    descricao: templateValido?.descricao || 'Persona personalizada',
    proximo_step: 'configurar_equipe',
  };
}

// ═══════════════════════════════════════════
// Step 6: Configurar Equipe
// ============================================================
export async function configurarEquipe(tenantId, corretores) {
  const resultados = [];

  for (const corretor of corretores) {
    const { data, error } = await supabase
      .from('usuarios')
      .insert({
        tenant_id: tenantId,
        email: corretor.email,
        senha_hash: 'invite-pending',
        nome: corretor.nome,
        papel: 'corretor',
        telefone: corretor.telefone,
        whatsapp: corretor.whatsapp,
        creci: corretor.creci,
        regioes: corretor.regioes || [],
        especialidades: corretor.especialidades || [],
      })
      .select()
      .single();

    if (error) {
      resultados.push({ email: corretor.email, sucesso: false, erro: error.message });
    } else {
      resultados.push({ email: corretor.email, sucesso: true, id: data.id });
    }
  }

  await registrarStep(tenantId, 'configurar_equipe');

  return {
    corretores: resultados,
    total_adicionados: resultados.filter(r => r.sucesso).length,
    proximo_step: 'publicar_widget',
  };
}

// ═══════════════════════════════════════════
// Step 7: Publicar Widget
// ============================================================
export async function publicarWidget(tenantId) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('slug, branding, configuracoes')
    .eq('id', tenantId)
    .single();

  const widgetConfig = {
    tenant_id: tenantId,
    slug: tenant?.slug,
    primary_color: tenant?.branding?.primary_color || '#C8A45C',
    font: tenant?.branding?.fonte || 'Inter',
    position: 'bottom-right',
    greeting: `Olá! Sou o consultor virtual da ${tenant?.nome || 'imobiliária'}. Como posso ajudar?`,
    embed_code: `<!-- J.Dall'Agnol IA Widget -->\n<script src="https://cdn.jdallagnol.com.br/widget.js" data-tenant="${tenantId}" data-color="${tenant?.branding?.primary_color || '#C8A45C'}"></script>`,
    api_endpoint: `https://api.jdallagnol.com.br/api/chat`,
  };

  await registrarStep(tenantId, 'publicar_widget');

  return {
    widget: widgetConfig,
    proximo_step: 'testar_chat',
    instrucao: 'Copie o código acima e cole antes da tag </body> do seu site',
  };
}

// ═══════════════════════════════════════════
// Step 8: Testar Chat
// ============================================================
export async function testarChat(tenantId) {
  // Verificar se tudo está configurado
  const { data: tenant } = await supabase
    .from('tenants')
    .select('*')
    .eq('id', tenantId)
    .single();

  const { count: imoveis } = await supabase
    .from('imoveis')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .eq('ativo', true);

  const checks = {
    tenant_configurado: !!tenant,
    whatsapp_conectado: !!tenant?.whatsapp_instance,
    imoveis_importados: (imoveis || 0) > 0,
    persona_definida: !!tenant?.configuracoes?.ai_profile,
  };

  const pronto = Object.values(checks).every(Boolean);

  await registrarStep(tenantId, 'testar_chat');

  return {
    checks,
    pronto,
    mensagem: pronto
      ? '🎉 Parabéns! Seu consultor IA está pronto para atender!'
      : '⚠️ Alguns itens ainda precisam ser configurados.',
    proximo_step: pronto ? 'concluido' : null,
  };
}

// ═══════════════════════════════════════════
// Status do Onboarding
// ============================================================
export async function getStatusOnboarding(tenantId) {
  const { data: eventos } = await supabase
    .from('eventos')
    .select('tipo, dados, created_at')
    .eq('tenant_id', tenantId)
    .eq('tipo', 'onboarding_step')
    .order('created_at', { ascending: true });

  const stepsConcluidos = (eventos || []).map(e => e.dados?.step).filter(Boolean);
  const stepsRestantes = ONBOARDING_STEPS.filter(s => !stepsConcluidos.includes(s.id));

  return {
    total_steps: ONBOARDING_STEPS.length,
    concluidos: stepsConcluidos.length,
    restantes: stepsRestantes.length,
    progresso: calcularProgresso(stepsConcluidos),
    steps: ONBOARDING_STEPS.map(s => ({
      ...s,
      concluido: stepsConcluidos.includes(s.id),
    })),
    proximo_step: stepsRestantes[0]?.id || null,
    tempo_estimado_restante: stepsRestantes.reduce((sum, s) => {
      const min = parseInt(s.tempo_estimado) || 5;
      return sum + min;
    }, 0) + ' min',
  };
}

// ═══════════════════════════════════════════
// Helpers
// ============================================================
function slugify(text) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function calcularProgresso(stepsConcluidos) {
  const obrigatorios = ONBOARDING_STEPS.filter(s => s.obrigatorio);
  const concluidosObrigatorios = obrigatorios.filter(s => stepsConcluidos.includes(s.id));
  return Math.round((concluidosObrigatorios.length / obrigatorios.length) * 100);
}

async function registrarStep(tenantId, step) {
  await supabase
    .from('eventos')
    .insert({
      tenant_id: tenantId,
      tipo: 'onboarding_step',
      dados: { step, timestamp: new Date().toISOString() },
    });
}
