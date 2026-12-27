// Backframe Floating AI Companion (Atlas) & Encrypted Vault UI.
// Connects to /api/ai/vault/* (AES-256-GCM encrypted ai-vault.enc on the server)
// and /api/ai/companion/* (OpenRouter chat with full live chart, drawing & coaching control).

import { apiUrl, dataMode, isRemoteServer } from './env.js';
import { getAuthHeaders } from './backend-sync.js';
import { aiVaultFetch } from './ai-vault-client.js';
import { prewarmWebTts, probeWebTtsAssets, synthesizeLocalWeb } from './kitten-tts-web.js';
import {
  AI_PROVIDERS,
  DEFAULT_AI_PROVIDER,
  OPENCODE_API_ENDPOINTS,
  defaultModelFor,
  normalizeModelForProvider,
  normalizeOpenCodeEndpoint,
  normalizeProvider,
  providerHint,
  providerKeyPlaceholder,
  providerLabel,
  providerModels,
  providerRequiresKey,
  providerSupportsDirectStream,
} from './ai-models.js';
import { TRADER_SKILLS, parseInstantCommand } from './ai-companion-shared.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

/** Safe markdown formatter — escapes all raw HTML first and renders clean paragraphs & lists. */
function renderSafeMd(text) {
  let normalized = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\[\[ACTION:[\s\S]*?\]\]/g, '')
    .replace(/(?:^|\n|\s)ACTION:\{[^\n]*\}/g, '')
    .replace(/(?:\[\[)?ACTION:\s*\{[\s\S]*$/g, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/([:;.!?])\s*-\s+(?=[A-Z0-9])/g, '$1\n- ')
    .replace(/([.!?])([A-Z][a-z]+(?:\s+))/g, '$1 $2')
    .trim();

  const lines = normalized.split('\n');
  const html = [];
  let listType = null;
  const closeList = () => {
    if (listType) { html.push(`</${listType}>`); listType = null; }
  };
  const fmtInline = (s) => esc(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    const ulMatch = line.match(/^[-*•]\s+(.*)$/);
    if (ulMatch) {
      if (listType !== 'ul') { closeList(); html.push('<ul class="bf-ai-list">'); listType = 'ul'; }
      html.push(`<li>${fmtInline(ulMatch[1])}</li>`);
      continue;
    }
    const olMatch = line.match(/^\d+[.)]\s+(.*)$/);
    if (olMatch) {
      if (listType !== 'ol') { closeList(); html.push('<ol class="bf-ai-list">'); listType = 'ol'; }
      html.push(`<li>${fmtInline(olMatch[1])}</li>`);
      continue;
    }
    closeList();
    html.push(`<p>${fmtInline(line)}</p>`);
  }
  closeList();
  return html.join('') || fmtInline(text);
}

/** Strips markdown formatting so TTS reads cleanly aloud. */
function textForSpeech(text) {
  return String(text || '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/[*_#]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/→/g, ' to ')
    .replace(/[$]+/g, '$')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Splits text into crisp low-latency sentence chunks for instant speech playback. */
function splitSpeechChunks(text, maxChars = 165) {
  const clean = textForSpeech(text).slice(0, 1200);
  if (!clean) return [];
  const raw = clean.match(/[^.!?]+[.!?]*/g) || [clean];
  const chunks = [];
  let buf = '';
  for (const part of raw) {
    const seg = part.trim();
    if (!seg) continue;
    if (!buf) buf = seg;
    else if (buf.length + 1 + seg.length <= maxChars) buf = `${buf} ${seg}`;
    else { chunks.push(buf); buf = seg; }
  }
  if (buf) chunks.push(buf);
  return chunks.slice(0, 8);
}

/** Scores browser voices to select the most natural, human-sounding neural/cloud voice. */
function pickNaturalVoice(voices, language = 'auto') {
  if (!Array.isArray(voices) || !voices.length) return null;
  const preferHindi = language === 'hinglish';
  let best = null;
  let bestScore = -1;
  for (const v of voices) {
    const name = String(v.name || '');
    const lang = String(v.lang || '');
    let score = 0;
    if (preferHindi) {
      if (/^en-IN$/i.test(lang)) score += 60;
      else if (/^hi-IN$/i.test(lang)) score += 50;
      else if (/en-(US|GB)/i.test(lang)) score += 30;
      else continue;
    } else {
      if (/^en-US$/i.test(lang)) score += 45;
      else if (/^en-GB$/i.test(lang)) score += 42;
      else if (/^en-IN$/i.test(lang)) score += 36;
      else if (/^en-/i.test(lang)) score += 28;
      else continue;
    }
    if (/natural|neural|online|enhanced|premium/i.test(name)) score += 45;
    if (/google (uk english male|us english)|microsoft (ryan|aria|guy|andrew|neerja|prabhat|sonia)|samantha|daniel|karen|rishi|ava|zoe|allison|serena/i.test(name)) score += 30;
    if (/espeak|festival|compact|david desktop|zira desktop/i.test(name)) score -= 35;
    if (v.localService === false) score += 8;
    if (score > bestScore) { bestScore = score; best = v; }
  }
  return best || voices.find((v) => /^en/i.test(v.lang)) || voices[0];
}

function parseWakePhrase(transcript) {
  const raw = String(transcript || '').trim();
  if (!raw) return { matched: false, command: '' };
  const m = raw.match(/(?:^|[\s,.!?])(?:hey|hi|hy|yo|ok|okay|hello)?\s*,?\s*atlas\b[\s,.!?:-]*(.*)$/i);
  if (!m) return { matched: false, command: '' };
  return { matched: true, command: String(m[1] || '').trim() };
}

function playWakeChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(990, ctx.currentTime + 0.09);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.21);
    osc.onended = () => ctx.close().catch(() => {});
  } catch { /* ignore autoplay restrictions */ }
}

const fmtTime = (ts) => {
  try {
    return new Date(ts || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
};

const apiFetch = (sub, opts) => aiVaultFetch(sub, opts);

const ICON_SPARK = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/></svg>`;
const ICON_LOCK = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`;
const ICON_CHAT = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
const ICON_SEND = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>`;
const ICON_CLOSE = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>`;
const ICON_SPEAK = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const ICON_MUTE = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
const ICON_MIC = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="11" rx="3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>`;
const ICON_WAVE = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>`;
const ICON_PLAY = `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><polygon points="6,4 20,12 6,20"/></svg>`;
const ICON_STOP = `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;
const ICON_MEMORY = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;

const DEFAULT_KITTEN_VOICES = [
  { id: 'eleanor', name: 'Eleanor', gender: 'Female', description: 'Somber historian · calm, articulate', sampleUrl: '/tts-samples/eleanor.wav' },
  { id: 'edith', name: 'Edith', gender: 'Female', description: 'Soft, gentle storyteller', sampleUrl: '/tts-samples/edith.wav' },
  { id: 'otis', name: 'Otis', gender: 'Male', description: 'Warm, deep rumbling baritone', sampleUrl: '/tts-samples/otis.wav' },
  { id: 'frank', name: 'Frank', gender: 'Male', description: 'Grizzled, gravelly veteran', sampleUrl: '/tts-samples/frank.wav' },
];
const DEFAULT_VOICE_ID = 'otis';

const VOICE_PREF_KEY = 'bf_ai_voice_on';
const WAKE_PREF_KEY = 'bf_ai_wake_on';
const PROACTIVE_PREF_KEY = 'bf_ai_proactive_on';
const TTS_VOICE_KEY = 'bf_ai_tts_voice';
const TTS_SPEED_KEY = 'bf_ai_tts_speed';
const TTS_ENGINE_KEY = 'bf_ai_tts_engine';
const TTS_SERVER_URL_KEY = 'bf_ai_tts_url';
const SpeechRecCtor = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : null;
const hasTts = () => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';

const readPref = (k, def) => {
  try {
    const v = localStorage.getItem(k);
    return v === null ? def : v === '1';
  } catch { return def; }
};
const writePref = (k, val) => {
  try { localStorage.setItem(k, val ? '1' : '0'); } catch { /* ignore */ }
};
const readStrPref = (k, def) => {
  try {
    const v = localStorage.getItem(k);
    return v ? v : def;
  } catch { return def; }
};
const writeStrPref = (k, val) => {
  try { localStorage.setItem(k, String(val)); } catch { /* ignore */ }
};
const clampSpeed = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num)) return 1.0;
  return Math.round(Math.max(0.75, Math.min(1.35, num)) * 20) / 20;
};

