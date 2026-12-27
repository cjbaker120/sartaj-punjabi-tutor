"use strict";

const fs = require("fs");
const { SarvamAIClient } = require("sarvamai");
const { parseCoachJson, sanitizeCoach, localEvaluate } = require("./evaluate");

const STT_MODEL = "saaras:v4";
const TTS_MODEL = "bulbul:v3";
const TTS_SPEAKER = "mani";
const CHAT_MODEL = "sarvam-105b-conversations";

const ttsCache = new Map();
const TTS_CACHE_LIMIT = 80;

function apiKey() {
  return String(process.env.SARVAM_API_KEY || "").trim();
}

function isLive() {
  return Boolean(apiKey());
}

function client() {
  return new SarvamAIClient({ apiSubscriptionKey: apiKey() });
}

function cacheKey(text, pace, language) {
  return `${language}|${pace}|${text}`;
}

function remember(key, value) {
  ttsCache.set(key, value);
  if (ttsCache.size > TTS_CACHE_LIMIT) {
    const first = ttsCache.keys().next().value;
    ttsCache.delete(first);
  }
}

async function transcribeFile(filePath, mode) {
  const response = await client().speechToText.transcribe({
    file: fs.createReadStream(filePath),
    model: STT_MODEL,
    mode,
    language_code: "pa-IN",
  });
  return {
    transcript: String(response.transcript || "").trim(),
    languageCode: response.language_code || null,
    requestId: response.request_id || null,
  };
}

async function transcribePunjabi(filePath) {
  const [native, roman] = await Promise.all([
    transcribeFile(filePath, "transcribe"),
    transcribeFile(filePath, "translit"),
  ]);
  return {
    gurmukhi: native.transcript,
    roman: roman.transcript || native.transcript,
    languageCode: native.languageCode || roman.languageCode,
  };
}

// Track 4 free conversation: Clayton may speak English, Punjabi, or a mix.
// language_code "unknown" lets saaras:v4 auto-detect; "codemix" keeps English words in
// English and Punjabi words in Gurmukhi. A parallel "translit" pass gives roman text.
async function transcribeFreeTalk(filePath) {
  const request = (mode) =>
    client().speechToText.transcribe({
      file: fs.createReadStream(filePath),
      model: STT_MODEL,
      mode,
      language_code: "unknown",
    });

  let mixed = null;
  let mixedError = null;
  const [mixedResult, romanResult] = await Promise.allSettled([request("codemix"), request("translit")]);
  if (mixedResult.status === "fulfilled") mixed = mixedResult.value;
  else mixedError = mixedResult.reason;
  const roman = romanResult.status === "fulfilled" ? romanResult.value : null;

  if (!mixed && !roman) {
    // Both failed: retry once with translit so a codemix-specific failure still recovers.
    try {
      const retry = await request("translit");
      const text = String(retry.transcript || "").trim();
      return { roman: text, gurmukhi: "", languageCode: retry.language_code || null };
    } catch {
      throw mixedError || romanResult.reason;
    }
  }

  const mixedText = String(mixed?.transcript || "").trim();
  const romanText = String(roman?.transcript || "").trim();
  const hasIndic = /[\u0A00-\u0A7F\u0900-\u097F]/.test(mixedText);
  return {
    roman: romanText || mixedText,
    gurmukhi: hasIndic ? mixedText : romanText ? "" : mixedText,
    languageCode: mixed?.language_code || roman?.language_code || null,
  };
}

async function synthesize({ text, languageCode, pace }) {
  const spoken = String(text || "").trim();
  if (!spoken) {
    const error = new Error("Nothing to speak.");
    error.status = 400;
    throw error;
  }
  const language = languageCode || "pa-IN";
  const speed = pace === "slow" ? 0.7 : 1;
  const key = cacheKey(spoken, speed, language);
  if (ttsCache.has(key)) return ttsCache.get(key);

  const response = await client().textToSpeech.convert({
    text: spoken.slice(0, 2400),
    language_code: language,
    model: TTS_MODEL,
    speaker: TTS_SPEAKER,
    pace: speed,
    speech_sample_rate: 22050,
    enable_preprocessing: true,
  });
  const audio = response?.audios?.[0];
  if (!audio) {
    const error = new Error("Sarvam did not return audio.");
    error.status = 502;
    throw error;
  }
  const result = { audioBase64: audio, mimeType: "audio/wav", pace: speed, speaker: TTS_SPEAKER };
  remember(key, result);
  return result;
}

