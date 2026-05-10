// ============================================================
// Human Feedback Loop — RLHF Dataset Builder
// ============================================================
// Cada interação gera dados de treino.
// Isso é o moat competitivo — ninguém tem esse dataset.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { createLogger } from '../services/analytics.js';
import { eventBus, EventTypes } from '../events/event-bus.js';

const log = createLogger({ service: 'feedback' });

// ═══════════════════════════════════════════
// Feedback Types
// ═══════════════════════════════════════════
export const FeedbackTypes = {
  // Feedback explícito (cliente dá)
  THUMBS_UP: 'thumbs_up',
  THUMBS_DOWN: 'thumbs_down',
  RATING: 'rating',               // 1-5 estrelas
  CORRECTION: 'correction',       // Cliente corrige a IA
  PREFERENCE: 'preference',       // Cliente indica preferência

  // Feedback implícito (sistema detecta)
  CLICKED_RECOMMENDATION: 'clicked',
  IGNORED_RECOMMENDATION: 'ignored',
  SCHEDULED_VISIT: 'scheduled',
  CONVERTED: 'converted',
  ABANDONED: 'abandoned',
  RESPONSE_TIME: 'response_time',
  ENGAGEMENT_DEPTH: 'engagement',

  // Feedback do corretor
  BROKER_APPROVED: 'broker_approved',
  BROKER_CORRECTED: 'broker_corrected',
  BROKER_RATED: 'broker_rated',
};

// ═══════════════════════════════════════════
// Registrar Feedback
// ═══════════════════════════════════════════
export async function registrarFeedback(dados) {
  const {
    tenantId, leadId, conversaId, tipo,
    valor, contexto, metadata,
  } = dados;

  const feedback = {
    tenant_id: tenantId,
    lead_id: leadId,
    conversa_id: conversaId,
    tipo,
    valor,
    contexto: contexto || {},
    metadata: {
      ...metadata,
      timestamp: new Date().toISOString(),
      source: metadata?.source || 'system',
    },
  };

  try {
    await supabase
      .from('eventos')
      .insert({
        tenant_id: tenantId,
        lead_id: leadId,
        tipo: `feedback_${tipo}`,
        dados: feedback,
      });

    eventBus.emit('feedback.received', feedback);

    log.info('feedback_recorded', {
      tipo,
      lead_id: leadId,
      valor,
    });

    return feedback;
  } catch (err) {
    log.error('feedback_error', { error: err.message });
    return null;
  }
}

// ═══════════════════════════════════════════
// Feedback Explícito do Cliente
// ═══════════════════════════════════════════
export async function registrarFeedbackCliente(leadId, tenantId, dados) {
  const tipos = [];

  // Thumbs up/down
  if (dados.liked !== undefined) {
    tipos.push(registrarFeedback({
      tenantId, leadId,
      tipo: dados.liked ? FeedbackTypes.THUMBS_UP : FeedbackTypes.THUMBS_DOWN,
      valor: dados.liked ? 1 : 0,
      contexto: { resposta_id: dados.respostaId },
    }));
  }

  // Rating (1-5)
  if (dados.rating !== undefined) {
    tipos.push(registrarFeedback({
      tenantId, leadId,
      tipo: FeedbackTypes.RATING,
      valor: dados.rating,
      contexto: { pergunta: dados.pergunta },
    }));
  }

  // Correction (cliente corrige a IA)
  if (dados.correcao) {
    tipos.push(registrarFeedback({
      tenantId, leadId,
      tipo: FeedbackTypes.CORRECTION,
      valor: dados.correcao,
      contexto: {
        resposta_original: dados.respostaOriginal,
        resposta_corrigida: dados.correcao,
        motivo: dados.motivo,
      },
    }));
  }

  await Promise.all(tipos);
}

// ═══════════════════════════════════════════
// Feedback Implícito (sistema detecta)
// ═══════════════════════════════════════════
export async function registrarFeedbackImplicito(leadId, tenantId, evento) {
  switch (evento.tipo) {
    case 'property_clicked':
      await registrarFeedback({
        tenantId, leadId,
        tipo: FeedbackTypes.CLICKED_RECOMMENDATION,
        valor: evento.imovelId,
        contexto: { posicao: evento.posicao, match_score: evento.score },
      });
      break;

    case 'property_ignored':
      await registrarFeedback({
        tenantId, leadId,
        tipo: FeedbackTypes.IGNORED_RECOMMENDATION,
        valor: evento.imovelId,
        contexto: { posicao: evento.posicao },
      });
      break;

    case 'visit_scheduled':
      await registrarFeedback({
        tenantId, leadId,
        tipo: FeedbackTypes.SCHEDULED_VISIT,
        valor: evento.imovelId,
        contexto: { tempo_ate_agendamento: evento.tempoMs },
      });
      break;

    case 'converted':
      await registrarFeedback({
        tenantId, leadId,
        tipo: FeedbackTypes.CONVERTED,
        valor: evento.imovelId,
        contexto: {
          tempo_ate_conversao: evento.tempoMs,
          touchpoints: evento.touchpoints,
          custo_total: evento.custoTotal,
        },
      });
      break;

    case 'abandoned':
      await registrarFeedback({
        tenantId, leadId,
        tipo: FeedbackTypes.ABANDONED,
        valor: evento.motivo,
        contexto: {
          ultimo_engajamento: evento.ultimoEngajamento,
          conversas_total: evento.conversasTotal,
        },
      });
      break;
  }
}

