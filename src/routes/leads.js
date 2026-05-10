// ============================================================
// Leads Route
// ============================================================
import { Router } from 'express';
import { criarLead, atualizarLead, getLeadPorId, getLeadPorWhatsApp } from '../lib/supabase.js';
import { notificarCorretor, msgLeadCapturado } from '../lib/whatsapp.js';

export const leadsRouter = Router();

// POST /api/leads — Criar lead
leadsRouter.post('/', async (req, res) => {
  try {
    const lead = await criarLead(req.body);

    // Notificar corretor
    notificarCorretor(msgLeadCapturado(lead)).catch(console.error);

    res.status(201).json({ lead });
  } catch (err) {
    console.error('Erro ao criar lead:', err);
    res.status(500).json({ error: 'Erro ao criar lead' });
  }
});

// GET /api/leads/:id — Buscar lead
leadsRouter.get('/:id', async (req, res) => {
  try {
    const lead = await getLeadPorId(req.params.id);
    res.json({ lead });
  } catch (err) {
    res.status(404).json({ error: 'Lead não encontrado' });
  }
});

// PATCH /api/leads/:id — Atualizar lead
leadsRouter.patch('/:id', async (req, res) => {
  try {
    const lead = await atualizarLead(req.params.id, req.body);
    res.json({ lead });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao atualizar lead' });
  }
});

// POST /api/leads/whatsapp — Buscar por WhatsApp
leadsRouter.post('/whatsapp', async (req, res) => {
  try {
    const { whatsapp } = req.body;
    const lead = await getLeadPorWhatsApp(whatsapp);
    if (lead) {
      res.json({ lead });
    } else {
      res.status(404).json({ error: 'Lead não encontrado' });
    }
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar lead' });
  }
});
