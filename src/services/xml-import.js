// ============================================================
// XML Import Service — Sync com sistemas imobiliários
// ============================================================
// Compatível com: Vista, Kenlo, Jetimob, inGaia
// ============================================================
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY
);

// ═══════════════════════════════════════════
// Parser XML genérico
// ═══════════════════════════════════════════
function parseXmlImoveis(xmlString, fonte) {
  // Regex-based parser (sem dependência de lib XML)
  const imoveis = [];
  const blocos = xmlString.match(/<Imovel[\s>][\s\S]*?<\/Imovel>/gi) || [];

  for (const bloco of blocos) {
    const get = (tag) => {
      const match = bloco.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return match ? match[1].trim() : null;
    };

    const getNumber = (tag) => {
      const val = get(tag);
      return val ? parseFloat(val.replace(/[^\d.,]/g, '').replace(',', '.')) : null;
    };

    const imovel = {
      xml_id: get('CodigoImovel') || get('Id') || get('Codigo'),
      xml_fonte: fonte,
      titulo: get('Titulo') || get('Nome') || 'Imóvel sem título',
      tipo: mapTipo(get('TipoImovel') || get('Tipo')),
      finalidade: mapFinalidade(get('Finalidade') || get('TipoTransacao')),
      valor: getNumber('Valor') || getNumber('Preco') || 0,
      valor_condominio: getNumber('Condominio') || getNumber('ValorCondominio'),
      cidade: get('Cidade') || 'Concórdia',
      bairro: get('Bairro') || 'Centro',
      endereco: get('Endereco') || get('Logradouro'),
      cep: get('CEP') || get('Cep'),
      area_total: getNumber('AreaTotal') || getNumber('Area'),
      area_util: getNumber('AreaUtil'),
      quartos: parseInt(get('Quartos') || get('Dormitorios') || '0'),
      suites: parseInt(get('Suites') || '0'),
      banheiros: parseInt(get('Banheiros') || get('Bwc') || '0'),
      vagas: parseInt(get('Vagas') || get('Garagem') || '0'),
      descricao: get('Descricao') || get('Observacao'),
      descricao_curta: (get('Descricao') || '').substring(0, 200),
      imagens: extrairImagens(bloco),
      ativo: true,
    };

    if (imovel.xml_id) {
      imoveis.push(imovel);
    }
  }

  return imoveis;
}

function mapTipo(tipo) {
  const map = {
    'casa': 'casa', 'house': 'casa', 'residência': 'casa',
    'apartamento': 'apartamento', 'apartment': 'apartamento', 'flat': 'apartamento',
    'terreno': 'terreno', 'land': 'terreno', 'lote': 'terreno',
    'comercial': 'sala_comercial', 'commercial': 'sala_comercial',
    'cobertura': 'cobertura', 'penthouse': 'cobertura',
    'chácara': 'chacara', 'chacara': 'chacara', 'farm': 'chacara',
    'sítio': 'sitio', 'sitio': 'sitio',
    'loja': 'loja', 'store': 'loja',
    'galpão': 'galpao', 'galpao': 'galpao', 'warehouse': 'galpao',
    'studio': 'studio', 'kitnet': 'studio',
  };
  return map[tipo?.toLowerCase()] || 'casa';
}

function mapFinalidade(finalidade) {
  const map = {
    'venda': 'venda', 'sale': 'venda', 'compra': 'venda',
    'aluguel': 'aluguel', 'rent': 'aluguel', 'locação': 'aluguel', 'locacao': 'aluguel',
  };
  return map[finalidade?.toLowerCase()] || 'venda';
}

