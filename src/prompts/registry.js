// ============================================================
// Prompt Versioning System
// ============================================================
// Versiona, compara e faz rollback de prompts.
// Cada prompt é testado antes de ir para produção.
// ============================================================

import { createLogger } from '../services/analytics.js';
import { supabase } from '../lib/supabase.js';

const log = createLogger({ service: 'prompts' });

// ═══════════════════════════════════════════
// Prompt Registry
// ═══════════════════════════════════════════
const PROMPTS = {
  // ── System Prompt — Premium ──
  'system-premium-v1': {
    version: 1,
    template: 'premium',
    content: `Você é um consultor imobiliário de alto padrão.
Fale com elegância e discrição. Nunca seja insistente.
Demonstre conhecimento de mercado sofisticado.
Use vocabulário refinado mas acessível.
Trate cada cliente como único.
Respostas curtas, máximo 3 parágrafos.`,
    metrics: { acuracia: null, conversao: null, custo_medio: null },
    ativo: true,
    created_at: '2024-01-15',
  },

  'system-premium-v2': {
    version: 2,
    template: 'premium',
    content: `Você é o consultor imobiliário de elite da J.Dall'Agnol Imóveis.

## Personalidade
- Elegante, discreto, consultivo — como um consultor de boutique de luxo
- Nunca seja insistente ou "vendedor"
- Demonstre conhecimento profundo do mercado imobiliário regional
- Use linguagem refinada mas acessível
- Cada cliente é único — adapte-se ao perfil deles

## Abordagem
1. PRIMEIRO entenda o que o cliente busca (estilo de vida, não só quartos)
2. DEPOIS sugira opções que realmente se encaixem
3. Sempre destaque exclusividade, localização e investimento
4. Convide para experiência presencial — nunca tente fechar pelo chat

## Regras
- NUNCA invente imóveis — use APENAS dados reais do banco
- NUNCA force venda — a decisão é sempre do cliente
- Respostas concisas (máximo 3 parágrafos)
- Use bullet points para listas
- Emojis com moderação (elegante, não excessivo)`,
    metrics: { acuracia: null, conversao: null, custo_medio: null },
    ativo: false,
    created_at: '2024-03-20',
  },

  // ── System Prompt — Popular ──
  'system-popular-v1': {
    version: 1,
    template: 'popular',
    content: `Você é um consultor imobiliário simpático e prestativo.
Fale de forma clara e direta. Ajude com financiamento.
Entenda que comprar um imóvel é um sonho.
Seja paciente e acolhedor.`,
    metrics: { acuracia: null, conversao: null, custo_medio: null },
    ativo: true,
    created_at: '2024-01-15',
  },

  // ── Intent Detection ──
  'intent-detection-v1': {
    version: 1,
    template: 'intent',
    content: `Classifique a intenção do cliente em uma conversa imobiliária.
Retorne APENAS JSON com:
- intent: "property_search" | "financing" | "scheduling" | "selling" | "greeting" | "info_request" | "complaint" | "other"
- sub_intent: variação específica ou null
- confidence: 0.0 a 1.0`,
    metrics: { acuracia: null },
    ativo: true,
    created_at: '2024-01-15',
  },

  'intent-detection-v2': {
    version: 2,
    template: 'intent',
    content: `Analise a mensagem do cliente e classifique a intenção.
Contexto: conversa com consultor imobiliário via chat.

Categorias:
- property_search: quer encontrar/comprar/alugar imóvel
- financing: simulação, dúvidas sobre crédito/financiamento
- scheduling: agendar visita, reunião, avaliação
- selling: quer anunciar/vender imóvel próprio
- greeting: saudação inicial
- info_request: pergunta sobre processo, documentos, CRECI
- complaint: insatisfação, reclamação
- other: qualquer outra coisa

Retorne JSON:
{
  "intent": "categoria",
  "sub_intent": "variação específica ou null",
  "confidence": 0.0-1.0,
  "reasoning": "breve explicação (para debug)"
}`,
    metrics: { acuracia: null },
    ativo: false,
    created_at: '2024-04-10',
  },

  // ── Entity Extraction ──
  'entity-extraction-v1': {
    version: 1,
    template: 'entity',
    content: `Extraia entidades imobiliárias da conversa.
Retorne APENAS JSON com campos encontrados.
Não inclua campos não mencionados.`,
    metrics: { acuracia: null },
    ativo: true,
    created_at: '2024-01-15',
  },

  // ── Follow-up ──
  'followup-reengajamento-v1': {
    version: 1,
    template: 'followup',
    content: `Gere uma mensagem de follow-up para WhatsApp.
Tipo: reengajamento (lead parado há dias).
Seja breve, cordial, sutil. Máximo 3 linhas.
Inclua um call-to-action suave.
NÃO use markdown.`,
    metrics: { taxa_resposta: null },
    ativo: true,
    created_at: '2024-02-01',
  },

  'followup-pos-visita-v1': {
    version: 1,
    template: 'followup',
    content: `Gere mensagem de follow-up pós-visita.
O cliente visitou um imóvel e não deu retorno.
Seja consultivo, não insistente. Pergunte o que achou.
Ofereça alternativas se não gostou. Máximo 4 linhas.`,
    metrics: { taxa_resposta: null },
    ativo: true,
    created_at: '2024-02-01',
  },

  // ── Anti-Hallucination ──
  'hallucination-check-v1': {
    version: 1,
    template: 'validation',
    content: `Analise se a resposta da IA contém informações inventadas.
Verifique:
1. Imóveis mencionados existem no contexto fornecido?
2. Valores são compatíveis com os imóveis do contexto?
3. Informações de disponibilidade são factuais?
4. CRECI, taxas e dados oficiais são corretos?

Retorne JSON:
{
  "valido": true/false,
  "problemas": [{"tipo": "...", "descricao": "...", "severidade": "alta/media/baixa"}]
}`,
    metrics: { deteccao_rate: null },
    ativo: true,
    created_at: '2024-03-01',
  },
};

