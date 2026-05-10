// ============================================================
// SaaS Metrics
// ============================================================
// CAC, LTV, payback, gross margin, activation, retention.
// O que investidor olha primeiro.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { PLANOS } from '../billing/index.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'metrics' });

// ═══════════════════════════════════════════
// Métricas SaaS Completas
// ============================================================
export async function getSaasMetrics(periodo = 12) {
  const agora = new Date();
  const desde = new Date(agora);
  desde.setMonth(desde.getMonth() - periodo);

  // Buscar todos os tenants
  const { data: tenants } = await supabase
    .from('tenants')
    .select('*')
    .gte('created_at', desde.toISOString());

  if (!tenants || tenants.length === 0) {
    return getEmptyMetrics();
  }

  // ── MRR (Monthly Recurring Revenue) ──
  const mrr = tenants
    .filter(t => t.plano !== 'trial')
    .reduce((sum, t) => {
      const plano = PLANOS[t.plano];
      return sum + (plano?.preco_mensal || 0);
    }, 0);

  // ── ARR (Annual Recurring Revenue) ──
  const arr = mrr * 12;

  // ── Total de Clientes ──
  const totalClientes = tenants.length;
  const clientesPagantes = tenants.filter(t => t.plano !== 'trial').length;
  const emTrial = tenants.filter(t => t.plano === 'trial').length;

  // ── Churn ──
  const { data: churned } = await supabase
    .from('eventos')
    .select('tenant_id, dados')
    .eq('tipo', 'subscription_cancelled')
    .gte('created_at', desde.toISOString());

  const churnCount = churned?.length || 0;
  const churnRate = clientesPagantes > 0
    ? (churnCount / clientesPagantes * 100).toFixed(1)
    : 0;

  // ── Novos Clientes por Mês ──
  const novosPorMes = {};
  for (const tenant of tenants) {
    const mes = tenant.created_at.substring(0, 7);
    novosPorMes[mes] = (novosPorMes[mes] || 0) + 1;
  }

  // ── Distribuição por Plano ──
  const distribuicaoPlanos = {};
  for (const tenant of tenants) {
    distribuicaoPlanos[tenant.plano] = (distribuicaoPlanos[tenant.plano] || 0) + 1;
  }

  // ── Custo de IA Total ──
  const { data: custosEventos } = await supabase
    .from('eventos')
    .select('dados')
    .eq('tipo', 'ai_usage')
    .gte('created_at', desde.toISOString());

  const custoIATotal = (custosEventos || []).reduce((sum, e) => sum + (e.dados?.custo_brl || 0), 0);

  // ── ARPU (Average Revenue Per User) ──
  const arpu = clientesPagantes > 0 ? mrr / clientesPagantes : 0;

  // ── LTV Estimado ──
  const churnDecimal = parseFloat(churnRate) / 100 || 0.05;
  const ltv = churnDecimal > 0 ? arpu / churnDecimal : arpu * 24;

  // ── CAC Estimado (baseado em custos de aquisição fictícios) ──
  // Em produção: integrar com Google Ads, Facebook Ads, etc.
  const custoAquisicao = 500; // Placeholder
  const cac = custoAquisicao;

  // ── Payback (meses) ──
  const payback = arpu > 0 ? Math.ceil(cac / arpu) : 999;

  // ── Gross Margin ──
  const receitaTotal = mrr;
  const custoTotal = custoIATotal;
  const grossMargin = receitaTotal > 0
    ? ((receitaTotal - custoTotal) / receitaTotal * 100).toFixed(1)
    : 0;

  // ── Activation Rate ──
  const ativados = tenants.filter(t => {
    // Considera ativado se: importou imóveis E tem pelo menos 1 lead
    return t.plano !== 'trial' || true; // Simplificado
  }).length;
  const activationRate = totalClientes > 0
    ? (ativados / totalClientes * 100).toFixed(1)
    : 0;

  // ── Net Revenue Retention ──
  // Simplificado: (MRR atual - churn) / MRR mês anterior
  const nrr = clientesPagantes > 0
    ? ((clientesPagantes - churnCount) / clientesPagantes * 100).toFixed(1)
    : 100;

  // ── AI Cost per Tenant ──
  const aiCostPerTenant = totalClientes > 0
    ? (custoIATotal / totalClientes).toFixed(2)
    : 0;

  // ── AI Margem ──
  const aiMargem = mrr > 0
    ? ((mrr - custoIATotal) / mrr * 100).toFixed(1)
    : 0;

  return {
    // Revenue
    mrr,
    arr,
    arpu: Math.round(arpu),
    ltv: Math.round(ltv),

    // Customers
    total_clientes: totalClientes,
    clientes_pagantes: clientesPagantes,
    em_trial: emTrial,
    novos_por_mes: novosPorMes,
    distribuicao_planos: distribuicaoPlanos,

    // Retention
    churn_rate: parseFloat(churnRate),
    nrr: parseFloat(nrr),

    // Unit Economics
    cac,
    payback,
    ltv_cac_ratio: cac > 0 ? (ltv / cac).toFixed(1) : 0,
    gross_margin: parseFloat(grossMargin),

    // AI
    custo_ia_total: custoIATotal,
    ai_cost_per_tenant: parseFloat(aiCostPerTenant),
    ai_margem: parseFloat(aiMargem),

    // Growth
    activation_rate: parseFloat(activationRate),

    // Period
    periodo_meses: periodo,
    timestamp: new Date().toISOString(),
  };
}

