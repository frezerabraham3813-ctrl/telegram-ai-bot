// Telegram AI bot for Vercel. Put this file at: api/bot.js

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
  if (!token) {
    console.error("Missing TELEGRAM_BOT_TOKEN");
    return;
  }

  const parts = splitMessage(text);
  for (let i = 0; i < parts.length; i++) {
    const payload = {
      chat_id: chatId,
      text: parts[i],
    };
    if (i === 0 && replyTo) {
      payload.reply_parameters = {
        message_id: replyTo,
        allow_sending_without_reply: true,
      };
    }

    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!r.ok) {
      console.error("Telegram sendMessage failed:", r.status, await r.text());
    }
  }
}

async function askAI(question, previous) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return "GEMINI_API_KEY በ Vercel ላይ አልተዋቀረም።";
  }

  // >>> ቦታ 1 (አማራጭ): የሚፈልጉትን Gemini model በ Vercel Env Var (GEMINI_MODEL) ወይም እዚህ ይቀይሩ
  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";

  const contents = [];
  if (previous) {
    contents.push({ role: "user", parts: [{ text: previous }] });
    contents.push({ role: "model", parts: [{ text: "ተረድቻለሁ።" }] });
  }
  contents.push({ role: "user", parts: [{ text: question }] });

  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        system_instruction: {
          parts: [
            {
              // >>> ቦታ 2 (አማራጭ): የቡድኑን ባህሪ ወይም መመሪያ እዚህ ያስተካክሉ
              text: "You are a helpful assistant for a technical work team. Answer briefly and clearly, in plain text, in the language of the question (Amharic or English). If unsure, say so.",
            },
          ],
        },
        contents,
      }),
    }
  );

  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.error("Gemini error:", r.status, JSON.stringify(data));
    return `AI ስህተት (${r.status}): ${data?.error?.message || "unknown"}`;
  }

  const answer = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("");
  return answer || "መልስ ማዘጋጀት አልቻልኩም።";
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

    if (command === "/id") {
      await send(chatId, `User ID: ${userId}\nChat ID: ${chatId}`, msg.message_id);
      return res.status(200).send("ok");
    }

    const isPrivate = msg.chat.type === "private";
    const botId = token.split(":")[0];
    const repliedToBot = String(msg.reply_to_message?.from?.id || "") === botId;

    if (command === "/start" || command === "/help") {
      if (isPrivate) {
        await send(
          chatId,
          // >>> ቦታ 3 (አማራጭ): የሰላምታ መልዕክት እዚህ ይቀይሩ
          "ሰላም! ጥያቄዎን በቀጥታ ይጻፉ ወይም /id ብለው ID ይመልከቱ።",
          msg.message_id
        );
      }
      return res.status(200).send("ok");
    }

    // Ignore normal group chatter
    if (!(command === "/ask" || repliedToBot || (isPrivate && !text.startsWith("/")))) {
      return res.status(200).send("ok");
    }

    const allowedUsers = list(process.env.ALLOWED_USER_IDS);
    const userOk = allowedUsers.includes(userId);
    const chatOk = isPrivate || list(process.env.ALLOWED_GROUP_IDS).includes(chatId);
    if (!userOk || !chatOk) {
      await send(chatId, "ይቅርታ፣ ይህን bot ለመጠቀም ፈቃድ የለዎትም።", msg.message_id);
      return res.status(200).send("ok");
    }

    const question = command === "/ask" ? text.replace(/^\S+\s*/, "").trim() : text;
    if (!question) {
      await send(chatId, "ጥያቄዎን እንዲህ ይጻፉ: /ask ጥያቄ", msg.message_id);
      return res.status(200).send("ok");
    }

    const previous = repliedToBot ? msg.reply_to_message?.text : null;
    const reply = await askAI(question, previous);
    await send(chatId, reply, msg.message_id);
  } catch (e) {
    console.error("Handler error:", e);
  }

  return res.status(200).send("ok");
}
```[cite: 2]

### የምትከተለው ፈጣን እርምጃ
* በ GitHub ውስጥ `api/bot.js` ን በዚህ ሙሉ ኮድ ተክተህ **Commit** አድርግ[cite: 2, 3]።
* Vercel በራሱ ካላደሰው በ **Deployments -> Redeploy** አድርግ[cite: 4]።
* በ Telegram `@DireMoti_bot` ላይ `/ask atm` ላክና የሚወጣውን `AI ስህተት (...)` መልዕክት አሳየኝ[cite: 1, 2, 13]።
