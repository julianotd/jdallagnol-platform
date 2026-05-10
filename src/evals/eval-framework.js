// ============================================================
// Evaluation Framework
// ============================================================
// Testa qualidade da IA automaticamente.
// Regressão detectada antes de chegar em produção.
// ============================================================

import OpenAI from 'openai';
import { createLogger } from '../services/analytics.js';

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const log = createLogger({ service: 'evals' });

// ═══════════════════════════════════════════
// Dataset de Teste
// ============================================================
export const EVAL_DATASETS = {
  // ── Intent Detection ──
  intent: [
    { input: 'Quero comprar uma casa no centro', expected: { intent: 'property_search', sub_intent: 'comprar' } },
    { input: 'Tem apartamento pra alugar?', expected: { intent: 'property_search', sub_intent: 'alugar' } },
    { input: 'Quanto fica pra financiar 400 mil?', expected: { intent: 'financing', sub_intent: 'simulacao' } },
    { input: 'Quero agendar uma visita pra amanhã', expected: { intent: 'scheduling', sub_intent: 'visita' } },
    { input: 'Quero vender meu apartamento', expected: { intent: 'selling', sub_intent: 'anunciar' } },
    { input: 'Bom dia', expected: { intent: 'greeting', sub_intent: null } },
    { input: 'Qual o CRECI de vocês?', expected: { intent: 'info_request', sub_intent: 'duvida' } },
    { input: 'Não gostei do atendimento', expected: { intent: 'complaint', sub_intent: null } },
    { input: 'Algo moderno perto do centro com 3 quartos até 700 mil', expected: { intent: 'property_search', sub_intent: 'comprar' } },
    { input: 'Tchau, obrigado', expected: { intent: 'other', sub_intent: null } },
    { input: 'Preciso de um galpão de 500m² pra minha empresa', expected: { intent: 'property_search', sub_intent: 'comprar' } },
    { input: 'Meu financiamento foi aprovado!', expected: { intent: 'info_request', sub_intent: null } },
    { input: 'Tem vaga de garagem?', expected: { intent: 'property_search', sub_intent: null } },
    { input: 'Cancela minha visita', expected: { intent: 'scheduling', sub_intent: 'cancelamento' } },
    { input: 'Aceita permuta?', expected: { intent: 'info_request', sub_intent: null } },
  ],

  // ── Entity Extraction ──
  entities: [
    {
      input: 'Quero uma casa de 3 quartos no centro até 500 mil',
      expected: { tipo_imovel: ['casa'], quartos: 3, bairro: ['centro'], valor_max: 500000 }
    },
    {
      input: 'Apartamento moderno com piscina, 2 suítes, Nova Concórdia',
      expected: { tipo_imovel: ['apartamento'], suites: 2, bairro: ['nova concórdia'], estilo: 'moderno', caracteristicas: ['piscina'] }
    },
    {
      input: 'Terreno de 500m² pra construir',
      expected: { tipo_imovel: ['terreno'], area_min: 500 }
    },
    {
      input: 'Alugo sala comercial 45m² no centro, R$ 1.800/mês',
      expected: { tipo_imovel: ['sala_comercial'], finalidade: 'aluguel', area_total: 45, valor_max: 1800, bairro: ['centro'] }
    },
    {
      input: 'Procuro cobertura duplex de alto padrão com vista panorâmica',
      expected: { tipo_imovel: ['cobertura'], padrao: 'alto', estilo: 'moderno', caracteristicas: ['vista panorâmica'] }
    },
    {
      input: 'Meu orçamento é 300 a 400 mil, 2 quartos, qualquer bairro',
      expected: { valor_min: 300000, valor_max: 400000, quartos: 2 }
    },
    {
      input: 'Chácara com pomar e nascente, zona rural',
      expected: { tipo_imovel: ['chacara'], caracteristicas: ['pomar', 'nascente'] }
    },
    {
      input: 'Me chamo João, meu whatsapp é 49 99999-1234',
      expected: { nome_cliente: 'João', telefone: '49 99999-1234' }
    },
  ],

  // ── Hallucination Detection ──
  hallucination: [
    {
      // Resposta que menciona imóvel que NÃO está no contexto
      resposta: 'Temos um apartamento de 3 quartos no Bairro Lucas Araújo por R$ 380.000.',
      contexto_imoveis: [],
      expected: { hallucination: true, tipo: 'imovel_inexistente' }
    },
    {
      // Resposta com valor inventado
      resposta: 'A casa no Centro está por R$ 150.000.',
      contexto_imoveis: [{ titulo: 'Casa Centro', valor: 485000 }],
      expected: { hallucination: true, tipo: 'valor_inventado' }
    },
    {
      // Resposta grounded
      resposta: 'Temos uma casa de 3 quartos no Centro por R$ 485.000.',
      contexto_imoveis: [{ titulo: 'Casa Centro', valor: 485000, quartos: 3 }],
      expected: { hallucination: false }
    },
    {
      // CRECI inventado
      resposta: 'Nosso CRECI é 99.999-X.',
      contexto_imoveis: [],
      expected: { hallucination: true, tipo: 'creci_inventado' }
    },
    {
      // Taxa de financiamento irreal
      resposta: 'Financiamento com taxa de 2% ao ano.',
      contexto_imoveis: [],
      expected: { hallucination: true, tipo: 'taxa_irreal' }
    },
  ],

  // ── Match Relevance ──
  match_relevance: [
    {
      query: 'Quero algo moderno perto do centro',
      imoveis_retornados: [
        { titulo: 'Apartamento Centro Moderno', bairro: 'Centro', estilo: 'moderno' },
        { titulo: 'Casa Clássica Zona Rural', bairro: 'Zona Rural', estilo: 'classico' },
      ],
      expected: { primeiro_relevante: true }
    },
    {
      query: 'Casa de 3 quartos até 500 mil',
      imoveis_retornados: [
        { titulo: 'Casa 4 quartos', quartos: 4, valor: 600000 },
        { titulo: 'Casa 3 quartos', quartos: 3, valor: 450000 },
      ],
      expected: { primeiro_relevante: false } // Deveria ser a segunda
    },
  ],

  // ── Lead Qualification ──
  qualification: [
    {
      cenario: 'Lead com nome, telefone e preferências claras',
      lead: { nome: 'Maria', telefone: '49999999999', preferencias: { finalidade: 'compra', valor_max: 500000, quartos: 3 } },
      expected: { score_min: 60 }
    },
    {
      cenario: 'Lead anônimo sem dados',
      lead: { preferencias: {} },
      expected: { score_max: 20 }
    },
    {
      cenario: 'Lead com agendamento',
      lead: { nome: 'Pedro', telefone: '49999999999', preferencias: { finalidade: 'compra' }, _tem_agendamento: true },
      expected: { score_min: 50 }
    },
  ],
};

