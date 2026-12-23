import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import http from "http";
import dotenv from "dotenv";

dotenv.config();

const app = express();
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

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

// Gemini'den cevap al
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

// ElevenLabs'ten MP3 ses üretip Base64 olarak tarayıcıya gönder
async function textToSpeechBase64(text) {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}?output_format=mp3_44100_128`;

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
    return null;
  }

  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer).toString("base64");
}

wss.on("connection", (ws) => {
  console.log("Tarayıcı bağlandı.");
  let deepgramWs = null;
  let isProcessing = false;
  const history = [];

  // Deepgram bağlantısını başlat (WebM/Opus değil, doğrudan ham PCM16 veya linear16 16kHz)
  const dgUrl =
    "wss://api.deepgram.com/v1/listen?model=nova-2&language=tr&encoding=linear16&sample_rate=16000&punctuate=true&endpointing=500";

  deepgramWs = new WebSocket(dgUrl, {
    headers: { Authorization: `Token ${DEEPGRAM_API_KEY}` },
  });

  deepgramWs.on("open", async () => {
    console.log("Deepgram bağlantısı açıldı.");
    ws.send(JSON.stringify({ type: "status", text: "Hazır! Konuşmaya başlayabilirsiniz." }));

    // Karşılama cümlesi
    const greeting = "Alo, merhaba! Ben asistanınız, size nasıl yardımcı olabilirim?";
    history.push({ role: "model", parts: [{ text: greeting }] });
    ws.send(JSON.stringify({ type: "bot_text", text: greeting }));

    const audioBase64 = await textToSpeechBase64(greeting);
    if (audioBase64 && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "audio", data: audioBase64 }));
    }
  });

  deepgramWs.on("message", async (dgMsg) => {
    const res = JSON.parse(dgMsg.toString());
    const transcript = res.channel?.alternatives?.[0]?.transcript?.trim();

    if (transcript && res.is_final && !isProcessing) {
      isProcessing = true;
      console.log("Kullanıcı:", transcript);
      ws.send(JSON.stringify({ type: "user_text", text: transcript }));

      history.push({ role: "user", parts: [{ text: transcript }] });
      const reply = await askGemini(history);
      console.log("Bot:", reply);
      history.push({ role: "model", parts: [{ text: reply }] });

      ws.send(JSON.stringify({ type: "bot_text", text: reply }));

      const audioBase64 = await textToSpeechBase64(reply);
      if (audioBase64 && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "audio", data: audioBase64 }));
      }
      isProcessing = false;
    }
  });

  deepgramWs.on("error", (err) => {
    console.error("Deepgram hatası:", err);
  });

  ws.on("message", (data, isBinary) => {
    if (isBinary && deepgramWs?.readyState === WebSocket.OPEN) {
      deepgramWs.send(data);
    }
  });

  ws.on("close", () => {
    console.log("Tarayıcı bağlantısı kapandı.");
    if (deepgramWs) deepgramWs.close();
  });
});

// Canlı test web arayüzü
app.get("/", (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Türkçe Sesli Asistan</title>
  <style>
    body {
      font-family: system-ui, -apple-system, sans-serif;
      background: #0f172a;
      color: #f8fafc;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      padding: 20px;
    }
    .card {
      background: #1e293b;
      padding: 30px;
      border-radius: 16px;
      width: 100%;
      max-width: 460px;
      box-shadow: 0 20px 25px -5px rgba(0,0,0,0.4);
      text-align: center;
    }
    h1 { font-size: 1.4rem; margin-top: 0; color: #38bdf8; }
    #status { font-size: 0.9rem; color: #94a3b8; margin-bottom: 20px; }
    button {
      background: #0ea5e9;
      color: white;
      border: none;
      padding: 14px 28px;
      border-radius: 999px;
      font-size: 1rem;
      font-weight: 600;
      cursor: pointer;
      transition: 0.2s;
    }
    button:hover { background: #0284c7; }
    button.stop { background: #ef4444; }
    button.stop:hover { background: #dc2626; }
    #log {
      margin-top: 24px;
      text-align: left;
      max-height: 280px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .msg { padding: 10px 14px; border-radius: 10px; font-size: 0.92rem; line-height: 1.4; }
    .user { background: #334155; align-self: flex-end; }
    .bot { background: #0369a1; align-self: flex-start; }
  </style>
</head>
<body>
  <div class="card">
    <h1>🎙️ Türkçe Sesli Bot</h1>
    <div id="status">Başlamak için butona basın</div>
    <button id="toggleBtn">Konuşmaya Başla</button>
    <div id="log"></div>
  </div>

  <script>
    const btn = document.getElementById("toggleBtn");
    const statusEl = document.getElementById("status");
    const logEl = document.getElementById("log");

    let ws = null;
    let audioCtx = null;
    let processor = null;
    let stream = null;
    let isRunning = false;

    function addLog(text, type) {
      const div = document.createElement("div");
      div.className = "msg " + type;
      div.textContent = text;
      logEl.appendChild(div);
      logEl.scrollTop = logEl.scrollHeight;
    }

    function playBase64Audio(base64) {
      const audio = new Audio("data:audio/mp3;base64," + base64);
      audio.play().catch(e => console.error("Ses çalma hatası:", e));
    }

    btn.onclick = async () => {
      if (isRunning) {
        stopCall();
        return;
      }
      await startCall();
    };

    async function startCall() {
      try {
        statusEl.textContent = "Mikrofon izni isteniyor...";
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });

        const protocol = location.protocol === "https:" ? "wss:" : "ws:";
        ws = new WebSocket(protocol + "//" + location.host + "/ws");

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data);
          if (msg.type === "status") statusEl.textContent = msg.text;
          if (msg.type === "user_text") addLog("Sen: " + msg.text, "user");
          if (msg.type === "bot_text") addLog("Bot: " + msg.text, "bot");
          if (msg.type === "audio") playBase64Audio(msg.data);
        };

        ws.onopen = () => {
          audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
          const source = audioCtx.createMediaStreamSource(stream);
          processor = audioCtx.createScriptProcessor(4096, 1, 1);

          processor.onaudioprocess = (e) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            const inputData = e.inputBuffer.getChannelData(0);
            const pcm16 = new Int16Array(inputData.length);
            for (let i = 0; i < inputData.length; i++) {
              const s = Math.max(-1, Math.min(1, inputData[i]));
              pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
            }
            ws.send(pcm16.buffer);
          };

          source.connect(processor);
          processor.connect(audioCtx.destination);
        };

        isRunning = true;
        btn.textContent = "Görüşmeyi Bitir";
        btn.classList.add("stop");
      } catch (err) {
        statusEl.textContent = "Hata: Mikrofon açılamadı.";
        console.error(err);
      }
    }

    function stopCall() {
      isRunning = false;
      if (processor) processor.disconnect();
      if (audioCtx) audioCtx.close();
      if (stream) stream.getTracks().forEach(t => t.stop());
      if (ws) ws.close();
      btn.textContent = "Konuşmaya Başla";
      btn.classList.remove("stop");
      statusEl.textContent = "Görüşme sonlandı.";
    }
  </script>
</body>
</html>`);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(\`Sunucu \${PORT} portunda çalışıyor\`);
});
