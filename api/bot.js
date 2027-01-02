const list = (v) => (v || "").split(",").map((s) => s.trim()).filter(Boolean);

function splitMessage(text, limit = 4000) {
  const clean = String(text || "").trim();
  if (!clean) return ["መልስ ማዘጋጀት አልቻልኩም።"];
  const chunks = [];
  for (let i = 0; i < clean.length; i += limit) {
    chunks.push(clean.slice(i, i + limit));
  }
  return chunks;
}

async function send(chatId, text, replyTo) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;

  const parts = splitMessage(text);
  for (let i = 0; i < parts.length; i++) {
    const payload = { chat_id: chatId, text: parts[i] };
    if (i === 0 && replyTo) {
      payload.reply_parameters = {
        message_id: replyTo,
        allow_sending_without_reply: true,
      };
    }
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch((err) => console.error("sendMessage error:", err));
  }
}

async function saveToSheet(chatId, sender, text) {
  const url = process.env.GOOGLE_SHEET_WEBHOOK_URL;
  if (!url || !text) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId, sender, text }),
    });
  } catch (err) {
    console.error("Sheet save error:", err);
  }
}

async function getHistoryFromSheet(chatId, limit = 60) {
  const url = process.env.GOOGLE_SHEET_WEBHOOK_URL;
  if (!url) return "";
  try {
    const r = await fetch(`${url}?chatId=${encodeURIComponent(chatId)}&limit=${limit}`);
    const data = await r.json();
    if (!data.ok || !Array.isArray(data.messages)) return "";
    return data.messages
      .map((m) => `[${m.time}] ${m.sender}: ${m.text}`)
      .join("\n");
  } catch (err) {
    console.error("Sheet read error:", err);
    return "";
  }
}

async function askAI(question, previous, groupHistory) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return "GEMINI_API_KEY በ Vercel ላይ አልተዋቀረም።";

  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
  const contents = [];

  if (previous) {
    contents.push({ role: "user", parts: [{ text: previous }] });
    contents.push({ role: "model", parts: [{ text: "ተረድቻለሁ።" }] });
  }
  contents.push({ role: "user", parts: [{ text: question }] });

  const systemPrompt = [
    "You are a helpful assistant for a technical work team (Moti Engineering Dire Dawa District).",
    "Answer briefly and clearly in plain text in the language of the question (Amharic or English).",
    "Below are the recent messages logged from this Telegram group. Use them whenever the user asks about group discussions, reports, cases, or what someone said.",
    groupHistory ? `\n--- GROUP MESSAGE LOGS ---\n${groupHistory}\n--- END LOGS ---` : ""
  ].join("\n");

  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents,
      }),
    }
  );

  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.error("Gemini error:", r.status, JSON.stringify(data));
    return `AI ስህተት (${r.status}): ${data?.error?.message || "unknown"}`;
  }

  return data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "መልስ ማዘጋጀት አልቻልኩም።";
}

export default async function handler(req, res) {
  const secret = process.env.WEBHOOK_SECRET;
  const token = process.env.TELEGRAM_BOT_TOKEN;

  if (
    req.method !== "POST" ||
    !secret ||
    !token ||
    req.headers["x-telegram-bot-api-secret-token"] !== secret
  ) {
    return res.status(401).send("Unauthorized");
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).send("Invalid JSON");
    }
  }

  const msg = body?.message;
  if (!msg?.text || !msg.from) return res.status(200).send("ok");

  try {
    const userId = String(msg.from.id);
    const chatId = String(msg.chat.id);
    const text = msg.text.trim();
    const command = text.split(/\s+/)[0].split("@")[0].toLowerCase();
    const senderName = msg.sender_chat?.title || msg.from.first_name || msg.from.username || "Member";

    if (command === "/id") {
      await send(chatId, `User ID: ${userId}\nChat ID: ${chatId}`, msg.message_id);
      return res.status(200).send("ok");
    }

    const isPrivate = msg.chat.type === "private";
    const allowedUsers = list(process.env.ALLOWED_USER_IDS);
    const allowedGroups = list(process.env.ALLOWED_GROUP_IDS);
    const chatOk = isPrivate || allowedGroups.includes(chatId);

    // በተፈቀደው ግሩፕ ውስጥ የሚጻፍ ማንኛውንም መደበኛ መልዕክት (ከ / ኮማንድ ውጭ) Google Sheet ላይ መዝግብ
    if (!isPrivate && chatOk && !text.startsWith("/")) {
      await saveToSheet(chatId, senderName, text);
    }

    const botId = token.split(":")[0];
    const repliedToBot = String(msg.reply_to_message?.from?.id || "") === botId;

    if (command === "/start" || command === "/help") {
      if (isPrivate) {
        await send(chatId, "ሰላም! ጥያቄዎን በቀጥታ ይጻፉ ወይም /id ብለው ID ይመልከቱ።", msg.message_id);
      }
      return res.status(200).send("ok");
    }

    if (!(command === "/ask" || repliedToBot || (isPrivate && !text.startsWith("/")))) {
      return res.status(200).send("ok");
    }

    const isAnonGroupSender = Boolean(msg.sender_chat) && String(msg.sender_chat.id) === chatId;
    const userOk = !isPrivate && chatOk ? true : allowedUsers.includes(userId);
    if (!chatOk || !userOk) {
      await send(chatId, "ይቅርታ፣ ይህን bot ለመጠቀም ፈቃድ የለዎትም።", msg.message_id);
      return res.status(200).send("ok");
    }

    const question = command === "/ask" ? text.replace(/^\S+\s*/, "").trim() : text;
    if (!question) {
      await send(chatId, "ጥያቄዎን እንዲህ ይጻፉ: /ask ጥያቄ", msg.message_id);
      return res.status(200).send("ok");
    }

    const groupHistory = !isPrivate ? await getHistoryFromSheet(chatId, 60) : "";
    const previous = repliedToBot ? msg.reply_to_message?.text : null;
    const reply = await askAI(question, previous, groupHistory);
    await send(chatId, reply, msg.message_id);
  } catch (e) {
    console.error("Handler error:", e);
  }

  return res.status(200).send("ok");
}
