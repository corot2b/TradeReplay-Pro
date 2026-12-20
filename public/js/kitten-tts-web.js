// On-device KittenML/kitten-tts-2-pico ONNX Text-to-Speech Client (Browser / Android WebView / Tauri)
// Runs all heavy parsing, ONNX compilation, and inference inside a dedicated background Web Worker
// so the main thread & chart stay smooth at 60 FPS with zero lag spikes.

export const SAMPLE_RATE = 24000;
export const DEFAULT_VOICE_ID = 'otis';

export const KITTEN_VOICES = [
  { id: 'eleanor', name: 'Eleanor', gender: 'Female', description: 'Somber historian · calm, articulate', sampleUrl: '/tts-samples/eleanor.wav' },
  { id: 'edith', name: 'Edith', gender: 'Female', description: 'Soft, gentle storyteller', sampleUrl: '/tts-samples/edith.wav' },
  { id: 'otis', name: 'Otis', gender: 'Male', description: 'Warm, deep rumbling baritone', sampleUrl: '/tts-samples/otis.wav' },
  { id: 'frank', name: 'Frank', gender: 'Male', description: 'Grizzled, gravelly veteran', sampleUrl: '/tts-samples/frank.wav' },
];

const MODEL_REL_DIR = 'models/kitten-tts-2-pico/';
const ORT_REL_DIR = 'vendor/ort/';

export function resolveVoiceId(voice) {
  const clean = String(voice || '').trim().toLowerCase();
  const hit = KITTEN_VOICES.find((v) => v.id === clean || v.name.toLowerCase() === clean);
  return hit ? hit.id : DEFAULT_VOICE_ID;
}

function assetUrl(relPath) {
  try {
    return new URL(relPath, import.meta.url).href;
  } catch {
    return relPath;
  }
}

export function encodeWavBlob(samples, sampleRate = SAMPLE_RATE) {
  const len = samples.length;
  const buf = new ArrayBuffer(44 + len * 2);
  const v = new DataView(buf);
  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i += 1) v.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  v.setUint32(4, 36 + len * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, 'data');
  v.setUint32(40, len * 2, true);

  let peak = 0;
  for (let i = 0; i < len; i += 1) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const gain = peak > 0.92 ? 0.92 / peak : 1;
  for (let i = 0; i < len; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i] * gain));
    v.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

let _probePromise = null;
let _worker = null;
let _workerLoaded = false;
let _nextReqId = 1;
const _pending = new Map();

export function isWebTtsLoaded() {
  return _workerLoaded;
}

function rejectAllPending(err) {
  for (const [, p] of _pending) {
    p.reject(err);
  }
  _pending.clear();
}

function getWorker() {
  if (_worker) return _worker;
  if (typeof Worker !== 'function') {
    throw new Error('Web Workers are unavailable in this environment.');
  }
  const url = assetUrl('./kitten-tts-worker.js');
  const w = new Worker(url, { type: 'module' });
  w.addEventListener('message', (ev) => {
    const { id, ok, result, error, progress } = ev.data || {};
    const entry = _pending.get(id);
    if (!entry) return;
    if (typeof progress === 'string') {
      entry.onProgress?.(progress);
      return;
    }
    _pending.delete(id);
    if (ok) {
      _workerLoaded = true;
      entry.onProgress?.('');
      entry.resolve(result);
    } else {
      entry.onProgress?.('');
      entry.reject(new Error(error || 'TTS worker failed'));
    }
  });
  w.addEventListener('error', (ev) => {
    const err = new Error(ev?.message || 'Kitten TTS worker crashed.');
    _worker = null;
    _workerLoaded = false;
    rejectAllPending(err);
  });
  _worker = w;
  return w;
}

function sendWorker(type, payload, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    let worker;
    try {
      worker = getWorker();
    } catch (err) {
      reject(err);
      return;
    }
    const id = _nextReqId++;
    const onAbort = () => {
      if (_pending.has(id)) {
        _pending.delete(id);
        onProgress?.('');
        reject(new DOMException('Aborted', 'AbortError'));
      }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    _pending.set(id, {
      onProgress,
      resolve: (val) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      reject: (err) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    });
    worker.postMessage({ id, type, payload });
  });
}

/** Fast check that bundled ONNX model + WASM runtime assets are reachable. */
export async function probeWebTtsAssets() {
  if (_workerLoaded) return true;
  if (_probePromise) return _probePromise;
  _probePromise = (async () => {
    if (typeof WebAssembly !== 'object' || typeof BigInt64Array !== 'function' || typeof Worker !== 'function') return false;
    try {
      const mBase = assetUrl(`../${MODEL_REL_DIR}`);
      const oBase = assetUrl(`../${ORT_REL_DIR}`);
      const [mRes, oRes] = await Promise.all([
        fetch(`${mBase}vocab.json`, { method: 'GET', cache: 'force-cache' }),
        fetch(`${oBase}ort-wasm-simd-threaded.mjs`, { method: 'GET', cache: 'force-cache' }),
      ]);
      return Boolean(mRes.ok && oRes.ok);
    } catch {
      return false;
    }
  })();
  const ok = await _probePromise;
  if (!ok) _probePromise = null;
  return ok;
}

let _prewarmPromise = null;

/** Silently warm up the ONNX worker in the background so the first reply speaks immediately without lag. */
export function prewarmWebTts() {
  if (_workerLoaded || _prewarmPromise) return _prewarmPromise || Promise.resolve(true);
  _prewarmPromise = (async () => {
    const ok = await probeWebTtsAssets();
    if (!ok) return false;
    await sendWorker('init', {});
    return true;
  })().catch(() => {
    _prewarmPromise = null;
    return false;
  });
  return _prewarmPromise;
}

/**
 * Synthesize text to a 24 kHz mono Float32Array waveform inside the background Web Worker.
 * Main thread remains completely free (0 ms UI freeze).
 */
export async function synthesizeLocalWeb({ text, voice = DEFAULT_VOICE_ID, speed = 1.0, onProgress, signal } = {}) {
  if (!_workerLoaded) onProgress?.('Loading Kitten TTS voice model in background…');
  const res = await sendWorker('synthesize', { text, voice, speed }, { onProgress, signal });
  return {
    samples: res.samples,
    sampleRate: res.sampleRate || SAMPLE_RATE,
    voice: res.voice || resolveVoiceId(voice),
    durationSec: res.durationSec || (res.samples.length / SAMPLE_RATE),
    toWavBlob: () => encodeWavBlob(res.samples, res.sampleRate || SAMPLE_RATE),
  };
}
