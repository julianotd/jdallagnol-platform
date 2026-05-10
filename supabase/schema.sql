-- ============================================================
-- J.Dall'Agnol Imóveis — Schema Supabase
-- ============================================================

-- Extensões necessárias
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";  -- Busca fuzzy

-- ============================================================
-- TABELA: imoveis
-- ============================================================
CREATE TABLE imoveis (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  titulo        TEXT NOT NULL,
  slug          TEXT UNIQUE,
  tipo          TEXT NOT NULL CHECK (tipo IN (
    'casa', 'apartamento', 'terreno', 'sala_comercial',
    'cobertura', 'chacara', 'sitio', 'loja', 'galpao'
  )),
  finalidade    TEXT NOT NULL CHECK (finalidade IN ('venda', 'aluguel')),
  valor         NUMERIC(12,2) NOT NULL,
  valor_condominio NUMERIC(10,2),
  cidade        TEXT NOT NULL DEFAULT 'Concórdia',
  bairro        TEXT NOT NULL,
  endereco      TEXT,
  cep           TEXT,
  latitude      NUMERIC(10,8),
  longitude     NUMERIC(11,8),
  area_total    NUMERIC(10,2),  -- m²
  area_util     NUMERIC(10,2),
  quartos       SMALLINT DEFAULT 0,
  suites        SMALLINT DEFAULT 0,
  banheiros     SMALLINT DEFAULT 0,
  vagas         SMALLINT DEFAULT 0,
  andar         SMALLINT,
  total_andares SMALLINT,
  descricao     TEXT,
  descricao_curta TEXT,
  caracteristicas JSONB DEFAULT '[]',  -- ["piscina", "churrasqueira", "varanda"]
  imagens       JSONB DEFAULT '[]',    -- ["url1.jpg", "url2.jpg"]
  video_url     TEXT,
  tour_virtual  TEXT,  -- URL do tour 360°
  destaque      BOOLEAN DEFAULT FALSE,
  ativo         BOOLEAN DEFAULT TRUE,
  corretor_id   UUID REFERENCES corretores(id),
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

-- Índices para busca
CREATE INDEX idx_imoveis_tipo ON imoveis(tipo);
CREATE INDEX idx_imoveis_finalidade ON imoveis(finalidade);
CREATE INDEX idx_imoveis_cidade ON imoveis(cidade);
CREATE INDEX idx_imoveis_bairro ON imoveis(bairro);
CREATE INDEX idx_imoveis_valor ON imoveis(valor);
CREATE INDEX idx_imoveis_quartos ON imoveis(quartos);
CREATE INDEX idx_imoveis_ativo ON imoveis(ativo);
CREATE INDEX idx_imoveis_destaque ON imoveis(destaque) WHERE destaque = TRUE;
CREATE INDEX idx_imoveis_search ON imoveis USING gin (
  (titulo || ' ' || bairro || ' ' || cidade || ' ' || COALESCE(descricao, '')) gin_trgm_ops
);

-- ============================================================
-- TABELA: corretores
-- ============================================================
CREATE TABLE corretores (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  nome          TEXT NOT NULL,
  email         TEXT UNIQUE NOT NULL,
  telefone      TEXT,
  whatsapp      TEXT,
  creci         TEXT,
  foto_url      TEXT,
  ativo         BOOLEAN DEFAULT TRUE,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- TABELA: leads
-- ============================================================
CREATE TABLE leads (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  nome          TEXT,
  email         TEXT,
  telefone      TEXT,
  whatsapp      TEXT,
  -- Preferências descobertas pela IA
  preferencias  JSONB DEFAULT '{}',
  /*
    {
      "finalidade": "compra",
      "tipo": ["apartamento", "casa"],
      "valor_min": 300000,
      "valor_max": 700000,
      "quartos": 3,
      "suites": 1,
      "bairro_preferido": ["Centro", "Nova Concórdia"],
      "caracteristicas": ["piscina", "varanda"],
      "estilo": "moderno",
      "urgencia": "alta"
    }
  */
  score         SMALLINT DEFAULT 0,  -- 0-100 qualificação
  fonte         TEXT DEFAULT 'site', -- site, whatsapp, indicacao, portal
  status        TEXT DEFAULT 'novo' CHECK (status IN (
    'novo', 'contatado', 'qualificado', 'visita_agendada',
    'em_negociacao', 'convertido', 'perdido'
  )),
  corretor_id   UUID REFERENCES corretores(id),
  observacoes   TEXT,
  last_contact  TIMESTAMPTZ,
  next_followup TIMESTAMPTZ,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_leads_status ON leads(status);
CREATE INDEX idx_leads_whatsapp ON leads(whatsapp);
CREATE INDEX idx_leads_next_followup ON leads(next_followup) WHERE next_followup IS NOT NULL;

-- ============================================================
-- TABELA: conversas (histórico de chat)
-- ============================================================
CREATE TABLE conversas (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  lead_id       UUID REFERENCES leads(id) ON DELETE CASCADE,
  role          TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content       TEXT NOT NULL,
  metadata      JSONB DEFAULT '{}',  -- tokens, modelo, etc
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_conversas_lead ON conversas(lead_id, created_at DESC);

-- ============================================================
-- TABELA: imoveis_recomendados (matches IA)
-- ============================================================
CREATE TABLE imoveis_recomendados (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  lead_id       UUID REFERENCES leads(id) ON DELETE CASCADE,
  imovel_id     UUID REFERENCES imoveis(id) ON DELETE CASCADE,
  score         NUMERIC(5,2),  -- 0-100 compatibilidade
  motivo        TEXT,           -- Por que a IA recomendou
  visualizado   BOOLEAN DEFAULT FALSE,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(lead_id, imovel_id)
);

-- ============================================================
-- TABELA: agendamentos
-- ============================================================
CREATE TABLE agendamentos (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  lead_id       UUID REFERENCES leads(id),
  imovel_id     UUID REFERENCES imoveis(id),
  corretor_id   UUID REFERENCES corretores(id),
  data_hora     TIMESTAMPTZ NOT NULL,
  duracao_min   SMALLINT DEFAULT 60,
  tipo          TEXT DEFAULT 'visita' CHECK (tipo IN ('visita', 'avaliacao', 'reuniao')),
  status        TEXT DEFAULT 'agendado' CHECK (status IN (
    'agendado', 'confirmado', 'realizado', 'cancelado', 'reagendado'
  )),
  notas         TEXT,
  google_event_id TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_agendamentos_data ON agendamentos(data_hora);
CREATE INDEX idx_agendamentos_corretor ON agendamentos(corretor_id, data_hora);

-- ============================================================
-- TABELA: follow_ups
-- ============================================================
CREATE TABLE follow_ups (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  lead_id       UUID REFERENCES leads(id) ON DELETE CASCADE,
  tipo          TEXT NOT NULL CHECK (tipo IN ('whatsapp', 'email', 'ligacao', 'sms')),
  mensagem      TEXT,
  agendado_para TIMESTAMPTZ NOT NULL,
  enviado       BOOLEAN DEFAULT FALSE,
  resposta      TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_followups_pending ON follow_ups(agendado_para) WHERE enviado = FALSE;

-- ============================================================
-- FUNÇÕES E TRIGGERS
-- ============================================================

-- Auto-update timestamp
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_imoveis_updated
  BEFORE UPDATE ON imoveis
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER trigger_leads_updated
  BEFORE UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Busca inteligente de imóveis
CREATE OR REPLACE FUNCTION buscar_imoveis(
  p_finalidade TEXT DEFAULT NULL,
  p_tipo TEXT DEFAULT NULL,
  p_cidade TEXT DEFAULT NULL,
  p_bairro TEXT DEFAULT NULL,
  p_valor_min NUMERIC DEFAULT NULL,
  p_valor_max NUMERIC DEFAULT NULL,
  p_quartos SMALLINT DEFAULT NULL,
  p_area_min NUMERIC DEFAULT NULL,
  p_limite INT DEFAULT 10
)
RETURNS SETOF imoveis AS $$
BEGIN
  RETURN QUERY
  SELECT * FROM imoveis
  WHERE ativo = TRUE
    AND (p_finalidade IS NULL OR finalidade = p_finalidade)
    AND (p_tipo IS NULL OR tipo = p_tipo)
    AND (p_cidade IS NULL OR cidade ILIKE p_cidade)
    AND (p_bairro IS NULL OR bairro ILIKE p_bairro)
    AND (p_valor_min IS NULL OR valor >= p_valor_min)
    AND (p_valor_max IS NULL OR valor <= p_valor_max)
    AND (p_quartos IS NULL OR quartos >= p_quartos)
    AND (p_area_min IS NULL OR area_total >= p_area_min)
  ORDER BY
    destaque DESC,
    created_at DESC
  LIMIT p_limite;
END;
$$ LANGUAGE plpgsql;

-- Calcular score de lead
CREATE OR REPLACE FUNCTION calcular_score_lead(p_lead_id UUID)
RETURNS SMALLINT AS $$
DECLARE
  v_score SMALLINT := 0;
  v_lead leads%ROWTYPE;
BEGIN
  SELECT * INTO v_lead FROM leads WHERE id = p_lead_id;

  -- Dados pessoais preenchidos
  IF v_lead.nome IS NOT NULL THEN v_score := v_score + 10; END IF;
  IF v_lead.telefone IS NOT NULL THEN v_score := v_score + 15; END IF;
  IF v_lead.email IS NOT NULL THEN v_score := v_score + 10; END IF;

  -- Preferências definidas
  IF v_lead.preferencias->>'finalidade' IS NOT NULL THEN v_score := v_score + 15; END IF;
  IF v_lead.preferencias->>'valor_max' IS NOT NULL THEN v_score := v_score + 15; END IF;
  IF v_lead.preferencias->>'quartos' IS NOT NULL THEN v_score := v_score + 10; END IF;

  -- Engajamento
  IF EXISTS (SELECT 1 FROM conversas WHERE lead_id = p_lead_id) THEN
    v_score := v_score + 10;
  END IF;
  IF EXISTS (SELECT 1 FROM agendamentos WHERE lead_id = p_lead_id AND status = 'realizado') THEN
    v_score := v_score + 15;
  END IF;

  RETURN LEAST(v_score, 100);
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- DADOS DE EXEMPLO
-- ============================================================

-- Corretor padrão
INSERT INTO corretores (nome, email, telefone, whatsapp, creci) VALUES
('Equipe J.Dall''Agnol', 'contato@jdallagnolimoveis.com.br', '4934440000', '5549999999999', '12.345-J');

-- Imóveis de exemplo
INSERT INTO imoveis (titulo, tipo, finalidade, valor, cidade, bairro, quartos, suites, banheiros, vagas, area_total, descricao_curta, caracteristicas, destaque) VALUES
('Casa Moderna no Centro', 'casa', 'venda', 485000, 'Concórdia', 'Centro', 3, 1, 2, 2, 180,
 'Casa ampla e moderna no coração de Concórdia. Acabamento de alto padrão, cozinha gourmet e área de lazer completa.',
 '["piscina", "churrasqueira", "varanda", "cozinha gourmet", "área de lazer"]', TRUE),

('Apartamento Alto Padrão — Vista Panorâmica', 'apartamento', 'venda', 720000, 'Concórdia', 'Nova Concórdia', 3, 2, 3, 2, 160,
 'Apartamento de alto padrão com vista panorâmica. Varanda gourmet, suíte master com closet e automação residencial.',
 '["varanda gourmet", "automação residencial", "closet", "vista panorâmica", "portaria 24h"]', TRUE),

('Casa em Condomínio Fechado', 'casa', 'venda', 650000, 'Concórdia', 'Bairro Primavera', 4, 2, 3, 3, 250,
 'Casa em condomínio fechado com segurança 24h. Piscina privativa, jardim amplo e quintal gourmet.',
 '["piscina", "segurança 24h", "jardim", "quintal gourmet", "condomínio fechado"]', TRUE),

('Apartamento Compacto — Ideal Casal', 'apartamento', 'aluguel', 2200, 'Concórdia', 'Universitário', 2, 0, 1, 1, 85,
 'Apartamento bem localizado, próximo à UNOESC. Prático, iluminado e com varanda.',
 '["varanda", "próximo universidade", "iluminação natural"]', FALSE),

('Terreno em Localização Premium', 'terreno', 'venda', 189000, 'Concórdia', 'Primavera', 0, 0, 0, 0, 450,
 'Terreno plano em rua pavimentada, ideal para construção de casa de alto padrão. Documentação regular.',
 '["plano", "rua pavimentada", "documentação regular"]', FALSE),

('Sala Comercial — Centro de Concórdia', 'sala_comercial', 'aluguel', 1800, 'Concórdia', 'Centro', 0, 0, 1, 1, 45,
 'Sala comercial em ponto estratégico do centro. Ideal para escritórios e consultórios.',
 '["ponto comercial", "ácil acesso", "próximo banco"]', FALSE),

('Cobertura Duplex — Luxo', 'cobertura', 'venda', 1200000, 'Concórdia', 'Nova Concórdia', 4, 3, 4, 3, 320,
 'Cobertura duplex com acabamento importado. Piscina privativa no rooftop, vista 360° e elevador particular.',
 '["piscina rooftop", "elevador", "vista 360°", "acabamento importado", "duplex"]', TRUE),

('Chácara com Vista para Serra', 'chacara', 'venda', 380000, 'Concórdia', 'Zona Rural', 3, 1, 2, 4, 5000,
 'Chácara com 5 hectares, casa sede, pomar e nascente própria. Paz e tranquilidade a 15min do centro.',
 '["pomar", "nascente", "vista serra", "5 hectares", "casa sede"]', FALSE);
