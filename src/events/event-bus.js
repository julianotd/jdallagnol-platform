// ============================================================
// Event Bus — Event-driven Architecture
// ============================================================
// Eventos tipados, decoupled, replayable.
// Cada evento é imutável e auditável.
// ============================================================

import { createLogger } from '../services/analytics.js';
import { supabase } from '../lib/supabase.js';

const log = createLogger({ service: 'events' });

// ═══════════════════════════════════════════
// Event Types (tipados)
// ═══════════════════════════════════════════
export const EventTypes = {
  // Lead lifecycle
  LEAD_CREATED: 'lead.created',
  LEAD_SCORED: 'lead.scored',
  LEAD_ASSIGNED: 'lead.assigned',
  LEAD_QUALIFIED: 'lead.qualified',
  LEAD_CONVERTED: 'lead.converted',
  LEAD_LOST: 'lead.lost',

  // Conversation
  CONVERSATION_STARTED: 'conversation.started',
  CONVERSATION_MESSAGE: 'conversation.message',
  CONVERSATION_COMPLETED: 'conversation.completed',

  // Property
  PROPERTY_VIEWED: 'property.viewed',
  PROPERTY_RECOMMENDED: 'property.recommended',
  PROPERTY_MATCHED: 'property.matched',

  // Scheduling
  VISIT_SCHEDULED: 'visit.scheduled',
  VISIT_CONFIRMED: 'visit.confirmed',
  VISIT_COMPLETED: 'visit.completed',
  VISIT_CANCELLED: 'visit.cancelled',
  VISIT_NO_SHOW: 'visit.no_show',

  // Broker
  BROKER_NOTIFIED: 'broker.notified',
  BROKER_RESPONDED: 'broker.responded',
  BROKER_REASSIGNED: 'broker.reassigned',

  // AI Pipeline
  AI_INTENT_DETECTED: 'ai.intent_detected',
  AI_ENTITIES_EXTRACTED: 'ai.entities_extracted',
  AI_RESPONSE_GENERATED: 'ai.response_generated',
  AI_RAG_QUERY: 'ai.rag_query',
  AI_HALLUCINATION_BLOCKED: 'ai.hallucination_blocked',

  // System
  SYSTEM_XML_SYNC: 'system.xml_sync',
  SYSTEM_EMBEDDING_GENERATED: 'system.embedding_generated',
  SYSTEM_RATE_LIMIT: 'system.rate_limit',
  SYSTEM_ERROR: 'system.error',
};

// ═══════════════════════════════════════════
// Event Bus (in-process, expandable to Redis)
// ═══════════════════════════════════════════
class EventBus {
  constructor() {
    this.listeners = new Map();
    this.history = [];
    this.maxHistory = 1000;
  }

  // Registrar listener
  on(eventType, handler, options = {}) {
    if (!this.listeners.has(eventType)) {
      this.listeners.set(eventType, []);
    }
    this.listeners.get(eventType).push({
      handler,
      priority: options.priority || 0,
      once: options.once || false,
    });
    // Ordenar por prioridade
    this.listeners.get(eventType).sort((a, b) => b.priority - a.priority);
  }

  // Emitir evento
  async emit(eventType, data = {}) {
    const event = {
      id: crypto.randomUUID(),
      type: eventType,
      data,
      timestamp: new Date().toISOString(),
    };

    // Persistir no histórico
    this.history.push(event);
    if (this.history.length > this.maxHistory) {
      this.history = this.history.slice(-this.maxHistory);
    }

    // Log estruturado
    log.info('event', { event_type: eventType, event_id: event.id });

    // Executar listeners
    const listeners = this.listeners.get(eventType) || [];
    const results = [];

    for (const listener of listeners) {
      try {
        const result = await listener.handler(event);
        results.push(result);

        if (listener.once) {
          const idx = this.listeners.get(eventType).indexOf(listener);
          if (idx > -1) this.listeners.get(eventType).splice(idx, 1);
        }
      } catch (err) {
        log.error('event_handler_error', {
          event_type: eventType,
          error: err.message,
        });
      }
    }

    // Persistir no banco (async, non-blocking)
    this.persistEvent(event).catch(() => {});

    return results;
  }

