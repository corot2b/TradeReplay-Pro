// Backframe Journal Media Store (IndexedDB) + Live Voice Note Recorder
// Keeps heavy audio blobs & compressed screenshots OUT of localStorage so sync stays fast and never hits 5MB limits.

const DB_NAME = 'bf-journal-media-v1';
const DB_VERSION = 1;
const STORE_AUDIO = 'audio';
const STORE_SHOTS = 'screenshots';

let _dbPromise = null;

function openDb() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_AUDIO)) db.createObjectStore(STORE_AUDIO, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE_SHOTS)) db.createObjectStore(STORE_SHOTS, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Could not open journal media database.'));
  });
  return _dbPromise;
}

function txRun(storeName, mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    const req = fn(store);
    if (req && typeof req.onsuccess !== 'undefined') {
      req.onsuccess = () => { result = req.result; };
      req.onerror = () => reject(req.error);
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
  }));
}

export async function saveAudioBlob(id, blob, meta = {}) {
  if (!id || !blob) return null;
  const mime = meta.mime || blob.type || 'audio/webm';
  const record = { id: String(id), blob, mime, durationSec: Number(meta.durationSec) || 0, name: String(meta.name || 'Voice note'), at: Date.now() };
  await txRun(STORE_AUDIO, 'readwrite', (s) => s.put(record));
  return record;
}

export async function getAudioBlob(id) {
  if (!id) return null;
  return txRun(STORE_AUDIO, 'readonly', (s) => s.get(String(id))).catch(() => null);
}

export async function deleteAudioBlob(id) {
  if (!id) return;
  await txRun(STORE_AUDIO, 'readwrite', (s) => s.delete(String(id))).catch(() => {});
}

export async function saveScreenshot(id, dataUrl, meta = {}) {
  if (!id || !dataUrl) return null;
  const record = { id: String(id), dataUrl, type: String(meta.type || 'image/jpeg'), name: String(meta.name || 'Chart capture'), at: Date.now() };
  await txRun(STORE_SHOTS, 'readwrite', (s) => s.put(record));
  return record;
}

export async function getScreenshot(id) {
  if (!id) return null;
  return txRun(STORE_SHOTS, 'readonly', (s) => s.get(String(id))).catch(() => null);
}

export async function deleteScreenshot(id) {
  if (!id) return;
  await txRun(STORE_SHOTS, 'readwrite', (s) => s.delete(String(id))).catch(() => {});
}

export async function deleteEntryMedia(entry) {
  if (!entry) return;
  await Promise.all([
    ...(entry.voiceNotes || []).map((v) => deleteAudioBlob(v.id)),
    ...(entry.screenshots || []).map((s) => deleteScreenshot(s.id)),
  ]);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(r.error || new Error('Failed to encode media.'));
    r.readAsDataURL(blob);
  });
}

async function dataUrlToBlob(dataUrl, fallbackMime = 'audio/webm') {
  // FileReader exports base64. Decode it locally so restore also works under
  // the app's connect-src policy, without relaxing it or sending audio out.
  const comma = dataUrl.indexOf(',');
  const header = dataUrl.slice(5, comma);
  if (comma < 0 || !/;base64$/i.test(header)) throw new Error('Invalid voice note encoding.');
  const bytes = atob(dataUrl.slice(comma + 1));
  return new Blob([Uint8Array.from(bytes, ch => ch.charCodeAt(0))], { type: header.slice(0, -7) || fallbackMime });
}

export async function exportMediaBundle(entries = []) {
  const audio = {};
  const screenshots = {};
  for (const e of entries) {
    for (const v of e.voiceNotes || []) {
      const rec = await getAudioBlob(v.id);
      if (rec?.blob) {
        try {
          audio[v.id] = {
            mime: rec.mime || v.mime || 'audio/webm',
            durationSec: rec.durationSec || v.durationSec || 0,
            name: rec.name || v.name || 'Voice note',
            dataUrl: await blobToDataUrl(rec.blob),
          };
        } catch {}
      }
    }
    for (const s of e.screenshots || []) {
      const rec = await getScreenshot(s.id);
      if (rec?.dataUrl) {
        screenshots[s.id] = {
          type: rec.type || s.type || 'image/jpeg',
          name: rec.name || s.name || 'Chart capture',
          dataUrl: rec.dataUrl,
        };
      }
    }
  }
  return { audio, screenshots };
}

export async function importMediaBundle(bundle = {}) {
  const audioEntries = Object.entries(bundle.audio || {});
  for (const [id, rec] of audioEntries) {
    if (!String(rec?.dataUrl).startsWith('data:audio/')) throw new Error('Invalid voice note in backup.');
    const blob = await dataUrlToBlob(rec.dataUrl, rec.mime || 'audio/webm');
    await saveAudioBlob(id, blob, rec);
  }
  const shotEntries = Object.entries(bundle.screenshots || {});
  for (const [id, rec] of shotEntries) {
    if (!rec?.dataUrl || !String(rec.dataUrl).startsWith('data:image')) continue;
    await saveScreenshot(id, rec.dataUrl, rec);
  }
}

