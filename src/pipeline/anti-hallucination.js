// ============================================================
// Anti-Hallucination Layer
// ============================================================
// Toda resposta da IA é validada contra o banco antes de enviar.
// Se não grounded → bloqueada ou corrigida.
// ============================================================

import { supabase } from '../lib/supabase.js';
import { createLogger } from '../services/analytics.js';
import { eventBus, EventTypes } from '../events/event-bus.js';

const log = createLogger({ service: 'anti-hallucination' });

// ═══════════════════════════════════════════
// Validação de Resposta
// ═══════════════════════════════════════════
export async function validarResposta(resposta, imoveisContexto, tenantId) {
  const problemas = [];

  // 1. Detectar menções a imóveis específicos na resposta
  const imoveisMencionados = extrairImoveisMencionados(resposta);

  // 2. Verificar se imóveis mencionados existem no contexto
  for (const mencionado of imoveisMencionados) {
    const existeNoContexto = imoveisContexto.some(i =>
      i.titulo?.toLowerCase().includes(mencionado.titulo?.toLowerCase()) ||
      i.id === mencionado.id
    );

    if (!existeNoContexto && mencionado.titulo) {
      // Verificar no banco
      const existeNoBanco = await verificarImovelExiste(tenantId, mencionado);
      if (!existeNoBanco) {
        problemas.push({
          tipo: 'imovel_inexistente',
          descricao: `IA mencionou imóvel inexistente: "${mencionado.titulo}"`,
          severidade: 'alta',
        });
      }
    }
  }

  // 3. Detectar valores inventados
  const valoresMencionados = extrairValores(resposta);
  for (const valor of valoresMencionados) {
    const compativel = imoveisContexto.some(i => {
      const diff = Math.abs(i.valor - valor) / i.valor;
      return diff < 0.3; // tolerância de 30%
    });

    if (!compativel && imoveisContexto.length > 0) {
      problemas.push({
        tipo: 'valor_inventado',
        descricao: `IA mencionou valor R$ ${valor.toLocaleString('pt-BR')} que não corresponde a nenhum imóvel do contexto`,
        severidade: 'alta',
      });
    }
  }

  // 4. Detectar disponibilidade falsa
  const disponivelMatch = resposta.match(/disponível|à venda|para alugar|em estoque/gi);
  if (disponivelMatch && imoveisContexto.length === 0) {
    problemas.push({
      tipo: 'disponibilidade_falsa',
      descricao: 'IA mencionou disponibilidade sem ter imóveis no contexto',
      severidade: 'alta',
    });
  }

  // 5. Detectar informações de financiamento inventadas
  const financMatch = resposta.match(/(\d+[,\.]\d+)%.*a\.?a\.?|taxa de (\d+)/gi);
  if (financMatch) {
    // Verificar se as taxas são realistas (entre 7% e 15% a.a.)
    for (const match of financMatch) {
      const taxa = parseFloat(match.replace(/[^\d.,]/g, '').replace(',', '.'));
      if (taxa < 5 || taxa > 20) {
        problemas.push({
          tipo: 'taxa_irreal',
          descricao: `IA mencionou taxa de ${taxa}% que é irrealista`,
          severidade: 'media',
        });
      }
    }
  }

  // 6. Detectar CRECI, CNPJ inventados
  const creciMatch = resposta.match(/CRECI[:\s]*[\d.-]+/gi);
  if (creciMatch) {
    // Se mencionou CRECI, verificar se é o do tenant
    const { data: tenant } = await supabase
      .from('tenants')
      .select('branding')
      .eq('id', tenantId)
      .single();

    const creciReal = tenant?.branding?.creci;
    if (creciReal) {
      for (const mencionado of creciMatch) {
        if (!mencionado.includes(creciReal)) {
          problemas.push({
            tipo: 'creci_inventado',
            descricao: `IA mencionou CRECI diferente do registrado`,
            severidade: 'alta',
          });
        }
      }
    }
  }

  return {
    valido: problemas.filter(p => p.severidade === 'alta').length === 0,
    problemas,
    corrigida: problemas.length > 0 ? await corrigirResposta(resposta, problemas, imoveisContexto) : null,
  };
}

