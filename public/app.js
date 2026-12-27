const STORAGE_KEY = "sartaj-progress-v1";

const state = {
  live: false,
  gurmukhi: false,
  tracks: [],
  opener: null,
  trackId: null,
  index: 0,
  hintOn: false,
  recording: false,
  mediaRecorder: null,
  chunks: [],
  stream: null,
  startedAt: 0,
  timerId: null,
  maxTimer: null,
  lastResult: null,
  talkHistory: [],
  talkRequestInFlight: false,
  talkPace: 1,
  audio: null,
  busy: false,
};

const els = {
  backBtn: document.getElementById("backBtn"),
  gurmukhiToggle: document.getElementById("gurmukhiToggle"),
  modeBanner: document.getElementById("modeBanner"),
  homeView: document.getElementById("homeView"),
  practiceView: document.getElementById("practiceView"),
  talkView: document.getElementById("talkView"),
  trackList: document.getElementById("trackList"),
  practiceTrackLabel: document.getElementById("practiceTrackLabel"),
  practiceCount: document.getElementById("practiceCount"),
  practiceMeter: document.getElementById("practiceMeter"),
  englishPrompt: document.getElementById("englishPrompt"),
  focusLine: document.getElementById("focusLine"),
  modelRoman: document.getElementById("modelRoman"),
  modelGurmukhi: document.getElementById("modelGurmukhi"),
  hintBtn: document.getElementById("hintBtn"),
  hintText: document.getElementById("hintText"),
  playNormalBtn: document.getElementById("playNormalBtn"),
  playSlowBtn: document.getElementById("playSlowBtn"),
  recordStatus: document.getElementById("recordStatus"),
  micBtn: document.getElementById("micBtn"),
  recordTimer: document.getElementById("recordTimer"),
  demoForm: document.getElementById("demoForm"),
  demoTranscript: document.getElementById("demoTranscript"),
  resultCard: document.getElementById("resultCard"),
  verdictLabel: document.getElementById("verdictLabel"),
  scoreLine: document.getElementById("scoreLine"),
  heardRoman: document.getElementById("heardRoman"),
  heardGurmukhi: document.getElementById("heardGurmukhi"),
  whatWasRight: document.getElementById("whatWasRight"),
  corrections: document.getElementById("corrections"),
  replayCoachBtn: document.getElementById("replayCoachBtn"),
  replayModelBtn: document.getElementById("replayModelBtn"),
  tryAgainBtn: document.getElementById("tryAgainBtn"),
  nextBtn: document.getElementById("nextBtn"),
  thread: document.getElementById("thread"),
  talkStatus: document.getElementById("talkStatus"),
  talkMicBtn: document.getElementById("talkMicBtn"),
  talkTimer: document.getElementById("talkTimer"),
  talkDemoForm: document.getElementById("talkDemoForm"),
  talkTranscript: document.getElementById("talkTranscript"),
  handsFreeBtn: document.getElementById("handsFreeBtn"),
  handsFreeBtnLabel: document.getElementById("handsFreeBtnLabel"),
  handsFreePill: document.getElementById("handsFreePill"),
  handsFreePillText: document.getElementById("handsFreePillText"),
};

function loadProgress() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || { tracks: {}, gurmukhi: false };
  } catch {
    return { tracks: {}, gurmukhi: false };
  }
}

function saveProgress(progress) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
}

function trackProgress(trackId) {
  const progress = loadProgress();
  if (!progress.tracks[trackId]) {
    progress.tracks[trackId] = { completed: [], index: 0, turns: 0 };
  }
  return progress;
}

function currentTrack() {
  return state.tracks.find((track) => track.id === state.trackId);
}

function currentItem() {
  const track = currentTrack();
  return track ? track.items[state.index] : null;
}

function showView(name) {
  els.homeView.classList.toggle("hidden", name !== "home");
  els.practiceView.classList.toggle("hidden", name !== "practice");
  els.talkView.classList.toggle("hidden", name !== "talk");
  els.backBtn.classList.toggle("hidden", name === "home");
}

function applyGurmukhi() {
  els.gurmukhiToggle.setAttribute("aria-pressed", String(state.gurmukhi));
  document.querySelectorAll(".gurmukhi").forEach((node) => {
    const hasText = Boolean(node.textContent.trim());
    node.classList.toggle("hidden", !state.gurmukhi || !hasText);
  });
}

function setBanner() {
  if (state.live) {
    els.modeBanner.classList.add("hidden");
    els.demoForm.classList.add("hidden");
    els.talkDemoForm.classList.add("hidden");
    return;
  }
  els.modeBanner.textContent =
    "Demo mode: Sartaj can still play and coach. Add SARVAM_API_KEY on the server for live Punjabi listening and voice.";
  els.modeBanner.classList.remove("hidden");
  els.demoForm.classList.remove("hidden");
  els.talkDemoForm.classList.remove("hidden");
}

function renderHome() {
  const progress = loadProgress();
  els.trackList.innerHTML = "";
  for (const track of state.tracks) {
    const saved = progress.tracks[track.id] || { completed: [] };
    const done = saved.completed.length;
    const button = document.createElement("button");
    button.className = "track";
    button.type = "button";
    button.innerHTML = `
      <p class="kicker">Track ${track.number}</p>
      <h3>${track.title}</h3>
      <p>${track.blurb}</p>
      <div class="track-meta"><span>${done} / ${track.itemCount} practiced</span><span>Open</span></div>
    `;
    button.addEventListener("click", () => openTrack(track.id));
    els.trackList.appendChild(button);
  }

  const talk = document.createElement("button");
  talk.className = "track";
  talk.type = "button";
  const turns = progress.tracks.talk?.turns || 0;
  talk.innerHTML = `
    <p class="kicker">Track 4</p>
    <h3>Free Conversation</h3>
    <p>Open back-and-forth speaking with Sartaj, in Punjabi with a short English note.</p>
    <div class="track-meta"><span>${turns} turns</span><span>Open</span></div>
  `;
  talk.addEventListener("click", openTalk);
  els.trackList.appendChild(talk);
}