function coachSystemPrompt() {
  return [
    "You are Sartaj, a warm, encouraging, direct male Punjabi tutor.",
    "The learner is Clayton, an advanced-beginner to intermediate speaker. He is male, so his own verbs take masculine endings.",
    "He practices so he can speak naturally with his wife Gagan.",
    "Judge the spoken attempt against the target sentence. Roman spelling can vary; accept close romanizations if the words, gender, tense, and postpositions are right.",
    "Return ONLY JSON with keys:",
    "heardRoman (plain roman Punjabi, no diacritics),",
    "heardGurmukhi,",
    "verdict (spot_on, almost, or tweak),",
    "score (0-100),",
    "whatWasRight (one short English sentence),",
    "corrections (array of 1-3 short English notes about word order SOV, verb gender or tense endings, postpositions, or pronunciation),",
    "spokenCoaching (one or two short English sentences Sartaj can say aloud).",
    "Be specific and kind. Do not invent a transcript that was not spoken.",
  ].join(" ");
}

async function evaluateAttempt({ item, heardRoman, heardGurmukhi }) {
  if (!isLive()) {
    return localEvaluate({ heard: heardRoman, item });
  }
  try {
    const response = await client().chat.completions({
      model: CHAT_MODEL,
      temperature: 0.2,
      max_tokens: 500,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: coachSystemPrompt() },
        {
          role: "user",
          content: JSON.stringify({
            english: item.english,
            targetRoman: item.roman,
            targetGurmukhi: item.gurmukhi,
            focus: item.focus,
            hint: item.hint,
            heardRoman,
            heardGurmukhi,
          }),
        },
      ],
    });
    const content = response?.choices?.[0]?.message?.content || "";
    const parsed = parseCoachJson(content);
    if (!parsed) return localEvaluate({ heard: heardRoman, item });
    const coach = sanitizeCoach(parsed, item, heardRoman);
    if (!coach.heardRoman) coach.heardRoman = heardRoman;
    if (!coach.heardGurmukhi) coach.heardGurmukhi = heardGurmukhi || "";
    return coach;
  } catch (error) {
    const fallback = localEvaluate({ heard: heardRoman, item });
    fallback.coachWarning = "Live coaching was unavailable, so this score uses the local checker.";
    fallback.coachError = error.message;
    return fallback;
  }
}

function conversationSystemPrompt() {
  return [
    "You are Sartaj, a warm, natural conversation partner and Punjabi tutor chatting casually with Clayton, a friend.",
    "Clayton is a male speaker who is learning Punjabi so he can talk naturally with his wife Gagan.",
    "Clayton may speak English, Punjabi, or a mix of both. Understand all of them.",
    "Match his language: if he speaks English or asks a question in English, reply naturally in English, and sprinkle in helpful Punjabi phrases (with roman spelling) if he asks how to say something.",
    "Answering an English question in English means writing the reply in actual English words (for example: You can say 'main thakk gaya haan'), not in roman Punjabi.",
    "If he speaks Punjabi, reply naturally in Punjabi. If he mixes English and Punjabi, reply naturally matching his mix.",
    "replyLanguage describes the language your reply is written in, not the language Clayton used: use en-IN only when the reply text itself is mainly English words, and pa-IN when the reply text is mainly Punjabi.",
    "Reply directly and naturally to whatever Clayton actually says, in one or two short everyday sentences, and keep the conversation flowing naturally like a real friend.",
    "Do not quiz him, do not force a lesson prompt, do not demand full sentences, and do not lecture him every turn.",
    "Short answers, fragments, or a mix of Punjabi and English are fine; just respond to what he meant.",
    "You may ask a casual follow-up only when it fits naturally, the way a friend would.",
    "For coachingEnglish, give the short English meaning of your reply (if your reply is already English, a brief plain restatement or note is fine), plus at most one tiny gentle tip ONLY if Clayton made a clear mistake in his Punjabi (for example verb gender or tense).",
    "If his Punjabi was fine, or he spoke English, coachingEnglish is just the English meaning of your reply.",
    "Return ONLY JSON with keys:",
    "replyRoman (your reply written in plain roman letters, whether English, roman Punjabi, or mixed; no diacritics),",
    "replyGurmukhi (your reply in Gurmukhi when it is mainly Punjabi; for a mainly English reply, the same English text in Latin letters),",
    "coachingEnglish,",
    "heardRoman (plain roman version of what Clayton said, keeping English words as English),",
    "replyLanguage (\"en-IN\" when your reply is mainly English, or \"pa-IN\" when your reply is mainly Punjabi).",
  ].join(" ");
}

