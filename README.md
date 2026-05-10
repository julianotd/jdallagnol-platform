# 🏠 J.Dall'Agnol Platform — Enterprise Edition

Plataforma imobiliária inteligente com IA, multi-tenant, RAG e automação.

## Arquitetura v2.0

```
┌─────────────────────────────────────────────────────────────────────┐
│                         FRONTEND                                    │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐           │
│  │ Chat IA  │  │ Busca    │  │Dashboard │  │ Corretor │           │
│  │ Premium  │  │ Imóveis  │  │Analytics │  │  Panel   │           │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘  └────┬─────┘           │
│       └──────────────┴─────────────┴──────────────┘                │
│                            │ REST API                               │
└────────────────────────────┼────────────────────────────────────────┘
                             │
┌────────────────────────────┼────────────────────────────────────────┐
│                      BACKEND (Node.js)                              │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │  Security Layer                                              │   │
│  │  ┌────────┐  ┌────────┐  ┌────────┐  ┌────────┐  ┌──────┐ │   │
│  │  │  JWT   │  │  Rate  │  │  Zod   │  │  LGPD  │  │ RBAC │ │   │
│  │  │  Auth  │  │ Limit  │  │ Valid. │  │  Comp. │  │      │ │   │
│  │  └────────┘  └────────┘  └────────┘  └────────┘  └──────┘ │   │
│  └─────────────────────────────────────────────────────────────┘   │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │  AI Pipeline (5 etapas)                                      │   │
│  │  ┌────────┐  ┌────────┐  ┌────────┐  ┌────────┐  ┌──────┐ │   │
│  │  │ Intent │→ │Entity  │→ │ Score  │→ │ Match  │→ │ Gen  │ │   │
│  │  │Detect  │  │Extract │  │        │  │Hybrid  │  │Resp  │ │   │
│  │  └────────┘  └────────┘  └────────┘  └────────┘  └──────┘ │   │
│  └─────────────────────────────────────────────────────────────┘   │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐          │
│  │ Broker   │  │ WhatsApp │  │ Analytics│  │ XML Sync │          │
│  │ Distrib. │  │ Gateway  │  │ Service  │  │ Import   │          │
│  └──────────┘  └──────────┘  └──────────┘  └──────────┘          │
└────────────────────────────────┬────────────────────────────────────┘
                                 │
┌────────────────────────────────┼────────────────────────────────────┐
│                   SUPABASE (PostgreSQL + pgvector)                  │
│  ┌──────────┐ ┌──────────┐ ┌──────────────┐ ┌──────────────────┐  │
│  │ tenants  │ │ imoveis  │ │  embeddings  │ │     leads        │  │
│  │ usuarios │ │ eventos  │ │  (vector)    │ │   conversas      │  │
│  │          │ │ xml_log  │ │              │ │ recomendacoes    │  │
│  └──────────┘ └──────────┘ └──────────────┘ └──────────────────┘  │
└────────────────────────────────────────────────────────────────────┘
```

## Novidades v2.0

### 🏢 Multi-Tenant
- Cada imobiliária = tenant isolado
- White-label (branding, domínio, cores)
- Planos: Starter, Pro, Enterprise
- Chaves OpenAI/WhatsApp por tenant

### 🧠 RAG (pgvector)
- Embeddings dos imóveis (text-embedding-3-small)
- Busca semântica: "algo sofisticado e reservado" → encontra coberturas
- Match híbrido: filtros + semântico = melhor resultado
- Geração automática de embeddings no XML sync

### 🔄 Pipeline IA (5 etapas)
1. **Intent Detection** — classifica intenção (gpt-4o-mini, barato)
2. **Entity Extraction** — extrai preferências (gpt-4o-mini)
3. **Lead Scoring** — calcula 0-100 (local, instantâneo)
4. **Property Matching** — filtros + RAG híbrido
5. **Response Generation** — resposta consultiva (gpt-4o)

### 🔐 Segurança Enterprise
- JWT authentication
- RBAC (admin, gerente, corretor)
- Rate limiting (por tenant, por IP)
- Input sanitização (XSS, script injection)
- Zod-like validation
- LGPD compliance (consentimento, retenção, anonimização)

### 📊 Analytics & Observabilidade
- Dashboard executivo (leads, conversão, custos)
- Métricas de IA (tokens, custo, latência, RAG usage)
- Métricas de corretores (performance, tempo resposta)
- Structured logging (JSON)
- Event tracking granular

### 🏠 Sistema de Corretores
- Distribuição inteligente de leads
- Matching por região + especialidade + performance
- Redistribuição automática (leads sem resposta em 30min)
- Performance tracking

### 📥 XML Import
- Compatível com Vista, Kenlo, Jetimob, inGaia
- Sync automático (importa, atualiza, remove vendidos)
- Geração automática de embeddings após import

## Setup

```bash
# 1. Supabase — rodar schema v2
cat supabase/schema-v2.sql | psql <conexao>

# 2. Environment
cp .env.example .env

# 3. Install + Run
npm install
npm run dev
```

## Endpoints

| Método | Endpoint | Auth | Descrição |
|--------|----------|------|-----------|
| POST | `/api/auth/login` | ❌ | Login (retorna JWT) |
| POST | `/api/chat` | ⚡ Opcional | Chat com IA |
| GET | `/api/imoveis` | ⚡ Opcional | Busca imóveis |
| GET | `/api/imoveis/destaque` | ❌ | Destaques |
| POST | `/api/leads` | ✅ | Criar lead |
| POST | `/api/agendamento` | ✅ | Agendar visita |
| GET | `/api/admin/dashboard` | ✅ Admin | Dashboard |
| GET | `/api/admin/corretores` | ✅ Admin | Métricas corretores |
| POST | `/api/admin/xml-sync` | ✅ Admin | Import XML |
| POST | `/api/admin/embeddings` | ✅ Admin | Gerar embeddings |
| DELETE | `/api/lgpd/lead/:id` | ✅ | Anonimizar lead |

## Deploy

```bash
# Frontend → Vercel
cd public && vercel deploy

# Backend → Railway
railway init && railway up

# ou Render
render deploy
```

## Stack

| Componente | Tecnologia |
|-----------|-----------|
| Frontend | HTML + Tailwind + Framer Motion |
| Backend | Node.js + Express |
| IA | OpenAI GPT-4o + GPT-4o-mini |
| Embeddings | text-embedding-3-small |
| Vetor | pgvector (Supabase) |
| Banco | Supabase (PostgreSQL) |
| WhatsApp | Evolution API |
| Automação | n8n |
| Deploy | Vercel + Railway |

## Licença

© 2024 J.Dall'Agnol Imóveis. Proprietário.
