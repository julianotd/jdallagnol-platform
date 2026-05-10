// ============================================================
// Autonomous Workflow Engine
// ============================================================
// Lead quente → qualifica → agenda → notifica → follow-up → resume
// Tudo automático. Humano só para decisão final.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { eventBus, EventTypes } from '../events/event-bus.js';
import { preverConversao, melhorHorarioContato, melhorCorretor } from '../conversion/index.js';
import { distribuirLead } from '../services/broker.js';
import { enqueueNotification, enqueueFollowUp } from '../queue/index.js';
import { resumirLeadParaCorretor, gerarFollowUpPersonalizado } from '../copilot/index.js';
import { registrarFeedbackImplicito, FeedbackTypes } from '../feedback/index.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'workflows' });

// ═══════════════════════════════════════════
// Workflow Registry
// ============================================================
const WORKFLOWS = {
  // ── Lead Quente → Fechamento ──
  'hot-lead-pipeline': {
    nome: 'Pipeline Lead Quente',
    descricao: 'Lead com alta probabilidade de conversão → ação automática',
    trigger: 'lead.hot',
    steps: [
      'qualificar',
      'distribuir_corretor',
      'notificar_corretor',
      'resumir_para_corretor',
      'agendar_followup',
    ],
    ativo: true,
  },

  // ── Risco de Abandono ──
  'churn-prevention': {
    nome: 'Prevenção de Abandono',
    descricao: 'Lead com risco alto de abandono → reengajamento',
    trigger: 'lead.churn_risk',
    steps: [
      'gerar_mensagem_reengajamento',
      'enviar_whatsapp',
      'agendar_followup_2',
    ],
    ativo: true,
  },

  // ── Pós-Visita ──
  'post-visit': {
    nome: 'Pós-Visita',
    descricao: 'Após visita realizada → follow-up e feedback',
    trigger: 'visit.completed',
    steps: [
      'aguardar_2h',
      'enviar_feedback_request',
      'gerar_alternativas',
      'notificar_corretor_resultado',
    ],
    ativo: true,
  },

  // ── Novo Lead ──
  'new-lead': {
    nome: 'Novo Lead',
    descricao: 'Lead acabou de chegar → boas-vindas e qualificação',
    trigger: 'lead.created',
    steps: [
      'enviar_boas_vindas',
      'iniciar_qualificacao',
      'distribuir_corretor',
    ],
    ativo: true,
  },

  // ── Lead Frio → Reativação ──
  'cold-lead-reactivation': {
    nome: 'Reativação de Lead Frio',
    descricao: 'Lead sem interação há dias → reativação',
    trigger: 'lead.cold',
    steps: [
      'verificar_novos_imoveis',
      'gerar_mensagem_novos_imoveis',
      'enviar_whatsapp',
    ],
    ativo: true,
  },

  // ── Financiamento ──
  'financing-journey': {
    nome: 'Jornada de Financiamento',
    descricao: 'Lead com interesse em financiamento → acompanhamento',
    trigger: 'lead.financing_interest',
    steps: [
      'enviar_simulacao',
      'agendar_consulta_financeira',
      'acompanhar_documentos',
    ],
    ativo: true,
  },
};

// ═══════════════════════════════════════════
// Workflow Engine
// ============================================================
export async function executarWorkflow(workflowId, contexto) {
  const workflow = WORKFLOWS[workflowId];
  if (!workflow || !workflow.ativo) {
    log.warn('workflow_not_found', { workflowId });
    return null;
  }

  log.info('workflow_started', { workflowId, lead_id: contexto.leadId });

  const resultado = {
    workflow: workflowId,
    lead_id: contexto.leadId,
    steps_executados: [],
    steps_falhados: [],
    inicio: new Date().toISOString(),
  };

  for (const step of workflow.steps) {
    try {
      log.info('workflow_step', { workflowId, step, lead_id: contexto.leadId });

      const stepResult = await executarStep(step, contexto);
      resultado.steps_executados.push({
        step,
        sucesso: true,
        resultado: stepResult,
        timestamp: new Date().toISOString(),
      });

      // Se o step retornou dados, adicionar ao contexto
      if (stepResult) {
        contexto = { ...contexto, ...stepResult };
      }
    } catch (err) {
      log.error('workflow_step_failed', { workflowId, step, error: err.message });
      resultado.steps_falhados.push({
        step,
        erro: err.message,
        timestamp: new Date().toISOString(),
      });

      // Continuar mesmo com falha (best-effort)
      continue;
    }
  }

  resultado.fim = new Date().toISOString();
  resultado.duracao_ms = new Date(resultado.fim) - new Date(resultado.inicio);
  resultado.sucesso = resultado.steps_falhados.length === 0;

  // Registrar resultado
  await supabase
    .from('eventos')
    .insert({
      tenant_id: contexto.tenantId,
      lead_id: contexto.leadId,
      tipo: 'workflow_completed',
      dados: resultado,
    });

  log.info('workflow_completed', {
    workflowId,
    lead_id: contexto.leadId,
    sucesso: resultado.sucesso,
    steps: resultado.steps_executados.length,
    falhas: resultado.steps_falhados.length,
  });

  return resultado;
}

