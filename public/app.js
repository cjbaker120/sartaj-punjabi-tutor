"use strict";

const LESSONS_STORAGE_KEY = "sartaj-lessons-v1";
const TALK_PACE_KEY = "sartajTalkPace";
const GURMUKHI_KEY = "sartajShowGurmukhi";
const GURMUKHI_CHARS = /[\u0A00-\u0A7F]/;
const AUDIO_CACHE_LIMIT = 80;

const SILENT_WAV_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

// Hands-free VAD tuning: snappy silence cutoff without clipping natural pauses.
const HF_POLL_MS = 55;
const HF_CALIBRATE_MS = 320;
const HF_SPEECH_CONFIRM_MS = 160;
const HF_SILENCE_MS = 600;
const HF_IDLE_RESET_MS = 15000;
const HF_MAX_TURN_MS = 25000;
const HF_ECHO_SETTLE_MS = 80;

const HF_LABELS = {
  idle: "Hands-free ready",
  calibrating: "Calibrating mic…",
  listening: "Listening — just speak",
  hearing: "Hearing you…",
  thinking: "Sartaj is thinking…",
  speaking: "Sartaj is speaking…",
};

const QUICK_TOPICS = [
  "Talking with Gagan about dinner",
  "Work day & propane delivery",
  "Weekend plans & road trips",
];

const state = {
  live: false,
  brain: "sarvam",
  chatModel: "",
  showGurmukhi: true,
  talkPace: 1.0,
  busy: false,
  talkHistory: [],
  lessons: [],
  activeTab: "chat",
  recording: false,
  recorder: null,
  mediaStream: null,
  chunks: [],
  recordStartedAt: 0,
  timerInterval: null,
  sharedPlayer: null,
  activeAudio: null,
  ttsAbort: null,
  lessonPlayToken: 0,
  playingLessonId: null,
  audioCache: new Map(),
};

const hf = {
  active: false,
  token: 0,
  phase: "idle",
  stream: null,
  audioCtx: null,
  analyser: null,
  dataArray: null,
  recorder: null,
  chunks: [],
  pollTimer: null,
  resumeTimer: null,
  abortController: null,
  noiseFloor: 0.015,
};

const els = {
  statusPill: document.getElementById("statusPill"),
  modeBanner: document.getElementById("modeBanner"),
  gurmukhiToggle: document.getElementById("gurmukhiToggle"),
  tabChat: document.getElementById("tabChat"),
  tabLessons: document.getElementById("tabLessons"),
  mobileLessonsBadge: document.getElementById("mobileLessonsBadge"),
  chatPane: document.getElementById("chatPane"),
  lessonsPane: document.getElementById("lessonsPane"),
  clearChatBtn: document.getElementById("clearChatBtn"),
  thread: document.getElementById("talkThread"),
  talkForm: document.getElementById("talkForm"),
  talkTranscript: document.getElementById("talkTranscript"),
  talkSendBtn: document.getElementById("talkSendBtn"),
  talkStatus: document.getElementById("talkStatus"),
  talkMicBtn: document.getElementById("talkMicBtn"),
  handsFreeBtn: document.getElementById("handsFreeBtn"),
  handsFreeBtnLabel: document.getElementById("handsFreeBtnLabel"),
  handsFreePill: document.getElementById("handsFreePill"),
  handsFreePillText: document.getElementById("handsFreePillText"),
  talkSpeed: document.getElementById("talkSpeed"),
  talkSpeedValue: document.getElementById("talkSpeedValue"),
  talkTimer: document.getElementById("talkTimer"),
  lessonsCount: document.getElementById("lessonsCount"),
  lessonForm: document.getElementById("lessonForm"),
  lessonTopicInput: document.getElementById("lessonTopicInput"),
  makeLessonBtn: document.getElementById("makeLessonBtn"),
  lessonStatus: document.getElementById("lessonStatus"),
  lessonsList: document.getElementById("lessonsList"),
};

// ---------------- Persistence helpers ----------------

function clampTalkPace(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 1.0;
  return Math.min(1.4, Math.max(0.6, Math.round(num * 20) / 20));
}

