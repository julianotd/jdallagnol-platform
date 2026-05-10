-- ============================================================
-- J.Dall'Agnol Platform — Multi-Tenant + Enterprise Schema
-- ============================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";
CREATE EXTENSION IF NOT EXISTS "vector";      -- pgvector para RAG

-- ============================================================
-- TENANTS
-- ============================================================
CREATE TABLE tenants (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  slug            TEXT UNIQUE NOT NULL,       -- "jdallagnol", "imobiliaria-xyz"
  nome            TEXT NOT NULL,
  plano           TEXT DEFAULT 'starter' CHECK (plano IN ('starter', 'pro', 'enterprise')),
  -- Branding white-label
  branding        JSONB DEFAULT '{}',
  /*
    {
      "logo_url": "...",
      "primary_color": "#C8A45C",
      "font": "Playfair Display",
      "hero_image": "...",
      "custom_domain": "imoveis.cliente.com.br"
    }
  */
  -- Integrações
  openai_key_enc  TEXT,           -- Chave OpenAI criptografada
  whatsapp_instance TEXT,         -- Instância Evolution API
  whatsapp_key_enc TEXT,
  supabase_project TEXT,
  -- Limites do plano
  limites         JSONB DEFAULT '{"leads_mes": 100, "mensagens_dia": 500, "corretores": 3, "imoveis": 200}',
  -- Configurações
  configuracoes   JSONB DEFAULT '{"rag_enabled": true, "voice_enabled": false, "xml_sync": false}',
  -- Domínio
  dominio_custom  TEXT,
  ativo           BOOLEAN DEFAULT TRUE,
  trial_ate       TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- USUÁRIOS (Admin + Corretores)
-- ============================================================
CREATE TABLE usuarios (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email           TEXT NOT NULL,
  senha_hash      TEXT NOT NULL,
  nome            TEXT NOT NULL,
  papel           TEXT DEFAULT 'corretor' CHECK (papel IN ('admin', 'gerente', 'corretor')),
  telefone        TEXT,
  whatsapp        TEXT,
  creci           TEXT,
  foto_url        TEXT,
  -- Perfil profissional
  regioes         TEXT[] DEFAULT '{}',      -- {'Centro', 'Nova Concórdia'}
  especialidades  TEXT[] DEFAULT '{}',      -- {'alto_padrao', 'comercial', 'rural'}
  -- Performance
  performance     JSONB DEFAULT '{"leads_ativos": 0, "conversao": 0, "tempo_resposta_medio": 0}',
  ativo           BOOLEAN DEFAULT TRUE,
  last_login      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(tenant_id, email)
);

CREATE INDEX idx_usuarios_tenant ON usuarios(tenant_id);
CREATE INDEX idx_usuarios_papel ON usuarios(tenant_id, papel);

-- ============================================================
-- IMÓVEIS
-- ============================================================
CREATE TABLE imoveis (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  titulo          TEXT NOT NULL,
  slug            TEXT,
  tipo            TEXT NOT NULL CHECK (tipo IN (
    'casa', 'apartamento', 'terreno', 'sala_comercial',
    'cobertura', 'chacara', 'sitio', 'loja', 'galpao', 'studio'
  )),
  finalidade      TEXT NOT NULL CHECK (finalidade IN ('venda', 'aluguel')),
  valor           NUMERIC(12,2) NOT NULL,
  valor_condominio NUMERIC(10,2),
  cidade          TEXT NOT NULL,
  bairro          TEXT NOT NULL,
  endereco        TEXT,
  cep             TEXT,
  latitude        NUMERIC(10,8),
  longitude       NUMERIC(11,8),
  area_total      NUMERIC(10,2),
  area_util       NUMERIC(10,2),
  quartos         SMALLINT DEFAULT 0,
  suites          SMALLINT DEFAULT 0,
  banheiros       SMALLINT DEFAULT 0,
  vagas           SMALLINT DEFAULT 0,
  andar           SMALLINT,
  total_andares   SMALLINT,
  descricao       TEXT,
  descricao_curta TEXT,
  caracteristicas JSONB DEFAULT '[]',
  imagens         JSONB DEFAULT '[]',
  video_url       TEXT,
  tour_virtual    TEXT,
  -- Metadados para matching
  estilo          TEXT,           -- 'moderno', 'classico', 'funcional'
  padrao          TEXT,           -- 'alto', 'medio', 'popular'
  -- XML sync
  xml_id          TEXT,           -- ID no sistema de origem (Vista, Kenlo, etc)
  xml_fonte       TEXT,           -- 'vista', 'kenlo', 'jetimob', 'manual'
  xml_synced_at   TIMESTAMPTZ,
  -- Status
  destaque        BOOLEAN DEFAULT FALSE,
  ativo           BOOLEAN DEFAULT TRUE,
  vendido         BOOLEAN DEFAULT FALSE,
  corretor_id     UUID REFERENCES usuarios(id),
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(tenant_id, slug)
);

CREATE INDEX idx_imoveis_tenant ON imoveis(tenant_id, ativo);
CREATE INDEX idx_imoveis_busca ON imoveis(tenant_id, finalidade, tipo, cidade, bairro);
CREATE INDEX idx_imoveis_valor ON imoveis(tenant_id, valor);
CREATE INDEX idx_imoveis_xml ON imoveis(tenant_id, xml_fonte, xml_id) WHERE xml_id IS NOT NULL;
CREATE INDEX idx_imoveis_search ON imoveis USING gin (
  (titulo || ' ' || bairro || ' ' || cidade || ' ' || COALESCE(descricao, '')) gin_trgm_ops
);

-- ============================================================
-- EMBEDDINGS (RAG — pgvector)
-- ============================================================
CREATE TABLE imoveis_embeddings (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  imovel_id       UUID NOT NULL REFERENCES imoveis(id) ON DELETE CASCADE,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- Vetor de embedding (1536 dimensões para text-embedding-3-small)
  embedding       vector(1536) NOT NULL,
  -- Texto que gerou o embedding (para debug)
  source_text     TEXT,
  metadata        JSONB DEFAULT '{}',
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(imovel_id)
);

-- Índice HNSW para busca vetorial eficiente
CREATE INDEX idx_embeddings_vector ON imoveis_embeddings
  USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX idx_embeddings_tenant ON imoveis_embeddings(tenant_id);

-- Busca semântica de imóveis
CREATE OR REPLACE FUNCTION buscar_imoveis_semantico(
  p_tenant_id UUID,
  p_embedding vector(1536),
  p_limite INT DEFAULT 5,
  p_threshold FLOAT DEFAULT 0.7
)
RETURNS TABLE(
  imovel_id UUID,
  titulo TEXT,
  tipo TEXT,
  bairro TEXT,
  valor NUMERIC,
  quartos SMALLINT,
  area_total NUMERIC,
  descricao_curta TEXT,
  similarity FLOAT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    i.id,
    i.titulo,
    i.tipo,
    i.bairro,
    i.valor,
    i.quartos,
    i.area_total,
    i.descricao_curta,
    1 - (e.embedding <=> p_embedding) AS similarity
  FROM imoveis_embeddings e
  JOIN imoveis i ON i.id = e.imovel_id
  WHERE e.tenant_id = p_tenant_id
    AND i.ativo = TRUE
    AND 1 - (e.embedding <=> p_embedding) >= p_threshold
  ORDER BY e.embedding <=> p_embedding
  LIMIT p_limite;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- LEADS
-- ============================================================
CREATE TABLE leads (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nome            TEXT,
  email           TEXT,
  telefone        TEXT,
  whatsapp        TEXT,
  cpf             TEXT,
  -- Preferências (enriquecidas pela IA)
  preferencias    JSONB DEFAULT '{}',
  /*
    {
      "finalidade": "compra",
      "tipo": ["apartamento"],
      "valor_min": 300000,
      "valor_max": 700000,
      "quartos": 3,
      "suites": 1,
      "bairro_preferido": ["Centro"],
      "caracteristicas": ["piscina"],
      "estilo": "moderno",
      "padrao": "alto",
      "urgencia": "alta",
      "motivo": "moradia"
    }
  */
  -- Scoring
  score           SMALLINT DEFAULT 0,
  score_detalhes  JSONB DEFAULT '{}',
  /*
    {
      "dados_pessoais": 25,
      "preferencias": 30,
      "engajamento": 20,
      "intencao": 25,
      "total": 100
    }
  */
  -- Classificação
  fonte           TEXT DEFAULT 'site',
  status          TEXT DEFAULT 'novo' CHECK (status IN (
    'novo', 'contatado', 'qualificado', 'visita_agendada',
    'em_negociacao', 'proposta', 'convertido', 'perdido'
  )),
  -- Distribuição
  corretor_id     UUID REFERENCES usuarios(id),
  distribuido_em  TIMESTAMPTZ,
  -- LGPD
  consentimento   BOOLEAN DEFAULT FALSE,
  consentimento_em TIMESTAMPTZ,
  retencao_ate    TIMESTAMPTZ,
  anonimizado     BOOLEAN DEFAULT FALSE,
  -- Timing
  last_contact    TIMESTAMPTZ,
  next_followup   TIMESTAMPTZ,
  tempo_primeiro_contato INTERVAL,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_leads_tenant ON leads(tenant_id, status);
CREATE INDEX idx_leads_corretor ON leads(corretor_id, status);
CREATE INDEX idx_leads_score ON leads(tenant_id, score DESC);
CREATE INDEX idx_leads_followup ON leads(tenant_id, next_followup) WHERE next_followup IS NOT NULL;
CREATE INDEX idx_leads_whatsapp ON leads(tenant_id, whatsapp);

-- ============================================================
-- CONVERSAS (histórico IA)
-- ============================================================
CREATE TABLE conversas (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id         UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content         TEXT NOT NULL,
  -- Pipeline metadata
  pipeline        JSONB DEFAULT '{}',
  /*
    {
      "intent": "property_search",
      "entities": {"tipo": "apartamento", "valor_max": 700000},
      "confidence": 0.92,
      "model": "gpt-4o",
      "tokens_in": 450,
      "tokens_out": 280,
      "cost_usd": 0.003,
      "latency_ms": 1200,
      "rag_used": true,
      "rag_results": 3
    }
  */
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_conversas_lead ON conversas(lead_id, created_at);
CREATE INDEX idx_conversas_tenant ON conversas(tenant_id, created_at DESC);

-- ============================================================
-- RECOMENDAÇÕES
-- ============================================================
CREATE TABLE recomendacoes (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id         UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  imovel_id       UUID NOT NULL REFERENCES imoveis(id) ON DELETE CASCADE,
  score           NUMERIC(5,2),
  metodo          TEXT DEFAULT 'filter',  -- 'filter', 'semantic', 'hybrid'
  motivo          TEXT,
  visualizado     BOOLEAN DEFAULT FALSE,
  clicado         BOOLEAN DEFAULT FALSE,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(lead_id, imovel_id)
);

-- ============================================================
-- AGENDAMENTOS
-- ============================================================
CREATE TABLE agendamentos (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id         UUID REFERENCES leads(id),
  imovel_id       UUID REFERENCES imoveis(id),
  corretor_id     UUID REFERENCES usuarios(id),
  data_hora       TIMESTAMPTZ NOT NULL,
  duracao_min     SMALLINT DEFAULT 60,
  tipo            TEXT DEFAULT 'visita' CHECK (tipo IN ('visita', 'avaliacao', 'reuniao')),
  status          TEXT DEFAULT 'agendado' CHECK (status IN (
    'agendado', 'confirmado', 'realizado', 'cancelado', 'reagendado', 'no_show'
  )),
  notas           TEXT,
  google_event_id TEXT,
  -- Lembretes
  lembretes       JSONB DEFAULT '[{"tipo": "whatsapp", "antes_horas": 24}, {"tipo": "whatsapp", "antes_horas": 2}]',
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- FOLLOW-UPS
-- ============================================================
CREATE TABLE follow_ups (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id         UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  tipo            TEXT NOT NULL CHECK (tipo IN ('whatsapp', 'email', 'ligacao', 'sms')),
  template        TEXT,           -- 'pos_visita', 'novo_imovel', 'reengajamento'
  mensagem        TEXT,
  agendado_para   TIMESTAMPTZ NOT NULL,
  enviado         BOOLEAN DEFAULT FALSE,
  enviado_em      TIMESTAMPTZ,
  resposta        TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_followups_pending ON follow_ups(tenant_id, agendado_para) WHERE enviado = FALSE;

-- ============================================================
-- ANALYTICS
-- ============================================================
CREATE TABLE eventos (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id         UUID,
  tipo            TEXT NOT NULL,  -- 'chat_initiated', 'property_viewed', 'visit_scheduled', 'converted'
  dados           JSONB DEFAULT '{}',
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_eventos_tenant ON eventos(tenant_id, tipo, created_at DESC);
CREATE INDEX idx_eventos_data ON eventos(created_at DESC);

-- View materializada para dashboard
CREATE MATERIALIZED VIEW analytics_resumo AS
SELECT
  tenant_id,
  DATE_TRUNC('day', created_at) AS dia,
  COUNT(*) FILTER (WHERE tipo = 'chat_initiated') AS chats,
  COUNT(*) FILTER (WHERE tipo = 'lead_created') AS leads_novos,
  COUNT(*) FILTER (WHERE tipo = 'visit_scheduled') AS visitas,
  COUNT(*) FILTER (where tipo = 'property_viewed') AS imoveis_vistos,
  COUNT(*) FILTER (WHERE tipo = 'converted') AS conversoes
FROM eventos
GROUP BY tenant_id, DATE_TRUNC('day', created_at);

-- ============================================================
-- XML SYNC LOG
-- ============================================================
CREATE TABLE xml_sync_log (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  fonte           TEXT NOT NULL,
  status          TEXT NOT NULL,
  imoveis_importados INT DEFAULT 0,
  imoveis_atualizados INT DEFAULT 0,
  imoveis_removidos INT DEFAULT 0,
  erros           JSONB DEFAULT '[]',
  duracao_ms      INT,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- RATE LIMITING
-- ============================================================
CREATE TABLE rate_limits (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  key             TEXT NOT NULL,   -- "tenant:uuid" ou "ip:x.x.x.x"
  endpoint        TEXT NOT NULL,
  requests        INT DEFAULT 1,
  window_start    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(key, endpoint, window_start)
);

-- ============================================================
-- FUNÇÕES
-- ============================================================

-- Auto-update timestamp genérico
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_tenants_updated BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER trigger_imoveis_updated BEFORE UPDATE ON imoveis FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER trigger_leads_updated BEFORE UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER trigger_usuarios_updated BEFORE UPDATE ON usuarios FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Distribuição automática de leads
CREATE OR REPLACE FUNCTION distribuir_lead(p_lead_id UUID)
RETURNS UUID AS $$
DECLARE
  v_lead leads%ROWTYPE;
  v_corretor_id UUID;
BEGIN
  SELECT * INTO v_lead FROM leads WHERE id = p_lead_id;

  -- Buscar corretor com menos leads ativos na região
  SELECT u.id INTO v_corretor_id
  FROM usuarios u
  WHERE u.tenant_id = v_lead.tenant_id
    AND u.papel = 'corretor'
    AND u.ativo = TRUE
    AND (
      u.regioes IS NULL
      OR u.regioes && ARRAY(SELECT jsonb_array_elements_text(v_lead.preferencias->'bairro_preferido'))
      OR array_length(u.regioes, 1) IS NULL
    )
  ORDER BY (u.performance->>'leads_ativos')::int ASC NULLS FIRST
  LIMIT 1;

  IF v_corretor_id IS NOT NULL THEN
    UPDATE leads SET
      corretor_id = v_corretor_id,
      distribuido_em = NOW()
    WHERE id = p_lead_id;
  END IF;

  RETURN v_corretor_id;
END;
$$ LANGUAGE plpgsql;

-- Refresh analytics
CREATE OR REPLACE FUNCTION refresh_analytics()
RETURNS void AS $$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY analytics_resumo;
END;
$$ LANGUAGE plpgsql;
