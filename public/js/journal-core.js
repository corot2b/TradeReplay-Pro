// Backframe Trading Journal — Pure Domain Logic, Rules, Auto-Draft & Analytics
// Adapted from MandoTrade/trading-journal-template for Backframe's open-canvas workspace.

export const QUICK_ASSETS = ['BTCUSDT', 'ETHUSDT', 'EURUSD', 'XAUUSD', 'NQ', 'MNQ', 'ES', 'MES'];
export const DIRECTIONS = ['Long', 'Short', 'No Trade'];
export const OUTCOMES = ['Win', 'Loss', 'BE', 'Missed', 'No Trade'];
export const RATINGS = ['A+', 'A', 'B+', 'B', 'C', 'Mistake'];
export const SESSION_TAGS = ['Asia', 'London', 'NY AM', 'NY PM', 'Overnight', 'Swing'];
export const EMOTIONS = ['Calm', 'Focused', 'Confident', 'Patient', 'Hesitant', 'Anxious', 'FOMO', 'Impatient', 'Tilted', 'Revenge'];

export const DEFAULT_SETUP_TAGS = [
  'Liquidity sweep',
  'FVG',
  'IFVG',
  'MSS / BOS',
  'SMT',
  'AVWAP',
  'Breakout',
  'Order block',
  'Killzone',
  'HTF POI',
];

export const DEFAULT_MISTAKE_TAGS = [
  'FOMO / chase',
  'Moved stop early',
  'Revenge trade',
  'Oversized risk',
  'Exited early',
  'Held too long',
  'No clear target',
  'Ignored HTF bias',
  'Second-trade risk',
  'News gamble',
];

export const JOURNAL_TEMPLATES = [
  {
    id: 'execution',
    label: 'Execution Review',
    body: [
      'Setup:',
      'Entry reason:',
      'Exit reason:',
      'Management:',
      'Did I follow the plan?',
      'Lesson:',
    ].join('\n'),
  },
  {
    id: 'loss',
    label: 'Loss Recap',
    body: [
      'What made this a valid idea?',
      'Where did the loss actually come from?',
      'Was the stop planned or emotional?',
      'What rule prevents this next time?',
    ].join('\n'),
  },
  {
    id: 'missed',
    label: 'Missed Trade',
    body: [
      'What was the setup?',
      'Why did I miss it?',
      'Was the entry model present?',
      'What will I do next time this appears?',
    ].join('\n'),
  },
  {
    id: 'weekly',
    label: 'Weekly Review',
    body: [
      'Best setup this week:',
      'Most expensive mistake:',
      'What I repeated well:',
      'What I must stop doing:',
      'One focus for next week:',
    ].join('\n'),
  },
];

const SETUP_TERMS = [
  { key: 'SMT', pattern: /\bsmt\b/i },
  { key: 'IFVG', pattern: /\bifvg\b/i },
  { key: 'FVG', pattern: /\bfvg\b/i },
  { key: 'MSS / BOS', pattern: /\b(mss|bos|choch|break of structure|market structure shift)\b/i },
  { key: 'Liquidity sweep', pattern: /\b(liquidity|sweep|bsl|ssl|buy side|sell side)\b/i },
  { key: 'Killzone', pattern: /\b(macro|killzone|kz|9:30|10am|ny|london|asia)\b/i },
  { key: 'Draw on liquidity', pattern: /\b(draw on liquidity|draw|pd array|premium|discount|equal highs|equal lows)\b/i },
  { key: 'AVWAP', pattern: /\b(avwap|vwap)\b/i },
  { key: 'Order block', pattern: /\b(order block|\bob\b|breaker)\b/i },
];

const SECOND_TRADE_PATTERN = /\b(second trade|second entry|second attempt|re-?entry|re-?entered|another trade|again|revenge|one more|make it back|overtrade)\b/i;