function loadLessons() {
  try {
    const raw = localStorage.getItem(LESSONS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((l) => l && Array.isArray(l.items) && l.items.length) : [];
  } catch {
    return [];
  }
}

function saveLessons() {
  try {
    localStorage.setItem(LESSONS_STORAGE_KEY, JSON.stringify(state.lessons.slice(0, 25)));
  } catch {
    // ignore storage quota errors
  }
}

function applyGurmukhiPreference() {
  document.body.classList.toggle("hide-gurmukhi", !state.showGurmukhi);
  els.gurmukhiToggle.textContent = state.showGurmukhi ? "Gurmukhi: On" : "Gurmukhi: Off";
  els.gurmukhiToggle.setAttribute("aria-pressed", String(state.showGurmukhi));
}

function switchMobileTab(tab) {
  state.activeTab = tab === "lessons" ? "lessons" : "chat";
  const isChat = state.activeTab === "chat";
  els.chatPane.classList.toggle("active-mobile", isChat);
  els.lessonsPane.classList.toggle("active-mobile", !isChat);
  els.tabChat.classList.toggle("active", isChat);
  els.tabLessons.classList.toggle("active", !isChat);
  els.tabChat.setAttribute("aria-selected", String(isChat));
  els.tabLessons.setAttribute("aria-selected", String(!isChat));
}

// ---------------- Audio & Caching ----------------

function getSharedPlayer() {
  if (!state.sharedPlayer) {
    state.sharedPlayer = new Audio();
    state.sharedPlayer.preload = "auto";
  }
  return state.sharedPlayer;
}

function unlockAudioPlayback() {
  try {
    const player = getSharedPlayer();
    if (!player.src) {
      player.src = SILENT_WAV_URI;
      const p = player.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  } catch {
    // ignore
  }
}

function stopLessonPlayback() {
  state.lessonPlayToken += 1;
  state.playingLessonId = null;
  document.querySelectorAll(".lesson-play-btn.playing").forEach((btn) => {
    btn.classList.remove("playing");
    btn.textContent = "Speak full lesson";
  });
  document.querySelectorAll(".lesson-item.speaking-now").forEach((item) => {
    item.classList.remove("speaking-now");
  });
}

function stopAudio({ keepLessonState = false } = {}) {
  if (!keepLessonState) stopLessonPlayback();
  if (state.ttsAbort) {
    try { state.ttsAbort.abort(); } catch {}
    state.ttsAbort = null;
  }
  if (state.activeAudio) {
    try {
      state.activeAudio.pause();
      state.activeAudio.currentTime = 0;
    } catch {}
    state.activeAudio = null;
  }
  if (typeof window.speechSynthesis !== "undefined") {
    try { window.speechSynthesis.cancel(); } catch {}
  }
}

function audioCacheKey(text, pace, languageCode) {
  return `${languageCode}|${Number(pace).toFixed(2)}|${text}`;
}

function rememberAudio(key, entry) {
  state.audioCache.set(key, entry);
  if (state.audioCache.size > AUDIO_CACHE_LIMIT) {
    const oldest = state.audioCache.keys().next().value;
    state.audioCache.delete(oldest);
  }
}

async function fetchTtsClip({ text, gurmukhi = "", pace = state.talkPace, languageCode = "pa-IN", signal }) {
  const spoken = String(languageCode === "pa-IN" && gurmukhi ? gurmukhi : text || "").trim();
  if (!spoken) return null;
  const key = audioCacheKey(spoken, pace, languageCode);
  if (state.audioCache.has(key)) return state.audioCache.get(key);

  const response = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: text || spoken,
      gurmukhi,
      pace,
      languageCode,
      codec: "mp3",
    }),
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not synthesize speech.");
  if (data.demo || !data.audioBase64) return { demo: true, text: spoken };
  const entry = {
    audioBase64: data.audioBase64,
    mimeType: data.mimeType || "audio/mpeg",
    pace: data.pace || pace,
  };
  rememberAudio(key, entry);
  return entry;
}

function speakBrowser(text, pace = 1.0, lang = "pa-IN") {
  return new Promise((resolve) => {
    if (typeof window.speechSynthesis === "undefined") return resolve();
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang;
      utter.rate = clampTalkPace(pace);
      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    } catch {
      resolve();
    }
  });
}

function playAudioBase64({ audioBase64, mimeType = "audio/mpeg", useShared = false }) {
  return new Promise((resolve) => {
    const player = useShared ? getSharedPlayer() : new Audio();
    state.activeAudio = player;
    const cleanup = () => {
      player.onended = null;
      player.onerror = null;
      if (state.activeAudio === player) state.activeAudio = null;
      resolve();
    };
    player.onended = cleanup;
    player.onerror = cleanup;
    player.src = `data:${mimeType};base64,${audioBase64}`;
    const playPromise = player.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(cleanup);
    }
  });
}

// Split a multi-sentence reply into at most 2 chunks so Chunk 1 starts playing
// as soon as it returns while Chunk 2 synthesizes in parallel.
function splitTtsChunks(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean || clean.length < 68) return clean ? [clean] : [];
  const match = clean.match(/^(.{18,120}?[.!?।])\s+(.+)$/);
  if (!match) return [clean];
  return [match[1].trim(), match[2].trim()].filter(Boolean);
}

async function speakText({ text, gurmukhi = "", pace = state.talkPace, languageCode = "pa-IN", useShared = false, chunked = false }) {
  const spoken = String(languageCode === "pa-IN" && gurmukhi ? gurmukhi : text || "").trim();
  if (!spoken) return;
  if (!state.live) {
    await speakBrowser(text || spoken, pace, languageCode);
    return;
  }

  const controller = new AbortController();
  state.ttsAbort = controller;
  try {
    const chunks = chunked ? splitTtsChunks(spoken) : [spoken];
    if (chunks.length <= 1) {
      const clip = await fetchTtsClip({ text: spoken, gurmukhi, pace, languageCode, signal: controller.signal });
      if (controller.signal.aborted || !clip) return;
      if (clip.demo) {
        await speakBrowser(clip.text, pace, languageCode);
      } else {
        await playAudioBase64({ audioBase64: clip.audioBase64, mimeType: clip.mimeType, useShared });
      }
      return;
    }

    // Fire both chunks in parallel so total wait is just the first short sentence!
    const promises = chunks.map((chunk) =>
      fetchTtsClip({ text: chunk, pace, languageCode, signal: controller.signal }).catch(() => null)
    );
    for (const p of promises) {
      const clip = await p;
      if (controller.signal.aborted) return;
      if (!clip) continue;
      if (clip.demo) {
        await speakBrowser(clip.text, pace, languageCode);
      } else {
        await playAudioBase64({ audioBase64: clip.audioBase64, mimeType: clip.mimeType, useShared });
      }
    }
  } catch (err) {
    if (err?.name !== "AbortError") {
      console.warn("TTS playback error:", err);
    }
  } finally {
    if (state.ttsAbort === controller) state.ttsAbort = null;
  }
}