function openTrack(trackId) {
  const progress = trackProgress(trackId);
  const track = state.tracks.find((entry) => entry.id === trackId);
  state.trackId = trackId;
  state.index = Math.min(progress.tracks[trackId].index || 0, track.items.length - 1);
  state.hintOn = false;
  state.lastResult = null;
  showView("practice");
  renderPractice();
}

function renderPractice() {
  const track = currentTrack();
  const item = currentItem();
  if (!track || !item) return;
  els.practiceTrackLabel.textContent = `Track ${track.number} · ${track.title}`;
  els.practiceCount.textContent = `${state.index + 1} / ${track.items.length}`;
  els.practiceMeter.style.width = `${((state.index + 1) / track.items.length) * 100}%`;
  els.englishPrompt.textContent = item.english;
  els.focusLine.textContent = item.focus;
  els.modelRoman.textContent = item.roman;
  els.modelGurmukhi.textContent = item.gurmukhi;
  els.hintText.textContent = item.hint;
  els.hintText.classList.toggle("hidden", !state.hintOn);
  els.hintBtn.textContent = state.hintOn ? "Hide hint" : "Show hint";
  els.resultCard.classList.add("hidden");
  els.recordStatus.textContent = "Tap to speak";
  els.recordTimer.textContent = "0:00";
  els.demoTranscript.value = "";
  applyGurmukhi();
}

function openTalk() {
  state.trackId = "talk";
  showView("talk");
  // No scripted opener: leave the thread as is so Clayton can tap the mic and start talking.
  applyGurmukhi();
}

const GURMUKHI_CHARS = /[\u0A00-\u0A7F]/;

// Work out the Punjabi (left) and English (right) columns for a Sartaj reply.
function replyColumnsFor(data) {
  const roman = String(data.replyRoman || "").trim();
  const gurmukhi = String(data.replyGurmukhi || "").trim();
  const coach = String(data.coachingEnglish || "").trim();
  const hasServerColumns = typeof data.replyIsEnglish === "boolean";
  const englishReply = hasServerColumns ? data.replyIsEnglish : data.replyLanguage === "en-IN";
  let punjabi = String(data.punjabiRoman || "").trim();
  let punjabiScript = String(data.punjabiGurmukhi || "").trim();
  let english = String(data.englishTranslation || "").trim();
  if (hasServerColumns) {
    if (!english) english = englishReply ? roman || coach : coach;
  } else if (englishReply) {
    if (!english) english = roman || coach;
  } else if (!english) {
    english = coach;
  }
  // The left column shows ONLY the Punjabi phrase. Never fall back to replyRoman /
  // spokenText / replyGurmukhi, which hold the English-framed line Sartaj speaks.
  if (!punjabi && !punjabiScript && !hasServerColumns) {
    // Older responses without column fields: use reply text only if it is Punjabi itself.
    if (GURMUKHI_CHARS.test(roman) && !/[A-Za-z]/.test(roman)) punjabiScript = roman;
  }
  // If the roman slot holds Gurmukhi script, show it as script instead.
  if (punjabi && GURMUKHI_CHARS.test(punjabi) && !/[A-Za-z]/.test(punjabi)) {
    if (!punjabiScript) punjabiScript = punjabi;
    punjabi = "";
  }
  if (punjabiScript && !GURMUKHI_CHARS.test(punjabiScript)) punjabiScript = "";
  let tip = String(data.coachingTip || "").trim();
  if (!tip && coach && coach !== english && coach.startsWith(english)) {
    tip = coach.slice(english.length).replace(/^[\s.:;,-]+/, "").trim();
  }
  return { punjabi, punjabiScript, english, englishReply, tip };
}

function cleanBreakdown(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => ({
      punjabi: String(item?.punjabi || "").trim(),
      gurmukhi: String(item?.gurmukhi || "").trim(),
      english: String(item?.english || "").trim(),
    }))
    .filter((item) => item.punjabi || item.gurmukhi);
}

// Word-by-word chip grid inside a Sartaj Track 4 reply.
function renderWordBreakdown(bubble, list) {
  const items = cleanBreakdown(list);
  if (!items.length) return;
  const box = document.createElement("div");
  box.className = "word-breakdown";
  const head = document.createElement("p");
  head.className = "word-breakdown-head";
  head.textContent = "Word-by-word";
  const grid = document.createElement("div");
  grid.className = "word-breakdown-grid";
  for (const item of items) {
    const chip = document.createElement("div");
    chip.className = "word-chip";
    const roman = document.createElement("span");
    roman.className = "word-chip-roman";
    roman.textContent = item.punjabi || item.gurmukhi;
    chip.appendChild(roman);
    if (item.gurmukhi && item.punjabi) {
      const script = document.createElement("span");
      script.className = "word-chip-gurmukhi";
      script.textContent = item.gurmukhi;
      chip.appendChild(script);
    }
    if (item.english) {
      const meaning = document.createElement("span");
      meaning.className = "word-chip-english";
      meaning.textContent = item.english;
      chip.appendChild(meaning);
    }
    grid.appendChild(chip);
  }
  box.append(head, grid);
  bubble.appendChild(box);
}

// Replay + Break down pills under every Sartaj Track 4 reply that has a Punjabi phrase.
function addReplyActions(bubble, reply, cols) {
  const roman = String(cols.punjabi || "").trim();
  const script = String(cols.punjabiScript || "").trim();
  const actions = document.createElement("div");
  actions.className = "reply-actions";

  const replay = document.createElement("button");
  replay.type = "button";
  replay.className = "reply-pill";
  replay.textContent = "Replay";
  replay.setAttribute("aria-label", "Replay what Sartaj said");
  replay.addEventListener("click", () => {
    replayTrack4Reply(reply);
  });
  actions.appendChild(replay);

  if (roman || script) {
    const breakdown = document.createElement("button");
    breakdown.type = "button";
    breakdown.className = "reply-pill breakdown-pill";
    breakdown.textContent = "Break down";
    breakdown.setAttribute("aria-label", "Break this sentence down word by word");
    breakdown.addEventListener("click", () => {
      const phrase = roman && script ? `${roman} (${script})` : roman || script;
      requestBreakdown(breakdown, phrase);
    });
    actions.appendChild(breakdown);
  }
  bubble.appendChild(actions);
}

