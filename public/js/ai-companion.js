// Backframe Floating AI Companion (Atlas) & Encrypted Vault UI.
// Connects to /api/ai/vault/* (AES-256-GCM encrypted ai-vault.enc on the server)
// and /api/ai/companion/* (OpenRouter chat with full live chart, drawing & coaching control).

import { apiUrl, dataMode, isRemoteServer } from './env.js';
import { getAuthHeaders } from './backend-sync.js';

const PRESET_MODELS = [
  ['openrouter/free', 'OpenRouter Free (auto)'],
  ['google/gemini-2.5-flash', 'Gemini 2.5 Flash (OpenRouter)'],
  ['google/gemini-2.5-pro', 'Gemini 2.5 Pro (OpenRouter)'],
  ['openai/gpt-4o-mini', 'GPT-4o mini'],
  ['anthropic/claude-3.5-haiku', 'Claude 3.5 Haiku'],
  ['meta-llama/llama-3.3-70b-instruct:free', 'Llama 3.3 70B (free)'],
];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

/** Safe markdown formatter — escapes all raw HTML first and renders clean paragraphs & lists. */
function renderSafeMd(text) {
  let normalized = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/([:;.!?])\s*-\s+(?=[A-Z0-9])/g, '$1\n- ')
    .replace(/([.!?])([A-Z][a-z]+(?:\s+))/g, '$1 $2');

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

