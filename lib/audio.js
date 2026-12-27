"use strict";

const { spawn } = require("child_process");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const MIME_EXT = {
  "audio/webm": "webm",
  "audio/webm;codecs=opus": "webm",
  "audio/ogg": "ogg",
  "audio/ogg;codecs=opus": "ogg",
  "audio/mp4": "mp4",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
};

function extensionFor(mimeType, originalName) {
  const mime = String(mimeType || "")
    .toLowerCase()
    .split(";")[0]
    .trim();
  if (MIME_EXT[mime]) return MIME_EXT[mime];
  if (MIME_EXT[String(mimeType || "").toLowerCase()]) {
    return MIME_EXT[String(mimeType || "").toLowerCase()];
  }
  const fromName = path.extname(originalName || "").replace(".", "").toLowerCase();
  if (fromName) return fromName;
  return "webm";
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `ffmpeg exited with ${code}`));
    });
  });
}

async function toWav16k(buffer, mimeType, originalName) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sartaj-"));
  const ext = extensionFor(mimeType, originalName);
  const inputPath = path.join(dir, `input.${ext}`);
  const outputPath = path.join(dir, "speech.wav");
  await fs.writeFile(inputPath, buffer);
  try {
    await runFfmpeg([
      "-y",
      "-i",
      inputPath,
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      outputPath,
    ]);
    const wav = await fs.readFile(outputPath);
    return { wav, dir, inputPath, outputPath, converted: true };
  } catch (error) {
    return {
      wav: buffer,
      dir,
      inputPath,
      outputPath: inputPath,
      converted: false,
      conversionError: error.message,
      mimeType: mimeType || "application/octet-stream",
      filename: `speech.${ext}`,
    };
  }
}

async function cleanup(dir) {
  if (!dir) return;
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

function newId() {
  return crypto.randomBytes(6).toString("hex");
}

module.exports = {
  extensionFor,
  toWav16k,
  cleanup,
  newId,
};
