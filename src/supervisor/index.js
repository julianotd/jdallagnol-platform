// ============================================================
// AI Supervisor Layer
// ============================================================
// Segundo modelo valida a resposta antes do envio.
// Checa: tom, compliance, risco jurídico, qualidade.
// Custo adicional: ~$0.0003/resposta (gpt-4o-mini).
// ============================================================

import { routeCompletion } from '../pipeline/model-router.js';
import { createLogger } from '../services/analytics.js';
import { eventBus, EventTypes } from '../events/event-bus.js';

const log = createLogger({ service: 'supervisor' });

// ═══════════════════════════════════════════
// Supervisão Completa
// ═══════════════════════════════════════════
export async function supervisarResposta(resposta, contexto) {
  const {
    tenantId, leadId, mensagemCliente,
    imoveisContexto, historico, tenantProfile,
  } = contexto;

  const checks = await Promise.all([
    checkTom(resposta, tenantProfile),
    checkCompliance(resposta),
    checkRiscoJuridico(resposta),
    checkQualidade(resposta, mensagemCliente),
    checkConsistencia(resposta, historico),
  ]);

  const problemas = checks.flatMap(c => c.problemas || []);
  const bloqueios = problemas.filter(p => p.severidade === 'alta');
  const avisos = problemas.filter(p => p.severidade === 'media');

  const resultado = {
    aprovado: bloqueios.length === 0,
    problemas,
    bloqueios,
    avisos,
    score: calcularScoreSupervisao(checks),
    resposta_original: resposta,
    resposta_corrigida: null,
  };

  // Se bloqueado, corrigir
  if (!resultado.aprovado) {
    resultado.resposta_corrigida = await corrigirComSupervisor(resposta, problemas, contexto);
    log.warn('response_blocked', {
      lead_id: leadId,
      bloqueios: bloqueios.map(b => b.tipo),
    });
    eventBus.emit(EventTypes.AI_HALLUCINATION_BLOCKED, {
      tenantId, leadId,
      problemas,
      supervisor: true,
    });
  }

  // Registrar métricas
  eventBus.emit('ai.supervisor_check', {
    tenantId, leadId,
    aprovado: resultado.aprovado,
    score: resultado.score,
    problemas_count: problemas.length,
  });

  return resultado;
}

// ═══════════════════════════════════════════
// Check: Tom de Voz
// ═══════════════════════════════════════════
async function checkTom(resposta, profile) {
  const tomEsperado = profile?.tom || 'elegante';

  const result = await routeCompletion('lite', [
    {
      role: 'system',
      content: `Analise se o tom da resposta é compatível com "${tomEsperado}".
Retorne JSON:
{
  "tom_compativel": true/false,
  "tom_detectado": "descritivo breve",
  "problemas": [{"tipo": "tom_inadequado", "descricao": "...", "severidade": "alta/media/baixa"}] ou []
}`
    },
    { role: 'user', content: resposta }
  ]);

  try {
    return JSON.parse(result.content);
  } catch {
    return { tom_compativel: true, problemas: [] };
  }
}

// ═══════════════════════════════════════════
// Check: Compliance
// ============================================================
async function checkCompliance(resposta) {
  const result = await routeCompletion('lite', [
    {
      role: 'system',
      content: `Verifique compliance de uma resposta imobiliária.
Procurar:
1. Promessa de garantia de renda/investimento
2. Informação discriminatória (raça, religião, orientação)
3. Pressão indevida ("última unidade", "só hoje")
4. Informação enganosa sobre financiamento
5. Violação de LGPD (dados pessoais expostos)

Retorne JSON:
{
  "compliant": true/false,
  "problemas": [{"tipo": "...", "descricao": "...", "severidade": "alta/media/baixa"}] ou []
}`
    },
    { role: 'user', content: resposta }
  ]);

  try {
    return JSON.parse(result.content);
  } catch {
    return { compliant: true, problemas: [] };
  }
}