function addBubble({ who, roman, gurmukhi, coach, mine, reply }) {
  const bubble = document.createElement("article");
  bubble.className = `bubble${mine ? " me" : ""}`;
  if (reply) {
    const cols = replyColumnsFor(reply);
    bubble.classList.add("split");
    bubble.innerHTML = `
      <p class="who"></p>
      <div class="reply-split">
        <div class="reply-col punjabi-col">
          <p class="col-head">Punjabi</p>
          <p class="roman"></p>
          <p class="gurmukhi"></p>
          <p class="col-note hidden"></p>
        </div>
        <div class="reply-col english-col">
          <p class="col-head">English</p>
          <p class="english"></p>
          <p class="col-note hidden"></p>
        </div>
      </div>
      ${cols.tip ? '<p class="coach"></p>' : ""}
    `;
    bubble.querySelector(".who").textContent = who;
    const punjabiCol = bubble.querySelector(".punjabi-col");
    const englishCol = bubble.querySelector(".english-col");
    punjabiCol.querySelector(".roman").textContent = cols.punjabi;
    punjabiCol.querySelector(".gurmukhi").textContent = cols.punjabiScript;
    if (!cols.punjabi && !cols.punjabiScript) {
      const note = punjabiCol.querySelector(".col-note");
      note.textContent = cols.englishReply ? "Sartaj answered in English this time." : "—";
      note.classList.remove("hidden");
      punjabiCol.querySelector(".roman").classList.add("hidden");
    }
    englishCol.querySelector(".english").textContent = cols.english;
    if (!cols.english) {
      const note = englishCol.querySelector(".col-note");
      note.textContent = "No English translation this turn.";
      note.classList.remove("hidden");
      englishCol.querySelector(".english").classList.add("hidden");
    }
    if (cols.tip) bubble.querySelector(".coach").textContent = cols.tip;
    renderWordBreakdown(bubble, reply.wordBreakdown);
    addReplyActions(bubble, reply, cols);
    els.thread.appendChild(bubble);
    applyGurmukhi();
    // In the side-by-side reply, always show the Gurmukhi under the roman Punjabi,
    // even when the global Gurmukhi toggle is off.
    const replyScript = punjabiCol.querySelector(".gurmukhi");
    if (cols.punjabiScript) replyScript.classList.remove("hidden");
    bubble.scrollIntoView({ behavior: "smooth", block: "end" });
    return;
  }
  bubble.innerHTML = `
    <p class="who">${who}</p>
    <p class="roman"></p>
    <p class="gurmukhi"></p>
    ${coach ? '<p class="coach"></p>' : ""}
  `;
  bubble.querySelector(".roman").textContent = roman || "";
  bubble.querySelector(".gurmukhi").textContent = gurmukhi || "";
  if (coach) bubble.querySelector(".coach").textContent = coach;
  els.thread.appendChild(bubble);
  applyGurmukhi();
  bubble.scrollIntoView({ behavior: "smooth", block: "end" });
}

function pickMimeType() {
  const types = [
    "audio/mp4",
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/ogg",
  ];
  if (!window.MediaRecorder) return "";
  return types.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function formatTime(ms) {
  const total = Math.floor(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function activeRecorderUi() {
  if (state.trackId === "talk") {
    return { button: els.talkMicBtn, status: els.talkStatus, timer: els.talkTimer };
  }
  return { button: els.micBtn, status: els.recordStatus, timer: els.recordTimer };
}

async function startRecording() {
  if (state.busy || state.recording) return;
  if (hf.active) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    activeRecorderUi().status.textContent = "This browser cannot record audio. Use the demo box if it is showing.";
    return;
  }
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
  } catch {
    activeRecorderUi().status.textContent = "Microphone permission is needed to practice speaking.";
    return;
  }

  const mimeType = pickMimeType();
  state.chunks = [];
  state.mediaRecorder = mimeType
    ? new MediaRecorder(state.stream, { mimeType })
    : new MediaRecorder(state.stream);
  state.mediaRecorder.addEventListener("dataavailable", (event) => {
    if (event.data && event.data.size) state.chunks.push(event.data);
  });
  state.mediaRecorder.addEventListener("stop", onRecordingStopped);
  state.mediaRecorder.start();
  state.recording = true;
  state.startedAt = Date.now();
  const ui = activeRecorderUi();
  ui.button.setAttribute("aria-pressed", "true");
  ui.button.setAttribute("aria-label", "Stop recording");
  ui.status.textContent = "Listening… tap to stop";
  state.timerId = setInterval(() => {
    ui.timer.textContent = formatTime(Date.now() - state.startedAt);
  }, 250);
  state.maxTimer = setTimeout(() => {
    if (state.recording) stopRecording();
  }, 25000);
}

function stopRecording() {
  if (!state.recording || !state.mediaRecorder) return;
  state.recording = false;
  clearInterval(state.timerId);
  clearTimeout(state.maxTimer);
  const ui = activeRecorderUi();
  ui.button.setAttribute("aria-pressed", "false");
  ui.button.setAttribute("aria-label", "Start recording");
  ui.status.textContent = state.trackId === "talk" ? "Thinking…" : "Checking your sentence…";
  if (state.mediaRecorder.state !== "inactive") state.mediaRecorder.stop();
  if (state.stream) {
    state.stream.getTracks().forEach((track) => track.stop());
    state.stream = null;
  }
}

async function onRecordingStopped() {
  const mimeType = state.mediaRecorder?.mimeType || state.chunks[0]?.type || "audio/webm";
  const blob = new Blob(state.chunks, { type: mimeType });
  state.chunks = [];
  if (!blob.size) {
    activeRecorderUi().status.textContent = "That recording was empty. Tap and try again.";
    return;
  }
  if (state.trackId === "talk") await submitTalk({ blob });
  else await submitPractice({ blob });
}

function speechRecognitionAvailable() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

function recognizeOnce() {
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Ctor) return Promise.resolve("");
  return new Promise((resolve) => {
    const recognition = new Ctor();
    recognition.lang = "pa-IN";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    const timer = setTimeout(() => {
      try { recognition.stop(); } catch { /* already stopped */ }
      resolve("");
    }, 4000);
    recognition.onresult = (event) => {
      clearTimeout(timer);
      resolve(event.results?.[0]?.[0]?.transcript || "");
    };
    recognition.onerror = () => {
      clearTimeout(timer);
      resolve("");
    };
    recognition.onend = () => {
      clearTimeout(timer);
    };
    try {
      recognition.start();
    } catch {
      clearTimeout(timer);
      resolve("");
    }
  });
}

