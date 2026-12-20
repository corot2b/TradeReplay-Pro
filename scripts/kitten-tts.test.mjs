import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import {
  MODEL_DIR,
  SAMPLE_RATE,
  KITTEN_VOICES,
  DEFAULT_VOICE_ID,
  resolveVoiceId,
  parseNpzFloat32,
  normalizeTextForSpeech,
  textToTokenIds,
  splitTtsChunks,
  encodeWavPcm16,
  isModelPresent,
  synthesizeWav,
} from '../lib/kitten-tts.mjs';

test('model files are present locally', () => {
  assert.equal(isModelPresent(MODEL_DIR), true);
  assert.equal(KITTEN_VOICES.length, 4);
  assert.deepEqual(
    KITTEN_VOICES.map((v) => v.id),
    ['eleanor', 'edith', 'otis', 'frank'],
  );
});

test('resolveVoiceId handles case, names, and fallback', () => {
  assert.equal(resolveVoiceId('Eleanor'), 'eleanor');
  assert.equal(resolveVoiceId('EDITH'), 'edith');
  assert.equal(resolveVoiceId('  otis '), 'otis');
  assert.equal(resolveVoiceId('Frank'), 'frank');
  assert.equal(resolveVoiceId('unknown_voice'), DEFAULT_VOICE_ID);
  assert.equal(resolveVoiceId(''), DEFAULT_VOICE_ID);
});

test('normalizeTextForSpeech expands currency, percentages, and trading shorthand', () => {
  const out = normalizeTextForSpeech(
    '[[ACTION:{"type":"noop"}]] **BTCUSDT** 1h support at $46,500 (+2.5%) — check SL, TP & RR!',
  );
  assert.ok(!out.includes('ACTION'));
  assert.ok(!out.includes('**'));
  assert.match(out, /bitcoin/i);
  assert.match(out, /one hour/i);
  assert.match(out, /forty six thousand five hundred dollars/i);
  assert.match(out, /two point five percent/i);
  assert.match(out, /stop loss/i);
  assert.match(out, /take profit/i);
  assert.match(out, /risk reward/i);
});

test('textToTokenIds maps words and compound words to valid vocab IDs', () => {
  const vocab = JSON.parse(readFileSync(path.join(MODEL_DIR, 'vocab.json'), 'utf8'));
  const dict = JSON.parse(readFileSync(path.join(MODEL_DIR, 'cmu_misaki_us.json'), 'utf8'));
  const ids = textToTokenIds("Hey, I'm Atlas on Backframe.", dict, vocab);
  assert.ok(ids.length > 10);
  assert.equal(ids[0], 0);
  assert.equal(ids[ids.length - 1], 0);
  assert.ok(ids.every((id) => Number.isInteger(id) && id >= 0));
});

test('splitTtsChunks splits long text at sentence/clause boundaries', () => {
  const text = 'Bitcoin broke resistance cleanly. Volume surged on the one hour close. Watch for a clean retest before entering with a tight stop loss.';
  const chunks = splitTtsChunks(text, 75);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((c) => c.length <= 75));
});

test('encodeWavPcm16 writes valid RIFF/WAVE header and clamps peak safely', () => {
  const samples = new Float32Array(2400);
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.sin(i * 0.1) * 1.4;
  const wav = encodeWavPcm16(samples, SAMPLE_RATE);
  assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wav.readUInt16LE(20), 1); // PCM
  assert.equal(wav.readUInt16LE(22), 1); // Mono
  assert.equal(wav.readUInt32LE(24), SAMPLE_RATE);
  assert.equal(wav.readUInt16LE(34), 16); // 16-bit
  assert.equal(wav.length, 44 + samples.length * 2);
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i += 1) {
    maxAbs = Math.max(maxAbs, Math.abs(wav.readInt16LE(44 + i * 2)));
  }
  assert.ok(maxAbs > 10000 && maxAbs <= 30500); // Peak normalized ~0.92
});

test('parseNpzFloat32 reads all 4 voice embeddings from voices_en.npz', () => {
  const npz = parseNpzFloat32(readFileSync(path.join(MODEL_DIR, 'voices_en.npz')));
  for (const v of KITTEN_VOICES) {
    assert.ok(npz[v.id], `missing voice ${v.id}`);
    assert.deepEqual(npz[v.id].shape, [510, 256]);
    assert.equal(npz[v.id].data.length, 510 * 256);
    assert.ok(Number.isFinite(npz[v.id].data[0]));
  }
});

test('pre-generated voice samples exist and are non-silent 24 kHz WAVs', () => {
  for (const v of KITTEN_VOICES) {
    const file = path.resolve('public/tts-samples', `${v.id}.wav`);
    assert.equal(existsSync(file), true, `missing sample ${file}`);
    const b = readFileSync(file);
    assert.equal(b.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(b.readUInt32LE(24), SAMPLE_RATE);
    const dataLen = b.readUInt32LE(40);
    assert.ok(dataLen > SAMPLE_RATE * 2); // > 1 second of audio
    let sq = 0;
    const count = dataLen / 2;
    for (let i = 0; i < count; i += 1) {
      const s = b.readInt16LE(44 + i * 2) / 32768;
      sq += s * s;
    }
    const rms = Math.sqrt(sq / count);
    assert.ok(rms > 0.03, `sample ${v.id} RMS too quiet: ${rms}`);
  }
});

test('synthesizeWav produces valid non-silent audio locally', async (t) => {
  try {
    await import('onnxruntime-node');
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND') {
      t.skip('onnxruntime-node is not installed in this environment');
      return;
    }
    throw err;
  }
  const res = await synthesizeWav({ text: 'Atlas online.', voice: 'eleanor', speed: 1.0 });
  assert.equal(res.voice, 'eleanor');
  assert.equal(res.sampleRate, SAMPLE_RATE);
  assert.ok(res.durationSec > 0.4);
  assert.equal(res.wav.subarray(0, 4).toString('ascii'), 'RIFF');
});
