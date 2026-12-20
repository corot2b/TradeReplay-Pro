// Generates real 24 kHz WAV preview samples for all 4 built-in Kitten TTS 2 Pico English voices.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { KITTEN_VOICES, synthesizeWav } from '../lib/kitten-tts.mjs';

const OUT_DIR = path.resolve('public/tts-samples');
const SAMPLE_TEXT = "Hey, I'm Atlas on Backframe. Bitcoin is testing support near $46,500. Want me to check your stop loss?";

mkdirSync(OUT_DIR, { recursive: true });

for (const v of KITTEN_VOICES) {
  const t0 = Date.now();
  const { wav, durationSec } = await synthesizeWav({ text: SAMPLE_TEXT, voice: v.id, speed: 1.0 });
  const file = path.join(OUT_DIR, `${v.id}.wav`);
  writeFileSync(file, wav);
  console.log(`Generated ${v.name.padEnd(8)} -> ${file} (${(wav.length / 1024).toFixed(1)} KB, ${durationSec.toFixed(2)}s audio, ${Date.now() - t0}ms synth)`);
}
