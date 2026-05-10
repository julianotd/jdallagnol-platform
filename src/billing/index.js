// ============================================================
// Billing Infrastructure
// ============================================================
// Monetização automática: planos, cobrança, limites, upgrade.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { getCustosTenant } from '../cost/engine.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'billing' });

// ═══════════════════════════════════════════
// Planos
// ============================================================
export const PLANOS = {
  trial: {
    nome: 'Trial',
    descricao: '14 dias grátis para testar',
    periodo_dias: 14,
    preco_mensal: 0,
    limites: {
      corretores: 2,
      leads_mes: 50,
      mensagens_dia: 200,
      imoveis: 100,
      workflows: 2,
      rag: false,
      voice: false,
      xml_sync: false,
      copilot: false,
      analytics_avancado: false,
    },
  },
  starter: {
    nome: 'Starter',
    descricao: 'Para imobiliárias iniciando com IA',
    preco_mensal: 497,
    preco_anual: 4970, // ~16% desconto
    limites: {
      corretores: 3,
      leads_mes: 200,
      mensagens_dia: 500,
      imoveis: 300,
      workflows: 3,
      rag: true,
      voice: false,
      xml_sync: true,
      copilot: false,
      analytics_avancado: false,
    },
  },
  pro: {
    nome: 'Pro',
    descricao: 'Para imobiliárias que querem escalar',
    preco_mensal: 1497,
    preco_anual: 14970, // ~16% desconto
    limites: {
      corretores: 10,
      leads_mes: 1000,
      mensagens_dia: 2000,
      imoveis: 2000,
      workflows: 10,
      rag: true,
      voice: true,
      xml_sync: true,
      copilot: true,
      analytics_avancado: true,
    },
  },
  enterprise: {
    nome: 'Enterprise',
    descricao: 'Para redes e franquias',
    preco_mensal: 4997,
    preco_anual: 49970,
    limites: {
      corretores: 999,
      leads_mes: 99999,
      mensagens_dia: 99999,
      imoveis: 99999,
      workflows: 999,
      rag: true,
      voice: true,
      xml_sync: true,
      copilot: true,
      analytics_avancado: true,
      white_label: true,
      api_access: true,
      dedicated_support: true,
      sla: '99.9%',
    },
  },
};

// ═══════════════════════════════════════════
// Criar Assinatura
// ============================================================
export async function criarAssinatura(tenantId, plano, ciclo = 'mensal') {
  const planoConfig = PLANOS[plano];
  if (!planoConfig) throw new Error(`Plano '${plano}' não encontrado`);

  const valor = ciclo === 'anual' ? planoConfig.preco_anual : planoConfig.preco_mensal;
  const inicio = new Date();
  const fim = new Date(inicio);
  if (ciclo === 'anual') fim.setFullYear(fim.getFullYear() + 1);
  else fim.setMonth(fim.getMonth() + 1);

  // Atualizar tenant
  await supabase
    .from('tenants')
    .update({
      plano,
      limites: planoConfig.limites,
      configuracoes: supabase.rpc ? undefined : {},
    })
    .eq('id', tenantId);

  // Registrar assinatura
  await supabase
    .from('eventos')
    .insert({
      tenant_id: tenantId,
      tipo: 'subscription_created',
      dados: {
        plano,
        ciclo,
        valor,
        moeda: 'BRL',
        inicio: inicio.toISOString(),
        fim: fim.toISOString(),
      },
    });

  log.info('subscription_created', { tenant_id: tenantId, plano, ciclo, valor });

  return {
    plano,
    ciclo,
    valor,
    inicio: inicio.toISOString(),
    fim: fim.toISOString(),
    limites: planoConfig.limites,
  };
}