async function submitPractice({ blob, transcript }) {
  const item = currentItem();
  if (!item || state.busy) return;
  state.busy = true;
  document.body.classList.add("busy");
  try {
    let heard = transcript || "";
    if (!state.live && !heard && blob && speechRecognitionAvailable()) {
      els.recordStatus.textContent = "Demo listening…";
      heard = await recognizeOnce();
    }
    if (!state.live && !heard) {
      els.recordStatus.textContent = "Demo mode could not hear the words. Type what you said below.";
      els.demoForm.classList.remove("hidden");
      els.demoTranscript.focus();
      return;
    }
    const form = new FormData();
    form.set("trackId", state.trackId);
    form.set("itemId", item.id);
    if (heard) form.set("transcript", heard);
    if (blob) form.set("audio", blob, blob.type.includes("mp4") ? "speech.mp4" : "speech.webm");
    const response = await fetch("/api/evaluate", { method: "POST", body: form });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not score that attempt.");
    state.lastResult = data;
    showResult(data);
    els.recordStatus.textContent = "Tap to speak";
    await playCoaching(data);
  } catch (error) {
    els.recordStatus.textContent = error.message;
  } finally {
    state.busy = false;
    document.body.classList.remove("busy");
  }
}

function showResult(data) {
  els.resultCard.classList.remove("hidden", "spot_on", "almost", "tweak");
  els.resultCard.classList.add(data.verdict || "tweak");
  els.verdictLabel.textContent = data.verdictLabel || "Let's tweak it";
  els.scoreLine.textContent = `Score ${data.score ?? "—"}`;
  els.heardRoman.textContent = data.heardRoman || "—";
  els.heardGurmukhi.textContent = data.heardGurmukhi || "";
  els.whatWasRight.textContent = data.whatWasRight || "";
  els.corrections.innerHTML = "";
  for (const line of data.corrections || []) {
    const item = document.createElement("li");
    item.textContent = line;
    els.corrections.appendChild(item);
  }
  if (data.verdict === "spot_on" || data.verdict === "almost") {
    markComplete(state.trackId, currentItem().id);
  }
  applyGurmukhi();
  els.resultCard.scrollIntoView({ behavior: "smooth", block: "start" });
}

function markComplete(trackId, itemId) {
  const progress = trackProgress(trackId);
  const saved = progress.tracks[trackId];
  if (!saved.completed.includes(itemId)) saved.completed.push(itemId);
  saveProgress(progress);
}

function isBlankTranscript(text) {
  return !String(text || "").replace(/[\s.,!?…\-–—]/g, "");
}

// Returns { outcome: "ok" | "empty" | "error" | "cancelled", message? }.
// handsFree = true routes status text to the hands-free pill and treats a blank
// transcript as "empty" instead of showing a reply or an error.
// Break down pill: always gives instant visible feedback, interrupts Sartaj's current
// audio, pauses hands-free capture while the breakdown runs, then resumes listening.
async function requestBreakdown(button, phrase) {
  if (state.talkRequestInFlight) {
    if (!hf.active) els.talkStatus.textContent = "Sartaj is still answering… one moment.";
    return;
  }
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Breaking down…";
  button.classList.add("is-working");
  const wasHandsFree = hf.active;
  if (wasHandsFree) {
    hf.paused = true;
    clearHandsFreeTimers();
    stopHandsFreeRecorderSilently();
    setHandsFreeState("thinking", "Breaking down…");
  } else {
    els.talkStatus.textContent = "Breaking down…";
  }
  stopAudio();
  // Only a reply still playing could be holding busy now; the request itself is done.
  state.busy = false;
  try {
    await submitTalk({ transcript: `Break down this sentence word by word: ${phrase}`, breakdown: true });
  } finally {
    button.disabled = false;
    button.textContent = label;
    button.classList.remove("is-working");
    if (wasHandsFree && hf.active) {
      hf.paused = false;
      scheduleHandsFreeListen(hf.token, HF_ECHO_SETTLE_MS);
    } else if (hf.paused) {
      hf.paused = false;
    }
  }
}

async function replayTrack4Reply(reply) {
  // Replay at the slider's current speed. Stop hands-free capture meanwhile so
  // Sartaj's voice is not recorded as Clayton speaking, then listen again.
  const wasHandsFree = hf.active;
  if (wasHandsFree) {
    hf.paused = true;
    clearHandsFreeTimers();
    stopHandsFreeRecorderSilently();
    setHandsFreeState("speaking", "Replaying…");
  }
  try {
    await playTrack4Reply(reply);
  } finally {
    if (wasHandsFree && hf.active) {
      hf.paused = false;
      scheduleHandsFreeListen(hf.token, HF_ECHO_SETTLE_MS);
    } else if (hf.paused) {
      hf.paused = false;
    }
  }
}

