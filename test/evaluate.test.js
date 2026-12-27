"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { localEvaluate, normalizeRoman, parseCoachJson } = require("../lib/evaluate");
const { getItem, tracks } = require("../lib/lessons");
const { extensionFor } = require("../lib/audio");
const { parseEnv, loadEnv } = require("../lib/loadEnv");
const fs = require("fs");
const os = require("os");
const path = require("path");

test("each practice track has 10 to 12 sentences", () => {
  assert.equal(tracks.length, 3);
  for (const track of tracks) {
    assert.ok(track.items.length >= 10 && track.items.length <= 12, track.id);
    for (const item of track.items) {
      assert.ok(item.roman);
      assert.ok(item.gurmukhi);
      assert.equal(item.roman, item.roman.toLowerCase());
    }
  }
});

test("respectful and informal forms both appear in verb practice", () => {
  const verbs = tracks.find((track) => track.id === "verbs");
  const joined = verbs.items.map((item) => item.roman).join(" ");
  assert.match(joined, /\btusi\b/);
  assert.match(joined, /\btoon\b/);
  assert.match(joined, /khaanda haan/);
  assert.match(joined, /kar rahe ho/);
});

test("postposition track covers the requested markers and oblique shifts", () => {
  const track = tracks.find((entry) => entry.id === "postpositions");
  const joined = track.items.map((item) => item.roman).join(" ");
  for (const marker of ["vich", "te", "noon", "ton", "naal", "kol", "layi", "baare"]) {
    assert.match(joined, new RegExp(`\\b${marker}\\b`));
  }
  assert.match(joined, /mere kamre/);
  assert.match(joined, /tuhade layi/);
});

test("close roman spellings still count as spot on", () => {
  const item = getItem("verbs", "v1");
  const result = localEvaluate({ heard: "Main roti khanda han.", item });
  assert.equal(result.verdict, "spot_on");
  assert.ok(result.score >= 90);
});

test("a different sentence asks for a tweak", () => {
  const item = getItem("verbs", "v5");
  const result = localEvaluate({ heard: "main pani peenda haan", item });
  assert.equal(result.verdict, "tweak");
});

test("normalize folds common roman variants", () => {
  assert.equal(normalizeRoman("Tusi chai peende ho!"), normalizeRoman("tusin chai peende ho"));
});

test("coach JSON can be wrapped in a fence", () => {
  const parsed = parseCoachJson('```json\n{"verdict":"almost","score":80}\n```');
  assert.equal(parsed.verdict, "almost");
});

test("safari and chrome recording types map to file extensions", () => {
  assert.equal(extensionFor("audio/mp4"), "mp4");
  assert.equal(extensionFor("audio/webm;codecs=opus"), "webm");
  assert.equal(extensionFor("audio/wav"), "wav");
});

test("env parser reads a Sarvam key line and ignores comments", () => {
  const parsed = parseEnv(`
# demo comment
export SARVAM_API_KEY="paste_your_key_here"
PORT=3000
`);
  assert.equal(parsed.SARVAM_API_KEY, "paste_your_key_here");
  assert.equal(parsed.PORT, "3000");
});

test("loadEnv fills missing variables and leaves existing ones alone", () => {
  const file = path.join(os.tmpdir(), `sartaj-env-${process.pid}.env`);
  fs.writeFileSync(file, "SARTAJ_TEST_KEY=from-file\nSARTAJ_KEEP_KEY=from-file\n");
  const previousTest = process.env.SARTAJ_TEST_KEY;
  const previousKeep = process.env.SARTAJ_KEEP_KEY;
  delete process.env.SARTAJ_TEST_KEY;
  process.env.SARTAJ_KEEP_KEY = "already-set";
  try {
    const result = loadEnv(file);
    assert.equal(result.loaded, true);
    assert.equal(process.env.SARTAJ_TEST_KEY, "from-file");
    assert.equal(process.env.SARTAJ_KEEP_KEY, "already-set");
  } finally {
    if (previousTest === undefined) delete process.env.SARTAJ_TEST_KEY;
    else process.env.SARTAJ_TEST_KEY = previousTest;
    if (previousKeep === undefined) delete process.env.SARTAJ_KEEP_KEY;
    else process.env.SARTAJ_KEEP_KEY = previousKeep;
    fs.unlinkSync(file);
  }
});

const { romanizeInlineGurmukhi, isLessonRequest, normalizeLesson, resolvePace } = require("../lib/sarvam");

test("romanizeInlineGurmukhi converts Gurmukhi inside hints and notes to Romanized spelling", () => {
  const tip = "Make sure to say ਪਾਣੀ clearly instead of ਨਾਨੀ।";
  const cleaned = romanizeInlineGurmukhi(tip);
  assert.equal(/[\u0A00-\u0A7F]/.test(cleaned), false);
  assert.match(cleaned.toLowerCase(), /paani|pani/);
  assert.match(cleaned.toLowerCase(), /nani|naani/);
});

test("isLessonRequest detects chat-triggered lesson prompts and ignores normal chat", () => {
  assert.equal(isLessonRequest("Make me a lesson on ordering food"), true);
  assert.equal(isLessonRequest("Build a 4-phrase lesson for talking with Gagan about dinner"), true);
  assert.equal(isLessonRequest("Give me 5 phrases for road trips"), true);
  assert.equal(isLessonRequest("How do I say I am going to work?"), false);
  assert.equal(isLessonRequest("Sat sri akal Sartaj"), false);
});

test("normalizeLesson enforces Romanized-only notes/summaries and populates roman fallback", () => {
  const lesson = normalizeLesson({
    title: "Dinner with Gagan",
    level: "Intermediate",
    summary: "Practice saying ਖਾਣਾ and ਪਾਣੀ naturally.",
    items: [
      {
        punjabiGurmukhi: "ਮੈਂ ਕੰਮ ਤੇ ਜਾ ਰਿਹਾ ਹਾਂ",
        english: "I am going to work.",
        note: "Use ਰਿਹਾ ਹਾਂ for masculine singular.",
      },
    ],
  });
  assert.ok(lesson);
  assert.equal(lesson.items.length, 1);
  assert.equal(/[\u0A00-\u0A7F]/.test(lesson.summary), false);
  assert.equal(/[\u0A00-\u0A7F]/.test(lesson.items[0].note), false);
  assert.equal(/[\u0A00-\u0A7F]/.test(lesson.items[0].punjabiRoman), false);
  assert.ok(lesson.items[0].punjabiRoman.length > 0);
});

test("resolvePace defaults to 1.0x", () => {
  assert.equal(resolvePace(undefined), 1);
  assert.equal(resolvePace(1), 1);
  assert.equal(resolvePace(0.85), 0.85);
});