async function playReplyAudio(data, { useShared = false } = {}) {
  const spoken = String(data.ttsText || data.spokenText || data.replyRoman || "").trim();
  if (!spoken) return;
  const lang = data.ttsLanguage === "en-IN" ? "en-IN" : "pa-IN";
  if (data.audioBase64) {
    const key = audioCacheKey(spoken, data.audioPace || state.talkPace, lang);
    rememberAudio(key, {
      audioBase64: data.audioBase64,
      mimeType: data.audioMime || data.mimeType || "audio/mpeg",
      pace: data.audioPace || state.talkPace,
    });
    await playAudioBase64({
      audioBase64: data.audioBase64,
      mimeType: data.audioMime || data.mimeType || "audio/mpeg",
      useShared,
    });
    return;
  }
  await speakText({ text: spoken, pace: state.talkPace, languageCode: lang, useShared, chunked: true });
}

// ---------------- Chat rendering ----------------

function replyColumnsFor(data) {
  let punjabi = String(data.punjabiRoman || "").trim();
  let punjabiScript = String(data.punjabiGurmukhi || "").trim();
  const english = String(data.englishTranslation || data.coachingEnglish || "").trim();
  // Defensive: never show Gurmukhi inside the hint/tip line.
  const tip = String(data.coachingTip || "").trim();
  if (punjabi && GURMUKHI_CHARS.test(punjabi) && !punjabiScript) {
    punjabiScript = punjabi;
    punjabi = "";
  }
  return {
    punjabi,
    punjabiScript,
    english,
    tip,
    englishReply: Boolean(data.replyIsEnglish),
  };
}

function renderWordBreakdown(bubble, list) {
  if (!Array.isArray(list) || !list.length) return;
  const grid = document.createElement("div");
  grid.className = "breakdown-grid";
  for (const item of list) {
    const chip = document.createElement("div");
    chip.className = "word-chip";
    const r = document.createElement("span");
    r.className = "wc-roman";
    r.textContent = item.punjabi || "";
    chip.appendChild(r);
    if (item.gurmukhi) {
      const g = document.createElement("span");
      g.className = "wc-gurmukhi";
      g.textContent = item.gurmukhi;
      chip.appendChild(g);
    }
    if (item.english) {
      const e = document.createElement("span");
      e.className = "wc-eng";
      e.textContent = item.english;
      chip.appendChild(e);
    }
    grid.appendChild(chip);
  }
  bubble.appendChild(grid);
}

function addBubble({ who, roman, gurmukhi, mine = false, reply = null }) {
  const bubble = document.createElement("article");
  bubble.className = `bubble${mine ? " me" : ""}`;

  if (reply) {
    const cols = replyColumnsFor(reply);
    bubble.classList.add("split");

    const top = document.createElement("div");
    top.className = "bubble-top";
    const whoEl = document.createElement("p");
    whoEl.className = "who";
    whoEl.textContent = who;
    top.appendChild(whoEl);

    if (reply.timings && typeof reply.timings.totalMs === "number" && reply.timings.totalMs > 0) {
      const tag = document.createElement("span");
      tag.className = "timing-tag";
      const secs = (reply.timings.totalMs / 1000).toFixed(1);
      const brainLabel = reply.brain === "xai" ? "Grok" : reply.brain === "demo" ? "Demo" : "Sarvam";
      tag.textContent = `${secs}s · ${brainLabel}`;
      top.appendChild(tag);
    }
    bubble.appendChild(top);

    const split = document.createElement("div");
    split.className = "reply-split";

    const punjabiCol = document.createElement("div");
    punjabiCol.className = "reply-col punjabi-col";
    punjabiCol.innerHTML = '<p class="col-head">Punjabi</p><p class="roman"></p><p class="gurmukhi"></p><p class="col-note hidden"></p>';
    punjabiCol.querySelector(".roman").textContent = cols.punjabi;
    punjabiCol.querySelector(".gurmukhi").textContent = cols.punjabiScript;
    if (!cols.punjabi && !cols.punjabiScript) {
      const note = punjabiCol.querySelector(".col-note");
      note.textContent = cols.englishReply ? "English reply this turn." : "—";
      note.classList.remove("hidden");
      punjabiCol.querySelector(".roman").classList.add("hidden");
    }
    if (!cols.punjabiScript) {
      punjabiCol.querySelector(".gurmukhi").classList.add("hidden");
    }

    const englishCol = document.createElement("div");
    englishCol.className = "reply-col english-col";
    englishCol.innerHTML = '<p class="col-head">English</p><p class="english"></p><p class="col-note hidden"></p>';
    englishCol.querySelector(".english").textContent = cols.english;
    if (!cols.english) {
      const note = englishCol.querySelector(".col-note");
      note.textContent = "—";
      note.classList.remove("hidden");
      englishCol.querySelector(".english").classList.add("hidden");
    }

    split.appendChild(punjabiCol);
    split.appendChild(englishCol);
    bubble.appendChild(split);

    if (cols.tip) {
      const coachEl = document.createElement("p");
      coachEl.className = "coach";
      coachEl.textContent = cols.tip;
      bubble.appendChild(coachEl);
    }

    renderWordBreakdown(bubble, reply.wordBreakdown);

    const actions = document.createElement("div");
    actions.className = "reply-actions";

    const replayBtn = document.createElement("button");
    replayBtn.type = "button";
    replayBtn.className = "mini-btn";
    replayBtn.textContent = "Replay";
    replayBtn.addEventListener("click", async () => {
      unlockAudioPlayback();
      stopAudio();
      replayBtn.disabled = true;
      replayBtn.textContent = "Playing…";
      try {
        const spoken = String(reply.ttsText || reply.spokenText || cols.punjabiScript || cols.punjabi || "").trim();
        await speakText({
          text: spoken,
          pace: state.talkPace,
          languageCode: reply.ttsLanguage === "en-IN" ? "en-IN" : "pa-IN",
          chunked: false,
        });
      } finally {
        replayBtn.disabled = false;
        replayBtn.textContent = "Replay";
      }
    });
    actions.appendChild(replayBtn);

    if ((cols.punjabi || cols.punjabiScript) && !reply.breakdownTurn) {
      const breakdownBtn = document.createElement("button");
      breakdownBtn.type = "button";
      breakdownBtn.className = "mini-btn";
      breakdownBtn.textContent = "Break down";
      breakdownBtn.addEventListener("click", () => {
        const phrase = cols.punjabi || cols.punjabiScript;
        submitTalk({ transcript: `Break down "${phrase}" word by word`, breakdown: true });
      });
      actions.appendChild(breakdownBtn);
    }

    if (reply.lesson && reply.lesson.id) {
      const viewLessonBtn = document.createElement("button");
      viewLessonBtn.type = "button";
      viewLessonBtn.className = "mini-btn accent";
      viewLessonBtn.textContent = "View lesson →";
      viewLessonBtn.addEventListener("click", () => {
        focusLessonCard(reply.lesson.id);
      });
      actions.appendChild(viewLessonBtn);
    }

    bubble.appendChild(actions);
    els.thread.appendChild(bubble);
    els.thread.scrollTop = els.thread.scrollHeight;
    return bubble;
  }

  bubble.innerHTML = '<p class="who"></p><p class="roman"></p><p class="gurmukhi"></p>';
  bubble.querySelector(".who").textContent = who;
  bubble.querySelector(".roman").textContent = roman || "";
  const gEl = bubble.querySelector(".gurmukhi");
  if (gurmukhi) gEl.textContent = gurmukhi;
  else gEl.classList.add("hidden");
  els.thread.appendChild(bubble);
  els.thread.scrollTop = els.thread.scrollHeight;
  return bubble;
}

