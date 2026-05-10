// ============================================================
// Imóveis Route
// ============================================================
import { Router } from 'express';
import { buscarImoveis, getImovelPorId, getImoveisDestaque } from '../lib/supabase.js';

export const imoveisRouter = Router();

// GET /api/imoveis — Busca com filtros
imoveisRouter.get('/', async (req, res) => {
  try {
    const filtros = {
      finalidade: req.query.finalidade,
      tipo: req.query.tipo,
      cidade: req.query.cidade,
      bairro: req.query.bairro,
      valor_min: req.query.valor_min ? Number(req.query.valor_min) : undefined,
      valor_max: req.query.valor_max ? Number(req.query.valor_max) : undefined,
      quartos: req.query.quartos ? Number(req.query.quartos) : undefined,
      area_min: req.query.area_min ? Number(req.query.area_min) : undefined,
      limite: req.query.limite ? Number(req.query.limite) : 20,
    };

    const imoveis = await buscarImoveis(filtros);
    res.json({ imoveis, total: imoveis.length });
  } catch (err) {
    console.error('Erro ao buscar imóveis:', err);
    res.status(500).json({ error: 'Erro ao buscar imóveis' });
  }
});

// GET /api/imoveis/destaque — Destaques
imoveisRouter.get('/destaque', async (req, res) => {
  try {
    const imoveis = await getImoveisDestaque(6);
    res.json({ imoveis });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar destaques' });
  }
});

// GET /api/imoveis/:id — Detalhes
imoveisRouter.get('/:id', async (req, res) => {
  try {
    const imovel = await getImovelPorId(req.params.id);
    res.json({ imovel });
  } catch (err) {
    res.status(404).json({ error: 'Imóvel não encontrado' });
  }
});