async function apiFetch(sub, { method = 'GET', body } = {}) {
  const r = await fetch(apiUrl(`api/ai/${sub}`), {
    method,
    credentials: isRemoteServer() ? 'omit' : 'same-origin',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...getAuthHeaders(),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(data?.error || `Request failed (${r.status})`);
    err.status = r.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}

const ICON_SPARK = `<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.5l-1.9-5.4L5 10.2l5.1-1.9L12 3z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z"/></svg>`;
const ICON_LOCK = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`;
const ICON_CHAT = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
const ICON_SEND = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>`;
const ICON_CLOSE = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>`;
const ICON_SPEAK = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const ICON_MUTE = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
const ICON_MIC = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="11" rx="3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>`;
const ICON_WAVE = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>`;

const VOICE_PREF_KEY = 'bf_ai_voice_on';
const WAKE_PREF_KEY = 'bf_ai_wake_on';
const PROACTIVE_PREF_KEY = 'bf_ai_proactive_on';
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
    wakeAwake: false,
    speaking: false,
    listening: false,
    greetSpoken: false,
    confirmReset: false,
    vault: { exists: false, unlocked: false, hasKey: false, keySource: 'none', keyMask: null, model: 'openrouter/free', traderName: '', language: 'auto', messageCount: 0, notesCount: 0 },
    messages: [],
    notes: [],
    greeting: '',
    greetDismissed: false,
    vaultMsg: '',
    vaultMsgKind: '',
    pendingImport: null,
  };

  let recognizer = null;
  let wakeRecognizer = null;
  let wakeRestartTimer = null;
  let wakeAwaitingUntil = 0;
  let cachedVoices = [];
  let speechToken = 0;
  let lastCheckInAt = Date.now();
  let lastNoSlAlertAt = 0;
  let lastChartSig = '';
  let lastDrawCount = null;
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
      <div class="bf-ai-greet-title"><i></i>Atlas · Backframe AI</div>
      <div class="bf-ai-greet-text" id="bf-ai-greet-text"></div>
      <button type="button" class="bf-ai-greet-x" id="bf-ai-greet-x" aria-label="Dismiss message">×</button>
    </div>
    <section class="bf-ai-panel" id="bf-ai-panel" hidden aria-label="Atlas AI Companion"></section>
    <button type="button" class="bf-ai-fab" id="bf-ai-fab" aria-label="Open Atlas AI Assistant" title="Atlas · Backframe AI (Say Hey Atlas)">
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

  function updateDot() {
    fabDot.classList.toggle('is-unread', !state.open && state.unread);
    fabDot.classList.toggle('is-ready', !state.open && state.vault.hasKey && !state.unread);
    fabEl.classList.toggle('is-wake', state.wakeOn && !state.open);
  }

  function stopSpeaking() {
    speechToken += 1;
    if (!hasTts()) return;
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    state.speaking = false;
  }

  // Low-latency chunked natural voice playback — starts speaking the first sentence immediately.
  function speakText(raw, { force = false } = {}) {
    if (!hasTts() || (!force && !state.voiceOn)) return;
    const chunks = splitSpeechChunks(raw);
    if (!chunks.length) return;
    if (!cachedVoices.length) loadVoices();
    const pref = pickNaturalVoice(cachedVoices, state.vault.language);
    const token = ++speechToken;
    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.resume?.();
      state.speaking = true;
      const playNext = (idx) => {
        if (token !== speechToken || idx >= chunks.length) {
          if (token === speechToken) state.speaking = false;
          return;
        }
        const u = new SpeechSynthesisUtterance(chunks[idx]);
        if (pref) u.voice = pref;
        u.lang = pref?.lang || (state.vault.language === 'hinglish' ? 'en-IN' : 'en-US');
        u.rate = 1.06;
        u.pitch = 1.0;
        u.onend = () => playNext(idx + 1);
        u.onerror = () => {
          if (token === speechToken) state.speaking = false;
        };
        window.speechSynthesis.speak(u);
      };
      playNext(0);
    } catch {
      state.speaking = false;
    }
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
        if (state.wakeOn) startWakeWord();
        if (transcript && !state.busy) void sendChat(transcript);
      };
      recognizer.onerror = () => {
        state.listening = false;
        panelEl.querySelector('#bf-ai-mic')?.classList.remove('is-listening');
        if (state.wakeOn) startWakeWord();
      };
      recognizer.onend = () => {
        state.listening = false;
        panelEl.querySelector('#bf-ai-mic')?.classList.remove('is-listening');
        if (state.wakeOn) startWakeWord();
      };
      recognizer.start();
    } catch {
      state.listening = false;
    }
  }

  function renderPanel() {
    const v = state.vault;
    const isChat = state.tab === 'chat';

    panelEl.innerHTML = `
      <header class="bf-ai-head">
        <div class="bf-ai-head-left">
          <div class="bf-ai-badge">${ICON_SPARK}</div>
          <div class="bf-ai-head-meta">
            <strong>Atlas · Backframe AI</strong>
            <span class="bf-ai-ctx-pill" id="bf-ai-ctx-pill">${esc(state.wakeAwake ? 'Listening for command…' : contextLabel())}</span>
          </div>
        </div>
        <div class="bf-ai-head-right">
          ${SpeechRecCtor ? `<button type="button" class="bf-ai-icon-btn ${state.wakeOn ? 'is-on is-wake' : ''}" id="bf-ai-wake-toggle" aria-label="${state.wakeOn ? 'Disable Hey Atlas wake word' : 'Enable Hey Atlas wake word'}" title="${state.wakeOn ? 'Hey Atlas Wake Word ON' : 'Enable Hey Atlas hands-free wake word'}">${ICON_WAVE}</button>` : ''}
          ${hasTts() ? `<button type="button" class="bf-ai-icon-btn ${state.voiceOn ? 'is-on' : ''}" id="bf-ai-voice-toggle" aria-label="${state.voiceOn ? 'Mute Atlas voice' : 'Unmute Atlas voice'}" title="${state.voiceOn ? 'Voice ON (click to mute)' : 'Voice OFF (click to speak)'}">${state.voiceOn ? ICON_SPEAK : ICON_MUTE}</button>` : ''}
          <button type="button" class="bf-ai-icon-btn" id="bf-ai-close" aria-label="Close Atlas panel" title="Minimize">${ICON_CLOSE}</button>
        </div>
      </header>
      <div class="bf-ai-tabs" role="tablist">
        <button type="button" data-ai-tab="chat" class="${isChat ? 'on' : ''}">${ICON_CHAT}<span>Chat</span></button>
        <button type="button" data-ai-tab="vault" class="${!isChat ? 'on' : ''}">${ICON_LOCK}<span>${v.unlocked ? 'Vault · Open' : v.exists ? 'Vault · Locked' : 'Key & Vault'}</span></button>
      </div>
      ${isChat ? renderChatTab() : renderVaultTab()}
    `;

    bindPanelEvents();
    if (isChat) {
      const body = panelEl.querySelector('.bf-ai-body');
      if (body) body.scrollTop = body.scrollHeight;
    }
  }

  function renderChatTab() {
    const v = state.vault;
    const needsSetup = !v.hasKey;
    const lockedWithVault = v.exists && !v.unlocked && !v.hasKey;

    const noticeHtml = !state.serverOk
      ? `<div class="bf-ai-notice"><span>Connect to the Backframe server to chat with Atlas.</span></div>`
      : lockedWithVault
        ? `<div class="bf-ai-notice"><span>Encrypted vault is locked. Unlock to load your key &amp; chats.</span><button type="button" data-jump-vault>Unlock</button></div>`
        : needsSetup
          ? `<div class="bf-ai-notice"><span>Add your OpenRouter API key inside the encrypted vault to chat.</span><button type="button" data-jump-vault>Set up</button></div>`
          : '';

    const list = state.messages.length
      ? state.messages.map((m, idx) => `
          <div class="bf-ai-msg ${esc(m.role)}">
            <div class="bf-ai-bubble">${renderSafeMd(m.content)}</div>
            ${Array.isArray(m.actions) && m.actions.length ? `
              <div class="bf-ai-actions-row">
                ${m.actions.map((a) => `<span class="bf-ai-act-chip ${a.ok === false ? 'fail' : ''}">${esc(a.label)}</span>`).join('')}
              </div>` : ''}
            <div class="bf-ai-msg-meta">
              <span>${m.role === 'user' ? 'You' : m.role === 'error' ? 'Error' : esc(m.model || 'Atlas')}</span>
              ${m.ts ? `<span>· ${esc(fmtTime(m.ts))}</span>` : ''}
              ${m.role === 'assistant' && hasTts() ? `<button type="button" class="bf-ai-speak-btn" data-speak-idx="${idx}" title="Read aloud" aria-label="Read message aloud">${ICON_SPEAK}</button>` : ''}
            </div>
          </div>`).join('')
      : `<div class="bf-ai-msg assistant">
          <div class="bf-ai-bubble">${renderSafeMd(state.greeting || 'Hey! I\'m Atlas — ask me to check your support/resistance levels, create a session, mark clean zones, or say "Hey Atlas" hands-free.')}</div>
          <div class="bf-ai-msg-meta">
            <span>Atlas</span>
            ${hasTts() ? `<button type="button" class="bf-ai-speak-btn" data-speak-greet title="Read greeting aloud" aria-label="Read greeting aloud">${ICON_SPEAK}</button>` : ''}
          </div>
        </div>`;

    return `
      <div class="bf-ai-body">
        ${noticeHtml}
        ${list}
        ${state.busy ? `<div class="bf-ai-thinking"><span class="bf-ai-dots"><i></i><i></i><i></i></span><span>Atlas is reading your chart…</span></div>` : ''}
      </div>
      <div class="bf-ai-chips">
        <button type="button" class="bf-ai-chip" data-q="Look at my chart drawings — did I put my support/resistance right, and why?">Check my support</button>
        <button type="button" class="bf-ai-chip" data-q="Look at what I'm doing right now on Backframe and give me honest coaching feedback.">Look what I'm doing</button>
        <button type="button" class="bf-ai-chip" data-q="Clear old AI drawings and mark only 2 to 4 institutional key levels near current price.">Mark clean levels</button>
        <button type="button" class="bf-ai-chip" data-q="Create a $10,000 backtest session on my current chart symbol and timeframe starting Oct 1, 2025, and open it.">New $10k session</button>
      </div>
      <form class="bf-ai-form" id="bf-ai-chat-form">
        <textarea class="bf-ai-input" id="bf-ai-input" rows="1" placeholder="${state.wakeOn ? 'Say “Hey Atlas…” or type here…' : 'Ask Atlas or command Backframe…'}" ${state.busy ? 'disabled' : ''}></textarea>
        ${SpeechRecCtor ? `<button type="button" class="bf-ai-mic ${state.listening ? 'is-listening' : ''}" id="bf-ai-mic" aria-label="Speak message" title="Talk to Atlas" ${state.busy ? 'disabled' : ''}>${ICON_MIC}</button>` : ''}
        <button type="submit" class="bf-ai-send" aria-label="Send message" ${state.busy ? 'disabled' : ''}>${ICON_SEND}</button>
      </form>
    `;
  }

  function modelOptionsHtml(selected) {
    const known = new Set(PRESET_MODELS.map((m) => m[0]));
    const rows = PRESET_MODELS.map(([id, label]) => `<option value="${esc(id)}" ${selected === id ? 'selected' : ''}>${esc(label)}</option>`);
    if (selected && !known.has(selected)) {
      rows.unshift(`<option value="${esc(selected)}" selected>${esc(selected)} (custom)</option>`);
    }
    return rows.join('');
  }

  function pwInputHtml({ id, name, placeholder, required = false, minlength = '' }) {
    return `<div class="bf-ai-pw-wrap">
      <input id="${esc(id)}" name="${esc(name)}" type="password" ${minlength ? `minlength="${minlength}"` : ''} ${required ? 'required' : ''} placeholder="${esc(placeholder)}" autocomplete="off">
      <button type="button" class="bf-ai-pw-eye" data-pw-toggle>Show</button>
    </div>`;
  }

  function renderVaultTab() {
    const v = state.vault;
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
      return `
        <div class="bf-ai-body">
          <div class="bf-ai-vault-box">
            <strong>${ICON_LOCK} Create Encrypted Vault File</strong>
            <small>ai-vault.enc · AES-256-GCM + scrypt · shared with Ask AI</small>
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
              <label for="bf-v-key">OpenRouter API Key</label>
              ${pwInputHtml({ id: 'bf-v-key', name: 'apiKey', placeholder: 'sk-or-v1-...' })}
            </div>
            <div class="bf-ai-field">
              <label for="bf-v-model">OpenRouter Model</label>
              <select id="bf-v-model" name="model">${modelOptionsHtml(v.model)}</select>
            </div>
            <div class="bf-ai-field">
              <label for="bf-v-lang">Language Style</label>
              <select id="bf-v-lang" name="language">
                <option value="auto" ${v.language === 'auto' ? 'selected' : ''}>Auto (match my message)</option>
                <option value="hinglish" ${v.language === 'hinglish' ? 'selected' : ''}>Hinglish (Hindi + English)</option>
                <option value="en" ${v.language === 'en' ? 'selected' : ''}>English</option>
              </select>
            </div>
            <button type="submit" class="bf-ai-btn-primary">Create Encrypted Vault</button>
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
            <small>ai-vault.enc · Enter passcode to unlock Atlas &amp; Ask AI</small>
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

    return `
      <div class="bf-ai-body">
        <div class="bf-ai-vault-box">
          <strong>${ICON_LOCK} Vault Unlocked</strong>
          <small>Key: ${esc(v.keyMask || 'Not set')} · ${v.messageCount} msgs · ${v.notesCount} notes</small>
          <small>Encrypted on disk in ai-vault.enc · active in Ask AI</small>
        </div>
        <form class="bf-ai-vform" id="bf-ai-update-form">
          <div class="bf-ai-field">
            <label for="bf-v-upd-key">${v.hasKey ? 'Replace OpenRouter API Key' : 'Add OpenRouter API Key'}</label>
            ${pwInputHtml({ id: 'bf-v-upd-key', name: 'apiKey', placeholder: v.hasKey ? `Leave blank to keep ${v.keyMask}` : 'sk-or-v1-...' })}
          </div>
          <div class="bf-ai-field">
            <label for="bf-v-upd-model">Model</label>
            <select id="bf-v-upd-model" name="model">${modelOptionsHtml(v.model)}</select>
          </div>
          <div class="bf-ai-field">
            <label for="bf-v-upd-custom">Or Custom Model ID (optional)</label>
            <input id="bf-v-upd-custom" name="customModel" placeholder="e.g. deepseek/deepseek-chat">
          </div>
          <div class="bf-ai-field">
            <label for="bf-v-upd-name">Your Name</label>
            <input id="bf-v-upd-name" name="traderName" maxlength="48" value="${esc(v.traderName)}">
          </div>
          <div class="bf-ai-field">
            <label for="bf-v-upd-lang">Language Style</label>
            <select id="bf-v-upd-lang" name="language">
              <option value="auto" ${v.language === 'auto' ? 'selected' : ''}>Auto (match my message)</option>
              <option value="hinglish" ${v.language === 'hinglish' ? 'selected' : ''}>Hinglish (Hindi + English)</option>
              <option value="en" ${v.language === 'en' ? 'selected' : ''}>English</option>
            </select>
          </div>
          <button type="submit" class="bf-ai-btn-primary">Save Encrypted Settings</button>
        </form>
        ${msgHtml}
        <div class="bf-ai-btn-grid">
          ${v.hasKey ? `<button type="button" class="bf-ai-btn-ghost danger" id="bf-ai-remove-key">Remove Key</button>` : `<label class="bf-ai-btn-ghost" style="cursor:pointer;">Import .enc<input type="file" id="bf-ai-import" accept=".enc,.json" hidden></label>`}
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
        state.confirmReset = false;
        renderPanel();
      });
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
    panelEl.querySelector('#bf-ai-setup-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      try {
        const res = await apiFetch('vault/setup', {
          method: 'POST',
          body: {
            traderName: String(fd.get('traderName') || ''),
            passcode: String(fd.get('passcode') || ''),
            apiKey: String(fd.get('apiKey') || ''),
            model: String(fd.get('model') || 'openrouter/free'),
            language: String(fd.get('language') || 'auto'),
          },
        });
        state.vault = res.status;
        state.messages = res.messages || [];
        state.notes = res.notes || [];
        state.vaultMsg = 'Encrypted ai-vault.enc created!';
        state.vaultMsgKind = 'ok';
        updateDot();
        renderPanel();
        void refreshGreeting(false);
      } catch (err) {
        setVaultMsg(err.message, 'err');
      }
    });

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

    panelEl.querySelector('#bf-ai-update-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const custom = String(fd.get('customModel') || '').trim();
      const model = custom || String(fd.get('model') || 'openrouter/free');
      try {
        const res = await apiFetch('vault/update', {
          method: 'POST',
          body: {
            apiKey: String(fd.get('apiKey') || '').trim() || undefined,
            model,
            traderName: String(fd.get('traderName') || ''),
            language: String(fd.get('language') || 'auto'),
          },
        });
        state.vault = res.status;
        state.notes = res.notes || state.notes;
        state.vaultMsg = 'Saved & re-encrypted into ai-vault.enc.';
        state.vaultMsgKind = 'ok';
        updateDot();
        renderPanel();
      } catch (err) {
        setVaultMsg(err.message, 'err');
      }
    });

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

  async function sendChat(text) {
    lastCheckInAt = Date.now();
    state.messages.push({ role: 'user', content: text, ts: Date.now() });
    state.busy = true;
    renderPanel();
    try {
      const appContext = safeContext();
      const res = await apiFetch('companion/chat', {
        method: 'POST',
        body: {
          message: text,
          messages: state.messages.slice(-20).map((m) => ({ role: m.role, content: m.content })),
          appContext,
        },
      });
      const actionResults = [];
      for (const act of res.actions || []) {
        if (act.type === 'remember_note') {
          actionResults.push({ label: 'Saved note', ok: true });
          continue;
        }
        if (typeof runAction === 'function') {
          const out = await runAction(act);
          actionResults.push({ label: out?.label || act.type.replace(/_/g, ' '), ok: out?.ok !== false });
        }
      }
      state.messages.push({
        role: 'assistant',
        content: res.text,
        model: res.model,
        ts: Date.now(),
        actions: actionResults,
      });
      if (state.voiceOn && res.text) speakText(res.text);
      if (res.vaultStatus) state.vault = res.vaultStatus;
      if (Array.isArray(res.notes)) state.notes = res.notes;
    } catch (err) {
      state.messages.push({ role: 'error', content: err.message || 'Could not reach Atlas.', ts: Date.now() });
      if (err.code === 'missing_api_key') state.tab = 'vault';
    } finally {
      state.busy = false;
      updateDot();
      renderPanel();
    }
  }

  function showGreetingBubble(text, { force = false } = {}) {
    if (!text || state.open || (!force && state.greetDismissed)) return;
    greetTextEl.textContent = text;
    greetEl.hidden = false;
    state.unread = true;
    updateDot();
  }

  async function triggerProactiveCheckIn(eventType, eventDetail = '') {
    if (!state.proactiveOn || !state.serverOk || !state.vault.hasKey || state.busy || checkInBusy || state.speaking) return;
    const now = Date.now();
    const minGap = eventType === 'open_no_sl' ? 45000 : 80000;
    if (now - lastCheckInAt < minGap) return;
    lastCheckInAt = now;
    checkInBusy = true;
    try {
      const res = await apiFetch('companion/checkin', {
        method: 'POST',
        body: { eventType, eventDetail, appContext: safeContext() },
      });
      if (!res?.text) return;
      state.messages.push({ role: 'assistant', content: res.text, model: 'Atlas · Check-in', ts: Date.now() });
      if (res.vaultStatus) state.vault = res.vaultStatus;
      if (state.open) {
        renderPanel();
      } else {
        showGreetingBubble(res.text, { force: true });
      }
      if (state.voiceOn && (eventType === 'open_no_sl' || state.open)) {
        speakText(res.text);
      }
    } catch { /* silent */ }
    finally { checkInBusy = false; }
  }

  function toggleOpen(next = !state.open) {
    state.open = Boolean(next);
    root.classList.toggle('is-open', state.open);
    panelEl.hidden = !state.open;
    if (state.open) {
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
    } else {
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
    state.greetDismissed = true;
    greetEl.hidden = true;
    state.unread = false;
    updateDot();
  });

  async function refreshGreeting(showBubble = true) {
    try {
      const mode = await dataMode();
      state.serverOk = mode === 'server';
      if (!state.serverOk) {
        state.greeting = 'Hey! I\'m Atlas — connect to the Backframe server to unlock AI chat & your encrypted vault.';
        if (showBubble) showGreetingBubble(state.greeting);
        updateDot();
        return;
      }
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
        state.greeting = greet.text || 'Hey! I\'m Atlas — ready to check your chart levels?';
        if (greet.vaultStatus) state.vault = greet.vaultStatus;
        showGreetingBubble(state.greeting);
      }
      updateDot();
      if (state.open) renderPanel();
    } catch {
      state.greeting = 'Hey! Click here to open Atlas or set up your encrypted OpenRouter vault.';
      if (showBubble) showGreetingBubble(state.greeting);
      updateDot();
    }
  }

  // Keep live context pill fresh & run proactive watcher every 8s.
  setInterval(() => {
    if (state.open) {
      const pill = panelEl.querySelector('#bf-ai-ctx-pill');
      if (pill) pill.textContent = state.wakeAwake ? 'Listening for command…' : contextLabel();
    }
    const ctx = safeContext();
    if (!ctx) return;
    const sym = ctx.chart?.symbol || '';
    const tf = ctx.chart?.tf || '';
    const sig = sym && tf ? `${sym}|${tf}` : '';
    const drawings = Array.isArray(ctx.chart?.drawings) ? ctx.chart.drawings : [];
    const userDrawings = drawings.filter((d) => !d.aiAdded);
    const openPos = Array.isArray(ctx.openPositions) ? ctx.openPositions : [];

    // Urgent check: open position with no Stop Loss
    const noSl = openPos.find((p) => p.sl == null || Number(p.sl) <= 0);
    if (noSl && Date.now() - lastNoSlAlertAt > 90000) {
      lastNoSlAlertAt = Date.now();
      void triggerProactiveCheckIn('open_no_sl', `${noSl.side} ${noSl.symbol}`);
      return;
    }
    // New user drawing added on chart
    if (lastDrawCount !== null && userDrawings.length > lastDrawCount) {
      const newest = userDrawings[userDrawings.length - 1];
      const detail = newest ? `${newest.type}${newest.price != null ? ` @ ${newest.price}` : ''}` : '';
      lastDrawCount = userDrawings.length;
      void triggerProactiveCheckIn('draw_added', detail);
      return;
    }
    lastDrawCount = userDrawings.length;
    // Chart symbol/timeframe changed
    if (lastChartSig && sig && sig !== lastChartSig) {
      lastChartSig = sig;
      void triggerProactiveCheckIn('chart_changed', `${sym} ${tf}`);
      return;
    }
    if (sig) lastChartSig = sig;
    // Gentle idle check-in after 3 minutes of quiet time on chart
    if (Date.now() - lastCheckInAt > 180000 && ctx.view === 'chart') {
      void triggerProactiveCheckIn('idle');
    }
  }, 8000);

  // Trigger personal greeting shortly after app paints.
  setTimeout(() => { void refreshGreeting(true); }, 1300);
  if (state.wakeOn) setTimeout(() => startWakeWord(), 1800);

  // Expose live hooks for Settings sync, Analytics, and keyboard navigation.
  window.__bfAiCompanion = {
    open: () => toggleOpen(true),
    close: () => toggleOpen(false),
    isOpen: () => state.open,
    sync: () => refreshGreeting(false),
    setVoice: (on) => {
      state.voiceOn = Boolean(on);
      writePref(VOICE_PREF_KEY, state.voiceOn);
      if (!state.voiceOn) stopSpeaking();
      if (state.open) renderPanel();
    },
    setWakeWord: (on) => setWakeEnabled(on),
    setProactive: (on) => {
      state.proactiveOn = Boolean(on);
      writePref(PROACTIVE_PREF_KEY, state.proactiveOn);
    },
  };
}