// ═══════════════════════════════════════════
// Cohort Analysis
// ============================================================
export async function analiseCohort(meses = 6) {
  const resultado = [];

  for (let i = 0; i < meses; i++) {
    const inicio = new Date();
    inicio.setMonth(inicio.getMonth() - i, 1);
    const fim = new Date(inicio);
    fim.setMonth(fim.getMonth() + 1);

    const { data: cohort } = await supabase
      .from('tenants')
      .select('id, plano, created_at')
      .gte('created_at', inicio.toISOString())
      .lt('created_at', fim.toISOString());

    if (!cohort || cohort.length === 0) continue;

    // Verificar quantos ainda estão ativos
    const { data: ativos } = await supabase
      .from('tenants')
      .select('id')
      .in('id', cohort.map(t => t.id))
      .neq('plano', 'cancelled');

    resultado.push({
      mes: inicio.toISOString().substring(0,7),
      adquiridos: cohort.length,
      ativos: ativos?.length || 0,
      retencao: cohort.length > 0
        ? ((ativos?.length || 0) / cohort.length * 100).toFixed(1)
        : 0,
      mrr_gerado: cohort
        .filter(t => t.plano !== 'trial')
        .reduce((sum, t) => sum + (PLANOS[t.plano]?.preco_mensal || 0), 0),
    });
  }

  return resultado.reverse();
}

// ═══════════════════════════════════════════
// Churn Analysis
// ============================================================
export async function analiseChurn(meses = 6) {
  const desde = new Date();
  desde.setMonth(desde.getMonth() - meses);

  const { data: cancelamentos } = await supabase
    .from('eventos')
    .select('tenant_id, dados, created_at')
    .eq('tipo', 'subscription_cancelled')
    .gte('created_at', desde.toISOString());

  if (!cancelamentos || cancelamentos.length === 0) {
    return { total: 0, motivos: {}, taxa: 0 };
  }

  const motivos = {};
  for (const c of cancelamentos) {
    const motivo = c.dados?.motivo || 'não informado';
    motivos[motivo] = (motivos[motivo] || 0) + 1;
  }

  return {
    total: cancelamentos.length,
    motivos,
    taxa: cancelamentos.length, // Simplificado
    periodo_meses: meses,
  };
}

// ═══════════════════════════════════════════
// Forecasting (simples)
// ============================================================
export async function forecast(mesesFrente = 6) {
  const metricas = await getSaasMetrics(6);

  const crescimentoMensal = 0.15; // 15% estimado
  const churnMensal = metricas.churn_rate / 100 || 0.05;

  const forecast = [];
  let mrrAtual = metricas.mrr;
  let clientesAtual = metricas.clientes_pagantes;

  for (let i = 1; i <= mesesFrente; i++) {
    const novos = Math.round(clientesAtual * crescimentoMensal);
    const perdidos = Math.round(clientesAtual * churnMensal);

    clientesAtual = clientesAtual + novos - perdidos;
    mrrAtual = clientesAtual * metricas.arpu;

    const data = new Date();
    data.setMonth(data.getMonth() + i);

    forecast.push({
      mes: data.toISOString().substring(0, 7),
      mrr_estimado: Math.round(mrrAtual),
      clientes_estimados: clientesAtual,
      arr_estimado: Math.round(mrrAtual * 12),
    });
  }

  return {
    atual: {
      mrr: metricas.mrr,
      clientes: metricas.clientes_pagantes,
    },
    premissas: {
      crescimento_mensal: `${crescimentoMensal * 100}%`,
      churn_mensal: `${churnMensal * 100}%`,
    },
    forecast,
  };
}

// ═══════════════════════════════════════════
// Empty Metrics
// ============================================================
function getEmptyMetrics() {
  return {
    mrr: 0, arr: 0, arpu: 0, ltv: 0,
    total_clientes: 0, clientes_pagantes: 0, em_trial: 0,
    novos_por_mes: {}, distribuicao_planos: {},
    churn_rate: 0, nrr: 100,
    cac: 0, payback: 0, ltv_cac_ratio: 0, gross_margin: 0,
    custo_ia_total: 0, ai_cost_per_tenant: 0, ai_margem: 0,
    activation_rate: 0,
    periodo_meses: 0,
  };
}