async function submitTalk({ blob, transcript, handsFree = false, token = 0, breakdown = false }) {
  if (state.busy) return { outcome: "busy" };
  state.busy = true;
  state.talkRequestInFlight = true;
  const stale = () => handsFree && (!hf.active || token !== hf.token);
  const setStatus = (text) => {
    if (handsFree) return;
    els.talkStatus.textContent = text;
  };
  try {
    let heard = transcript || "";
    if (!state.live && !heard && blob && speechRecognitionAvailable()) {
      heard = await recognizeOnce();
    }
    if (!state.live && !heard) {
      if (handsFree) return { outcome: "empty" };
      els.talkStatus.textContent = "Demo mode could not hear the words. Type your reply below.";
      return { outcome: "empty" };
    }
    const form = new FormData();
    if (heard) form.set("transcript", heard);
    if (blob) form.set("audio", blob, blob.type.includes("mp4") ? "speech.mp4" : "speech.webm");
    form.set("history", JSON.stringify(state.talkHistory));
    // Tell /api/converse which sentence Sartaj is currently asking Clayton to repeat,
    // so a misheard or mispronounced repeat is corrected instead of treated as a new topic.
    const lastTutorTurn = [...state.talkHistory].reverse().find((turn) => turn.role === "assistant");
    if (lastTutorTurn?.practiceTarget) {
      form.set("targetPhrase", JSON.stringify(lastTutorTurn.practiceTarget));
    }
    form.set("pace", String(state.talkPace));
    if (!handsFree && !breakdown) els.talkStatus.textContent = "Sartaj is thinking…";
    const response = await fetch("/api/converse", {
      method: "POST",
      body: form,
      signal: handsFree ? hf.abortController?.signal : undefined,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Sartaj could not reply.");
    state.talkRequestInFlight = false;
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
    addBubble({
      who: "Sartaj",
      reply: data,
      mine: false,
    });
    state.talkHistory.push({ role: "user", content: data.heardRoman || heard });
    // Keep Sartaj's exact Punjabi phrase (left column) with the spoken line so a later
    // "break that down" request knows which sentence he means.
    state.talkHistory.push({
      role: "assistant",
      content: data.spokenText || data.replyRoman || "",
      punjabiRoman: data.punjabiRoman || "",
      punjabiGurmukhi: data.punjabiGurmukhi || "",
      englishTranslation: data.englishTranslation || "",
      practiceTarget: data.practiceTarget || null,
    });
    if (state.talkHistory.length > 16) state.talkHistory = state.talkHistory.slice(-16);
    const progress = trackProgress("talk");
    progress.tracks.talk.turns = (progress.tracks.talk.turns || 0) + 1;
    saveProgress(progress);
    if (handsFree) {
      setHandsFreeState("speaking");
      await playTrack4Reply(data, { handsFree: true, token });
      return { outcome: stale() ? "cancelled" : "ok" };
    }
    els.talkStatus.textContent = "Tap to speak";
    await playTrack4Reply(data);
    return { outcome: "ok" };
  } catch (error) {
    if (stale()) return { outcome: "cancelled" };
    setStatus(error.message);
    return { outcome: "error", message: error.message };
  } finally {
    state.busy = false;
    state.talkRequestInFlight = false;
  }
}

const SILENT_WAV_URI =
  "data:audio/wav;base64,UklGRmQGAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUAG" +
  "A".repeat(800);

let sharedPlayer = null;
let activeAudioDone = null;

function getSharedPlayer() {
  if (!sharedPlayer) {
    sharedPlayer = new Audio();
    sharedPlayer.playsInline = true;
    sharedPlayer.preload = "auto";
  }
  return sharedPlayer;
}

// Must be called synchronously inside a user tap/click so iOS Safari and Android
// Chrome allow subsequent async .play() calls on the same Audio element.
function unlockAudioPlayback() {
  try {
    const player = getSharedPlayer();
    player.muted = true;
    player.src = SILENT_WAV_URI;
    player.load();
    const promise = player.play();
    if (promise && typeof promise.then === "function") {
      promise
        .then(() => {
          player.pause();
          player.currentTime = 0;
          player.muted = false;
        })
        .catch(() => {
          player.muted = false;
        });
    } else {
      player.muted = false;
    }
  } catch {
    // Ignore browsers that block silent playback.
  }
}

function stopAudio() {
  if (state.audio) {
    state.audio.onended = null;
    state.audio.onerror = null;
    try { state.audio.pause(); } catch { /* ignore */ }
    state.audio = null;
  }
  if (activeAudioDone) {
    const done = activeAudioDone;
    activeAudioDone = null;
    done();
  }
  if (window.speechSynthesis) window.speechSynthesis.cancel();
}

function speakBrowser(text, pace, lang) {
  return new Promise((resolve) => {
    if (!window.speechSynthesis || !text) {
      resolve({ spoke: false });
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang || "pa-IN";
    utterance.rate = pace === "slow" ? 0.7 : 0.95;
    const voices = window.speechSynthesis.getVoices();
    const voice =
      voices.find((entry) => entry.lang.toLowerCase().startsWith("pa")) ||
      voices.find((entry) => entry.lang.toLowerCase().startsWith("hi")) ||
      voices.find((entry) => entry.lang.toLowerCase().startsWith("en-in"));
    if (voice) utterance.voice = voice;
    const started = Date.now();
    utterance.onend = () => resolve({ spoke: Date.now() - started > 250 });
    utterance.onerror = () => resolve({ spoke: false });
    window.speechSynthesis.speak(utterance);
  });
}

async function playServerSpeech({ text, gurmukhi, pace, languageCode, signal, useShared = false, quietStatus = false }) {
  const response = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, gurmukhi, pace, languageCode }),
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not play audio.");
  if (signal?.aborted) return;
  if (data.demo) {
    const result = await speakBrowser(text, pace, languageCode === "en-IN" ? "en-IN" : "pa-IN");
    if (!result?.spoke && !quietStatus) {
      setPlayStatus("No speech voice in this browser. Read the model line on the card.");
    }
    return;
  }
  if (!data.audioBase64) return;
  await playAudioBase64({ audioBase64: data.audioBase64, mimeType: data.mimeType || data.audioMime, useShared });
}

function track4PlaybackRate(clipPace) {
  const generated = Number(clipPace) > 0 ? Number(clipPace) : 1;
  return Math.min(2, Math.max(0.5, state.talkPace / generated));
}

async function playAudioBase64({ audioBase64, mimeType, useShared = false, playbackRate = 1 }) {
  if (!audioBase64) return;
  const audio = useShared ? getSharedPlayer() : new Audio();
  audio.muted = false;
  audio.src = `data:${mimeType || "audio/wav"};base64,${audioBase64}`;
  // Set the rate after src: loading a new source resets playbackRate to 1.
  audio.preservesPitch = true;
  audio.defaultPlaybackRate = playbackRate;
  audio.playbackRate = playbackRate;
  state.audio = audio;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      audio.onended = null;
      audio.onerror = null;
      if (activeAudioDone === finish) activeAudioDone = null;
      if (state.audio === audio) state.audio = null;
      resolve();
    };
    activeAudioDone = finish;
    audio.onended = finish;
    audio.onerror = finish;
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(finish);
    }
  });
}

