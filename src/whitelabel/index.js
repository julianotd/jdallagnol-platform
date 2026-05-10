// ============================================================
// White-Label Engine
// ============================================================
// Cada tenant: logo, cores, domínio, persona, voz, mensagens.
// Isso aumenta MUITO retenção.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'whitelabel' });

// ═══════════════════════════════════════════
// Configuração Completa do Tenant
// ============================================================
export async function getConfigCompleta(tenantId) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('*')
    .eq('id', tenantId)
    .single();

  if (!tenant) throw new Error('Tenant não encontrado');

  const { data: usuarios } = await supabase
    .from('usuarios')
    .select('id, nome, papel, foto_url')
    .eq('tenant_id', tenantId)
    .eq('ativo', true);

  return {
    // Identidade
    id: tenant.id,
    slug: tenant.slug,
    nome: tenant.nome,
    plano: tenant.plano,

    // Branding
    branding: {
      logo_url: tenant.branding?.logo_url || null,
      favicon_url: tenant.branding?.favicon_url || null,
      primary_color: tenant.branding?.primary_color || '#C8A45C',
      secondary_color: tenant.branding?.secondary_color || '#1B3A5C',
      accent_color: tenant.branding?.accent_color || '#E8C878',
      font_heading: tenant.branding?.font_heading || 'Playfair Display',
      font_body: tenant.branding?.font_body || 'Inter',
      hero_image: tenant.branding?.hero_image || null,
      hero_video: tenant.branding?.hero_video || null,
    },

    // Domínio
    dominio: {
      custom: tenant.dominio_custom || null,
      ssl: !!tenant.dominio_custom,
      url: tenant.dominio_custom
        ? `https://${tenant.dominio_custom}`
        : `https://${tenant.slug}.jdallagnol.com.br`,
    },

    // Persona IA
    persona: tenant.configuracoes?.ai_profile || {
      template: 'premium',
      tom: 'elegante',
      estilo: 'consultivo',
    },

    // Mensagens customizáveis
    mensagens: tenant.configuracoes?.mensagens || {
      boas_vindas: `Olá! Sou o consultor virtual da ${tenant.nome}. Como posso ajudar?`,
      offline: 'No momento estamos fora do horário de atendimento. Deixe sua mensagem!',
      follow_up: 'Encontrei novidades que podem te interessar!',
      pos_visita: 'Como foi a visita? Posso ajudar com mais opções?',
    },

    // Horário de atendimento
    horario: tenant.configuracoes?.horario || {
      segunda: { inicio: '08:00', fim: '18:00' },
      terca: { inicio: '08:00', fim: '18:00' },
      quarta: { inicio: '08:00', fim: '18:00' },
      quinta: { inicio: '08:00', fim: '18:00' },
      sexta: { inicio: '08:00', fim: '18:00' },
      sabado: { inicio: '08:00', fim: '12:00' },
      domingo: null,
    },

    // Widget
    widget: {
      position: tenant.branding?.widget_position || 'bottom-right',
      tamanho: tenant.branding?.widget_tamanho || 'normal',
      avatar_url: tenant.branding?.widget_avatar || null,
      greeting_delay: tenant.branding?.greeting_delay || 3000,
      exit_intent: tenant.branding?.exit_intent !== false,
    },

    // SEO
    seo: {
      titulo: `${tenant.nome} — Imóveis`,
      descricao: `Encontre o imóvel perfeito com a ${tenant.nome}. Consultoria inteligente com IA.`,
      keywords: `imóveis, ${tenant.branding?.cidade || ''}, ${tenant.branding?.estado || ''}, comprar, alugar`,
      og_image: tenant.branding?.og_image || tenant.branding?.hero_image,
    },

    // Integrações
    integracoes: {
      whatsapp: !!tenant.whatsapp_instance,
      google_calendar: !!tenant.configuracoes?.google_calendar,
      email: !!tenant.configuracoes?.email_smtp,
    },

    // Equipe
    equipe: (usuarios || []).map(u => ({
      id: u.id,
      nome: u.nome,
      papel: u.papel,
      foto: u.foto_url,
    })),

    // Limites
    limites: tenant.limites,
  };
}

// ═══════════════════════════════════════════
// Atualizar Branding
// ============================================================
export async function atualizarBranding(tenantId, updates) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('branding')
    .eq('id', tenantId)
    .single();

  const branding = { ...tenant?.branding, ...updates };

  await supabase
    .from('tenants')
    .update({ branding })
    .eq('id', tenantId);

  log.info('branding_updated', { tenant_id: tenantId, campos: Object.keys(updates) });

  return branding;
}

// ═══════════════════════════════════════════
// Atualizar Mensagens
// ============================================================
export async function atualizarMensagens(tenantId, mensagens) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('configuracoes')
    .eq('id', tenantId)
    .single();

  const configuracoes = {
    ...tenant?.configuracoes,
    mensagens: { ...tenant?.configuracoes?.mensagens, ...mensagens },
  };

  await supabase
    .from('tenants')
    .update({ configuracoes })
    .eq('id', tenantId);

  return configuracoes.mensagens;
}

