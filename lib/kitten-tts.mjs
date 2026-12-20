// Local KittenML/kitten-tts-2-pico ONNX Text-to-Speech Engine (Pure Node.js + onnxruntime-node)
// Runs 100% locally on CPU at 24 kHz with zero Python or cloud dependency.

import { readFileSync, existsSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MODEL_DIR = path.resolve(__dirname, '../models/kitten-tts-2-pico');
export const SAMPLE_RATE = 24000;

export const KITTEN_VOICES = [
  { id: 'eleanor', name: 'Eleanor', gender: 'Female', description: 'Somber historian · calm, articulate', sampleUrl: '/tts-samples/eleanor.wav' },
  { id: 'edith', name: 'Edith', gender: 'Female', description: 'Soft, gentle storyteller', sampleUrl: '/tts-samples/edith.wav' },
  { id: 'otis', name: 'Otis', gender: 'Male', description: 'Warm, deep rumbling baritone', sampleUrl: '/tts-samples/otis.wav' },
  { id: 'frank', name: 'Frank', gender: 'Male', description: 'Grizzled, gravelly veteran', sampleUrl: '/tts-samples/frank.wav' },
];

export const DEFAULT_VOICE_ID = 'otis';

export function resolveVoiceId(voice) {
  const clean = String(voice || '').trim().toLowerCase();
  const hit = KITTEN_VOICES.find((v) => v.id === clean || v.name.toLowerCase() === clean);
  return hit ? hit.id : DEFAULT_VOICE_ID;
}

/** Pure-Node reader for NumPy .npz (ZIP archive of uncompressed or deflated .npy float32 arrays). */
export function parseNpzFloat32(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const out = {};
  let offset = 0;
  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const method = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const uncompSize = buf.readUInt32LE(offset + 22);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const flags = buf.readUInt16LE(offset + 6);
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;

    let actualComp = compSize;
    if ((flags & 0x08) && actualComp === 0) {
      // Data descriptor fallback (scan for next local header or central dir).
      let scan = dataStart;
      while (scan + 4 <= buf.length) {
        const s = buf.readUInt32LE(scan);
        if (s === 0x04034b50 || s === 0x02014b50 || s === 0x08074b50) break;
        scan += 1;
      }
      actualComp = scan - dataStart;
    }

    const rawSlice = buf.subarray(dataStart, dataStart + actualComp);
    const npyBuf = method === 8 ? inflateRawSync(rawSlice) : rawSlice;
    offset = dataStart + actualComp;
    if (flags & 0x08 && offset + 12 <= buf.length && buf.readUInt32LE(offset) === 0x08074b50) {
      offset += 16;
    }

    if (!name.endsWith('.npy')) continue;
    const key = name.slice(0, -4).toLowerCase();
    const npy = parseNpyFloat32(npyBuf);
    if (npy) out[key] = npy;
    void uncompSize;
  }
  return out;
}

function parseNpyFloat32(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (buf.length < 10 || buf.subarray(0, 6).toString('latin1') !== '\x93NUMPY') return null;
  const major = buf[6];
  const headerLen = major === 1 ? buf.readUInt16LE(8) : buf.readUInt32LE(8);
  const hdrStart = major === 1 ? 10 : 12;
  const header = buf.subarray(hdrStart, hdrStart + headerLen).toString('latin1');
  const shapeMatch = header.match(/'shape':\s*\(([^)]*)\)/);
  const shape = shapeMatch
    ? shapeMatch[1].split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  const dataStart = hdrStart + headerLen;
  const view = new DataView(buf.buffer, buf.byteOffset + dataStart, buf.byteLength - dataStart);
  const count = Math.floor(view.byteLength / 4);
  const arr = new Float32Array(count);
  for (let i = 0; i < count; i += 1) arr[i] = view.getFloat32(i * 4, true);
  return { shape, data: arr };
}

// --- English Number & Trading Shorthand Normalization ---
const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function intToWords(n) {
  n = Math.floor(Math.abs(n));
  if (n === 0) return 'zero';
  if (n < 20) return ONES[n];
  if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`;
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ' ' + intToWords(n % 100) : ''}`;
  if (n < 1e6) return `${intToWords(Math.floor(n / 1000))} thousand${n % 1000 ? ' ' + intToWords(n % 1000) : ''}`;
  if (n < 1e9) return `${intToWords(Math.floor(n / 1e6))} million${n % 1e6 ? ' ' + intToWords(n % 1e6) : ''}`;
  return String(n).split('').map((d) => ONES[Number(d)] || 'zero').join(' ');
}

function numberTokenToWords(raw) {
  const clean = raw.replace(/,/g, '');
  if (/^\d+\.\d+$/.test(clean)) {
    const [a, b] = clean.split('.');
    return `${intToWords(Number(a))} point ${b.split('').map((d) => (d === '0' ? 'zero' : ONES[Number(d)])).join(' ')}`;
  }
  const val = Number(clean);
  if (!Number.isFinite(val)) return raw;
  return intToWords(val);
}

