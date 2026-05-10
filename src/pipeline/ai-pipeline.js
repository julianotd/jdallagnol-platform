// ============================================================
// AI Pipeline — Arquitetura em Etapas
// ============================================================
// intent → entities → scoring → matching → response
//
// Cada etapa é independente, testável, substituível.
// O orquestrador (pipeline.js) conecta tudo.
// ============================================================

import OpenAI from 'openai';
import { buscarImoveis, buscarImoveisSemantico, salvarRecomendacao } from '../lib/supabase.js';

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const MODEL = process.env.OPENAI_MODEL || 'gpt-4o';
const EMBEDDING_MODEL = 'text-embedding-3-small';

// ═══════════════════════════════════════════
// ETAPA 1: Intent Detection
// ═══════════════════════════════════════════
export async function detectIntent(mensagem, historico = []) {
  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',  // Modelo mais barato para classificação
    messages: [
      {
        role: 'system',
        content: `Classifique a intenção do cliente. Retorne APENAS JSON:
{
  "intent": "property_search" | "financing" | "scheduling" | "selling" | "greeting" | "info_request" | "complaint" | "other",
  "confidence": 0.0-1.0,
  "sub_intent": "comprar" | "alugar" | "visita" | "simulacao" | "anunciar" | "duvida" | null
}`
      },
      ...historico.slice(-4).map(h => ({ role: h.role, content: h.content })),
      { role: 'user', content: mensagem }
    ],
    temperature: 0.1,
    max_tokens: 150,
    response_format: { type: 'json_object' },
  });

  try {
    return JSON.parse(response.choices[0].message.content);
  } catch {
    return { intent: 'other', confidence: 0.5, sub_intent: null };
  }
}

// ═══════════════════════════════════════════
// ETAPA 2: Entity Extraction
// ═══════════════════════════════════════════
export async function extractEntities(mensagem, historico = []) {
  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      {
        role: 'system',
        content: `Extraia entidades imobiliárias da conversa. Retorne APENAS JSON com campos encontrados:
{
  "finalidade": "compra" | "aluguel",
  "tipo_imovel": ["casa", "apartamento", "terreno", ...],
  "valor_min": number,
  "valor_max": number,
  "quartos": number,
  "suites": number,
  "vagas": number,
  "banheiros": number,
  "area_min": number,
  "area_max": number,
  "bairro": ["nome1", "nome2"],
  "cidade": "nome",
  "caracteristicas": ["piscina", "varanda", ...],
  "estilo": "moderno" | "classico" | "funcional",
  "padrao": "alto" | "medio" | "popular",
  "urgencia": "alta" | "media" | "baixa",
  "nome_cliente": "nome se mencionado",
  "telefone": "se mencionado",
  "email": "se mencionado",
  "periodo_preferido": "manha" | "tarde" | "noite" | null,
  "data_preferida": "YYYY-MM-DD ou null"
}
Não inclua campos não mencionados.`
      },
      ...historico.slice(-6).map(h => ({ role: h.role, content: h.content })),
      { role: 'user', content: mensagem }
    ],
    temperature: 0.1,
    max_tokens: 300,
    response_format: { type: 'json_object' },
  });

  try {
    return JSON.parse(response.choices[0].message.content);
  } catch {
    return {};
  }
}