const EXECUTION_TERMS = [
  { key: 'entry timing', pattern: /\b(entry|entered|limit|market order|confirmation|trigger)\b/i },
  { key: 'stop management', pattern: /\b(moved|move|tightened|be|breakeven|stop|sl|risk)\b/i },
  { key: 'target management', pattern: /\b(tp|target|partial|runner|exit|held|closed)\b/i },
  { key: 'near miss', pattern: /\b(missed fill|1 tick|one tick|near tp|almost tapped|almost hit)\b/i },
];

const PSYCHOLOGY_TERMS = [
  { key: 'FOMO', pattern: /\b(fomo|chased|chase|rushed|forced)\b/i },
  { key: 'revenge / second trade', pattern: SECOND_TRADE_PATTERN },
  { key: 'hesitation', pattern: /\b(hesitat|scared|nervous|afraid|doubt|freeze)\b/i },
  { key: 'discipline issue', pattern: /\b(broke rule|mistake|impulsive|tilt|impatient)\b/i },
];

const POSITIVE_TERMS = [
  { key: 'waited for confirmation', pattern: /\b(waited|patient|confirmation|confirmed|model entry|planned|clean entry)\b/i },
  { key: 'respected the plan', pattern: /\b(respected|followed|stuck to|only took|one trade|no revenge)\b/i },
  { key: 'managed risk', pattern: /\b(risk|stop|invalid|protected|partial|scaled)\b/i },
];

const MISTAKE_TERMS = [
  { key: 'early stop movement', pattern: /\b(moved|move|tightened|be|breakeven|stop|sl)\b/i },
  { key: 'chase entry', pattern: /\b(fomo|chased|chase|market order|rushed|forced)\b/i },
  { key: 'second-trade risk', pattern: SECOND_TRADE_PATTERN },
  { key: 'unclear target', pattern: /\b(ath|all time high|no target|no targets|mid trade|low quality)\b/i },
  { key: 'near-miss reaction', pattern: /\b(missed fill|1 tick|one tick|near tp|almost tapped|almost hit)\b/i },
];

const LESSON_TERMS = [
  { key: 'next time', pattern: /\b(next time|should have|need to|lesson|rule for next|remember to|avoid)\b/i },
];