  // Persistir evento no Supabase
  async persistEvent(event) {
    try {
      await supabase
        .from('eventos')
        .insert({
          tenant_id: event.data.tenantId,
          lead_id: event.data.leadId || null,
          tipo: event.type,
          dados: {
            ...event.data,
            event_id: event.id,
          },
        });
    } catch (err) {
      // Silencioso — não queremos que falha de persistência quebre o fluxo
    }
  }

  // Listar listeners
  listeners(eventType) {
    return this.listeners.get(eventType) || [];
  }

  // Histórico
  getHistory(filter = {}) {
    let events = [...this.history];
    if (filter.type) events = events.filter(e => e.type === filter.type);
    if (filter.since) events = events.filter(e => new Date(e.timestamp) >= new Date(filter.since));
    if (filter.limit) events = events.slice(-filter.limit);
    return events;
  }
}

// Singleton
export const eventBus = new EventBus();

// ═══════════════════════════════════════════
// Event Handlers (registrar automaticamente)
// ═══════════════════════════════════════════

// Quando lead é criado → distribuir para corretor
eventBus.on(EventTypes.LEAD_CREATED, async (event) => {
  const { distribuirLead } = await import('../services/broker.js');
  const corretor = await distribuirLead(event.data.lead);
  if (corretor) {
    eventBus.emit(EventTypes.LEAD_ASSIGNED, {
      tenantId: event.data.tenantId,
      leadId: event.data.lead.id,
      corretorId: corretor.id,
      corretorNome: corretor.nome,
    });
  }
}, { priority: 10 });

// Quando lead é atribuído → notificar corretor
eventBus.on(EventTypes.LEAD_ASSIGNED, async (event) => {
  const { notificarCorretor, msgLeadCapturado } = await import('../lib/whatsapp.js');
  const { getLeadPorId } = await import('../lib/supabase.js');

  try {
    const lead = await getLeadPorId(event.data.leadId);
    if (lead) {
      await notificarCorretor(msgLeadCapturado(lead));
    }
  } catch (err) {
    log.error('broker_notification_failed', { error: err.message });
  }
}, { priority: 5 });

// Quando conversa termina → atualizar score
eventBus.on(EventTypes.CONVERSATION_COMPLETED, async (event) => {
  const { calcularScore } = await import('../pipeline/ai-pipeline.js');
  const { atualizarLead, getLeadPorId } = await import('../lib/supabase.js');

  try {
    const lead = await getLeadPorId(event.data.leadId);
    if (lead) {
      const score = calcularScore(lead, event.data.entities || {}, event.data.intent || {});
      await atualizarLead(lead.id, {
        score: score.total,
        score_detalhes: score.detalhes,
      });
      eventBus.emit(EventTypes.LEAD_SCORED, {
        tenantId: event.data.tenantId,
        leadId: lead.id,
        score: score.total,
      });
    }
  } catch (err) {
    log.error('score_update_failed', { error: err.message });
  }
}, { priority: 3 });

// Quando imóvel é recomendado → salvar match
eventBus.on(EventTypes.PROPERTY_MATCHED, async (event) => {
  const { salvarRecomendacao } = await import('../lib/supabase.js');
  try {
    await salvarRecomendacao(
      event.data.leadId,
      event.data.imovelId,
      event.data.score,
      event.data.motivo
    );
  } catch (err) {
    log.error('recommendation_save_failed', { error: err.message });
  }
});

// ═══════════════════════════════════════════
// Helper para emitir eventos com contexto
// ═══════════════════════════════════════════
export function createEmitter(tenantId, leadId = null) {
  return {
    emit: (type, data = {}) => eventBus.emit(type, {
      ...data,
      tenantId,
      leadId,
    }),
  };
}