function addWelcomeBubble() {
  els.thread.innerHTML = "";
  state.talkHistory = [];
  const opener = {
    spokenText: "Sat sri akaal Clayton! What do you want to talk about today? ਅੱਜ ਕੀ ਹਾਲ ਹੈ?",
    ttsText: "Sat sri akaal Clayton! What do you want to talk about today? ਅੱਜ ਕੀ ਹਾਲ ਹੈ?",
    ttsLanguage: "pa-IN",
    punjabiRoman: "ajj ki haal hai?",
    punjabiGurmukhi: "ਅੱਜ ਕੀ ਹਾਲ ਹੈ?",
    englishTranslation: "Sat sri akaal Clayton! What do you want to talk about today? How are things today?",
    coachingTip: "",
    wordBreakdown: [],
    breakdownTurn: false,
  };
  addBubble({ who: "Sartaj", reply: opener });
}

// ---------------- Lessons Panel ----------------

function updateLessonCounts({ pulse = false } = {}) {
  const count = String(state.lessons.length);
  els.lessonsCount.textContent = count;
  els.mobileLessonsBadge.textContent = count;
  if (pulse) {
    els.mobileLessonsBadge.classList.remove("pulse");
    void els.mobileLessonsBadge.offsetWidth;
    els.mobileLessonsBadge.classList.add("pulse");
  }
}

