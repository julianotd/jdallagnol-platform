// ============================================================
// Analytics Service — Métricas e Observabilidade
// ============================================================
import { supabase } from '../lib/supabase.js';

// ═══════════════════════════════════════════
// Event Tracking
// ═══════════════════════════════════════════
export async function trackEvent(tenantId, tipo, dados = {}, leadId = null) {
  try {
    await supabase
      .from('eventos')
      .insert({
        tenant_id: tenantId,
        lead_id: leadId,
        tipo,
        dados,
      });
  } catch (err) {
    console.error('Analytics error:', err.message);
  }
}

// ═══════════════════════════════════════════
// Dashboard Executivo
// ═══════════════════════════════════════════
export async function getDashboard(tenantId, periodo = 30) {
  const desde = new Date(Date.now() - periodo * 24 * 60 * 60 * 1000).toISOString();

  // Queries em paralelo
  const [
    { count: leadsNovos },
    { count: leadsConvertidos },
    { data: leadsPorStatus },
    { data: leadsPorFonte },
    { data: eventos },
    { data: imoveisMaisVistos },
    { data: bairrosMaisBuscados },
    { data: conversas },
  ] = await Promise.all([
    // Leads novos
    supabase
      .from('leads')
      .select('*', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .gte('created_at', desde),

    // Convertidos
    supabase
      .from('leads')
      .select('*', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('status', 'convertido')
      .gte('created_at', desde),

    // Por status
    supabase
      .from('leads')
      .select('status')
      .eq('tenant_id', tenantId)
      .gte('created_at', desde),

    // Por fonte
    supabase
      .from('leads')
      .select('fonte')
      .eq('tenant_id', tenantId)
      .gte('created_at', desde),

    // Eventos por dia
    supabase
      .from('eventos')
      .select('tipo, created_at')
      .eq('tenant_id', tenantId)
      .gte('created_at', desde),

    // Imóveis mais vistos (via eventos)
    supabase
      .from('eventos')
      .select('dados')
      .eq('tenant_id', tenantId)
      .eq('tipo', 'property_viewed')
      .gte('created_at', desde)
      .limit(100),

    // Bairros mais buscados (via preferências)
    supabase
      .from('leads')
      .select('preferencias')
      .eq('tenant_id', tenantId)
      .gte('created_at', desde),

    // Conversas (para métricas de IA)
    supabase
      .from('conversas')
      .select('pipeline')
      .eq('tenant_id', tenantId)
      .gte('created_at', desde),
  ]);

  // Processar dados
  const statusCounts = {};
  (leadsPorStatus || []).forEach(l => {
    statusCounts[l.status] = (statusCounts[l.status] || 0) + 1;
  });

  const fonteCounts = {};
  (leadsPorFonte || []).forEach(l => {
    fonteCounts[l.fonte] = (fonteCounts[l.fonte] || 0) + 1;
  });

  // Calcular taxa de conversão
  const taxaConversao = leadsNovos > 0
    ? ((leadsConvertidos || 0) / leadsNovos * 100).toFixed(1)
    : 0;

  // Top bairros
  const bairroCounts = {};
  (bairrosMaisBuscados || []).forEach(l => {
    const bairros = l.preferencias?.bairro_preferido || [];
    bairros.forEach(b => {
      bairroCounts[b] = (bairroCounts[b] || 0) + 1;
    });
  });
  const topBairros = Object.entries(bairroCounts)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 5)
    .map(([bairro, count]) => ({ bairro, count }));

  // Métricas de IA
  const iaMetrics = (conversas || []).reduce((acc, c) => {
    const p = c.pipeline || {};
    if (p.tokens_in) acc.tokens_in += p.tokens_in;
    if (p.tokens_out) acc.tokens_out += p.tokens_out;
    if (p.cost_usd) acc.cost_usd += p.cost_usd;
    if (p.latency_ms) acc.latency_ms.push(p.latency_ms);
    if (p.rag_used) acc.rag_queries++;
    acc.total_queries++;
    return acc;
  }, { tokens_in: 0, tokens_out: 0, cost_usd: 0, latency_ms: [], rag_queries: 0, total_queries: 0 });

  const latenciaMedia = iaMetrics.latency_ms.length > 0
    ? Math.round(iaMetrics.latency_ms.reduce((a, b) => a + b, 0) / iaMetrics.latency_ms.length)
    : 0;

  return {
    periodo_dias: periodo,
    leads: {
      total: leadsNovos || 0,
      convertidos: leadsConvertidos || 0,
      taxa_conversao: parseFloat(taxaConversao),
      por_status: statusCounts,
      por_fonte: fonteCounts,
    },
    bairros_mais_buscados: topBairros,
    ia: {
      total_queries: iaMetrics.total_queries,
      tokens_consumidos: iaMetrics.tokens_in + iaMetrics.tokens_out,
      custo_estimado_usd: parseFloat(iaMetrics.cost_usd.toFixed(4)),
      latencia_media_ms: latenciaMedia,
      rag_queries: iaMetrics.rag_queries,
      custo_por_lead: leadsNovos > 0
        ? parseFloat((iaMetrics.cost_usd / leadsNovos).toFixed(4))
        : 0,
    },
  };
}

// ═══════════════════════════════════════════
// Métricas de Corretores
// ═══════════════════════════════════════════
export async function getCorretorMetrics(tenantId) {
  const { data: corretores } = await supabase
    .from('usuarios')
    .select('id, nome, performance')
    .eq('tenant_id', tenantId)
    .eq('papel', 'corretor')
    .eq('ativo', true);

  if (!corretores) return [];

  return corretores.map(c => ({
    id: c.id,
    nome: c.nome,
    leads_ativos: c.performance?.leads_ativos || 0,
    conversao: c.performance?.conversao || 0,
    tempo_resposta: c.performance?.tempo_resposta_medio || 0,
  })).sort((a, b) => b.conversao - a.conversao);
}

// ═══════════════════════════════════════════
// Structured Logging
// ═══════════════════════════════════════════
export function createLogger(context) {
  const log = (level, message, data = {}) => {
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...context,
      ...data,
    };

    if (level === 'error') {
      console.error(JSON.stringify(entry));
    } else if (level === 'warn') {
      console.warn(JSON.stringify(entry));
    } else {
      console.log(JSON.stringify(entry));
    }
  };

  return {
    info: (msg, data) => log('info', msg, data),
    warn: (msg, data) => log('warn', msg, data),
    error: (msg, data) => log('error', msg, data),
  };
}
