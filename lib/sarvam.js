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
    "You are Sartaj, a warm, encouraging, direct male Punjabi tutor speaking with Clayton.",
    "Clayton is male and is learning to speak naturally with his wife Gagan.",
    "Reply in simple natural Punjabi, then add brief English coaching.",
    "Keep the Punjabi reply to one or two short sentences so he can answer.",
    "Ask one follow-up question in Punjabi.",
    "Return ONLY JSON with keys:",
    "replyRoman (plain roman Punjabi, no diacritics),",
    "replyGurmukhi,",
    "coachingEnglish (one or two short sentences: what worked, one fix if needed),",
    "heardRoman (plain roman version of what Clayton said).",
  ].join(" ");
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
      instruction: "Respond as Sartaj to this latest spoken turn.",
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
    if (!parsed?.replyRoman) return demoConversation(heardRoman);
    return {
      replyRoman: String(parsed.replyRoman).trim(),
      replyGurmukhi: String(parsed.replyGurmukhi || "").trim(),
      coachingEnglish: String(parsed.coachingEnglish || "Keep going. Answer in a full sentence.").trim(),
      heardRoman: String(parsed.heardRoman || heardRoman || "").trim(),
      heardGurmukhi: heardGurmukhi || "",
      source: "sarvam",
    };
  } catch (error) {
    const fallback = demoConversation(heardRoman);
    fallback.coachWarning = "Live conversation was unavailable, so Sartaj used a practice reply.";
    fallback.coachError = error.message;
    return fallback;
  }
}

module.exports = {
  STT_MODEL,
  TTS_MODEL,
  TTS_SPEAKER,
  CHAT_MODEL,
  isLive,
  transcribePunjabi,
  synthesize,
  evaluateAttempt,
  converse,
  demoConversation,
};