function setPlayStatus(message) {
  if (!state.trackId) return;
  activeRecorderUi().status.textContent = message;
}

async function speakPunjabi(roman, gurmukhi, pace, languageCode) {
  stopAudio();
  setPlayStatus(pace === "slow" ? "Playing slowly…" : "Playing model…");
  try {
    await playServerSpeech({ text: roman, gurmukhi, pace, languageCode: languageCode === "en-IN" ? "en-IN" : "pa-IN" });
    const status = activeRecorderUi().status.textContent;
    if (status.startsWith("Playing")) setPlayStatus("Tap to speak");
  } catch (error) {
    setPlayStatus(error.message);
  }
}

async function playCoaching(data) {
  stopAudio();
  try {
    await playServerSpeech({
      text: data.spokenCoaching,
      pace: "normal",
      languageCode: "en-IN",
    });
    await playServerSpeech({
      text: data.modelRoman,
      gurmukhi: data.modelGurmukhi,
      pace: "normal",
      languageCode: "pa-IN",
    });
  } catch {
    // Coaching playback is optional if the browser blocks autoplay.
  }
}

// --- Track 4 Hands-free conversation mode (VAD + turn loop) ---
const HF_POLL_MS = 60;
const HF_CALIBRATE_MS = 350;
const HF_SPEECH_CONFIRM_MS = 180;
const HF_SILENCE_MS = 680;
const HF_IDLE_RESET_MS = 15000;
const HF_MAX_TURN_MS = 25000;
const HF_ECHO_SETTLE_MS = 100;

const hf = {
  active: false,
  token: 0,
  phase: "idle", // idle | listening | hearing | thinking | speaking | note
  paused: false, // true while a Break down / Replay button turn uses the conversation
  stream: null,
  audioCtx: null,
  analyser: null,
  source: null,
  floatBuf: null,
  byteBuf: null,
  recorder: null,
  chunks: [],
  pollId: null,
  nextTimer: null,
  abortController: null,
};

const HF_LABELS = {
  listening: "Listening — just speak",
  hearing: "Hearing you…",
  thinking: "Sartaj is thinking…",
  speaking: "Sartaj is speaking…",
};

function setHandsFreeState(phase, customText) {
  hf.phase = phase;
  els.handsFreePill.dataset.state = phase;
  els.handsFreePillText.textContent = customText || HF_LABELS[phase] || "";
  if (phase !== "listening" && phase !== "hearing") {
    els.handsFreePill.style.setProperty("--level", "0");
  }
}

function syncHandsFreeUi() {
  els.handsFreeBtn.setAttribute("aria-pressed", String(hf.active));
  els.handsFreeBtnLabel.textContent = hf.active ? "Stop hands-free" : "Start hands-free";
  els.handsFreePill.classList.toggle("hidden", !hf.active);
  els.talkMicBtn.disabled = hf.active;
  if (hf.active) {
    els.talkStatus.textContent = "Hands-free is on";
    els.talkTimer.textContent = "";
  } else {
    els.talkStatus.textContent = "Tap to speak";
    els.talkTimer.textContent = "0:00";
  }
}

function measureRms() {
  if (!hf.analyser) return 0;
  if (hf.analyser.getFloatTimeDomainData && hf.floatBuf) {
    hf.analyser.getFloatTimeDomainData(hf.floatBuf);
    let sum = 0;
    for (let i = 0; i < hf.floatBuf.length; i += 1) {
      const v = hf.floatBuf[i];
      sum += v * v;
    }
    return Math.sqrt(sum / hf.floatBuf.length);
  }
  hf.analyser.getByteTimeDomainData(hf.byteBuf);
  let sum = 0;
  for (let i = 0; i < hf.byteBuf.length; i += 1) {
    const v = (hf.byteBuf[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / hf.byteBuf.length);
}

function clearHandsFreeTimers() {
  if (hf.pollId) {
    clearInterval(hf.pollId);
    hf.pollId = null;
  }
  if (hf.nextTimer) {
    clearTimeout(hf.nextTimer);
    hf.nextTimer = null;
  }
}

function stopHandsFreeRecorderSilently() {
  const rec = hf.recorder;
  hf.recorder = null;
  hf.chunks = [];
  if (rec) {
    rec.ondataavailable = null;
    rec.onstop = null;
    if (rec.state !== "inactive") {
      try { rec.stop(); } catch { /* ignore */ }
    }
  }
}

function stopHandsFree() {
  const wasActive = hf.active;
  hf.active = false;
  hf.token += 1;
  clearHandsFreeTimers();
  stopHandsFreeRecorderSilently();
  if (hf.abortController) {
    try { hf.abortController.abort(); } catch { /* ignore */ }
    hf.abortController = null;
  }
  stopAudio();
  if (hf.source) {
    try { hf.source.disconnect(); } catch { /* ignore */ }
    hf.source = null;
  }
  if (hf.audioCtx) {
    try { hf.audioCtx.close(); } catch { /* ignore */ }
    hf.audioCtx = null;
  }
  hf.analyser = null;
  hf.floatBuf = null;
  hf.byteBuf = null;
  if (hf.stream) {
    hf.stream.getTracks().forEach((track) => track.stop());
    hf.stream = null;
  }
  if (wasActive || els.handsFreeBtn?.getAttribute("aria-pressed") === "true") {
    syncHandsFreeUi();
  }
}

// Track 4 reply playback: use the audio bundled in /api/converse when present,
// otherwise fall back to /api/tts with the mixed English + Gurmukhi TTS text.
async function playTrack4Reply(data, { handsFree = false, token = 0 } = {}) {
  if (handsFree && (!hf.active || token !== hf.token)) return;
  stopAudio();
  const bundled = String(data.audioBase64 || "").trim();
  if (bundled) {
    try {
      await playAudioBase64({
        audioBase64: bundled,
        mimeType: data.audioMime || data.mimeType || "audio/mpeg",
        useShared: handsFree,
        playbackRate: track4PlaybackRate(data.audioPace),
      });
      return;
    } catch {
      // Fall through to /api/tts.
    }
  }
  if (handsFree && (!hf.active || token !== hf.token)) return;
  const text = String(data.ttsText || data.spokenText || data.replyRoman || "").trim();
  if (!text) return;
  try {
    await playServerSpeech({
      text,
      gurmukhi: "",
      pace: state.talkPace,
      languageCode: data.ttsLanguage === "en-IN" ? "en-IN" : "pa-IN",
      signal: handsFree ? hf.abortController?.signal : undefined,
      useShared: handsFree,
      quietStatus: handsFree,
    });
  } catch (error) {
    if (!handsFree) setPlayStatus(error.message);
    // Playback failures should never break the hands-free loop.
  }
}

function scheduleHandsFreeListen(token, delayMs) {
  clearHandsFreeTimers();
  hf.nextTimer = setTimeout(() => {
    if (!hf.active || token !== hf.token || hf.paused) return;
    startHandsFreeListenCycle(token);
  }, delayMs);
}

async function startHandsFree() {
  if (hf.active) return;
  if (state.recording) stopRecording();
  stopAudio();
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    els.talkStatus.textContent = "This browser cannot record audio for hands-free mode.";
    return;
  }
  // Unlock audio playback synchronously inside the tap gesture.
  unlockAudioPlayback();
  const token = ++hf.token;
  hf.active = true;
  syncHandsFreeUi();
  setHandsFreeState("listening", "Starting mic…");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (!hf.active || token !== hf.token) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      stream.getTracks().forEach((track) => track.stop());
      throw new Error("This browser does not support Web Audio voice detection.");
    }
    const audioCtx = new AudioCtx();
    if (audioCtx.state === "suspended") {
      await audioCtx.resume().catch(() => {});
    }
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.2;
    source.connect(analyser);
    hf.stream = stream;
    hf.audioCtx = audioCtx;
    hf.source = source;
    hf.analyser = analyser;
    hf.floatBuf = typeof analyser.getFloatTimeDomainData === "function" ? new Float32Array(analyser.fftSize) : null;
    hf.byteBuf = new Uint8Array(analyser.fftSize);
    startHandsFreeListenCycle(token);
  } catch (error) {
    const message =
      error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError"
        ? "Microphone permission is needed for hands-free mode."
        : error?.message || "Could not start hands-free mode.";
    stopHandsFree();
    els.talkStatus.textContent = message;
  }
}

