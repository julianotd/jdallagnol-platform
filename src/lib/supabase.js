// ============================================================
// Supabase Client
// ============================================================
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY;

export const supabase = createClient(supabaseUrl, supabaseKey);

// ============================================================
// Imóveis
// ============================================================
export async function buscarImoveis(filtros = {}) {
  let query = supabase
    .from('imoveis')
    .select('*')
    .eq('ativo', true);

  if (filtros.finalidade) query = query.eq('finalidade', filtros.finalidade);
  if (filtros.tipo) query = query.eq('tipo', filtros.tipo);
  if (filtros.cidade) query = query.ilike('cidade', `%${filtros.cidade}%`);
  if (filtros.bairro) query = query.ilike('bairro', `%${filtros.bairro}%`);
  if (filtros.valor_min) query = query.gte('valor', filtros.valor_min);
  if (filtros.valor_max) query = query.lte('valor', filtros.valor_max);
  if (filtros.quartos) query = query.gte('quartos', filtros.quartos);
  if (filtros.suites) query = query.gte('suites', filtros.suites);
  if (filtros.area_min) query = query.gte('area_total', filtros.area_min);
  if (filtros.vagas) query = query.gte('vagas', filtros.vagas);

  query = query.order('destaque', { ascending: false });
  query = query.order('created_at', { ascending: false });
  query = query.limit(filtros.limite || 10);

  const { data, error } = await query;
  if (error) throw new Error(`Erro ao buscar imóveis: ${error.message}`);
  return data || [];
}

export async function getImovelPorId(id) {
  const { data, error } = await supabase
    .from('imoveis')
    .select('*, corretores(*)')
    .eq('id', id)
    .single();
  if (error) throw new Error(`Imóvel não encontrado: ${error.message}`);
  return data;
}

export async function getImoveisDestaque(limite = 6) {
  const { data, error } = await supabase
    .from('imoveis')
    .select('*')
    .eq('ativo', true)
    .eq('destaque', true)
    .order('created_at', { ascending: false })
    .limit(limite);
  if (error) throw new Error(`Erro ao buscar destaques: ${error.message}`);
  return data || [];
}

// ============================================================
// Leads
// ============================================================
export async function criarLead(dados) {
  const { data, error } = await supabase
    .from('leads')
    .insert(dados)
    .select()
    .single();
  if (error) throw new Error(`Erro ao criar lead: ${error.message}`);
  return data;
}

export async function atualizarLead(id, dados) {
  const { data, error } = await supabase
    .from('leads')
    .update(dados)
    .eq('id', id)
    .select()
    .single();
  if (error) throw new Error(`Erro ao atualizar lead: ${error.message}`);
  return data;
}

export async function getLeadPorWhatsApp(whatsapp) {
  const { data, error } = await supabase
    .from('leads')
    .select('*')
    .eq('whatsapp', whatsapp)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Erro ao buscar lead: ${error.message}`);
  return data;
}

export async function getLeadPorId(id) {
  const { data, error } = await supabase
    .from('leads')
    .select('*, corretores(*)')
    .eq('id', id)
    .single();
  if (error) throw new Error(`Lead não encontrado: ${error.message}`);
  return data;
}

// ============================================================
// Conversas (memória do lead)
// ============================================================
export async function salvarConversa(leadId, role, content, metadata = {}) {
  const { error } = await supabase
    .from('conversas')
    .insert({ lead_id: leadId, role, content, metadata });
  if (error) console.error('Erro ao salvar conversa:', error.message);
}

export async function getHistoricoConversa(leadId, limite = 20) {
  const { data, error } = await supabase
    .from('conversas')
    .select('role, content, created_at')
    .eq('lead_id', leadId)
    .order('created_at', { ascending: true })
    .limit(limite);
  if (error) throw new Error(`Erro ao buscar histórico: ${error.message}`);
  return data || [];
}

// ============================================================
// Agendamentos
// ============================================================
export async function criarAgendamento(dados) {
  const { data, error } = await supabase
    .from('agendamentos')
    .insert(dados)
    .select('*, imoveis(titulo, bairro), leads(nome, telefone)')
    .single();
  if (error) throw new Error(`Erro ao agendar: ${error.message}`);
  return data;
}

// ============================================================
// Recomendações
// ============================================================
export async function salvarRecomendacao(leadId, imovelId, score, motivo) {
  const { error } = await supabase
    .from('imoveis_recomendados')
    .upsert({ lead_id: leadId, imovel_id: imovelId, score, motivo }, { onConflict: 'lead_id,imovel_id' });
  if (error) console.error('Erro ao salvar recomendação:', error.message);
}

export async function getRecomendacoesLead(leadId) {
  const { data, error } = await supabase
    .from('imoveis_recomendados')
    .select('*, imoveis(*)')
    .eq('lead_id', leadId)
    .order('score', { ascending: false })
    .limit(5);
  if (error) throw new Error(`Erro ao buscar recomendações: ${error.message}`);
  return data || [];
}
