"use strict";

const VERDICTS = {
  spot_on: "Spot on",
  almost: "Almost there",
  tweak: "Let's tweak it",
};

function normalizeRoman(input) {
  return String(input || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\b(han|haan)\b/g, "haan")
    .replace(/\b(nahin|nai)\b/g, "nahi")
    .replace(/\b(nu)\b/g, "noon")
    .replace(/\b(nal)\b/g, "naal")
    .replace(/\b(lai)\b/g, "layi")
    .replace(/\b(tu)\b/g, "toon")
    .replace(/\b(tusin|tusi)\b/g, "tusi")
    .replace(/aa/g, "a")
    .replace(/ee/g, "i")
    .replace(/oo/g, "u")
    .replace(/(.)\1+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(input) {
  const normalized = normalizeRoman(input);
  return normalized ? normalized.split(" ") : [];
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

function similarity(a, b) {
  const left = normalizeRoman(a);
  const right = normalizeRoman(b);
  if (!left && !right) return 1;
  if (!left || !right) return 0;
  const distance = levenshtein(left, right);
  return 1 - distance / Math.max(left.length, right.length);
}

function tokenOverlap(heard, target) {
  const heardTokens = tokens(heard);
  const targetTokens = tokens(target);
  if (!targetTokens.length) return 0;
  const remaining = [...heardTokens];
  let hits = 0;
  for (const word of targetTokens) {
    const index = remaining.findIndex((candidate) => similarity(candidate, word) >= 0.8);
    if (index >= 0) {
      hits += 1;
      remaining.splice(index, 1);
    }
  }
  return hits / targetTokens.length;
}

function bestSimilarity(heard, item) {
  const candidates = [item.roman, ...(item.variants || [])];
  let best = 0;
  let bestTarget = item.roman;
  for (const candidate of candidates) {
    const score = Math.max(similarity(heard, candidate), tokenOverlap(heard, candidate) * 0.92);
    if (score > best) {
      best = score;
      bestTarget = candidate;
    }
  }
  return { score: best, target: bestTarget };
}

function verdictFor(score) {
  if (score >= 0.9) return "spot_on";
  if (score >= 0.68) return "almost";
  return "tweak";
}

function missingWords(heard, target) {
  const heardTokens = tokens(heard);
  return tokens(target).filter(
    (word) => !heardTokens.some((candidate) => similarity(candidate, word) >= 0.8)
  );
}

function localEvaluate({ heard, item }) {
  const cleaned = String(heard || "").trim();
  if (!cleaned) {
    return {
      heardRoman: "",
      verdict: "tweak",
      verdictLabel: VERDICTS.tweak,
      score: 0,
      whatWasRight: "I did not catch a clear sentence that time.",
      corrections: ["Tap the mic, say the full Punjabi sentence, then tap again to stop."],
      spokenCoaching: "I did not catch that. Listen once more, then try the full sentence.",
      modelRoman: item.roman,
      modelGurmukhi: item.gurmukhi,
      source: "local",
    };
  }

  const { score } = bestSimilarity(cleaned, item);
  const verdict = verdictFor(score);
  const missing = missingWords(cleaned, item.roman);
  const heardTokens = tokens(cleaned);
  const targetTokens = tokens(item.roman);
  const corrections = [];

  if (verdict === "spot_on") {
    corrections.push("Keep that rhythm. The sentence landed cleanly.");
  } else {
    if (missing.length) {
      corrections.push(`I missed or changed: ${missing.join(", ")}.`);
    }
    if (heardTokens.length && targetTokens.length && heardTokens[0] !== targetTokens[0]) {
      corrections.push(`Punjabi usually starts this sentence with "${item.roman.split(" ")[0]}".`);
    }
    if (item.focus) {
      corrections.push(`Focus: ${item.focus}. Model line: ${item.roman}.`);
    }
    if (!corrections.length) {
      corrections.push(`Say it again, closer to: ${item.roman}.`);
    }
  }

  const whatWasRight =
    verdict === "spot_on"
      ? "The words and order matched the model sentence."
      : score >= 0.45
        ? "Some of the sentence came through. We can tighten the rest."
        : "A few sounds came through. Let's rebuild the sentence together.";

  const spokenCoaching =
    verdict === "spot_on"
      ? "Spot on. That sounded natural."
      : verdict === "almost"
        ? "Almost there. Listen to the model, then say it once more."
        : "Let's tweak it. Hear the model slowly, then try again.";

  return {
    heardRoman: cleaned,
    verdict,
    verdictLabel: VERDICTS[verdict],
    score: Math.round(score * 100),
    whatWasRight,
    corrections,
    spokenCoaching,
    modelRoman: item.roman,
    modelGurmukhi: item.gurmukhi,
    source: "local",
  };
}

function parseCoachJson(text) {
  if (!text) return null;
  const stripped = String(text)
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(stripped.slice(start, end + 1));
  } catch {
    return null;
  }
}

function sanitizeCoach(raw, item, heardFallback) {
  const verdict = ["spot_on", "almost", "tweak"].includes(raw?.verdict) ? raw.verdict : "tweak";
  const scoreNumber = Number(raw?.score);
  const score = Number.isFinite(scoreNumber) ? Math.max(0, Math.min(100, Math.round(scoreNumber))) : null;
  const corrections = Array.isArray(raw?.corrections)
    ? raw.corrections.map((line) => String(line).trim()).filter(Boolean).slice(0, 4)
    : [];
  return {
    heardRoman: String(raw?.heardRoman || heardFallback || "").trim(),
    heardGurmukhi: String(raw?.heardGurmukhi || "").trim(),
    verdict,
    verdictLabel: VERDICTS[verdict],
    score: score ?? (verdict === "spot_on" ? 95 : verdict === "almost" ? 75 : 45),
    whatWasRight: String(raw?.whatWasRight || "I heard you try the sentence.").trim(),
    corrections: corrections.length ? corrections : ["Listen to the model and match the verb ending."],
    spokenCoaching: String(raw?.spokenCoaching || VERDICTS[verdict]).trim(),
    modelRoman: item.roman,
    modelGurmukhi: item.gurmukhi,
    source: "sarvam",
  };
}

module.exports = {
  VERDICTS,
  normalizeRoman,
  similarity,
  localEvaluate,
  parseCoachJson,
  sanitizeCoach,
};
