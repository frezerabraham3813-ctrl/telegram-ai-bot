// Telegram AI bot for Vercel. Put this file at: api/bot.js

const list = (v) => (v || "").split(",").map((s) => s.trim()).filter(Boolean);

async function send(chatId, text, replyTo) {
  await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: text.slice(0, 4000),
      reply_parameters: { message_id: replyTo, allow_sending_without_reply: true },
    }),
  });
}

async function askAI(question, previous) {
  const model = process.env.GEMINI_MODEL || "gemini-3.8-flash";
  const contents = [];
  if (previous) {
    contents.push({ role: "user", parts: [{ text: "Earlier answer for context: " + previous }] });
  }
  contents.push({ role: "user", parts: [{ text: question }] });

  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": process.env.GEMINI_API_KEY,
      },
      body: JSON.stringify({
        system_instruction: {
          parts: [{
            text: "You are a helpful assistant for a technical work team. Answer briefly and clearly, in plain text, in the language of the question (Amharic or English). If unsure, say so.",
          }],
        },
        contents,
      }),
    }
  );
  const data = await r.json();
  if (!r.ok) {
    console.error("Gemini error:", JSON.stringify(data));
    return "AI አሁን መመለስ አልቻለም። ትንሽ ቆይተው ይሞክሩ።";
  }
  const answer = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("");
  return answer || "መልስ ማዘጋጀት አልቻልኩም።";
}

export default async function handler(req, res) {
  const secret = process.env.WEBHOOK_SECRET;
  if (req.method !== "POST" || !secret ||
      req.headers["x-telegram-bot-api-secret-token"] !== secret) {
    return res.status(401).send("Unauthorized");
  }

  const msg = req.body?.message;
  if (!msg?.text || !msg.from) return res.status(200).send("ok");

  try {
    const userId = String(msg.from.id);
    const chatId = String(msg.chat.id);
    const text = msg.text.trim();
    const command = text.split(/\s+/)[0].split("@")[0].toLowerCase();

    // Used during setup to find IDs
    if (command === "/id") {
      await send(chatId, `User ID: ${userId}\nChat ID: ${chatId}`, msg.message_id);
      return res.status(200).send("ok");
    }

    const isPrivate = msg.chat.type === "private";
    const repliedToBot =
      String(msg.reply_to_message?.from?.id) === process.env.TELEGRAM_BOT_TOKEN.split(":")[0];

    // Ignore normal group chatter
    if (!(command === "/ask" || repliedToBot || (isPrivate && !text.startsWith("/")))) {
      return res.status(200).send("ok");
    }

    const userOk = list(process.env.ALLOWED_USER_IDS).includes(userId);
    const chatOk = isPrivate || list(process.env.ALLOWED_GROUP_IDS).includes(chatId);
    if (!userOk || !chatOk) {
      await send(chatId, "ይቅርታ፣ ይህን bot ለመጠቀም ፈቃድ የለዎትም።", msg.message_id);
      return res.status(200).send("ok");
    }

    const question = command === "/ask" ? text.replace(/^\S+\s*/, "") : text;
    if (!question) {
      await send(chatId, "ጥያቄዎን እንዲህ ይጻፉ: /ask ጥያቄ", msg.message_id);
      return res.status(200).send("ok");
    }

    const previous = repliedToBot ? msg.reply_to_message.text : null;
    await send(chatId, await askAI(question, previous), msg.message_id);
  } catch (e) {
    console.error(e);
  }
  return res.status(200).send("ok");
}
