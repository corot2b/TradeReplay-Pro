// Dedicated Web Worker for KittenML/kitten-tts-2-pico ONNX WASM inference.
// Keeps 3.3 MB dictionary JSON parsing, 7.6 MB ONNX compilation, and all synthesis
// completely off the main UI thread so charts and animations stay butter-smooth.

const SAMPLE_RATE = 24000;
const DEFAULT_VOICE_ID = 'otis';
const MODEL_REL_DIR = '../models/kitten-tts-2-pico/';
const ORT_REL_DIR = '../vendor/ort/';

const KITTEN_VOICE_IDS = new Set(['eleanor', 'edith', 'otis', 'frank']);

function resolveVoiceId(voice) {
  const clean = String(voice || '').trim().toLowerCase();
  return KITTEN_VOICE_IDS.has(clean) ? clean : DEFAULT_VOICE_ID;
}

function assetUrl(relPath) {
  return new URL(relPath, import.meta.url).href;
}

function readAscii(bytes, start, len) {
  let out = '';
  for (let i = 0; i < len; i += 1) out += String.fromCharCode(bytes[start + i]);
  return out;
}

async function inflateRawBytes(slice) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('Compressed NPZ voices require DecompressionStream support.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(slice);
  writer.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

function parseNpyFloat32(npyBytes) {
  if (npyBytes.length < 10 || readAscii(npyBytes, 0, 6) !== '\x93NUMPY') return null;
  const view = new DataView(npyBytes.buffer, npyBytes.byteOffset, npyBytes.byteLength);
  const major = npyBytes[6];
  const headerLen = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  const hdrStart = major === 1 ? 10 : 12;
  const header = readAscii(npyBytes, hdrStart, headerLen);
  const shapeMatch = header.match(/'shape':\s*\(([^)]*)\)/);
  const shape = shapeMatch
    ? shapeMatch[1].split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  const dataStart = hdrStart + headerLen;
  const count = Math.floor((npyBytes.byteLength - dataStart) / 4);
  const out = new Float32Array(count);
  const dv = new DataView(npyBytes.buffer, npyBytes.byteOffset + dataStart, count * 4);
  for (let i = 0; i < count; i += 1) out[i] = dv.getFloat32(i * 4, true);
  return { shape, data: out };
}

async function parseNpzFloat32(arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = {};
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    let compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = readAscii(bytes, offset + 30, nameLen);
    const dataStart = offset + 30 + nameLen + extraLen;

    if ((flags & 0x08) && compSize === 0) {
      let scan = dataStart;
      while (scan + 4 <= bytes.length) {
        const s = view.getUint32(scan, true);
        if (s === 0x04034b50 || s === 0x02014b50 || s === 0x08074b50) break;
        scan += 1;
      }
      compSize = scan - dataStart;
    }

    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);
    offset = dataStart + compSize;
    if ((flags & 0x08) && offset + 12 <= bytes.length && view.getUint32(offset, true) === 0x08074b50) {
      offset += 16;
    }

    if (!name.endsWith('.npy')) continue;
    const npyBytes = method === 8 ? await inflateRawBytes(rawSlice) : rawSlice;
    const npy = parseNpyFloat32(npyBytes);
    if (npy) out[name.slice(0, -4).toLowerCase()] = npy;
  }
  return out;
}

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
  return Number.isFinite(val) ? intToWords(val) : raw;
}