// ═══════════════════════════════════════════
// Extração de entidades da resposta
// ═══════════════════════════════════════════
function extrairImoveisMencionados(texto) {
  const imoveis = [];

  // Padrões comuns de menção a imóveis
  const patterns = [
    /(?:apartamento|casa|cobertura|terreno|sala)[^.!?]*?(?:no |em |do )\s*([A-ZÀ-Ú][a-zà-ú]+(?:\s+[A-ZÀ-Ú][a-zà-ú]+)*)/gi,
    /(?:Rua|Av\.?|Avenida)\s+[A-ZÀ-Ú][^.!?]{5,40}/gi,
  ];

  for (const pattern of patterns) {
    const matches = [...texto.matchAll(pattern)];
    for (const match of matches) {
      imoveis.push({ titulo: match[0].trim(), raw: match[0] });
    }
  }

  return imoveis;
}

function extrairValores(texto) {
  const valores = [];
  const patterns = [
    /R\$\s*([\d.]+(?:,\d{2})?)/g,
    /([\d.]+)\s*(?:mil|reais)/gi,
  ];

  for (const pattern of patterns) {
    const matches = [...texto.matchAll(pattern)];
    for (const match of matches) {
      let valor = match[1].replace(/\./g, '').replace(',', '.');
      valor = parseFloat(valor);
      if (match[0].toLowerCase().includes('mil')) valor *= 1000;
      if (valor > 10000) valores.push(valor);
    }
  }

  return valores;
}

async function verificarImovelExiste(tenantId, mencionado) {
  try {
    const { data } = await supabase
      .from('imoveis')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('ativo', true)
      .ilike('titulo', `%${mencionado.titulo}%`)
      .limit(1);

    return data && data.length > 0;
  } catch {
    return false; // Em caso de erro, assumir que não existe (seguro)
  }
}

// ═══════════════════════════════════════════
// Correção de Resposta
// ═══════════════════════════════════════════
async function corrigirResposta(resposta, problemas, imoveisContexto) {
  let corrigida = resposta;

  // Se mencionou imóvel inexistente → remover menção
  for (const problema of problemas) {
    if (problema.tipo === 'imovel_inexistente') {
      // Substituir por menção genérica
      corrigida = corrigida.replace(
        /(?:apartamento|casa|cobertura)[^.!?]*?(?:no |em )[^.!?]{5,40}[.!?]/gi,
        '. '
      );
    }

    if (problema.tipo === 'valor_inventado') {
      // Remover valores específicos, manter faixa
      corrigida = corrigida.replace(/R\$\s*[\d.]+(?:,\d{2})?/g, (match) => {
        const valor = parseFloat(match.replace(/[^\d]/g, ''));
        const imovelProximo = imoveisContexto.find(i => {
          const diff = Math.abs(i.valor - valor) / i.valor;
          return diff < 0.5;
        });
        return imovelProximo
          ? `R$ ${Number(imovelProximo.valor).toLocaleString('pt-BR')}`
          : 'valor sob consulta';
      });
    }
  }

  // Se a resposta ficou muito curta após correção, adicionar disclaimer
  if (corrigida.length < 50) {
    corrigida = 'Temos opções disponíveis que podem te interessar. Para informações detalhadas sobre valores e disponibilidade, posso conectar você com um de nossos corretores. Qual a melhor forma de contato?';
  }

  return corrigida;
}

// ═══════════════════════════════════════════
// Wrapper: Validar antes de enviar
// ═══════════════════════════════════════════
export async function respostaSegura(resposta, imoveisContexto, tenantId, leadId) {
  const validacao = await validarResposta(resposta, imoveisContexto, tenantId);

  if (!validacao.valido) {
    log.warn('hallucination_blocked', {
      lead_id: leadId,
      problemas: validacao.problemas.map(p => p.tipo),
    });

    eventBus.emit(EventTypes.AI_HALLUCINATION_BLOCKED, {
      tenantId,
      leadId,
      problemas: validacao.problemas,
      respostaOriginal: resposta.substring(0, 200),
    });

    return validacao.corrigida || resposta;
  }

  return resposta;
}