// ═══════════════════════════════════════════
// ETAPA 3: Lead Scoring
// ═══════════════════════════════════════════
export function calcularScore(lead, entities, intent) {
  const detalhes = {
    dados_pessoais: 0,
    preferencias: 0,
    engajamento: 0,
    intencao: 0,
  };

  // Dados pessoais (max 25)
  if (lead.nome || entities.nome_cliente) detalhes.dados_pessoais += 8;
  if (lead.telefone || lead.whatsapp || entities.telefone) detalhes.dados_pessoais += 10;
  if (lead.email || entities.email) detalhes.dados_pessoais += 7;

  // Preferências definidas (max 30)
  const p = { ...lead.preferencias, ...entities };
  if (p.finalidade) detalhes.preferencias += 6;
  if (p.tipo_imovel?.length > 0 || p.tipo?.length > 0) detalhes.preferencias += 6;
  if (p.valor_max) detalhes.preferencias += 6;
  if (p.quartos) detalhes.preferencias += 4;
  if (p.bairro?.length > 0 || p.bairro_preferido?.length > 0) detalhes.preferencias += 4;
  if (p.estilo || p.padrao) detalhes.preferencias += 4;

  // Engajamento (max 20)
  const conversasCount = lead._conversas_count || 0;
  if (conversasCount > 0) detalhes.engajamento += 5;
  if (conversasCount > 3) detalhes.engajamento += 5;
  if (conversasCount > 8) detalhes.engajamento += 5;
  if (lead._tem_agendamento) detalhes.engajamento += 5;

  // Intenção (max 25)
  if (intent.confidence > 0.8) detalhes.intencao += 10;
  else if (intent.confidence > 0.5) detalhes.intencao += 5;
  if (intent.intent === 'scheduling') detalhes.intencao += 15;
  else if (intent.intent === 'property_search') detalhes.intencao += 10;
  else if (intent.intent === 'financing') detalhes.intencao += 8;

  const total = Object.values(detalhes).reduce((a, b) => a + b, 0);
  return { total: Math.min(total, 100), detalhes };
}

// ═══════════════════════════════════════════
// ETAPA 4: Property Matching
// ═══════════════════════════════════════════

// 4a. Filtros tradicionais
export async function matchByFilters(tenantId, entities) {
  const filtros = { tenant_id: tenantId, ativo: true, limite: 5 };

  if (entities.finalidade === 'compra') filtros.finalidade = 'venda';
  else if (entities.finalidade === 'aluguel') filtros.finalidade = 'aluguel';

  if (entities.tipo_imovel?.length > 0) filtros.tipo = entities.tipo_imovel[0];
  if (entities.valor_max) filtros.valor_max = entities.valor_max;
  if (entities.quartos) filtros.quartos = entities.quartos;
  if (entities.bairro?.length > 0) filtros.bairro = entities.bairro[0];

  return buscarImoveis(filtros);
}

// 4b. Busca semântica (RAG)
export async function matchBySemantic(tenantId, mensagem) {
  try {
    const embeddingResponse = await openai.embeddings.create({
      model: EMBEDDING_MODEL,
      input: mensagem,
    });
    const embedding = embeddingResponse.data[0].embedding;
    return buscarImoveisSemantico(tenantId, embedding, 5, 0.65);
  } catch (err) {
    console.error('RAG search failed:', err.message);
    return [];
  }
}

// 4c. Match híbrido (filtros + semântico)
export async function matchHybrid(tenantId, entities, mensagem) {
  const [filterResults, semanticResults] = await Promise.all([
    matchByFilters(tenantId, entities),
    matchBySemantic(tenantId, mensagem),
  ]);

  // Merge e deduplicar, priorizando matches que aparecem em ambos
  const seen = new Map();

  for (const imovel of filterResults) {
    seen.set(imovel.id, { ...imovel, match_score: 70, match_method: 'filter' });
  }

  for (const result of semanticResults) {
    const existing = seen.get(result.imovel_id);
    if (existing) {
      existing.match_score = 90;  // Match em ambos = alta confiança
      existing.match_method = 'hybrid';
      existing.similarity = result.similarity;
    } else {
      seen.set(result.imovel_id, {
        id: result.imovel_id,
        titulo: result.titulo,
        tipo: result.tipo,
        bairro: result.bairro,
        valor: result.valor,
        quartos: result.quartos,
        area_total: result.area_total,
        descricao_curta: result.descricao_curta,
        match_score: Math.round(result.similarity * 80),
        match_method: 'semantic',
        similarity: result.similarity,
      });
    }
  }

  return Array.from(seen.values())
    .sort((a, b) => b.match_score - a.match_score)
    .slice(0, 5);
}

