// ============================================================
// Broker Service — Distribuição Inteligente de Leads
// ============================================================
import { supabase } from '../lib/supabase.js';

// ═══════════════════════════════════════════
// Distribuição automática
// ═══════════════════════════════════════════
export async function distribuirLead(lead) {
  // Buscar corretores ativos do tenant
  const { data: corretores } = await supabase
    .from('usuarios')
    .select('*')
    .eq('tenant_id', lead.tenant_id)
    .eq('papel', 'corretor')
    .eq('ativo', true);

  if (!corretores || corretores.length === 0) {
    console.warn(`Nenhum corretor ativo para tenant ${lead.tenant_id}`);
    return null;
  }

  // Algoritmo de scoring para cada corretor
  const scored = corretores.map(c => {
    let score = 0;

    // 1. Menos leads ativos = mais prioridade (balanceamento)
    const leadsAtivos = c.performance?.leads_ativos || 0;
    score += Math.max(0, 50 - leadsAtivos * 5);

    // 2. Região compatível
    const regioesCorretor = c.regioes || [];
    const bairrosLead = lead.preferencias?.bairro_preferido || [];
    if (regioesCorretor.length > 0 && bairrosLead.length > 0) {
      const match = regioesCorretor.some(r =>
        bairrosLead.some(b => b.toLowerCase().includes(r.toLowerCase()))
      );
      if (match) score += 30;
    }

    // 3. Especialidade compatível
    const especialidadesCorretor = c.especialidades || [];
    const tipoImovel = lead.preferencias?.tipo?.[0];
    const padrao = lead.preferencias?.padrao;
    if (especialidadesCorretor.includes(tipoImovel)) score += 15;
    if (especialidadesCorretor.includes(padrao)) score += 10;

    // 4. Performance de conversão
    const conversao = c.performance?.conversao || 0;
    score += conversao * 0.2;

    // 5. Tempo de resposta médio (menor = melhor)
    const tempoResposta = c.performance?.tempo_resposta_medio || 999;
    if (tempoResposta < 300) score += 10;  // < 5min
    else if (tempoResposta < 900) score += 5; // < 15min

    return { corretor: c, score };
  });

  // Ordenar por score e pegar o melhor
  scored.sort((a, b) => b.score - a.score);
  const melhor = scored[0];

  if (!melhor) return null;

  // Atribuir lead
  await supabase
    .from('leads')
    .update({
      corretor_id: melhor.corretor.id,
      distribuido_em: new Date().toISOString(),
    })
    .eq('id', lead.id);

  // Atualizar contador do corretor
  const perf = melhor.corretor.performance || {};
  perf.leads_ativos = (perf.leads_ativos || 0) + 1;
  await supabase
    .from('usuarios')
    .update({ performance: perf })
    .eq('id', melhor.corretor.id);

  // Registrar evento
  await supabase
    .from('eventos')
    .insert({
      tenant_id: lead.tenant_id,
      lead_id: lead.id,
      tipo: 'lead_distributed',
      dados: {
        corretor_id: melhor.corretor.id,
        corretor_nome: melhor.corretor.nome,
        score_distribuicao: melhor.score,
      },
    });

  return melhor.corretor;
}

// ═══════════════════════════════════════════
// Redistribuição (leads sem resposta)
// ═══════════════════════════════════════════
export async function redistribuirLevesParados() {
  const limite = new Date(Date.now() - 30 * 60 * 1000); // 30min sem resposta

  const { data: leadsParados } = await supabase
    .from('leads')
    .select('*')
    .in('status', ['novo', 'contatado'])
    .not('corretor_id', 'is', null)
    .lt('last_contact', limite.toISOString())
    .limit(50);

  if (!leadsParados) return;

  for (const lead of leadsParados) {
    const corretor = await distribuirLead(lead);
    if (corretor) {
      console.log(`Lead ${lead.id} redistribuído para ${corretor.nome}`);
    }
  }
}

// ═══════════════════════════════════════════
// Atualizar performance do corretor
// ═══════════════════════════════════════════
export async function atualizarPerformance(corretorId) {
  const { data: lead } = await supabase
    .from('leads')
    .select('status')
    .eq('corretor_id', corretorId);

  if (!lead) return;

  const total = lead.length;
  const convertidos = lead.filter(l => l.status === 'convertido').length;
  const ativos = lead.filter(l => !['convertido', 'perdido'].includes(l.status)).length;

  await supabase
    .from('usuarios')
    .update({
      performance: {
        leads_ativos: ativos,
        leads_total: total,
        conversao: total > 0 ? Math.round((convertidos / total) * 100) : 0,
      },
    })
    .eq('id', corretorId);
}
