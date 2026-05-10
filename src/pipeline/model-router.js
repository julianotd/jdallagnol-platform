// ============================================================
// Multi-Model Router
// ============================================================
// Roteia para o modelo certo baseado na complexidade da tarefa.
// Economia: ~70% vs usar GPT-4o para tudo.
// ============================================================

import OpenAI from 'openai';

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// ═══════════════════════════════════════════
// Model Tiers
// ═══════════════════════════════════════════
const MODELS = {
  // Classificação simples, extração de entidades
  lite: {
    model: 'gpt-4o-mini',
    maxTokens: 300,
    temperature: 0.1,
    costPer1kInput: 0.00015,
    costPer1kOutput: 0.0006,
  },
  // Resumo, scoring, análise de contexto
  standard: {
    model: 'gpt-4o-mini',
    maxTokens: 500,
    temperature: 0.3,
    costPer1kInput: 0.00015,
    costPer1kOutput: 0.0006,
  },
  // Resposta conversacional, recomendações
  premium: {
    model: 'gpt-4o',
    maxTokens: 800,
    temperature: 0.7,
    costPer1kInput: 0.0025,
    costPer1kOutput: 0.01,
  },
  // Embeddings
  embedding: {
    model: 'text-embedding-3-small',
    costPer1kInput: 0.00002,
  },
};

// ═══════════════════════════════════════════
// Router
// ═══════════════════════════════════════════
export async function routeCompletion(tier, messages, options = {}) {
  const config = MODELS[tier] || MODELS.standard;

  const startTime = Date.now();

  const response = await openai.chat.completions.create({
    model: config.model,
    messages,
    temperature: options.temperature ?? config.temperature,
    max_tokens: options.maxTokens ?? config.maxTokens,
    response_format: options.responseFormat,
    presence_penalty: options.presencePenalty ?? 0,
    frequency_penalty: options.frequencyPenalty ?? 0,
  });

  const latencyMs = Date.now() - startTime;
  const usage = response.usage;

  // Calcular custo
  const costUsd =
    (usage.prompt_tokens / 1000) * config.costPer1kInput +
    (usage.completion_tokens / 1000) * config.costPer1kOutput;

  return {
    content: response.choices[0].message.content,
    model: config.model,
    tier,
    usage: {
      tokens_in: usage.prompt_tokens,
      tokens_out: usage.completion_tokens,
      cost_usd: costUsd,
      latency_ms: latencyMs,
    },
  };
}

// ═══════════════════════════════════════════
// Embedding
// ═══════════════════════════════════════════
export async function routeEmbedding(texts) {
  const response = await openai.embeddings.create({
    model: MODELS.embedding.model,
    input: Array.isArray(texts) ? texts : [texts],
  });

  const costUsd = (texts.length * 100 / 1000) * MODELS.embedding.costPer1kInput;

  return {
    embeddings: response.data.map(d => d.embedding),
    model: MODELS.embedding.model,
    cost_usd: costUsd,
  };
}

// ═══════════════════════════════════════════
// Smart Routing — escolhe tier baseado na mensagem
// ═══════════════════════════════════════════
export function escolherTier(mensagem, contexto = {}) {
  const msg = mensagem.toLowerCase();
  const palavras = msg.split(/\s+/).length;

  // Mensagens simples → lite
  if (palavras <= 5 && /^(oi|olá|bom dia|obrigado|tchau|sim|não)/i.test(msg)) {
    return 'lite';
  }

  // Pergunta direta simples → lite
  if (/^(qual|quanto|onde|quando|como|tem)/.test(msg) && palavras <= 10) {
    return 'lite';
  }

  // Busca de imóvel com detalhes → premium
  if (contexto.isPropertySearch && palavras > 10) {
    return 'premium';
  }

  // Negociação / fechamento → premium
  if (/negoci|fechar|proposta|desconto|condiç|parcela/.test(msg)) {
    return 'premium';
  }

  // Mensagem longa e complexa → premium
  if (palavras > 25) {
    return 'premium';
  }

  // Default → standard
  return 'standard';
}

// ═══════════════════════════════════════════
// Conversation Summarization
// ============================================================
export async function resumirConversa(historico) {
  if (historico.length <= 6) return null;

  const messagesParaResumir = historico.slice(0, -4);

  const result = await routeCompletion('standard', [
    {
      role: 'system',
      content: `Resuma esta conversa de atendimento imobiliário em máximo 3 parágrafos.
Mantenhe: preferências do cliente, decisões tomadas, próximos passos.
Não invente informações. Seja factual.`
    },
    {
      role: 'user',
      content: messagesParaResumir.map(m => `${m.role}: ${m.content}`).join('\n')
    }
  ]);

  return result.content;
}

// ═══════════════════════════════════════════
// Context Window Optimization
// ============================================================
export function otimizarContexto(historico, resumo, maxTokens = 4000) {
  // Estimativa: ~4 chars por token
  const maxChars = maxTokens * 4;
  let totalChars = 0;

  // Resumo tem prioridade (se existir)
  const contexto = [];
  if (resumo) {
    contexto.push({ role: 'system', content: `[Resumo da conversa anterior]\n${resumo}` });
    totalChars += resumo.length;
  }

  // Adicionar mensagens mais recentes primeiro
  const mensagensRecentes = historico.slice(-10);
  for (const msg of mensagensRecentes.reverse()) {
    if (totalChars + msg.content.length > maxChars) break;
    contexto.unshift({ role: msg.role, content: msg.content });
    totalChars += msg.content.length;
  }

  return contexto;
}
