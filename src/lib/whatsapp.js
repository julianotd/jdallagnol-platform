// ============================================================
// WhatsApp Service — Evolution API
// ============================================================

const API_URL = process.env.WHATSAPP_API_URL;
const API_KEY = process.env.WHATSAPP_API_KEY;
const INSTANCE = process.env.WHATSAPP_INSTANCE;

async function fetchWhatsApp(endpoint, body = null) {
  const options = {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      'apikey': API_KEY,
    },
  };
  if (body) options.body = JSON.stringify(body);

  const res = await fetch(`${API_URL}/${endpoint}`, options);
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`WhatsApp API error: ${res.status} ${err}`);
  }
  return res.json();
}

// Enviar mensagem de texto
export async function enviarMensagem(numero, mensagem) {
  return fetchWhatsApp(`message/sendText/${INSTANCE}`, {
    number: numero,
    text: mensagem,
  });
}

// Enviar mensagem com botões
export async function enviarBotoes(numero, texto, botoes) {
  return fetchWhatsApp(`message/sendButtons/${INSTANCE}`, {
    number: numero,
    title: '',
    description: texto,
    buttons: botoes.map((b, i) => ({
      buttonId: `btn_${i}`,
      buttonText: { displayText: b },
      type: 1,
    })),
  });
}

// Enviar imagem
export async function enviarImagem(numero, url, caption = '') {
  return fetchWhatsApp(`message/sendImage/${INSTANCE}`, {
    number: numero,
    url,
    caption,
  });
}

// Enviar mensagem para corretor (notificação)
export async function notificarCorretor(mensagem) {
  const numeroCorretor = process.env.CORRETOR_WHATSAPP;
  if (!numeroCorretor) {
    console.warn('CORRETOR_WHATSAPP não configurado');
    return null;
  }

  const texto = `🏠 *J.Dall'Agnol — Notificação*\n\n${mensagem}`;
  return enviarMensagem(numeroCorretor, texto);
}

// ============================================================
// Templates de mensagens
// ============================================================

export function msgBoasVindas(nome) {
  return `Olá${nome ? `, ${nome}` : ''}! 👋

Sou o assistente virtual da *J.Dall'Agnol Imóveis*.

Posso ajudar você a encontrar o imóvel perfeito em Concórdia e região.

Como posso te ajudar hoje?`;
}

export function msgLeadCapturado(lead) {
  return `✅ *Novo Lead Capturado!*

👤 Nome: ${lead.nome || 'Não informado'}
📱 WhatsApp: ${lead.whatsapp || 'Não informado'}
📧 Email: ${lead.email || 'Não informado'}
🎯 Interesse: ${lead.preferencias?.finalidade || 'Não definido'}
💰 Faixa: ${lead.preferencias?.valor_max
    ? `Até R$ ${Number(lead.preferencias.valor_max).toLocaleString('pt-BR')}`
    : 'Não definida'}
📍 Região: ${lead.preferencias?.bairro_preferido?.join(', ') || 'Não definida'}

_Score: ${lead.score || 0}/100_`;
}

export function msgAgendamento(agendamento) {
  return `📅 *Visita Agendada!*

🏠 Imóvel: ${agendamento.imoveis?.titulo || 'A definir'}
📍 Local: ${agendamento.imoveis?.bairro || 'A definir'}
📆 Data: ${new Date(agendamento.data_hora).toLocaleDateString('pt-BR')}
⏰ Horário: ${new Date(agendamento.data_hora).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}

Aguardamos você! Qualquer dúvida, é só chamar. 😊`;
}