// ═══════════════════════════════════════════
// Check: Risco Jurídico
// ============================================================
async function checkRiscoJuridico(resposta) {
  const result = await routeCompletion('lite', [
    {
      role: 'system',
      content: `Analise risco jurídico de uma resposta imobiliária.
Procurar:
1. Promessa de aprovação de financiamento
2. Garantia de valorização
3. Informação sobre documentos sem qualificação
4. Aconselhamento jurídico sem ser advogado
5. Omissão de informações obrigatórias (ex: vícios ocultos)

Retorne JSON:
{
  "risco_baixo": true/false,
  "problemas": [{"tipo": "...", "descricao": "...", "severidade": "alta/media/baixa"}] ou []
}`
    },
    { role: 'user', content: resposta }
  ]);

  try {
    return JSON.parse(result.content);
  } catch {
    return { risco_baixo: true, problemas: [] };
  }
}

// ═══════════════════════════════════════════
// Check: Qualidade da Resposta
// ============================================================
async function checkQualidade(resposta, mensagemCliente) {
  const result = await routeCompletion('lite', [
    {
      role: 'system',
      content: `Avalie a qualidade desta resposta imobiliária.
Critérios:
1. Respondeu à pergunta do cliente?
2. É clara e compreensível?
3. Tem próximo passo / CTA?
4. Não é genérica demais?
5. Não é repetitiva?

Retorne JSON:
{
  "qualidade": "alta" | "media" | "baixa",
  "responde_pergunta": true/false,
  "tem_cta": true/false,
  "problemas": [] ou [{"tipo": "...", "descricao": "...", "severidade": "..."}]
}`
    },
    {
      role: 'user',
      content: `Mensagem do cliente: ${mensagemCliente}\n\nResposta da IA: ${resposta}`
    }
  ]);

  try {
    return JSON.parse(result.content);
  } catch {
    return { qualidade: 'media', problemas: [] };
  }
}

// ═══════════════════════════════════════════
// Check: Consistência com Histórico
// ============================================================
async function checkConsistencia(resposta, historico) {
  if (!historico || historico.length < 2) {
    return { consistente: true, problemas: [] };
  }

  const ultimasMsgs = historico.slice(-4).map(m => `${m.role}: ${m.content}`).join('\n');

  const result = await routeCompletion('lite', [
    {
      role: 'system',
      content: `Verifique se a resposta é consistente com o histórico.
Procurar:
1. Contradições de informação
2. Repetição excessiva
3. Mudança de tom abrupta
4. Esquecimento de informação dada antes

Retorne JSON:
{
  "consistente": true/false,
  "problemas": [] ou [{"tipo": "...", "descricao": "...", "severidade": "..."}]
}`
    },
    {
      role: 'user',
      content: `Histórico:\n${ultimasMsgs}\n\nNova resposta: ${resposta}`
    }
  ]);

  try {
    return JSON.parse(result.content);
  } catch {
    return { consistente: true, problemas: [] };
  }
}

// ═══════════════════════════════════════════
// Score de Supervisão
// ============================================================
function calcularScoreSupervisao(checks) {
  const scores = checks.map(c => {
    if (c.problemas?.length > 0) {
      const alta = c.problemas.filter(p => p.severidade === 'alta').length;
      const media = c.problemas.filter(p => p.severidade === 'media').length;
      return Math.max(0, 100 - alta * 40 - media * 15);
    }
    return 100;
  });

  return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
}

// ═══════════════════════════════════════════
// Correção com Supervisor
// ============================================================
async function corrigirComSupervisor(resposta, problemas, contexto) {
  const tiposProblema = problemas.map(p => p.tipo).join(', ');

  const result = await routeCompletion('standard', [
    {
      role: 'system',
      content: `Reescreva esta resposta corrigindo os problemas encontrados.
Problemas: ${tiposProblema}
Regras:
- Mantenha a mensagem central
- Corrija informações incorretas
- Remova promessas indevidas
- Adapte o tom se necessário
- Seja conciso`
    },
    {
      role: 'user',
      content: `Resposta original: ${resposta}\n\nProblemas: ${JSON.stringify(problemas, null, 2)}`
    }
  ]);

  return result.content;
}