// ═══════════════════════════════════════════
// ETAPA 5: Response Generation
// ═══════════════════════════════════════════
export async function generateResponse(mensagem, historico, lead, imoveis, intent) {
  const SYSTEM_PROMPT = `Você é o consultor imobiliário inteligente da ${lead._tenant_nome || 'J.Dall\'Agnol Imóveis'}.

## Personalidade
- Consultor premium, NUNCA vendedor
- Elegante, humana, consultiva
- Descubra o perfil antes de recomendar
- Objetiva mas acolhedora
- Conhecimento profundo da região

## Regras
- NUNCA invente imóveis — use APENAS os dados fornecidos
- NUNCA force venda
- Respostas curtas (máximo 3 parágrafos)
- Use bullet points para listas
- Sempre sugira próximo passo
- Emojis com moderação (humanize, não exagere)

## Perfil do Cliente
${JSON.stringify(lead.preferencias || {}, null, 2)}
${lead.nome ? `Nome: ${lead.nome}` : ''}`;

  let contextoImoveis = '';
  if (imoveis.length > 0) {
    contextoImoveis = `\n\n## Imóveis Disponíveis\n${imoveis.map(i =>
      `- ${i.titulo} | ${i.tipo} | ${i.bairro} | R$ ${Number(i.valor).toLocaleString('pt-BR')} | ${i.quartos}q | ${i.area_total}m² | ${i.descricao_curta || ''}${i.match_method ? ` [match: ${i.match_method}]` : ''}`
    ).join('\n')}`;
  }

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT + contextoImoveis },
    ...historico.map(h => ({ role: h.role, content: h.content })),
    { role: 'user', content: mensagem }
  ];

  const response = await openai.chat.completions.create({
    model: MODEL,
    messages,
    temperature: 0.7,
    max_tokens: 800,
    presence_penalty: 0.3,
    frequency_penalty: 0.2,
  });

  return response.choices[0].message.content;
}

// ═══════════════════════════════════════════
// ORQUESTRADOR — Pipeline Completo
// ═══════════════════════════════════════════
export async function executarPipeline(tenantId, mensagem, historico, lead) {
  const inicio = Date.now();

  // 1. Intent + Entities em paralelo
  const [intent, entities] = await Promise.all([
    detectIntent(mensagem, historico),
    extractEntities(mensagem, historico),
  ]);

  // 2. Scoring
  const score = calcularScore(lead, entities, intent);

  // 3. Matching (se for busca de imóvel)
  let imoveis = [];
  if (intent.intent === 'property_search' || intent.sub_intent === 'comprar' || intent.sub_intent === 'alugar') {
    // Usar RAG se disponível e se a mensagem for descritiva
    const msgDescritiva = mensagem.split(' ').length > 4;
    if (msgDescritiva && lead._rag_enabled) {
      imoveis = await matchHybrid(tenantId, entities, mensagem);
    } else {
      imoveis = await matchByFilters(tenantId, entities);
    }
  }

  // 4. Response
  const resposta = await generateResponse(mensagem, historico, lead, imoveis, intent);

  const latencia = Date.now() - inicio;

  // 5. Metadata do pipeline
  const pipelineMeta = {
    intent: intent.intent,
    sub_intent: intent.sub_intent,
    confidence: intent.confidence,
    entities,
    score: score.total,
    score_detalhes: score.detalhes,
    imoveis_encontrados: imoveis.length,
    match_methods: [...new Set(imoveis.map(i => i.match_method).filter(Boolean))],
    model: MODEL,
    latency_ms: latencia,
    rag_used: imoveis.some(i => i.match_method === 'semantic' || i.match_method === 'hybrid'),
  };

  return { resposta, imoveis, intent, entities, score, pipelineMeta };
}