function extrairImagens(bloco) {
  const imagens = [];
  const imgMatches = bloco.match(/<Foto[^>]*>([\s\S]*?)<\/Foto>/gi) || [];
  for (const img of imgMatches) {
    const url = img.match(/>([^<]+)</)?.[1]?.trim();
    if (url) imagens.push(url);
  }
  // Fallback: URLFoto, Imagem, etc
  if (imagens.length === 0) {
    const altMatches = bloco.match(/<(URLFoto|Imagem|FotoURL)[^>]*>([^<]+)<\//gi) || [];
    for (const m of altMatches) {
      const url = m.match(/>([^<]+)</)?.[1]?.trim();
      if (url) imagens.push(url);
    }
  }
  return imagens;
}

// ═══════════════════════════════════════════
// Sync Engine
// ═══════════════════════════════════════════
export async function syncXml(tenantId, xmlContent, fonte) {
  const inicio = Date.now();
  const resultado = { importados: 0, atualizados: 0, removidos: 0, erros: [] };

  try {
    const imoveisXml = parseXmlImoveis(xmlContent, fonte);

    for (const imovel of imoveisXml) {
      try {
        // Verificar se já existe
        const { data: existente } = await supabase
          .from('imoveis')
          .select('id, valor, ativo')
          .eq('tenant_id', tenantId)
          .eq('xml_id', imovel.xml_id)
          .eq('xml_fonte', fonte)
          .maybeSingle();

        if (existente) {
          // Atualizar se mudou
          if (existente.valor !== imovel.valor || !existente.ativo) {
            await supabase
              .from('imoveis')
              .update({
                ...imovel,
                tenant_id: tenantId,
                xml_synced_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              })
              .eq('id', existente.id);
            resultado.atualizados++;
          }
        } else {
          // Inserir novo
          await supabase
            .from('imoveis')
            .insert({
              ...imovel,
              tenant_id: tenantId,
              xml_synced_at: new Date().toISOString(),
            });
          resultado.importados++;
        }
      } catch (err) {
        resultado.erros.push({ xml_id: imovel.xml_id, erro: err.message });
      }
    }

    // Marcar como vendidos / inativos (imóveis que sumiram do XML)
    const idsXml = imoveisXml.map(i => i.xml_id).filter(Boolean);
    if (idsXml.length > 0) {
      const { data: todosAtivos } = await supabase
        .from('imoveis')
        .select('id, xml_id')
        .eq('tenant_id', tenantId)
        .eq('xml_fonte', fonte)
        .eq('ativo', true)
        .not('xml_id', 'is', null);

      if (todosAtivos) {
        const paraDesativar = todosAtivos.filter(i => !idsXml.includes(i.xml_id));
        for (const im of paraDesativar) {
          await supabase
            .from('imoveis')
            .update({ ativo: false, updated_at: new Date().toISOString() })
            .eq('id', im.id);
          resultado.removidos++;
        }
      }
    }

    // Log
    await supabase
      .from('xml_sync_log')
      .insert({
        tenant_id: tenantId,
        fonte,
        status: resultado.erros.length > 0 ? 'parcial' : 'sucesso',
        imoveis_importados: resultado.importados,
        imoveis_atualizados: resultado.atualizados,
        imoveis_removidos: resultado.removidos,
        erros: resultado.erros,
        duracao_ms: Date.now() - inicio,
      });

  } catch (err) {
    resultado.erros.push({ geral: err.message });
    await supabase
      .from('xml_sync_log')
      .insert({
        tenant_id: tenantId,
        fonte,
        status: 'erro',
        erros: [{ geral: err.message }],
        duracao_ms: Date.now() - inicio,
      });
  }

  return resultado;
}

// ═══════════════════════════════════════════
// Embedding generation para novos imóveis
// ═══════════════════════════════════════════
export async function gerarEmbeddings(tenantId) {
  const OpenAI = (await import('openai')).default;
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  // Buscar imóveis sem embedding
  const { data: imoveis } = await supabase
    .from('imoveis')
    .select('id, titulo, tipo, bairro, cidade, descricao, caracteristicas, valor, quartos, area_total, padrao, estilo')
    .eq('tenant_id', tenantId)
    .eq('ativo', true);

  if (!imoveis) return { gerados: 0 };

  const { data: existentes } = await supabase
    .from('imoveis_embeddings')
    .select('imovel_id')
    .eq('tenant_id', tenantId);

  const idsComEmbedding = new Set((existentes || []).map(e => e.imovel_id));
  const paraGerar = imoveis.filter(i => !idsComEmbedding.has(i.id));

  if (paraGerar.length === 0) return { gerados: 0 };

  // Gerar em batches de 20
  const BATCH = 20;
  let gerados = 0;

  for (let i = 0; i < paraGerar.length; i += BATCH) {
    const batch = paraGerar.slice(i, i + BATCH);
    const texts = batch.map(im => {
      const caracteristicas = Array.isArray(im.caracteristicas)
        ? im.caracteristicas.join(', ')
        : '';
      return `${im.titulo}. ${im.tipo} para ${im.descricao ? 'venda' : 'aluguel'} em ${im.bairro}, ${im.cidade}. ` +
        `${im.quartos} quartos, ${im.area_total}m². ` +
        `${caracteristicas ? `Características: ${caracteristicas}. ` : ''}` +
        `${im.descricao || ''}` +
        `${im.padrao ? ` Padrão: ${im.padrao}.` : ''}` +
        `${im.estilo ? ` Estilo: ${im.estilo}.` : ''}`;
    });

    const response = await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: texts,
    });

    for (let j = 0; j < batch.length; j++) {
      await supabase
        .from('imoveis_embeddings')
        .upsert({
          imovel_id: batch[j].id,
          tenant_id: tenantId,
          embedding: JSON.stringify(response.data[j].embedding),
          source_text: texts[j],
        }, { onConflict: 'imovel_id' });
      gerados++;
    }
  }

  return { gerados };
}
