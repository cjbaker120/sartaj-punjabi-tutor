"use strict";

const path = require("path");
const { loadEnv } = require("./lib/loadEnv");

loadEnv();

const express = require("express");
const multer = require("multer");
const { publicTracks, getItem, conversationOpeners } = require("./lib/lessons");
const { toWav16k, cleanup } = require("./lib/audio");
const { localEvaluate } = require("./lib/evaluate");
const sarvam = require("./lib/sarvam");

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
});

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.use(
  express.static(path.join(__dirname, "public"), {
    extensions: ["html"],
    setHeaders(res) {
      res.setHeader("Cache-Control", "no-store");
    },
  })
);

function sendError(res, error, fallbackStatus) {
  const status = error.status || error.statusCode || fallbackStatus || 500;
  const message =
    status === 403
      ? "Sarvam rejected the API key. Check SARVAM_API_KEY on the server."
      : status === 402
        ? "The Sarvam account is out of credits."
        : error.message || "Something went wrong.";
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
}

async function speechFromUpload(file) {
  if (!file || !file.buffer?.length) {
    const error = new Error("No audio was received. Tap the mic and try again.");
    error.status = 400;
    throw error;
  }
  const prepared = await toWav16k(file.buffer, file.mimetype, file.originalname);
  return prepared;
}

function statusPayload() {
  const brain = sarvam.brainStatus();
  return {
    live: sarvam.isLive(),
    demo: !sarvam.isLive(),
    brain: brain.brain,
    xaiModel: brain.xaiModel,
    models: {
      stt: sarvam.STT_MODEL,
      tts: sarvam.TTS_MODEL,
      speaker: sarvam.TTS_SPEAKER,
      chat: brain.chat,
    },
  };
}

app.get("/api/status", (_req, res) => {
  res.json(statusPayload());
});

// Lightweight check for which conversation brain is configured. Never includes keys.
app.get("/api/health", (_req, res) => {
  res.json(statusPayload());
});

app.get("/api/lessons", (_req, res) => {
  res.json({
    tracks: publicTracks(),
    opener: conversationOpeners[0],
  });
});

app.post("/api/lesson", async (req, res) => {
  const t0 = Date.now();
  try {
    const topic = String(req.body?.topic || "").trim();
    const level = String(req.body?.level || "Intermediate").trim();
    const count = Number(req.body?.count) || 5;
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    if (!topic) {
      return res.status(400).json({ error: "Please enter a topic for the lesson." });
    }
    const result = await sarvam.generateLesson({ topic, level, count, history });
    res.json({
      demo: !sarvam.isLive(),
      lesson: result.lesson,
      brain: result.brain,
      source: result.source,
      timings: {
        chatMs: result.chatMs || 0,
        totalMs: Date.now() - t0,
      },
    });
  } catch (error) {
    sendError(res, error, 502);
  }
});

app.post("/api/tts", async (req, res) => {
  const t0 = Date.now();
  try {
    const text = String(req.body?.text || "").trim();
    const gurmukhi = String(req.body?.gurmukhi || "").trim();
    const rawPace = req.body?.pace;
    const pace = rawPace === "slow" ? "slow" : rawPace === undefined || rawPace === "normal" ? "normal" : sarvam.resolvePace(rawPace);
    const languageCode = req.body?.languageCode === "en-IN" ? "en-IN" : "pa-IN";
    const codec = req.body?.codec === "wav" ? "wav" : "mp3";
    if (!text && !gurmukhi) {
      return res.status(400).json({ error: "Nothing to speak." });
    }
    if (!sarvam.isLive()) {
      return res.json({ demo: true, pace, text: text || gurmukhi, ttsMs: 0 });
    }
    const spoken = languageCode === "pa-IN" && gurmukhi ? gurmukhi : text;
    const audio = await sarvam.synthesize({ text: spoken, languageCode, pace, codec });
    res.json({ demo: false, ...audio, ttsMs: Date.now() - t0 });
  } catch (error) {
    sendError(res, error, 502);
  }
});

