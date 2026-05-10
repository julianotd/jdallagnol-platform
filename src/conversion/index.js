// ============================================================
// Conversion Intelligence
// ============================================================
// Prevê: chance de fechamento, risco de abandono,
// melhor horário, melhor corretor, imóvel mais compatível.
// Isso vira revenue engine.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { routeCompletion } from '../pipeline/model-router.js';
import { createLogger } from '../services/analytics.js';
import { eventBus } from '../events/event-bus.js';

const log = createLogger({ service: 'conversion' });

// ═══════════════════════════════════════════
// Predição de Conversão
// ============================================================
export async function preverConversao(leadId) {
  const features = await extrairFeatures(leadId);

  const result = await routeCompletion('standard', [
    {
      role: 'system',
      content: `Você é um modelo preditivo de conversão imobiliária.
Baseado nos features do lead, preveja a probabilidade de conversão.

Retorne JSON:
{
  "probabilidade": 0-100,
  "classificacao": "quente" | "morno" | "frio",
  "fatores_positivos": ["..."],
  "fatores_negativos": ["..."],
  "risco_abandono": 0-100,
  "motivo_principal_risco": "...",
  "acao_recomendada": {
    "tipo": "mensagem" | "agendamento" | "desconto" | "novo_imovel" | "esperar",
    "descricao": "...",
    "urgencia": "imediato" | "24h" | "48h" | "semana"
  },
  "melhor_horario_contato": "manha" | "tarde" | "noite",
  "melhor_canal": "whatsapp" | "telefone" | "email" | "chat"
}`
    },
    {
      role: 'user',
      content: JSON.stringify(features, null, 2)
    }
  ]);

  try {
    const predicao = JSON.parse(result.content);

    // Salvar predição
    await supabase
      .from('eventos')
      .insert({
        tenant_id: features.tenant_id,
        lead_id: leadId,
        tipo: 'conversion_prediction',
        dados: { ...predicao, features },
      });

    // Se quente → ação automática
    if (predicao.classificacao === 'quente') {
      eventBus.emit('lead.hot', {
        tenantId: features.tenant_id,
        leadId,
        probabilidade: predicao.probabilidade,
        acao: predicao.acao_recomendada,
      });
    }

    // Se risco alto → alerta
    if (predicao.risco_abandono > 70) {
      eventBus.emit('lead.churn_risk', {
        tenantId: features.tenant_id,
        leadId,
        risco: predicao.risco_abandono,
        motivo: predicao.motivo_principal_risco,
      });
    }

    return predicao;
  } catch {
    return { probabilidade: 50, classificacao: 'morno', risco_abandono: 30 };
  }
}

// ═══════════════════════════════════════════
// Extração de Features
// ============================================================
async function extrairFeatures(leadId) {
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

  const { data: recomendacoes } = await supabase
    .from('recomendacoes')
    .select('imovel_id, score, visualizado, clicado')
    .eq('lead_id', leadId);

  const { data: feedbacks } = await supabase
    .from('eventos')
    .select('tipo, dados')
    .eq('lead_id', leadId)
    .like('tipo', 'feedback_%');

  // Calcular features
  const conversasUser = (conversas || []).filter(c => c.role === 'user');
  const conversasIA = (conversas || []).filter(c => c.role === 'assistant');

  const agora = Date.now();
  const criadoEm = new Date(lead.created_at).getTime();
  const ultimoContato = lead.last_contact ? new Date(lead.last_contact).getTime() : criadoEm;

  // Calcular média de tempo entre mensagens
  const temposEntreMsgs = [];
  for (let i = 1; i < conversasUser.length; i++) {
    const diff = new Date(conversasUser[i].created_at).getTime() -
                 new Date(conversasUser[i - 1].created_at).getTime();
    temposEntreMsgs.push(diff);
  }
  const tempoMedioEntreMsgs = temposEntreMsgs.length > 0
    ? temposEntreMsgs.reduce((a, b) => a + b, 0) / temposEntreMsgs.length
    : 0;

  return {
    tenant_id: lead.tenant_id,
    // Dados pessoais
    tem_nome: !!lead.nome,
    tem_telefone: !!(lead.whatsapp || lead.telefone),
    tem_email: !!lead.email,

    // Score
    score: lead.score || 0,
    score_detalhes: lead.score_detalhes || {},

    // Engajamento
    total_mensagens: conversasUser.length,
    total_respostas_ia: conversasIA.length,
    dias_desde_criacao: Math.floor((agora - criadoEm) / 86400000),
    dias_desde_ultimo_contato: Math.floor((agora - ultimoContato) / 86400000),
    tempo_medio_entre_msgs_horas: Math.round(tempoMedioEntreMsgs / 3600000),

    // Preferências
    preferencias_completas: !!(lead.preferencias?.finalidade && lead.preferencias?.valor_max),
    finalidade: lead.preferencias?.finalidade,
    valor_max: lead.preferencias?.valor_max,
    quartos: lead.preferencias?.quartos,

    // Interações
    total_agendamentos: (agendamentos || []).length,
    visitas_realizadas: (agendamentos || []).filter(a => a.status === 'realizado').length,
    visitas_canceladas: (agendamentos || []).filter(a => a.status === 'cancelado').length,

    // Recomendações
    imoveis_recomendados: (recomendacoes || []).length,
    imoveis_visualizados: (recomendacoes || []).filter(r => r.visualizado).length,
    imoveis_clicados: (recomendacoes || []).filter(r => r.clicado).length,
    taxa_clique: (recomendacoes || []).length > 0
      ? (recomendacoes || []).filter(r => r.clicado).length / (recomendacoes || []).length
      : 0,

    // Feedback
    feedbacks_positivos: (feedbacks || []).filter(f =>
      f.tipo === 'feedback_thumbs_up' || f.tipo === 'feedback_broker_approved'
    ).length,
    feedbacks_negativos: (feedbacks || []).filter(f =>
      f.tipo === 'feedback_thumbs_down' || f.tipo === 'feedback_broker_corrected'
    ).length,
    correcoes: (feedbacks || []).filter(f => f.tipo === 'feedback_correction').length,

    // Status
    status: lead.status,
    fonte: lead.fonte,
  };
}

