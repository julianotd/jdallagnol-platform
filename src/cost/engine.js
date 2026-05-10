// ============================================================
// AI Cost Engine
// ============================================================
// Tracking granular de custos por tenant, lead, conversa.
// Fundamental para billing SaaS e otimização de margem.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'cost-engine' });

// ═══════════════════════════════════════════
// Preços por modelo (atualizar conforme OpenAI muda)
// ═══════════════════════════════════════════
const MODEL_PRICING = {
  'gpt-4o': { input: 0.0025, output: 0.01 },
  'gpt-4o-mini': { input: 0.00015, output: 0.0006 },
  'text-embedding-3-small': { input: 0.00002, output: 0 },
  'text-embedding-3-large': { input: 0.00013, output: 0 },
  'whisper-1': { input: 0.006, output: 0 },  // per minute
  'tts-1': { input: 0.015, output: 0 },      // per 1M chars
};

// ═══════════════════════════════════════════
// Calcular custo de uma chamada
// ═══════════════════════════════════════════
export function calcularCusto(modelo, tokensIn, tokensOut = 0) {
  const pricing = MODEL_PRICING[modelo];
  if (!pricing) {
    log.warn('unknown_model_pricing', { model: modelo });
    return 0;
  }

  return (tokensIn / 1000) * pricing.input + (tokensOut / 1000) * pricing.output;
}

// ═══════════════════════════════════════════
// Registrar uso
// ═══════════════════════════════════════════
export async function registrarUso(dados) {
  const {
    tenantId, leadId, conversaId,
    modelo, tokensIn, tokensOut, custoUsd,
    etapa, latenciaMs,
  } = dados;

  try {
    await supabase
      .from('eventos')
      .insert({
        tenant_id: tenantId,
        lead_id: leadId,
        tipo: 'ai_usage',
        dados: {
          conversa_id: conversaId,
          modelo,
          tokens_in: tokensIn,
          tokens_out: tokensOut,
          tokens_total: tokensIn + tokensOut,
          custo_usd: custoUsd,
          custo_brl: custoUsd * 5.5, // cotação aproximada
          etapa,
          latencia_ms: latenciaMs,
        },
      });
  } catch (err) {
    log.error('usage_track_failed', { error: err.message });
  }
}

// ═══════════════════════════════════════════
// Dashboard de Custos por Tenant
// ═══════════════════════════════════════════
export async function getCustosTenant(tenantId, periodo = 30) {
  const desde = new Date(Date.now() - periodo * 24 * 60 * 60 * 1000).toISOString();

  const { data: eventos } = await supabase
    .from('eventos')
    .select('dados, created_at')
    .eq('tenant_id', tenantId)
    .eq('tipo', 'ai_usage')
    .gte('created_at', desde);

  if (!eventos || eventos.length === 0) {
    return {
      periodo_dias: periodo,
      total_usd: 0,
      total_brl: 0,
      por_modelo: {},
      por_etapa: {},
      tokens_total: 0,
      custo_por_lead: 0,
      custo_por_conversa: 0,
    };
  }

  // Agregar
  const porModelo = {};
  const porEtapa = {};
  let totalUsd = 0;
  let tokensTotal = 0;

  for (const evento of eventos) {
    const d = evento.dados;
    totalUsd += d.custo_usd || 0;
    tokensTotal += d.tokens_total || 0;

    const modelo = d.modelo || 'unknown';
    porModelo[modelo] = (porModelo[modelo] || 0) + (d.custo_usd || 0);

    const etapa = d.etapa || 'unknown';
    porEtapa[etapa] = (porEtapa[etapa] || 0) + (d.custo_usd || 0);
  }

  // Contar leads únicos
  const { count: leadsCount } = await supabase
    .from('leads')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .gte('created_at', desde);

  // Contar conversas
  const { count: conversasCount } = await supabase
    .from('conversas')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .gte('created_at', desde)
    .eq('role', 'user');

  return {
    periodo_dias: periodo,
    total_usd: parseFloat(totalUsd.toFixed(4)),
    total_brl: parseFloat((totalUsd * 5.5).toFixed(2)),
    tokens_total: tokensTotal,
    por_modelo: Object.entries(porModelo)
      .map(([modelo, custo]) => ({ modelo, custo_usd: parseFloat(custo.toFixed(4)) }))
      .sort((a, b) => b.custo_usd - a.custo_usd),
    por_etapa: Object.entries(porEtapa)
      .map(([etapa, custo]) => ({ etapa, custo_usd: parseFloat(custo.toFixed(4)) }))
      .sort((a, b) => b.custo_usd - a.custo_usd),
    custo_por_lead: leadsCount > 0 ? parseFloat((totalUsd / leadsCount).toFixed(4)) : 0,
    custo_por_conversa: conversasCount > 0 ? parseFloat((totalUsd / (conversasCount / 10)).toFixed(4)) : 0,
    comparacao: {
      // Custo estimado sem otimização (tudo GPT-4o)
      sem_otimizacao_usd: parseFloat((tokensTotal / 1000 * 0.005).toFixed(4)),
      economia_usd: parseFloat(((tokensTotal / 1000 * 0.005) - totalUsd).toFixed(4)),
      economia_percentual: tokensTotal > 0
        ? Math.round((1 - totalUsd / (tokensTotal / 1000 * 0.005)) * 100)
        : 0,
    },
  };
}

// ═══════════════════════════════════════════
// Limites do Plano
// ═══════════════════════════════════════════
export async function verificarLimite(tenantId) {
  const { data: tenant } = await supabase
    .from('tenants')
    .select('plano, limites')
    .eq('id', tenantId)
    .single();

  if (!tenant) return { dentro_limite: false, erro: 'Tenant não encontrado' };

  const limites = tenant.limites || {};
  const hoje = new Date();
  const inicioMes = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString();

  // Verificar mensagens do dia
  const { count: mensagensHoje } = await supabase
    .from('conversas')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .gte('created_at', new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()).toISOString());

  // Verificar leads do mês
  const { count: leadsMes } = await supabase
    .from('leads')
    .select('*', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .gte('created_at', inicioMes);

  const checks = {
    mensagens_dia: {
      atual: mensagensHoje || 0,
      limite: limites.mensagens_dia || 500,
      dentro: (mensagensHoje || 0) < (limites.mensagens_dia || 500),
    },
    leads_mes: {
      atual: leadsMes || 0,
      limite: limites.leads_mes || 100,
      dentro: (leadsMes || 0) < (limites.leads_mes || 100),
    },
  };

  return {
    dentro_limite: Object.values(checks).every(c => c.dentro),
    checks,
    plano: tenant.plano,
  };
}
