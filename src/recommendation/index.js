// ============================================================
// Recommendation Engine
// ============================================================
// Combina: filtros + semântica + collaborative filtering.
// "Clientes parecidos gostaram desses imóveis."
// ============================================================

import { supabase } from '../lib/supabase.js';
import { routeEmbedding, routeCompletion } from '../pipeline/model-router.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'recommendation' });

// ═══════════════════════════════════════════
// Recomendação Híbrida (3 métodos combinados)
// ═══════════════════════════════════════════
export async function recomendar(leadId, tenantId, mensagem = '') {
  const inicio = Date.now();

  // Executar 3 métodos em paralelo
  const [porFiltros, porSemantica, porColaboracao] = await Promise.all([
    recomendarPorFiltros(leadId, tenantId),
    mensagem ? recomendarPorSemantica(tenantId, mensagem) : Promise.resolve([]),
    recomendarPorColaboracao(leadId, tenantId),
  ]);

  // Merge com scoring
  const merged = mergeRecomendacoes(porFiltros, porSemantica, porColaboracao);

  // Buscar dados completos dos imóveis
  const imoveisIds = merged.map(r => r.imovel_id);
  const { data: imoveis } = await supabase
    .from('imoveis')
    .select('*')
    .in('id', imoveisIds)
    .eq('ativo', true);

  // Enriquecer com dados do imóvel
  const resultado = merged
    .map(rec => {
      const imovel = imoveis?.find(i => i.id === rec.imovel_id);
      if (!imovel) return null;
      return {
        ...imovel,
        match_score: rec.score,
        match_method: rec.method,
        match_reasons: rec.reasons,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.match_score - a.match_score)
    .slice(0, 5);

  log.info('recommendation_complete', {
    lead_id: leadId,
    total: resultado.length,
    methods: {
      filtros: porFiltros.length,
      semantica: porSemantica.length,
      colaboracao: porColaboracao.length,
    },
    latency_ms: Date.now() - inicio,
  });

  return resultado;
}

// ═══════════════════════════════════════════
// Método 1: Filtros Estruturados
// ============================================================
async function recomendarPorFiltros(leadId, tenantId) {
  const { data: lead } = await supabase
    .from('leads')
    .select('preferencias')
    .eq('id', leadId)
    .single();

  const prefs = lead?.preferencias || {};
  let query = supabase
    .from('imoveis')
    .select('id, valor, quartos, bairro, tipo, area_total, estilo, padrao')
    .eq('tenant_id', tenantId)
    .eq('ativo', true);

  if (prefs.finalidade === 'compra') query = query.eq('finalidade', 'venda');
  else if (prefs.finalidade === 'aluguel') query = query.eq('finalidade', 'aluguel');

  if (prefs.tipo?.length > 0) query = query.in('tipo', prefs.tipo);
  if (prefs.valor_max) query = query.lte('valor', prefs.valor_max);
  if (prefs.valor_min) query = query.gte('valor', prefs.valor_min);
  if (prefs.quartos) query = query.gte('quartos', prefs.quartos);

  const { data: imoveis } = await query.limit(20);

  if (!imoveis) return [];

  // Scoring detalhado
  return imoveis.map(imovel => {
    let score = 60; // base
    const reasons = [];

    // Bairro match
    if (prefs.bairro_preferido?.length > 0) {
      const match = prefs.bairro_preferido.some(b =>
        imovel.bairro.toLowerCase().includes(b.toLowerCase())
      );
      if (match) { score += 15; reasons.push('bairro preferido'); }
      else { score -= 10; }
    }

    // Quartos match
    if (prefs.quartos && imovel.quartos >= prefs.quartos) {
      score += 10;
      reasons.push(`${imovel.quartos} quartos`);
    }

    // Estilo match
    if (prefs.estilo && imovel.estilo === prefs.estilo) {
      score += 10;
      reasons.push(`estilo ${prefs.estilo}`);
    }

    // Padrão match
    if (prefs.padrao && imovel.padrao === prefs.padrao) {
      score += 5;
      reasons.push(`padrão ${prefs.padrao}`);
    }

    return {
      imovel_id: imovel.id,
      score: Math.min(score, 100),
      method: 'filter',
      reasons,
    };
  });
}

// ═══════════════════════════════════════════
// Método 2: Semântico (pgvector)
// ============================================================
async function recomendarPorSemantica(tenantId, mensagem) {
  try {
    const { embeddings } = await routeEmbedding(mensagem);
    const embedding = embeddings[0];

    const { data } = await supabase.rpc('buscar_imoveis_semantico', {
      p_tenant_id: tenantId,
      p_embedding: JSON.stringify(embedding),
      p_limite: 5,
      p_threshold: 0.6,
    });

    if (!data) return [];

    return data.map(r => ({
      imovel_id: r.imovel_id,
      score: Math.round(r.similarity * 100),
      method: 'semantic',
      reasons: [`similaridade ${(r.similarity * 100).toFixed(0)}%`],
    }));
  } catch (err) {
    log.error('semantic_recommendation_failed', { error: err.message });
    return [];
  }
}

// ═══════════════════════════════════════════
// Método 3: Collaborative Filtering
// ============================================================
async function recomendarPorColaboracao(leadId, tenantId) {
  // Buscar perfil do lead
  const { data: lead } = await supabase
    .from('leads')
    .select('preferencias')
    .eq('id', leadId)
    .single();

  if (!lead?.preferencias) return [];

  // Buscar leads com perfil similar
  const { data: leadsSimilares } = await supabase
    .from('leads')
    .select('id, preferencias')
    .eq('tenant_id', tenantId)
    .neq('id', leadId)
    .not('preferencias', 'eq', '{}')
    .limit(50);

  if (!leadsSimilares || leadsSimilares.length === 0) return [];

  // Calcular similaridade entre leads
  const similares = leadsSimilares
    .map(outro => ({
      id: outro.id,
      similaridade: calcularSimilaridadePreferencias(lead.preferencias, outro.preferencias),
    }))
    .filter(s => s.similaridade > 0.5)
    .sort((a, b) => b.similaridade - a.similaridade)
    .slice(0, 10);

  if (similares.length === 0) return [];

  // Buscar imóveis que leads similares visualizaram/ recomendaram
  const idsSimilares = similares.map(s => s.id);

  const { data: recomendacoesSimilares } = await supabase
    .from('recomendacoes')
    .select('imovel_id, score, lead_id')
    .in('lead_id', idsSimilares)
    .order('score', { ascending: false })
    .limit(20);

  if (!recomendacoesSimilares) return [];

  // Agregar scores por imóvel
  const imovelScores = {};
  for (const rec of recomendacoesSimilares) {
    if (!imovelScores[rec.imovel_id]) {
      imovelScores[rec.imovel_id] = { total: 0, count: 0, lead_similaridade: 0 };
    }
    const similar = similares.find(s => s.id === rec.lead_id);
    const peso = similar?.similaridade || 0.5;
    imovelScores[rec.imovel_id].total += (rec.score || 50) * peso;
    imovelScores[rec.imovel_id].count++;
    imovelScores[rec.imovel_id].lead_similaridade = Math.max(
      imovelScores[rec.imovel_id].lead_similaridade,
      peso
    );
  }

  // Buscar imóveis que o lead JÁ viu (para excluir)
  const { data: jaRecomendados } = await supabase
    .from('recomendacoes')
    .select('imovel_id')
    .eq('lead_id', leadId);

  const jaVistos = new Set((jaRecomendados || []).map(r => r.imovel_id));

  return Object.entries(imovelScores)
    .filter(([id]) => !jaVistos.has(id))
    .map(([imovel_id, scores]) => ({
      imovel_id,
      score: Math.round(scores.total / scores.count),
      method: 'collaborative',
      reasons: [`${scores.count} leads similares gostaram`],
    }));
}

// ═══════════════════════════════════════════
// Merge de Recomendações
// ============================================================
function mergeRecomendacoes(filtros, semantica, colaboracao) {
  const merged = new Map();

  // Adicionar scores com pesos
  const PESO_FILTRO = 0.4;
  const PESO_SEMANTICO = 0.35;
  const PESO_COLABORATIVO = 0.25;

  for (const rec of filtros) {
    merged.set(rec.imovel_id, {
      ...rec,
      score: rec.score * PESO_FILTRO,
      method: 'filter',
      reasons: rec.reasons,
    });
  }

  for (const rec of semantica) {
    const existing = merged.get(rec.imovel_id);
    if (existing) {
      existing.score += rec.score * PESO_SEMANTICO;
      existing.method = 'hybrid';
      existing.reasons.push(...rec.reasons);
    } else {
      merged.set(rec.imovel_id, {
        ...rec,
        score: rec.score * PESO_SEMANTICO,
        reasons: rec.reasons,
      });
    }
  }

  for (const rec of colaboracao) {
    const existing = merged.get(rec.imovel_id);
    if (existing) {
      existing.score += rec.score * PESO_COLABORATIVO;
      existing.method = 'hybrid';
      existing.reasons.push(...rec.reasons);
    } else {
      merged.set(rec.imovel_id, {
        ...rec,
        score: rec.score * PESO_COLABORATIVO,
        reasons: rec.reasons,
      });
    }
  }

  return Array.from(merged.values())
    .map(r => ({ ...r, score: Math.round(r.score) }))
    .sort((a, b) => b.score - a.score);
}

// ═══════════════════════════════════════════
// Similaridade entre Preferências
// ============================================================
function calcularSimilaridadePreferencias(prefs1, prefs2) {
  let score = 0;
  let total = 0;

  const campos = ['finalidade', 'quartos', 'valor_max', 'estilo', 'padrao'];

  for (const campo of campos) {
    const v1 = prefs1[campo];
    const v2 = prefs2[campo];
    if (v1 === undefined || v2 === undefined) continue;
    total++;

    if (typeof v1 === 'number' && typeof v2 === 'number') {
      const diff = Math.abs(v1 - v2) / Math.max(v1, v2);
      score += Math.max(0, 1 - diff);
    } else if (v1 === v2) {
      score++;
    }
  }

  // Bairro
  const b1 = prefs1.bairro_preferido || [];
  const b2 = prefs2.bairro_preferido || [];
  if (b1.length > 0 && b2.length > 0) {
    total++;
    const match = b1.some(b => b2.includes(b));
    if (match) score++;
  }

  return total > 0 ? score / total : 0;
}