// ═══════════════════════════════════════════
// Atualizar Persona IA
// ============================================================
export async function atualizarPersona(tenantId, persona) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('configuracoes')
    .eq('id', tenantId)
    .single();

  const configuracoes = {
    ...tenant?.configuracoes,
    ai_profile: { ...tenant?.configuracoes?.ai_profile, ...persona },
  };

  await supabase
    .from('tenants')
    .update({ configuracoes })
    .eq('id', tenantId);

  log.info('persona_updated', { tenant_id: tenantId });

  return configuracoes.ai_profile;
}

// ═══════════════════════════════════════════
// Atualizar Horário
// ============================================================
export async function atualizarHorario(tenantId, horario) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('configuracoes')
    .eq('id', tenantId)
    .single();

  const configuracoes = {
    ...tenant?.configuracoes,
    horario,
  };

  await supabase
    .from('tenants')
    .update({ configuracoes })
    .eq('id', tenantId);

  return horario;
}

// ═══════════════════════════════════════════
// Verificar Dentro do Horário
// ============================================================
export async function dentroDoHorario(tenantId) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('configuracoes')
    .eq('id', tenantId)
    .single();

  const horario = tenant?.configuracoes?.horario;
  if (!horario) return true; // Sem horário definido = sempre ativo

  const agora = new Date();
  const dias = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
  const diaAtual = dias[agora.getDay()];
  const horaAtual = `${String(agora.getHours()).padStart(2, '0')}:${String(agora.getMinutes()).padStart(2, '0')}`;

  const configDia = horario[diaAtual];
  if (!configDia) return false; // Dia não configurado = fechado

  return horaAtual >= configDia.inicio && horaAtual <= configDia.fim;
}

// ═══════════════════════════════════════════
// Gerar CSS Customizado (para widget)
// ============================================================
export async function gerarCSSCustomizado(tenantId) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('branding')
    .eq('id', tenantId)
    .single();

  const b = tenant?.branding || {};

  return `
:root {
  --jd-primary: ${b.primary_color || '#C8A45C'};
  --jd-secondary: ${b.secondary_color || '#1B3A5C'};
  --jd-accent: ${b.accent_color || '#E8C878'};
  --jd-font-heading: '${b.font_heading || 'Playfair Display'}', serif;
  --jd-font-body: '${b.font_body || 'Inter'}', sans-serif;
  --jd-radius: 12px;
  --jd-shadow: 0 4px 24px rgba(0,0,0,.12);
}

.jd-chat-widget {
  font-family: var(--jd-font-body);
  --chat-bg: #111318;
  --chat-surface: #1A1D24;
  --chat-text: #F3F4F6;
  --chat-primary: var(--jd-primary);
  --chat-border: rgba(255,255,255,.08);
}

.jd-chat-header {
  background: linear-gradient(135deg, var(--jd-secondary), ${darken(b.secondary_color || '#1B3A5C', 20)});
  border-bottom: 1px solid var(--chat-border);
}

.jd-chat-avatar {
  background: linear-gradient(135deg, var(--jd-primary), var(--jd-accent));
  color: var(--jd-secondary);
  font-family: var(--jd-font-heading);
}

.jd-msg-bot {
  background: var(--chat-surface);
  color: var(--chat-text);
}

.jd-msg-user {
  background: linear-gradient(135deg, var(--jd-secondary), ${darken(b.secondary_color || '#1B3A5C', 10)});
  color: #fff;
}

.jd-sug-chip {
  border-color: var(--jd-primary);
  color: var(--jd-primary);
}

.jd-sug-chip:hover {
  background: var(--jd-primary);
  color: var(--jd-secondary);
}

.jd-send-btn {
  background: linear-gradient(135deg, var(--jd-primary), var(--jd-accent));
  color: var(--jd-secondary);
}

.jd-prop-card {
  border-color: var(--chat-border);
}

.jd-prop-card:hover {
  border-color: rgba(200,164,92,.2);
  box-shadow: 0 4px 16px rgba(0,0,0,.2);
}

.jd-prop-price {
  color: var(--jd-primary);
}

.jd-prop-tag {
  background: var(--jd-primary);
  color: var(--jd-secondary);
}`.trim();
}

function darken(hex, percent) {
  const num = parseInt(hex.replace('#', ''), 16);
  const r = Math.max(0, (num >> 16) - Math.round(255 * percent / 100));
  const g = Math.max(0, ((num >> 8) & 0x00FF) - Math.round(255 * percent / 100));
  const b = Math.max(0, (num & 0x0000FF) - Math.round(255 * percent / 100));
  return `#${(r << 16 | g << 8 | b).toString(16).padStart(6, '0')}`;
}

// ═══════════════════════════════════════════
// Preview do Widget
// ============================================================
export async function previewWidget(tenantId) {
  const config = await getConfigCompleta(tenantId);
  const css = await gerarCSSCustomizado(tenantId);

  return {
    config,
    css,
    embed_code: `<!-- ${config.nome} — Consultor IA -->
<link rel="stylesheet" href="https://cdn.jdallagnol.com.br/widget.css">
<style>${css}</style>
<div id="jd-widget" data-tenant="${tenantId}"></div>
<script src="https://cdn.jdallagnol.com.br/widget.js" data-tenant="${tenantId}"></script>`,
  };
}