// ═══════════════════════════════════════════
// Step Executor
// ============================================================
async function executarStep(step, ctx) {
  switch (step) {
    // ── Qualificação ──
    case 'qualificar': {
      const predicao = await preverConversao(ctx.leadId);
      return { predicao };
    }

    // ── Distribuição ──
    case 'distribuir_corretor': {
      const { data: lead } = await supabase
        .from('leads')
        .select('*')
        .eq('id', ctx.leadId)
        .single();
      if (lead) {
        const corretor = await distribuirLead(lead);
        return { corretor };
      }
      return null;
    }

    // ── Notificação Corretor ──
    case 'notificar_corretor': {
      const resumo = await resumirLeadParaCorretor(ctx.leadId);
      await enqueueNotification(ctx.tenantId, 'corretor', {
        mensagem: `🔥 *Lead Quente!*\n\n${resumo.resumo}`,
      });
      return { resumo };
    }

    // ── Resumo para Corretor ──
    case 'resumir_para_corretor': {
      const resumo = await resumirLeadParaCorretor(ctx.leadId);
      return { resumo_lead: resumo };
    }

    // ── Follow-up ──
    case 'agendar_followup': {
      const horario = await melhorHorarioContato(ctx.leadId);
      const horasDelay = horario.horario === 'manha' ? 12 : horario.horario === 'tarde' ? 6 : 18;
      await enqueueFollowUp(ctx.tenantId, ctx.leadId, 'pos_qualificacao',
        new Date(Date.now() + horasDelay * 3600000).toISOString()
      );
      return { followup_agendado: true, horario: horario.horario };
    }

    case 'agendar_followup_2': {
      await enqueueFollowUp(ctx.tenantId, ctx.leadId, 'reengajamento',
        new Date(Date.now() + 48 * 3600000).toISOString()
      );
      return { followup_agendado: true };
    }

    // ── Mensagens ──
    case 'enviar_boas_vindas': {
      const { data: lead } = await supabase
        .from('leads')
        .select('whatsapp, nome')
        .eq('id', ctx.leadId)
        .single();

      if (lead?.whatsapp) {
        const msg = lead.nome
          ? `Olá ${lead.nome}! 👋 Bem-vindo à J.Dall'Agnol Imóveis. Como posso ajudar?`
          : `Olá! 👋 Bem-vindo à J.Dall'Agnol Imóveis. Como posso ajudar a encontrar seu imóvel ideal?`;

        await enqueueNotification(ctx.tenantId, 'whatsapp', {
          numero: lead.whatsapp,
          mensagem: msg,
        });
      }
      return null;
    }

    case 'gerar_mensagem_reengajamento': {
      const followup = await gerarFollowUpPersonalizado(ctx.leadId, 'reengajamento');
      return { mensagem: followup.mensagem };
    }

    case 'enviar_whatsapp': {
      const { data: lead } = await supabase
        .from('leads')
        .select('whatsapp')
        .eq('id', ctx.leadId)
        .single();

      if (lead?.whatsapp && ctx.mensagem) {
        await enqueueNotification(ctx.tenantId, 'whatsapp', {
          numero: lead.whatsapp,
          mensagem: ctx.mensagem,
        });
      }
      return null;
    }

    case 'enviar_feedback_request': {
      const { data: lead } = await supabase
        .from('leads')
        .select('whatsapp, nome')
        .eq('id', ctx.leadId)
        .single();

      if (lead?.whatsapp) {
        await enqueueNotification(ctx.tenantId, 'whatsapp', {
          numero: lead.whatsapp,
          mensagem: `Olá${lead.nome ? `, ${lead.nome}` : ''}! 😊 Como foi a visita ao imóvel? O que achou? Posso ajudar com mais opções se precisar.`,
        });
      }
      return null;
    }

    case 'gerar_alternativas': {
      const { data: recomendacoes } = await supabase
        .from('recomendacoes')
        .select('imovel_id, imoveis(titulo, valor, bairro)')
        .eq('lead_id', ctx.leadId)
        .order('score', { ascending: false })
        .limit(3);
      return { alternativas: recomendacoes || [] };
    }

    case 'notificar_corretor_resultado': {
      const { data: lead } = await supabase
        .from('leads')
        .select('nome, status')
        .eq('id', ctx.leadId)
        .single();

      await enqueueNotification(ctx.tenantId, 'corretor', {
        mensagem: `📋 *Atualização Lead*\n${lead?.nome || 'Cliente'} — Status: ${lead?.status || 'atualizado'}`,
      });
      return null;
    }

    case 'iniciar_qualificacao': {
      // A qualificação acontece naturalmente via chat
      return null;
    }

    case 'verificar_novos_imoveis': {
      const { data: lead } = await supabase
        .from('leads')
        .select('preferencias')
        .eq('id', ctx.leadId)
        .single();

      if (!lead?.preferencias) return { novos_imoveis: [] };

      const { data: imoveis } = await supabase
        .from('imoveis')
        .select('id, titulo, valor, bairro')
        .eq('tenant_id', ctx.tenantId)
        .eq('ativo', true)
        .gte('created_at', new Date(Date.now() + 7 * 86400000).toISOString())
        .limit(3);

      return { novos_imoveis: imoveis || [] };
    }

    case 'gerar_mensagem_novos_imoveis': {
      if (ctx.novos_imoveis?.length > 0) {
        const lista = ctx.novos_imoveis
          .map(i => `• ${i.titulo} — ${i.bairro} — R$ ${Number(i.valor).toLocaleString('pt-BR')}`)
          .join('\n');
        return {
          mensagem: `Olá! 😊 Encontrei novos imóveis que podem te interessar:\n\n${lista}\n\nQuer saber mais sobre algum deles?`,
        };
      }
      return { mensagem: null };
    }

    case 'aguardar_2h': {
      // Em produção: usar delay da queue
      return null;
    }

    case 'enviar_simulacao': {
      // TODO: integração com API de financiamento
      return null;
    }

    case 'agendar_consulta_financeira': {
      // TODO: integração Google Calendar
      return null;
    }

    case 'acompanhar_documentos': {
      return null;
    }

    default:
      log.warn('unknown_step', { step });
      return null;
  }
}