// ═══════════════════════════════════════════
// Feedback do Corretor
// ═══════════════════════════════════════════
export async function registrarFeedbackCorretor(leadId, tenantId, corretorId, dados) {
  if (dados.aprovado !== undefined) {
    await registrarFeedback({
      tenantId, leadId,
      tipo: dados.aprovado ? FeedbackTypes.BROKER_APPROVED : FeedbackTypes.BROKER_CORRECTED,
      valor: dados.aprovado ? 1 : 0,
      metadata: { corretor_id: corretorId, motivo: dados.motivo },
    });
  }

  if (dados.rating !== undefined) {
    await registrarFeedback({
      tenantId, leadId,
      tipo: FeedbackTypes.BROKER_RATED,
      valor: dados.rating,
      metadata: {
        corretor_id: corretorId,
        aspecto: dados.aspecto, // 'tom', 'precisao', 'relevancia'
      },
    });
  }
}

// ═══════════════════════════════════════════
// Gerar Dataset de Treino (RLHF)
// ============================================================
export async function gerarDatasetTreino(tenantId, limite = 1000) {
  const { data: feedbacks } = await supabase
    .from('eventos')
    .select('dados, lead_id, created_at')
    .eq('tenant_id', tenantId)
    .like('tipo', 'feedback_%')
    .order('created_at', { ascending: false })
    .limit(limite);

  if (!feedbacks || feedbacks.length === 0) return { pares: [], estatisticas: {} };

  // Buscar conversas associadas
  const leadIds = [...new Set(feedbacks.map(f => f.lead_id).filter(Boolean))];

  const { data: conversas } = await supabase
    .from('conversas')
    .select('lead_id, role, content, created_at')
    .in('lead_id', leadIds)
    .order('created_at', { ascending: true });

  // Montar pares pergunta→resposta com feedback
  const pares = [];

  for (const fb of feedbacks) {
    const fbData = fb.dados;
    const conversasLead = (conversas || [])
      .filter(c => c.lead_id === fb.lead_id)
      .slice(-10);

    // Encontrar a resposta da IA mais próxima do feedback
    const ultimaRespostaIA = [...conversasLead]
      .reverse()
      .find(c => c.role === 'assistant');

    const ultimaPergunta = [...conversasLead]
      .reverse()
      .find(c => c.role === 'user' && c.created_at < ultimaRespostaIA?.created_at);

    if (ultimaRespostaIA && ultimaPergunta) {
      const isPositive =
        fbData.tipo === FeedbackTypes.THUMBS_UP ||
        fbData.tipo === FeedbackTypes.RATING && fbData.valor >= 4 ||
        fbData.tipo === FeedbackTypes.BROKER_APPROVED;

      const isNegative =
        fbData.tipo === FeedbackTypes.THUMBS_DOWN ||
        fbData.tipo === FeedbackTypes.RATING && fbData.valor <= 2 ||
        fbData.tipo === FeedbackTypes.BROKER_CORRECTED;

      let label = 'neutral';
      if (isPositive) label = 'preferred';
      if (isNegative) label = 'rejected';

      pares.push({
        prompt: ultimaPergunta.content,
        response: ultimaRespostaIA.content,
        label,
        feedback_type: fbData.tipo,
        feedback_value: fbData.valor,
        timestamp: fb.created_at,
      });
    }
  }

  const estatisticas = {
    total: pares.length,
    preferred: pares.filter(p => p.label === 'preferred').length,
    rejected: pares.filter(p => p.label === 'rejected').length,
    neutral: pares.filter(p => p.label === 'neutral').length,
    taxa_aprovacao: pares.length > 0
      ? (pares.filter(p => p.label === 'preferred').length / pares.length * 100).toFixed(1)
      : 0,
  };

  return { pares, estatisticas };
}

// ═══════════════════════════════════════════
// Métricas de Feedback
// ============================================================
export async function getFeedbackMetrics(tenantId, periodo = 30) {
  const desde = new Date(Date.now() - periodo * 24 * 60 * 60 * 1000).toISOString();

  const { data: eventos } = await supabase
    .from('eventos')
    .select('tipo, dados')
    .eq('tenant_id', tenantId)
    .like('tipo', 'feedback_%')
    .gte('created_at', desde);

  if (!eventos) return {};

  const metricas = {
    total_feedbacks: eventos.length,
    por_tipo: {},
    nps_estimado: 0,
    taxa_correcao: 0,
    qualidade_geral: 0,
  };

  let positivos = 0;
  let negativos = 0;

  for (const e of eventos) {
    const tipo = e.tipo.replace('feedback_', '');
    metricas.por_tipo[tipo] = (metricas.por_tipo[tipo] || 0) + 1;

    if (tipo === FeedbackTypes.THUMBS_UP || tipo === FeedbackTypes.BROKER_APPROVED) positivos++;
    if (tipo === FeedbackTypes.THUMBS_DOWN || tipo === FeedbackTypes.BROKER_CORRECTED) negativos++;
  }

  const total = positivos + negativos;
  if (total > 0) {
    metricas.nps_estimado = Math.round((positivos - negativos) / total * 100);
    metricas.qualidade_geral = Math.round(positivos / total * 100);
  }

  metricas.taxa_correcao = eventos.length > 0
    ? (metricas.por_tipo[FeedbackTypes.CORRECTION] || 0) / eventos.length * 100
    : 0;

  return metricas;
}