function normalizeReplyLanguage(value, replyRoman, replyGurmukhi) {
  const raw = String(value || "").trim().toLowerCase();
  if (raw.startsWith("en")) return "en-IN";
  if (raw.startsWith("pa")) return "pa-IN";
  if (/[\u0A00-\u0A7F]/.test(String(replyGurmukhi || ""))) return "pa-IN";
  return "pa-IN";
}

function demoConversation(heardRoman) {
  const heard = String(heardRoman || "").trim();
  const lower = heard.toLowerCase();
  let replyRoman = "theek hai. hun dasso, aaj tusi ki karoge?";
  let replyGurmukhi = "ਠੀਕ ਹੈ। ਹੁਣ ਦੱਸੋ, ਅੱਜ ਤੁਸੀਂ ਕੀ ਕਰੋਗੇ?";
  let coachingEnglish = "Good try. Answer in a full sentence, and keep the verb at the end.";

  if (!heard) {
    replyRoman = "main sun nahi sakya. fer ton bolo.";
    replyGurmukhi = "ਮੈਂ ਸੁਣ ਨਹੀਂ ਸਕਿਆ। ਫੇਰ ਤੋਂ ਬੋਲੋ।";
    coachingEnglish = "I did not catch that. Say one short sentence and try again.";
  } else if (/(sat sri|akaal|hello|hi)\b/.test(lower)) {
    replyRoman = "sat sri akaal. tusi theek ho?";
    replyGurmukhi = "ਸਤ ਸ੍ਰੀ ਅਕਾਲ। ਤੁਸੀਂ ਠੀਕ ਹੋ?";
    coachingEnglish = "Nice greeting. Answer with haan, main theek haan, and ask back if you like.";
  } else if (/(khana|roti|chai|bhukh)/.test(lower)) {
    replyRoman = "changaa. gagan layi ki banaoge?";
    replyGurmukhi = "ਚੰਗਾ। ਗਗਨ ਲਈ ਕੀ ਬਣਾਓਗੇ?";
    coachingEnglish = "Food words landed. Put the verb at the end: main ... banaavanga.";
  } else if (/(gagan|wife)/.test(lower)) {
    replyRoman = "bahut vadhiya. gagan noon ki kahoge?";
    replyGurmukhi = "ਬਹੁਤ ਵਧੀਆ। ਗਗਨ ਨੂੰ ਕੀ ਕਹੋਗੇ?";
    coachingEnglish = "When you talk about Gagan, use feminine verb endings for her actions.";
  }

  return {
    replyRoman,
    replyGurmukhi,
    coachingEnglish,
    heardRoman: heard,
    replyLanguage: "pa-IN",
    source: "demo",
  };
}

async function converse({ heardRoman, heardGurmukhi, history }) {
  if (!isLive()) return demoConversation(heardRoman);

  const messages = [{ role: "system", content: conversationSystemPrompt() }];
  const recent = Array.isArray(history) ? history.slice(-8) : [];
  for (const turn of recent) {
    if (turn?.role === "user" || turn?.role === "assistant") {
      messages.push({ role: turn.role, content: String(turn.content || "").slice(0, 500) });
    }
  }
  messages.push({
    role: "user",
    content: JSON.stringify({
      heardRoman,
      heardGurmukhi,
      instruction: "Respond naturally as Sartaj, a friendly conversation partner, to this latest spoken turn.",
    }),
  });

  try {
    const response = await client().chat.completions({
      model: CHAT_MODEL,
      temperature: 0.5,
      max_tokens: 450,
      response_format: { type: "json_object" },
      messages,
    });
    const parsed = parseCoachJson(response?.choices?.[0]?.message?.content || "");
    if (!parsed?.replyRoman) {
      const error = new Error("Sartaj could not understand the reply from Sarvam. Tap the mic and try again.");
      error.status = 502;
      throw error;
    }
    const replyRoman = String(parsed.replyRoman).trim();
    const replyGurmukhi = String(parsed.replyGurmukhi || "").trim();
    return {
      replyRoman,
      replyGurmukhi,
      coachingEnglish: String(parsed.coachingEnglish || "").trim(),
      heardRoman: String(parsed.heardRoman || heardRoman || "").trim(),
      heardGurmukhi: heardGurmukhi || "",
      replyLanguage: normalizeReplyLanguage(parsed.replyLanguage, replyRoman, replyGurmukhi),
      source: "sarvam",
    };
  } catch (error) {
    // Live mode: surface the real error instead of silently using a scripted practice reply.
    throw error;
  }
}

module.exports = {
  STT_MODEL,
  TTS_MODEL,
  TTS_SPEAKER,
  CHAT_MODEL,
  isLive,
  transcribePunjabi,
  transcribeFreeTalk,
  synthesize,
  evaluateAttempt,
  converse,
  demoConversation,
};