export function compressImageFile(file, maxWidth = 1800, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve({ dataUrl: String(reader.result || ''), type: file.type || 'image/png', name: file.name || 'screenshot.png' });
      img.onload = () => {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const type = 'image/jpeg';
        const dataUrl = canvas.toDataURL(type, quality);
        resolve({ dataUrl, type, name: file.name || 'screenshot.jpg' });
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function pickAudioMime() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported !== 'function' || MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

/** Real browser voice recorder with live amplitude waveform + optional live SpeechRecognition transcript. */
export class VoiceNoteRecorder {
  constructor({ onLevel, onTick, onTranscript, onError } = {}) {
    this.onLevel = onLevel;
    this.onTick = onTick;
    this.onTranscript = onTranscript;
    this.onError = onError;
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.audioCtx = null;
    this.analyser = null;
    this.raf = 0;
    this.timer = 0;
    this.startedAt = 0;
    this.pausedAccum = 0;
    this.pausedAt = 0;
    this.recognition = null;
    this.finalTranscript = '';
    this.interimTranscript = '';
    this.state = 'idle'; // idle | recording | paused
    this.mime = '';
  }

  static isSupported() {
    return typeof navigator !== 'undefined'
      && Boolean(navigator.mediaDevices?.getUserMedia)
      && typeof MediaRecorder !== 'undefined';
  }

  elapsedSec() {
    if (this.state === 'idle') return 0;
    const now = this.state === 'paused' ? this.pausedAt : Date.now();
    return Math.max(0, (now - this.startedAt - this.pausedAccum) / 1000);
  }

  async start() {
    if (!VoiceNoteRecorder.isSupported()) {
      const err = new Error('Voice recording is not supported in this browser. Try uploading an audio file instead.');
      this.onError?.(err.message);
      throw err;
    }
    this.chunks = [];
    this.finalTranscript = '';
    this.interimTranscript = '';
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    this.mime = pickAudioMime();
    this.recorder = this.mime ? new MediaRecorder(this.stream, { mimeType: this.mime }) : new MediaRecorder(this.stream);
    this.recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };
    this.recorder.start(250);
    this.state = 'recording';
    this.startedAt = Date.now();
    this.pausedAccum = 0;
    this.pausedAt = 0;

    // Live audio level meter
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.audioCtx = new AudioCtx();
        const src = this.audioCtx.createMediaStreamSource(this.stream);
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 64;
        src.connect(this.analyser);
        const buf = new Uint8Array(this.analyser.frequencyBinCount);
        const loop = () => {
          if (this.state === 'idle') return;
          if (this.state === 'recording' && this.analyser) {
            this.analyser.getByteFrequencyData(buf);
            const bars = [];
            const stride = Math.max(1, Math.floor(buf.length / 20));
            for (let i = 0; i < 20; i += 1) {
              bars.push(Math.min(1, (buf[i * stride] || 0) / 180));
            }
            this.onLevel?.(bars);
          }
          this.raf = requestAnimationFrame(loop);
        };
        this.raf = requestAnimationFrame(loop);
      }
    } catch {}

    // Timer
    this.timer = window.setInterval(() => {
      if (this.state === 'recording') this.onTick?.(this.elapsedSec());
    }, 200);

    // Optional live browser Speech-to-Text transcript
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      try {
        this.recognition = new SR();
        this.recognition.continuous = true;
        this.recognition.interimResults = true;
        this.recognition.lang = navigator.language || 'en-US';
        this.recognition.onresult = (event) => {
          let interim = '';
          let fin = this.finalTranscript;
          for (let i = event.resultIndex; i < event.results.length; i += 1) {
            const text = event.results[i][0]?.transcript || '';
            if (event.results[i].isFinal) fin += `${text} `;
            else interim += text;
          }
          this.finalTranscript = fin;
          this.interimTranscript = interim;
          this.onTranscript?.(`${this.finalTranscript}${interim}`.trim());
        };
        this.recognition.onerror = () => {};
        this.recognition.onend = () => {
          if (this.state === 'recording') {
            try { this.recognition.start(); } catch {}
          }
        };
        this.recognition.start();
      } catch {
        this.recognition = null;
      }
    }
  }

  pause() {
    if (this.state !== 'recording' || !this.recorder) return;
    try { this.recorder.pause(); } catch {}
    this.state = 'paused';
    this.pausedAt = Date.now();
    try { this.recognition?.stop(); } catch {}
  }

  resume() {
    if (this.state !== 'paused' || !this.recorder) return;
    try { this.recorder.resume(); } catch {}
    this.pausedAccum += Date.now() - this.pausedAt;
    this.state = 'recording';
    try { this.recognition?.start(); } catch {}
  }

  stop() {
    return new Promise((resolve) => {
      if (!this.recorder || this.state === 'idle') {
        this.cleanup();
        resolve(null);
        return;
      }
      const durationSec = Math.max(0.5, this.elapsedSec());
      const transcript = `${this.finalTranscript}${this.interimTranscript}`.trim();
      const mime = this.recorder.mimeType || this.mime || 'audio/webm';
      this.state = 'idle';
      try { this.recognition?.stop(); } catch {}
      this.recorder.onstop = () => {
        const blob = new Blob(this.chunks, { type: mime });
        this.cleanup();
        resolve({ blob, mime, durationSec, transcript });
      };
      try {
        this.recorder.stop();
      } catch {
        this.cleanup();
        resolve(null);
      }
    });
  }

  cancel() {
    this.state = 'idle';
    try { this.recognition?.stop(); } catch {}
    try { if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop(); } catch {}
    this.cleanup();
  }

  cleanup() {
    cancelAnimationFrame(this.raf);
    clearInterval(this.timer);
    this.raf = 0;
    this.timer = 0;
    try { this.audioCtx?.close(); } catch {}
    this.audioCtx = null;
    this.analyser = null;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
      this.stream = null;
    }
    this.recorder = null;
    this.recognition = null;
    this.state = 'idle';
  }
}
