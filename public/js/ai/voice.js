// Voice for the assistant: browser speech-to-text and speech synthesis.
//
// The model itself is text/image only through the local runtime, so the browser owns audio:
// Web Speech API for listening, speechSynthesis for speaking. Both are interruptible, and the
// assistant can be muted without disabling the microphone. Commands are parsed locally before
// anything is sent to the model, so "hide order blocks" is instant and works offline.

const SPEECH_LANG = (typeof document !== 'undefined' && document.documentElement.lang) || 'en-US';

/** Strips markdown and URLs so speech does not read symbols. */
export function speakable(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' code block ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_>#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const KIND_WORDS = [
  [/fair[\s-]?value[\s-]?gaps?|fvgs?\b/i, 'fvg'],
  [/order[\s-]?blocks?|obs?\b/i, 'ob'],
  [/breaker[\s-]?blocks?|breakers?\b/i, 'breaker'],
  [/mitigation[\s-]?blocks?/i, 'mitigation'],
  [/market[\s-]?structure|bos|choch|mss|structure/i, 'structure'],
  [/liquidity[\s-]?sweeps?|sweeps?/i, 'sweep'],
  [/equal[\s-]?highs?|eqh/i, 'eqh'],
  [/equal[\s-]?lows?|eql/i, 'eql'],
  [/buy[\s-]?side|bsl/i, 'bsl'],
  [/sell[\s-]?side|ssl/i, 'ssl'],
  [/premium/i, 'premium'],
  [/discount/i, 'discount'],
  [/smt|divergence/i, 'smt'],
];

/**
 * Parses a spoken phrase into an assistant action.
 * @returns {{type: string, kind?: string}|null}
 */
export function parseVoiceCommand(text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return null;

  if (/^(stop|pause|end)\b.*\b(observation|watching|monitoring)/.test(t) || /^stop observing/.test(t)) {
    return { type: 'observation-off' };
  }
  if (/^(start|begin|resume|watch)\b.*\b(observation|chart|trading)|^start observing/.test(t)) {
    return { type: 'observation-on' };
  }

  const kind = KIND_WORDS.find(([re]) => re.test(t))?.[1] || null;
  if (kind) {
    if (/\b(hide|remove|turn off|stop showing|clear)\b/.test(t)) return { type: 'kind-hide', kind };
    if (/\b(show|draw|turn on|display|mark|plot)\b/.test(t)) return { type: 'kind-show', kind };
    if (/\b(what|explain|tell|describe|why)\b/.test(t)) return { type: 'explain-kind', kind };
  }

  if (/\b(hide|remove|clear|turn off)\b.*\b(ai\s+)?(drawings?|concepts?|overlays?)\b/.test(t)) return { type: 'hide-all' };
  if (/\b(show|draw|plot|turn on)\b.*\b(ai\s+)?(concepts?|smc|smart money|drawings?|overlays?)\b/.test(t)) return { type: 'show-concepts' };

  if (/\b(clear|delete|wipe)\b.*\b(chat|conversation|messages?)\b/.test(t)) return { type: 'clear-chat' };
  if (/\b(clear|delete|forget)\b.*\b(memory|memories)\b/.test(t)) return { type: 'clear-memory' };

  if (/\b(analyse|analyze|analysis|read|review)\b/.test(t) && /\b(chart|market|price|setup|this)\b/.test(t)) return { type: 'analyze' };
  if (/^(analyse|analyze|what do you see|what's the bias|what is the bias)\b/.test(t)) return { type: 'analyze' };

  if (/\b(open|go to|switch to)\b.*\b(concepts?|drawings?)\b/.test(t)) return { type: 'tab', tab: 'concepts' };
  if (/\b(open|go to|switch to)\b.*\b(observ|watch)\b/.test(t)) return { type: 'tab', tab: 'observe' };
  if (/\b(open|go to|switch to)\b.*\b(chat|assistant)\b/.test(t)) return { type: 'tab', tab: 'chat' };

  if (/\b(remember|note)\b.*\bthat\b/.test(t)) return { type: 'remember', text: t.replace(/^.*?\bthat\b/, '').trim() };

  return null;
}

export class Voice {
  constructor({ onText = () => {}, onCommand = () => {}, onState = () => {} } = {}) {
    this.onText = onText;
    this.onCommand = onCommand;
    this.onState = onState;
    this.muted = false;
    this.listening = false;
    this.speaking = false;
    this.recognition = null;
    this._speakGen = 0;
    this._buildRecognition();
  }

  get sttSupported() {
    return typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  get ttsSupported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  _buildRecognition() {
    if (!this.sttSupported) return;
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    const r = new Ctor();
    r.lang = SPEECH_LANG;
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    r.onstart = () => { this.listening = true; this.onState('listening'); };
    r.onend = () => { this.listening = false; this.onState('idle'); };
    r.onerror = (e) => {
      this.listening = false;
      this.onState('error', e?.error || 'speech error');
    };
    r.onresult = (e) => {
      let interim = '';
      let final = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) final += res[0].transcript;
        else interim += res[0].transcript;
      }
      if (interim) this.onText(interim, { interim: true });
      if (final) {
        const command = parseVoiceCommand(final);
        this.onText(final, { interim: false });
        if (command) this.onCommand(command, final);
      }
    };
    this.recognition = r;
  }

  startListening() {
    if (!this.recognition) {
      this.onState('unsupported');
      return false;
    }
    this.cancelSpeech();
    try {
      this.recognition.start();
      return true;
    } catch {
      // Already started: stop and report so the UI can settle.
      try { this.recognition.stop(); } catch { /* ignore */ }
      return false;
    }
  }

  stopListening() {
    try { this.recognition?.stop(); } catch { /* ignore */ }
    this.listening = false;
    this.onState('idle');
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (this.muted) this.cancelSpeech();
  }

  cancelSpeech() {
    this._speakGen++;
    if (this.ttsSupported) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
    if (this.speaking) { this.speaking = false; this.onState('idle'); }
  }

  /** Speaks a reply, cancelling whatever was being said. Long text is split into sentences. */
  speak(text) {
    if (this.muted || !this.ttsSupported) return;
    const clean = speakable(text);
    if (!clean) return;
    this.cancelSpeech();
    const gen = this._speakGen;
    const chunks = clean.match(/[^.!?]+[.!?]*\s*/g)?.map((s) => s.trim()).filter(Boolean) || [clean];
    const speakChunk = (i) => {
      if (i >= chunks.length || gen !== this._speakGen) {
        if (gen === this._speakGen) { this.speaking = false; this.onState('idle'); }
        return;
      }
      const u = new SpeechSynthesisUtterance(chunks[i].slice(0, 600));
      u.lang = SPEECH_LANG;
      u.rate = 1.02;
      u.pitch = 1;
      u.onstart = () => { this.speaking = true; this.onState('speaking'); };
      u.onend = () => speakChunk(i + 1);
      u.onerror = () => { this.speaking = false; this.onState('idle'); };
      try { window.speechSynthesis.speak(u); } catch { this.speaking = false; this.onState('idle'); }
    };
    speakChunk(0);
  }
}