export function initAiCompanion({ getContext, runAction } = {}) {
  if (document.getElementById('bf-ai-root')) return;

  const state = {
    open: false,
    tab: 'chat',
    busy: false,
    unread: false,
    serverOk: true,
    voiceOn: readPref(VOICE_PREF_KEY, true),
    wakeOn: readPref(WAKE_PREF_KEY, false),
    proactiveOn: readPref(PROACTIVE_PREF_KEY, true),
    ttsEngine: readStrPref(TTS_ENGINE_KEY, 'local') === 'browser' ? 'browser' : 'local',
    ttsVoice: readStrPref(TTS_VOICE_KEY, DEFAULT_VOICE_ID),
    ttsSpeed: clampSpeed(readStrPref(TTS_SPEED_KEY, '1.0')),
    ttsAvailable: true,
    ttsBackend: 'checking',
    ttsVoices: DEFAULT_KITTEN_VOICES,
    ttsServerUrl: readStrPref(TTS_SERVER_URL_KEY, ''),
    ttsTesting: false,
    ttsMsg: '',
    ttsMsgKind: '',
    samplePlayingId: null,
    wakeAwake: false,
    speaking: false,
    listening: false,
    greetSpoken: false,
    confirmReset: false,
    vault: { exists: false, unlocked: false, provider: 'openrouter', keyless: false, hasKey: false, keySource: 'none', keyMask: null, model: 'openrouter/free', traderName: '', language: 'en', messageCount: 0, notesCount: 0 },
    messages: [],
    notes: [],
    greeting: '',
    greetDismissed: false,
    vaultMsg: '',
    vaultMsgKind: '',
    pendingImport: null,
    memory: null,
    memoryLoading: false,
    memoryMsg: '',
    memoryMsgKind: '',
    thinkStartedAt: 0,
  };

  let recognizer = null;
  let wakeRecognizer = null;
  let wakeRestartTimer = null;
  let wakeAwaitingUntil = 0;
  let cachedVoices = [];
  let speechToken = 0;
  let activeAudio = null;
  let activeAudioUrl = null;
  let audioCtx = null;
  let activeBufferSource = null;
  let ttsAbort = null;
  let thinkTimer = null;
  let autoHideTimer = null;
  let autoHidePaused = false;
  let autoHideActive = false;
  let lastCheckInAt = Date.now();
  let lastNoSlAlertAt = 0;
  let lastChartSig = '';
  let lastDrawCount = null;
  let lastViewName = '';
  let lastPosCount = null;
  let lastReplayPlaying = null;
  let checkInBusy = false;

  const loadVoices = () => {
    if (!hasTts()) return;
    try { cachedVoices = window.speechSynthesis.getVoices?.() || []; } catch { cachedVoices = []; }
  };
  if (hasTts()) {
    loadVoices();
    try {
      window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
      if ('onvoiceschanged' in window.speechSynthesis) window.speechSynthesis.onvoiceschanged = loadVoices;
    } catch { /* ignore */ }
  }

  const root = document.createElement('div');
  root.id = 'bf-ai-root';
  root.className = 'bf-ai-root';
  root.innerHTML = `
    <div class="bf-ai-greet" id="bf-ai-greet" hidden role="button" tabindex="0" aria-label="Open Atlas">
      <div class="bf-ai-greet-title">Atlas</div>
      <div class="bf-ai-greet-text" id="bf-ai-greet-text"></div>
      <button type="button" class="bf-ai-greet-x" id="bf-ai-greet-x" aria-label="Dismiss message">×</button>
    </div>
    <section class="bf-ai-panel" id="bf-ai-panel" hidden aria-label="Atlas Coach"></section>
    <button type="button" class="bf-ai-fab" id="bf-ai-fab" aria-label="Open Atlas" title="Atlas">
      ${ICON_SPARK}
      <span class="bf-ai-fab-dot" id="bf-ai-fab-dot"></span>
    </button>
  `;
  document.body.appendChild(root);

  const greetEl = root.querySelector('#bf-ai-greet');
  const greetTextEl = root.querySelector('#bf-ai-greet-text');
  const greetX = root.querySelector('#bf-ai-greet-x');
  const panelEl = root.querySelector('#bf-ai-panel');
  const fabEl = root.querySelector('#bf-ai-fab');
  const fabDot = root.querySelector('#bf-ai-fab-dot');

  const safeContext = () => {
    try { return typeof getContext === 'function' ? getContext() : null; } catch { return null; }
  };

  function contextLabel() {
    const ctx = safeContext();
    if (!ctx) return 'Backframe workspace';
    if (ctx.view === 'chart' && ctx.chart?.symbol) {
      const sym = String(ctx.chart.symbol).split(':').pop();
      const d = ctx.chart.drawings?.length || 0;
      return `${sym} · ${ctx.chart.tf || ''}${d ? ` · ${d} draw` : ''}`;
    }
    return ctx.view ? ctx.view.charAt(0).toUpperCase() + ctx.view.slice(1) : 'Dashboard';
  }

  function clearAutoHide() {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
    autoHideActive = false;
    panelEl.classList.remove('is-autohiding', 'is-autohide-paused');
  }

  function scheduleAutoHide(ms = 5000) {
    if (!state.open || state.tab !== 'chat' || state.busy || state.listening) return;
    clearAutoHide();
    autoHideActive = true;
    panelEl.classList.add('is-autohiding');
    if (autoHidePaused || state.speaking) {
      panelEl.classList.add('is-autohide-paused');
      return;
    }
    autoHideTimer = setTimeout(() => {
      autoHideTimer = null;
      autoHideActive = false;
      panelEl.classList.remove('is-autohiding', 'is-autohide-paused');
      if (state.open && state.tab === 'chat' && !state.busy && !state.listening && !state.speaking) {
        const lastAssistant = [...state.messages].reverse().find((m) => m.role === 'assistant');
        toggleOpen(false, { keepSpeaking: false });
        if (lastAssistant?.content) showGreetingBubble(lastAssistant.content, { force: true, transientMs: 5000 });
      }
    }, ms);
  }

  function pauseAutoHide() {
    autoHidePaused = true;
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
    if (autoHideActive) panelEl.classList.add('is-autohide-paused');
  }

  function resumeAutoHide() {
    autoHidePaused = false;
    if (autoHideActive && state.open && state.tab === 'chat' && !state.busy && !state.listening && !state.speaking) {
      scheduleAutoHide(5000);
    }
  }

  panelEl.addEventListener('pointerenter', pauseAutoHide);
  panelEl.addEventListener('pointerleave', resumeAutoHide);
  panelEl.addEventListener('focusin', pauseAutoHide);
  panelEl.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!panelEl.contains(document.activeElement)) resumeAutoHide();
    }, 60);
  });

  function orbState() {
    if (state.listening) return 'listening';
    if (state.busy) return 'thinking';
    if (state.speaking) return 'speaking';
    return 'idle';
  }

  function syncVoiceOrbUi() {
    const mode = orbState();
    const orb = panelEl.querySelector('#bf-voice-orb');
    if (orb) orb.dataset.state = mode;
    const lbl = panelEl.querySelector('#bf-voice-orb-state');
    if (lbl) {
      lbl.textContent = mode === 'listening' ? 'Listening…'
        : mode === 'thinking' ? 'Analyzing chart…'
        : mode === 'speaking' ? 'Atlas speaking'
        : 'Tap orb to talk';
    }
    const talkBtn = panelEl.querySelector('#bf-voice-orb-btn');
    if (talkBtn) talkBtn.setAttribute('aria-label', mode === 'listening' ? 'Stop listening' : mode === 'speaking' ? 'Stop speaking' : 'Talk to Atlas');
    root.dataset.aiState = mode;
  }

  function updateDot() {
    const v = state.vault;
    const ready = Boolean(v.unlocked && (normalizeProvider(v.provider) === 'opencode' || v.hasKey));
    fabDot.classList.toggle('is-unread', !state.open && state.unread);
    fabDot.classList.toggle('is-ready', !state.open && ready && !state.unread);
    fabEl.classList.toggle('is-wake', state.wakeOn && !state.open);
    syncVoiceOrbUi();
  }

  const canSpeak = () => (state.ttsEngine === 'local' && state.ttsAvailable) || hasTts();

  function getTtsBase() {
    const custom = String(state.ttsServerUrl || globalThis.__TRADEREPLAY_TTS_URL__ || '').trim().replace(/\/+$/, '');
    return custom || '';
  }

  function ttsEndpoint(sub) {
    const clean = String(sub || '').replace(/^\/+/, '');
    const custom = getTtsBase();
    if (custom) return `${custom}/${clean}`;
    return apiUrl(clean);
  }

  function isCustomTtsRemote() {
    return Boolean(getTtsBase()) || isRemoteServer();
  }

  function unlockAudio() {
    try {
      const AC = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
      if (!AC) return null;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      return audioCtx;
    } catch {
      return null;
    }
  }

  // Unlock Web Audio on the user's first tap/click/key so WebViews & mobile apps never block TTS after async fetch.
  document.addEventListener('pointerdown', unlockAudio, { passive: true });
  document.addEventListener('keydown', unlockAudio, { passive: true });

  function cleanupAudio() {
    if (activeBufferSource) {
      try {
        activeBufferSource.onended = null;
        activeBufferSource.stop();
        activeBufferSource.disconnect();
      } catch { /* ignore */ }
      activeBufferSource = null;
    }
    if (activeAudio) {
      try {
        activeAudio.onended = null;
        activeAudio.onerror = null;
        activeAudio.pause();
        activeAudio.src = '';
      } catch { /* ignore */ }
      activeAudio = null;
    }
    if (activeAudioUrl) {
      try { URL.revokeObjectURL(activeAudioUrl); } catch { /* ignore */ }
      activeAudioUrl = null;
    }
  }

  function syncSampleBtnUi() {
    panelEl.querySelectorAll('[data-play-sample]').forEach((btn) => {
      const id = btn.dataset.playSample;
      const isPlaying = state.samplePlayingId === id;
      btn.classList.toggle('is-playing', isPlaying);
      btn.setAttribute('aria-pressed', isPlaying ? 'true' : 'false');
      btn.innerHTML = `${isPlaying ? ICON_STOP : ICON_PLAY}<span>${isPlaying ? 'Stop' : 'Sample'}</span>`;
    });
    const testBtn = panelEl.querySelector('#bf-tts-test-btn');
    if (testBtn) {
      testBtn.disabled = state.ttsTesting;
      testBtn.textContent = state.ttsTesting ? 'Synthesizing…' : 'Speak Live';
    }
  }

  function stopSpeaking() {
    speechToken += 1;
    if (ttsAbort) {
      try { ttsAbort.abort(); } catch { /* ignore */ }
      ttsAbort = null;
    }
    cleanupAudio();
    if (hasTts()) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
    state.speaking = false;
    state.samplePlayingId = null;
    state.ttsTesting = false;
    syncVoiceOrbUi();
    if (state.open && state.tab === 'voice') syncSampleBtnUi();
  }

  function ttsSummaryText() {
    const activeVoice = state.ttsVoices.find((v) => v.id === state.ttsVoice) || state.ttsVoices[0];
    const name = activeVoice?.name || state.ttsVoice;
    const spd = `${state.ttsSpeed.toFixed(2)}×`;
    if (state.ttsBackend === 'remote') return `Remote Kitten TTS · 24 kHz · active: ${name} (${spd})`;
    if (state.ttsBackend === 'server') return `On-device ONNX (Server) · 24 kHz · active: ${name} (${spd})`;
    if (state.ttsBackend === 'wasm') return `On-device ONNX (Offline App/Web) · 24 kHz · active: ${name} (${spd})`;
    if (state.ttsAvailable) return `On-device ONNX · 24 kHz · active: ${name} (${spd})`;
    return 'Local ONNX model unavailable — connect a Backframe server below or use Browser Voice';
  }

  async function refreshTtsVoices() {
    const hasCustom = Boolean(getTtsBase());
    let serverOk = false;
    try {
      const r = await fetch(ttsEndpoint('api/tts/voices'), {
        credentials: isCustomTtsRemote() ? 'omit' : 'same-origin',
        headers: hasCustom ? {} : getAuthHeaders(),
      });
      if (r.ok) {
        const data = await r.json().catch(() => null);
        if (data?.available === true) {
          serverOk = true;
          state.ttsAvailable = true;
          state.ttsBackend = hasCustom ? 'remote' : 'server';
          if (Array.isArray(data?.voices) && data.voices.length) state.ttsVoices = data.voices;
          if (!state.ttsVoices.some((v) => v.id === state.ttsVoice)) {
            state.ttsVoice = data?.defaultVoice || DEFAULT_VOICE_ID;
          }
        }
      }
    } catch { /* fall through to on-device WASM probe */ }

    if (!serverOk) {
      const wasmOk = await probeWebTtsAssets();
      if (wasmOk) {
        state.ttsAvailable = true;
        state.ttsBackend = 'wasm';
        if (!state.ttsVoices.length) state.ttsVoices = DEFAULT_KITTEN_VOICES;
        if (!state.ttsVoices.some((v) => v.id === state.ttsVoice)) state.ttsVoice = DEFAULT_VOICE_ID;
      } else {
        state.ttsAvailable = false;
        state.ttsBackend = 'none';
      }
    }
    if (state.open && state.tab === 'voice') renderPanel();
  }

  async function fetchLocalTtsBlob(text, { voice, speed, signal } = {}) {
    const hasCustom = Boolean(getTtsBase());
    const r = await fetch(ttsEndpoint('api/tts'), {
      method: 'POST',
      signal,
      credentials: isCustomTtsRemote() ? 'omit' : 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(hasCustom ? {} : getAuthHeaders()) },
      body: JSON.stringify({ text, voice, speed }),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      throw new Error(err?.error || `TTS failed (${r.status})`);
    }
    return r.blob();
  }

  async function playAudioBlob(blob, token) {
    if (token !== speechToken) return false;
    // Prefer unlocked Web Audio AudioContext so mobile, Android WebView & Tauri apps play WAVs reliably after async fetch.
    const ctx = unlockAudio();
    if (ctx && typeof ctx.decodeAudioData === 'function') {
      try {
        const arr = await blob.arrayBuffer();
        if (token !== speechToken) return false;
        const decoded = await ctx.decodeAudioData(arr.slice(0));
        if (token !== speechToken) return false;
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }
        cleanupAudio();
        return await new Promise((resolve) => {
          const src = ctx.createBufferSource();
          src.buffer = decoded;
          src.connect(ctx.destination);
          activeBufferSource = src;
          src.onended = () => {
            if (activeBufferSource === src) activeBufferSource = null;
            resolve(true);
          };
          try {
            src.start(0);
          } catch {
            if (activeBufferSource === src) activeBufferSource = null;
            resolve(false);
          }
        });
      } catch { /* fall through to HTMLAudioElement */ }
    }
    const url = URL.createObjectURL(blob);
    return playAudioSource(url, token, { isObjectUrl: true });
  }

  function playAudioSource(src, token, { isObjectUrl = false } = {}) {
    return new Promise((resolve) => {
      if (token !== speechToken) {
        if (isObjectUrl) URL.revokeObjectURL(src);
        resolve(false);
        return;
      }
      cleanupAudio();
      const audio = new Audio(src);
      audio.setAttribute('playsinline', '');
      activeAudio = audio;
      activeAudioUrl = isObjectUrl ? src : null;
      audio.onended = () => {
        if (activeAudio === audio) cleanupAudio();
        resolve(true);
      };
      audio.onerror = () => {
        if (activeAudio === audio) cleanupAudio();
        resolve(false);
      };
      audio.play().catch(() => {
        if (activeAudio === audio) cleanupAudio();
        resolve(false);
      });
    });
  }

  function speakWithBrowser(raw, token) {
    if (!hasTts()) {
      if (token === speechToken) state.speaking = false;
      return;
    }
    const chunks = splitSpeechChunks(raw);
    if (!chunks.length) {
      if (token === speechToken) state.speaking = false;
      return;
    }
    if (!cachedVoices.length) loadVoices();
    const pref = pickNaturalVoice(cachedVoices, state.vault.language);
    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.resume?.();
      state.speaking = true;
      syncVoiceOrbUi();
      const finishBrowserSpeak = () => {
        if (token !== speechToken) return;
        state.speaking = false;
        syncVoiceOrbUi();
        if (autoHideActive && !autoHidePaused && state.open && state.tab === 'chat') scheduleAutoHide(5000);
      };
      const playNext = (idx) => {
        if (token !== speechToken || idx >= chunks.length) {
          finishBrowserSpeak();
          return;
        }
        const u = new SpeechSynthesisUtterance(chunks[idx]);
        if (pref) u.voice = pref;
        u.lang = pref?.lang || (state.vault.language === 'hinglish' ? 'en-IN' : 'en-US');
        u.rate = clampSpeed(state.ttsSpeed * 1.04);
        u.pitch = 1.0;
        u.onend = () => playNext(idx + 1);
        u.onerror = finishBrowserSpeak;
        window.speechSynthesis.speak(u);
      };
      playNext(0);
    } catch {
      if (token === speechToken) { state.speaking = false; syncVoiceOrbUi(); }
    }
  }

  async function playPcmSamples(samples, sampleRate, token) {
    if (token !== speechToken) return false;
    const ctx = unlockAudio();
    if (ctx && typeof ctx.createBuffer === 'function') {
      try {
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }
        const buf = ctx.createBuffer(1, samples.length, sampleRate);
        buf.getChannelData(0).set(samples);
        cleanupAudio();
        return await new Promise((resolve) => {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(ctx.destination);
          activeBufferSource = src;
          src.onended = () => {
            if (activeBufferSource === src) activeBufferSource = null;
            resolve(true);
          };
          try {
            src.start(0);
          } catch {
            if (activeBufferSource === src) activeBufferSource = null;
            resolve(false);
          }
        });
      } catch { /* ignore and fall through */ }
    }
    return false;
  }

  async function speakWithWebWasm(chunks, { voice, speed, signal, token }) {
    const onProgress = (msg) => {
      if (token !== speechToken) return;
      state.ttsMsg = msg;
      state.ttsMsgKind = msg ? '' : state.ttsMsgKind;
      const msgEl = panelEl.querySelector('#bf-ai-tts-msg');
      if (msgEl && state.open && state.tab === 'voice') msgEl.textContent = msg;
    };
    for (let i = 0; i < chunks.length; i += 1) {
      if (token !== speechToken) return false;
      const res = await synthesizeLocalWeb({ text: chunks[i], voice, speed, signal, onProgress });
      if (token !== speechToken) return false;
      let ok = await playPcmSamples(res.samples, res.sampleRate, token);
      if (!ok) ok = await playAudioBlob(res.toWavBlob(), token);
      if (!ok && i === 0 && token === speechToken) {
        throw new Error('Audio playback blocked or failed');
      }
    }
    return true;
  }

  // Local Kitten TTS 2 Pico playback (24 kHz ONNX): uses Node server when available,
  // or runs 100% locally in-app / in-browser via onnxruntime-web WASM (Android APK, Tauri, GitHub Pages).
  async function speakText(raw, { force = false, voice = state.ttsVoice, speed = state.ttsSpeed, engine = state.ttsEngine } = {}) {
    if (!force && !state.voiceOn) return false;
    const chunks = splitSpeechChunks(raw, 210);
    if (!chunks.length) return false;

    stopSpeaking();
    const token = speechToken;
    unlockAudio();

    if (engine !== 'local') {
      speakWithBrowser(raw, token);
      return true;
    }

    const ac = new AbortController();
    ttsAbort = ac;
    state.speaking = true;
    syncVoiceOrbUi();
    try {
      if (state.ttsBackend === 'server' || state.ttsBackend === 'remote') {
        try {
          let nextPromise = fetchLocalTtsBlob(chunks[0], { voice, speed, signal: ac.signal });
          for (let i = 0; i < chunks.length; i += 1) {
            const blob = await nextPromise;
            if (token !== speechToken) return false;
            if (i + 1 < chunks.length) {
              nextPromise = fetchLocalTtsBlob(chunks[i + 1], { voice, speed, signal: ac.signal });
              nextPromise.catch(() => {});
            }
            const ok = await playAudioBlob(blob, token);
            if (!ok && i === 0 && token === speechToken) {
              throw new Error('Audio playback blocked or failed');
            }
          }
          return true;
        } catch (serverErr) {
          if (token !== speechToken || serverErr?.name === 'AbortError') return false;
          // Fall back seamlessly to on-device WASM before ever using browser voice.
          if (await probeWebTtsAssets()) {
            state.ttsBackend = 'wasm';
            state.ttsAvailable = true;
            return await speakWithWebWasm(chunks, { voice, speed, signal: ac.signal, token });
          }
          throw serverErr;
        }
      }

      if (state.ttsBackend === 'wasm' || await probeWebTtsAssets()) {
        state.ttsBackend = 'wasm';
        state.ttsAvailable = true;
        return await speakWithWebWasm(chunks, { voice, speed, signal: ac.signal, token });
      }

      speakWithBrowser(raw, token);
      return true;
    } catch (err) {
      if (token !== speechToken || err?.name === 'AbortError') return false;
      speakWithBrowser(raw, token);
      return false;
    } finally {
      if (ttsAbort === ac) ttsAbort = null;
      if (token === speechToken) {
        state.speaking = false;
        syncVoiceOrbUi();
        if (autoHideActive && !autoHidePaused && state.open && state.tab === 'chat') scheduleAutoHide(5000);
      }
    }
  }

  async function playSampleVoice(voiceId) {
    unlockAudio();
    if (state.samplePlayingId === voiceId) {
      stopSpeaking();
      return;
    }
    stopSpeaking();
    const token = speechToken;
    const v = state.ttsVoices.find((x) => x.id === voiceId);
    const relPath = (v?.sampleUrl || `/tts-samples/${voiceId}.wav`).replace(/^\//, '');
    const candidates = [relPath, ttsEndpoint(relPath)].filter((u, idx, arr) => u && arr.indexOf(u) === idx);
    state.samplePlayingId = voiceId;
    state.speaking = true;
    state.ttsMsg = '';
    syncSampleBtnUi();
    let ok = false;
    for (const url of candidates) {
      if (token !== speechToken) break;
      ok = await playAudioSource(url, token, { isObjectUrl: false });
      if (ok) break;
    }
    if (token === speechToken) {
      state.samplePlayingId = null;
      state.speaking = false;
      if (!ok) {
        state.ttsMsg = `Could not play ${v?.name || voiceId} sample.`;
        state.ttsMsgKind = 'err';
        if (state.open && state.tab === 'voice') renderPanel();
      } else {
        syncSampleBtnUi();
      }
    }
  }

  function setTtsVoice(voiceId) {
    const valid = state.ttsVoices.some((v) => v.id === voiceId) ? voiceId : DEFAULT_VOICE_ID;
    state.ttsVoice = valid;
    writeStrPref(TTS_VOICE_KEY, valid);
    const v = state.ttsVoices.find((x) => x.id === valid);
    state.ttsMsg = `Default voice set to ${v?.name || valid}.`;
    state.ttsMsgKind = 'ok';
    if (state.open && state.tab === 'voice') renderPanel();
  }

  function setTtsSpeed(speed) {
    state.ttsSpeed = clampSpeed(speed);
    writeStrPref(TTS_SPEED_KEY, state.ttsSpeed.toFixed(2));
  }

  function setTtsEngine(engine) {
    state.ttsEngine = engine === 'browser' ? 'browser' : 'local';
    writeStrPref(TTS_ENGINE_KEY, state.ttsEngine);
    state.ttsMsg = state.ttsEngine === 'local'
      ? 'Switched to Kitten TTS 2 Pico (local 24 kHz).'
      : 'Switched to browser speech voice.';
    state.ttsMsgKind = 'ok';
    if (state.open) renderPanel();
  }

  // Wake-word ("Atlas" / "Hey Atlas") background listener.
  function stopWakeWord() {
    clearTimeout(wakeRestartTimer);
    wakeRestartTimer = null;
    if (wakeRecognizer) {
      try { wakeRecognizer.onend = null; wakeRecognizer.stop(); } catch { /* ignore */ }
      wakeRecognizer = null;
    }
    state.wakeAwake = false;
    updateDot();
  }

  function startWakeWord() {
    if (!SpeechRecCtor || !state.wakeOn || state.listening) return;
    stopWakeWord();
    try {
      const rec = new SpeechRecCtor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.lang = state.vault.language === 'hinglish' ? 'en-IN' : 'en-US';
      wakeRecognizer = rec;

      rec.onresult = (ev) => {
        if (!state.wakeOn || state.busy) return;
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const res = ev.results[i];
          const text = res?.[0]?.transcript?.trim() || '';
          if (!text) continue;
          const now = Date.now();
          if (res.isFinal) {
            const wake = parseWakePhrase(text);
            if (wake.matched) {
              playWakeChime();
              state.wakeAwake = true;
              toggleOpen(true);
              if (wake.command && wake.command.length >= 2) {
                state.wakeAwake = false;
                wakeAwaitingUntil = 0;
                void sendChat(wake.command);
              } else {
                wakeAwaitingUntil = now + 9000;
                speakText('Yes? Listening.', { force: true });
                renderPanel();
              }
            } else if (now < wakeAwaitingUntil && text.length >= 2) {
              state.wakeAwake = false;
              wakeAwaitingUntil = 0;
              void sendChat(text);
            }
          } else {
            const wake = parseWakePhrase(text);
            if (wake.matched && !state.wakeAwake) {
              state.wakeAwake = true;
              playWakeChime();
              updateDot();
            }
          }
        }
      };
      rec.onerror = (ev) => {
        if (ev?.error === 'not-allowed' || ev?.error === 'service-not-allowed') {
          state.wakeOn = false;
          writePref(WAKE_PREF_KEY, false);
          stopWakeWord();
          if (state.open) renderPanel();
        }
      };
      rec.onend = () => {
        wakeRecognizer = null;
        if (state.wakeOn && !state.listening) {
          wakeRestartTimer = setTimeout(() => startWakeWord(), 550);
        }
      };
      rec.start();
      updateDot();
    } catch {
      wakeRecognizer = null;
    }
  }

  function setWakeEnabled(on) {
    state.wakeOn = Boolean(on) && Boolean(SpeechRecCtor);
    writePref(WAKE_PREF_KEY, state.wakeOn);
    if (state.wakeOn) {
      playWakeChime();
      startWakeWord();
    } else {
      stopWakeWord();
    }
    updateDot();
    if (state.open) renderPanel();
  }

  function toggleVoiceListen() {
    if (!SpeechRecCtor) return;
    if (state.listening && recognizer) {
      try { recognizer.stop(); } catch { /* ignore */ }
      state.listening = false;
      panelEl.querySelector('#bf-ai-mic')?.classList.remove('is-listening');
      if (state.wakeOn) startWakeWord();
      return;
    }
    try {
      stopSpeaking();
      stopWakeWord();
      recognizer = new SpeechRecCtor();
      recognizer.lang = state.vault.language === 'hinglish' ? 'en-IN' : 'en-US';
      recognizer.interimResults = false;
      recognizer.maxAlternatives = 1;
      state.listening = true;
      panelEl.querySelector('#bf-ai-mic')?.classList.add('is-listening');
      recognizer.onresult = (ev) => {
        const transcript = ev?.results?.[0]?.[0]?.transcript?.trim();
        state.listening = false;
        panelEl.querySelector('#bf-ai-mic')?.classList.remove('is-listening');
        syncVoiceOrbUi();
        if (state.wakeOn) startWakeWord();
        if (transcript && !state.busy) void sendChat(transcript);
      };
      recognizer.onerror = () => {
        state.listening = false;
        panelEl.querySelector('#bf-ai-mic')?.classList.remove('is-listening');
        syncVoiceOrbUi();
        if (state.wakeOn) startWakeWord();
      };
      recognizer.onend = () => {
        state.listening = false;
        panelEl.querySelector('#bf-ai-mic')?.classList.remove('is-listening');
        syncVoiceOrbUi();
        if (state.wakeOn) startWakeWord();
      };
      clearAutoHide();
      syncVoiceOrbUi();
      recognizer.start();
    } catch {
      state.listening = false;
      syncVoiceOrbUi();
    }
  }

  function renderPanel() {
    const v = state.vault;
    const isChat = state.tab === 'chat';
    const isMemory = state.tab === 'memory';
    const isVoice = state.tab === 'voice';
    const isVault = state.tab === 'vault';

    panelEl.innerHTML = `
      <header class="bf-ai-head">
        <div class="bf-ai-head-left">
          <div class="bf-ai-badge">${ICON_SPARK}</div>
          <div class="bf-ai-head-meta">
            <strong>Atlas</strong>
            <span class="bf-ai-ctx-pill" id="bf-ai-ctx-pill">${esc(state.wakeAwake ? 'Listening for command…' : contextLabel())}</span>
          </div>
        </div>
        <div class="bf-ai-head-right">
          ${SpeechRecCtor ? `<button type="button" class="bf-ai-icon-btn ${state.wakeOn ? 'is-on is-wake' : ''}" id="bf-ai-wake-toggle" aria-label="${state.wakeOn ? 'Disable Hey Atlas wake word' : 'Enable Hey Atlas wake word'}" title="${state.wakeOn ? 'Hey Atlas Wake Word ON' : 'Enable Hey Atlas hands-free wake word'}">${ICON_WAVE}</button>` : ''}
          ${canSpeak() ? `<button type="button" class="bf-ai-icon-btn ${state.voiceOn ? 'is-on' : ''}" id="bf-ai-voice-toggle" aria-label="${state.voiceOn ? 'Mute Atlas voice' : 'Unmute Atlas voice'}" title="${state.voiceOn ? 'Voice ON (click to mute)' : 'Voice OFF (click to speak)'}">${state.voiceOn ? ICON_SPEAK : ICON_MUTE}</button>` : ''}
          <button type="button" class="bf-ai-icon-btn" id="bf-ai-close" aria-label="Close Atlas panel" title="Minimize">${ICON_CLOSE}</button>
        </div>
      </header>
      <div class="bf-ai-autohide-bar" aria-hidden="true"><i></i></div>
      <div class="bf-ai-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="${isChat}" data-ai-tab="chat" class="${isChat ? 'on' : ''}">${ICON_CHAT}<span>Chat</span></button>
        <button type="button" role="tab" aria-selected="${isMemory}" data-ai-tab="memory" class="${isMemory ? 'on' : ''}">${ICON_MEMORY}<span>Memory</span></button>
        <button type="button" role="tab" aria-selected="${isVoice}" data-ai-tab="voice" class="${isVoice ? 'on' : ''}">${ICON_SPEAK}<span>Voice</span></button>
        <button type="button" role="tab" aria-selected="${isVault}" data-ai-tab="vault" class="${isVault ? 'on' : ''}">${ICON_LOCK}<span>${v.unlocked ? 'Vault' : v.exists ? 'Locked' : 'Vault'}</span></button>
      </div>
      ${isChat ? renderChatTab() : isMemory ? renderMemoryTab() : isVoice ? renderVoiceTab() : renderVaultTab()}
    `;

    bindPanelEvents();
    syncVoiceOrbUi();
    if (isChat) {
      const body = panelEl.querySelector('.bf-ai-body');
      if (body) body.scrollTop = body.scrollHeight;
    }
  }

  function renderChatTab() {
    const v = state.vault;
    const provider = normalizeProvider(v.provider);
    const isOpenCode = provider === 'opencode';
    const isOpenCodeApi = provider === 'opencode-api';
    const keyless = isOpenCode;
    const isReady = Boolean(v.unlocked) && (keyless || Boolean(v.hasKey));
    const lockedWithVault = Boolean(v.exists) && !v.unlocked;
    const needsSetup = !isReady && !lockedWithVault;

    const noticeHtml = lockedWithVault
      ? `<div class="bf-ai-notice"><span>Vault locked. Unlock to load chats${isOpenCode ? '' : ' &amp; keys'}.</span><button type="button" data-jump-vault>Unlock</button></div>`
      : needsSetup
        ? `<div class="bf-ai-notice"><span>${isOpenCode ? 'OpenCode CLI needs local Node server. Switch to Cerebras / Groq (free) for phone.' : `Add your ${esc(providerLabel(provider))} key in Vault — or run instant commands like "15m", "play", "open analytics" right now.`}</span><button type="button" data-jump-vault>Vault</button></div>`
        : '';

    const list = state.messages.length
      ? state.messages.map((m, idx) => `
          <div class="bf-ai-msg ${esc(m.role)}">
            <div class="bf-ai-bubble"${m.streaming ? ' data-streaming-bubble' : ''}>${renderSafeMd(m.content)}${m.streaming ? '<span class="bf-ai-cursor" aria-hidden="true"></span>' : ''}</div>
            ${Array.isArray(m.actions) && m.actions.length ? `
              <div class="bf-ai-actions-row">
                ${m.actions.map((a) => `<span class="bf-ai-act-chip ${a.ok === false ? 'fail' : ''}">${esc(a.label)}</span>`).join('')}
              </div>` : ''}
            <div class="bf-ai-msg-meta">
              <span>${m.role === 'user' ? 'You' : m.role === 'error' ? 'Error' : esc(m.model || 'Atlas')}</span>
              ${m.latencyMs != null ? `<span class="bf-ai-lat${m.instant ? ' is-instant' : ''}">${m.instant ? `${m.latencyMs}ms` : `${(m.latencyMs / 1000).toFixed(1)}s`}</span>` : ''}
              ${m.ts ? `<span>· ${esc(fmtTime(m.ts))}</span>` : ''}
              ${m.role === 'assistant' && !m.streaming && canSpeak() ? `<button type="button" class="bf-ai-speak-btn" data-speak-idx="${idx}" title="Read aloud" aria-label="Read message aloud">${ICON_SPEAK}</button>` : ''}
            </div>
          </div>`).join('')
      : `<div class="bf-ai-msg assistant">
          <div class="bf-ai-bubble">${renderSafeMd(state.greeting || 'Atlas ready. Try instant commands like "15m", "play", "clear ai drawings" (0ms) — or ask for chart analysis.')}</div>
          <div class="bf-ai-msg-meta">
            <span>Atlas</span>
            ${canSpeak() ? `<button type="button" class="bf-ai-speak-btn" data-speak-greet title="Read greeting aloud" aria-label="Read greeting aloud">${ICON_SPEAK}</button>` : ''}
          </div>
        </div>`;

    const elapsedSec = state.thinkStartedAt ? ((Date.now() - state.thinkStartedAt) / 1000).toFixed(1) : '0.0';
    const modeTag = providerSupportsDirectStream(provider) ? 'STREAM' : isOpenCodeApi ? 'PROXY' : 'CLI';
    const skillsStripHtml = `<div class="bf-ai-skills-bar" title="Active provider, mode & ${TRADER_SKILLS.length} trader skills">
      <span class="bf-ai-skills-badge"><i></i>${esc(providerLabel(provider))} · ${modeTag}</span>
      <div class="bf-ai-skills-scroll">
        <span class="bf-ai-skill-chip bf-ai-skill-meta">0ms router</span>
        <span class="bf-ai-skill-chip bf-ai-skill-meta">${TRADER_SKILLS.length} skills</span>
        ${TRADER_SKILLS.map((s) => `<span class="bf-ai-skill-chip" title="${esc(s.id)}: ${esc(s.rule)}">${esc(s.name)}</span>`).join('')}
      </div>
    </div>`;

    const hasStreamingMsg = state.messages.some((m) => m.streaming);
    return `
      ${skillsStripHtml}
      <div class="bf-ai-body">
        ${noticeHtml}
        ${list}
        ${state.busy && !hasStreamingMsg ? `<div class="bf-ai-thinking"><span class="bf-ai-dots"><i></i><i></i><i></i></span><span>Analyzing…</span><span class="bf-ai-think-timer" id="bf-ai-think-timer">${elapsedSec}s</span></div>` : ''}
      </div>
      <div class="bf-ai-chips">
        <button type="button" class="bf-ai-chip is-instant" data-q="15m">15m</button>
        <button type="button" class="bf-ai-chip is-instant" data-q="play">Play</button>
        <button type="button" class="bf-ai-chip is-instant" data-q="clear ai drawings">Clear AI</button>
        <button type="button" class="bf-ai-chip" data-q="Give me your clear bias, exact entry, invalidation, and R:R target right now. Mark it directly on the chart.">Mark setup</button>
        <button type="button" class="bf-ai-chip" data-q="Audit my drawings on this chart — quote wick touches and tell me if they sit at real liquidity.">Audit levels</button>
        <button type="button" class="bf-ai-chip" data-q="Run the 09trader-risk check on my chart and open positions right now.">Risk check</button>
      </div>
      <form class="bf-ai-form" id="bf-ai-chat-form">
        <textarea class="bf-ai-input" id="bf-ai-input" rows="1" placeholder="${state.wakeOn ? 'Say “Hey Atlas…” or command…' : 'Type command (15m, play) or ask Atlas…'}" ${state.busy ? 'disabled' : ''}></textarea>
        ${SpeechRecCtor ? `<button type="button" class="bf-ai-mic ${state.listening ? 'is-listening' : ''}" id="bf-ai-mic" aria-label="Speak message" title="Talk to Atlas" ${state.busy ? 'disabled' : ''}>${ICON_MIC}</button>` : ''}
        <button type="submit" class="bf-ai-send" aria-label="Send message" ${state.busy ? 'disabled' : ''}>${ICON_SEND}</button>
      </form>
    `;
  }

  function modelOptionsHtml(provider, selected = '', endpoint = 'console') {
    const prov = normalizeProvider(provider);
    const list = providerModels(prov, endpoint);
    const active = normalizeModelForProvider(prov, selected || defaultModelFor(prov));
    const known = new Set(list.map((m) => m[0]));
    const rows = list.map(([id, label]) => `<option value="${esc(id)}" ${active === id ? 'selected' : ''}>${esc(label)}</option>`);
    if (!known.has(active) && providerRequiresKey(prov)) {
      rows.unshift(`<option value="${esc(active)}" selected>${esc(active)} (custom)</option>`);
    }
    return rows.join('');
  }

  function endpointOptionsHtml(selected = 'console') {
    const active = normalizeOpenCodeEndpoint(selected);
    return OPENCODE_API_ENDPOINTS.map(([id, label]) => `<option value="${esc(id)}" ${active === id ? 'selected' : ''}>${esc(label)}</option>`).join('');
  }

  function providerOptionsHtml(selected = 'opencode') {
    const active = normalizeProvider(selected);
    return AI_PROVIDERS.map(([id, label]) => `<option value="${esc(id)}" ${active === id ? 'selected' : ''}>${esc(label)}</option>`).join('');
  }

  /** Updates provider-dependent vault fields without calling the AI or starting a chat. */
  function syncCompanionProviderUi(form, { resetModel = true } = {}) {
    if (!form) return;
    const provider = normalizeProvider(form.querySelector('select[name="provider"]')?.value);
    const needsKey = providerRequiresKey(provider);
    const isOpenCodeApi = provider === 'opencode-api';
    const endpointSel = form.querySelector('select[name="opencodeEndpoint"]');
    const endpoint = normalizeOpenCodeEndpoint(endpointSel?.value || state.vault?.opencodeEndpoint);
    const endpointField = form.querySelector('[data-bf-endpoint-field]');
    if (endpointField) endpointField.hidden = !isOpenCodeApi;
    const keyField = form.querySelector('[data-bf-key-field]');
    if (keyField) {
      keyField.hidden = !needsKey;
      const keyLbl = keyField.querySelector('label');
      const keyInp = keyField.querySelector('input');
      const isUpdate = form.id === 'bf-ai-update-form';
      const hasSavedForProvider = isUpdate && normalizeProvider(state.vault?.provider) === provider && Boolean(state.vault?.hasKey);
      if (keyLbl) {
        keyLbl.textContent = hasSavedForProvider
          ? `Replace ${providerLabel(provider)} API Key`
          : `${providerLabel(provider)} API Key${provider === 'cerebras' || provider === 'groq' ? ' (Free tier)' : isOpenCodeApi ? ' (Console / Go)' : ''}`;
      }
      if (keyInp) {
        keyInp.placeholder = hasSavedForProvider
          ? `Leave blank to keep ${state.vault.keyMask}`
          : providerKeyPlaceholder(provider);
      }
    }
    const customField = form.querySelector('[data-bf-custom-field]');
    if (customField) {
      customField.hidden = !needsKey;
      const inp = customField.querySelector('input');
      if (inp && !needsKey) inp.value = '';
      if (inp && needsKey) {
        inp.placeholder = isOpenCodeApi
          ? 'e.g. glm-5.4 or deepseek-v4-pro'
          : provider === 'cerebras'
            ? 'e.g. gpt-oss-120b or qwen-3.8-27b'
            : provider === 'groq'
              ? 'e.g. openai/gpt-oss-20b'
              : 'e.g. deepseek/deepseek-chat';
      }
    }
    const modelSel = form.querySelector('select[name="model"]');
    if (modelSel) {
      const ids = providerModels(provider, endpoint).map((m) => m[0]);
      const configured = normalizeModelForProvider(provider, modelSel.value);
      const current = !resetModel && configured ? configured : defaultModelFor(provider);
      const effective = ids.includes(current) || (needsKey && current) ? current : defaultModelFor(provider);
      modelSel.innerHTML = modelOptionsHtml(provider, effective, endpoint);
      modelSel.value = effective;
    }
    const label = form.querySelector('[data-bf-model-label]');
    if (label) {
      label.textContent = provider === 'opencode' ? 'OpenCode Free Model' : `${providerLabel(provider)} Model`;
    }
    const hint = form.querySelector('[data-bf-provider-hint]');
    if (hint) hint.textContent = providerHint(provider);
    const saveBtn = form.querySelector('[data-bf-save-btn]');
    if (saveBtn) {
      saveBtn.textContent = form.id === 'bf-ai-setup-form'
        ? (!needsKey ? 'Create Encrypted Vault' : 'Create Encrypted Vault & Save Key')
        : 'Save Encrypted Settings';
    }
  }

  function pwInputHtml({ id, name, placeholder, required = false, minlength = '' }) {
    return `<div class="bf-ai-pw-wrap">
      <input id="${esc(id)}" name="${esc(name)}" type="password" ${minlength ? `minlength="${minlength}"` : ''} ${required ? 'required' : ''} placeholder="${esc(placeholder)}" autocomplete="off">
      <button type="button" class="bf-ai-pw-eye" data-pw-toggle>Show</button>
    </div>`;
  }

  function renderVoiceTab() {
    const isLocal = state.ttsEngine === 'local';
    const mode = orbState();
    const lastReply = [...state.messages].reverse().find((m) => m.role === 'assistant')?.content || state.greeting || 'Tap the orb and ask me to read the chart, mark liquidity, or run a risk gate.';
    const msgHtml = `<div class="bf-ai-status-msg ${esc(state.ttsMsgKind)}" id="bf-ai-tts-msg">${esc(state.ttsMsg)}</div>`;

    return `
      <div class="bf-ai-body bf-tts-body">
        <div class="bf-voice-stage">
          <button type="button" class="bf-voice-orb-btn" id="bf-voice-orb-btn" aria-label="Talk to Atlas">
            <div class="bf-voice-orb" id="bf-voice-orb" data-state="${esc(mode)}">
              <span class="bf-orb-ring r1"></span>
              <span class="bf-orb-ring r2"></span>
              <span class="bf-orb-core"></span>
              <span class="bf-orb-eq"><i></i><i></i><i></i><i></i><i></i></span>
            </div>
          </button>
          <div class="bf-voice-orb-state" id="bf-voice-orb-state">${mode === 'listening' ? 'Listening…' : mode === 'thinking' ? 'Analyzing chart…' : mode === 'speaking' ? 'Atlas speaking' : 'Tap orb to talk'}</div>
          <div class="bf-voice-caption">${esc(cleanPlainGreeting(lastReply).slice(0, 140))}</div>
          <div class="bf-voice-stage-actions">
            ${SpeechRecCtor ? `<button type="button" class="bf-ai-btn-primary bf-voice-talk-btn" id="bf-voice-talk-btn">${ICON_MIC}<span>${state.listening ? 'Stop' : 'Speak'}</span></button>` : ''}
            <button type="button" class="bf-ai-btn-ghost" id="bf-voice-stop-btn">${ICON_STOP}<span>Mute</span></button>
          </div>
        </div>
        <div class="bf-ai-vault-box">
          <strong>${ICON_SPEAK} Kitten TTS 2 Pico · Local Voice</strong>
          <small id="bf-tts-active-summary">${esc(ttsSummaryText())}</small>
        </div>
        ${!state.ttsAvailable || getTtsBase() ? `
        <form class="bf-ai-vform" id="bf-tts-server-form" style="margin-bottom:8px;">
          <div class="bf-ai-field">
            <label for="bf-tts-server-url">Voice Server URL (optional · for desktop/mobile app)</label>
            <div style="display:flex;gap:6px;">
              <input id="bf-tts-server-url" name="ttsUrl" type="url" placeholder="https://your-backframe-server" value="${esc(state.ttsServerUrl)}" autocomplete="off" style="flex:1;min-width:0;">
              <button type="submit" class="bf-ai-btn-primary" style="width:auto;padding:0 12px;flex:none;">Save</button>
            </div>
          </div>
        </form>` : ''}

        <div class="bf-tts-engine-row" role="group" aria-label="Voice engine">
          <button type="button" data-tts-engine="local" class="bf-tts-seg ${isLocal ? 'on' : ''}">Kitten Local</button>
          <button type="button" data-tts-engine="browser" class="bf-tts-seg ${!isLocal ? 'on' : ''}">Browser Voice</button>
        </div>

        <div class="bf-tts-section-head">
          <span>Audition &amp; Choose Default Voice</span>
          <small>${state.ttsVoices.length} English voices</small>
        </div>

        <div class="bf-tts-voice-list">
          ${state.ttsVoices.map((v) => {
            const isActive = state.ttsVoice === v.id;
            const isPlaying = state.samplePlayingId === v.id;
            return `
              <div class="bf-tts-voice-row ${isActive ? 'is-active' : ''}">
                <div class="bf-tts-voice-info">
                  <div class="bf-tts-voice-name">
                    <strong>${esc(v.name)}</strong>
                    <span class="bf-tts-gender">${esc(v.gender)}</span>
                  </div>
                  <small>${esc(v.description)}</small>
                </div>
                <div class="bf-tts-voice-actions">
                  <button type="button" class="bf-tts-sample-btn ${isPlaying ? 'is-playing' : ''}" data-play-sample="${esc(v.id)}" aria-pressed="${isPlaying ? 'true' : 'false'}" aria-label="Play ${esc(v.name)} sample">
                    ${isPlaying ? ICON_STOP : ICON_PLAY}<span>${isPlaying ? 'Stop' : 'Sample'}</span>
                  </button>
                  <button type="button" class="bf-tts-use-btn ${isActive ? 'on' : ''}" data-pick-voice="${esc(v.id)}" aria-pressed="${isActive ? 'true' : 'false'}">
                    ${isActive ? 'Default' : 'Use'}
                  </button>
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <div class="bf-ai-field">
          <div class="bf-tts-slider-head">
            <label for="bf-tts-speed">Speech Speed</label>
            <div class="bf-tts-speed-right">
              <span class="bf-tts-speed-val" id="bf-tts-speed-val">${state.ttsSpeed.toFixed(2)}×</span>
              <button type="button" class="bf-tts-reset-btn" id="bf-tts-speed-reset">Reset</button>
            </div>
          </div>
          <input type="range" id="bf-tts-speed" class="bf-tts-range" min="0.75" max="1.35" step="0.05" value="${state.ttsSpeed.toFixed(2)}">
        </div>
        ${msgHtml}
      </div>
    `;
  }

  function renderMemoryTab() {
    const mem = state.memory;
    const files = Array.isArray(mem?.files) && mem.files.length ? mem.files : ['INDEX.md', 'profile.md', 'rules.md', 'levels.json', 'conversations.md'];
    const rules = Array.isArray(mem?.rules) ? mem.rules : [];
    const levelsMap = mem?.levels && typeof mem.levels === 'object' ? mem.levels : {};
    const levelGroups = Object.entries(levelsMap).filter(([, list]) => Array.isArray(list) && list.length);
    const totalLevels = levelGroups.reduce((n, [, list]) => n + list.length, 0);
    const exchanges = Array.isArray(mem?.recentConversations) ? mem.recentConversations : [];
    const msgHtml = `<div class="bf-ai-status-msg ${esc(state.memoryMsgKind)}" id="bf-ai-mem-msg">${esc(state.memoryMsg)}</div>`;

    const kindBadge = (k) => {
      const key = String(k || 'level').toLowerCase();
      if (key.includes('circle')) return '◎';
      if (key.includes('cross')) return '✕';
      if (key.includes('arrow')) return '→';
      if (key.includes('zone')) return '▭';
      return '—';
    };

    return `
      <div class="bf-ai-body bf-mem-body">
        <div class="bf-ai-vault-box">
          <strong>${ICON_MEMORY} Persistent Memory Folder</strong>
          <small>memory/ · ${rules.length} rules · ${totalLevels} levels · ${mem?.counts?.conversations ?? exchanges.length} digest entries</small>
          <small>Keys &amp; passcodes are automatically stripped — never saved here.</small>
        </div>

        <div class="bf-mem-files" aria-label="Memory files">
          ${files.map((f) => {
            const name = typeof f === 'string' ? f : f.name;
            const size = typeof f === 'object' && f.bytes != null ? ` ${f.bytes >= 1024 ? `${(f.bytes / 1024).toFixed(1)}k` : `${f.bytes}B`}` : '';
            return `<span class="bf-mem-file" title="Saved in memory/${esc(name)}">${esc(name)}${size ? `<em>${esc(size)}</em>` : ''}</span>`;
          }).join('')}
        </div>

        <div class="bf-mem-section">
          <div class="bf-tts-section-head">
            <span>Trader Rules (rules.md)</span>
            <small>${rules.length} saved</small>
          </div>
          <form class="bf-mem-add-form" id="bf-mem-rule-form">
            <input type="text" id="bf-mem-rule-input" maxlength="220" placeholder="Add a rule Atlas should always remember…" required>
            <button type="submit" class="bf-mem-add-btn">Save</button>
          </form>
          ${rules.length ? `
            <div class="bf-ai-notes-list">
              ${rules.map((r, idx) => `
                <div class="bf-ai-note-item">
                  <span>${esc(typeof r === 'string' ? r : r.text)}</span>
                  <button type="button" data-del-mem-rule="${idx}" aria-label="Remove rule">×</button>
                </div>`).join('')}
            </div>` : `<div class="bf-mem-empty">No rules yet. Tell Atlas “remember my rule…” or add one above.</div>`}
        </div>

        <div class="bf-mem-section">
          <div class="bf-tts-section-head">
            <span>Tracked Levels &amp; Markers (levels.json)</span>
            <small>${totalLevels} marks</small>
          </div>
          ${levelGroups.length ? levelGroups.slice(0, 4).map(([sym, list]) => `
            <div class="bf-mem-sym-group">
              <div class="bf-mem-sym-head">${esc(sym.split(':').pop())}<span>${list.length}</span></div>
              ${list.slice(-5).reverse().map((lv) => `
                <div class="bf-mem-lvl-row">
                  <span class="bf-mem-glyph">${kindBadge(lv.kind)}</span>
                  <strong class="mono">${lv.price != null ? esc(String(lv.price)) : '—'}</strong>
                  <small>${esc(lv.label || lv.kind || 'level')}</small>
                </div>`).join('')}
            </div>`).join('') : `<div class="bf-mem-empty">Ask Atlas to mark levels, circles, crosses, or arrows — they save here.</div>`}
        </div>

        <div class="bf-mem-section">
          <div class="bf-tts-section-head">
            <span>Conversation Digest (conversations.md)</span>
            <small>${mem?.counts?.conversations ?? exchanges.length} saved</small>
          </div>
          ${exchanges.length ? `
            <div class="bf-mem-digest">
              ${exchanges.slice(-5).reverse().map((ex) => `
                <div class="bf-mem-ex">
                  <div class="bf-mem-ex-q"><strong>You:</strong> ${esc(String(ex.q || '').slice(0, 110))}</div>
                  <div class="bf-mem-ex-a"><strong>Atlas:</strong> ${esc(String(ex.a || '').slice(0, 140))}</div>
                </div>`).join('')}
            </div>` : `<div class="bf-mem-empty">Recent Q&amp;A summaries appear here after you chat.</div>`}
        </div>

        ${msgHtml}
        <div class="bf-ai-btn-grid">
          <button type="button" class="bf-ai-btn-ghost" id="bf-mem-refresh">Refresh Folder</button>
          <button type="button" class="bf-ai-btn-ghost danger" id="bf-mem-clear-levels">Clear Levels</button>
        </div>
        <button type="button" class="bf-ai-btn-ghost danger" id="bf-mem-clear-all">Clear Conversation Digest</button>
      </div>
    `;
  }

  function renderVaultTab() {
    const v = state.vault;
    const provider = normalizeProvider(v.provider);
    const isOpenCode = provider === 'opencode';
    const msgHtml = `<div class="bf-ai-status-msg ${esc(state.vaultMsgKind)}" id="bf-ai-vmsg">${esc(state.vaultMsg)}</div>`;

    if (state.confirmReset) {
      return `
        <div class="bf-ai-body">
          <div class="bf-ai-vault-box">
            <strong>${ICON_LOCK} Reset Encrypted Vault?</strong>
            <small>This deletes ai-vault.enc (API key, chats &amp; notes) so you can create a new passcode from scratch.</small>
          </div>
          <div class="bf-ai-btn-grid">
            <button type="button" class="bf-ai-btn-ghost" id="bf-ai-reset-cancel">Cancel</button>
            <button type="button" class="bf-ai-btn-ghost danger" id="bf-ai-reset-confirm">Delete &amp; Reset</button>
          </div>
          ${msgHtml}
        </div>
      `;
    }

    if (state.pendingImport) {
      return `
        <div class="bf-ai-body">
          <div class="bf-ai-vault-box">
            <strong>${ICON_LOCK} Decrypt Imported File</strong>
            <small>${esc(state.pendingImport.fileName || 'ai-vault.enc')}</small>
          </div>
          <form class="bf-ai-vform" id="bf-ai-import-confirm">
            <div class="bf-ai-field">
              <label for="bf-v-imp-pass">Vault Passcode</label>
              ${pwInputHtml({ id: 'bf-v-imp-pass', name: 'passcode', placeholder: 'Enter file passcode', required: true })}
            </div>
            <div class="bf-ai-btn-grid">
              <button type="button" class="bf-ai-btn-ghost" id="bf-ai-import-cancel">Cancel</button>
              <button type="submit" class="bf-ai-btn-primary">Import &amp; Unlock</button>
            </div>
          </form>
          ${msgHtml}
        </div>
      `;
    }

    if (!v.exists) {
      const setupProvider = DEFAULT_AI_PROVIDER;
      return `
        <div class="bf-ai-body">
          <div class="bf-ai-vault-box">
            <strong>${ICON_LOCK} Create Encrypted Vault</strong>
            <small>${state.serverOk ? 'ai-vault.enc · AES-256-GCM + scrypt' : 'Browser vault · AES-256-GCM + PBKDF2'}</small>
          </div>
          <form class="bf-ai-vform" id="bf-ai-setup-form">
            <div class="bf-ai-field">
              <label for="bf-v-name">Your Name (for Atlas greetings)</label>
              <input id="bf-v-name" name="traderName" maxlength="48" placeholder="e.g. Alex" value="${esc(v.traderName)}">
            </div>
            <div class="bf-ai-field">
              <label for="bf-v-pass">Vault Passcode (min 6 chars)</label>
              ${pwInputHtml({ id: 'bf-v-pass', name: 'passcode', placeholder: 'Creates your encrypted file key', required: true, minlength: '6' })}
            </div>
            <div class="bf-ai-field">
              <label for="bf-v-provider">AI Provider</label>
              <select id="bf-v-provider" name="provider">${providerOptionsHtml(setupProvider)}</select>
              <small class="bf-ai-provider-hint" data-bf-provider-hint>${esc(providerHint(setupProvider))}</small>
            </div>
            <div class="bf-ai-field" data-bf-endpoint-field hidden>
              <label for="bf-v-endpoint">OpenCode Plan / Endpoint</label>
              <select id="bf-v-endpoint" name="opencodeEndpoint">${endpointOptionsHtml(v.opencodeEndpoint)}</select>
            </div>
            <div class="bf-ai-field" data-bf-key-field hidden>
              <label for="bf-v-key">OpenRouter API Key</label>
              ${pwInputHtml({ id: 'bf-v-key', name: 'apiKey', placeholder: 'sk-or-v1-...' })}
            </div>
            <div class="bf-ai-field">
              <label for="bf-v-model" data-bf-model-label>${setupProvider === 'opencode' ? 'OpenCode Free Model' : setupProvider === 'opencode-api' ? 'OpenCode API Model' : 'OpenRouter Model'}</label>
              <select id="bf-v-model" name="model">${modelOptionsHtml(setupProvider, defaultModelFor(setupProvider), v.opencodeEndpoint)}</select>
            </div>
            <div class="bf-ai-field">
              <label for="bf-v-lang">Language Style</label>
              <select id="bf-v-lang" name="language">
                <option value="en" ${(v.language || 'en') === 'en' ? 'selected' : ''}>English (Default)</option>
                <option value="auto" ${v.language === 'auto' ? 'selected' : ''}>Auto (match my message)</option>
                <option value="hinglish" ${v.language === 'hinglish' ? 'selected' : ''}>Hinglish</option>
              </select>
            </div>
            <button type="submit" class="bf-ai-btn-primary" data-bf-save-btn>Create Encrypted Vault</button>
          </form>
          ${msgHtml}
          <label class="bf-ai-btn-ghost" style="cursor:pointer;">
            Import existing ai-vault.enc
            <input type="file" id="bf-ai-import" accept=".enc,.json" hidden>
          </label>
        </div>
      `;
    }

    if (!v.unlocked) {
      return `
        <div class="bf-ai-body">
          <div class="bf-ai-vault-box">
            <strong>${ICON_LOCK} Vault Locked</strong>
            <small>${v.ipChanged ? 'Your IP address changed · Enter passcode to unlock' : 'ai-vault.enc · Enter passcode to unlock Atlas &amp; Ask AI'}</small>
          </div>
          <form class="bf-ai-vform" id="bf-ai-unlock-form">
            <div class="bf-ai-field">
              <label for="bf-v-unlock-pass">Vault Passcode</label>
              ${pwInputHtml({ id: 'bf-v-unlock-pass', name: 'passcode', placeholder: 'Enter passcode', required: true })}
            </div>
            <button type="submit" class="bf-ai-btn-primary">Unlock Encrypted Vault</button>
          </form>
          ${msgHtml}
          <div class="bf-ai-btn-grid">
            <button type="button" class="bf-ai-btn-ghost" id="bf-ai-export">Export .enc</button>
            <label class="bf-ai-btn-ghost" style="cursor:pointer;">
              Import .enc
              <input type="file" id="bf-ai-import" accept=".enc,.json" hidden>
            </label>
          </div>
          <button type="button" class="bf-ai-btn-ghost danger" id="bf-ai-reset-ask">Forgot passcode? Reset Vault</button>
        </div>
      `;
    }

    const isOpenCodeApi = provider === 'opencode-api';
    const curEndpoint = normalizeOpenCodeEndpoint(v.opencodeEndpoint);
    const needsKey = providerRequiresKey(provider);
    return `
      <div class="bf-ai-body">
        <div class="bf-ai-vault-box">
          <strong>${ICON_LOCK} Vault Unlocked</strong>
          <small>${isOpenCode ? 'OpenCode · No API key needed · free local models' : isOpenCodeApi ? `OpenCode API (${curEndpoint === 'go' ? 'Go' : 'Console'}) · Key: ${esc(v.keyMask || 'Not set')}` : `${esc(providerLabel(provider))} · Key: ${esc(v.keyMask || 'Not set')}`} · ${v.messageCount} msgs · ${v.notesCount} notes</small>
          <small>${state.serverOk ? 'Encrypted in ai-vault.enc · stays unlocked on this IP' : 'Encrypted in browser vault · AES-256-GCM + PBKDF2'}</small>
        </div>
        <form class="bf-ai-vform" id="bf-ai-update-form">
          <div class="bf-ai-field">
            <label for="bf-v-upd-provider">AI Provider</label>
            <select id="bf-v-upd-provider" name="provider">${providerOptionsHtml(provider)}</select>
            <small class="bf-ai-provider-hint" data-bf-provider-hint>${esc(providerHint(provider))}</small>
          </div>
          <div class="bf-ai-field" data-bf-endpoint-field ${isOpenCodeApi ? '' : 'hidden'}>
            <label for="bf-v-upd-endpoint">OpenCode Plan / Endpoint</label>
            <select id="bf-v-upd-endpoint" name="opencodeEndpoint">${endpointOptionsHtml(curEndpoint)}</select>
          </div>
          <div class="bf-ai-field" data-bf-key-field ${!needsKey ? 'hidden' : ''}>
            <label for="bf-v-upd-key">${v.hasKey ? `Replace ${providerLabel(provider)} API Key` : `${providerLabel(provider)} API Key`}</label>
            ${pwInputHtml({ id: 'bf-v-upd-key', name: 'apiKey', placeholder: v.hasKey ? `Leave blank to keep ${v.keyMask}` : providerKeyPlaceholder(provider) })}
          </div>
          <div class="bf-ai-field">
            <label for="bf-v-upd-model" data-bf-model-label>${isOpenCode ? 'OpenCode Free Model' : `${providerLabel(provider)} Model`}</label>
            <select id="bf-v-upd-model" name="model">${modelOptionsHtml(provider, v.model, curEndpoint)}</select>
          </div>
          <div class="bf-ai-field" data-bf-custom-field ${!needsKey ? 'hidden' : ''}>
            <label for="bf-v-upd-custom">Or Custom Model ID (optional)</label>
            <input id="bf-v-upd-custom" name="customModel" placeholder="${isOpenCodeApi ? 'e.g. glm-5.4 or deepseek-v4-pro' : 'e.g. deepseek/deepseek-chat'}">
          </div>
          <div class="bf-ai-field">
            <label for="bf-v-upd-name">Your Name</label>
            <input id="bf-v-upd-name" name="traderName" maxlength="48" value="${esc(v.traderName)}">
          </div>
          <div class="bf-ai-field">
            <label for="bf-v-upd-lang">Language Style</label>
            <select id="bf-v-upd-lang" name="language">
              <option value="en" ${(v.language || 'en') === 'en' ? 'selected' : ''}>English (Default)</option>
              <option value="auto" ${v.language === 'auto' ? 'selected' : ''}>Auto (match my message)</option>
              <option value="hinglish" ${v.language === 'hinglish' ? 'selected' : ''}>Hinglish</option>
            </select>
          </div>
          <button type="submit" class="bf-ai-btn-primary">Save Encrypted Settings</button>
        </form>
        ${msgHtml}
        <div class="bf-ai-btn-grid">
          ${v.hasKey && needsKey ? `<button type="button" class="bf-ai-btn-ghost danger" id="bf-ai-remove-key">Remove Key</button>` : `<label class="bf-ai-btn-ghost" style="cursor:pointer;">Import .enc<input type="file" id="bf-ai-import" accept=".enc,.json" hidden></label>`}
          <button type="button" class="bf-ai-btn-ghost" id="bf-ai-clear-chat">Clear Chat</button>
          <button type="button" class="bf-ai-btn-ghost" id="bf-ai-export">Export .enc</button>
          <button type="button" class="bf-ai-btn-ghost danger" id="bf-ai-lock">Lock Vault</button>
        </div>
        <button type="button" class="bf-ai-btn-ghost danger" id="bf-ai-reset-ask">Reset Vault File</button>
        ${state.notes.length ? `
          <div class="bf-ai-field">
            <label>Encrypted AI Memory Notes</label>
            <div class="bf-ai-notes-list">
              ${state.notes.map((n) => `
                <div class="bf-ai-note-item">
                  <span>${esc(n.text)}</span>
                  <button type="button" data-del-note="${esc(n.id)}" aria-label="Delete note">×</button>
                </div>`).join('')}
            </div>
          </div>` : ''}
      </div>
    `;
  }

  function setVaultMsg(text, kind = '') {
    state.vaultMsg = text;
    state.vaultMsgKind = kind;
    const el = panelEl.querySelector('#bf-ai-vmsg');
    if (el) {
      el.textContent = text;
      el.className = `bf-ai-status-msg ${kind}`;
    }
  }

  function bindPanelEvents() {
    panelEl.querySelector('#bf-ai-close')?.addEventListener('click', () => toggleOpen(false));
    panelEl.querySelector('#bf-ai-wake-toggle')?.addEventListener('click', () => setWakeEnabled(!state.wakeOn));
    panelEl.querySelector('#bf-ai-voice-toggle')?.addEventListener('click', () => {
      state.voiceOn = !state.voiceOn;
      writePref(VOICE_PREF_KEY, state.voiceOn);
      if (!state.voiceOn) stopSpeaking();
      renderPanel();
    });
    panelEl.querySelector('#bf-ai-mic')?.addEventListener('click', () => toggleVoiceListen());
    const orbAct = () => {
      if (state.speaking) stopSpeaking();
      else if (SpeechRecCtor) toggleVoiceListen();
      else if (state.greeting) void speakText(state.greeting, { force: true });
    };
    panelEl.querySelector('#bf-voice-orb-btn')?.addEventListener('click', orbAct);
    panelEl.querySelector('#bf-voice-talk-btn')?.addEventListener('click', orbAct);
    panelEl.querySelector('#bf-voice-stop-btn')?.addEventListener('click', () => stopSpeaking());
    panelEl.querySelectorAll('[data-speak-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const msg = state.messages[Number(btn.dataset.speakIdx)];
        if (msg?.content) speakText(msg.content, { force: true });
      });
    });
    panelEl.querySelector('[data-speak-greet]')?.addEventListener('click', () => {
      if (state.greeting) speakText(state.greeting, { force: true });
    });
    panelEl.querySelectorAll('[data-ai-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tab = btn.dataset.aiTab;
        state.vaultMsg = '';
        state.ttsMsg = '';
        state.memoryMsg = '';
        state.confirmReset = false;
        if (state.tab === 'voice') void refreshTtsVoices();
        if (state.tab === 'memory') void refreshMemory();
        renderPanel();
      });
    });

    // Memory folder events
    panelEl.querySelector('#bf-mem-rule-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const inp = panelEl.querySelector('#bf-mem-rule-input');
      const text = String(inp?.value || '').trim();
      if (!text) return;
      try {
        const res = await apiFetch('memory/rule', { method: 'POST', body: { text } });
        state.memory = res.memory || res;
        state.memoryMsg = 'Saved rule to memory/rules.md.';
        state.memoryMsgKind = 'ok';
        renderPanel();
      } catch (err) {
        state.memoryMsg = err.message || 'Could not save rule.';
        state.memoryMsgKind = 'err';
        renderPanel();
      }
    });
    panelEl.querySelectorAll('[data-del-mem-rule]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await apiFetch('memory/rule/delete', { method: 'POST', body: { index: Number(btn.dataset.delMemRule) } });
          state.memory = res.memory || res;
          state.memoryMsg = 'Removed rule from memory/rules.md.';
          state.memoryMsgKind = 'ok';
          renderPanel();
        } catch (err) {
          state.memoryMsg = err.message || 'Could not delete rule.';
          state.memoryMsgKind = 'err';
          renderPanel();
        }
      });
    });
    panelEl.querySelector('#bf-mem-refresh')?.addEventListener('click', () => void refreshMemory(true));
    panelEl.querySelector('#bf-mem-clear-levels')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('memory/clear', { method: 'POST', body: { scope: 'levels' } });
        state.memory = res.memory || res;
        state.memoryMsg = 'Cleared memory/levels.json.';
        state.memoryMsgKind = 'ok';
        renderPanel();
      } catch (err) {
        state.memoryMsg = err.message || 'Could not clear levels.';
        state.memoryMsgKind = 'err';
        renderPanel();
      }
    });
    panelEl.querySelector('#bf-mem-clear-all')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('memory/clear', { method: 'POST', body: { scope: 'conversations' } });
        state.memory = res.memory || res;
        state.memoryMsg = 'Cleared conversation digest.';
        state.memoryMsgKind = 'ok';
        renderPanel();
      } catch (err) {
        state.memoryMsg = err.message || 'Could not clear digest.';
        state.memoryMsgKind = 'err';
        renderPanel();
      }
    });

    // Voice audition & settings events
    panelEl.querySelector('#bf-tts-server-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const inp = panelEl.querySelector('#bf-tts-server-url');
      const next = String(inp?.value || '').trim().replace(/\/+$/, '');
      if (next && !/^https?:\/\//i.test(next)) {
        state.ttsMsg = 'Enter a valid http:// or https:// server URL.';
        state.ttsMsgKind = 'err';
        renderPanel();
        return;
      }
      state.ttsServerUrl = next;
      writeStrPref(TTS_SERVER_URL_KEY, next);
      state.ttsMsg = next ? 'Checking voice server…' : 'Reset to default server.';
      state.ttsMsgKind = '';
      renderPanel();
      await refreshTtsVoices();
      state.ttsMsg = state.ttsAvailable
        ? 'Connected to Kitten TTS 2 Pico voice server.'
        : 'Could not reach /api/tts/voices on that URL.';
      state.ttsMsgKind = state.ttsAvailable ? 'ok' : 'err';
      if (state.open && state.tab === 'voice') renderPanel();
    });
    panelEl.querySelectorAll('[data-tts-engine]').forEach((btn) => {
      btn.addEventListener('click', () => setTtsEngine(btn.dataset.ttsEngine));
    });
    panelEl.querySelectorAll('[data-play-sample]').forEach((btn) => {
      btn.addEventListener('click', () => void playSampleVoice(btn.dataset.playSample));
    });
    panelEl.querySelectorAll('[data-pick-voice]').forEach((btn) => {
      btn.addEventListener('click', () => setTtsVoice(btn.dataset.pickVoice));
    });
    const speedInput = panelEl.querySelector('#bf-tts-speed');
    if (speedInput) {
      speedInput.addEventListener('input', () => {
        setTtsSpeed(speedInput.value);
        const valEl = panelEl.querySelector('#bf-tts-speed-val');
        if (valEl) valEl.textContent = `${state.ttsSpeed.toFixed(2)}×`;
        const sumEl = panelEl.querySelector('#bf-tts-active-summary');
        if (sumEl) sumEl.textContent = ttsSummaryText();
      });
    }
    panelEl.querySelector('#bf-tts-speed-reset')?.addEventListener('click', () => {
      setTtsSpeed(1.0);
      renderPanel();
    });
    const testInput = panelEl.querySelector('#bf-tts-test-input');
    if (testInput) {
      testInput.addEventListener('input', () => { state.ttsTestText = testInput.value; });
      testInput.addEventListener('keydown', (e) => e.stopPropagation());
    }
    panelEl.querySelector('#bf-tts-test-btn')?.addEventListener('click', async () => {
      const text = String(testInput?.value || state.ttsTestText || '').trim();
      if (!text) return;
      state.ttsTestText = text;
      state.ttsTesting = true;
      state.ttsMsg = '';
      syncSampleBtnUi();
      const t0 = performance.now();
      const ok = await speakText(text, { force: true });
      const ms = Math.round(performance.now() - t0);
      state.ttsTesting = false;
      state.ttsMsg = ok ? `Played with ${state.ttsEngine === 'local' ? state.ttsVoice : 'browser voice'} (${(ms / 1000).toFixed(1)}s total).` : 'Playback stopped or fell back to browser voice.';
      state.ttsMsgKind = ok ? 'ok' : '';
      if (state.open && state.tab === 'voice') renderPanel();
    });
    panelEl.querySelector('#bf-tts-stop-btn')?.addEventListener('click', () => {
      stopSpeaking();
      state.ttsMsg = '';
      if (state.open && state.tab === 'voice') renderPanel();
    });

    panelEl.querySelector('[data-jump-vault]')?.addEventListener('click', () => {
      state.tab = 'vault';
      renderPanel();
    });
    panelEl.querySelectorAll('[data-pw-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = btn.parentElement?.querySelector('input');
        if (!inp) return;
        const show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        btn.textContent = show ? 'Hide' : 'Show';
      });
    });

    // Chat events
    const form = panelEl.querySelector('#bf-ai-chat-form');
    const input = panelEl.querySelector('#bf-ai-input');
    if (input) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          form?.requestSubmit();
        }
        e.stopPropagation();
      });
      input.addEventListener('input', () => {
        input.style.height = 'auto';
        input.style.height = `${Math.min(110, input.scrollHeight)}px`;
      });
    }
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = input?.value?.trim();
      if (!text || state.busy) return;
      input.value = '';
      void sendChat(text);
    });
    panelEl.querySelectorAll('[data-q]').forEach((chip) => {
      chip.addEventListener('click', () => {
        if (!state.busy) void sendChat(chip.dataset.q);
      });
    });

    // Vault events
    const setupForm = panelEl.querySelector('#bf-ai-setup-form');
    if (setupForm) {
      setupForm.querySelector('select[name="provider"]')?.addEventListener('change', () => syncCompanionProviderUi(setupForm, { resetModel: true }));
      setupForm.querySelector('select[name="opencodeEndpoint"]')?.addEventListener('change', () => syncCompanionProviderUi(setupForm, { resetModel: true }));
      syncCompanionProviderUi(setupForm, { resetModel: false });
      setupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const provider = normalizeProvider(fd.get('provider'));
        const needsKey = providerRequiresKey(provider);
        const apiKey = String(fd.get('apiKey') || '').trim();
        const opencodeEndpoint = normalizeOpenCodeEndpoint(fd.get('opencodeEndpoint'));
        if (needsKey && !apiKey) {
          setVaultMsg(
            `Enter your ${providerLabel(provider)} API key (${providerKeyPlaceholder(provider)}).`,
            'err',
          );
          return;
        }
        try {
          const res = await apiFetch('vault/setup', {
            method: 'POST',
            body: {
              traderName: String(fd.get('traderName') || ''),
              passcode: String(fd.get('passcode') || ''),
              provider,
              opencodeEndpoint,
              apiKey: needsKey ? apiKey : '',
              model: normalizeModelForProvider(provider, fd.get('model')),
              language: String(fd.get('language') || 'en'),
            },
          });
          state.vault = res.status;
          state.messages = res.messages || [];
          state.notes = res.notes || [];
          state.vaultMsg = res.status?.storageMode === 'browser'
            ? (normalizeProvider(res.status?.provider) === 'opencode'
              ? 'Browser vault created, but OpenCode CLI free models need the local server (npm start). Switch to OpenCode API (oc_sk_...) on phone.'
              : 'Encrypted browser vault created!')
            : 'Encrypted ai-vault.enc created!';
          state.vaultMsgKind = normalizeProvider(res.status?.provider) === 'opencode' && res.status?.storageMode === 'browser' ? 'err' : 'ok';
          updateDot();
          renderPanel();
        } catch (err) {
          setVaultMsg(err.message, 'err');
        }
      });
    }

    panelEl.querySelector('#bf-ai-unlock-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      try {
        const res = await apiFetch('vault/unlock', {
          method: 'POST',
          body: { passcode: String(fd.get('passcode') || '') },
        });
        state.vault = res.status;
        state.messages = res.messages || [];
        state.notes = res.notes || [];
        state.vaultMsg = 'Vault unlocked — active for Atlas & Ask AI.';
        state.vaultMsgKind = 'ok';
        updateDot();
        renderPanel();
      } catch (err) {
        setVaultMsg(err.message, 'err');
      }
    });

    const updateForm = panelEl.querySelector('#bf-ai-update-form');
    if (updateForm) {
      updateForm.querySelector('select[name="provider"]')?.addEventListener('change', () => syncCompanionProviderUi(updateForm, { resetModel: true }));
      updateForm.querySelector('select[name="opencodeEndpoint"]')?.addEventListener('change', () => syncCompanionProviderUi(updateForm, { resetModel: true }));
      syncCompanionProviderUi(updateForm, { resetModel: false });
      updateForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const provider = normalizeProvider(fd.get('provider'));
        const needsKey = providerRequiresKey(provider);
        const opencodeEndpoint = normalizeOpenCodeEndpoint(fd.get('opencodeEndpoint'));
        const custom = needsKey ? String(fd.get('customModel') || '').trim() : '';
        const model = normalizeModelForProvider(provider, custom || String(fd.get('model') || ''));
        const apiKey = needsKey ? String(fd.get('apiKey') || '').trim() : '';
        try {
          const res = await apiFetch('vault/update', {
            method: 'POST',
            body: {
              provider,
              opencodeEndpoint,
              ...(apiKey ? { apiKey } : {}),
              model,
              traderName: String(fd.get('traderName') || ''),
              language: String(fd.get('language') || 'en'),
            },
          });
          state.vault = res.status;
          state.notes = res.notes || state.notes;
          state.vaultMsg = res.status?.storageMode === 'browser'
            ? 'Saved & re-encrypted in browser vault.'
            : 'Saved & re-encrypted into ai-vault.enc.';
          state.vaultMsgKind = 'ok';
          updateDot();
          renderPanel();
        } catch (err) {
          setVaultMsg(err.message, 'err');
        }
      });
    }

    panelEl.querySelector('#bf-ai-remove-key')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('vault/update', { method: 'POST', body: { apiKey: '__CLEAR__' } });
        state.vault = res.status;
        state.vaultMsg = 'API key removed from encrypted vault.';
        state.vaultMsgKind = 'ok';
        updateDot();
        renderPanel();
      } catch (err) {
        setVaultMsg(err.message, 'err');
      }
    });

    panelEl.querySelector('#bf-ai-lock')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('vault/lock', { method: 'POST' });
        state.vault = res.status;
        state.messages = [];
        state.notes = [];
        state.vaultMsg = 'Vault locked. Key wiped from server memory.';
        state.vaultMsgKind = 'ok';
        updateDot();
        renderPanel();
      } catch (err) {
        setVaultMsg(err.message, 'err');
      }
    });

    panelEl.querySelector('#bf-ai-reset-ask')?.addEventListener('click', () => {
      state.confirmReset = true;
      state.vaultMsg = '';
      renderPanel();
    });
    panelEl.querySelector('#bf-ai-reset-cancel')?.addEventListener('click', () => {
      state.confirmReset = false;
      renderPanel();
    });
    panelEl.querySelector('#bf-ai-reset-confirm')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('vault/reset', { method: 'POST', body: { confirm: true } });
        state.confirmReset = false;
        state.vault = res.status;
        state.messages = [];
        state.notes = [];
        state.vaultMsg = 'Old vault cleared. Create a fresh vault below.';
        state.vaultMsgKind = 'ok';
        updateDot();
        renderPanel();
      } catch (err) {
        setVaultMsg(err.message, 'err');
      }
    });

    panelEl.querySelector('#bf-ai-clear-chat')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('vault/clear-chat', { method: 'POST' });
        state.vault = res.status;
        state.messages = [];
        setVaultMsg('Chat history cleared inside ai-vault.enc.', 'ok');
        renderPanel();
      } catch (err) {
        setVaultMsg(err.message, 'err');
      }
    });

    panelEl.querySelector('#bf-ai-export')?.addEventListener('click', async () => {
      try {
        const env = await apiFetch('vault/export');
        const blob = new Blob([JSON.stringify(env, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'ai-vault.enc';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setVaultMsg('Downloaded encrypted ai-vault.enc.', 'ok');
      } catch (err) {
        setVaultMsg(err.message, 'err');
      }
    });

    panelEl.querySelector('#bf-ai-import')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const envelope = JSON.parse(await file.text());
        state.pendingImport = { envelope, fileName: file.name };
        state.vaultMsg = '';
        renderPanel();
      } catch {
        setVaultMsg('Selected file is not a valid encrypted ai-vault.enc JSON.', 'err');
      }
    });

    panelEl.querySelector('#bf-ai-import-cancel')?.addEventListener('click', () => {
      state.pendingImport = null;
      state.vaultMsg = '';
      renderPanel();
    });

    panelEl.querySelector('#bf-ai-import-confirm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.pendingImport) return;
      const fd = new FormData(e.currentTarget);
      try {
        const res = await apiFetch('vault/import', {
          method: 'POST',
          body: { envelope: state.pendingImport.envelope, passcode: String(fd.get('passcode') || '') },
        });
        state.pendingImport = null;
        state.vault = res.status;
        state.messages = res.messages || [];
        state.notes = res.notes || [];
        state.vaultMsg = 'Encrypted vault imported & unlocked!';
        state.vaultMsgKind = 'ok';
        updateDot();
        renderPanel();
      } catch (err) {
        setVaultMsg(err.message || 'Could not import vault file.', 'err');
      }
    });

    panelEl.querySelectorAll('[data-del-note]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await apiFetch('vault/note/delete', { method: 'POST', body: { id: btn.dataset.delNote } });
          state.notes = res.notes || [];
          state.vault.notesCount = state.notes.length;
          renderPanel();
        } catch (err) {
          setVaultMsg(err.message, 'err');
        }
      });
    });
  }

  async function refreshMemory(showStatus = false) {
    state.memoryLoading = true;
    try {
      const res = await apiFetch('memory');
      state.memory = res.memory || res;
      if (showStatus) {
        state.memoryMsg = 'Memory folder synced.';
        state.memoryMsgKind = 'ok';
      }
    } catch { /* silent */ }
    finally {
      state.memoryLoading = false;
      if (state.open && state.tab === 'memory') renderPanel();
    }
  }

  function cleanPlainGreeting(raw) {
    return String(raw || '')
      .replace(/\[\[ACTION:[\s\S]*?\]\]/g, '')
      .replace(/(?:^|\n|\s)ACTION:\{[^\n]*\}/g, '')
      .replace(/(?:\[\[)?ACTION:\s*\{[\s\S]*$/g, '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/[*_#]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  async function sendChat(text) {
    lastCheckInAt = Date.now();
    const t0 = performance.now();
    const appContext = safeContext();
    state.messages.push({ role: 'user', content: text, ts: Date.now() });

    // 1. Zero-latency local command router (0-5ms, works offline without touching any API).
    const instant = parseInstantCommand(text, appContext);
    if (instant && instant.actions.length) {
      const actionResults = [];
      for (let i = 0; i < instant.actions.length; i++) {
        const act = instant.actions[i];
        if (act.type === 'remember_note') {
          await apiFetch('memory/rule', { method: 'POST', body: { text: act.note } }).catch(() => null);
          actionResults.push({ label: 'Saved rule', ok: true });
          continue;
        }
        if (typeof runAction === 'function') {
          const out = await runAction(act);
          actionResults.push({ label: out?.label || instant.labels[i] || act.type.replace(/_/g, ' '), ok: out?.ok !== false });
        }
      }
      const okLabels = actionResults.filter((a) => a.ok).map((a) => a.label);
      const replyText = okLabels.length ? `Done — ${okLabels.join(' · ')}.` : (actionResults[0]?.label || 'Command did not apply.');
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      state.messages.push({
        role: 'assistant',
        content: replyText,
        model: 'Atlas · Local',
        latencyMs,
        instant: true,
        ts: Date.now(),
        actions: actionResults,
      });
      updateDot();
      renderPanel();
      if (state.voiceOn) setTimeout(() => { void speakText(replyText); }, 0);
      return;
    }

    // 2. Cloud AI path with live SSE streaming bubble updates (zero full-panel churn per token).
    state.busy = true;
    state.thinkStartedAt = Date.now();
    clearInterval(thinkTimer);
    thinkTimer = setInterval(() => {
      const tEl = panelEl.querySelector('#bf-ai-think-timer');
      if (tEl && state.thinkStartedAt) {
        tEl.textContent = `${((Date.now() - state.thinkStartedAt) / 1000).toFixed(1)}s`;
      }
    }, 200);
    renderPanel();
    let streamMsg = null;
    try {
      const res = await apiFetch('companion/chat', {
        method: 'POST',
        body: {
          message: text,
          messages: state.messages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
          appContext,
        },
        onToken: (partial) => {
          if (!partial) return;
          if (!streamMsg) {
            streamMsg = {
              role: 'assistant',
              content: partial,
              model: providerLabel(state.vault.provider),
              ts: Date.now(),
              streaming: true,
            };
            state.messages.push(streamMsg);
            renderPanel();
          } else {
            streamMsg.content = partial;
            const bubble = panelEl.querySelector('[data-streaming-bubble]');
            if (bubble) {
              bubble.innerHTML = `${renderSafeMd(partial)}<span class="bf-ai-cursor" aria-hidden="true"></span>`;
              const body = panelEl.querySelector('.bf-ai-body');
              if (body) body.scrollTop = body.scrollHeight;
            }
          }
        },
      });
      const latencyMs = Math.round(performance.now() - t0);
      const actionResults = [];
      for (const act of res.actions || []) {
        if (act.type === 'remember_note') {
          actionResults.push({ label: 'Saved to memory', ok: true });
          continue;
        }
        if (typeof runAction === 'function') {
          const out = await runAction(act);
          actionResults.push({ label: out?.label || act.type.replace(/_/g, ' '), ok: out?.ok !== false });
        }
      }
      if (streamMsg) {
        streamMsg.content = res.text;
        streamMsg.model = res.model;
        streamMsg.latencyMs = latencyMs;
        streamMsg.actions = actionResults;
        streamMsg.streaming = false;
      } else {
        state.messages.push({
          role: 'assistant',
          content: res.text,
          model: res.model,
          latencyMs,
          ts: Date.now(),
          actions: actionResults,
        });
      }
      if (res.vaultStatus) state.vault = res.vaultStatus;
      if (Array.isArray(res.notes)) state.notes = res.notes;
      if (res.memory) state.memory = res.memory;
      // Render message immediately first so UI updates in 0 ms, then kick off background voice synthesis.
      clearInterval(thinkTimer);
      thinkTimer = null;
      state.thinkStartedAt = 0;
      state.busy = false;
      updateDot();
      renderPanel();
      if (state.voiceOn && res.text) {
        const replyText = res.text;
        setTimeout(() => { void speakText(replyText); }, 0);
      }
      scheduleAutoHide(5000);
      return;
    } catch (err) {
      if (streamMsg) {
        const idx = state.messages.indexOf(streamMsg);
        if (idx >= 0) state.messages.splice(idx, 1);
      }
      state.messages.push({ role: 'error', content: err.message || 'Could not reach Atlas.', ts: Date.now() });
      if (err.code === 'missing_api_key') state.tab = 'vault';
    } finally {
      clearInterval(thinkTimer);
      thinkTimer = null;
      state.thinkStartedAt = 0;
      state.busy = false;
      updateDot();
      renderPanel();
    }
  }

  let greetHideTimer = null;
  function showGreetingBubble(text, { force = false, transientMs = 4500 } = {}) {
    const clean = cleanPlainGreeting(text);
    if (!clean || state.open || (!force && state.greetDismissed)) return;
    clearTimeout(greetHideTimer);
    greetTextEl.textContent = clean;
    greetEl.hidden = false;
    state.unread = true;
    updateDot();
    if (transientMs > 0) {
      greetHideTimer = setTimeout(() => {
        greetHideTimer = null;
        if (!state.open) greetEl.hidden = true;
      }, transientMs);
    }
  }

  async function triggerProactiveCheckIn(eventType, eventDetail = '') {
    if (!state.proactiveOn || state.busy || checkInBusy || state.speaking) return;
    const now = Date.now();
    const minGap = eventType === 'open_no_sl'
      ? 45000
      : eventType === 'idle'
        ? 180000
        : 12000;
    if (now - lastCheckInAt < minGap) return;
    lastCheckInAt = now;
    checkInBusy = true;
    try {
      const res = await apiFetch('companion/checkin', {
        method: 'POST',
        body: {
          eventType,
          eventDetail,
          language: state.vault?.language || 'en',
          appContext: safeContext(),
        },
      });
      if (!res?.text) return;
      state.messages.push({ role: 'assistant', content: res.text, model: 'Atlas · Check-in', ts: Date.now() });
      if (res.vaultStatus) state.vault = res.vaultStatus;
      if (state.open) {
        renderPanel();
      } else {
        showGreetingBubble(res.text, { force: true });
      }
      if (state.voiceOn && state.proactiveOn) {
        const line = res.text;
        setTimeout(() => { void speakText(line); }, 0);
      }
    } catch { /* silent */ }
    finally { checkInBusy = false; }
  }

  function toggleOpen(next = !state.open, { keepSpeaking = false } = {}) {
    state.open = Boolean(next);
    root.classList.toggle('is-open', state.open);
    panelEl.hidden = !state.open;
    clearAutoHide();
    if (state.open) {
      clearTimeout(greetHideTimer);
      greetEl.hidden = true;
      state.unread = false;
      renderPanel();
      if (state.voiceOn && !state.greetSpoken && !state.messages.length && state.greeting) {
        state.greetSpoken = true;
        speakText(state.greeting);
      }
      if (state.tab === 'chat') {
        setTimeout(() => panelEl.querySelector('#bf-ai-input')?.focus(), 60);
      }
    } else if (!keepSpeaking) {
      stopSpeaking();
    }
    updateDot();
  }

  fabEl.addEventListener('click', () => toggleOpen());
  greetEl.addEventListener('click', (e) => {
    if (e.target === greetX || greetX.contains(e.target)) return;
    toggleOpen(true);
  });
  greetEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleOpen(true); }
  });
  greetX.addEventListener('click', (e) => {
    e.stopPropagation();
    clearTimeout(greetHideTimer);
    greetHideTimer = null;
    state.greetDismissed = true;
    greetEl.hidden = true;
    state.unread = false;
    updateDot();
  });

  async function refreshGreeting(showBubble = true) {
    try {
      const mode = await dataMode();
      state.serverOk = mode === 'server';
      const st = await apiFetch('vault/status');
      state.vault = st;
      if (st.unlocked) {
        const m = await apiFetch('vault/messages').catch(() => null);
        if (m) {
          state.messages = m.messages || [];
          state.notes = m.notes || [];
        }
      }
      if (showBubble) {
        const greet = await apiFetch('companion/greet', {
          method: 'POST',
          body: { appContext: safeContext() },
        });
        state.greeting = greet.text || 'Hey! I\'m Atlas — want me to mark chart levels or review a setup?';
        if (greet.vaultStatus) state.vault = greet.vaultStatus;
        showGreetingBubble(state.greeting);
      }
      updateDot();
      if (state.open) renderPanel();
    } catch {
      state.greeting = 'Hey! Open Atlas — I can inspect the chart and draw levels for you.';
      if (showBubble) showGreetingBubble(state.greeting);
      updateDot();
    }
  }

  // Keep live context pill fresh & react in voice whenever the trader does anything (2.5s lightweight poll).
  setInterval(() => {
    if (state.open) {
      const pill = panelEl.querySelector('#bf-ai-ctx-pill');
      if (pill) pill.textContent = state.wakeAwake ? 'Listening for command…' : contextLabel();
    }
    const ctx = safeContext();
    if (!ctx) return;
    const viewName = ctx.view || '';
    const sym = ctx.chart?.symbol || '';
    const tf = ctx.chart?.tf || '';
    const sig = sym && tf ? `${sym}|${tf}` : '';
    const drawings = Array.isArray(ctx.chart?.drawings) ? ctx.chart.drawings : [];
    const userDrawings = drawings.filter((d) => !d.aiAdded);
    const openPos = Array.isArray(ctx.openPositions) ? ctx.openPositions : [];
    const replayPlaying = Boolean(ctx.chart?.replayActive && ctx.chart?.replayPlaying);

    // 1. Urgent check: open position with no Stop Loss
    const noSl = openPos.find((p) => p.sl == null || Number(p.sl) <= 0);
    if (noSl && Date.now() - lastNoSlAlertAt > 90000) {
      lastNoSlAlertAt = Date.now();
      lastPosCount = openPos.length;
      void triggerProactiveCheckIn('open_no_sl', `${noSl.side} ${noSl.symbol}`);
      return;
    }

    // 2. Trade opened or closed
    if (lastPosCount !== null && openPos.length !== lastPosCount) {
      const opened = openPos.length > lastPosCount;
      const latest = openPos[openPos.length - 1];
      lastPosCount = openPos.length;
      const detail = opened && latest ? `${latest.side} ${latest.symbol}` : '';
      void triggerProactiveCheckIn(opened ? 'position_opened' : 'position_closed', detail);
      return;
    }
    lastPosCount = openPos.length;

    // 3. New user drawing added on chart
    if (lastDrawCount !== null && userDrawings.length > lastDrawCount) {
      const newest = userDrawings[userDrawings.length - 1];
      const detail = newest ? `${newest.type}${newest.price != null ? ` @ ${newest.price}` : ''}` : '';
      lastDrawCount = userDrawings.length;
      void triggerProactiveCheckIn('draw_added', detail);
      return;
    }
    lastDrawCount = userDrawings.length;

    // 4. Chart symbol/timeframe changed
    if (lastChartSig && sig && sig !== lastChartSig) {
      lastChartSig = sig;
      void triggerProactiveCheckIn('chart_changed', `${sym} ${tf}`);
      return;
    }
    if (sig) lastChartSig = sig;

    // 5. Replay started or paused
    if (lastReplayPlaying !== null && ctx.chart?.replayActive && replayPlaying !== lastReplayPlaying) {
      lastReplayPlaying = replayPlaying;
      void triggerProactiveCheckIn('replay_toggled', replayPlaying ? 'play' : 'pause');
      return;
    }
    lastReplayPlaying = replayPlaying;

    // 6. Switched workspace view (Desk / Sessions / Analytics / Journal / Chart...)
    if (lastViewName && viewName && viewName !== lastViewName) {
      lastViewName = viewName;
      void triggerProactiveCheckIn('view_changed', viewName);
      return;
    }
    if (viewName) lastViewName = viewName;

    // 7. Gentle idle check-in after 3 minutes of quiet time on chart
    if (Date.now() - lastCheckInAt > 180000 && ctx.view === 'chart') {
      void triggerProactiveCheckIn('idle');
    }
  }, 2500);

  // Load Atlas greeting & vault status silently, then pre-warm the background TTS worker so first voice reply never lags.
  setTimeout(() => { void refreshGreeting(false); void refreshTtsVoices(); void refreshMemory(); }, 1200);
  setTimeout(() => {
    if (state.voiceOn && state.ttsEngine === 'local' && state.ttsBackend === 'wasm') {
      void prewarmWebTts();
    }
  }, 3500);
  if (state.wakeOn) setTimeout(() => startWakeWord(), 1800);

  // Expose live hooks for Settings sync, Dashboard pulse, Analytics, voice audition, and keyboard navigation.
  window.__bfAiCompanion = {
    open: () => toggleOpen(true),
    openMemory: () => { state.tab = 'memory'; toggleOpen(true); void refreshMemory(); },
    openVoiceSettings: () => { state.tab = 'voice'; toggleOpen(true); void refreshTtsVoices(); },
    runAction: (act) => (typeof runAction === 'function' ? runAction(act) : Promise.resolve({ ok: false })),
    close: () => toggleOpen(false),
    isOpen: () => state.open,
    sync: () => refreshGreeting(false),
    refreshMemory: () => refreshMemory(false),
    getMemorySummary: () => {
      const mem = state.memory;
      const rulesCount = Array.isArray(mem?.rules) ? mem.rules.length : 0;
      const levelsCount = mem?.levels && typeof mem.levels === 'object'
        ? Object.values(mem.levels).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0) : 0;
      const exchangesCount = mem?.counts?.conversations ?? (Array.isArray(mem?.recentConversations) ? mem.recentConversations.length : 0);
      return { rulesCount, levelsCount, exchangesCount, hasKey: state.vault.hasKey, unlocked: state.vault.unlocked, model: state.vault.model, provider: normalizeProvider(state.vault.provider), keyless: normalizeProvider(state.vault.provider) === 'opencode' };
    },
    setVoice: (on) => {
      state.voiceOn = Boolean(on);
      writePref(VOICE_PREF_KEY, state.voiceOn);
      if (!state.voiceOn) stopSpeaking();
      if (state.open) renderPanel();
    },
    setTtsVoice,
    setTtsSpeed: (s) => { setTtsSpeed(s); if (state.open && state.tab === 'voice') renderPanel(); },
    setTtsEngine,
    getVoiceSettings: () => ({ engine: state.ttsEngine, voice: state.ttsVoice, speed: state.ttsSpeed, available: state.ttsAvailable, voices: state.ttsVoices }),
    setWakeWord: (on) => setWakeEnabled(on),
    setProactive: (on) => {
      state.proactiveOn = Boolean(on);
      writePref(PROACTIVE_PREF_KEY, state.proactiveOn);
    },
  };
}
