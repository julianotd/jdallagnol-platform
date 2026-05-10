// ============================================================
// Workers — Processamento Assíncrono
// ============================================================
// Cada worker roda em processo separado (ou thread).
// BullMQ workers com retry, backoff, concurrency control.
// ============================================================

import { aiQueue, xmlQueue, notificationQueue, embeddingQueue, analyticsQueue } from '../queue/index.js';
import { executarPipeline } from '../pipeline/ai-pipeline.js';
import { respostaSegura } from '../pipeline/anti-hallucination.js';
import { syncXml, gerarEmbeddings } from '../services/xml-import.js';
import { routeCompletion, routeEmbedding } from '../pipeline/model-router.js';
import { carregarPerfilTenant, gerarSystemPrompt } from '../pipeline/tenant-profiles.js';
import { ConversationManager, detectBrokerRequest } from '../pipeline/human-takeover.js';
import { registrarUso, verificarLimite, calcularCusto } from '../cost/engine.js';
import { trackEvent } from '../services/analytics.js';
import { supabase } from '../lib/supabase.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'workers' });

// ═══════════════════════════════════════════
// AI Worker
// ═══════════════════════════════════════════
if (aiQueue.process) {
  aiQueue.process('process-chat', async (job) => {
    const { tenantId, leadId, mensagem, historico } = job.data;
    const inicio = Date.now();

    try {
      // 1. Verificar limites
      const limite = await verificarLimite(tenantId);
      if (!limite.dentro_limite) {
        log.warn('limit_exceeded', { tenantId, checks: limite.checks });
        return {
          resposta: 'Nosso sistema está temporariamente sobrecarregado. Por favor, tente novamente em alguns minutos ou entre em contato pelo WhatsApp.',
          erro: 'limite_excedido',
        };
      }

      // 2. Verificar se corretor assumiu
      const manager = await ConversationManager.load(leadId);
      if (!manager.canBotRespond()) {
        log.info('bot_blocked_by_broker', { leadId, state: manager.state });
        return { resposta: null, motivo: 'broker_active' };
      }

      // 3. Carregar perfil do tenant
      const { profile, tenant } = await carregarPerfilTenant(tenantId);

      // 4. Executar pipeline
      const resultado = await executarPipeline(tenantId, mensagem, historico, {
        _tenant_nome: tenant.nome,
        _rag_enabled: true,
        preferencias: {},
      });

      // 5. Anti-hallucination
      const respostaSeg = await respostaSegura(
        resultado.resposta,
        resultado.imoveis,
        tenantId,
        leadId
      );

      // 6. Registrar custo
      await registrarUso({
        tenantId,
        leadId,
        modelo: resultado.pipelineMeta.model,
        tokensIn: resultado.pipelineMeta.tokens_in || 0,
        tokensOut: resultado.pipelineMeta.tokens_out || 0,
        custoUsd: resultado.pipelineMeta.cost_usd || 0,
        etapa: 'chat_response',
        latenciaMs: Date.now() - inicio,
      });

      // 7. Tracking
      await trackEvent(tenantId, 'conversation_completed', {
        intent: resultado.intent.intent,
        imoveis: resultado.imoveis.length,
        score: resultado.score.total,
      }, leadId);

      return {
        resposta: respostaSeg,
        imoveis: resultado.imoveis,
        intent: resultado.intent,
        score: resultado.score,
        pipelineMeta: resultado.pipelineMeta,
      };

    } catch (err) {
      log.error('ai_worker_error', { error: err.message, leadId });
      throw err;
    }
  });
}

// ═══════════════════════════════════════════
// XML Sync Worker
// ═══════════════════════════════════════════
if (xmlQueue.process) {
  xmlQueue.process('sync-xml', async (job) => {
    const { tenantId, xmlContent, fonte } = job.data;

    log.info('xml_sync_start', { tenantId, fonte });

    try {
      const resultado = await syncXml(tenantId, xmlContent, fonte);

      // Gerar embeddings para novos imóveis
      if (resultado.importados > 0 || resultado.atualizados > 0) {
        await embeddingQueue.add('batch-embeddings', { tenantId });
      }

      log.info('xml_sync_complete', { tenantId, ...resultado });
      return resultado;

    } catch (err) {
      log.error('xml_sync_error', { tenantId, error: err.message });
      throw err;
    }
  });
}

