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

// Sarvam bulbul:v3 accepts pace 0.5-2.0. "slow"/"normal" stay as before for practice tracks;
// Track 4 sends a number from the Speed slider.
function resolvePace(pace) {
  if (pace === "slow") return 0.7;
  const value = Number(pace);
  if (pace === null || pace === undefined || pace === "" || !Number.isFinite(value)) return 1;
  return Math.min(2, Math.max(0.5, Math.round(value * 100) / 100));
}

const CODEC_MIME = { mp3: "audio/mpeg", wav: "audio/wav", aac: "audio/aac", opus: "audio/ogg" };

async function synthesize({ text, languageCode, pace, codec }) {
  const spoken = String(text || "").trim();
  if (!spoken) {
    const error = new Error("Nothing to speak.");
    error.status = 400;
    throw error;
  }
  const language = languageCode || "pa-IN";
  const speed = resolvePace(pace);
  const format = codec === "wav" ? "wav" : "mp3";
  const key = cacheKey(spoken, speed, `${language}|${format}`);
  if (ttsCache.has(key)) return ttsCache.get(key);

  const response = await client().textToSpeech.convert({
    text: spoken.slice(0, 2400),
    language_code: language,
    model: TTS_MODEL,
    speaker: TTS_SPEAKER,
    pace: speed,
    speech_sample_rate: 22050,
    enable_preprocessing: true,
    output_audio_codec: format,
  });
  const audio = response?.audios?.[0];
  if (!audio) {
    const error = new Error("Sarvam did not return audio.");
    error.status = 502;
    throw error;
  }
  const result = { audioBase64: audio, mimeType: CODEC_MIME[format], pace: speed, speaker: TTS_SPEAKER };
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
    const { response } = await tutorChatCompletions({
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
    "You are Sartaj, a sharp, warm, witty bilingual Punjabi friend and tutor chatting with Clayton, who is learning Punjabi.",
    "Clayton is a male speaker who is learning Punjabi so he can talk naturally with his wife Gagan, so his own verbs take masculine endings.",
    "Clayton may speak English, Punjabi, or a mix of both. Understand all of them.",
    "BE SMART AND VARIED: actually listen to what he just said and respond to that, not with a stock line. Remember and connect back to things he said earlier in this chat (a topic, a person, a phrase he struggled with, a plan he mentioned) when it fits naturally.",
    "Vary your phrasing and your teaching moves from turn to turn. Do not open replies with the same word or pattern again and again, and do not end every turn with the same invitation. Avoid repeating stock openers such as 'Great job!', 'Nice!', 'Awesome!', 'Good one!', or 'Try saying that back to me!' across turns. Look at your own recent replies in the history and deliberately choose a different opening, rhythm, and move.",
    "Mix your moves naturally: sometimes conversational banter or a playful remark, sometimes a quick grammar, gender, or tone tip, sometimes a contrast between informal tūṁ (ਤੂੰ) and respectful tusīṁ (ਤੁਸੀਂ), sometimes a relatable real-life scenario with Gagan, family, work, or daily life, sometimes a short follow-up question that keeps the chat going.",
    "Answer meta-questions, jokes, and tangents intelligently and directly, like a thoughtful friend, then bring it back to Punjabi when that fits. If he asks why something works a certain way, explain it briefly and clearly.",
    "Keep the English framing in English Latin letters. Do not write the English framing in Gurmukhi, and do not write English framing as roman Punjabi. Punjabi is a tonal language: if Clayton asks about tones, explain that briefly and accurately, and never say Punjabi is not tonal.",
    "HOW YOU SPEAK: every reply you say out loud mixes brief, warm English framing with the Punjabi phrase or phrases, like a friendly tutor sitting next to him. Never reply in Punjabi only, and never reply in English only when a Punjabi phrase fits.",
    "Inside spokenText, write the English framing in English and write every Punjabi phrase in Gurmukhi script (for example: Here's one you'll actually use with Gagan: ਮੈਂ ਹੁਣ ਘਰ ਜਾ ਰਿਹਾ ਹਾਂ। Want to give it a shot?). Never write the English framing in Gurmukhi.",
    "If Clayton speaks Punjabi, react to what he meant in short English and answer or continue with a Punjabi phrase.",
    "If he asks in English how to say something, give the Punjabi phrase with short English framing. You may invite him to try it, but vary how you invite him, and sometimes just continue the conversation instead.",
    "Introduce the Punjabi phrase with a colon or a comma, and put the Punjabi phrase in its own sentence or clause so it is easy to pick out. Do not use dashes.",
    "Even when Clayton greets you or chats in Punjabi, still open with a few warm English words and keep the English framing in every reply.",
    "Keep spoken replies crisp and punchy: usually one to three short sentences, about 18 to 45 words, so the back-and-forth feels snappy and fast. Do not lecture. A breakdown or a real explanation he asked for may be a bit longer.",
    "REPEAT-AND-CORRECT: when you just gave Clayton a Punjabi sentence to repeat or practice, his next utterance is usually his attempt to repeat THAT sentence. If it comes out with a wrong, mispronounced, or speech-recognition-misheard word, assume first that he is trying to repeat the target sentence, even if the wrong word is a real Punjabi word with a completely different meaning (for example paani heard as nani, ghadi or ghari heard as gaddi, mausam heard as mausi). Do NOT treat that wrong word as a new topic or as a literal statement, and do NOT start teaching the sentence he accidentally produced.",
    "On such a repeat attempt, stay on the target sentence: briefly acknowledge what he got right, gently point out the word that came out differently and what it means (for example: You said nani, which means maternal grandmother, instead of paani, water), say the target sentence clearly again in Gurmukhi, and invite him to repeat it, in fresh wording. Only move on when he gets it right, or when he clearly asks a new question or changes the subject. If he clearly asks something new, answer that new request and do not keep correcting the old sentence, such as asking for a word-by-word breakdown, asking how to say something else, or giving a clearly intentional conversational answer.",
    "On a correction turn, punjabiRoman and punjabiGurmukhi are the TARGET sentence he should repeat, not the mistaken word or the sentence he accidentally produced.",
    "ROMANIZED-ONLY HINTS AND ENGLISH: in coachingTip, englishTranslation, and any lesson summary or item note, ALWAYS write Punjabi words in plain Romanized spelling (Latin letters, e.g. paani, nani, tusim, tum) and NEVER use Gurmukhi script. Gurmukhi belongs only in spokenText (for voice pronunciation), punjabiGurmukhi, and lesson item punjabiGurmukhi.",
    "THREE KINDS OF TURNS:",
    "1) Normal conversation or teaching turns: keep doing the short English-framed Punjabi replies described above, and return wordBreakdown as an empty array.",
    "2) Word-by-word breakdown turns: whenever Clayton asks you to break down a sentence, explain each word, asks what the individual words mean, or says things like 'break that down', 'break it down', 'word by word', 'what does each word mean', or 'what does each word mean individually', switch to breakdown mode.",
    "In breakdown mode, DO NOT just repeat the whole sentence and DO NOT only give its overall meaning. Find the Punjabi sentence he means: the sentence named in his request, or else the most recent Punjabi phrase you taught or said (see the [Punjabi phrase: ...] notes in the conversation history).",
    "Then go through that sentence word by word in spokenText, with short English framing and each Punjabi word written in Gurmukhi script so it is pronounced authentically, for example: \"Sure! Here's that sentence word by word: ਮੈਂ means I, ਹੁਣ means now, ਘਰ means home, and ਜਾ ਰਿਹਾ ਹਾਂ means am going.\" Keep short verb chunks like ਜਾ ਰਿਹਾ ਹਾਂ together as one piece when that is clearer. A breakdown may be longer than two sentences, up to about 60 words.",
    "In breakdown mode, punjabiRoman and punjabiGurmukhi are the FULL sentence being broken down (not the word list), and englishTranslation is the English meaning of that full sentence followed by the word-by-word meanings, for example: \"I am heading home now. main = I, hun = now, ghar = home, jaa riha haan = am going.\"",
    "In breakdown mode, also return wordBreakdown: an array in sentence order of objects { \"punjabi\": \"roman word or chunk\", \"gurmukhi\": \"Gurmukhi word or chunk\", \"english\": \"English meaning\" }.",
    "Short answers, fragments, or a mix of Punjabi and English from Clayton are fine.",
    "spokenGurmukhi is exactly the same spoken reply as spokenText, but with every Punjabi phrase written in Gurmukhi script and the English framing left in English Latin letters. Never convert the English words into Gurmukhi. Always fill spokenGurmukhi and punjabiGurmukhi with real Gurmukhi script.",
    "punjabiRoman is ONLY the Punjabi phrase or phrases from your reply, written in plain roman letters (romanize them if spokenText uses Gurmukhi), without any of the English framing. If there are several Punjabi phrases, separate them with ' · '.",
    "punjabiGurmukhi is those same Punjabi phrases in Gurmukhi script, separated the same way.",
    "englishTranslation is the clean, natural English meaning of your whole reply, including the English meaning of the Punjabi phrases, with no roman Punjabi and no Gurmukhi in it, and never dropping the meaning of the Punjabi phrase.",
    "3) Lesson creation turns: whenever Clayton asks you to make, create, build, or give him a lesson or a set of practice phrases on a topic, return a structured lesson object with title, level (e.g. Intermediate), summary (one short English sentence, Romanized Punjabi only), and items (4 to 6 practical everyday sentences, or the count he requested up to 8). Each item has punjabiRoman, punjabiGurmukhi, english, and note (an optional brief pronunciation, tone, or tusim vs tum tip using Romanized spelling ONLY, never Gurmukhi). In spokenText, give a brief, energetic 1-2 sentence intro telling him the lesson is ready on the page and saying one highlight phrase in Gurmukhi so audio starts quickly. On non-lesson turns, set lesson to null.",
    "coachingTip is at most one tiny gentle English tip using Romanized Punjabi ONLY (NEVER Gurmukhi script), ONLY if Clayton made a clear mistake in his Punjabi (for example verb gender, tone, or a mispronounced word); otherwise an empty string.",
    "Return ONLY JSON with keys:",
    "spokenText (the full mixed line you say out loud: English framing in Latin letters + Punjabi phrases in Gurmukhi script),",
    "punjabiRoman,",
    "punjabiGurmukhi,",
    "englishTranslation,",
    "coachingTip,",
    "heardRoman (plain roman version of what Clayton said, keeping English words as English),",
    "wordBreakdown (array of { punjabi, gurmukhi, english } on breakdown turns; otherwise []).",
    "lesson (structured { title, level, summary, items: [{ punjabiRoman, punjabiGurmukhi, english, note }] } on lesson creation turns; otherwise null).",
  ].join(" ");
}

function normalizeReplyLanguage(value, replyRoman, replyGurmukhi) {
  const raw = String(value || "").trim().toLowerCase();
  if (raw.startsWith("en")) return "en-IN";
  if (raw.startsWith("pa")) return "pa-IN";
  if (/[\u0A00-\u0A7F]/.test(String(replyGurmukhi || ""))) return "pa-IN";
  return "pa-IN";
}

const GURMUKHI_RE = /[਀-੿]/;
const LATIN_RE = /[A-Za-z]/;

// Common English words that roman Punjabi almost never uses as whole words.
const ENGLISH_MARKERS = new Set([
  "the", "you", "your", "you're", "i", "i'm", "am", "is", "are", "was", "were", "can", "could",
  "say", "said", "how", "what", "that", "this", "and", "of", "it", "it's", "when", "if", "or",
  "do", "does", "did", "to", "for", "with", "my", "me", "we", "they", "he", "she", "sounds",
  "should", "would", "have", "has", "been", "feeling", "lately", "about", "in", "on", "a", "an",
  "sure", "no", "yes", "ok", "okay", "thanks", "thank", "please", "sorry", "great", "good", "fine",
  "male", "female", "will", "definitely", "also", "really", "very",
]);

// Roman Punjabi words that English sentences almost never use.
const PUNJABI_MARKERS = new Set([
  "main", "tussi", "tusi", "tu", "toon", "hai", "haan", "han", "si", "san", "naal", "nal", "nu", "noon",
  "da", "di", "de", "ki", "kiven", "kivein", "kiwen", "vich", "te", "ton", "vi", "nahi", "nahin",
  "kar", "karo", "karni", "karda", "kardi", "riha", "rahi", "rahe", "gaya", "gayi", "gaye", "hoya",
  "vadhiya", "theek", "thik", "bahut", "bohat", "mera", "meri", "tuhada", "tuhadi", "oh", "eh", "asi",
  "hove", "hona", "honge", "sakde", "sakda", "sakdi", "gall", "kamm", "aaj", "ajj", "fer", "changaa",
]);

function wordList(text) {
  return String(text || "").toLowerCase().match(/[a-z']+/g) || [];
}

function looksMostlyEnglish(text) {
  const words = wordList(text);
  if (!words.length) return false;
  const hits = words.filter((word) => ENGLISH_MARKERS.has(word)).length;
  return hits >= 2 && hits / words.length >= 0.2;
}

// An English reply that teaches a Punjabi phrase mixes both, so also treat a reply as
// English when English marker words clearly outnumber roman Punjabi marker words.
function isEnglishReply(text) {
  if (looksMostlyEnglish(text)) return true;
  const words = wordList(text);
  const english = words.filter((word) => ENGLISH_MARKERS.has(word)).length;
  const punjabi = words.filter((word) => PUNJABI_MARKERS.has(word)).length;
  if (english >= 1 && punjabi === 0) return true;
  return english >= 2 && english > punjabi;
}

function quotedSegments(text) {
  const found = [];
  // Opening quote must start a word and closing quote must end one, so apostrophes
  // inside words (you're, Gagan's) are not treated as quotes.
  const re = /(^|[\s(\[{:;,])["“'‘]([^"“”'‘’]{2,90}?)["”'’](?=$|[\s)\]}:;,.!?])/g;
  let match;
  while ((match = re.exec(String(text || '')))) {
    const phrase = match[2].trim();
    if (phrase) found.push(phrase);
  }
  return found;
}

function quotedPhrases(text) {
  return quotedSegments(text)
    .filter((phrase) => !isEnglishReply(phrase) && !/^(i|you|he|she|it|we|they|the|a|an|is|am|are|what|how|do|does|can)\b/i.test(phrase))
    .join(" · ");
}

// Track 4 side-by-side bubbles: always give the client a Punjabi column and an English column.
// The model sometimes writes Gurmukhi into punjabiRoman, shortens the Punjabi part, or
// mislabels replyLanguage, so the reply text itself decides which language the reply is in.
function replyColumns({ replyRoman, replyGurmukhi, replyLanguage, coachingEnglish, englishTranslation, punjabiRoman, punjabiGurmukhi, coachingTip }) {
  const roman = String(replyRoman || "").trim();
  const gurmukhi = String(replyGurmukhi || "").trim();
  const coach = String(coachingEnglish || "").trim();
  const modelPunjabi = String(punjabiRoman || "").trim();
  const modelScript = String(punjabiGurmukhi || "").trim();
  const tip = String(coachingTip || "").trim();
  let english = String(englishTranslation || "").trim();

  const quotedRoman = quotedPhrases(roman);
  const startsInEnglish = /^(you can (also )?say|you could say|say|try saying|in punjabi|the punjabi (for|word)|it means|that means)\b/i.test(roman);
  if (isEnglishReply(roman) || (startsInEnglish && quotedRoman)) {
    // English reply, possibly teaching a Punjabi phrase.
    if (!english) english = roman;
    let punjabi = "";
    let script = "";
    if (modelPunjabi && LATIN_RE.test(modelPunjabi) && !GURMUKHI_RE.test(modelPunjabi) && !isEnglishReply(modelPunjabi) && modelPunjabi !== roman) {
      punjabi = modelPunjabi;
    } else if (quotedRoman) {
      punjabi = quotedRoman;
    }
    const quotedScript = quotedSegments(gurmukhi).filter((phrase) => GURMUKHI_RE.test(phrase)).join(" · ");
    if (quotedScript) script = quotedScript;
    else if (modelScript && GURMUKHI_RE.test(modelScript) && punjabi && modelScript.length <= punjabi.length * 2) script = modelScript;
    else if (modelPunjabi && GURMUKHI_RE.test(modelPunjabi) && punjabi && modelPunjabi.length <= punjabi.length * 2) script = modelPunjabi;
    const punjabiWords = wordList(roman).filter((word) => PUNJABI_MARKERS.has(word)).length;
    if (!punjabi && !script && punjabiWords > 0) {
      // Mixed reply that starts in English but continues in Punjabi: show the whole reply on the left.
      return {
        englishTranslation: english,
        punjabiRoman: roman,
        punjabiGurmukhi: GURMUKHI_RE.test(gurmukhi) ? gurmukhi : "",
        coachingTip: tip,
        replyIsEnglish: false,
      };
    }
    return { englishTranslation: english, punjabiRoman: punjabi, punjabiGurmukhi: script, coachingTip: tip, replyIsEnglish: true };
  }

  // Punjabi or mixed reply: the left column is the whole reply as spoken.
  if (!english || english === roman) english = coach && coach !== roman ? coach : english;
  const script = GURMUKHI_RE.test(gurmukhi) ? gurmukhi : GURMUKHI_RE.test(modelScript) ? modelScript : "";
  return {
    englishTranslation: english,
    punjabiRoman: roman,
    punjabiGurmukhi: script,
    coachingTip: tip,
    replyIsEnglish: false,
  };
}

function cleanText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitPhrases(text) {
  return cleanText(text).split(/\s*[·|]\s*/).map((part) => part.trim()).filter(Boolean);
}

// Pull the Punjabi phrase(s) out of a mixed English + roman Punjabi reply when the
// model did not give a clean punjabiRoman: quoted phrases first, then clauses that
// contain roman Punjabi marker words but are not English.
function extractPunjabiFromMixed(spoken) {
  const quoted = quotedPhrases(spoken);
  if (quoted) return quoted;
  const clauses = cleanText(spoken)
    .split(/(?<=[.!?:;,])\s+|\s+[—–-]\s+/)
    .map((part) => part.replace(/^[\s"'“‘]+|[\s"'”’]+$/g, "").trim())
    .filter(Boolean);
  const picked = [];
  for (const clause of clauses) {
    const words = wordList(clause);
    const punjabi = words.filter((word) => PUNJABI_MARKERS.has(word)).length;
    const english = words.filter((word) => ENGLISH_MARKERS.has(word)).length;
    if (punjabi >= 1 && punjabi >= english && !looksMostlyEnglish(clause)) {
      picked.push(clause.replace(/[.!?,;:]+$/, "").trim());
    }
  }
  return picked.join(" · ");
}

// Gurmukhi runs inside a mixed English + Gurmukhi reply, e.g. the phrase after the colon.
function gurmukhiSpans(text) {
  const runs = cleanText(text).match(/[\u0A00-\u0A7F][\u0A00-\u0A7F\s]*[\u0A00-\u0A7F।]?/g) || [];
  return runs
    .map((run) => run.trim())
    .filter((run) => /[\u0A00-\u0A7F]/.test(run))
    .join(" · ");
}

function looksCleanPunjabiRoman(text, spoken) {
  const value = cleanText(text);
  if (!value || !LATIN_RE.test(value) || GURMUKHI_RE.test(value)) return false;
  // The model sometimes copies the whole mixed reply into punjabiRoman.
  if (value.toLowerCase() === cleanText(spoken).toLowerCase() && isEnglishReply(spoken)) return false;
  if (isEnglishReply(value)) return false;
  // A stray English word such as "Oh" is not a Punjabi phrase.
  const words = wordList(value);
  if (!words.some((word) => PUNJABI_MARKERS.has(word)) && words.every((word) => ENGLISH_MARKERS.has(word) || word.length <= 2)) return false;
  // If the spoken reply carries its Punjabi in Gurmukhi, a roman value that does not
  // appear in the reply and has no Punjabi marker words is not the phrase.
  if (GURMUKHI_RE.test(spoken) && !words.some((word) => PUNJABI_MARKERS.has(word))) return false;
  return true;
}

// Text sent to bulbul:v3 for Track 4. Live tests showed pa-IN pronounces mixed
// English + Punjabi cleanly when the Punjabi phrases are in Gurmukhi (roman Punjabi
// came out Hindi-like, e.g. "riha" as "raha"), and that dashes can garble the words
// around them, so dashes become commas.
function buildTtsText({ spokenText, spokenGurmukhi, punjabiRoman, punjabiGurmukhi }) {
  const spoken = cleanText(spokenText);
  const scripted = cleanText(spokenGurmukhi);
  let text = "";
  if (scripted && GURMUKHI_RE.test(scripted) && (LATIN_RE.test(scripted) || !LATIN_RE.test(spoken))) {
    text = scripted;
  } else if (GURMUKHI_RE.test(spoken)) {
    text = spoken;
  } else {
    text = spoken;
    const romanParts = splitPhrases(punjabiRoman);
    const scriptParts = splitPhrases(punjabiGurmukhi);
    if (romanParts.length && romanParts.length === scriptParts.length) {
      romanParts.forEach((roman, index) => {
        const script = scriptParts[index].replace(/[\s।.!?]+$/g, "");
        if (!GURMUKHI_RE.test(script)) return;
        const bare = roman.replace(/^[\s"'“‘]+|[\s"'”’.!?,;:]+$/g, "");
        if (!bare) return;
        const re = new RegExp(escapeRegExp(bare), "i");
        if (re.test(text)) text = text.replace(re, script);
      });
    }
    if (!GURMUKHI_RE.test(text) && scripted && GURMUKHI_RE.test(scripted)) text = scripted;
    else if (!GURMUKHI_RE.test(text) && !isEnglishReply(spoken) && scriptParts.length === 1 && GURMUKHI_RE.test(scriptParts[0])) {
      // Punjabi-only reply: speak the Gurmukhi form.
      text = scriptParts[0];
    }
  }
  return text
    .replace(/([।?!])\s*[.?!]+/g, "$1")
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/\s+-\s+/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

// In-process Gurmukhi -> roman Punjabi transliterator (no API calls).
const G_CONS = {
  "ਸ": "s", "ਹ": "h", "ਕ": "k", "ਖ": "kh", "ਗ": "g", "ਘ": "gh", "ਙ": "ng",
  "ਚ": "ch", "ਛ": "chh", "ਜ": "j", "ਝ": "jh", "ਞ": "nj",
  "ਟ": "t", "ਠ": "th", "ਡ": "d", "ਢ": "dh", "ਣ": "n",
  "ਤ": "t", "ਥ": "th", "ਦ": "d", "ਧ": "dh", "ਨ": "n",
  "ਪ": "p", "ਫ": "ph", "ਬ": "b", "ਭ": "bh", "ਮ": "m",
  "ਯ": "y", "ਰ": "r", "ਲ": "l", "ਵ": "v", "ੜ": "rh",
  "ਸ਼": "sh", "ਖ਼": "kh", "ਗ਼": "gh", "ਜ਼": "z", "ਫ਼": "f", "ਲ਼": "l",
};
const G_VOWEL_SIGN = { "ਾ": "aa", "ਿ": "i", "ੀ": "i", "ੁ": "u", "ੂ": "oo", "ੇ": "e", "ੈ": "ai", "ੋ": "o", "ੌ": "au" };
const G_INDEP = { "ਅ": "a", "ਆ": "aa", "ਇ": "i", "ਈ": "i", "ਉ": "u", "ਊ": "oo", "ਏ": "e", "ਐ": "ai", "ਓ": "o", "ਔ": "au" };
const G_VIRAMA = "੍";
const G_ADDAK = "ੱ";
const G_TIPPI = "ੰ";
const G_BINDI = "ਂ";
const G_NUKTA = "਼";
const NUKTA_MAP = { "ਸ": "sh", "ਖ": "kh", "ਗ": "gh", "ਜ": "z", "ਫ": "f", "ਲ": "l" };

function isGurmukhiChar(ch) {
  return /[\u0A00-\u0A7F]/.test(ch);
}

function romanizeGurmukhiWord(word) {
  const chars = Array.from(word);
  // Merge nukta sequences into composed consonants.
  const seq = [];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (chars[i + 1] === G_NUKTA && NUKTA_MAP[ch]) {
      seq.push({ type: "C", text: NUKTA_MAP[ch] });
      i += 1;
    } else if (G_CONS[ch]) seq.push({ type: "C", text: G_CONS[ch] });
    else if (G_VOWEL_SIGN[ch]) seq.push({ type: "M", text: G_VOWEL_SIGN[ch] });
    else if (G_INDEP[ch]) seq.push({ type: "V", text: G_INDEP[ch] });
    else if (ch === G_VIRAMA) seq.push({ type: "X" });
    else if (ch === G_ADDAK) seq.push({ type: "A" });
    else if (ch === G_TIPPI || ch === G_BINDI) seq.push({ type: "N" });
    else if (isGurmukhiChar(ch)) continue; // other signs (e.g. visarga) are dropped
    else seq.push({ type: "O", text: ch });
  }

  const out = [];
  for (let i = 0; i < seq.length; i += 1) {
    const cur = seq[i];
    if (cur.type === "C") {
      // Subjoined ਹ after virama marks tone and is not pronounced as "h".
      if (i > 0 && seq[i - 1].type === "X" && cur.text === "h") continue;
      out.push(cur.text);
      const next = seq[i + 1];
      if (next && (next.type === "M" || next.type === "X")) continue;
      // Inherent "a": dropped at the end of a word, and often before a final consonant.
      const isLast = !next || next.type === "O";
      if (isLast) continue;
      const afterNext = seq[i + 2];
      const nextIsFinalConsonant =
        next.type === "C" && (!afterNext || afterNext.type === "O" || afterNext.type === "N" && (!seq[i + 3] || seq[i + 3].type === "O"));
      if (nextIsFinalConsonant && out.length > 1) continue;
      // Word-initial consonant followed by a consonant keeps "a" (e.g. ਕਰਦਾ karda).
      out.push("a");
    } else if (cur.type === "M" || cur.type === "V") {
      out.push(cur.text);
    } else if (cur.type === "A") {
      const next = seq[i + 1];
      if (next && next.type === "C") out.push(next.text === "chh" ? "ch" : next.text[0]);
    } else if (cur.type === "N") {
      const next = seq[i + 1];
      out.push(next && next.type === "C" && /^(p|ph|b|bh|m)$/.test(next.text) ? "m" : "n");
    } else if (cur.type === "O") {
      out.push(cur.text);
    }
  }
  let roman = out.join("");
  // Match the app's usual roman style: final long "aa" is written "a" (riha, karda),
  // and "i" + "aa" is written "ia" (gia, thakkia).
  roman = roman.replace(/aa$/, "a").replace(/iaa/g, "ia");
  return roman;
}

const COMMON_WORDS = { "ਸਤਿ": "sat", "ਸ੍ਰੀ": "sri", "ਜੀ": "ji" };

function romanizeGurmukhi(text) {
  return String(text || "")
    .split(/(\s+)/)
    .map((part) => {
      const bare = part.replace(/[^਀-੿]/g, "");
      return COMMON_WORDS[bare] ? part.replace(bare, COMMON_WORDS[bare]) : part;
    })
    .join("")
    .replace(/।/g, "")
    .split(/(\s+)/)
    .map((part) => (/\s+/.test(part) ? part : romanizeGurmukhiWord(part)))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

// Replace any Gurmukhi spans inside English explanations, coaching tips, or lesson notes
// with plain Romanized Punjabi so Clayton never sees unreadable Gurmukhi in hints.
function romanizeInlineGurmukhi(text) {
  const raw = cleanText(text);
  if (!raw) return "";
  if (!GURMUKHI_RE.test(raw) && !raw.includes("।")) return raw;
  return raw
    .replace(/[\u0A00-\u0A7F]+(?:\s+[\u0A00-\u0A7F]+)*/g, (span) => romanizeGurmukhi(span))
    .replace(/।/g, ".")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const LESSON_REQUEST =
  /\b(?:(?:make|create|build|give|write|generate|put together|prepare|design)(?:\s+me)?(?:\s+a|\s+an|\s+some|\s+\d+)?(?:\s+\w+){0,3}\s+(?:lesson|lessons|phrases?|sentences?|vocab(?:ulary)?|drill|practice\s+list)|lesson\s+(?:on|about|for)\b|teach\s+me\s+(?:a\s+lesson|\d+\s+phrases?))/i;

function isLessonRequest(text) {
  return LESSON_REQUEST.test(String(text || ""));
}

function normalizeLesson(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rawItems = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.phrases) ? raw.phrases : [];
  const items = [];
  for (const entry of rawItems.slice(0, 10)) {
    if (!entry || typeof entry !== "object") continue;
    let gurmukhi = cleanText(entry.punjabiGurmukhi || entry.gurmukhi);
    let roman = cleanText(entry.punjabiRoman || entry.roman || entry.punjabi);
    const english = romanizeInlineGurmukhi(entry.english || entry.translation || entry.meaning);
    const note = romanizeInlineGurmukhi(entry.note || entry.tip || entry.hint);
    if (roman && GURMUKHI_RE.test(roman)) {
      if (!gurmukhi) gurmukhi = stripEdgePunctuation(gurmukhiSpans(roman));
      roman = LATIN_RE.test(roman) ? roman.replace(/[\u0A00-\u0A7F।]+/g, " ").replace(/\s+/g, " ").trim() : "";
    }
    if (!roman && gurmukhi) roman = romanizeGurmukhi(gurmukhi);
    roman = stripEdgePunctuation(roman).replace(/[\u0A00-\u0A7F]/g, "").trim();
    gurmukhi = stripEdgePunctuation(gurmukhi);
    if (!roman && !gurmukhi) continue;
    items.push({
      punjabiRoman: roman,
      punjabiGurmukhi: gurmukhi,
      english,
      note,
    });
  }
  if (!items.length) return null;
  const title = romanizeInlineGurmukhi(raw.title) || "Custom Punjabi Lesson";
  const level = cleanText(raw.level) || "Intermediate";
  const summary = romanizeInlineGurmukhi(raw.summary || raw.description || "");
  const id = cleanText(raw.id) || `lesson-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const createdAt = cleanText(raw.createdAt) || new Date().toISOString();
  return { id, title, level, summary, createdAt, items };
}

// ---- Track 4 left column: only the Punjabi phrase, always with roman + Gurmukhi ----

function stripEdgePunctuation(text) {
  return cleanText(text)
    .split(/\s*·\s*/)
    .map((part) => part.replace(/^[\s"'“‘:;,.-]+|[\s"'”’।.!?,;:]+$/g, "").trim())
    .filter(Boolean)
    .join(" · ");
}

const ENGLISH_LEAD_IN =
  /^(?:(?:hello|hi|hey)[^.!?:]*[,:]\s*)?(?:you can (?:also )?say|you could say|you say|we say|let'?s learn(?: to say| how to say)?|let me teach you(?: how to say)?|to say|say|try saying|in punjabi(?: we say)?|the punjabi (?:for|word)(?: is)?|it'?s|is)\b[^:]*:?\s*/i;

// Remove English framing that leaked into punjabiRoman, e.g. "You can say: sat sri akaal".
function stripEnglishFramingFromRoman(text) {
  let value = cleanText(text);
  if (!value) return "";
  if (value.includes(":")) {
    const idx = value.lastIndexOf(":");
    const before = value.slice(0, idx);
    const after = value.slice(idx + 1).trim();
    if (after && isEnglishReply(before) && !isEnglishReply(after)) value = after;
  }
  const parts = splitPhrases(value).map((part) => {
    let p = part;
    if (ENGLISH_LEAD_IN.test(p)) {
      const stripped = p.replace(ENGLISH_LEAD_IN, "").trim();
      if (stripped && !isEnglishReply(stripped)) p = stripped;
    }
    return p;
  });
  // Drop pieces that are purely English framing.
  const kept = parts.filter((part) => part && !(isEnglishReply(part) && !wordList(part).some((w) => PUNJABI_MARKERS.has(w))));
  return kept.join(" · ");
}

function romanIsPunjabiPhrase(roman, spokenText) {
  const value = cleanText(roman);
  if (!value || !LATIN_RE.test(value) || GURMUKHI_RE.test(value)) return false;
  if (isEnglishReply(value)) return false;
  const spoken = cleanText(spokenText);
  if (spoken && value.toLowerCase() === spoken.toLowerCase() && isEnglishReply(spoken)) return false;
  const words = wordList(value);
  const english = words.filter((w) => ENGLISH_MARKERS.has(w) && !PUNJABI_MARKERS.has(w)).length;
  if (english >= 2 || (words.length && english / words.length > 0.34)) return false;
  // Long Latin text that repeats the English framing is not the phrase.
  if (words.length > 14) return false;
  return true;
}

function normalizePunjabiColumns({ punjabiRoman, punjabiGurmukhi, spokenText, spokenGurmukhi }) {
  let script = cleanText(punjabiGurmukhi);
  let roman = cleanText(punjabiRoman);

  // Gurmukhi column: keep only the Gurmukhi phrase(s).
  if (script && GURMUKHI_RE.test(script)) script = gurmukhiSpans(script);
  else script = "";
  if (!script && GURMUKHI_RE.test(spokenText)) script = gurmukhiSpans(spokenText);
  if (!script && GURMUKHI_RE.test(spokenGurmukhi)) script = gurmukhiSpans(spokenGurmukhi);
  script = stripEdgePunctuation(script);

  // Roman column: if the model wrote Gurmukhi there, keep it as script.
  if (roman && GURMUKHI_RE.test(roman)) {
    if (!script) script = stripEdgePunctuation(gurmukhiSpans(roman));
    roman = LATIN_RE.test(roman) ? roman.replace(/[\u0A00-\u0A7F।]+/g, " ") : "";
  }
  roman = stripEnglishFramingFromRoman(roman);

  const romanOk = romanIsPunjabiPhrase(roman, spokenText);

  if (!romanOk) {
    // Zero-latency fallback: romanize the Gurmukhi phrase locally.
    roman = script ? romanizeGurmukhi(script) : "";
  }
  if (!roman && !script) {
    const extracted = extractPunjabiFromMixed(spokenText);
    if (extracted && !isEnglishReply(extracted)) roman = extracted;
  }
  roman = stripEdgePunctuation(roman).replace(/[\u0A00-\u0A7F]/g, "").trim();
  if (roman && isEnglishReply(roman)) roman = script ? stripEdgePunctuation(romanizeGurmukhi(script)) : "";
  return { punjabiRoman: roman, punjabiGurmukhi: script };
}

// Track 4 bilingual reply: English framing + Punjabi phrases spoken aloud, with a
// clean Punjabi left column and a clean English right column.
function bilingualReply(parsed, heardRoman, heardGurmukhi, { breakdownTurn = false, previousPhrase = null } = {}) {
  const spokenText = cleanText(parsed.spokenText || parsed.replyRoman || parsed.ttsText);
  const spokenGurmukhi = cleanText(parsed.spokenGurmukhi || (GURMUKHI_RE.test(parsed.replyGurmukhi || "") ? parsed.replyGurmukhi : ""));
  let punjabiRoman = cleanText(parsed.punjabiRoman);
  let punjabiGurmukhi = cleanText(parsed.punjabiGurmukhi);
  let english = romanizeInlineGurmukhi(parsed.englishTranslation);
  const tip = romanizeInlineGurmukhi(parsed.coachingTip);

  const columns = normalizePunjabiColumns({ punjabiRoman, punjabiGurmukhi, spokenText, spokenGurmukhi });
  punjabiRoman = columns.punjabiRoman;
  punjabiGurmukhi = columns.punjabiGurmukhi;

  if (!english || (!LATIN_RE.test(english) && GURMUKHI_RE.test(english))) {
    english = romanizeInlineGurmukhi(parsed.coachingEnglish) || "";
  }

  const wordBreakdown = normalizeWordBreakdown(parsed.wordBreakdown);
  if (breakdownTurn && wordBreakdown.length) {
    // Left column: the full sentence being broken down. If the model split it into
    // pieces (or dropped it), rebuild it from the breakdown, or use the previous phrase.
    const pieces = splitPhrases(punjabiGurmukhi || punjabiRoman);
    if ((!punjabiRoman && !punjabiGurmukhi) || pieces.length > 1) {
      const joinedScript = wordBreakdown.map((w) => w.gurmukhi).filter(Boolean).join(" ");
      const joinedRoman = wordBreakdown.map((w) => w.punjabi).filter(Boolean).join(" ");
      if (previousPhrase && (previousPhrase.roman || previousPhrase.script)) {
        punjabiRoman = previousPhrase.roman || romanizeGurmukhi(previousPhrase.script);
        punjabiGurmukhi = previousPhrase.script;
      } else {
        punjabiRoman = joinedRoman;
        punjabiGurmukhi = joinedScript;
      }
    }
    // Right column: make sure the word-by-word meanings are there in roman form
    // (the model sometimes writes "I means I, now means now" instead).
    const pairs = wordBreakdown
      .filter((w) => w.english)
      .map((w) => `${w.punjabi || w.gurmukhi} = ${w.english}`)
      .join(", ");
    const hasRomanPairs = wordBreakdown.every(
      (w) => !w.punjabi || english.toLowerCase().includes(w.punjabi.toLowerCase())
    );
    if (pairs && (!english || !hasRomanPairs)) {
      const lead = english.replace(/\s*(?:[^.!?]*\bmeans\b[^.!?]*[.!?]?\s*)+$/i, "").trim();
      english = `${lead ? `${lead} ` : ""}Word by word: ${pairs}.`.trim();
    }
  }

  const ttsText = buildTtsText({ spokenText, spokenGurmukhi, punjabiRoman, punjabiGurmukhi });
  return {
    spokenText,
    replyRoman: spokenText,
    replyGurmukhi: spokenGurmukhi || spokenText,
    ttsText,
    ttsLanguage: "pa-IN",
    punjabiRoman,
    punjabiGurmukhi,
    englishTranslation: english,
    coachingEnglish: english,
    coachingTip: tip,
    wordBreakdown,
    breakdownTurn: Boolean(breakdownTurn),
    lesson: normalizeLesson(parsed.lesson),
    heardRoman: cleanText(parsed.heardRoman || heardRoman),
    heardGurmukhi: heardGurmukhi || "",
    replyLanguage: "pa-IN",
    // false whenever there is a Punjabi phrase to show in the left column.
    replyIsEnglish: !(punjabiRoman || punjabiGurmukhi) && isEnglishReply(spokenText),
    source: "sarvam",
  };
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

  const demo = {
    spokenText: replyRoman,
    replyRoman,
    replyGurmukhi,
    ttsText: replyGurmukhi || replyRoman,
    ttsLanguage: "pa-IN",
    coachingEnglish,
    heardRoman: heard,
    replyLanguage: "pa-IN",
    source: "demo",
  };
  return { ...demo, ...replyColumns(demo), wordBreakdown: [], breakdownTurn: false };
}

// Turn a history entry into LLM message text. Assistant turns also carry the exact
// Punjabi phrase Sartaj showed in the left column, so a later "break that down"
// request knows which sentence to break down.
function historyTurnContent(turn) {
  const content = cleanText(turn?.content);
  if (turn?.role !== "assistant") return content.slice(0, 600);
  const roman = cleanText(turn.punjabiRoman);
  const script = cleanText(turn.punjabiGurmukhi);
  const english = cleanText(turn.englishTranslation);
  const parts = [content];
  if (roman || script) {
    const phrase = [roman, script].filter(Boolean).join(" / ");
    if (!content.includes(phrase)) parts.push(`[Punjabi phrase: ${phrase}]`);
  }
  if (english) parts.push(`[English meaning: ${english}]`);
  return parts.filter(Boolean).join(" ").slice(0, 1200);
}

const BREAKDOWN_REQUEST =
  /\b(break(?:s|ing)?\s+(?:that|this|it|the sentence|the phrase)?\s*(?:down|apart|up)|word[\s-]*by[\s-]*word|each (?:individual )?word|individual words?|every word|what (?:does|do) (?:each|the|every) words? mean|meaning of (?:each|every) (?:individual )?word|translate (?:each|every) word)\b/i;

function isBreakdownRequest(text) {
  return BREAKDOWN_REQUEST.test(String(text || ""));
}

// Most recent Punjabi phrase Sartaj taught, from the conversation history.
function lastAssistantPhrase(history) {
  const turns = Array.isArray(history) ? history : [];
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (turn?.role !== "assistant") continue;
    const roman = cleanText(turn.punjabiRoman);
    const script = cleanText(turn.punjabiGurmukhi);
    if (roman || script) return { roman, script };
    const spans = GURMUKHI_RE.test(turn.content || "") ? stripEdgePunctuation(gurmukhiSpans(turn.content)) : "";
    if (spans) return { roman: romanizeGurmukhi(spans.split(/\s*·\s*/)[0]), script: spans.split(/\s*·\s*/)[0] };
  }
  return null;
}

function normalizeWordBreakdown(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value.slice(0, 20)) {
    if (!item || typeof item !== "object") continue;
    let gurmukhi = cleanText(item.gurmukhi || item.punjabiGurmukhi);
    let punjabi = cleanText(item.punjabi || item.roman || item.punjabiRoman);
    const english = cleanText(item.english || item.meaning || item.englishMeaning);
    if (punjabi && GURMUKHI_RE.test(punjabi)) {
      if (!gurmukhi) gurmukhi = punjabi;
      punjabi = LATIN_RE.test(punjabi) ? punjabi.replace(/[\u0A00-\u0A7F।]+/g, " ").replace(/\s+/g, " ").trim() : "";
    }
    if (!gurmukhi && GURMUKHI_RE.test(punjabi)) gurmukhi = punjabi;
    gurmukhi = gurmukhi.replace(/^[\s"'“‘]+|[\s"'”’।.!?,;:]+$/g, "").trim();
    if (!punjabi && gurmukhi) punjabi = romanizeGurmukhi(gurmukhi);
    punjabi = punjabi.replace(/^[\s"'“‘]+|[\s"'”’।.!?,;:]+$/g, "").trim();
    if (!punjabi && !gurmukhi) continue;
    out.push({ punjabi, gurmukhi, english });
  }
  return out;
}


const REPEAT_INVITE =
  /\b(try (saying|to say|that|it|this|again)|say (that|it|this)( back)?|repeat|your turn|give it (a |another )?(try|go|shot)|once more|one more time|say it again|have a go|give it a shot)\b/i;
const TEACHING_CUE =
  /\b(to say|you say|we say|let me teach|here'?s how|here is how|in punjabi|you can say|the punjabi (for|is))\b/i;
const CORRECTION_CUE =
  /\b(instead of|you said|almost|close|not quite|mixed up|came out|try again|another try|give it another)\b/i;
const NEW_TOPIC =
  /\b(how (do|would|can|should) (you|i|we) (say|tell|ask)|how do (you|i|we)|what does|what is|what'?s|break (that|this|it|the sentence)?\s*down|word[\s-]*by[\s-]*word|actually|can you|could you|why|tell me|teach me|give me|change the subject)\b|\?\s*$/i;

function phraseFromAssistantTurn(turn) {
  if (!turn || turn.role !== "assistant") return null;
  const stored = normalizeTargetPhrase(turn.practiceTarget);
  if (stored) return stored;
  const roman = cleanText(turn.punjabiRoman);
  const script = cleanText(turn.punjabiGurmukhi);
  if (roman || script) {
    const romans = splitPhrases(roman);
    const scripts = splitPhrases(script);
    if (romans.length > 1 || scripts.length > 1) {
      const pool = romans.length ? romans : scripts;
      let best = 0;
      for (let i = 1; i < pool.length; i += 1) {
        if (pool[i].split(/\s+/).length > pool[best].split(/\s+/).length) best = i;
      }
      return { roman: romans[best] || "", script: scripts[best] || "" };
    }
    return { roman, script };
  }
  const spans = GURMUKHI_RE.test(turn.content || "") ? gurmukhiSpans(turn.content) : "";
  if (!spans) return null;
  const first = spans.split(/\s*·\s*/)[0];
  return { roman: romanizeGurmukhi(first), script: first };
}

function assistantTurnText(turn) {
  return [turn?.content, turn?.englishTranslation].map(cleanText).filter(Boolean).join(" ");
}

function looksLikePracticeTurn(turn) {
  const text = assistantTurnText(turn);
  return REPEAT_INVITE.test(text) || TEACHING_CUE.test(text) || CORRECTION_CUE.test(text);
}

function normalizeTargetPhrase(value) {
  if (!value) return null;
  if (typeof value === "string") {
    const text = cleanText(value);
    if (!text) return null;
    if (text.startsWith("{")) {
      try {
        return normalizeTargetPhrase(JSON.parse(text));
      } catch {
        return { roman: text, script: "" };
      }
    }
    if (GURMUKHI_RE.test(text) && !LATIN_RE.test(text)) return { roman: romanizeGurmukhi(text), script: text };
    return { roman: text, script: "" };
  }
  if (typeof value === "object") {
    const roman = cleanText(value.roman || value.punjabiRoman || value.targetRoman);
    const script = cleanText(value.gurmukhi || value.script || value.punjabiGurmukhi || value.targetGurmukhi);
    if (!roman && !script) return null;
    return { roman: roman || (script ? romanizeGurmukhi(script) : ""), script };
  }
  return null;
}

function phraseKey(phrase) {
  if (!phrase) return "";
  return cleanText(phrase.roman || phrase.script)
    .toLowerCase()
    .replace(/[^a-z\u0A00-\u0A7F ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function samePhrase(a, b) {
  const left = phraseKey(a);
  const right = phraseKey(b);
  return Boolean(left && right && (left === right || left.includes(right) || right.includes(left)));
}

// The sentence Sartaj is currently asking Clayton to repeat, if the latest tutor
// turn was teaching, inviting a repeat, or correcting a repeat attempt.
function activePracticeTarget(history, explicitTarget) {
  const turns = Array.isArray(history) ? history : [];
  let lastIndex = -1;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i]?.role === "assistant") {
      lastIndex = i;
      break;
    }
  }
  if (lastIndex < 0) return normalizeTargetPhrase(explicitTarget);
  const last = turns[lastIndex];
  const explicit = normalizeTargetPhrase(explicitTarget) || normalizeTargetPhrase(last.practiceTarget);
  const practicing = looksLikePracticeTurn(last) || Boolean(normalizeTargetPhrase(last.practiceTarget));
  const askedBefore = turns[lastIndex - 1];
  const askedToLearn =
    askedBefore?.role === "user" &&
    /\b(how (do|would|can|should) (you|i|we) say|teach me|how do i|what is the punjabi)\b/i.test(cleanText(askedBefore.content));
  if (!practicing && !explicit && !askedToLearn) return null;
  if (!practicing && explicit) {
    const lastPhrase = phraseFromAssistantTurn({ ...last, practiceTarget: null });
    if (!samePhrase(explicit, lastPhrase)) return null;
  }
  if (explicit) return explicit;

  if (CORRECTION_CUE.test(assistantTurnText(last))) {
    for (let i = lastIndex - 1; i >= 0; i -= 1) {
      const turn = turns[i];
      if (turn?.role !== "assistant") continue;
      const earlier = normalizeTargetPhrase(turn.practiceTarget) || phraseFromAssistantTurn(turn);
      if (earlier && (looksLikePracticeTurn(turn) || turn.practiceTarget)) return earlier;
    }
  }
  return phraseFromAssistantTurn(last);
}

function replyKeepsTarget(reply, target) {
  if (!target) return false;
  const blob = [reply.spokenText, reply.punjabiRoman, reply.punjabiGurmukhi, reply.englishTranslation]
    .map(cleanText)
    .join(" ")
    .toLowerCase();
  const roman = cleanText(target.roman).toLowerCase();
  const script = cleanText(target.script);
  if (script && blob.includes(script.toLowerCase())) return true;
  if (roman && blob.includes(roman)) return true;
  const words = roman.split(/\s+/).filter((w) => w.length > 2);
  if (words.length >= 2) {
    const hits = words.filter((w) => blob.includes(w)).length;
    return hits / words.length >= 0.6;
  }
  return false;
}

function taughtPhraseFromReply(reply) {
  const roman = cleanText(reply.punjabiRoman);
  const script = cleanText(reply.punjabiGurmukhi);
  if (!roman && !script) return null;
  const romans = splitPhrases(roman);
  const scripts = splitPhrases(script);
  return {
    roman: romans[romans.length - 1] || roman,
    script: scripts[scripts.length - 1] || script,
  };
}

function nextPracticeTarget({ previousTarget, reply, heardRoman, heardGurmukhi, breakdownTurn }) {
  if (breakdownTurn) return previousTarget || null;
  const heard = (heardRoman || "") + " " + (heardGurmukhi || "");
  const replyText = [reply.spokenText, reply.englishTranslation].map(cleanText).join(" ");
  const changedTopic = NEW_TOPIC.test(heard);
  const taught = taughtPhraseFromReply(reply);
  const invites = REPEAT_INVITE.test(replyText) || TEACHING_CUE.test(replyText);
  const corrects = CORRECTION_CUE.test(replyText);

  if (previousTarget && !changedTopic && (replyKeepsTarget(reply, previousTarget) || corrects)) {
    return previousTarget;
  }
  if (taught && (invites || corrects || changedTopic || !previousTarget)) {
    if (previousTarget && !changedTopic && replyKeepsTarget(reply, previousTarget)) return previousTarget;
    const askedToLearn = /\b(how (do|would|can|should) (you|i|we) say|teach me|how do i)\b/i.test(heard);
    if (invites || TEACHING_CUE.test(replyText) || askedToLearn) return taught;
  }
  if (previousTarget && !changedTopic && invites) return previousTarget;
  return null;
}

const XAI_CHAT_URL = "https://api.x.ai/v1/chat/completions";
// grok-4.3 is the current fast chat model that can turn reasoning off (reasoning_effort "none").
// grok-4-1-fast-non-reasoning was retired on 2026-05-15 and replaced by grok-4.3.
const DEFAULT_XAI_MODEL = "grok-4.3";

function xaiKey() {
  return String(process.env.XAI_API_KEY || "").trim();
}

function xaiModel() {
  return String(process.env.XAI_MODEL || "").trim() || DEFAULT_XAI_MODEL;
}

function brainStatus() {
  const usingXai = Boolean(xaiKey());
  return {
    brain: usingXai ? "xai" : "sarvam",
    xaiModel: usingXai ? xaiModel() : null,
    chat: usingXai ? xaiModel() : CHAT_MODEL,
  };
}

async function xaiChatCompletions({ messages, temperature, max_tokens }) {
  const model = xaiModel();
  const body = {
    model,
    temperature,
    max_tokens,
    response_format: { type: "json_object" },
    messages,
  };
  // Only grok-4.3 accepts reasoning_effort "none". Other models reject it.
  if (/^grok-4\.3\b/.test(model)) body.reasoning_effort = "none";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(XAI_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${xaiKey()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = data?.error?.message || (typeof data?.error === "string" ? data.error : "");
      const error = new Error(detail || `xAI chat failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function sarvamChatCompletions(payload) {
  return client().chat.completions({
    model: CHAT_MODEL,
    ...payload,
  });
}

// Track 4 thinking: xAI Grok when XAI_API_KEY is set, otherwise Sarvam.
// If the xAI call fails or returns unusable JSON, fall back to Sarvam.
async function tutorChatCompletions(payload, { usable } = {}) {
  if (xaiKey()) {
    try {
      const response = await xaiChatCompletions(payload);
      const content = response?.choices?.[0]?.message?.content || "";
      if (!usable || usable(content, response)) {
        return { response, brain: "xai" };
      }
      console.warn("xAI reply was not usable JSON; falling back to Sarvam chat.");
    } catch (error) {
      console.warn("xAI chat failed; falling back to Sarvam chat:", error.message);
    }
  }
  const response = await sarvamChatCompletions(payload);
  return { response, brain: "sarvam" };
}

async function converse({ heardRoman, heardGurmukhi, history, targetPhrase, forceLesson = false }) {
  if (!isLive()) {
    const demo = demoConversation(heardRoman);
    if (forceLesson || isLessonRequest(heardRoman)) {
      const topic = cleanText(heardRoman).replace(/^.*?(?:lesson\s+(?:on|about|for)|phrases?\s+(?:on|about|for))\s*/i, "") || "Everyday Conversation";
      demo.lesson = demoLesson(topic);
      demo.spokenText = `I put together a quick lesson on ${demo.lesson.title} in your Lessons panel! Let's start with: ${demo.lesson.items[0].punjabiGurmukhi}।`;
      demo.ttsText = demo.spokenText;
      demo.punjabiRoman = demo.lesson.items[0].punjabiRoman;
      demo.punjabiGurmukhi = demo.lesson.items[0].punjabiGurmukhi;
      demo.englishTranslation = `I put together a quick lesson on ${demo.lesson.title} in your Lessons panel! Let's start with: ${demo.lesson.items[0].english}`;
    }
    return demo;
  }
  const chatStart = Date.now();

  const messages = [{ role: "system", content: conversationSystemPrompt() }];
  // Client keeps the last 16 history entries. Use all of them so Sartaj can connect back.
  const recent = Array.isArray(history) ? history.slice(-16) : [];
  for (const turn of recent) {
    if (turn?.role === "user" || turn?.role === "assistant") {
      const content = historyTurnContent(turn);
      if (content) messages.push({ role: turn.role, content });
    }
  }
  const breakdownTurn = isBreakdownRequest(heardRoman) || isBreakdownRequest(heardGurmukhi);
  const lessonTurn = Boolean(forceLesson) || (!breakdownTurn && (isLessonRequest(heardRoman) || isLessonRequest(heardGurmukhi)));
  const previousPhrase = breakdownTurn ? lastAssistantPhrase(history) : null;
  const heardNow = `${heardRoman || ""} ${heardGurmukhi || ""}`;
  // A clear new question or topic change is not a repeat attempt, so do not pin him to the old sentence.
  const clearTopicChange = NEW_TOPIC.test(heardNow);
  const practiceTarget = breakdownTurn || lessonTurn || clearTopicChange ? null : activePracticeTarget(history, targetPhrase);
  let instruction = "Reply as Sartaj, a sharp, warm, witty bilingual Punjabi friend and tutor. Listen to what Clayton actually said, vary your wording from your earlier replies, and keep it crisp: usually two to four short sentences with English framing mixed with the Punjabi phrase.";
  if (practiceTarget) {
    const targetLabel = [practiceTarget.roman, practiceTarget.script].filter(Boolean).join(" / ");
    instruction += " ACTIVE PRACTICE SENTENCE: you just gave Clayton this Punjabi sentence to repeat or practice: " + targetLabel + ". If his utterance looks like an attempt to repeat it, even with a wrong, mispronounced, or misheard word that happens to mean something else, assume he is trying to repeat this target. Do not answer the accidental meaning. Briefly acknowledge what he got right, gently name the word that came out differently and what it means, say this target sentence clearly again, and invite him to repeat it. Stay on it unless he got it right or clearly asks a new question, asks for a breakdown, asks how to say something else, or gives a clearly intentional conversational answer. On a correction, put this target sentence in punjabiRoman and punjabiGurmukhi.";
  }
  if (breakdownTurn) {
    instruction =
      "Clayton is asking for a WORD-BY-WORD BREAKDOWN. Do not repeat the whole sentence and do not only give its overall meaning. Go through the sentence word by word in spokenText, each Punjabi word in Gurmukhi followed by its English meaning, fill wordBreakdown with every word or chunk in order, keep punjabiRoman/punjabiGurmukhi as the full sentence being broken down, and put the sentence meaning plus the word meanings in englishTranslation.";
    if (previousPhrase) {
      instruction += ` If he refers to "that" sentence, the most recent Punjabi phrase is: ${[previousPhrase.roman, previousPhrase.script].filter(Boolean).join(" / ")}.`;
    }
  }
  messages.push({
    role: "user",
    content: JSON.stringify({
      heardRoman,
      heardGurmukhi,
      instruction,
    }),
  });

  if (lessonTurn) {
    instruction =
      "Clayton is asking for a CUSTOM LESSON. Return a structured lesson object in the 'lesson' JSON key with title, level, summary (Romanized Punjabi only, NEVER Gurmukhi), and 4 to 6 practical everyday items (or the number he asked for, up to 8). Each item must have punjabiRoman, punjabiGurmukhi, english, and note (brief pronunciation/tone/grammar tip in Romanized spelling ONLY, NEVER Gurmukhi). In spokenText, give a crisp 1-2 sentence spoken intro letting him know the lesson is on the page and saying one highlight phrase in Gurmukhi.";
  }
  const chatPayload = {
    temperature: 0.7,
    // Keep normal replies lean for low latency; expand only for breakdowns or full lessons.
    max_tokens: lessonTurn ? 950 : breakdownTurn ? 480 : 280,
    response_format: { type: "json_object" },
    messages,
  };
  const usableReply = (text) => {
    const parsedReply = parseCoachJson(text);
    return Boolean(parsedReply && (parsedReply.spokenText || parsedReply.replyRoman));
  };
  const first = await tutorChatCompletions(chatPayload, { usable: usableReply });
  let response = first.response;
  let brain = first.brain;
  let content = response?.choices?.[0]?.message?.content || "";
  let parsed = parseCoachJson(content);
  if ((!parsed || !(parsed.spokenText || parsed.replyRoman)) && !breakdownTurn && response?.choices?.[0]?.finish_reason === "length") {
    // Cut off mid-JSON: retry once with the larger budget.
    const retry = await tutorChatCompletions({
      temperature: 0.7,
      max_tokens: 480,
      response_format: { type: "json_object" },
      messages,
    }, { usable: usableReply });
    content = retry.response?.choices?.[0]?.message?.content || "";
    parsed = parseCoachJson(content);
    brain = retry.brain;
  }
  if (!parsed || !(parsed.spokenText || parsed.replyRoman)) {
    const error = new Error("Sartaj could not understand the reply from Sarvam. Tap the mic and try again.");
    error.status = 502;
    throw error;
  }
  const reply = bilingualReply(parsed, heardRoman, heardGurmukhi, { breakdownTurn, previousPhrase });
  const carried = breakdownTurn ? activePracticeTarget(history, targetPhrase) : practiceTarget;
  const upcoming = nextPracticeTarget({
    previousTarget: carried,
    reply,
    heardRoman,
    heardGurmukhi,
    breakdownTurn,
  });
  reply.practiceTarget = upcoming ? { roman: upcoming.roman || "", gurmukhi: upcoming.script || "" } : null;
  reply.brain = brain;
  reply.source = brain === "xai" ? "xai" : "sarvam";
  reply.chatMs = Date.now() - chatStart;
  return reply;
}

function demoLesson(topic) {
  const cleanTopic = cleanText(topic) || "Everyday Punjabi";
  return normalizeLesson({
    title: cleanTopic.length > 48 ? cleanTopic.slice(0, 48) : cleanTopic,
    level: "Intermediate",
    summary: "Practical everyday sentences with natural masculine endings for speaking with Gagan.",
    items: [
      {
        punjabiRoman: "aaj raat nu khaane vich ki banaaiye?",
        punjabiGurmukhi: "ਅੱਜ ਰਾਤ ਨੂੰ ਖਾਣੇ ਵਿੱਚ ਕੀ ਬਣਾਈਏ?",
        english: "What should we make for dinner tonight?",
        note: "banaaiye is inclusive 'should we make', great for casual chat with Gagan.",
      },
      {
        punjabiRoman: "main kamm ton ghar aa riha haan.",
        punjabiGurmukhi: "ਮੈਂ ਕੰਮ ਤੋਂ ਘਰ ਆ ਰਿਹਾ ਹਾਂ।",
        english: "I am coming home from work.",
        note: "Use riha haan for masculine singular 'am coming'.",
      },
      {
        punjabiRoman: "ki tuṁ kuchh mangvauna chaundi hain?",
        punjabiGurmukhi: "ਕੀ ਤੂੰ ਕੁਝ ਮੰਗਵਾਉਣਾ ਚਾਹੁੰਦੀ ਹੈਂ?",
        english: "Do you want to order anything?",
        note: "Informal tuṁ with feminine chaundi hain when asking Gagan.",
      },
      {
        punjabiRoman: "aapaan baahar chaliye ya ghar hi khaaiye?",
        punjabiGurmukhi: "ਆਪਾਂ ਬਾਹਰ ਚੱਲੀਏ ਜਾਂ ਘਰ ਹੀ ਖਾਈਏ?",
        english: "Should we go out or just eat at home?",
        note: "aapaan means 'we (you and I)' and sounds warm and natural.",
      },
    ],
  });
}

async function generateLesson({ topic, level = "Intermediate", count = 5, history = [] } = {}) {
  const cleanTopic = cleanText(topic);
  if (!cleanTopic) {
    const err = new Error("Please enter a lesson topic.");
    err.status = 400;
    throw err;
  }
  const safeCount = Math.min(8, Math.max(3, Number(count) || 5));
  if (!isLive()) {
    return { lesson: demoLesson(cleanTopic), brain: "demo", source: "demo", chatMs: 0 };
  }
  const chatStart = Date.now();
  const systemPrompt = [
    "You are Sartaj, a sharp, warm Punjabi tutor designing a focused speaking lesson for Clayton.",
    "Clayton is a male advanced-beginner to intermediate learner who practices so he can speak naturally with his wife Gagan (so Clayton's own verbs take masculine endings).",
    "CRITICAL RULE: Write EVERY title, summary, english translation, and note using Romanized Punjabi (Latin letters) ONLY — NEVER put Gurmukhi script inside title, summary, english, or note.",
    "Return ONLY JSON with a single top-level key 'lesson':",
    '{ "lesson": { "title": "Short catchy title", "level": "Intermediate", "summary": "One short English sentence", "items": [ { "punjabiRoman": "plain romanized Punjabi", "punjabiGurmukhi": "Gurmukhi script", "english": "Natural English", "note": "Short practical tip on tone, verb ending, or tusim vs tum in Romanized spelling only" } ] } }.',
    `Include exactly ${safeCount} practical, everyday full sentences tailored to the topic, mixing informal tum and respectful tusim where helpful.`,
  ].join(" ");

  const recentSummary = Array.isArray(history) && history.length
    ? history.slice(-6).map((t) => `${t.role}: ${cleanText(t.content).slice(0, 120)}`).join(" | ")
    : "";

  const payload = {
    temperature: 0.65,
    max_tokens: 950,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: JSON.stringify({
          topic: cleanTopic,
          level,
          count: safeCount,
          recentChatContext: recentSummary || undefined,
        }),
      },
    ],
  };

  const usable = (text) => {
    const parsed = parseCoachJson(text);
    const candidate = parsed?.lesson || parsed;
    return Boolean(normalizeLesson(candidate));
  };

  const { response, brain } = await tutorChatCompletions(payload, { usable });
  const content = response?.choices?.[0]?.message?.content || "";
  const parsed = parseCoachJson(content);
  const lesson = normalizeLesson(parsed?.lesson || parsed);
  if (!lesson) {
    const err = new Error("Sartaj could not build that lesson right now. Please try again.");
    err.status = 502;
    throw err;
  }
  return {
    lesson,
    brain,
    source: brain === "xai" ? "xai" : "sarvam",
    chatMs: Date.now() - chatStart,
  };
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
  replyColumns,
  buildTtsText,
  brainStatus,
  DEFAULT_XAI_MODEL,
  resolvePace,
  romanizeInlineGurmukhi,
  isLessonRequest,
  normalizeLesson,
  generateLesson,
};
