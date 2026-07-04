// ============================================================
// BIANCA AGENT — WhatsApp Business (Cloud API oficial da Meta)
// + Claude Fable 5 (Anthropic) | fallback Opus 4.8
// Memória: Supabase (se configurado) ou RAM
// Deploy: Railway (ou qualquer host Node 18+)
// ============================================================

require("dotenv").config();
const express = require("express");
const Anthropic = require("@anthropic-ai/sdk");
const { buildSystemPrompt } = require("./persona");

const app = express();
app.use(express.json());

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const {
  WHATSAPP_TOKEN,           // token permanente do app Meta
  WHATSAPP_PHONE_NUMBER_ID, // ID do número no WhatsApp Business
  VERIFY_TOKEN,             // string que você inventa, usada na verificação do webhook
  SUPABASE_URL,             // opcional: memória persistente
  SUPABASE_SERVICE_KEY,     // opcional: service_role key do Supabase
  PORT = 3000,
} = process.env;

const MODEL = "claude-fable-5";
const FALLBACK_MODEL = "claude-opus-4-8";
const MAX_TURNS = 20; // últimas 20 trocas por pessoa
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_SERVICE_KEY);

// ------------------------------------------------------------
// MEMÓRIA DE CONVERSA
// Supabase (persistente) se configurado; senão RAM.
// Tabela esperada: conversations (phone text primary key,
//                  history jsonb, updated_at timestamptz)
// ------------------------------------------------------------
const ramStore = new Map();

async function getHistory(phone) {
  if (!USE_SUPABASE) return ramStore.get(phone) || [];
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/conversations?phone=eq.${phone}&select=history`,
      {
        headers: {
          apikey: SUPABASE_SERVICE_KEY,
          Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
        },
      }
    );
    const rows = await res.json();
    return rows?.[0]?.history || [];
  } catch (e) {
    console.error("⚠️ Supabase get falhou, usando RAM:", e.message);
    return ramStore.get(phone) || [];
  }
}

async function saveHistory(phone, history) {
  const trimmed = history.slice(-MAX_TURNS * 2);
  ramStore.set(phone, trimmed); // RAM sempre como cache
  if (!USE_SUPABASE) return;
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/conversations`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_SERVICE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates",
      },
      body: JSON.stringify({
        phone,
        history: trimmed,
        updated_at: new Date().toISOString(),
      }),
    });
  } catch (e) {
    console.error("⚠️ Supabase save falhou (mantido em RAM):", e.message);
  }
}

// ------------------------------------------------------------
// DEDUPLICAÇÃO
// A Meta reenvia webhooks se achar que falhou. Sem isso,
// a Bianca responderia a mesma mensagem 2-3 vezes.
// ------------------------------------------------------------
const seenMessages = new Set();
function alreadyProcessed(messageId) {
  if (seenMessages.has(messageId)) return true;
  seenMessages.add(messageId);
  if (seenMessages.size > 5000) {
    // limpa os mais antigos pra não crescer infinito
    const first = seenMessages.values().next().value;
    seenMessages.delete(first);
  }
  return false;
}

// ------------------------------------------------------------
// 1) VERIFICAÇÃO DO WEBHOOK (Meta chama isso uma vez no setup)
// ------------------------------------------------------------
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("✅ Webhook verificado pela Meta");
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// ------------------------------------------------------------
// 2) RECEBIMENTO DE MENSAGENS
// ------------------------------------------------------------
app.post("/webhook", async (req, res) => {
  // Responde 200 imediatamente (a Meta exige resposta rápida)
  res.sendStatus(200);

  try {
    const entry = req.body?.entry?.[0];
    const change = entry?.changes?.[0]?.value;
    const message = change?.messages?.[0];
    if (!message) return; // eventos de status etc.

    if (alreadyProcessed(message.id)) {
      console.log(`🔁 Mensagem ${message.id} já processada, ignorando reenvio`);
      return;
    }

    const from = message.from;

    // Mídia não suportada → responde com carinho em vez de vácuo
    if (message.type !== "text") {
      console.log(`📎 ${from} enviou ${message.type}`);
      markAsRead(message.id).catch(() => {});
      await sendWhatsAppMessage(
        from,
        "Oi! Por aqui eu consigo te ajudar melhor por mensagem de texto 💛 Me escreve sua dúvida sobre o sono do seu bebê?"
      );
      return;
    }

    const text = message.text.body;
    console.log(`📩 ${from}: ${text}`);
    markAsRead(message.id).catch(() => {});

    const reply = await askBianca(from, text);
    await sendWhatsAppMessage(from, reply);
    console.log(`📤 Bianca → ${from}: ${reply.slice(0, 80)}...`);
  } catch (err) {
    console.error("❌ Erro no webhook:", err?.message || err);
  }
});

// ------------------------------------------------------------
// 3) CÉREBRO: Claude Fable 5 respondendo como Bianca
// ------------------------------------------------------------
async function askBianca(userId, userText) {
  const history = await getHistory(userId);
  history.push({ role: "user", content: userText });

  let reply;
  try {
    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 600,
      system: buildSystemPrompt(),
      messages: history.slice(-MAX_TURNS * 2),
    });

    if (response.stop_reason === "refusal") {
      // Fable 5 recusou via classificador → tenta Opus 4.8
      reply = await callModel(FALLBACK_MODEL, history);
    } else {
      reply = extractText(response);
    }
  } catch (err) {
    console.error("⚠️ Erro na API Anthropic:", err?.message);
    try {
      reply = await callModel(FALLBACK_MODEL, history);
    } catch {
      return "Oi! Tive um probleminha técnico aqui agora, pode me mandar sua pergunta de novo em um minutinho? 💛";
    }
  }

  history.push({ role: "assistant", content: reply });
  await saveHistory(userId, history);
  return reply;
}

async function callModel(model, history) {
  const response = await anthropic.messages.create({
    model,
    max_tokens: 600,
    system: buildSystemPrompt(),
    messages: history.slice(-MAX_TURNS * 2),
  });
  return extractText(response);
}

function extractText(response) {
  return response.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

// ------------------------------------------------------------
// 4) ENVIO DE MENSAGENS via Cloud API
//    (com quebra automática — limite do WhatsApp é 4096 chars)
// ------------------------------------------------------------
async function sendWhatsAppMessage(to, text) {
  const chunks = splitMessage(text, 4000);
  for (const chunk of chunks) {
    const url = `https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${WHATSAPP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "text",
        text: { body: chunk },
      }),
    });
    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`WhatsApp API ${res.status}: ${errBody}`);
    }
  }
}

function splitMessage(text, max) {
  if (text.length <= max) return [text];
  const parts = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

async function markAsRead(messageId) {
  const url = `https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
  await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      status: "read",
      message_id: messageId,
    }),
  });
}

// ------------------------------------------------------------
// 5) Healthcheck (Railway usa isso)
// ------------------------------------------------------------
app.get("/", (_req, res) =>
  res.send(
    `Bianca Agent 🌙 online — ${MODEL} | memória: ${USE_SUPABASE ? "Supabase" : "RAM"}`
  )
);

app.listen(PORT, () => {
  console.log(
    `🚀 Bianca Agent na porta ${PORT} | modelo: ${MODEL} | memória: ${USE_SUPABASE ? "Supabase ✅" : "RAM (configure SUPABASE_URL pra persistir)"}`
  );
});