// ═══════════════════════════════════════════
// Registrar Event Listeners
// ============================================================
export function registrarWorkflowListeners() {
  // Lead quente → pipeline automático
  eventBus.on('lead.hot', async (event) => {
    await executarWorkflow('hot-lead-pipeline', {
      tenantId: event.data.tenantId,
      leadId: event.data.leadId,
    });
  });

  // Risco de abandono → reengajamento
  eventBus.on('lead.churn_risk', async (event) => {
    await executarWorkflow('churn-prevention', {
      tenantId: event.data.tenantId,
      leadId: event.data.leadId,
    });
  });

  // Lead criado → boas-vindas
  eventBus.on(EventTypes.LEAD_CREATED, async (event) => {
    await executarWorkflow('new-lead', {
      tenantId: event.data.tenantId,
      leadId: event.data.lead.id,
    });
  });

  // Visita concluída → pós-visita
  eventBus.on(EventTypes.VISIT_COMPLETED, async (event) => {
    await executarWorkflow('post-visit', {
      tenantId: event.data.tenantId,
      leadId: event.data.leadId,
    });
  });

  log.info('workflow_listeners_registered');
}

// ═══════════════════════════════════════════
// Listar Workflows
// ============================================================
export function listarWorkflows() {
  return Object.entries(WORKFLOWS).map(([id, w]) => ({
    id,
    ...w,
  }));
}