app.post("/api/evaluate", upload.single("audio"), async (req, res) => {
  let prepared = null;
  try {
    const trackId = String(req.body?.trackId || "");
    const itemId = String(req.body?.itemId || "");
    const item = getItem(trackId, itemId);
    if (!item) return res.status(400).json({ error: "Unknown practice sentence." });

    const typed = String(req.body?.transcript || "").trim();
    if (!sarvam.isLive()) {
      if (!typed) {
        return res.status(400).json({
          error: "Demo mode could not turn that recording into words. Type what you said, or add SARVAM_API_KEY for live listening.",
        });
      }
      return res.json({ demo: true, ...localEvaluate({ heard: typed, item }) });
    }

    let heardRoman = typed;
    let heardGurmukhi = "";
    if (req.file) {
      prepared = await speechFromUpload(req.file);
      const heard = await sarvam.transcribePunjabi(prepared.outputPath);
      heardRoman = heard.roman || heard.gurmukhi;
      heardGurmukhi = heard.gurmukhi;
    }
    if (!heardRoman && !heardGurmukhi) {
      return res.status(400).json({ error: "I could not hear a sentence. Try again a little closer to the mic." });
    }
    const result = await sarvam.evaluateAttempt({ item, heardRoman, heardGurmukhi });
    res.json({ demo: false, converted: prepared ? prepared.converted : null, ...result });
  } catch (error) {
    sendError(res, error, 502);
  } finally {
    if (prepared) await cleanup(prepared.dir);
  }
});

app.post("/api/converse", upload.single("audio"), async (req, res) => {
  const t0 = Date.now();
  let sttMs = 0;
  let ttsMs = 0;
  let prepared = null;
  try {
    let history = [];
    const rawHistory = req.body?.history;
    if (Array.isArray(rawHistory)) {
      history = rawHistory;
    } else if (typeof rawHistory === "string" && rawHistory.trim()) {
      try {
        const parsedHistory = JSON.parse(rawHistory);
        if (Array.isArray(parsedHistory)) history = parsedHistory;
      } catch {
        history = [];
      }
    }
    const typed = String(req.body?.transcript || "").trim();
    let heardRoman = typed;
    let heardGurmukhi = "";

    if (sarvam.isLive() && req.file) {
      const sttStart = Date.now();
      prepared = await speechFromUpload(req.file);
      const heard = await sarvam.transcribeFreeTalk(prepared.outputPath);
      heardRoman = heard.roman || heard.gurmukhi;
      heardGurmukhi = heard.gurmukhi;
      sttMs = Date.now() - sttStart;
    } else if (!sarvam.isLive() && !typed) {
      heardRoman = "";
    }

    let targetPhrase = req.body?.targetPhrase;
    if (typeof targetPhrase === "string" && targetPhrase.trim().startsWith("{")) {
      try {
        targetPhrase = JSON.parse(targetPhrase);
      } catch {
        // Keep raw string
      }
    }

    const deferAudio =
      req.body?.deferAudio === true ||
      req.body?.deferAudio === "true" ||
      req.body?.deferAudio === "1";

    const forceLesson =
      req.body?.forceLesson === true ||
      req.body?.forceLesson === "true" ||
      req.body?.forceLesson === "1";

    const reply = await sarvam.converse({ heardRoman, heardGurmukhi, history, targetPhrase, forceLesson });
    const chatMs = typeof reply.chatMs === "number" ? reply.chatMs : 0;
    const pace = sarvam.resolvePace(req.body?.pace);

    // When deferAudio is true, return the text/lesson JSON immediately so the client
    // can display the reply right away and stream/fetch MP3 TTS in parallel.
    let audio = {};
    if (sarvam.isLive() && !deferAudio) {
      const ttsStart = Date.now();
      try {
        const spoken = String(reply.ttsText || reply.spokenText || reply.replyRoman || "").trim();
        if (spoken) {
          const made = await sarvam.synthesize({
            text: spoken,
            languageCode: reply.ttsLanguage === "en-IN" ? "en-IN" : "pa-IN",
            pace,
            codec: "mp3",
          });
          audio = {
            audioBase64: made.audioBase64,
            audioMime: made.mimeType || "audio/mpeg",
            mimeType: made.mimeType || "audio/mpeg",
            audioPace: made.pace || pace,
          };
        }
      } catch (ttsError) {
        console.warn("Converse TTS failed; returning text reply only:", ttsError.message);
      }
      ttsMs = Date.now() - ttsStart;
    }

    const totalMs = Date.now() - t0;
    res.json({
      demo: !sarvam.isLive(),
      ...reply,
      ...audio,
      audioDeferred: Boolean(deferAudio),
      timings: { sttMs, chatMs, ttsMs, totalMs },
    });
  } catch (error) {
    sendError(res, error, 502);
  } finally {
    if (prepared) await cleanup(prepared.dir);
  }
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const port = Number(process.env.PORT) || 3000;

if (require.main === module) {
  app.listen(port, "0.0.0.0", () => {
    const mode = sarvam.isLive() ? "live Sarvam" : "demo";
    console.log(`Sartaj Punjabi Tutor listening on http://127.0.0.1:${port} (${mode} mode)`);
  });
}

module.exports = app;