// ═══════════════════════════════════════════
// Melhor Horário de Contato
// ============================================================
export async function melhorHorarioContato(leadId) {
  const { data: conversas } = await supabase
    .from('conversas')
    .select('created_at')
    .eq('lead_id', leadId)
    .eq('role', 'user')
    .order('created_at', { ascending: true });

  if (!conversas || conversas.length < 3) {
    return { horario: 'tarde', confianca: 'baixa', motivo: 'Poucos dados' };
  }

  // Contar mensagens por período
  const periodos = { manha: 0, tarde: 0, noite: 0 };
  for (const c of conversas) {
    const hora = new Date(c.created_at).getHours();
    if (hora >= 6 && hora < 12) periodos.manha++;
    else if (hora >= 12 && hora < 18) periodos.tarde++;
    else periodos.noite++;
  }

  const melhor = Object.entries(periodos)
    .sort(([, a], [, b]) => b - a)[0];

  return {
    horario: melhor[0],
    distribuicao: periodos,
    confianca: conversas.length > 10 ? 'alta' : conversas.length > 5 ? 'media' : 'baixa',
  };
}

// ═══════════════════════════════════════════
// Melhor Corretor para o Lead
// ============================================================
export async function melhorCorretor(leadId, tenantId) {
  const { data: lead } = await supabase
    .from('leads')
    .select('preferencias')
    .eq('id', leadId)
    .single();

  const { data: corretores } = await supabase
    .from('usuarios')
    .select('id, nome, regioes, especialidades, performance')
    .eq('tenant_id', tenantId)
    .eq('papel', 'corretor')
    .eq('ativo', true);

  if (!corretores || corretores.length === 0) return null;

  const prefs = lead?.preferencias || {};

  const scored = corretores.map(c => {
    let score = 0;

    // Região
    if (c.regioes?.length > 0 && prefs.bairro_preferido?.length > 0) {
      const match = c.regioes.some(r =>
        prefs.bairro_preferido.some(b => b.toLowerCase().includes(r.toLowerCase()))
      );
      if (match) score += 40;
    }

    // Especialidade
    if (c.especialidades?.includes(prefs.tipo?.[0])) score += 20;
    if (c.especialidades?.includes(prefs.padrao)) score += 15;

    // Performance
    score += (c.performance?.conversao || 0) * 0.3;
    score -= Math.min(30, (c.performance?.leads_ativos || 0) * 3);

    return { corretor: c, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.corretor || null;
}

// ═══════════════════════════════════════════
// Dashboard de Conversão
// ============================================================
export async function getDashboardConversao(tenantId, periodo = 30) {
  const desde = new Date(Date.now() - periodo * 24 * 60 * 60 * 1000).toISOString();

  const { data: predicoes } = await supabase
    .from('eventos')
    .select('dados')
    .eq('tenant_id', tenantId)
    .eq('tipo', 'conversion_prediction')
    .gte('created_at', desde);

  if (!predicoes || predicoes.length === 0) return { total: 0 };

  const classificacoes = { quente: 0, morno: 0, frio: 0 };
  const acoes = {};
  let somaProbabilidade = 0;
  let somaRisco = 0;

  for (const p of predicoes) {
    const d = p.dados;
    classificacoes[d.classificacao] = (classificacoes[d.classificacao] || 0) + 1;
    somaProbabilidade += d.probabilidade || 0;
    somaRisco += d.risco_abandono || 0;
    const acao = d.acao_recomendada?.tipo || 'sem_acao';
    acoes[acao] = (acoes[acao] || 0) + 1;
  }

  return {
    periodo_dias: periodo,
    total_leads_analisados: predicoes.length,
    classificacoes,
    probabilidade_media: Math.round(somaProbabilidade / predicoes.length),
    risco_abandono_medio: Math.round(somaRisco / predicoes.length),
    acoes_recomendadas: acoes,
  };
}