const TRADE_MANAGEMENT_TERMS = [
  { key: 'held too long', pattern: /\b(held too long|gave back|round trip|didn'?t take profit)\b/i },
  { key: 'exited early', pattern: /\b(exited early|closed early|cut early|too early)\b/i },
  { key: 'good management', pattern: /\b(took partial|partial|scaled|held runner|trailed|managed well)\b/i },
];

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function unique(values = []) {
  const seen = new Set();
  const out = [];
  for (const raw of values || []) {
    const val = String(raw || '').trim();
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(val);
  }
  return out;
}

export function todayDateString(ts = Date.now()) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function normalizeRR(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  return raw.replace(/\s+/g, '').replace(/,+/g, '.').replace(/r+$/i, '');
}

export function parseNumberOrNull(value) {
  if (value === null || value === undefined) return null;
  const cleaned = String(value).replace(/[$,+\sRr%]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function parseMoney(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const num = Number(String(value ?? '').replace(/[$,+\s]/g, ''));
  return Number.isFinite(num) ? num : 0;
}

export function hasPnlValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

export function normalizeTimeInput(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const compact = raw.replace(/\s+/g, '').replace(/\./g, ':');
  const match = compact.match(/^(\d{1,2}):(\d{1,2})$/) || compact.match(/^(\d{1,2})(\d{2})$/);
  if (!match) return raw;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 23 || minutes > 59) return raw;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export function parseMinutes(value) {
  const norm = normalizeTimeInput(value);
  const m = /^(\d{2}):(\d{2})$/.exec(norm);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function normalizeOutcome(entry = {}) {
  const raw = String(entry.outcome || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (raw === 'missed' || raw === 'no trade') return raw === 'missed' ? 'Missed' : 'No Trade';
  if (hasPnlValue(entry.pnl)) {
    const pnl = parseMoney(entry.pnl);
    if (pnl > 0) return 'Win';
    if (pnl < 0) return 'Loss';
    return 'BE';
  }
  if (['be', 'breakeven', 'break even'].includes(raw)) return 'BE';
  if (raw === 'win') return 'Win';
  if (raw === 'loss') return 'Loss';
  return 'Note';
}

export function isCountableTrade(entry = {}) {
  const outcome = normalizeOutcome(entry);
  return outcome === 'Win' || outcome === 'Loss' || outcome === 'BE';
}

export function formatDuration(seconds = 0) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function formatMoney(n, { signed = false } = {}) {
  const v = Number(n) || 0;
  const abs = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v < 0) return `-$${abs}`;
  if (signed && v > 0) return `+$${abs}`;
  return `$${abs}`;
}

export function formatShortDate(dateStr, ts) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    return `${MONTHS[(m || 1) - 1]} ${d}, ${y}`;
  }
  if (ts) {
    const d = new Date(Number(ts));
    if (!Number.isNaN(d.getTime())) return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  }
  return '—';
}

export function generateTitle(entry = {}) {
  const parts = [];
  if (entry.pair) parts.push(String(entry.pair).trim());
  if (entry.direction && entry.direction !== 'No Trade') parts.push(entry.direction);
  const outcome = normalizeOutcome(entry);
  if (outcome && outcome !== 'Note') parts.push(outcome);
  const rr = normalizeRR(entry.rr);
  if (rr) parts.push(`${rr}R`);
  if (!parts.length) return 'Journal Entry';
  return parts.join(' · ');
}

/** Upgrades legacy Backframe `{ id, pair, note, at }` entries cleanly into rich journal records. */
export function normalizeEntry(raw = {}) {
  const at = Number(raw.at ?? raw.createdAt) || Date.now();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.date || ''))
    ? String(raw.date)
    : todayDateString(at);
  const pair = String(raw.pair || raw.asset || '').trim();
  const note = String(raw.note || '').trim();
  const voiceNotes = Array.isArray(raw.voiceNotes)
    ? raw.voiceNotes.filter((v) => v && v.id).map((v) => ({
      id: String(v.id),
      mime: String(v.mime || 'audio/webm'),
      durationSec: Math.max(0, Number(v.durationSec) || 0),
      name: String(v.name || 'Voice note'),
      transcript: String(v.transcript || '').trim(),
      at: Number(v.at) || at,
    }))
    : [];
  const screenshots = Array.isArray(raw.screenshots)
    ? raw.screenshots.filter((s) => s && s.id).map((s) => ({
      id: String(s.id),
      name: String(s.name || 'Chart capture'),
      type: String(s.type || 'image/jpeg'),
      caption: String(s.caption || '').trim(),
      at: Number(s.at) || at,
    }))
    : [];
  const entryTime = normalizeTimeInput(raw.entryTime || '');
  const exitTime = normalizeTimeInput(raw.exitTime || '');
  const entryMin = parseMinutes(entryTime);
  const exitMin = parseMinutes(exitTime);
  let holdMinutes = null;
  if (entryMin !== null && exitMin !== null) {
    holdMinutes = exitMin >= entryMin ? exitMin - entryMin : (1440 - entryMin) + exitMin;
  }
  const hasPnl = hasPnlValue(raw.pnl);
  const pnlNum = hasPnl ? parseMoney(raw.pnl) : null;
  const rrClean = normalizeRR(raw.rr);
  const rrNum = parseNumberOrNull(rrClean);
  const setupTags = unique(raw.setupTags || raw.tags || []);
  const mistakeTags = unique(raw.mistakeTags || []);
  const outcome = normalizeOutcome(raw);
  const reviewStatus = raw.reviewStatus === 'reviewed' ? 'reviewed' : 'draft';
  const title = String(raw.title || '').trim() || generateTitle({
    pair: pair || 'Session Note',
    direction: raw.direction,
    outcome,
    rr: rrClean,
  });

  return {
    id: String(raw.id || `j-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
    at,
    updatedAt: Number(raw.updatedAt) || at,
    date,
    title,
    pair,
    direction: DIRECTIONS.includes(raw.direction) ? raw.direction : '',
    outcome: OUTCOMES.includes(raw.outcome) ? raw.outcome : (hasPnl ? outcome : ''),
    computedOutcome: outcome,
    pnl: hasPnl ? String(raw.pnl).trim() : '',
    pnlValue: pnlNum,
    rr: rrClean,
    rrValue: rrNum,
    rating: RATINGS.includes(raw.rating) ? raw.rating : '',
    sessionTag: String(raw.sessionTag || '').trim(),
    playbook: String(raw.playbook || '').trim(),
    emotion: String(raw.emotion || '').trim(),
    followedPlanScore: Number.isFinite(Number(raw.followedPlanScore)) && Number(raw.followedPlanScore) >= 1 && Number(raw.followedPlanScore) <= 5
      ? Number(raw.followedPlanScore)
      : null,
    entryTime,
    exitTime,
    entryMinutes: entryMin,
    holdMinutes,
    setupTags,
    mistakeTags,
    note,
    transcript: String(raw.transcript || '').trim(),
    draftSections: raw.draftSections && typeof raw.draftSections === 'object' ? raw.draftSections : null,
    followUps: raw.followUps && typeof raw.followUps === 'object' ? raw.followUps : {},
    voiceNotes,
    screenshots,
    reviewStatus,
    tags: setupTags, // keeps legacy lib/db.mjs tags_json populated
  };
}

function detectTerms(text, defs) {
  const src = String(text || '');
  return unique(defs.filter((d) => d.pattern.test(src)).map((d) => d.key));
}

function relevantFragments(text, defs, limit = 2) {
  const sentences = String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  const hits = [];
  for (const s of sentences) {
    if (defs.some((d) => d.pattern.test(s))) {
      hits.push(s.replace(/[.]+$/, ''));
      if (hits.length >= limit) break;
    }
  }
  return hits;
}

export function detectSetupConfirmations(text) {
  return detectTerms(text, SETUP_TERMS);
}

export function detectTags(text) {
  const src = String(text || '');
  const tags = [];
  if (/\b(moved|move|tightened|be|breakeven|stop|sl)\b/i.test(src)) tags.push('Stop management');
  if (/\b(fomo|chased|chase|rushed|forced)\b/i.test(src)) tags.push('FOMO / chase');
  if (SECOND_TRADE_PATTERN.test(src)) tags.push('Second-trade risk');
  if (/\b(missed fill|1 tick|one tick|near tp|almost tapped|almost hit)\b/i.test(src)) tags.push('Near-miss');
  if (/\b(ath|all time high|no target|no targets|mid trade|low quality)\b/i.test(src)) tags.push('No clear target / ATH');
  if (/\b(exited early|closed early|cut early|too early)\b/i.test(src)) tags.push('Exited early');
  if (/\b(held too long|gave back|round trip|didn'?t take profit)\b/i.test(src)) tags.push('Held too long');
  return unique(tags);
}

export function applyJournalTemplate(note, templateId) {
  const tpl = JOURNAL_TEMPLATES.find((t) => t.id === templateId);
  if (!tpl) return String(note || '');
  const current = String(note || '').trim();
  return current ? `${current}\n\n${tpl.body}` : tpl.body;
}

function formatBullets(lines, fallback) {
  const cleaned = unique(lines.map((l) => String(l || '').trim().replace(/\s+/g, ' ')).filter(Boolean));
  return cleaned.length ? cleaned.map((l) => `- ${l}`).join('\n') : fallback;
}

function improveRules(tags, answers) {
  const rules = [];
  if (tags.includes('Stop management')) rules.push('Stop rule: only move to BE when structure changes, not because price feels close to TP.');
  if (tags.includes('FOMO / chase')) rules.push('Entry rule: no chase entry after the trigger is gone; either the model prints or the trade is skipped.');
  if (tags.includes('Second-trade risk')) rules.push('Frequency rule: decide before the session whether a second trade is allowed, then stop after the planned idea.');
  if (tags.includes('Near-miss')) rules.push('Cooldown rule: after a missed fill or near TP, pause before re-entering instead of reacting immediately.');
  if (tags.includes('No clear target / ATH')) rules.push('Liquidity rule: do not take no-target trades unless the draw on liquidity is explicit before entry.');
  if (tags.includes('Exited early')) rules.push('Exit rule: define partial levels before clicking buy/sell and leave the runner to invalidation or TP.');
  if (tags.includes('Held too long')) rules.push('Profit-taking rule: lock partials at opposing liquidity rather than hoping for extra extension.');
  if (answers.lesson) rules.push(`Next-time rule: ${answers.lesson}`);
  if (answers.repeat) rules.push(`Repeat rule: ${answers.repeat}`);
  return rules;
}

/** Synthesizes a structured 7-section trading review from the raw note + voice transcript + follow-ups. */
export function buildJournalDraft(rawEntry = {}, answers = {}) {
  const entry = normalizeEntry(rawEntry);
  const voiceText = (entry.voiceNotes || []).map((v) => v.transcript).filter(Boolean).join('\n');
  const combined = [entry.note, entry.transcript, voiceText].filter(Boolean).join('\n\n').trim();
  const rr = normalizeRR(entry.rr);
  const tags = detectTags(combined);
  const setupConfirmations = detectSetupConfirmations(combined);
  const executionClues = detectTerms(combined, EXECUTION_TERMS);
  const managementClues = detectTerms(combined, TRADE_MANAGEMENT_TERMS);
  const psychologyClues = detectTerms(combined, PSYCHOLOGY_TERMS);
  const positiveClues = detectTerms(combined, POSITIVE_TERMS);
  const mistakeClues = detectTerms(combined, MISTAKE_TERMS);
  const lessonFragments = relevantFragments(combined, LESSON_TERMS, 3);
  const setupFragments = relevantFragments(combined, SETUP_TERMS, 2);
  const execFragments = relevantFragments(combined, EXECUTION_TERMS, 2);
  const psychFragments = relevantFragments(combined, PSYCHOLOGY_TERMS, 2);
  const posFragments = relevantFragments(combined, POSITIVE_TERMS, 2);

  const summary = [
    `${entry.pair || 'Trade'} ${entry.direction || 'Note'} on ${entry.date}: ${entry.computedOutcome}. RR: ${rr || 'n/a'}. P&L: ${entry.pnl || 'n/a'}. Rating: ${entry.rating || 'n/a'}.`,
    setupConfirmations.length ? `Setup evidence captured: ${setupConfirmations.join(', ')}.` : '',
    tags.length ? `Primary review focus: ${tags.join(', ')}.` : '',
    entry.voiceNotes.length ? `Voice memos attached: ${entry.voiceNotes.length}.` : '',
  ].filter(Boolean).join('\n');

  const setup = formatBullets([
    setupConfirmations.length ? `Confirmed in note: ${setupConfirmations.join(', ')}.` : '',
    setupFragments.length ? `Setup context: ${setupFragments.join(' / ')}.` : '',
    entry.setupTags.length ? `Tagged setups: ${entry.setupTags.join(', ')}.` : '',
  ], 'Main confirmations were not specified.');

  const execution = formatBullets([
    execFragments.length ? `Execution notes: ${execFragments.join(' / ')}.` : '',
    executionClues.length ? `Execution themes: ${executionClues.join(', ')}.` : '',
    managementClues.length ? `Management read: ${managementClues.join(', ')}.` : '',
    answers.stopReason ? `Stop answer: ${answers.stopReason}` : '',
    answers.management ? `Management answer: ${answers.management}` : '',
  ], 'Execution detail was not specified beyond the raw note.');

  const psychology = formatBullets([
    entry.emotion ? `Reported emotion: ${entry.emotion}.` : '',
    tags.length ? `Pressure points: ${tags.join(', ')}.` : '',
    psychFragments.length ? `Moment to review: ${psychFragments.join(' / ')}.` : '',
    psychologyClues.length ? `Behavior pattern: ${psychologyClues.join(', ')}.` : '',
  ], 'No specific psychology pattern was stated.');

  const worked = formatBullets([
    setupConfirmations.length ? `Documented setup evidence: ${setupConfirmations.join(', ')}.` : '',
    positiveClues.length ? `Process signals: ${positiveClues.join(', ')}.` : '',
    posFragments.length ? `Positive note: ${posFragments.join(' / ')}.` : '',
    ['A+', 'A', 'B+'].includes(entry.rating) ? `Rated ${entry.rating} — preserve the conditions that produced this setup.` : '',
    answers.repeat ? `Repeat this: ${answers.repeat}` : '',
  ], 'Identify at least one process win to repeat.');

  const improve = formatBullets([
    mistakeClues.length ? `Detected issue pattern: ${mistakeClues.join(', ')}.` : '',
    entry.mistakeTags.length ? `Mistakes tagged: ${entry.mistakeTags.join(', ')}.` : '',
    lessonFragments.length ? `Lesson from note: ${lessonFragments.join(' / ')}.` : '',
    ...improveRules(tags, answers),
  ], 'No recurring mistake pattern detected.');

  return {
    title: generateTitle(entry),
    detectedSetupTags: setupConfirmations,
    detectedMistakeTags: tags,
    sections: {
      'Trade Summary': summary,
      Setup: setup,
      Execution: execution,
      Psychology: psychology,
      'What Worked': worked,
      'What To Improve': improve,
      'Raw Note & Transcript': combined || 'No written note or transcript provided.',
    },
  };
}

export function validateJournalEntry(entry = {}) {
  const errors = [];
  const hasNote = Boolean(String(entry.note || '').trim());
  const hasVoice = Array.isArray(entry.voiceNotes) && entry.voiceNotes.length > 0;
  const hasShots = Array.isArray(entry.screenshots) && entry.screenshots.length > 0;
  if (!String(entry.pair || '').trim()) errors.push('Add a pair, symbol, or session label.');
  if (!hasNote && !hasVoice && !hasShots) errors.push('Write a note, record a voice memo, or attach a screenshot.');
  return errors;
}

function avg(arr) {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

function streakSummary(trades) {
  let winCur = 0;
  let lossCur = 0;
  let longestWin = 0;
  let longestLoss = 0;
  for (const t of trades) {
    if (t.computedOutcome === 'Win') {
      winCur += 1;
      lossCur = 0;
      if (winCur > longestWin) longestWin = winCur;
    } else if (t.computedOutcome === 'Loss') {
      lossCur += 1;
      winCur = 0;
      if (lossCur > longestLoss) longestLoss = lossCur;
    } else {
      winCur = 0;
      lossCur = 0;
    }
  }
  const last = trades[trades.length - 1];
  let current = 0;
  if (last && (last.computedOutcome === 'Win' || last.computedOutcome === 'Loss')) {
    const kind = last.computedOutcome;
    for (let i = trades.length - 1; i >= 0; i -= 1) {
      if (trades[i].computedOutcome === kind) current += kind === 'Win' ? 1 : -1;
      else break;
    }
  }
  return { current, longestWin, longestLoss };
}

/** Computes MandoTrade-style performance, drawdown, equity curve, and daily P&L stats. */
export function computeJournalStats(rawEntries = []) {
  const entries = (rawEntries || []).map(normalizeEntry);
  const countable = entries
    .filter(isCountableTrade)
    .sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at);

  const wins = countable.filter((t) => t.computedOutcome === 'Win');
  const losses = countable.filter((t) => t.computedOutcome === 'Loss');
  const breakeven = countable.filter((t) => t.computedOutcome === 'BE');
  const decided = wins.length + losses.length;

  const pnlVals = countable.map((t) => t.pnlValue ?? 0);
  const netPnl = pnlVals.reduce((s, v) => s + v, 0);
  const grossProfit = wins.reduce((s, t) => s + Math.max(0, t.pnlValue ?? 0), 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + Math.min(0, t.pnlValue ?? 0), 0));
  const avgWin = avg(wins.map((t) => t.pnlValue).filter((v) => v !== null && v > 0));
  const avgLoss = avg(losses.map((t) => t.pnlValue).filter((v) => v !== null && v < 0));
  const rrValues = countable.map((t) => t.rrValue).filter((v) => v !== null);

  let running = 0;
  let peak = 0;
  let maxDrawdown = 0;
  const equity = [];
  const byDay = new Map();

  for (const t of countable) {
    const delta = t.pnlValue ?? 0;
    running += delta;
    if (running > peak) peak = running;
    const dd = peak - running;
    if (dd > maxDrawdown) maxDrawdown = dd;
    equity.push({ id: t.id, date: t.date, title: t.title, delta, equity: running, drawdown: dd });
    const d = byDay.get(t.date) || { date: t.date, netPnl: 0, trades: 0, wins: 0, losses: 0, be: 0 };
    d.netPnl += delta;
    d.trades += 1;
    if (t.computedOutcome === 'Win') d.wins += 1;
    else if (t.computedOutcome === 'Loss') d.losses += 1;
    else d.be += 1;
    byDay.set(t.date, d);
  }

  const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  const sortedDays = [...days].sort((a, b) => a.netPnl - b.netPnl);
  const streaks = streakSummary(countable);
  const holdVals = countable.map((t) => t.holdMinutes).filter((m) => Number.isFinite(m));
  const voiceCount = entries.filter((e) => e.voiceNotes.length > 0).length;
  const shotCount = entries.filter((e) => e.screenshots.length > 0).length;
  const reviewedCount = entries.filter((e) => e.reviewStatus === 'reviewed').length;

  return {
    totalEntries: entries.length,
    totalTrades: countable.length,
    wins: wins.length,
    losses: losses.length,
    breakeven: breakeven.length,
    decidedTrades: decided,
    netPnl,
    grossProfit,
    grossLoss,
    winRate: decided ? (wins.length / decided) * 100 : 0,
    expectancy: countable.length ? netPnl / countable.length : 0,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
    payoffRatio: Math.abs(avgLoss) > 0 ? avgWin / Math.abs(avgLoss) : avgWin > 0 ? Infinity : 0,
    avgRR: avg(rrValues),
    avgWin,
    avgLoss,
    maxDrawdown,
    currentStreak: streaks.current,
    longestWinStreak: streaks.longestWin,
    longestLossStreak: streaks.longestLoss,
    averageHoldMinutes: avg(holdVals),
    bestDay: sortedDays.at(-1) || null,
    worstDay: sortedDays[0] || null,
    tradingDays: days.length,
    profitableDays: days.filter((d) => d.netPnl > 0).length,
    losingDays: days.filter((d) => d.netPnl < 0).length,
    byDay: Object.fromEntries(byDay.entries()),
    equity,
    voiceCount,
    shotCount,
    reviewedCount,
  };
}

function groupValuesFor(entry, key) {
  if (key === 'setupTag') return entry.setupTags.length ? entry.setupTags : ['Untagged'];
  if (key === 'mistakeTag') return entry.mistakeTags.length ? entry.mistakeTags : ['No mistake tagged'];
  if (key === 'weekday') {
    const [y, m, d] = entry.date.split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, d || 1);
    return [WEEKDAYS[dt.getDay()]];
  }
  const val = String(entry[key] || '').trim();
  return [val || 'Unspecified'];
}

export function groupBreakdown(rawEntries = [], key = 'setupTag') {
  const entries = (rawEntries || []).map(normalizeEntry).filter(isCountableTrade);
  const groups = new Map();
  for (const e of entries) {
    for (const label of groupValuesFor(e, key)) {
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(e);
    }
  }
  return [...groups.entries()]
    .map(([label, items]) => ({ label, trades: items.length, stats: computeJournalStats(items) }))
    .sort((a, b) => b.stats.netPnl - a.stats.netPnl || b.trades - a.trades);
}

export function computeDataQuality(rawEntries = []) {
  const entries = (rawEntries || []).map(normalizeEntry);
  const total = entries.length;
  const pctOf = (pred) => (total ? (entries.filter(pred).length / total) * 100 : 0);
  const cnt = (pred) => entries.filter(pred).length;
  return [
    { label: 'Chart Screenshots', pct: pctOf((e) => e.screenshots.length > 0), detail: `${cnt((e) => e.screenshots.length > 0)}/${total} entries` },
    { label: 'Voice Notes', pct: pctOf((e) => e.voiceNotes.length > 0), detail: `${cnt((e) => e.voiceNotes.length > 0)}/${total} entries` },
    { label: 'Setup Tags', pct: pctOf((e) => e.setupTags.length > 0), detail: `${cnt((e) => e.setupTags.length > 0)}/${total} entries` },
    { label: 'Written Notes', pct: pctOf((e) => Boolean(e.note || e.transcript)), detail: `${cnt((e) => Boolean(e.note || e.transcript))}/${total} entries` },
    { label: 'Reviewed', pct: pctOf((e) => e.reviewStatus === 'reviewed'), detail: `${cnt((e) => e.reviewStatus === 'reviewed')}/${total} entries` },
  ];
}

export function filterJournalEntries(rawEntries = [], filters = {}) {
  const q = String(filters.search || '').trim().toLowerCase();
  const outcome = String(filters.outcome || 'all');
  const direction = String(filters.direction || 'all');
  const session = String(filters.session || 'all');
  const media = String(filters.media || 'all');
  const dateFilter = String(filters.date || '');
  const sort = String(filters.sort || 'newest');

  const out = (rawEntries || []).map(normalizeEntry).filter((e) => {
    if (dateFilter && e.date !== dateFilter) return false;
    if (outcome !== 'all' && e.computedOutcome !== outcome) return false;
    if (direction !== 'all' && e.direction !== direction) return false;
    if (session !== 'all' && e.sessionTag !== session) return false;
    if (media === 'voice' && e.voiceNotes.length === 0) return false;
    if (media === 'shots' && e.screenshots.length === 0) return false;
    if (media === 'unreviewed' && e.reviewStatus === 'reviewed') return false;
    if (q) {
      const hay = [
        e.title, e.pair, e.note, e.transcript, e.emotion, e.playbook, e.sessionTag, e.rating,
        e.setupTags.join(' '), e.mistakeTags.join(' '),
        e.voiceNotes.map((v) => v.transcript).join(' '),
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  out.sort((a, b) => {
    if (sort === 'oldest') return a.date.localeCompare(b.date) || a.at - b.at;
    if (sort === 'pnl-desc') return (b.pnlValue ?? -Infinity) - (a.pnlValue ?? -Infinity);
    if (sort === 'pnl-asc') return (a.pnlValue ?? Infinity) - (b.pnlValue ?? Infinity);
    if (sort === 'rr-desc') return (b.rrValue ?? -Infinity) - (a.rrValue ?? -Infinity);
    return b.date.localeCompare(a.date) || b.at - a.at;
  });
  return out;
}

/** Idempotent ID-based merge so importing the same backup twice never creates duplicates. */
export function mergeJournalBackup(existing = [], incoming = []) {
  const map = new Map();
  for (const item of existing || []) {
    if (item && item.id) map.set(String(item.id), item);
  }
  let added = 0;
  let updated = 0;
  for (const item of incoming || []) {
    if (!item || !item.id) continue;
    const key = String(item.id);
    if (map.has(key)) updated += 1;
    else added += 1;
    map.set(key, item);
  }
  const merged = [...map.values()].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
  return { merged, added, updated };
}

/** Builds monthly calendar cells (Mon-Sun or Sun-Sat) with daily P&L summaries. */
export function buildCalendarMonth(year, monthIndex, byDay = {}) {
  const first = new Date(year, monthIndex, 1);
  const startOffset = first.getDay(); // 0 = Sun
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const cells = [];
  const p = (n) => String(n).padStart(2, '0');
  for (let i = 0; i < startOffset; i += 1) cells.push(null);
  for (let day = 1; day <= daysInMonth; day += 1) {
    const key = `${year}-${p(monthIndex + 1)}-${p(day)}`;
    const stat = byDay[key] || null;
    cells.push({ day, date: key, stat });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

export function monthLabel(year, monthIndex) {
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${names[monthIndex]} ${year}`;
}