// ═══════════════════════════════════════════
// Verificar Limites do Plano
// ============================================================
export async function verificarLimites(tenantId) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('plano, limites')
    .eq('id', tenantId)
    .single();

  if (!tenant) throw new Error('Tenant não encontrado');

  const limites = tenant.limites || PLANOS[tenant.plano]?.limites || PLANOS.trial.limites;
  const hoje = new Date();
  const inicioMes = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString();
  const inicioDia = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()).toISOString();

  const [
    { count: leadsMes },
    { count: mensagensHoje },
    { count: corretores },
    { count: imoveis },
  ] = await Promise.all([
    supabase.from('leads').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantId).gte('created_at', inicioMes),
    supabase.from('conversas').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantId).gte('created_at', inicioDia),
    supabase.from('usuarios').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('papel', 'corretor').eq('ativo', true),
    supabase.from('imoveis').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('ativo', true),
  ]);

  const uso = {
    leads_mes: { atual: leadsMes || 0, limite: limites.leads_mes, percentual: Math.round((leadsMes || 0) / limites.leads_mes * 100) },
    mensagens_dia: { atual: mensagensHoje || 0, limite: limites.mensagens_dia, percentual: Math.round((mensagensHoje || 0) / limites.mensagens_dia * 100) },
    corretores: { atual: corretores || 0, limite: limites.corretores, percentual: Math.round((corretores || 0) / limites.corretores * 100) },
    imoveis: { atual: imoveis || 0, limite: limites.imoveis, percentual: Math.round((imoveis || 0) / limites.imoveis * 100) },
  };

  // Alertas
  const alertas = [];
  for (const [recurso, dados] of Object.entries(uso)) {
    if (dados.percentual >= 90) {
      alertas.push({ recurso, nivel: 'critico', mensagem: `${recurso} em ${dados.percentual}% do limite` });
    } else if (dados.percentual >= 70) {
      alertas.push({ recurso, nivel: 'aviso', mensagem: `${recurso} em ${dados.percentual}% do limite` });
    }
  }

  return {
    plano: tenant.plano,
    uso,
    alertas,
    dentro_limites: Object.values(uso).every(u => u.atual < u.limite),
  };
}

// ═══════════════════════════════════════════
// Relatório de Faturamento
// ============================================================
export async function relatorioFaturamento(tenantId, meses = 6) {
  const resultado = [];

  for (let i = 0; i < meses; i++) {
    const inicio = new Date();
    inicio.setMonth(inicio.getMonth() - i, 1);
    inicio.setHours(0, 0, 0, 0);
    const fim = new Date(inicio);
    fim.setMonth(fim.getMonth() + 1);

    const custos = await getCustosTenant(tenantId, 30);

    const { data: eventos } = await supabase
      .from('eventos')
      .select('tipo, dados')
      .eq('tenant_id', tenantId)
      .eq('tipo', 'subscription_created')
      .gte('created_at', inicio.toISOString())
      .lt('created_at', fim.toISOString())
      .limit(1);

    const assinatura = eventos?.[0]?.dados;

    resultado.push({
      mes: inicio.toISOString().substring(0, 7),
      receita: assinatura?.valor || 0,
      custo_ia: custos.total_brl || 0,
      margem: (assinatura?.valor || 0) - (custos.total_brl || 0),
      margem_percentual: assinatura?.valor
        ? ((assinatura.valor - (custos.total_brl || 0)) / assinatura.valor * 100).toFixed(1)
        : 0,
    });
  }

  return resultado.reverse();
}

// ═══════════════════════════════════════════
// Upgrade/Downgrade
// ============================================================
export async function alterarPlano(tenantId, novoPlano) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('plano')
    .eq('id', tenantId)
    .single();

  const planoAtual = tenant?.plano || 'trial';
  const planoConfig = PLANOS[novoPlano];

  if (!planoConfig) throw new Error(`Plano '${novoPlano}' não encontrado`);

  await supabase
    .from('tenants')
    .update({
      plano: novoPlano,
      limites: planoConfig.limites,
    })
    .eq('id', tenantId);

  await supabase
    .from('eventos')
    .insert({
      tenant_id: tenantId,
      tipo: 'plan_changed',
      dados: {
        de: planoAtual,
        para: novoPlano,
        direcao: Object.keys(PLANOS).indexOf(novoPlano) > Object.keys(PLANOS).indexOf(planoAtual) ? 'upgrade' : 'downgrade',
      },
    });

  log.info('plan_changed', { tenant_id: tenantId, de: planoAtual, para: novoPlano });

  return { de: planoAtual, para: novoPlano, limites: planoConfig.limites };
}

// ═══════════════════════════════════════════
// Verificar Trial
// ============================================================
export async function verificarTrial(tenantId) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('plano, trial_ate')
    .eq('id', tenantId)
    .single();

  if (tenant?.plano !== 'trial') return { em_trial: false };

  const fim = new Date(tenant.trial_ate);
  const agora = new Date();
  const diasRestantes = Math.max(0, Math.ceil((fim - agora) / 86400000));

  return {
    em_trial: true,
    trial_ate: tenant.trial_ate,
    dias_restantes: diasRestantes,
    expirado: diasRestantes === 0,
  };
}