function focusLessonCard(lessonId) {
  switchMobileTab("lessons");
  const card = els.lessonsList.querySelector(`[data-lesson-id="${CSS.escape(lessonId)}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "nearest" });
  card.classList.add("highlight");
  setTimeout(() => card.classList.remove("highlight"), 2000);
}

function addLessonToPanel(lesson, { highlight = true } = {}) {
  if (!lesson || !Array.isArray(lesson.items) || !lesson.items.length) return;
  state.lessons = [lesson, ...state.lessons.filter((l) => l.id !== lesson.id)].slice(0, 25);
  saveLessons();
  renderLessons(highlight ? lesson.id : null);
  updateLessonCounts({ pulse: true });
}

function deleteLesson(lessonId) {
  if (state.playingLessonId === lessonId) stopAudio();
  state.lessons = state.lessons.filter((l) => l.id !== lessonId);
  saveLessons();
  renderLessons();
  updateLessonCounts();
}

function practiceLessonItem(item) {
  unlockAudioPlayback();
  stopAudio();
  switchMobileTab("chat");

  const roman = item.punjabiRoman || "";
  const gurmukhi = item.punjabiGurmukhi || "";
  const english = item.english || "";
  const spoken = `Let's practice this one! Try saying: ${gurmukhi || roman}।`;

  const promptReply = {
    spokenText: spoken,
    ttsText: spoken,
    ttsLanguage: "pa-IN",
    punjabiRoman: roman,
    punjabiGurmukhi: gurmukhi,
    englishTranslation: `Let's practice this one! "${english}" — tap the mic and repeat it back to me.`,
    coachingTip: item.note || "",
    wordBreakdown: [],
    breakdownTurn: false,
    practiceTarget: { roman, gurmukhi },
  };

  addBubble({ who: "Sartaj", reply: promptReply });
  state.talkHistory.push({
    role: "assistant",
    content: spoken,
    punjabiRoman: roman,
    punjabiGurmukhi: gurmukhi,
    englishTranslation: english,
    practiceTarget: { roman, gurmukhi },
  });
  if (state.talkHistory.length > 16) state.talkHistory = state.talkHistory.slice(-16);

  speakText({
    text: gurmukhi || roman,
    gurmukhi,
    pace: state.talkPace,
    languageCode: "pa-IN",
    chunked: false,
  });
}

async function speakFullLesson(lesson, playBtn, cardEl) {
  unlockAudioPlayback();
  if (state.playingLessonId === lesson.id) {
    stopAudio();
    return;
  }
  stopAudio();
  const token = ++state.lessonPlayToken;
  state.playingLessonId = lesson.id;
  playBtn.classList.add("playing");
  playBtn.textContent = "Stop";

  const itemEls = cardEl.querySelectorAll(".lesson-item");
  try {
    for (let i = 0; i < lesson.items.length; i += 1) {
      if (token !== state.lessonPlayToken) break;
      const item = lesson.items[i];
      itemEls.forEach((el, idx) => el.classList.toggle("speaking-now", idx === i));
      itemEls[i]?.scrollIntoView({ behavior: "smooth", block: "nearest" });

      await speakText({
        text: item.punjabiGurmukhi || item.punjabiRoman,
        gurmukhi: item.punjabiGurmukhi,
        pace: state.talkPace,
        languageCode: "pa-IN",
        chunked: false,
      });
      if (token !== state.lessonPlayToken) break;

      // Brief Pimsleur-style repeat pause between phrases.
      await new Promise((resolve) => setTimeout(resolve, 1400));
    }
  } finally {
    if (token === state.lessonPlayToken) {
      stopLessonPlayback();
    }
  }
}

function renderLessons(highlightId = null) {
  els.lessonsList.innerHTML = "";
  if (!state.lessons.length) {
    const empty = document.createElement("div");
    empty.className = "lessons-empty";
    empty.innerHTML = `
      <h3>Your custom lessons live here</h3>
      <p>Tell Sartaj in chat what you want to practice, or tap a starter topic below to build a speakable lesson in seconds.</p>
      <div class="quick-topics"></div>
    `;
    const chipsWrap = empty.querySelector(".quick-topics");
    for (const topic of QUICK_TOPICS) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "topic-chip";
      chip.textContent = topic;
      chip.addEventListener("click", () => {
        els.lessonTopicInput.value = topic;
        generateLessonFromBar(topic);
      });
      chipsWrap.appendChild(chip);
    }
    els.lessonsList.appendChild(empty);
    return;
  }

  for (const lesson of state.lessons) {
    const card = document.createElement("article");
    card.className = "lesson-card" + (highlightId === lesson.id ? " highlight" : "");
    card.dataset.lessonId = lesson.id;

    const head = document.createElement("div");
    head.className = "lesson-card-head";

    const headTop = document.createElement("div");
    headTop.className = "lesson-head-top";
    const meta = document.createElement("div");

    const levelEl = document.createElement("span");
    levelEl.className = "lesson-level";
    levelEl.textContent = lesson.level || "Intermediate";
    meta.appendChild(levelEl);

    const titleEl = document.createElement("h3");
    titleEl.className = "lesson-title";
    titleEl.textContent = lesson.title || "Custom Punjabi Lesson";
    meta.appendChild(titleEl);

    if (lesson.summary) {
      const sumEl = document.createElement("p");
      sumEl.className = "lesson-summary";
      sumEl.textContent = lesson.summary;
      meta.appendChild(sumEl);
    }
    headTop.appendChild(meta);
    head.appendChild(headTop);

    const headActions = document.createElement("div");
    headActions.className = "lesson-head-actions";

    const playAllBtn = document.createElement("button");
    playAllBtn.type = "button";
    playAllBtn.className = "lesson-play-btn";
    playAllBtn.textContent = "Speak full lesson";
    playAllBtn.addEventListener("click", () => speakFullLesson(lesson, playAllBtn, card));
    headActions.appendChild(playAllBtn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "lesson-delete-btn";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => deleteLesson(lesson.id));
    headActions.appendChild(delBtn);

    head.appendChild(headActions);
    card.appendChild(head);

    const ul = document.createElement("ul");
    ul.className = "lesson-items";

    for (const item of lesson.items) {
      const li = document.createElement("li");
      li.className = "lesson-item";

      const romanEl = document.createElement("p");
      romanEl.className = "lesson-item-roman";
      romanEl.textContent = item.punjabiRoman || "";
      li.appendChild(romanEl);

      if (item.punjabiGurmukhi) {
        const gEl = document.createElement("p");
        gEl.className = "lesson-item-gurmukhi gurmukhi";
        gEl.textContent = item.punjabiGurmukhi;
        li.appendChild(gEl);
      }

      if (item.english) {
        const engEl = document.createElement("p");
        engEl.className = "lesson-item-english";
        engEl.textContent = item.english;
        li.appendChild(engEl);
      }

      if (item.note) {
        const noteEl = document.createElement("p");
        noteEl.className = "lesson-item-note";
        noteEl.textContent = item.note;
        li.appendChild(noteEl);
      }

      const itemActions = document.createElement("div");
      itemActions.className = "lesson-item-actions";

      const speakBtn = document.createElement("button");
      speakBtn.type = "button";
      speakBtn.className = "mini-btn";
      speakBtn.textContent = "Speak";
      speakBtn.addEventListener("click", async () => {
        unlockAudioPlayback();
        stopAudio();
        speakBtn.disabled = true;
        speakBtn.textContent = "Speaking…";
        li.classList.add("speaking-now");
        try {
          await speakText({
            text: item.punjabiGurmukhi || item.punjabiRoman,
            gurmukhi: item.punjabiGurmukhi,
            pace: state.talkPace,
            languageCode: "pa-IN",
            chunked: false,
          });
        } finally {
          speakBtn.disabled = false;
          speakBtn.textContent = "Speak";
          li.classList.remove("speaking-now");
        }
      });
      itemActions.appendChild(speakBtn);

      const practiceBtn = document.createElement("button");
      practiceBtn.type = "button";
      practiceBtn.className = "mini-btn accent";
      practiceBtn.textContent = "Practice";
      practiceBtn.addEventListener("click", () => practiceLessonItem(item));
      itemActions.appendChild(practiceBtn);

      li.appendChild(itemActions);
      ul.appendChild(li);
    }

    card.appendChild(ul);
    els.lessonsList.appendChild(card);
  }

  if (highlightId) {
    setTimeout(() => {
      const card = els.lessonsList.querySelector(`[data-lesson-id="${CSS.escape(highlightId)}"]`);
      if (card) card.classList.remove("highlight");
    }, 2200);
  }
}