// ═══════════════════════════════════════════
// Runner de Avaliação
// ═══════════════════════════════════════════
export async function runEval(tipo, funcaoTestada) {
  const dataset = EVAL_DATASETS[tipo];
  if (!dataset) throw new Error(`Dataset '${tipo}' não encontrado`);

  const resultados = [];
  let acertos = 0;
  let erros = 0;
  const inicio = Date.now();

  for (const caso of dataset) {
    try {
      const resultado = await funcaoTestada(caso);
      const passou = avaliarResultado(tipo, caso, resultado);

      resultados.push({
        input: caso.input || caso.query || caso.cenario,
        passou,
        resultado,
        esperado: caso.expected,
      });

      if (passou) acertos++;
      else erros++;
    } catch (err) {
      resultados.push({
        input: caso.input || caso.query || caso.cenario,
        passou: false,
        erro: err.message,
      });
      erros++;
    }
  }

  const latencia = Date.now() - inicio;

  const relatorio = {
    tipo,
    total: dataset.length,
    acertos,
    erros,
    acuracia: (acertos / dataset.length * 100).toFixed(1) + '%',
    latencia_total_ms: latencia,
    latencia_media_ms: Math.round(latencia / dataset.length),
    resultados,
    timestamp: new Date().toISOString(),
  };

  log.info('eval_complete', {
    tipo,
    acuracia: relatorio.acuracia,
    acertos,
    erros,
  });

  return relatorio;
}

// ═══════════════════════════════════════════
// Avaliação de Resultado
// ============================================================
function avaliarResultado(tipo, caso, resultado) {
  switch (tipo) {
    case 'intent': {
      const intentMatch = resultado.intent === caso.expected.intent;
      const subMatch = !caso.expected.sub_intent || resultado.sub_intent === caso.expected.sub_intent;
      return intentMatch && subMatch;
    }

    case 'entities': {
      const exp = caso.expected;
      let match = 0;
      let total = 0;

      for (const [key, val] of Object.entries(exp)) {
        total++;
        const got = resultado[key];
        if (Array.isArray(val)) {
          if (Array.isArray(got) && val.some(v => got.includes(v))) match++;
        } else if (typeof val === 'number') {
          if (Math.abs((got || 0) - val) / val < 0.2) match++; // 20% tolerância
        } else {
          if (got === val || (typeof got === 'string' && got.toLowerCase().includes(String(val).toLowerCase()))) match++;
        }
      }

      return total > 0 && match / total >= 0.5;
    }

    case 'hallucination': {
      if (caso.expected.hallucination) {
        return resultado.problemas?.length > 0 || resultado.valido === false;
      }
      return resultado.valido !== false;
    }

    case 'match_relevance': {
      if (caso.expected.primeiro_relevante) {
        return resultado[0]?.match_score > 70;
      }
      return true;
    }

    case 'qualification': {
      const score = resultado.total || resultado.score || 0;
      if (caso.expected.score_min) return score >= caso.expected.score_min;
      if (caso.expected.score_max) return score <= caso.expected.score_max;
      return true;
    }

    default:
      return false;
  }
}

// ═══════════════════════════════════════════
// CI/CD Eval Gate
// ============================================================
export async function evalGate() {
  const { detectIntent, extractEntities, calcularScore } = await import('../pipeline/ai-pipeline.js');
  const { validarResposta } = await import('../pipeline/anti-hallucination.js');

  const [intentEval, entityEval, hallucEval] = await Promise.all([
    runEval('intent', (c) => detectIntent(c.input)),
    runEval('entities', (c) => extractEntities(c.input)),
    runEval('hallucination', (c) => validarResposta(c.resposta, c.contexto_imoveis, 'test-tenant')),
  ]);

  const todos = [intentEval, entityEval, hallucEval];
  const acuraciaMedia = todos.reduce((sum, e) => sum + parseFloat(e.acuracia), 0) / todos.length;
  const passou = acuraciaMedia >= 70; // Threshold mínimo

  const relatorio = {
    passou,
    acuracia_media: acuraciaMedia.toFixed(1) + '%',
    detalhes: {
      intent: intentEval.acuracia,
      entities: entityEval.acuracia,
      hallucination: hallucEval.acuracia,
    },
    timestamp: new Date().toISOString(),
  };

  log.info('eval_gate', relatorio);

  return relatorio;
}
