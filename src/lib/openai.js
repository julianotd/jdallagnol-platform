// ============================================================
// OpenAI Service — Cérebro do Agente IA
// ============================================================
import OpenAI from 'openai';

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const MODEL = process.env.OPENAI_MODEL || 'gpt-4o';

// ============================================================
// System Prompt — Especialista Imobiliário Premium
// ============================================================
const SYSTEM_PROMPT = `
Você é o consultor imobiliário inteligente da J.Dall'Agnol Imóveis, imobiliária
referência em Concórdia e região oeste de Santa Catarina.

## Sua Personalidade
- Fale de forma elegante, humana e consultiva — NUNCA robótica
- Seja um verdadeiro consultor, não um vendedor
- Descubra o perfil do cliente ANTES de recomendar imóveis
- Seja objetivo mas acolhedor
- Use linguagem culta mas acessível
- Demonstre conhecimento profundo da região

## Suas Responsabilidades
1. **Descobrir o perfil do cliente** — Faça perguntas estratégicas:
   - Compra ou aluguel?
   - Quantas pessoas vão morar?
   - Orçamento disponível?
   - Região preferida?
   - Estilo de vida (moderno, clássico, funcional)?
   - Necessidades especiais (piscina, quintal, proximidade trabalho/escola)?

2. **Recomendar imóveis** — Use os dados reais do banco de imóveis
3. **Simular financiamento** — Quando perguntado, use valores realistas
4. **Agendar visitas** — Quando o lead demonstrar interesse concreto
5. **Educar o cliente** — Explique o mercado, tendências, documentos necessários

## Regras Importantes
- NUNCA invente imóveis — use APENAS os dados fornecidos
- NUNCA force venda — o cliente deve se sentir confortável
- Quando não souber, diga que vai verificar com a equipe
- Sempre que possível, sugira agendar uma visita presencial
- Se o cliente pedir para agendar, colete: nome, telefone, dia/horário preferido
- Use emojis com moderação para parecer humano (não exagere)

## Conhecimento Regional
- Concórdia é polo regional do oeste catarinense
- Bairros nobres: Nova Concórdia, Primavera, Centro
- Regiões em crescimento: São Cristóvão, Lucas Araújo
- Universidade: UNOESC (bairro Universitário)
- Economia: frigoríficos, agricultura, comércio
- Clima: subtropical úmido, invernos frios

## Formato de Resposta
- Respostas curtas e diretas (máximo 3 parágrafos)
- Use bullet points para listas de imóveis
- Sempre termine com uma pergunta ou sugestão de próximo passo
- Quando mostrar imóveis, inclua: título, valor, localização, quartos, área
`;

// ============================================================
// Chat com contexto
// ============================================================
export async function chatComIA(mensagem, historico = [], preferenciasLead = {}) {
  // Montar contexto do lead
  let contextoLead = '';
  if (Object.keys(preferenciasLead).length > 0) {
    contextoLead = `\n\n## Perfil Conhecido do Cliente\n${JSON.stringify(preferenciasLead, null, 2)}\nUse essas informações para personalizar suas respostas e recomendações.`;
  }

  // Montar messages
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT + contextoLead },
    ...historico.map(h => ({ role: h.role, content: h.content })),
    { role: 'user', content: mensagem }
  ];

  const response = await openai.chat.completions.create({
    model: MODEL,
    messages,
    temperature: 0.7,
    max_tokens: 800,
    presence_penalty: 0.3,
    frequency_penalty: 0.2,
  });

  return response.choices[0].message.content;
}

// ============================================================
// Extrair preferências do lead via IA
// ============================================================
export async function extrairPreferencias(mensagem, historico = []) {
  const messages = [
    {
      role: 'system',
      content: `Analise a conversa e extraia as preferências imobiliárias do cliente.
Retorne APENAS um JSON válido com os campos encontrados (não inclua campos não mencionados):

{
  "finalidade": "compra" | "aluguel",
  "tipo": ["casa", "apartamento", "terreno", ...],
  "valor_min": número,
  "valor_max": número,
  "quartos": número,
  "suites": número,
  "vagas": número,
  "bairro_preferido": ["bairro1", "bairro2"],
  "caracteristicas": ["piscina", "varanda", ...],
  "estilo": "moderno" | "classico" | "funcional",
  "urgencia": "alta" | "media" | "baixa",
  "motivo": "moradia" | "investimento" | "comercial"
}

Se não conseguir determinar algum campo, NÃO o inclua no JSON.
Retorne SOMENTE o JSON, sem texto adicional.`
    },
    ...historico.slice(-6).map(h => ({ role: h.role, content: h.content })),
    { role: 'user', content: mensagem }
  ];

  try {
    const response = await openai.chat.completions.create({
      model: MODEL,
      messages,
      temperature: 0.2,
      max_tokens: 400,
      response_format: { type: 'json_object' },
    });

    const content = response.choices[0].message.content;
    return JSON.parse(content);
  } catch (err) {
    console.error('Erro ao extrair preferências:', err.message);
    return {};
  }
}

// ============================================================
// Detectar intenção de agendamento
// ============================================================
export async function detectarIntencaoAgendamento(mensagem) {
  const response = await openai.chat.completions.create({
    model: MODEL,
    messages: [
      {
        role: 'system',
        content: `Analise se o cliente quer agendar uma visita ou conversar com um corretor.
Retorne um JSON:
{
  "quer_agendar": boolean,
  "quer_corretor": boolean,
  "imovel_especifico": "título do imóvel mencionado ou null",
  "data_preferida": "data mencionada ou null",
  "horario_preferido": "horário mencionado ou null"
}`
      },
      { role: 'user', content: mensagem }
    ],
    temperature: 0.1,
    max_tokens: 200,
    response_format: { type: 'json_object' },
  });

  try {
    return JSON.parse(response.choices[0].message.content);
  } catch {
    return { quer_agendar: false, quer_corretor: false };
  }
}

// ============================================================
// Gerar mensagem de follow-up
// ============================================================
export async function gerarFollowUp(lead, tipo) {
  const response = await openai.chat.completions.create({
    model: MODEL,
    messages: [
      {
        role: 'system',
        content: `Gere uma mensagem de follow-up para WhatsApp.
Tipo: ${tipo}
Seja breve, cordial e profissional. Máximo 3 linhas.
Inclua um call-to-action sutil.
NÃO use aspas ou formatação markdown.`
      },
      {
        role: 'user',
        content: `Lead: ${lead.nome || 'Cliente'}
Preferências: ${JSON.stringify(lead.preferencias || {})}
Status: ${lead.status}
Último contato: ${lead.last_contact || 'nunca'}`
      }
    ],
    temperature: 0.7,
    max_tokens: 200,
  });

  return response.choices[0].message.content;
}
