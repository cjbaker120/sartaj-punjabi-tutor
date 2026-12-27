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
  if (!els.thread.childElementCount && state.opener) {
    addBubble({
      who: "Sartaj",
      roman: state.opener.roman,
      gurmukhi: state.opener.gurmukhi,
      coach: state.opener.english,
      mine: false,
    });
    speakPunjabi(state.opener.roman, state.opener.gurmukhi, "normal");
  }
  applyGurmukhi();
}

function addBubble({ who, roman, gurmukhi, coach, mine }) {
  const bubble = document.createElement("article");
  bubble.className = `bubble${mine ? " me" : ""}`;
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
  ui.status.textContent = "Checking your sentence…";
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

async function submitTalk({ blob, transcript }) {
  if (state.busy) return;
  state.busy = true;
  try {
    let heard = transcript || "";
    if (!state.live && !heard && blob && speechRecognitionAvailable()) {
      heard = await recognizeOnce();
    }
    if (!state.live && !heard) {
      els.talkStatus.textContent = "Demo mode could not hear the words. Type your reply below.";
      return;
    }
    const form = new FormData();
    if (heard) form.set("transcript", heard);
    if (blob) form.set("audio", blob, blob.type.includes("mp4") ? "speech.mp4" : "speech.webm");
    form.set("history", JSON.stringify(state.talkHistory));
    const response = await fetch("/api/converse", { method: "POST", body: form });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Sartaj could not reply.");
    addBubble({
      who: "You",
      roman: data.heardRoman || heard || "…",
      gurmukhi: data.heardGurmukhi || "",
      mine: true,
    });
    addBubble({
      who: "Sartaj",
      roman: data.replyRoman,
      gurmukhi: data.replyGurmukhi,
      coach: data.coachingEnglish,
      mine: false,
    });
    state.talkHistory.push({ role: "user", content: data.heardRoman || heard });
    state.talkHistory.push({ role: "assistant", content: data.replyRoman });
    const progress = trackProgress("talk");
    progress.tracks.talk.turns = (progress.tracks.talk.turns || 0) + 1;
    saveProgress(progress);
    els.talkStatus.textContent = "Tap to speak";
    await speakPunjabi(data.replyRoman, data.replyGurmukhi, "normal");
  } catch (error) {
    els.talkStatus.textContent = error.message;
  } finally {
    state.busy = false;
  }
}

function stopAudio() {
  if (state.audio) {
    state.audio.pause();
    state.audio = null;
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

async function playServerSpeech({ text, gurmukhi, pace, languageCode }) {
  const response = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, gurmukhi, pace, languageCode }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not play audio.");
  if (data.demo) {
    const result = await speakBrowser(text, pace, languageCode === "en-IN" ? "en-IN" : "pa-IN");
    if (!result?.spoke) {
      setPlayStatus("No speech voice in this browser. Read the model line on the card.");
    }
    return;
  }
  const audio = new Audio(`data:${data.mimeType};base64,${data.audioBase64}`);
  state.audio = audio;
  await audio.play();
  await new Promise((resolve) => {
    audio.onended = resolve;
    audio.onerror = resolve;
  });
}

function setPlayStatus(message) {
  if (!state.trackId) return;
  activeRecorderUi().status.textContent = message;
}

async function speakPunjabi(roman, gurmukhi, pace) {
  stopAudio();
  setPlayStatus(pace === "slow" ? "Playing slowly…" : "Playing model…");
  try {
    await playServerSpeech({ text: roman, gurmukhi, pace, languageCode: "pa-IN" });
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

function goHome() {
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
  if (state.recording) stopRecording();
  else startRecording();
});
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
  setBanner();
  applyGurmukhi();
  renderHome();
  showView("home");
}

boot().catch((error) => {
  els.modeBanner.textContent = error.message || "Could not load Sartaj.";
  els.modeBanner.classList.remove("hidden");
});
