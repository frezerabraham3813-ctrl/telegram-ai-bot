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

async function getHistoryFromSheet(chatId, limit = 50) {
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

async function downloadTelegramPhoto(token, photos) {
  if (!Array.isArray(photos) || photos.length === 0) return null;
  const best = photos[photos.length - 1];

  const fileRes = await fetch(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(best.file_id)}`
  );
  const fileData = await fileRes.json().catch(() => ({}));
  const filePath = fileData?.result?.file_path;
  if (!fileRes.ok || !filePath) return null;

  const imgRes = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
  if (!imgRes.ok) return null;

  const buf = Buffer.from(await imgRes.arrayBuffer());
  const mimeType = imgRes.headers.get("content-type") || "image/jpeg";
  return {
    base64: buf.toString("base64"),
    mimeType,
  };
}

async function readScreenshotWithGemini(image, caption) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !image) return caption ? `[Caption]: ${caption}` : "";

  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
  const prompt = [
    "Extract all visible text, numbers, error codes, statuses, and key details from this screenshot accurately in plain text.",
    caption ? `User caption: ${caption}` : "",
    "Keep it concise and structured so it can be searched later.",
  ]
    .filter(Boolean)
    .join("\n");

  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              {
                inline_data: {
                  mime_type: image.mimeType,
                  data: image.base64,
                },
              },
            ],
          },
        ],
      }),
    }
  );

  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.error("Gemini OCR error:", r.status, JSON.stringify(data));
    return caption ? `[Photo + Caption]: ${caption}` : "[Photo: OCR failed/rate-limited]";
  }

  const extracted =
    data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim() || "";
  if (caption && extracted) {
    return `[Screenshot] Caption: ${caption} | Extracted: ${extracted}`;
  }
  return extracted ? `[Screenshot]: ${extracted}` : `[Photo Caption]: ${caption || ""}`.trim();
}

async function askAI(question, previous, groupHistory, attachedImage) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return "GEMINI_API_KEY በ Vercel ላይ አልተዋቀረም።";

  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
  const contents = [];

  if (previous) {
    contents.push({ role: "user", parts: [{ text: previous }] });
    contents.push({ role: "model", parts: [{ text: "ተረድቻለሁ።" }] });
  }

  const userParts = [{ text: question }];
  if (attachedImage) {
    userParts.push({
      inline_data: {
        mime_type: attachedImage.mimeType,
        data: attachedImage.base64,
      },
    });
  }
  contents.push({ role: "user", parts: userParts });

  const systemPrompt = [
    "You are a helpful assistant for a technical work team (Moti Engineering Dire Dawa District).",
    "Answer briefly and clearly in plain text in the language of the question (Amharic or English).",
    "Use the group message logs below (including extracted screenshot texts) whenever answering about reports, cases, error codes, or past discussions.",
    groupHistory ? `\n--- GROUP MESSAGE LOGS ---\n${groupHistory}\n--- END LOGS ---` : "",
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

  return (
    data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") ||
    "መልስ ማዘጋጀት አልቻልኩም።"
  );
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
  if (!msg?.from) return res.status(200).send("ok");

  try {
    const userId = String(msg.from.id);
    const chatId = String(msg.chat.id);
    const text = (msg.text || "").trim();
    const caption = (msg.caption || "").trim();
    const hasPhoto = Array.isArray(msg.photo) && msg.photo.length > 0;
    const effectiveText = text || caption;

    if (!effectiveText && !hasPhoto) return res.status(200).send("ok");

    const command = text.split(/\s+/)[0].split("@")[0].toLowerCase();
    const senderName =
      msg.sender_chat?.title || msg.from.first_name || msg.from.username || "Member";

    if (command === "/id") {
      await send(chatId, `User ID: ${userId}\nChat ID: ${chatId}`, msg.message_id);
      return res.status(200).send("ok");
    }

    const isPrivate = msg.chat.type === "private";
    const allowedUsers = list(process.env.ALLOWED_USER_IDS);
    const allowedGroups = list(process.env.ALLOWED_GROUP_IDS);
    const chatOk = isPrivate || allowedGroups.includes(chatId);

    let downloadedImage = null;
    if (hasPhoto && chatOk) {
      downloadedImage = await downloadTelegramPhoto(token, msg.photo);
    }

    // በተፈቀደው ግሩፕ ውስጥ የሚላክ መደበኛ ጽሑፍ ወይም screenshot (+ caption) ወደ Google Sheet መዝግብ
    if (!isPrivate && chatOk && !text.startsWith("/")) {
      if (hasPhoto && downloadedImage) {
        const loggedText = await readScreenshotWithGemini(downloadedImage, caption);
        if (loggedText) await saveToSheet(chatId, senderName, loggedText);
      } else if (effectiveText) {
        await saveToSheet(chatId, senderName, effectiveText);
      }
    }

    const botId = token.split(":")[0];
    const repliedToBot = String(msg.reply_to_message?.from?.id || "") === botId;

    if (command === "/start" || command === "/help") {
      if (isPrivate) {
        await send(
          chatId,
          "ሰላም! ጥያቄዎን በቀጥታ ይጻፉ፣ screenshot ይላኩ ወይም /id ብለው ID ይመልከቱ።",
          msg.message_id
        );
      }
      return res.status(200).send("ok");
    }

    const isAskWithPhoto = hasPhoto && caption.toLowerCase().startsWith("/ask");
    if (
      !(
        command === "/ask" ||
        isAskWithPhoto ||
        repliedToBot ||
        (isPrivate && !text.startsWith("/"))
      )
    ) {
      return res.status(200).send("ok");
    }

    const userOk = !isPrivate && chatOk ? true : allowedUsers.includes(userId);
    if (!chatOk || !userOk) {
      await send(chatId, "ይቅርታ፣ ይህን bot ለመጠቀም ፈቃድ የለዎትም።", msg.message_id);
      return res.status(200).send("ok");
    }

    const sourceForQuestion = isAskWithPhoto ? caption : effectiveText;
    const question =
      command === "/ask" || isAskWithPhoto
        ? sourceForQuestion.replace(/^\S+\s*/, "").trim() || "ይህን screenshot አብራራ።"
        : sourceForQuestion;

    const groupHistory = !isPrivate ? await getHistoryFromSheet(chatId, 50) : "";
    const previous = repliedToBot
      ? msg.reply_to_message?.text || msg.reply_to_message?.caption || null
      : null;

    const reply = await askAI(question, previous, groupHistory, downloadedImage);
    await send(chatId, reply, msg.message_id);
  } catch (e) {
    console.error("Handler error:", e);
  }

  return res.status(200).send("ok");
}
