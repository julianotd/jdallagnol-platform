// ============================================================
// Chat Route v2 — Pipeline IA completo
// ============================================================
import { Router } from 'express';
import { executarPipeline } from '../pipeline/ai-pipeline.js';
import {
  criarLead, atualizarLead, getLeadPorWhatsApp, getLeadPorId,
  salvarConversa, getHistoricoConversa, salvarRecomendacao
} from '../lib/supabase.js';
import { distribuirLead } from '../services/broker.js';
import { trackEvent } from '../services/analytics.js';
import { notificarCorretor, msgLeadCapturado } from '../lib/whatsapp.js';
import { chatRateLimit, sanitizeInput } from '../middleware/security.js';
import { createLogger } from '../services/analytics.js';

export const chatRouter = Router();
const log = createLogger({ service: 'chat' });

// POST /api/chat
chatRouter.post('/', sanitizeInput, chatRateLimit, async (req, res) => {
  const inicio = Date.now();

  try {
    const { mensagem, lead_id, whatsapp, nome, tenant_id } = req.body;
    const tenantId = req.tenantId || tenant_id;

    if (!mensagem?.trim()) {
      return res.status(400).json({ error: 'Mensagem é obrigatória' });
    }

    // 1. Buscar ou criar lead
    let lead = null;
    if (lead_id) {
      lead = await getLeadPorId(lead_id);
    } else if (whatsapp) {
      lead = await getLeadPorWhatsApp(whatsapp);
      if (!lead) {
        lead = await criarLead({
          tenant_id: tenantId,
          whatsapp,
          nome: nome || null,
          fonte: 'site',
          preferencias: {},
          consentimento: true,
          consentimento_em: new Date().toISOString(),
        });
        // Distribuir para corretor
        distribuirLead(lead).catch(err =>
          log.error('Erro ao distribuir lead', { error: err.message })
        );
        trackEvent(tenantId, 'lead_created', { fonte: 'site' }, lead.id);
      }
    } else {
      lead = await criarLead({
        tenant_id: tenantId,
        fonte: 'site',
        preferencias: {},
      });
    }

    // Enriquecer lead com dados do tenant
    lead._tenant_nome = req.body.tenant_nome || 'J.Dall\'Agnol Imóveis';
    lead._rag_enabled = true;

    // 2. Buscar histórico
    const historico = await getHistoricoConversa(lead.id, 16);
    lead._conversas_count = historico.length;

    // 3. Salvar mensagem do usuário
    await salvarConversa(lead.id, 'user', mensagem);

    // 4. Executar pipeline IA completo
    const resultado = await executarPipeline(
      tenantId,
      mensagem,
      historico,
      lead
    );

    // 5. Salvar resposta com metadata do pipeline
    await salvarConversa(lead.id, 'assistant', resultado.resposta, resultado.pipelineMeta);

    // 6. Atualizar preferências do lead
    if (Object.keys(resultado.entities).length > 0) {
      const preferenciasAtualizadas = {
        ...lead.preferencias,
        ...resultado.entities,
      };
      await atualizarLead(lead.id, {
        preferencias: preferenciasAtualizadas,
        score: resultado.score.total,
        score_detalhes: resultado.score.detalhes,
        last_contact: new Date().toISOString(),
      });
    }

    // 7. Salvar recomendações
    for (const imovel of resultado.imoveis.slice(0, 3)) {
      await salvarRecomendacao(
        lead.id,
        imovel.id || imovel.imovel_id,
        imovel.match_score || 80,
        `Match via ${imovel.match_method || 'filter'}`
      );
    }

    // 8. Se quer agendar → distribuir + notificar
    if (resultado.intent.intent === 'scheduling') {
      await atualizarLead(lead.id, { status: 'qualificado' });
      const corretor = await distribuirLead(lead);
      if (corretor) {
        notificarCorretor(msgLeadCapturado({
          ...lead,
          status: 'Solicitação de agendamento',
        })).catch(err =>
          log.error('Erro ao notificar corretor', { error: err.message })
        );
      }
      trackEvent(tenantId, 'scheduling_request', {}, lead.id);
    }

    // 9. Tracking
    trackEvent(tenantId, 'chat_message', {
      intent: resultado.intent.intent,
      imoveis_retornados: resultado.imoveis.length,
      pipeline_ms: resultado.pipelineMeta.latency_ms,
    }, lead.id);

    // 10. Responder
    const latenciaTotal = Date.now() - inicio;
    log.info('Chat response', {
      lead_id: lead.id,
      intent: resultado.intent.intent,
      imoveis: resultado.imoveis.length,
      latency_ms: latenciaTotal,
    });

    res.json({
      resposta: resultado.resposta,
      lead_id: lead.id,
      imoveis: resultado.imoveis.slice(0, 3).map(i => ({
        id: i.id || i.imovel_id,
        titulo: i.titulo,
        tipo: i.tipo,
        bairro: i.bairro,
        valor: i.valor,
        quartos: i.quartos,
        area: i.area_total,
        imagem: i.imagens?.[0] || i.imagem || null,
        tag: i.finalidade === 'venda' ? 'Venda' : 'Aluguel',
        match_score: i.match_score,
      })),
      sugestoes: gerarSugestoes(lead.preferencias, resultado.intent),
      lead_score: resultado.score.total,
      debug: process.env.NODE_ENV === 'development' ? resultado.pipelineMeta : undefined,
    });

  } catch (err) {
    log.error('Erro no chat', { error: err.message, stack: err.stack });
    res.status(500).json({
      error: 'Erro ao processar mensagem',
      resposta: 'Desculpe, tive um problema técnico. Pode repetir? Se preferir, ligue (49) 3444-0000.',
    });
  }
});

// GET /api/chat/history/:lead_id
chatRouter.get('/history/:lead_id', async (req, res) => {
  try {
    const historico = await getHistoricoConversa(req.params.lead_id, 50);
    res.json({ historico });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar histórico' });
  }
});

// ── Helpers ──
function gerarSugestoes(preferencias, intent) {
  const sugestoes = [];
  const p = preferencias || {};

  if (intent?.intent === 'property_search') {
    if (!p.bairro_preferido?.length) sugestoes.push('Centro', 'Nova Concórdia');
    if (!p.valor_max) sugestoes.push('Até R$ 500 mil');
    sugestoes.push('Agendar visita');
  } else if (intent?.intent === 'financing') {
    sugestoes.push('Simular financiamento', 'Falar com corretor');
  } else if (intent?.intent === 'scheduling') {
    sugestoes.push('Ver agenda', 'Confirmar visita');
  } else {
    if (!p.finalidade) sugestoes.push('Quero comprar', 'Quero alugar');
    if (!p.quartos) sugestoes.push('3 quartos');
    sugestoes.push('Financiamento');
  }

  return sugestoes.slice(0, 4);
}