// ═══════════════════════════════════════════
// Embedding Worker
// ═══════════════════════════════════════════
if (embeddingQueue.process) {
  embeddingQueue.process('batch-embeddings', async (job) => {
    const { tenantId } = job.data;

    log.info('embedding_batch_start', { tenantId });

    try {
      // Buscar imóveis sem embedding
      const { data: imoveis } = await supabase
        .from('imoveis')
        .select('id, titulo, tipo, bairro, cidade, descricao, caracteristicas, valor, quartos, area_total, padrao, estilo')
        .eq('tenant_id', tenantId)
        .eq('ativo', true);

      if (!imoveis || imoveis.length === 0) return { gerados: 0 };

      const { data: existentes } = await supabase
        .from('imoveis_embeddings')
        .select('imovel_id')
        .eq('tenant_id', tenantId);

      const idsComEmbedding = new Set((existentes || []).map(e => e.imovel_id));
      const paraGerar = imoveis.filter(i => !idsComEmbedding.has(i.id));

      if (paraGerar.length === 0) return { gerados: 0 };

      const BATCH = 20;
      let gerados = 0;

      for (let i = 0; i < paraGerar.length; i += BATCH) {
        const batch = paraGerar.slice(i, i + BATCH);
        const texts = batch.map(im => {
          const carac = Array.isArray(im.caracteristicas) ? im.caracteristicas.join(', ') : '';
          return `${im.titulo}. ${im.tipo} em ${im.bairro}, ${im.cidade}. ${im.quartos} quartos, ${im.area_total}m². ${carac ? `Características: ${carac}. ` : ''}${im.descricao || ''}`;
        });

        const result = await routeEmbedding(texts);

        for (let j = 0; j < batch.length; j++) {
          await supabase
            .from('imoveis_embeddings')
            .upsert({
              imovel_id: batch[j].id,
              tenant_id: tenantId,
              embedding: JSON.stringify(result.embeddings[j]),
              source_text: texts[j],
            }, { onConflict: 'imovel_id' });
          gerados++;
        }

        // Registrar custo
        await registrarUso({
          tenantId,
          modelo: result.model,
          tokensIn: texts.join('').length / 4,
          custoUsd: result.cost_usd,
          etapa: 'embedding_generation',
        });
      }

      log.info('embedding_batch_complete', { tenantId, gerados });
      return { gerados };

    } catch (err) {
      log.error('embedding_batch_error', { tenantId, error: err.message });
      throw err;
    }
  });
}

// ═══════════════════════════════════════════
// Notification Worker
// ═══════════════════════════════════════════
if (notificationQueue.process) {
  notificationQueue.process('send-notification', async (job) => {
    const { tenantId, tipo, dados } = job.data;

    try {
      if (tipo === 'whatsapp') {
        const { enviarMensagem } = await import('../lib/whatsapp.js');
        await enviarMensagem(dados.numero, dados.mensagem);
      } else if (tipo === 'corretor') {
        const { notificarCorretor } = await import('../lib/whatsapp.js');
        await notificarCorretor(dados.mensagem);
      }

      log.info('notification_sent', { tenantId, tipo });
      return { sucesso: true };

    } catch (err) {
      log.error('notification_error', { tenantId, tipo, error: err.message });
      throw err;
    }
  });

  notificationQueue.process('follow-up', async (job) => {
    const { tenantId, leadId, template } = job.data;

    try {
      const { data: lead } = await supabase
        .from('leads')
        .select('*')
        .eq('id', leadId)
        .single();

      if (!lead || lead.status === 'convertido' || lead.status === 'perdido') {
        return { skipped: true, motivo: 'lead_ja_convertido' };
      }

      // Gerar mensagem de follow-up
      const { gerarFollowUp } = await import('../lib/openai.js');
      const mensagem = await gerarFollowUp(lead, template);

      // Enviar
      if (lead.whatsapp) {
        const { enviarMensagem } = await import('../lib/whatsapp.js');
        await enviarMensagem(lead.whatsapp, mensagem);
      }

      log.info('followup_sent', { tenantId, leadId, template });
      return { sucesso: true };

    } catch (err) {
      log.error('followup_error', { tenantId, leadId, error: err.message });
      throw err;
    }
  });
}

// ═══════════════════════════════════════════
// Analytics Worker
// ═══════════════════════════════════════════
if (analyticsQueue.process) {
  analyticsQueue.process('track-event', async (job) => {
    const { tenantId, evento, dados } = job.data;

    try {
      await supabase
        .from('eventos')
        .insert({
          tenant_id: tenantId,
          tipo: evento,
          dados,
        });
    } catch (err) {
      log.error('analytics_event_error', { error: err.message });
    }
  });
}

// ═══════════════════════════════════════════
// Start Workers
// ═══════════════════════════════════════════
export function startWorkers() {
  log.info('workers_started', {
    redis: !!process.env.REDIS_URL,
    queues: ['ai-processing', 'xml-sync', 'notifications', 'embeddings', 'analytics'],
  });
}