function normalizeTextForSpeech(input = '') {
  let s = String(input || '');
  s = s.replace(/\[\[ACTION:\{[\s\S]*?\}\]\]/g, ' ');
  s = s.replace(/```[\s\S]*?```/g, ' ');
  s = s.replace(/`([^`]+)`/g, '$1');
  s = s.replace(/[*_~#>|]/g, ' ');
  s = s.replace(/https?:\/\/\S+/g, 'link');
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
  return s.replace(/\s+/g, ' ').trim();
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
  for (let i = 3; i <= low.length - 3; i += 1) {
    const a = low.slice(0, i);
    const b = low.slice(i);
    if (dict[a] && dict[b]) return `${dict[a]}${dict[b]}`;
  }
  return low.split('').map((ch) => LETTER_IPA[ch] || '').join('');
}

function textToTokenIds(text, dict, vocab) {
  const clean = normalizeTextForSpeech(text);
  if (!clean) return [];
  const parts = clean.match(/[A-Za-z']+|[.,!?;:()\-]/g) || [];
  let ipa = '';
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    if (/^[.,!?;:()\-]$/.test(p)) {
      ipa += p === '-' ? ' ' : p;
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

function splitTtsChunks(text, maxChars = 220) {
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

let enginePromise = null;

async function fetchOrThrow(url, label) {
  const r = await fetch(url, { cache: 'force-cache' });
  if (!r.ok) throw new Error(`Failed to load ${label} (${r.status})`);
  return r;
}

async function ensureEngine() {
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const mBase = assetUrl(MODEL_REL_DIR);
    const oBase = assetUrl(ORT_REL_DIR);

    const [ortMod, vocab, dict, voicesBuf, modelBuf] = await Promise.all([
      import(`${oBase}ort.wasm.bundle.min.mjs`),
      fetchOrThrow(`${mBase}vocab.json`, 'vocab.json').then((r) => r.json()),
      fetchOrThrow(`${mBase}cmu_misaki_us.json`, 'pronunciation dictionary').then((r) => r.json()),
      fetchOrThrow(`${mBase}voices_en.npz`, 'voice embeddings').then((r) => r.arrayBuffer()),
      fetchOrThrow(`${mBase}kitten_tts_2_pico_en.onnx`, 'Kitten TTS model').then((r) => r.arrayBuffer()),
    ]);

    const ort = ortMod?.default && ortMod.InferenceSession == null ? ortMod.default : ortMod;
    if (!ort?.InferenceSession || !ort?.Tensor) {
      throw new Error('ONNX Runtime Web failed to initialize.');
    }

    if (ort.env?.wasm) {
      ort.env.wasm.wasmPaths = oBase;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.wasm.simd = true;
    }

    const voices = await parseNpzFloat32(voicesBuf);
    const session = await ort.InferenceSession.create(new Uint8Array(modelBuf), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });

    return { ort, vocab, dict, voices, session };
  })().catch((err) => {
    enginePromise = null;
    throw err;
  });
  return enginePromise;
}

async function runSynthesize({ text, voice = DEFAULT_VOICE_ID, speed = 1.0 }) {
  const { ort, vocab, dict, voices, session } = await ensureEngine();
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
      segments.push(Float32Array.from(wave));
      if (c < chunks.length - 1) segments.push(gap);
    }
  }

  const totalLen = segments.reduce((s, a) => s + a.length, 0);
  if (!totalLen) throw new Error('Synthesis produced empty audio.');
  const samples = new Float32Array(totalLen);
  let pos = 0;
  for (const seg of segments) {
    samples.set(seg, pos);
    pos += seg.length;
  }

  let peak = 0;
  for (let i = 0; i < totalLen; i += 1) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0.92) {
    const gain = 0.92 / peak;
    for (let i = 0; i < totalLen; i += 1) samples[i] *= gain;
  }

  return { samples, sampleRate: SAMPLE_RATE, voice: voiceId, durationSec: totalLen / SAMPLE_RATE };
}

self.addEventListener('message', async (ev) => {
  const { id, type, payload } = ev.data || {};
  if (!id) return;
  try {
    if (type === 'init') {
      await ensureEngine();
      self.postMessage({ id, ok: true });
      return;
    }
    if (type === 'synthesize') {
      self.postMessage({ id, progress: 'Synthesizing voice…' });
      const res = await runSynthesize(payload || {});
      self.postMessage(
        { id, ok: true, result: res },
        [res.samples.buffer],
      );
      return;
    }
    throw new Error(`Unknown worker command: ${type}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
});