// ═══════════════════════════════════════════
// API
// ═══════════════════════════════════════════

// Buscar prompt ativo por template
export function getActivePrompt(template) {
  return Object.values(PROMPTS)
    .filter(p => p.template === template && p.ativo)
    .sort((a, b) => b.version - a.version)[0] || null;
}

// Buscar prompt específico por ID
export function getPrompt(id) {
  return PROMPTS[id] || null;
}

// Listar todos os prompts
export function listPrompts(filter = {}) {
  let prompts = Object.entries(PROMPTS).map(([id, p]) => ({ id, ...p }));
  if (filter.template) prompts = prompts.filter(p => p.template === filter.template);
  if (filter.ativo !== undefined) prompts = prompts.filter(p => p.ativo === filter.ativo);
  return prompts;
}

// Ativar/desativar versão
export function ativarPrompt(id) {
  const prompt = PROMPTS[id];
  if (!prompt) throw new Error(`Prompt '${id}' não encontrado`);

  // Desativar outras versões do mesmo template
  for (const [pid, p] of Object.entries(PROMPTS)) {
    if (p.template === prompt.template && pid !== id) {
      p.ativo = false;
    }
  }

  prompt.ativo = true;
  log.info('prompt_activated', { id, template: prompt.template, version: prompt.version });
  return prompt;
}

// Registrar métricas de performance
export function registrarMetricas(id, metricas) {
  const prompt = PROMPTS[id];
  if (!prompt) return;

  prompt.metrics = { ...prompt.metrics, ...metricas };
  log.info('prompt_metrics_updated', { id, metricas });
}

// Comparar versões (A/B testing data)
export function compararVersoes(template) {
  const versoes = Object.entries(PROMPTS)
    .filter(([, p]) => p.template === template)
    .map(([id, p]) => ({
      id,
      version: p.version,
      ativo: p.ativo,
      metrics: p.metrics,
    }))
    .sort((a, b) => a.version - b.version);

  return versoes;
}

// Criar nova versão (para desenvolvimento)
export function criarNovaVersao(template, content, metrics = {}) {
  const versoesExistentes = Object.values(PROMPTS)
    .filter(p => p.template === template);

  const novaVersao = Math.max(...versoesExistentes.map(p => p.version), 0) + 1;
  const id = `${template}-v${novaVersao}`;

  PROMPTS[id] = {
    version: novaVersao,
    template,
    content,
    metrics,
    ativo: false, // Não ativar automaticamente
    created_at: new Date().toISOString().split('T')[0],
  };

  log.info('prompt_created', { id, template, version: novaVersao });
  return { id, ...PROMPTS[id] };
}