export function normalizeTextForSpeech(input = '') {
  let s = String(input || '');
  // Strip markdown formatting, action tags, code fences, emojis
  s = s.replace(/\[\[ACTION:\{[\s\S]*?\}\]\]/g, ' ');
  s = s.replace(/```[\s\S]*?```/g, ' ');
  s = s.replace(/`([^`]+)`/g, '$1');
  s = s.replace(/[*_~#>|]/g, ' ');
  s = s.replace(/https?:\/\/\S+/g, 'link');
  // Currency, % and trading shorthand
  s = s.replace(/\$(\d[\d,]*(?:\.\d+)?)/g, (_, n) => `${numberTokenToWords(n)} dollars`);
  s = s.replace(/(\d[\d,]*(?:\.\d+)?)\s*%/g, (_, n) => `${numberTokenToWords(n)} percent`);
  s = s.replace(/\bBTCUSDT\b/gi, 'bitcoin');
  s = s.replace(/\bETHUSDT\b/gi, 'ethereum');
  s = s.replace(/\bEURUSD\b/gi, 'euro dollar');
  s = s.replace(/\bXAUUSD\b/gi, 'gold');
  s = s.replace(/\bBTC\b/g, 'bitcoin');
  s = s.replace(/\bETH\b/g, 'ethereum');
  s = s.replace(/\b(\d+)h\b/gi, (_, n) => `${numberTokenToWords(n)} hour`);
  s = s.replace(/\b(\d+)m\b/gi, (_, n) => `${numberTokenToWords(n)} minute`);
  s = s.replace(/\bSL\b/g, 'stop loss');
  s = s.replace(/\bTP\b/g, 'take profit');
  s = s.replace(/\bRR\b/g, 'risk reward');
  s = s.replace(/\bBE\b/g, 'break even');
  s = s.replace(/\bFVG\b/g, 'fair value gap');
  s = s.replace(/\bBOS\b/g, 'break of structure');
  s = s.replace(/\bHTF\b/g, 'higher timeframe');
  s = s.replace(/\bP&L\b/gi, 'P and L');
  s = s.replace(/\bAVWAP\b/gi, 'anchored vee wap');
  s = s.replace(/\bVWAP\b/gi, 'vee wap');
  s = s.replace(/\b(\d[\d,]*(?:\.\d+)?)\b/g, (m) => numberTokenToWords(m));
  s = s.replace(/[—–]/g, ', ');
  s = s.replace(/→/g, ' to ');
  s = s.replace(/[·•]/g, ', ');
  s = s.replace(/[^\x20-\x7E]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

const LETTER_IPA = {
  a: 'æ', b: 'b', c: 'k', d: 'd', e: 'ɛ', f: 'f', g: 'ɡ', h: 'h',
  i: 'ɪ', j: 'ʤ', k: 'k', l: 'l', m: 'm', n: 'n', o: 'ɑ', p: 'p',
  q: 'k', r: 'ɹ', s: 's', t: 't', u: 'ʌ', v: 'v', w: 'w', x: 'ks',
  y: 'j', z: 'z',
};

function wordToIpa(word, dict) {
  const low = word.toLowerCase();
  if (dict[low]) return dict[low];
  const stripped = low.replace(/'s$/, '');
  if (stripped !== low && dict[stripped]) return `${dict[stripped]}z`;
  if (low.endsWith('s') && dict[low.slice(0, -1)]) return `${dict[low.slice(0, -1)]}z`;
  if (low.endsWith('ed') && dict[low.slice(0, -2)]) return `${dict[low.slice(0, -2)]}d`;
  if (low.endsWith('ing') && dict[low.slice(0, -3)]) return `${dict[low.slice(0, -3)]}ɪŋ`;
  // Simple compound split (e.g. "backframe" -> "back" + "frame")
  for (let i = 3; i <= low.length - 3; i += 1) {
    const a = low.slice(0, i);
    const b = low.slice(i);
    if (dict[a] && dict[b]) return `${dict[a]}${dict[b]}`;
  }
  return low.split('').map((ch) => LETTER_IPA[ch] || '').join('');
}

export function textToTokenIds(text, dict, vocab) {
  const clean = normalizeTextForSpeech(text);
  if (!clean) return [];
  const parts = clean.match(/[A-Za-z']+|[.,!?;:()\-]/g) || [];
  let ipa = '';
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    if (/^[.,!?;:()\-]$/.test(p)) {
      if (p === '-') ipa += ' ';
      else ipa += p;
    } else {
      if (ipa && !ipa.endsWith(' ') && !ipa.endsWith('(')) ipa += ' ';
      ipa += wordToIpa(p, dict);
    }
  }
  const ids = [0];
  for (const ch of ipa) {
    const id = vocab[ch];
    if (typeof id === 'number') ids.push(id);
  }
  ids.push(0);
  return ids;
}

export function splitTtsChunks(text, maxChars = 220) {
  const clean = normalizeTextForSpeech(text);
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const chunks = [];
  for (const sent of sentences) {
    if (sent.length <= maxChars) {
      chunks.push(sent);
      continue;
    }
    const clauses = sent.split(/(?<=[,;:])\s+/).filter(Boolean);
    let cur = '';
    for (const cl of clauses) {
      if (!cur) cur = cl;
      else if (`${cur} ${cl}`.length <= maxChars) cur = `${cur} ${cl}`;
      else { chunks.push(cur); cur = cl; }
    }
    if (cur) chunks.push(cur);
  }
  return chunks.slice(0, 12);
}

/** Encodes a Float32Array mono waveform (-1..1) as a 16-bit PCM WAV Buffer. */
export function encodeWavPcm16(samples, sampleRate = SAMPLE_RATE) {
  const len = samples.length;
  const buf = Buffer.alloc(44 + len * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + len * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20);  // PCM format
  buf.writeUInt16LE(1, 22);  // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32);  // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(len * 2, 40);

  // Soft peak normalization to keep volume crisp without clipping
  let peak = 0;
  for (let i = 0; i < len; i += 1) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const gain = peak > 0.92 ? 0.92 / peak : 1;
  for (let i = 0; i < len; i += 1) {
    const v = Math.max(-1, Math.min(1, samples[i] * gain));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

let _enginePromise = null;

export function isModelPresent(dir = MODEL_DIR) {
  return existsSync(path.join(dir, 'kitten_tts_2_pico_en.onnx'))
    && existsSync(path.join(dir, 'voices_en.npz'))
    && existsSync(path.join(dir, 'vocab.json'))
    && existsSync(path.join(dir, 'cmu_misaki_us.json'));
}

async function loadEngine(dir = MODEL_DIR) {
  if (_enginePromise) return _enginePromise;
  _enginePromise = (async () => {
    if (!isModelPresent(dir)) {
      throw new Error('Kitten TTS 2 Pico model files are missing in models/kitten-tts-2-pico/.');
    }
    const ort = await import('onnxruntime-node');
    const vocab = JSON.parse(readFileSync(path.join(dir, 'vocab.json'), 'utf8'));
    const dict = JSON.parse(readFileSync(path.join(dir, 'cmu_misaki_us.json'), 'utf8'));
    const voices = parseNpzFloat32(readFileSync(path.join(dir, 'voices_en.npz')));
    const session = await ort.InferenceSession.create(path.join(dir, 'kitten_tts_2_pico_en.onnx'), {
      executionProviders: ['cpu'],
    });
    return { ort, vocab, dict, voices, session };
  })().catch((err) => {
    _enginePromise = null;
    throw err;
  });
  return _enginePromise;
}

export async function synthesizeWav({ text, voice = DEFAULT_VOICE_ID, speed = 1.0 } = {}) {
  const { ort, vocab, dict, voices, session } = await loadEngine();
  const voiceId = resolveVoiceId(voice);
  const pack = voices[voiceId] || voices[Object.keys(voices)[0]];
  if (!pack) throw new Error(`Voice "${voiceId}" not found in voices_en.npz.`);

  const rate = Math.max(0.65, Math.min(1.5, Number(speed) || 1.0));
  const chunks = splitTtsChunks(text);
  if (!chunks.length) throw new Error('Empty text for speech synthesis.');

  const segments = [];
  const gap = new Float32Array(Math.round(SAMPLE_RATE * 0.16));
  const rows = pack.shape[0] || 510;
  const dim = pack.shape[1] || 256;

  for (let c = 0; c < chunks.length; c += 1) {
    const ids = textToTokenIds(chunks[c], dict, vocab);
    if (ids.length <= 2) continue;
    const clampedLen = Math.min(510, ids.length);
    const inputBig = new BigInt64Array(clampedLen);
    for (let i = 0; i < clampedLen; i += 1) inputBig[i] = BigInt(ids[i]);

    const styleRow = Math.min(rows - 1, Math.max(0, clampedLen - 2));
    const styleVec = pack.data.subarray(styleRow * dim, (styleRow + 1) * dim);

    const results = await session.run({
      input_ids: new ort.Tensor('int64', inputBig, [1, clampedLen]),
      style: new ort.Tensor('float32', Float32Array.from(styleVec), [1, dim]),
      speed: new ort.Tensor('float32', Float32Array.from([rate]), [1]),
    });
    const wave = results.waveform?.data;
    if (wave && wave.length) {
      // Trim tiny trailing silence artifact smoothly
      segments.push(Float32Array.from(wave));
      if (c < chunks.length - 1) segments.push(gap);
    }
  }

  const totalLen = segments.reduce((s, a) => s + a.length, 0);
  if (!totalLen) throw new Error('Synthesis produced empty audio.');
  const merged = new Float32Array(totalLen);
  let pos = 0;
  for (const seg of segments) { merged.set(seg, pos); pos += seg.length; }

  return {
    wav: encodeWavPcm16(merged, SAMPLE_RATE),
    voice: voiceId,
    sampleRate: SAMPLE_RATE,
    durationSec: totalLen / SAMPLE_RATE,
  };
}

export function getTtsStatus() {
  return {
    available: isModelPresent(),
    engine: 'KittenML/kitten-tts-2-pico',
    backend: 'onnxruntime-node (local CPU, int8)',
    sampleRate: SAMPLE_RATE,
    defaultVoice: DEFAULT_VOICE_ID,
    voices: KITTEN_VOICES,
  };
}