function startHandsFreeListenCycle(token) {
  if (!hf.active || token !== hf.token || !hf.stream || hf.paused) return;
  if (hf.stream.getAudioTracks().every((track) => track.readyState !== "live")) {
    stopHandsFree();
    els.talkStatus.textContent = "Microphone disconnected. Tap Start hands-free to resume.";
    return;
  }
  if (hf.audioCtx && hf.audioCtx.state === "suspended") {
    hf.audioCtx.resume().catch(() => {});
  }
  clearHandsFreeTimers();
  stopHandsFreeRecorderSilently();
  setHandsFreeState("listening");

  const mimeType = pickMimeType();
  const recorder = mimeType
    ? new MediaRecorder(hf.stream, { mimeType })
    : new MediaRecorder(hf.stream);
  const chunks = [];
  hf.recorder = recorder;
  hf.chunks = chunks;
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size) chunks.push(event.data);
  };

  let submitOnStop = false;
  recorder.onstop = async () => {
    if (hf.recorder === recorder) hf.recorder = null;
    if (!submitOnStop || !hf.active || token !== hf.token) return;
    const type = recorder.mimeType || chunks[0]?.type || "audio/webm";
    const blob = new Blob(chunks, { type });
    if (!blob.size) {
      scheduleHandsFreeListen(token, 200);
      return;
    }
    await finishHandsFreeTurn(blob, token);
  };

  try {
    recorder.start(250);
  } catch {
    try {
      recorder.start();
    } catch {
      stopHandsFree();
      els.talkStatus.textContent = "Could not start recording. Try again.";
      return;
    }
  }

  const startedAt = Date.now();
  const noiseSamples = [];
  let threshold = 0.022;
  let speechDetected = false;
  let speechStartedAt = 0;
  let aboveSince = 0;
  let belowSince = 0;

  hf.pollId = setInterval(() => {
    if (!hf.active || token !== hf.token) {
      clearHandsFreeTimers();
      return;
    }
    const now = Date.now();
    const elapsed = now - startedAt;
    const rms = measureRms();

    // Visual voice level bar (0..1).
    const level = Math.min(1, Math.max(0, (rms - 0.004) / Math.max(0.06, threshold * 2.5)));
    els.handsFreePill.style.setProperty("--level", level.toFixed(2));

    // Adaptive noise floor calibration over the first ~350ms.
    if (elapsed < HF_CALIBRATE_MS) {
      noiseSamples.push(rms);
      // Lower-quartile level, so a word spoken during calibration does not inflate the floor.
      const sorted = noiseSamples.slice().sort((a, b) => a - b);
      const floor = sorted[Math.floor((sorted.length - 1) * 0.25)];
      threshold = Math.min(0.09, Math.max(0.018, floor * 2.4));
      return;
    }

    const loud = rms > threshold;
    if (!speechDetected) {
      if (loud) {
        if (!aboveSince) aboveSince = now;
        if (now - aboveSince >= HF_SPEECH_CONFIRM_MS) {
          speechDetected = true;
          speechStartedAt = now;
          belowSince = 0;
          setHandsFreeState("hearing");
        }
      } else {
        aboveSince = 0;
        // Gently track slow ambient noise shifts while idle.
        threshold = Math.min(0.09, Math.max(0.018, threshold * 0.98 + rms * 2.4 * 0.02));
        // Refresh rolling recorder buffer after 15s of silence so chunks do not grow unbounded.
        if (elapsed >= HF_IDLE_RESET_MS) {
          clearHandsFreeTimers();
          submitOnStop = false;
          stopHandsFreeRecorderSilently();
          startHandsFreeListenCycle(token);
        }
      }
      return;
    }

    // Speech is in progress: end turn after ~1.0s of silence or at the 25s safety cap.
    if (loud) {
      belowSince = 0;
    } else if (!belowSince) {
      belowSince = now;
    }
    const silentFor = belowSince ? now - belowSince : 0;
    const spokenFor = now - speechStartedAt;
    if (silentFor >= HF_SILENCE_MS || spokenFor >= HF_MAX_TURN_MS) {
      clearHandsFreeTimers();
      submitOnStop = true;
      setHandsFreeState("thinking");
      if (recorder.state !== "inactive") {
        try { recorder.stop(); } catch { scheduleHandsFreeListen(token, 200); }
      }
    }
  }, HF_POLL_MS);
}

