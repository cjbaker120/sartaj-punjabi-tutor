# Sartaj — Interactive Punjabi Tutor

Mobile-first speaking practice for Clayton, with Sartaj as the tutor. Punjabi is shown in plain roman letters by default, with an optional Gurmukhi toggle.

## Run on your computer

The simplest path is in `START-HERE.txt`.

- Mac: double-click `Start-Sartaj-Mac.command`
- Windows: double-click `Start-Sartaj-Windows.bat`

Or, from this folder:

```bash
npm install
npm start
```

Open `http://localhost:3000`.

Node.js 18 or newer is required. Python is not required. `ffmpeg` is not bundled. Demo mode works without `ffmpeg`. Live recording is more reliable with `ffmpeg`, because the server then converts iPhone `audio/mp4` and Chrome `audio/webm` to 16 kHz mono WAV. If `ffmpeg` is missing, the server sends the original recording to Sarvam, which accepts those formats.

## Sarvam AI

On startup, the server reads `SARVAM_API_KEY` from the environment. If a `.env` file is in this folder, it is loaded automatically and does not override a key that is already set. Copy `.env.example` to `.env` and paste the key there. The key stays on the server and is never sent to the browser.

Without the key, the app runs in demo mode: lessons, progress, model lines, and coaching still work, and the browser speech tools are used when available.

Live mode uses:

- Speech to text: `POST https://api.sarvam.ai/speech-to-text`, model `saaras:v4`, language `pa-IN`, modes `transcribe` and `translit`
- Text to speech: `POST https://api.sarvam.ai/text-to-speech`, model `bulbul:v3`, speaker `mani`, language `pa-IN` (slow playback uses `pace` 0.7)
- Coaching and conversation: `POST https://api.sarvam.ai/v1/chat/completions`, model `sarvam-105b-conversations`

`sarvam-m` is no longer accepted by Sarvam, so coaching uses the current conversation model. `mani` is Sarvam's recommended male Bulbul v3 voice for Punjabi.

## Practice tracks

1. Verb conjugation
2. Postpositions and word shifts
3. Everyday sentences
4. Free conversation with Sartaj

Progress is saved in the browser.
