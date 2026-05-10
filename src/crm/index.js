// ============================================================
// AI-Native CRM
// ============================================================
// CRM deixa de ser formulário.
// Vira sistema vivo: contextual, preditivo, conversacional.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { preverConversao, melhorHorarioContato, melhorCorretor } from '../conversion/index.js';
import { getFeedbackMetrics } from '../feedback/index.js';
import { getDashboardConversao } from '../conversion/index.js';
import { getCustosTenant } from '../cost/engine.js';
import { getDashboard } from '../services/analytics.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'crm' });

// ═══════════════════════════════════════════
// Visão 360° do Lead
// ============================================================
export async function visaoCompletaLead(leadId) {
  const [
    { data: lead },
    { data: conversas },
    { data: agendamentos },
    { data: recomendacoes },
    predicao,
    horario,
    feedbackMetrics,
  ] = await Promise.all([
    supabase.from('leads').select('*, corretores(nome)').eq('id', leadId).single(),
    supabase.from('conversas').select('role, content, created_at, pipeline').eq('lead_id', leadId).order('created_at', { ascending: true }),
    supabase.from('agendamentos').select('*, imoveis(titulo, bairro)').eq('lead_id', leadId).order('data_hora', { ascending: true }),
    supabase.from('recomendacoes').select('*, imoveis(titulo, valor, bairro)').eq('lead_id', leadId).order('score', { ascending: false }),
    preverConversao(leadId).catch(() => null),
    melhorHorarioContato(leadId).catch(() => null),
    getFeedbackMetrics(lead?.tenant_id).catch(() => ({})),
  ]);

  if (!lead) throw new Error('Lead não encontrado');

  // Timeline unificada
  const timeline = [];

  // Conversas
  for (const c of conversas || []) {
    timeline.push({
      tipo: c.role === 'user' ? 'mensagem_cliente' : 'resposta_ia',
      conteudo: c.content.substring(0, 200),
      data: c.created_at,
      meta: c.pipeline ? {
        intent: c.pipeline.intent,
        score: c.pipeline.score,
      } : null,
    });
  }

  // Agendamentos
  for (const a of agendamentos || []) {
    timeline.push({
      tipo: 'agendamento',
      conteudo: `${a.tipo} — ${a.imoveis?.titulo || 'Imóvel'} (${a.status})`,
      data: a.data_hora,
    });
  }

  // Ordenar por data
  timeline.sort((a, b) => new Date(a.data) - new Date(b.data));

  // Métricas de engajamento
  const msgsCliente = (conversas || []).filter(c => c.role === 'user').length;
  const diasAtivo = lead.created_at
    ? Math.max(1, Math.floor((Date.now() - new Date(lead.created_at).getTime()) / 86400000))
    : 1;

  return {
    // Dados pessoais
    lead: {
      id: lead.id,
      nome: lead.nome,
      email: lead.email,
      whatsapp: lead.whatsapp,
      status: lead.status,
      score: lead.score,
      fonte: lead.fonte,
      criado_em: lead.created_at,
      corretor: lead.corretores?.nome || 'Não atribuído',
    },

    // Preferências
    preferencias: lead.preferencias || {},

    // Predição
    predicao: predicao ? {
      probabilidade: predicao.probabilidade,
      classificacao: predicao.classificacao,
      risco_abandono: predicao.risco_abandono,
      acao_recomendada: predicao.acao_recomendada,
    } : null,

    // Comportamento
    comportamento: {
      total_mensagens: msgsCliente,
      mensagens_por_dia: (msgsCliente / diasAtivo).toFixed(1),
      melhor_horario: horario?.horario || 'indefinido',
      distribuicao_horarios: horario?.distribuicao || {},
      preferencias_confirmadas: Object.keys(lead.preferencias || {}).length,
    },

    // Interações
    interacoes: {
      visitas: (agendamentos || []).length,
      visitas_realizadas: (agendamentos || []).filter(a => a.status === 'realizado').length,
      imoveis_recomendados: (recomendacoes || []).length,
      timeline: timeline.slice(-20), // Últimas 20 interações
    },

    // Recomendações atuais
    recomendacoes: (recomendacoes || []).slice(0, 5).map(r => ({
      imovel: r.imoveis,
      score: r.score,
      visualizado: r.visualizado,
    })),
  };
}

