#!/usr/bin/env node
/**
 * Generates public/sounds/alert.wav — the chime that plays before the TTS voice.
 *
 * Synthesised rather than shipped as a binary blob so the repo stays text-only
 * and the sound is tweakable (change the notes below and re-run `npm run
 * gen:sound`). 16-bit mono PCM at 44.1kHz, which every browser and OBS's CEF
 * decode natively with no codec involved.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SAMPLE_RATE = 44_100;
const DURATION = 1.4;
const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, "../public/sounds/alert.wav");

// A rising major triad reads as "good news" almost universally.
const notes = [
  { freq: 783.99, start: 0.0, decay: 7.0 }, // G5
  { freq: 1046.5, start: 0.09, decay: 6.5 }, // C6
  { freq: 1318.51, start: 0.18, decay: 4.2 }, // E6
];

const frames = Math.floor(SAMPLE_RATE * DURATION);
const samples = new Float32Array(frames);

for (const note of notes) {
  const startFrame = Math.floor(note.start * SAMPLE_RATE);
  for (let i = startFrame; i < frames; i++) {
    const t = (i - startFrame) / SAMPLE_RATE;
    const envelope = Math.exp(-note.decay * t);
    // A touch of 2nd/3rd harmonic turns a plain sine into something bell-like.
    const wave =
      Math.sin(2 * Math.PI * note.freq * t) +
      0.35 * Math.sin(2 * Math.PI * note.freq * 2 * t) +
      0.12 * Math.sin(2 * Math.PI * note.freq * 3 * t);
    samples[i] += wave * envelope * 0.28;
  }
}

// 4ms fades stop the DAC from clicking at the boundaries.
const fade = Math.floor(0.004 * SAMPLE_RATE);
for (let i = 0; i < fade; i++) {
  samples[i] *= i / fade;
  samples[frames - 1 - i] *= i / fade;
}

// Normalise to -1.5dBFS so the chime never clips under OBS's own gain.
let peak = 0;
for (const s of samples) peak = Math.max(peak, Math.abs(s));
const gain = peak > 0 ? 0.84 / peak : 1;

const dataBytes = frames * 2;
const buffer = Buffer.alloc(44 + dataBytes);

buffer.write("RIFF", 0);
buffer.writeUInt32LE(36 + dataBytes, 4);
buffer.write("WAVE", 8);
buffer.write("fmt ", 12);
buffer.writeUInt32LE(16, 16); // PCM chunk size
buffer.writeUInt16LE(1, 20); // format = PCM
buffer.writeUInt16LE(1, 22); // channels = mono
buffer.writeUInt32LE(SAMPLE_RATE, 24);
buffer.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
buffer.writeUInt16LE(2, 32); // block align
buffer.writeUInt16LE(16, 34); // bits per sample
buffer.write("data", 36);
buffer.writeUInt32LE(dataBytes, 40);

for (let i = 0; i < frames; i++) {
  const clamped = Math.max(-1, Math.min(1, samples[i] * gain));
  buffer.writeInt16LE(Math.round(clamped * 32_767), 44 + i * 2);
}

mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, buffer);
console.log(`Wrote ${target} (${(buffer.length / 1024).toFixed(1)} KiB, ${DURATION}s)`);
