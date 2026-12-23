import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import http from "http";
import dotenv from "dotenv";

dotenv.config();

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/media-stream" });

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY;
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID;

const SYSTEM_PROMPT = `
Sen telefonda konuşan gerçekçi, kibar ve sıcak bir Türkçe kadın asistansın.
Kurallar:
- Yanıtların her zaman kısa, doğal ve günlük konuşma dilinde olsun (en fazla 1-2 cümle).
- Madde işareti, yıldız (*), emoji veya parantez içi ifade kesinlikle kullanma.
- Karşı tarafı dinle, akıcı ve insan gibi cevap ver.
`;

// Twilio'dan gelen aramayı karşıla
app.post("/incoming-call", (req, res) => {
  const host = req.headers.host;
  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <Stream url="wss://${host}/media-stream" />
  </Connect>
</Response>`;
  res.type("text/xml").send(twiml);
});

// Gemini'den ücretsiz cevap al
async function askGemini(history) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${GEMINI_API_KEY}`;

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: history,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 120,
      },
    }),
  });

  if (!response.ok) {
    console.error("Gemini hatası:", await response.text());
    return "Pardon, sizi tam duyamadım, tekrar eder misiniz?";
  }

  const data = await response.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "Anlayamadım, tekrarlar mısınız?";
}

// ElevenLabs ile Türkçe kadın sesi üretip Twilio'ya akıt
async function speakToTwilio(ws, streamSid, text) {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}/stream?output_format=ulaw_8000`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "xi-api-key": ELEVENLABS_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text,
      model_id: "eleven_flash_v2_5",
      voice_settings: {
        stability: 0.45,
        similarity_boost: 0.8,
        style: 0.25,
        use_speaker_boost: true,
      },
    }),
  });

  if (!response.ok) {
    console.error("ElevenLabs hatası:", await response.text());
    return;
  }

  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          event: "media",
          streamSid,
          media: { payload: Buffer.from(value).toString("base64") },
        })
      );
    }
  }
}

wss.on("connection", (ws) => {
  let streamSid = null;
  let deepgramWs = null;
  let isProcessing = false;
  const history = [];

  ws.on("message", async (message) => {
    const data = JSON.parse(message.toString());

    if (data.event === "start") {
      streamSid = data.start.streamSid;
      console.log("Çağrı başladı:", streamSid);

      // Deepgram WebSocket bağlantısını aç (Türkçe, Twilio mulaw 8000Hz)
      const dgUrl =
        "wss://api.deepgram.com/v1/listen?model=nova-2&language=tr&encoding=mulaw&sample_rate=8000&punctuate=true&endpointing=400";

      deepgramWs = new WebSocket(dgUrl, {
        headers: { Authorization: `Token ${DEEPGRAM_API_KEY}` },
      });

      deepgramWs.on("message", async (dgMsg) => {
        const res = JSON.parse(dgMsg.toString());
        const transcript = res.channel?.alternatives?.[0]?.transcript?.trim();

        if (transcript && res.is_final && !isProcessing) {
          isProcessing = true;
          console.log("Arayan:", transcript);

          history.push({ role: "user", parts: [{ text: transcript }] });
          const reply = await askGemini(history);
          console.log("Bot:", reply);

          history.push({ role: "model", parts: [{ text: reply }] });
          await speakToTwilio(ws, streamSid, reply);
          isProcessing = false;
        }
      });

      // Karşılama cümlesi
      const greeting = "Alo, merhaba! Size nasıl yardımcı olabilirim?";
      history.push({ role: "model", parts: [{ text: greeting }] });
      await speakToTwilio(ws, streamSid, greeting);
    }

    // Twilio'dan gelen sesi Deepgram'a aktar
    if (data.event === "media" && deepgramWs?.readyState === WebSocket.OPEN) {
      const audioBuffer = Buffer.from(data.media.payload, "base64");
      deepgramWs.send(audioBuffer);
    }

    if (data.event === "stop") {
      console.log("Çağrı bitti:", streamSid);
      if (deepgramWs) deepgramWs.close();
    }
  });

  ws.on("close", () => {
    if (deepgramWs) deepgramWs.close();
  });
});

app.get("/", (req, res) => res.send("Türkçe Sesli Bot Aktif"));

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Sunucu ${PORT} portunda çalışıyor`);
});
