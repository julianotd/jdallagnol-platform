// ============================================================
// Human Takeover — State Machine
// ============================================================
// Estados: BOT → WAITING_BROKER → BROKER_ACTIVE → BOT_ASSISTED → CLOSED
// Evita que IA e corretor respondam ao mesmo tempo.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { createLogger } from '../services/analytics.js';
import { eventBus, EventTypes } from '../events/event-bus.js';

const log = createLogger({ service: 'takeover' });

// ═══════════════════════════════════════════
// Estados
// ═══════════════════════════════════════════
export const ConversationState = {
  BOT: 'bot',                    // IA respondendo
  WAITING_BROKER: 'waiting',     // Lead pediu corretor, aguardando
  BROKER_ACTIVE: 'broker',       // Corretor assumiu conversa
  BOT_ASSISTED: 'assisted',      // IA ajuda corretor (sugestões)
  CLOSED: 'closed',              // Conversa encerrada
};

// ═══════════════════════════════════════════
// Transições válidas
// ═══════════════════════════════════════════
const TRANSITIONS = {
  [ConversationState.BOT]: [ConversationState.WAITING_BROKER, ConversationState.CLOSED],
  [ConversationState.WAITING_BROKER]: [ConversationState.BROKER_ACTIVE, ConversationState.BOT],
  [ConversationState.BROKER_ACTIVE]: [ConversationState.BOT_ASSISTED, ConversationState.BOT, ConversationState.CLOSED],
  [ConversationState.BOT_ASSISTED]: [ConversationState.BROKER_ACTIVE, ConversationState.BOT, ConversationState.CLOSED],
  [ConversationState.CLOSED]: [ConversationState.BOT], // Reabrir
};

// ═══════════════════════════════════════════
// State Manager
// ═══════════════════════════════════════════
export class ConversationManager {
  constructor(leadId, tenantId) {
    this.leadId = leadId;
    this.tenantId = tenantId;
    this.state = ConversationState.BOT;
    this.brokerId = null;
    this.stateHistory = [];
    this.lastActivity = Date.now();
    this.timeout = null;
  }

  // Carregar estado do banco
  static async load(leadId) {
    const { data: lead } = await supabase
      .from('leads')
      .select('id, tenant_id, corretor_id, status')
      .eq('id', leadId)
      .single();

    if (!lead) throw new Error('Lead não encontrado');

    const manager = new ConversationManager(leadId, lead.tenant_id);
    manager.brokerId = lead.corretor_id;

    // Mapear status para estado
    const stateMap = {
      'novo': ConversationState.BOT,
      'contatado': ConversationState.BOT,
      'qualificado': ConversationState.WAITING_BROKER,
      'visita_agendada': ConversationState.BROKER_ACTIVE,
      'em_negociacao': ConversationState.BROKER_ACTIVE,
    };
    manager.state = stateMap[lead.status] || ConversationState.BOT;

    return manager;
  }

  // Transição de estado
  async transition(newState, metadata = {}) {
    const validTransitions = TRANSITIONS[this.state] || [];
    if (!validTransitions.includes(newState)) {
      log.warn('invalid_transition', {
        from: this.state,
        to: newState,
        lead_id: this.leadId,
      });
      return false;
    }

    const oldState = this.state;
    this.state = newState;
    this.lastActivity = Date.now();

    this.stateHistory.push({
      from: oldState,
      to: newState,
      at: new Date().toISOString(),
      ...metadata,
    });

    // Atualizar banco
    const statusMap = {
      [ConversationState.BOT]: 'contatado',
      [ConversationState.WAITING_BROKER]: 'qualificado',
      [ConversationState.BROKER_ACTIVE]: 'em_negociacao',
      [ConversationState.BOT_ASSISTED]: 'em_negociacao',
      [ConversationState.CLOSED]: 'convertido',
    };

    await supabase
      .from('leads')
      .update({
        status: statusMap[newState] || 'contatado',
        updated_at: new Date().toISOString(),
      })
      .eq('id', this.leadId);

    log.info('state_transition', {
      lead_id: this.leadId,
      from: oldState,
      to: newState,
    });

    return true;
  }

  // Verificar se IA pode responder
  canBotRespond() {
    return [ConversationState.BOT, ConversationState.BOT_ASSISTED].includes(this.state);
  }

  // Verificar se corretor pode responder
  canBrokerRespond() {
    return [ConversationState.BROKER_ACTIVE, ConversationState.BOT_ASSISTED, ConversationState.WAITING_BROKER].includes(this.state);
  }

  // Solicitar takeover do corretor
  async requestBrokerTakeover(reason = 'cliente_solicitou') {
    const success = await this.transition(ConversationState.WAITING_BROKER, { reason });
    if (success) {
      eventBus.emit(EventTypes.BROKER_NOTIFIED, {
        tenantId: this.tenantId,
        leadId: this.leadId,
        reason,
      });
    }
    return success;
  }

  // Corretor assume
  async brokerTakeover(brokerId) {
    this.brokerId = brokerId;
    return this.transition(ConversationState.BROKER_ACTIVE, { brokerId });
  }

  // Corretor devolve para IA
  async returnToBot() {
    return this.transition(ConversationState.BOT, { returnedBy: this.brokerId });
  }

  // Fechar conversa
  async close(reason = 'concluido') {
    return this.transition(ConversationState.CLOSED, { reason });
  }

  // Timeout: corretor não respondeu → voltar para IA
  setupTimeout(timeoutMs = 5 * 60 * 1000) {
    this.clearTimeout();
    this.timeout = setTimeout(async () => {
      if (this.state === ConversationState.WAITING_BROKER) {
        log.warn('broker_timeout', { lead_id: this.leadId });
        await this.returnToBot();
      }
    }, timeoutMs);
  }

  clearTimeout() {
    if (this.timeout) {
      clearTimeout(this.timeout);
      this.timeout = null;
    }
  }

  // Status
  getStatus() {
    return {
      state: this.state,
      brokerId: this.brokerId,
      canBotRespond: this.canBotRespond(),
      canBrokerRespond: this.canBrokerRespond(),
      lastActivity: this.lastActivity,
      history: this.stateHistory,
    };
  }
}

// ═══════════════════════════════════════════
// Middleware: verificar se IA pode responder
// ═══════════════════════════════════════════
export async function checkCanBotRespond(leadId) {
  const manager = await ConversationManager.load(leadId);
  return manager.canBotRespond();
}

// ═══════════════════════════════════════════
// Detectar pedido de corretor na mensagem
// ═══════════════════════════════════════════
export function detectBrokerRequest(mensagem) {
  const m = mensagem.toLowerCase();
  const patterns = [
    /falar com (?:o )?(?:corretor|atendente|humano|pessoa)/,
    /(?:quero|quero falar com) (?:um )?(?:corretor|atendente)/,
    /(?:chamar|transferir|passar para) (?:o )?(?:corretor|atendente)/,
    /(?:não quero|cansado de) (?:robo|bot|máquina|ia)/,
    /(?:atendimento|falar) humano/,
  ];

  return patterns.some(p => p.test(m));
}

// ═══════════════════════════════════════════
// Detectar pedido de voltar para IA
// ═══════════════════════════════════════════
export function detectReturnToBot(mensagem) {
  const m = mensagem.toLowerCase();
  const patterns = [
    /(?:voltar|volta) (?:para|pro) (?:bot|ia|automático)/,
    /(?:pode|pode me ajudar)/,
    /(?:outra|novamente) (?:pergunta|dúvida)/,
  ];

  return patterns.some(p => p.test(m));
}
