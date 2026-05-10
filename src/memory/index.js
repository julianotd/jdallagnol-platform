// ============================================================
// Conversational Memory Architecture
// ============================================================
// Memória episódica: lembra mudanças de vida do cliente.
// Isso muda recomendação ao longo do tempo.
// ============================================================

import { routeCompletion } from '../pipeline/model-router.js';
import { supabase } from '../lib/supabase.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'memory' });

// ═══════════════════════════════════════════
// Tipos de Memória
// ═══════════════════════════════════════════
const MEMORY_TYPES = {
  EPISODIC: 'episodic',     // Eventos na vida do cliente
  SEMANTIC: 'semantic',     // Preferências consolidadas
  PROCEDURAL: 'procedural', // Padrões de comportamento
};

// ═══════════════════════════════════════════
// Extrair Memória Episódica
// ═══════════════════════════════════════════
export async function extrairMemoriaEpisodica(leadId, mensagem) {
  const result = await routeCompletion('lite', [
    {
      role: 'system',
      content: `Analise se a mensagem contém informação pessoal relevante sobre o cliente que pode afetar sua busca por imóveis.

Eventos importantes:
- Mudança familiar (casamento, separação, filho, mudança de cidade)
- Mudança financeira (promoção, demissão, herança, venda de imóvel)
- Mudança de preferência (antes queria X, agora quer Y)
- Prazo/urgência (precisa até data X, pressão do empregador)
- Restrição nova (alergia, mobilidade, pets)

Retorne JSON:
{
  "tem_memoria": true/false,
  "tipo": "familiar" | "financeiro" | "preferencia" | "prazo" | "restricao",
  "resumo": "breve descrição do evento",
  "impacto_recomendacao": "como isso muda a busca",
  "prioridade": "alta" | "media" | "baixa"
}`
    },
    { role: 'user', content: mensagem }
  ]);

  try {
    const memoria = JSON.parse(result.content);
    if (memoria.tem_memoria) {
      await salvarMemoria(leadId, MEMORY_TYPES.EPISODIC, memoria);
    }
    return memoria;
  } catch {
    return { tem_memoria: false };
  }
}

// ═══════════════════════════════════════════
// Consolidar Memória Semântica
// ============================================================
export async function consolidarPreferencias(leadId) {
  const { data: conversas } = await supabase
    .from('conversas')
    .select('role, content')
    .eq('lead_id', leadId)
    .order('created_at', { ascending: true })
    .limit(30);

  if (!conversas || conversas.length < 3) return null;

  const historico = conversas.map(c => `${c.role === 'user' ? 'Cliente' : 'IA'}: ${c.content}`).join('\n');

  const result = await routeCompletion('standard', [
    {
      role: 'system',
      content: `Consolide as preferências imobiliárias do cliente baseado em TODA a conversa.
Extraia APENAS informações confirmadas pelo cliente (não inferidas pela IA).

Retorne JSON:
{
  "finalidade": "compra" | "aluguel",
  "tipo_preferido": ["casa", "apartamento", ...],
  "faixa_valor": {"min": number, "max": number},
  "quartos_desejados": number,
  "suites_desejadas": number,
  "vagas_desejadas": number,
  "bairros_preferidos": ["..."],
  "bairros_evitar": ["..."],
  "caracteristicas_importantes": ["piscina", "varanda", ...],
  "estilo_preferido": "moderno" | "classico" | "funcional",
  "motivacao_principal": "moradia" | "investimento" | "comercial",
  "restricoes": ["..."],
  "urgencia": "alta" | "media" | "baixa",
  "confianca": 0.0-1.0
}

Confiança: quão certo você está dessas preferências (0 = nada, 1 = totalmente certo).`
    },
    { role: 'user', content: historico }
  ]);

  try {
    const prefs = JSON.parse(result.content);

    // Salvar como memória semântica
    await supabase
      .from('leads')
      .update({
        preferencias: prefs,
        updated_at: new Date().toISOString(),
      })
      .eq('id', leadId);

    return prefs;
  } catch {
    return null;
  }
}

// ═══════════════════════════════════════════
// Detectar Padrões de Comportamento
// ============================================================
export async function detectarPadroes(leadId) {
  const { data: conversas } = await supabase
    .from('conversas')
    .select('role, content, created_at')
    .eq('lead_id', leadId)
    .order('created_at', { ascending: true });

  if (!conversas || conversas.length < 5) return null;

  const mensagensCliente = conversas
    .filter(c => c.role === 'user')
    .map(c => c.content);

  const result = await routeCompletion('lite', [
    {
      role: 'system',
      content: `Analise padrões de comportamento do cliente.
Retorne JSON:
{
  "estilo_comunicacao": "direto" | "conversador" | "analitico" | "emocional",
  "horarios_ativo": ["manha", "tarde", "noite"],
  "tempo_resposta_estimado": "rapido" | "medio" | "lento",
  "nivel_decisao": "decidido" | "indeciso" | "pesquisador",
  "sensibilidade_preco": "alta" | "media" | "baixa",
  "padroes": ["observações comportamentais relevantes"]
}`
    },
    { role: 'user', content: mensagensCliente.join('\n---\n') }
  ]);

  try {
    const padroes = JSON.parse(result.content);
    await salvarMemoria(leadId, MEMORY_TYPES.PROCEDURAL, padroes);
    return padroes;
  } catch {
    return null;
  }
}

// ═══════════════════════════════════════════
// Contexto Enrichment (para resposta da IA)
// ============================================================
export async function enriquecerContexto(leadId) {
  const memorias = await getMemorias(leadId);

  const contexto = [];

  // Memórias episódicas (eventos de vida)
  const episodicas = memorias.filter(m => m.tipo === MEMORY_TYPES.EPISODIC);
  if (episodicas.length > 0) {
    contexto.push(`## Eventos na vida do cliente\n${episodicas.map(m => `- ${m.dados.resumo} (${m.dados.tipo})`).join('\n')}`);
  }

  // Padrões comportamentais
  const procedurais = memorias.filter(m => m.tipo === MEMORY_TYPES.PROCEDURAL);
  if (procedurais.length > 0) {
    const ultimo = procedurais[procedurais.length - 1];
    contexto.push(`## Padrão do cliente\nEstilo: ${ultimo.dados.estilo_comunicacao}. Decisão: ${ultimo.dados.nivel_decisao}. Sensibilidade preço: ${ultimo.dados.sensibilidade_preco}.`);
  }

  return contexto.join('\n\n');
}

// ═══════════════════════════════════════════
// Storage
// ============================================================
async function salvarMemoria(leadId, tipo, dados) {
  try {
    // Usar tabela de eventos como storage de memória
    await supabase
      .from('eventos')
      .insert({
        tenant_id: dados.tenant_id || null,
        lead_id: leadId,
        tipo: `memory_${tipo}`,
        dados: {
          tipo_memoria: tipo,
          ...dados,
          recorded_at: new Date().toISOString(),
        },
      });
  } catch (err) {
    log.error('memory_save_failed', { error: err.message, leadId, tipo });
  }
}

async function getMemorias(leadId) {
  const { data } = await supabase
    .from('eventos')
    .select('tipo, dados, created_at')
    .eq('lead_id', leadId)
    .like('tipo', 'memory_%')
    .order('created_at', { ascending: true });

  return (data || []).map(e => ({
    tipo: e.dados.tipo_memoria || e.tipo.replace('memory_', ''),
    dados: e.dados,
    created_at: e.created_at,
  }));
}
