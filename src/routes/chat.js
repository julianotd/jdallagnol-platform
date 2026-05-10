// ============================================================
// Chat Route — Endpoint principal do agente IA
// ============================================================
import { Router } from 'express';
import { chatComIA, extrairPreferencias, detectarIntencaoAgendamento } from '../lib/openai.js';
import {
  criarLead, atualizarLead, getLeadPorWhatsApp, getLeadPorId,
  salvarConversa, getHistoricoConversa, buscarImoveis, salvarRecomendacao
} from '../lib/supabase.js';
import { notificarCorretor, msgLeadCapturado } from '../lib/whatsapp.js';

export const chatRouter = Router();

// ============================================================
// POST /api/chat
// ============================================================
chatRouter.post('/', async (req, res) => {
  try {
    const { mensagem, lead_id, whatsapp, nome } = req.body;

    if (!mensagem) {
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
          whatsapp,
          nome: nome || null,
          fonte: 'site',
          preferencias: {},
        });
      }
    } else {
      // Lead anônimo (site)
      lead = await criarLead({
        fonte: 'site',
        preferencias: {},
      });
    }

    // 2. Buscar histórico de conversa
    const historico = await getHistoricoConversa(lead.id, 16);

    // 3. Salvar mensagem do usuário
    await salvarConversa(lead.id, 'user', mensagem);

    // 4. Extrair preferências em paralelo com a resposta
    const [preferenciasExtraidas, intencaoAgendamento] = await Promise.all([
      extrairPreferencias(mensagem, historico),
      detectarIntencaoAgendamento(mensagem),
    ]);

    // 5. Atualizar preferências do lead (merge)
    if (Object.keys(preferenciasExtraidas).length > 0) {
      const preferenciasAtualizadas = {
        ...lead.preferencias,
        ...preferenciasExtraidas,
      };
      await atualizarLead(lead.id, {
        preferencias: preferenciasAtualizadas,
        last_contact: new Date().toISOString(),
      });
      lead.preferencias = preferenciasAtualizadas;
    }

    // 6. Buscar imóveis relevantes (se a IA detectou filtros)
    let imoveisRelevantes = [];
    const prefs = lead.preferencias || {};

    if (prefs.tipo || prefs.finalidade || prefs.bairro_preferido || prefs.valor_max) {
      const filtros = {
        finalidade: prefs.finalidade === 'compra' ? 'venda' : prefs.finalidade,
        valor_max: prefs.valor_max,
        quartos: prefs.quartos,
      };

      if (prefs.tipo && Array.isArray(prefs.tipo) && prefs.tipo.length > 0) {
        filtros.tipo = prefs.tipo[0];
      }
      if (prefs.bairro_preferido && Array.isArray(prefs.bairro_preferido)) {
        filtros.bairro = prefs.bairro_preferido[0];
      }

      imoveisRelevantes = await buscarImoveis(filtros);

      // Salvar recomendações
      for (const imovel of imoveisRelevantes.slice(0, 3)) {
        await salvarRecomendacao(lead.id, imovel.id, 80, 'Match por preferências');
      }
    }

    // 7. Gerar resposta da IA
    const contextoImoveis = imoveisRelevantes.length > 0
      ? `\n\n## Imóveis Disponíveis (use para recomendar)\n${imoveisRelevantes.map(i =>
          `- ${i.titulo} | ${i.tipo} | ${i.bairro} | R$ ${Number(i.valor).toLocaleString('pt-BR')} | ${i.quartos} quartos | ${i.area_total}m² | ${i.descricao_curta || ''}`
        ).join('\n')}`
      : '';

    const respostaIA = await chatComIA(
      mensagem + contextoImoveis,
      historico,
      lead.preferencias
    );

    // 8. Salvar resposta da IA
    await salvarConversa(lead.id, 'assistant', respostaIA, {
      imoveis_sugeridos: imoveisRelevantes.slice(0, 3).map(i => i.id),
    });

    // 9. Se quer agendar → notificar corretor
    if (intencaoAgendamento.quer_agendar || intencaoAgendamento.quer_corretor) {
      await atualizarLead(lead.id, { status: 'qualificado' });

      // Notificar corretor via WhatsApp
      notificarCorretor(msgLeadCapturado({
        ...lead,
        status: 'Solicitação de agendamento/contato',
      })).catch(err => console.error('Erro ao notificar corretor:', err.message));
    }

    // 10. Responder
    res.json({
      resposta: respostaIA,
      lead_id: lead.id,
      imoveis: imoveisRelevantes.slice(0, 3).map(i => ({
        id: i.id,
        titulo: i.titulo,
        tipo: i.tipo,
        bairro: i.bairro,
        valor: i.valor,
        quartos: i.quartos,
        area: i.area_total,
        imagem: i.imagens?.[0] || null,
        tag: i.finalidade === 'venda' ? 'Venda' : 'Aluguel',
      })),
      sugestoes: gerarSugestoes(lead.preferencias),
      lead_score: lead.score || 0,
    });

  } catch (err) {
    console.error('Erro no chat:', err);
    res.status(500).json({
      error: 'Erro ao processar mensagem',
      resposta: 'Desculpe, tive um problema técnico. Pode repetir sua mensagem? Se preferir, entre em contato pelo WhatsApp (49) 3444-0000.',
    });
  }
});

// ============================================================
// GET /api/chat/history/:lead_id
// ============================================================
chatRouter.get('/history/:lead_id', async (req, res) => {
  try {
    const historico = await getHistoricoConversa(req.params.lead_id, 50);
    res.json({ historico });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar histórico' });
  }
});

// ============================================================
// Helpers
// ============================================================
function gerarSugestoes(preferencias) {
  const sugestoes = [];
  const p = preferencias || {};

  if (!p.finalidade) sugestoes.push('Quero comprar', 'Quero alugar');
  if (!p.quartos) sugestoes.push('2 quartos', '3 quartos');
  if (!p.valor_max) sugestoes.push('Até R$ 300 mil', 'Até R$ 500 mil', 'Até R$ 700 mil');
  if (!p.bairro_preferido) sugestoes.push('Centro', 'Nova Concórdia', 'Primavera');
  if (p.finalidade && p.quartos && p.valor_max) {
    sugestoes.push('Agendar visita', 'Simular financiamento');
  }

  return sugestoes.slice(0, 4);
}