async function finishHandsFreeTurn(blob, token) {
  if (!hf.active || token !== hf.token) return;
  setHandsFreeState("thinking");
  hf.abortController = new AbortController();
  const result = await submitTalk({ blob, handsFree: true, token });
  hf.abortController = null;
  if (!hf.active || token !== hf.token) return;

  if (result.outcome === "empty") {
    setHandsFreeState("note", "Didn’t catch that — listening again");
    scheduleHandsFreeListen(token, 950);
    return;
  }
  if (result.outcome === "error") {
    setHandsFreeState("note", result.message || "Couldn’t reach Sartaj — listening again");
    scheduleHandsFreeListen(token, 1400);
    return;
  }
  // After Sartaj finishes speaking, wait ~180ms for room echo to settle, then listen again.
  scheduleHandsFreeListen(token, HF_ECHO_SETTLE_MS);
}

function goHome() {
  stopHandsFree();
  stopRecordingSafe();
  stopAudio();
  state.trackId = null;
  showView("home");
  renderHome();
}

function stopRecordingSafe() {
  if (state.recording) stopRecording();
}

els.backBtn.addEventListener("click", goHome);
els.gurmukhiToggle.addEventListener("click", () => {
  state.gurmukhi = !state.gurmukhi;
  const progress = loadProgress();
  progress.gurmukhi = state.gurmukhi;
  saveProgress(progress);
  applyGurmukhi();
});
els.hintBtn.addEventListener("click", () => {
  state.hintOn = !state.hintOn;
  renderPractice();
});
els.playNormalBtn.addEventListener("click", () => {
  const item = currentItem();
  if (item) speakPunjabi(item.roman, item.gurmukhi, "normal");
});
els.playSlowBtn.addEventListener("click", () => {
  const item = currentItem();
  if (item) speakPunjabi(item.roman, item.gurmukhi, "slow");
});
els.micBtn.addEventListener("click", () => {
  if (state.recording) stopRecording();
  else startRecording();
});
els.talkMicBtn.addEventListener("click", () => {
  if (hf.active) return;
  if (state.recording) stopRecording();
  else startRecording();
});
els.handsFreeBtn.addEventListener("click", () => {
  if (hf.active) stopHandsFree();
  else startHandsFree();
});
window.addEventListener("pagehide", () => stopHandsFree());
els.tryAgainBtn.addEventListener("click", () => {
  els.resultCard.classList.add("hidden");
  els.demoTranscript.value = "";
  els.recordStatus.textContent = "Tap to speak";
});
els.nextBtn.addEventListener("click", () => {
  const track = currentTrack();
  if (!track) return;
  const progress = trackProgress(track.id);
  if (state.index < track.items.length - 1) {
    state.index += 1;
    progress.tracks[track.id].index = state.index;
    saveProgress(progress);
    state.hintOn = false;
    renderPractice();
  } else {
    goHome();
  }
});
els.replayCoachBtn.addEventListener("click", async () => {
  if (!state.lastResult) return;
  setPlayStatus("Playing coaching…");
  try {
    await playServerSpeech({
      text: state.lastResult.spokenCoaching,
      pace: "normal",
      languageCode: "en-IN",
    });
    if (els.recordStatus.textContent.startsWith("Playing")) setPlayStatus("Tap to speak");
  } catch (error) {
    setPlayStatus(error.message);
  }
});
els.replayModelBtn.addEventListener("click", () => {
  const item = currentItem();
  if (item) speakPunjabi(item.roman, item.gurmukhi, "normal");
});
els.demoForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const transcript = els.demoTranscript.value.trim();
  if (transcript) submitPractice({ transcript });
});
els.talkDemoForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const transcript = els.talkTranscript.value.trim();
  if (transcript) {
    els.talkTranscript.value = "";
    submitTalk({ transcript });
  }
});

const TALK_PACE_KEY = "sartajTalkPace";

function clampTalkPace(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(1.4, Math.max(0.6, Math.round(n * 20) / 20));
}

function initTalkSpeed() {
  const slider = document.getElementById("talkSpeed");
  const readout = document.getElementById("talkSpeedValue");
  if (!slider) return;
  let saved = null;
  try { saved = localStorage.getItem(TALK_PACE_KEY); } catch { /* ignore */ }
  state.talkPace = saved === null ? 1 : clampTalkPace(saved);
  const render = () => {
    slider.value = String(state.talkPace);
    if (readout) readout.textContent = `${state.talkPace.toFixed(2)}x`;
  };
  render();
  slider.addEventListener("input", () => {
    state.talkPace = clampTalkPace(slider.value);
    if (readout) readout.textContent = `${state.talkPace.toFixed(2)}x`;
    try { localStorage.setItem(TALK_PACE_KEY, String(state.talkPace)); } catch { /* ignore */ }
  });
}

async function boot() {
  const [status, lessons] = await Promise.all([
    fetch("/api/status").then((response) => response.json()),
    fetch("/api/lessons").then((response) => response.json()),
  ]);
  state.live = Boolean(status.live);
  state.tracks = lessons.tracks;
  state.opener = lessons.opener;
  const progress = loadProgress();
  state.gurmukhi = Boolean(progress.gurmukhi);
  initTalkSpeed();
  setBanner();
  applyGurmukhi();
  renderHome();
  showView("home");
}

boot().catch((error) => {
  els.modeBanner.textContent = error.message || "Could not load Sartaj.";
  els.modeBanner.classList.remove("hidden");
});
