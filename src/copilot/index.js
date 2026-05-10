// ============================================================
// Broker Copilot
// ============================================================
// IA que ajuda o corretor a ser mais eficiente.
// Resume leads, sugere respostas, prevê fechamento.
// ============================================================

import { routeCompletion } from '../pipeline/model-router.js';
import { supabase } from '../lib/supabase.js';
import { createLogger } from '../services/analytics.js';

const log = createLogger({ service: 'copilot' });

// ═══════════════════════════════════════════
// Resumo do Lead para o Corretor
// ═══════════════════════════════════════════
export async function resumirLeadParaCorretor(leadId) {
  const { data: lead } = await supabase
    .from('leads')
    .select('*, corretores(nome)')
    .eq('id', leadId)
    .single();

  if (!lead) throw new Error('Lead não encontrado');

  const { data: conversas } = await supabase
    .from('conversas')
    .select('role, content, created_at')
    .eq('lead_id', leadId)
    .order('created_at', { ascending: true })
    .limit(20);

  const { data: recomendacoes } = await supabase
    .from('recomendacoes')
    .select('*, imoveis(titulo, valor, bairro)')
    .eq('lead_id', leadId)
    .order('score', { ascending: false })
    .limit(5);

  const historicoTexto = (conversas || [])
    .map(c => `${c.role === 'user' ? 'Cliente' : 'IA'}: ${c.content}`)
    .join('\n');

  const result = await routeCompletion('standard', [
    {
      role: 'system',
      content: `Gere um resumo executivo deste lead para o corretor.
Formato:
📌 PERFIL: nome, contato, score
🎯 BUSCA: o que procura (tipo, valor, região, quartos)
💡 INSIGHTS: comportamento, urgência, objeções
📋 PRÓXIMO PASSO: ação recomendada
⚡ PRIORIDADE: alta/média/baixa + motivo

Seja direto e acionável. Máximo 15 linhas.`
    },
    {
      role: 'user',
      content: `Lead: ${lead.nome || 'Anônimo'} | Score: ${lead.score}/100 | Status: ${lead.status}
WhatsApp: ${lead.whatsapp || 'N/A'} | Email: ${lead.email || 'N/A'}
Preferências: ${JSON.stringify(lead.preferencias || {}, null, 2)}
Conversa com IA:\n${historicoTexto || 'Sem histórico'}
Imóveis recomendados: ${(recomendacoes || []).map(r => r.imoveis?.titulo).join(', ') || 'Nenhum'}`
    }
  ]);

  return {
    resumo: result.content,
    lead: {
      id: lead.id,
      nome: lead.nome,
      score: lead.score,
      status: lead.status,
      whatsapp: lead.whatsapp,
    },
    recomendacoes: recomendacoes || [],
    custo_usd: result.usage.cost_usd,
  };
}

// ═══════════════════════════════════════════
// Sugerir Resposta para o Corretor
// ═══════════════════════════════════════════
export async function sugerirRespostaCorretor(leadId, mensagemCliente) {
  const { data: lead } = await supabase
    .from('leads')
    .select('*')
    .eq('id', leadId)
    .single();

  const { data: conversas } = await supabase
    .from('conversas')
    .select('role, content')
    .eq('lead_id', leadId)
    .order('created_at', { ascending: true })
    .limit(10);

  const historico = (conversas || [])
    .map(c => `${c.role === 'user' ? 'Cliente' : 'IA'}: ${c.content}`)
    .join('\n');

  const result = await routeCompletion('standard', [
    {
      role: 'system',
      content: `Gere 3 opções de resposta para o corretor enviar via WhatsApp.
Cada opção com tom diferente:
1. Consultiva (pergunta para entender melhor)
2. Direta (oferece solução/imóvel)
3. Relacional (constrói rapport)

Formato:
**Opção 1 — Consultiva:**
[texto]

**Opção 2 — Direta:**
[texto]

**Opção 3 — Relacional:**
[texto]

Cada opção: máximo 3 linhas, linguagem WhatsApp natural.`
    },
    {
      role: 'user',
      content: `Perfil do lead: ${JSON.stringify(lead?.preferencias || {}, null, 2)}
Histórico:\n${historico || 'Primeiro contato'}
Mensagem recebida: "${mensagemCliente}"`
    }
  ]);

  return {
    sugestoes: result.content,
    custo_usd: result.usage.cost_usd,
  };
}