async function generateLessonFromBar(rawTopic) {
  const topic = String(rawTopic || els.lessonTopicInput.value || "").trim();
  if (!topic) return;
  els.makeLessonBtn.disabled = true;
  els.lessonTopicInput.disabled = true;
  els.lessonStatus.textContent = `Building lesson on "${topic}"…`;
  els.lessonStatus.classList.remove("hidden");
  try {
    const response = await fetch("/api/lesson", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        topic,
        level: "Intermediate",
        count: 5,
        history: state.talkHistory.slice(-6),
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not create lesson.");
    if (data.lesson) {
      addLessonToPanel(data.lesson, { highlight: true });
      els.lessonTopicInput.value = "";
      els.lessonStatus.classList.add("hidden");
    }
  } catch (err) {
    els.lessonStatus.textContent = err.message || "Could not build that lesson.";
  } finally {
    els.makeLessonBtn.disabled = false;
    els.lessonTopicInput.disabled = false;
  }
}

// ---------------- Free Chat Submit ----------------

function isBlankTranscript(text) {
  return !String(text || "").replace(/[\s.,!?…-]+/g, "").trim();
}

async function submitTalk({ blob, transcript, handsFree = false, token = 0, breakdown = false }) {
  if (state.busy) return { outcome: "busy" };
  state.busy = true;
  const stale = () => handsFree && (!hf.active || token !== hf.token);

  try {
    const heard = String(transcript || "").trim();
    if (!state.live && !heard) {
      if (!handsFree) els.talkStatus.textContent = "Demo mode: type your message below.";
      return { outcome: "empty" };
    }

    const form = new FormData();
    if (heard) form.set("transcript", heard);
    if (blob) form.set("audio", blob, blob.type.includes("mp4") ? "speech.mp4" : "speech.webm");
    form.set("history", JSON.stringify(state.talkHistory));
    const lastTutor = [...state.talkHistory].reverse().find((t) => t.role === "assistant");
    if (lastTutor?.practiceTarget) {
      form.set("targetPhrase", JSON.stringify(lastTutor.practiceTarget));
    }
    form.set("pace", String(state.talkPace));
    // Decouple text from audio so Sartaj's reply & any lesson appear immediately!
    form.set("deferAudio", "true");

    if (!handsFree) {
      els.talkStatus.textContent = breakdown ? "Breaking down sentence…" : "Sartaj is thinking…";
    }

    const response = await fetch("/api/converse", {
      method: "POST",
      body: form,
      signal: handsFree ? hf.abortController?.signal : undefined,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Sartaj could not reply.");
    if (stale()) return { outcome: "cancelled" };

    if (handsFree && isBlankTranscript(data.heardRoman || heard) && isBlankTranscript(data.heardGurmukhi)) {
      return { outcome: "empty" };
    }

    addBubble({
      who: "You",
      roman: data.heardRoman || heard || "…",
      gurmukhi: data.heardGurmukhi || "",
      mine: true,
    });

    if (data.lesson) {
      addLessonToPanel(data.lesson, { highlight: true });
    }

    addBubble({
      who: "Sartaj",
      reply: data,
      mine: false,
    });

    state.talkHistory.push({ role: "user", content: data.heardRoman || heard });
    state.talkHistory.push({
      role: "assistant",
      content: data.spokenText || data.replyRoman || "",
      punjabiRoman: data.punjabiRoman || "",
      punjabiGurmukhi: data.punjabiGurmukhi || "",
      englishTranslation: data.englishTranslation || "",
      practiceTarget: data.practiceTarget || null,
    });
    if (state.talkHistory.length > 16) state.talkHistory = state.talkHistory.slice(-16);

    if (handsFree) {
      setHandsFreeState("speaking");
      await playReplyAudio(data, { useShared: true });
      return { outcome: stale() ? "cancelled" : "ok" };
    }

    els.talkStatus.textContent = "Tap mic to speak";
    await playReplyAudio(data, { useShared: false });
    return { outcome: "ok" };
  } catch (error) {
    if (stale()) return { outcome: "cancelled" };
    if (!handsFree) els.talkStatus.textContent = error.message || "Could not reach Sartaj.";
    return { outcome: "error", message: error.message };
  } finally {
    state.busy = false;
  }
}

// ---------------- Voice Recording (Push-to-Talk) ----------------

function pickMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function createCompactRecorder(stream) {
  const mimeType = pickMimeType();
  const opts = {};
  if (mimeType) opts.mimeType = mimeType;
  opts.audioBitsPerSecond = 24000;
  try {
    return new MediaRecorder(stream, opts);
  } catch {
    return mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  }
}

function formatTime(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

async function startRecording() {
  unlockAudioPlayback();
  stopAudio();
  if (hf.active) stopHandsFree();
  if (!navigator.mediaDevices?.getUserMedia) {
    els.talkStatus.textContent = "Mic unavailable in this browser. Type below instead.";
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.mediaStream = stream;
    state.chunks = [];
    const recorder = createCompactRecorder(stream);
    state.recorder = recorder;
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) state.chunks.push(ev.data);
    };
    recorder.onstop = () => {
      const mime = recorder.mimeType || "audio/webm";
      const blob = new Blob(state.chunks, { type: mime });
      cleanupRecordingStream();
      if (blob.size > 400) submitTalk({ blob });
      else els.talkStatus.textContent = "Recording was too short. Try again.";
    };
    recorder.start(100);
    state.recording = true;
    state.recordStartedAt = Date.now();
    els.talkMicBtn.classList.add("recording");
    els.talkMicBtn.setAttribute("aria-pressed", "true");
    els.talkStatus.textContent = "Listening… tap again to send";
    els.talkTimer.textContent = "0:00";
    clearInterval(state.timerInterval);
    state.timerInterval = setInterval(() => {
      els.talkTimer.textContent = formatTime(Date.now() - state.recordStartedAt);
    }, 250);
  } catch {
    els.talkStatus.textContent = "Microphone access was blocked.";
  }
}

function cleanupRecordingStream() {
  clearInterval(state.timerInterval);
  state.timerInterval = null;
  state.recording = false;
  els.talkMicBtn.classList.remove("recording");
  els.talkMicBtn.setAttribute("aria-pressed", "false");
  els.talkTimer.textContent = "0:00";
  if (state.mediaStream) {
    state.mediaStream.getTracks().forEach((t) => t.stop());
    state.mediaStream = null;
  }
  state.recorder = null;
}

function stopRecording() {
  if (!state.recording || !state.recorder) return;
  try {
    state.recorder.stop();
  } catch {
    cleanupRecordingStream();
  }
}

// ---------------- Hands-Free VAD Mode ----------------

function setHandsFreeState(phase, customText) {
  hf.phase = phase;
  els.handsFreePill.dataset.state = phase;
  els.handsFreePillText.textContent = customText || HF_LABELS[phase] || "";
}

function syncHandsFreeUi() {
  els.handsFreeBtn.classList.toggle("active", hf.active);
  els.handsFreeBtn.setAttribute("aria-pressed", String(hf.active));
  els.handsFreeBtnLabel.textContent = hf.active ? "Stop hands-free" : "Hands-free";
  els.handsFreePill.classList.toggle("hidden", !hf.active);
  els.talkMicBtn.disabled = hf.active;
}

function measureRms() {
  if (!hf.analyser || !hf.dataArray) return 0;
  hf.analyser.getByteTimeDomainData(hf.dataArray);
  let sum = 0;
  for (let i = 0; i < hf.dataArray.length; i += 1) {
    const v = (hf.dataArray[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / hf.dataArray.length);
}

function clearHandsFreeTimers() {
  clearInterval(hf.pollTimer);
  hf.pollTimer = null;
  clearTimeout(hf.resumeTimer);
  hf.resumeTimer = null;
}

function stopHandsFreeRecorderSilently() {
  if (!hf.recorder) return;
  try {
    hf.recorder.onstop = null;
    if (hf.recorder.state !== "inactive") hf.recorder.stop();
  } catch {}
  hf.recorder = null;
}

function stopHandsFree() {
  hf.active = false;
  hf.token += 1;
  clearHandsFreeTimers();
  stopHandsFreeRecorderSilently();
  if (hf.abortController) {
    try { hf.abortController.abort(); } catch {}
    hf.abortController = null;
  }
  stopAudio();
  if (hf.stream) {
    hf.stream.getTracks().forEach((t) => t.stop());
    hf.stream = null;
  }
  if (hf.audioCtx) {
    try { hf.audioCtx.close(); } catch {}
    hf.audioCtx = null;
  }
  hf.analyser = null;
  hf.dataArray = null;
  setHandsFreeState("idle");
  syncHandsFreeUi();
  els.talkStatus.textContent = "Tap mic to speak";
}

function scheduleHandsFreeListen(token, delayMs = HF_ECHO_SETTLE_MS) {
  clearTimeout(hf.resumeTimer);
  hf.resumeTimer = setTimeout(() => {
    if (!hf.active || token !== hf.token) return;
    startHandsFreeListenCycle(token);
  }, delayMs);
}

async function startHandsFree() {
  unlockAudioPlayback();
  stopAudio();
  if (state.recording) stopRecording();
  if (!navigator.mediaDevices?.getUserMedia) {
    els.talkStatus.textContent = "Mic unavailable for hands-free mode.";
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioCtx();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);

    hf.active = true;
    hf.token += 1;
    hf.stream = stream;
    hf.audioCtx = audioCtx;
    hf.analyser = analyser;
    hf.dataArray = new Uint8Array(analyser.fftSize);
    syncHandsFreeUi();
    setHandsFreeState("calibrating");

    const token = hf.token;
    const samples = [];
    const calStart = Date.now();
    const calInterval = setInterval(() => {
      if (!hf.active || token !== hf.token) {
        clearInterval(calInterval);
        return;
      }
      samples.push(measureRms());
      if (Date.now() - calStart >= HF_CALIBRATE_MS) {
        clearInterval(calInterval);
        const avg = samples.reduce((a, b) => a + b, 0) / Math.max(1, samples.length);
        hf.noiseFloor = Math.max(0.012, Math.min(0.06, avg));
        startHandsFreeListenCycle(token);
      }
    }, 40);
  } catch {
    els.talkStatus.textContent = "Microphone access was blocked.";
    stopHandsFree();
  }
}

function startHandsFreeListenCycle(token) {
  if (!hf.active || token !== hf.token || !hf.stream) return;
  clearHandsFreeTimers();
  stopHandsFreeRecorderSilently();
  setHandsFreeState("listening");

  hf.chunks = [];
  const recorder = createCompactRecorder(hf.stream);
  hf.recorder = recorder;
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) hf.chunks.push(ev.data);
  };
  recorder.start(100);

  const cycleStart = Date.now();
  let speechStart = 0;
  let lastLoudAt = 0;
  let speakingConfirmed = false;
  const threshold = Math.max(0.022, hf.noiseFloor * 2.15);

  hf.pollTimer = setInterval(() => {
    if (!hf.active || token !== hf.token) {
      clearHandsFreeTimers();
      return;
    }
    const now = Date.now();
    const rms = measureRms();

    if (rms > threshold) {
      lastLoudAt = now;
      if (!speechStart) speechStart = now;
      if (!speakingConfirmed && now - speechStart >= HF_SPEECH_CONFIRM_MS) {
        speakingConfirmed = true;
        setHandsFreeState("hearing");
      }
    } else if (!speakingConfirmed && speechStart && now - lastLoudAt > 180) {
      speechStart = 0;
    }

    if (speakingConfirmed && (now - lastLoudAt >= HF_SILENCE_MS || now - speechStart >= HF_MAX_TURN_MS)) {
      clearHandsFreeTimers();
      recorder.onstop = () => {
        const mime = recorder.mimeType || "audio/webm";
        const blob = new Blob(hf.chunks, { type: mime });
        finishHandsFreeTurn(blob, token);
      };
      try { recorder.stop(); } catch {}
      return;
    }

    if (!speakingConfirmed && now - cycleStart >= HF_IDLE_RESET_MS) {
      // Restart buffer periodically while idle so recordings stay tiny.
      startHandsFreeListenCycle(token);
    }
  }, HF_POLL_MS);
}

async function finishHandsFreeTurn(blob, token) {
  if (!hf.active || token !== hf.token) return;
  if (!blob || blob.size < 500) {
    scheduleHandsFreeListen(token, 120);
    return;
  }
  hf.abortController = new AbortController();
  setHandsFreeState("thinking");
  const result = await submitTalk({ blob, handsFree: true, token });
  hf.abortController = null;
  if (!hf.active || token !== hf.token) return;
  if (result.outcome === "cancelled") return;
  scheduleHandsFreeListen(token, HF_ECHO_SETTLE_MS);
}

// ---------------- Boot & Event Wiring ----------------

function initTalkSpeed() {
  let saved = 1.0;
  try {
    const raw = localStorage.getItem(TALK_PACE_KEY);
    if (raw !== null) saved = clampTalkPace(raw);
  } catch {}
  state.talkPace = saved;
  els.talkSpeed.value = String(saved);
  els.talkSpeedValue.textContent = `${saved.toFixed(2)}x`;
  els.talkSpeed.addEventListener("input", () => {
    const pace = clampTalkPace(els.talkSpeed.value);
    state.talkPace = pace;
    els.talkSpeedValue.textContent = `${pace.toFixed(2)}x`;
    try { localStorage.setItem(TALK_PACE_KEY, String(pace)); } catch {}
  });
}

function wireEvents() {
  els.gurmukhiToggle.addEventListener("click", () => {
    state.showGurmukhi = !state.showGurmukhi;
    applyGurmukhiPreference();
    try { localStorage.setItem(GURMUKHI_KEY, state.showGurmukhi ? "1" : "0"); } catch {}
  });

  els.tabChat.addEventListener("click", () => switchMobileTab("chat"));
  els.tabLessons.addEventListener("click", () => switchMobileTab("lessons"));

  els.clearChatBtn.addEventListener("click", () => {
    stopAudio();
    addWelcomeBubble();
  });

  els.talkForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    unlockAudioPlayback();
    const text = els.talkTranscript.value.trim();
    if (!text) return;
    els.talkTranscript.value = "";
    submitTalk({ transcript: text });
  });

  els.talkMicBtn.addEventListener("click", () => {
    if (state.recording) stopRecording();
    else startRecording();
  });

  els.handsFreeBtn.addEventListener("click", () => {
    if (hf.active) stopHandsFree();
    else startHandsFree();
  });

  els.lessonForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    generateLessonFromBar();
  });
}

async function boot() {
  try {
    const savedG = localStorage.getItem(GURMUKHI_KEY);
    if (savedG === "0") state.showGurmukhi = false;
  } catch {}
  applyGurmukhiPreference();
  initTalkSpeed();
  wireEvents();

  state.lessons = loadLessons();
  renderLessons();
  updateLessonCounts();
  addWelcomeBubble();

  try {
    const res = await fetch("/api/status");
    const info = await res.json();
    state.live = Boolean(info.live);
    state.brain = info.brain || "sarvam";
    state.chatModel = info.models?.chat || "";
    if (state.live) {
      const label = state.brain === "xai" ? "Live · Grok" : "Live · Sarvam";
      els.statusPill.textContent = label;
      els.statusPill.classList.remove("demo");
      els.modeBanner.classList.add("hidden");
    } else {
      els.statusPill.textContent = "Demo mode";
      els.statusPill.classList.add("demo");
      els.modeBanner.textContent = "Demo mode — add SARVAM_API_KEY (and optional XAI_API_KEY) for live voice and tutoring.";
      els.modeBanner.classList.remove("hidden");
    }
  } catch {
    els.statusPill.textContent = "Offline";
    els.statusPill.classList.add("demo");
  }
}

boot();