// ═══════════════════════════════════════════
// Dashboard Executivo (o que o dono da imobiliária vê)
// ============================================================
export async function dashboardExecutivo(tenantId, periodo = 30) {
  const [
    analytics,
    conversao,
    custos,
    feedback,
  ] = await Promise.all([
    getDashboard(tenantId, periodo),
    getDashboardConversao(tenantId, periodo),
    getCustosTenant(tenantId, periodo),
    getFeedbackMetrics(tenantId, periodo),
  ]);

  // Top corretores
  const { data: corretores } = await supabase
    .from('usuarios')
    .select('id, nome, performance')
    .eq('tenant_id', tenantId)
    .eq('papel', 'corretor')
    .eq('ativo', true);

  const topCorretores = (corretores || [])
    .map(c => ({
      nome: c.nome,
      leads_ativos: c.performance?.leads_ativos || 0,
      conversao: c.performance?.conversao || 0,
    }))
    .sort((a, b) => b.conversao - a.conversao)
    .slice(0, 5);

  // Imóveis mais buscados
  const { data: maisBuscados } = await supabase
    .from('recomendacoes')
    .select('imovel_id, imoveis(titulo, valor, bairro)')
    .eq('tenant_id', tenantId)
    .gte('created_at', new Date(Date.now() - periodo * 86400000).toISOString());

  const imoveisContagem = {};
  for (const r of maisBuscados || []) {
    const id = r.imovel_id;
    if (!imoveisContagem[id]) {
      imoveisContagem[id] = { ...r.imoveis, recomendacoes: 0 };
    }
    imoveisContagem[id].recomendacoes++;
  }
  const topImoveis = Object.values(imoveisContagem)
    .sort((a, b) => b.recomendacoes - a.recomendacoes)
    .slice(0, 5);

  return {
    periodo_dias: periodo,

    // Resumo executivo
    resumo: {
      leads_novos: analytics.leads?.total || 0,
      conversao: analytics.leads?.taxa_conversao || 0,
      visitas_agendadas: analytics.leads?.por_status?.visita_agendada || 0,
      custo_total_usd: custos.total_usd || 0,
      custo_total_brl: custos.total_brl || 0,
      qualidade_ia: feedback.qualidade_geral || 0,
    },

    // Pipeline de conversao
    pipeline: conversao.classificacoes || {},

    // IA
    ia: {
      ...analytics.ia,
      economia_percentual: custos.comparacao?.economia_percentual || 0,
      custo_por_lead: custos.custo_por_lead || 0,
    },

    // Corretores
    corretores: topCorretores,

    // Imóveis
    imoveis_mais_buscados: topImoveis,

    // Feedback
    feedback: {
      nps: feedback.nps_estimado || 0,
      taxa_correcao: feedback.taxa_correcao || 0,
      qualidade: feedback.qualidade_geral || 0,
    },
  };
}

// ═══════════════════════════════════════════
// Pipeline de Vendas (Kanban)
// ============================================================
export async function getPipelineVendas(tenantId) {
  const statusOrder = [
    'novo', 'contatado', 'qualificado', 'visita_agendada',
    'em_negociacao', 'proposta', 'convertido',
  ];

  const { data: leads } = await supabase
    .from('leads')
    .select('id, nome, whatsapp, score, status, preferencias, created_at, last_contact, corretores(nome)')
    .eq('tenant_id', tenantId)
    .not('status', 'eq', 'perdido')
    .order('score', { ascending: false });

  const pipeline = {};
  for (const status of statusOrder) {
    pipeline[status] = {
      leads: [],
      count: 0,
      valor_total: 0,
    };
  }

  for (const lead of leads || []) {
    const status = lead.status || 'novo';
    if (!pipeline[status]) continue;

    pipeline[status].leads.push({
      id: lead.id,
      nome: lead.nome || 'Anônimo',
      score: lead.score,
      valor_interesse: lead.preferencias?.valor_max,
      bairro: lead.preferencias?.bairro_preferido?.join(', '),
      corretor: lead.corretores?.nome,
      dias_no_status: Math.floor((Date.now() - new Date(lead.last_contact || lead.created_at).getTime()) / 86400000),
    });

    pipeline[status].count++;
    pipeline[status].valor_total += lead.preferencias?.valor_max || 0;
  }

  return pipeline;
}

// ═══════════════════════════════════════════
// Relatório de Performance
// ============================================================
export async function relatorioPerformance(tenantId, periodo = 30) {
  const desde = new Date(Date.now() - periodo * 24 * 60 * 60 * 1000).toISOString();

  const { data: leads } = await supabase
    .from('leads')
    .select('status, score, created_at, fonte, corretor_id')
    .eq('tenant_id', tenantId)
    .gte('created_at', desde);

  const { data: agendamentos } = await supabase
    .from('agendamentos')
    .select('status, corretor_id')
    .eq('tenant_id', tenantId)
    .gte('created_at', desde);

  const totalLeads = leads?.length || 0;
  const convertidos = leads?.filter(l => l.status === 'convertido').length || 0;
  const visitas = agendamentos?.length || 0;
  const visitasRealizadas = agendamentos?.filter(a => a.status === 'realizado').length || 0;

  // Por fonte
  const porFonte = {};
  for (const lead of leads || []) {
    const fonte = lead.fonte || 'outro';
    if (!porFonte[fonte]) porFonte[fonte] = { total: 0, convertidos: 0 };
    porFonte[fonte].total++;
    if (lead.status === 'convertido') porFonte[fonte].convertidos++;
  }

  return {
    periodo_dias: periodo,
    leads: {
      total: totalLeads,
      convertidos,
      taxa_conversao: totalLeads > 0 ? (convertidos / totalLeads * 100).toFixed(1) : 0,
      score_medio: totalLeads > 0 ? Math.round(leads.reduce((s, l) => s + (l.score || 0), 0) / totalLeads) : 0,
    },
    visitas: {
      total: visitas,
      realizadas: visitasRealizadas,
      taxa_comparecimento: visitas > 0 ? (visitasRealizadas / visitas * 100).toFixed(1) : 0,
    },
    por_fonte: porFonte,
  };
}
