# J.Dall'Agnol Imóveis — Arquitetura do Sistema

## Visão Geral

```
┌─────────────────────────────────────────────────────────────┐
│                      FRONTEND (React)                       │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌────────────┐  │
│  │ Chat IA  │  │ Busca    │  │ Financ.  │  │ Agendamento│  │
│  │ Flutuante│  │ Imóveis  │  │ Simulador│  │ Visitas    │  │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘  └─────┬──────┘  │
│       └──────────────┴──────────────┴──────────────┘        │
│                          │ REST API                         │
└──────────────────────────┼──────────────────────────────────┘
                           │
┌──────────────────────────┼──────────────────────────────────┐
│                    BACKEND (Node.js)                         │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌────────────┐  │
│  │ OpenAI   │  │ Lead     │  │ WhatsApp │  │ Calendar   │  │
│  │ Service  │  │ Memory   │  │ Gateway  │  │ Service    │  │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘  └─────┬──────┘  │
│       └──────────────┴──────────────┴──────────────┘        │
│                          │                                   │
└──────────────────────────┼──────────────────────────────────┘
                           │
┌──────────────────────────┼──────────────────────────────────┐
│                   SUPABASE (PostgreSQL)                     │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌────────────┐  │
│  │ imoveis  │  │ leads    │  │conversas │  │ agendamentos│ │
│  └──────────┘  └──────────┘  └──────────┘  └────────────┘  │
└─────────────────────────────────────────────────────────────┘
```

## Stack

| Camada       | Tecnologia                |
|-------------|---------------------------|
| Frontend    | React + Tailwind + Framer Motion |
| Backend     | Node.js + Express         |
| IA          | OpenAI GPT-4o             |
| Banco       | Supabase (PostgreSQL)     |
| Automação   | n8n (webhooks)            |
| WhatsApp    | Baileys / Evolution API   |
| Calendar    | Google Calendar API       |
| Deploy      | Vercel (FE) + Railway (BE)|

## Fluxos Principais

### 1. Lead → WhatsApp → Corretor
```
Cliente clica "Quero visitar"
  → Backend cria lead no Supabase
  → Envia mensagem WhatsApp (Evolution API)
  → Notifica corretor via webhook n8n
  → Agenda follow-up automático (24h, 72h, 7 dias)
```

### 2. Conversa com IA
```
Cliente digita mensagem
  → Frontend envia para /api/chat
  → Backend recupera contexto do lead (Supabase)
  → Envia para OpenAI com system prompt imobiliário
  → Retorna resposta + imóveis recomendados
  → Salva conversa no histórico
```

### 3. Match Inteligente
```
IA analisa preferências do lead
  → Consulta imóveis no Supabase (filtros dinâmicos)
  → Calcula score de compatibilidade
  → Retorna top 3 matches
  → Sugere automaticamente quando novos imóveis entram
```
