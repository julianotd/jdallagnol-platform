// ============================================================
// Agendamento Route
// ============================================================
import { Router } from 'express';
import { criarAgendamento, getImovelPorId, getLeadPorId } from '../lib/supabase.js';
import { notificarCorretor, enviarMensagem, msgAgendamento } from '../lib/whatsapp.js';
import { gerarFollowUp } from '../lib/openai.js';

export const agendamentoRouter = Router();

// POST /api/agendamento — Agendar visita
agendamentoRouter.post('/', async (req, res) => {
  try {
    const { lead_id, imovel_id, data_hora, tipo, notas } = req.body;

    if (!lead_id || !data_hora) {
      return res.status(400).json({ error: 'lead_id e data_hora são obrigatórios' });
    }

    // Buscar corretor do imóvel (se especificado)
    let corretor_id = null;
    if (imovel_id) {
      const imovel = await getImovelPorId(imovel_id);
      corretor_id = imovel?.corretor_id;
    }

    const agendamento = await criarAgendamento({
      lead_id,
      imovel_id,
      corretor_id,
      data_hora,
      tipo: tipo || 'visita',
      notas,
      status: 'agendado',
    });

    // Notificar corretor
    const lead = await getLeadPorId(lead_id);
    notificarCorretor(
      `📅 *Nova Visita Agendada!*\n\n` +
      `👤 ${lead?.nome || 'Cliente'}\n` +
      `📱 ${lead?.whatsapp || 'Não informado'}\n` +
      `🏠 ${agendamento.imoveis?.titulo || 'Imóvel a definir'}\n` +
      `📆 ${new Date(data_hora).toLocaleDateString('pt-BR')}\n` +
      `⏰ ${new Date(data_hora).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
    ).catch(console.error);

    // Confirmar para o lead via WhatsApp
    if (lead?.whatsapp) {
      enviarMensagem(lead.whatsapp, msgAgendamento(agendamento)).catch(console.error);
    }

    res.status(201).json({ agendamento });
  } catch (err) {
    console.error('Erro ao agendar:', err);
    res.status(500).json({ error: 'Erro ao agendar visita' });
  }
});

// GET /api/agendamento/:lead_id — Listar agendamentos do lead
agendamentoRouter.get('/:lead_id', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('agendamentos')
      .select('*, imoveis(titulo, bairro, imagens)')
      .eq('lead_id', req.params.lead_id)
      .order('data_hora', { ascending: true });

    if (error) throw error;
    res.json({ agendamentos: data });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar agendamentos' });
  }
});