// ═══════════════════════════════════════════
// Prever Probabilidade de Fechamento
// ═══════════════════════════════════════════
export async function preverFechamento(leadId) {
  const { data: lead } = await supabase
    .from('leads')
    .select('*')
    .eq('id', leadId)
    .single();

  if (!lead) throw new Error('Lead não encontrado');

  const { data: conversas } = await supabase
    .from('conversas')
    .select('role, content, created_at')
    .eq('lead_id', leadId)
    .order('created_at', { ascending: true });

  const { data: agendamentos } = await supabase
    .from('agendamentos')
    .select('status, data_hora')
    .eq('lead_id', leadId);

  // Calcular features
  const features = {
    score: lead.score || 0,
    conversas_count: conversas?.length || 0,
    tem_agendamento: (agendamentos || []).length > 0,
    visitas_realizadas: (agendamentos || []).filter(a => a.status === 'realizado').length,
    dias_desde_criacao: Math.floor((Date.now() - new Date(lead.created_at).getTime()) / 86400000),
    dias_desde_ultimo_contato: lead.last_contact
      ? Math.floor((Date.now() - new Date(lead.last_contact).getTime()) / 86400000)
      : 999,
    tem_whatsapp: !!lead.whatsapp,
    tem_preferencias_completas: !!(lead.preferencias?.finalidade && lead.preferencias?.valor_max),
  };

  const result = await routeCompletion('lite', [
    {
      role: 'system',
      content: `Baseado nos dados do lead, estime a probabilidade de fechamento.
Retorne JSON:
{
  "probabilidade": 0-100,
  "fatores_positivos": ["..."],
  "fatores_negativos": ["..."],
  "acao_recomendada": "...",
  "urgencia": "alta" | "media" | "baixa"
}`
    },
    {
      role: 'user',
      content: JSON.stringify(features, null, 2)
    }
  ]);

  try {
    return JSON.parse(result.content);
  } catch {
    return { probabilidade: 50, acao_recomendada: 'Acompanhar' };
  }
}

// ═══════════════════════════════════════════
// Gerar Follow-up Automático
// ============================================================
export async function gerarFollowUpPersonalizado(leadId, template) {
  const { data: lead } = await supabase
    .from('leads')
    .select('*')
    .eq('id', leadId)
    .single();

  const templates = {
    'pos_visita': {
      prompt: 'Gere mensagem de follow-up pós-visita. Pergunte o que achou, ofereça alternativas.',
      maxLinhas: 4,
    },
    'novo_imovel': {
      prompt: 'Gere mensagem avisando sobre novo imóvel que combina com o perfil do lead.',
      maxLinhas: 3,
    },
    'reengajamento': {
      prompt: 'Gere mensagem para reengajar lead parado há alguns dias. Seja sutil, não insistente.',
      maxLinhas: 3,
    },
    'financiamento': {
      prompt: 'Gere mensagem oferecendo ajuda com financiamento. Inclua simulação básica.',
      maxLinhas: 4,
    },
    'aniversario': {
      prompt: 'Gere mensagem de aniversário ou data especial. Pessoal, não comercial.',
      maxLinhas: 2,
    },
  };

  const tpl = templates[template] || templates['reengajamento'];

  const result = await routeCompletion('standard', [
    {
      role: 'system',
      content: `${tpl.prompt}
Seja breve, humano, consultivo. Máximo ${tpl.maxLinhas} linhas.
NÃO use markdown. Linguagem WhatsApp natural.
Inclua call-to-action sutil.`
    },
    {
      role: 'user',
      content: `Lead: ${lead.nome || 'Cliente'} | Score: ${lead.score} | Status: ${lead.status}
Preferências: ${JSON.stringify(lead.preferencias || {})}`
    }
  ]);

  return {
    mensagem: result.content,
    template,
    custo_usd: result.usage.cost_usd,
  };
}
