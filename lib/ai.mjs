// Server-side AI service for TradeReplay Pro Analytics Improvement Coach.
// Reads coaching instructions from AGENT.md in the repository root and talks to
// OpenRouter's openrouter/free router. Credentials are server-only.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENT_MD_PATH = path.join(ROOT, 'AGENT.md');

const DEFAULTS = {
  baseUrl: 'https://openrouter.ai/api',
  provider: 'openrouter',
  model: 'openrouter/free',
  timeoutMs: 120000,
  maxContextChars: 120000,
  maxMessages: 30,
  maxMessageChars: 8000,
};

const TEXT_ROLES = new Set(['user', 'assistant']);
const TINY_MODEL_RE = /:(135m|270m|360m|0\.5b)\b/i;
const META_REFUSAL_RE = /please provide|provide (the )?(json|analytics|data)|ready to analyze|okay,?\s*i['’]?m ready|will not repeat instructions|analytics context/i;
const TICKER_MENTION_RE = /\b(?:EURUSD|GBPUSD|USDJPY|USDCHF|USDCAD|AUDUSD|NZDUSD|EURGBP|EURJPY|GBPJPY|XAUUSD|XAGUSD|US30|NAS100|SPX500|BTCUSDT|ETHUSDT|SOLUSDT)\b/g;

const FALLBACK_PROMPT = `You are the Trading Performance Coach inside TradeReplay Pro.
Answer the trader's question directly using ONLY the provided Trader Statistics and Observations.
Format replies with:
- **What is working**
- **What needs attention**
- **What to fix first**`;

function loadAgentPrompt() {
  try {
    const md = readFileSync(AGENT_MD_PATH, 'utf8').trim();
    if (md) return md;
  } catch { /* fallback */ }
  return FALLBACK_PROMPT;
}

export class AIError extends Error {
  constructor(status, code, message, detail = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

const hostOf = (url) => {
  try { return new URL(url).host; } catch { return 'invalid'; }
};

const cleanText = (s, max) => String(s ?? '').slice(0, max);

const fmtSignedMoney = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '$0.00';
  return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
};

const fmtAbsMoney = (v) => {
  const n = Number(v);
  return `$${Math.abs(Number.isFinite(n) ? n : 0).toFixed(2)}`;
};

const fmtNum = (v, digits = 2) => {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(digits) : 'N/A';
};

function fmtBucket(row) {
  if (!row || !row.label) return null;
  const trades = Number(row.trades ?? row.total) || 0;
  const wr = row.winRatePct ?? row.winRate ?? row.pct;
  const wrText = wr == null ? '—' : `${Number(wr).toFixed(1)}% WR`;
  return `${row.label} (${trades} trade${trades === 1 ? '' : 's'}, ${wrText}, ${fmtSignedMoney(row.pnl)})`;
}

function deriveObservations(context) {
  const s = context?.summary || {};
  const total = Number(s.totalTrades) || 0;
  const losses = Number(s.losses) || 0;
  const avgWin = Number(s.avgWin) || 0;
  const avgLoss = Number(s.avgLoss) || 0;
  const recent = Array.isArray(context?.recentTrades) ? context.recentTrades : [];
  const obs = [];

  if (total === 0) {
    obs.push('No closed trades recorded yet in the selected analytics scope.');
    return obs;
  }
  if (total < 10) {
    obs.push(`Small sample size: only ${total} closed trade${total === 1 ? '' : 's'} recorded (under 10 trades — too early to confirm a statistical edge).`);
  }
  if (losses === 0) {
    obs.push('0 losing trades recorded so far, so profit factor is N/A and max drawdown is 0.00%.');
  } else if (avgLoss > avgWin && avgWin > 0) {
    obs.push(`Average loss (${fmtAbsMoney(avgLoss)}) is larger than average win (${fmtAbsMoney(avgWin)}), reducing expectancy.`);
  }
  if (context?.worstSession && Number(context.worstSession.pnl) < 0) {
    obs.push(`Losing session: ${fmtBucket(context.worstSession)}.`);
  }
  if (context?.worstSymbol && Number(context.worstSymbol.pnl) < 0) {
    obs.push(`Losing symbol: ${fmtBucket(context.worstSymbol)}.`);
  }
  const missingRisk = recent.filter((t) => t && t.hasInitialStop === false && t.r == null && t.sl == null).length;
  if (recent.length && missingRisk > 0) {
    obs.push(`Initial stop-loss / risk is missing on ${missingRisk} of ${recent.length} recent trade${recent.length === 1 ? '' : 's'}, so R-multiples cannot be measured.`);
  }
  if (context?.strategy?.name) {
    obs.push(`Active strategy: ${context.strategy.name}${context.strategy.rules ? ` (Rules: ${cleanText(context.strategy.rules, 240)})` : ''}.`);
  }
  return obs;
}

function formatAnalyticsSnapshot(context, maxChars) {
  if (context == null) return '';
  let rawJson = '{}';
  try { rawJson = JSON.stringify(context); } catch { rawJson = '{}'; }
  if (rawJson.length > maxChars) throw new AIError(413, 'context_too_large', 'Analytics context is too large.');

  const s = context.summary || {};
  const total = Number(s.totalTrades) || 0;
  const pf = s.profitFactor == null ? 'N/A (no losses)' : fmtNum(s.profitFactor, 2);
  const wr = s.winRatePct == null ? 'N/A' : `${fmtNum(s.winRatePct, 1)}%`;
  const lines = [
    `Trader Statistics (${context.scope || 'Selected analytics scope'}):`,
    `- Closed trades: ${total} | Win rate: ${wr} | Profit factor: ${pf} | Net P&L: ${fmtSignedMoney(s.netPnl)} | Expectancy: ${fmtSignedMoney(s.expectancy)}/trade | Max DD: -${fmtNum(s.maxDrawdownPct, 2)}%`,
    `- Avg win: ${fmtAbsMoney(s.avgWin)} | Avg loss: ${fmtAbsMoney(s.avgLoss)} | Avg R: ${s.avgR == null ? 'not recorded' : `${fmtNum(s.avgR, 2)}R`}`,
  ];
  if (context.bestSymbol) lines.push(`- Best symbol: ${fmtBucket(context.bestSymbol)}`);
  if (context.worstSymbol) lines.push(`- Worst symbol: ${fmtBucket(context.worstSymbol)}`);
  if (context.bestSession) lines.push(`- Best session: ${fmtBucket(context.bestSession)}`);
  if (context.worstSession) lines.push(`- Worst session: ${fmtBucket(context.worstSession)}`);

  const recent = Array.isArray(context.recentTrades) ? context.recentTrades.slice(-8) : [];
  if (recent.length) {
    const items = recent.map((t, i) => {
      const rPart = t.r == null ? 'R n/a' : `${t.r}R`;
      const sessPart = t.session ? ` · ${t.session}` : '';
      return `${i + 1}) ${t.symbol} ${String(t.side || '').toUpperCase()} ${fmtSignedMoney(t.pnl)} (${rPart}${sessPart})`;
    });
    lines.push(`- Recent trades: ${items.join('; ')}`);
  }

  const obs = deriveObservations(context);
  if (obs.length) {
    lines.push('Observations:');
    for (const o of obs) lines.push(`- ${o}`);
  }
  return lines.join('\n');
}

function sanitizeHistory(rawMessages) {
  const cleaned = [];
  for (const m of rawMessages) {
    if (!m || !TEXT_ROLES.has(m.role) || typeof m.content !== 'string' || !m.content.trim()) continue;
    if (m.role === 'assistant' && META_REFUSAL_RE.test(m.content)) {
      if (cleaned.length && cleaned[cleaned.length - 1].role === 'user') cleaned.pop();
      continue;
    }
    cleaned.push({ role: m.role, content: cleanText(m.content, DEFAULTS.maxMessageChars) });
  }
  return cleaned;
}

function replyHasUnverifiedTicker(reply, context) {
  if (!context) return false;
  const ctxText = JSON.stringify(context).toUpperCase();
  const found = String(reply || '').toUpperCase().match(TICKER_MENTION_RE) || [];
  return found.some((sym) => !ctxText.includes(sym));
}

function isBrokenReply(reply, context) {
  if (!reply || !reply.trim()) return true;
  if (META_REFUSAL_RE.test(reply)) return true;
  if (replyHasUnverifiedTicker(reply, context)) return true;

  const lines = reply.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 2) {
    const bodies = lines.map((l) => l.replace(/^[-*]\s*\*\*[^*]+:?\*\*:?\s*/i, '').trim().toLowerCase()).filter(Boolean);
    if (bodies.length >= 2 && new Set(bodies).size < bodies.length) return true;
  }

  const s = context?.summary || {};
  const total = Number(s.totalTrades) || 0;
  const losses = s.losses != null ? Number(s.losses) : (Number(s.avgLoss) > 0 ? 1 : 0);
  if (total > 0 && losses === 0 && /loss(?:es)?\s+of|biggest loss|losing trade|your losses|experiencing.*loss/i.test(reply)) return true;
  if (Number(s.netPnl) > 0 && /underperforming|negative net|not making(?: enough)? profit/i.test(reply)) return true;
  if (context?.worstSession && Number(context.worstSession.pnl) < 0) {
    const label = context.worstSession.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`what is working[^\\n]*\\b${label}\\b`, 'i').test(reply)) return true;
  }
  if (context?.worstSymbol && Number(context.worstSymbol.pnl) < 0) {
    const label = context.worstSymbol.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`what is working[^\\n]*\\b${label}\\b`, 'i').test(reply)) return true;
  }
  if (total > 0 && !/[\d$%]/.test(reply)) return true;
  return false;
}

function buildGroundedReply(context, question = '') {
  if (!context) {
    return 'Open an Analytics scope with closed trades and ask again to get feedback on your stats.';
  }
  const s = context.summary || {};
  const total = Number(s.totalTrades) || 0;
  const wr = s.winRatePct == null ? '—' : `${fmtNum(s.winRatePct, 1)}%`;
  const pf = s.profitFactor == null ? '— (0 losses)' : fmtNum(s.profitFactor, 2);
  const net = fmtSignedMoney(s.netPnl);
  const dd = `${fmtNum(s.maxDrawdownPct, 2)}%`;
  const losses = s.losses != null ? Number(s.losses) : (Number(s.avgLoss) > 0 ? 1 : 0);
  const recent = Array.isArray(context.recentTrades) ? context.recentTrades : [];
  const missingRisk = recent.filter((t) => t && t.hasInitialStop === false && t.r == null && t.sl == null).length;
  const q = String(question || '').toLowerCase();

  if (total === 0) {
    return [
      `- **What is working:** Scope **${context.scope || 'Selected analytics scope'}** is ready, with 0 closed trades so far.`,
      '- **What needs attention:** There is no closed-trade data yet to measure win rate, drawdown, or session edge.',
      '- **What to fix first:** Open a chart in Replay, place trades with a defined Stop Loss and Take Profit, and close at least 10 trades before reviewing metrics.',
    ].join('\n');
  }

  const bestSym = context.bestSymbol ? fmtBucket(context.bestSymbol) : (recent[0]?.symbol || 'your traded symbol');
  const bestSess = context.bestSession ? fmtBucket(context.bestSession) : null;
  const worstSym = context.worstSymbol && Number(context.worstSymbol.pnl) < 0 ? fmtBucket(context.worstSymbol) : null;
  const worstSess = context.worstSession && Number(context.worstSession.pnl) < 0 ? fmtBucket(context.worstSession) : null;

  if (/loss|drawdown/.test(q)) {
    const lossLine = losses === 0
      ? `You have **0 losing trades** and **-${dd} max drawdown** across ${total} trade${total === 1 ? '' : 's'} (Net ${net}), so no losses have occurred yet.`
      : `Average loss is **${fmtAbsMoney(s.avgLoss)}** vs average win **${fmtAbsMoney(s.avgWin)}**, with **-${dd} max drawdown**${worstSym ? ` (weakest symbol: ${worstSym})` : ''}${worstSess ? ` and weakest session ${worstSess}` : ''}.`;
    const riskLine = missingRisk > 0
      ? `Initial stop-loss / risk was not recorded on ${missingRisk} of ${recent.length} recent trade${recent.length === 1 ? '' : 's'}, leaving drawdown unprotected.`
      : `Keep capping risk per trade (${s.avgR != null ? `current Avg R: ${fmtNum(s.avgR, 2)}R` : 'define initial stop before entry'}).`;
    return [
      `- **What is working:** Net P&L is **${net}** (${total} trade${total === 1 ? '' : 's'}, ${wr} WR, PF ${pf}).`,
      `- **What needs attention:** ${lossLine}`,
      `- **What to fix first:** ${riskLine}${total < 10 ? ` Log at least ${10 - total} more trade${10 - total === 1 ? '' : 's'} with fixed stops to test real drawdown behavior.` : ''}`,
    ].join('\n');
  }

  if (/session|symbol|stop trading|focus on/.test(q)) {
    const focusParts = [bestSym ? `Symbol: **${bestSym}**` : null, bestSess ? `Session: **${bestSess}**` : null].filter(Boolean);
    const stopParts = [worstSym ? `Symbol: **${worstSym}**` : null, worstSess ? `Session: **${worstSess}**` : null].filter(Boolean);
    const stopTarget = worstSym ? `**${worstSym}**` : (worstSess ? `**${worstSess}**` : null);
    const focusTarget = context.bestSymbol ? `**${bestSym}**` : (bestSess ? `**${bestSess}**` : 'your profitable setup');
    return [
      `- **What is working:** Top performer so far — ${focusParts.join(' · ') || `${total} trade(s), Net ${net}`}.`,
      `- **What needs attention:** ${stopParts.length ? `Underperforming area: ${stopParts.join(' · ')}.` : `No losing symbol or session yet (${losses} losses),`}${total < 10 ? ` and ${total} trade${total === 1 ? ' is' : 's are'} under 10 trades — too small to drop or favor a session confidently.` : ''}`,
      `- **What to fix first:** ${stopTarget ? `Pause or halve size on ${stopTarget} and concentrate on ${focusTarget}.` : `Keep testing ${bestSym} across consistent sessions until you reach 10–20 trades with recorded SL/TP.`}`,
    ].join('\n');
  }

  if (/plan|step|next\s+\d+/.test(q)) {
    const remaining = Math.max(10 - total, 10);
    const planSteps = [
      `1) **Risk & stops:** ${missingRisk > 0 || s.avgR == null ? 'Set a fixed initial Stop Loss on every entry so R-multiples and risk % are tracked accurately' : `Keep risk fixed per trade (current Avg R: ${fmtNum(s.avgR, 2)}R)`}`,
      `2) **Focus & filtering:** ${worstSym || worstSess ? `Avoid ${worstSym || worstSess} and stick to ${bestSym}${bestSess ? ` during ${bestSess}` : ''}` : `Trade ${bestSym}${bestSess ? ` in ${bestSess}` : ''} under one repeatable setup`}`,
      `3) **Sample target:** Log the next **${remaining} backtest trades** (${total} completed so far, Net ${net}) before evaluating win rate (${wr}) or profit factor (${pf})`,
    ];
    return [
      `- **What is working:** Baseline is **${net}** across **${total} trade${total === 1 ? '' : 's'}** (${wr} WR, -${dd} max DD).`,
      `- **What needs attention:** ${total < 10 ? `Sample size is under 10 trades (${total}),` : `PF is ${pf} with avg win ${fmtAbsMoney(s.avgWin)} vs avg loss ${fmtAbsMoney(s.avgLoss)},`}${missingRisk > 0 ? ` and ${missingRisk}/${recent.length} recent trades lack an initial stop-loss.` : ' keep rules consistent across the next batch.'}`,
      `- **What to fix first:**\n  ${planSteps.join('\n  ')}`,
    ].join('\n');
  }

  const working = `- **What is working:** ${total} trade${total === 1 ? '' : 's'} with **${wr} win rate**, **PF ${pf}**, **${net} net P&L**, and **-${dd} max drawdown**${bestSym ? ` — best symbol ${bestSym}${bestSess ? `; best session ${bestSess}` : ''}` : ''}.`;
  const attentionParts = [];
  if (total < 10) attentionParts.push(`Sample size is only **${total} trade${total === 1 ? '' : 's'}** (under 10 trades)`);
  if (missingRisk > 0) attentionParts.push(`Initial stop-loss/risk is missing on **${missingRisk}/${recent.length}** recent trades (Avg R is unavailable)`);
  if (losses > 0 && Number(s.avgLoss) > Number(s.avgWin)) attentionParts.push(`Average loss (${fmtAbsMoney(s.avgLoss)}) exceeds average win (${fmtAbsMoney(s.avgWin)})`);
  if (worstSym) attentionParts.push(`Worst symbol is ${worstSym}`);
  if (worstSess) attentionParts.push(`Worst session is ${worstSess}`);
  const attention = `- **What needs attention:** ${attentionParts.length ? `${attentionParts.join('; ')}.` : 'Keep monitoring risk-adjusted expectancy and consistency across sessions.'}`;

  const steps = [];
  if (missingRisk > 0 || s.avgR == null) steps.push('Set an initial Stop Loss on every Replay trade so R-multiples and risk are tracked');
  if (total < 10) steps.push(`Complete at least ${10 - total} more trades (aim for 10–20 total) under the same rules before judging edge`);
  if (losses > 0 && Number(s.avgLoss) > Number(s.avgWin)) steps.push(`Keep losses smaller than average win (${fmtAbsMoney(s.avgWin)}) with strict stop placement`);
  if (worstSym || worstSess) steps.push(`Review or pause ${worstSym || worstSess} while focusing on ${bestSym}`);
  if (steps.length < 2) steps.push('Review entry/exit tags and keep risk per trade consistent');

  return [working, attention, `- **What to fix first:** ${steps.slice(0, 3).map((x, i) => `${i + 1}) ${x}`).join('; ')}.`].join('\n');
}

export class AIService {
  constructor(env = process.env) {
    this.baseUrl = DEFAULTS.baseUrl;
    this.providerPref = DEFAULTS.provider;
    this.model = DEFAULTS.model;
    this.apiKey = cleanText(env.OPENROUTER_API_KEY || '', 400).trim();
    this.timeoutMs = Math.max(1000, Math.min(600000, Number(env.TRADEREPLAY_AI_TIMEOUT_MS) || DEFAULTS.timeoutMs));
    this._status = null;
    this._statusAt = 0;
    this._statusPromise = null;
    this._busy = new Set();
  }

  async _fetch(reqPath, { method = 'GET', body, timeout = 4000 } = {}) {
    if (!this.baseUrl) throw new AIError(503, 'ai_disabled', 'AI URL is disabled.');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(`${this.baseUrl}${reqPath}`, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
      return { res, text, json };
    } finally {
      clearTimeout(timer);
    }
  }

  async _discover() {
    if (!this.baseUrl) {
      return { ok: false, provider: null, host: 'disabled', model: this.model, models: [], modelPresent: false, error: 'TRADEREPLAY_AI_URL is empty.' };
    }
    if (this.providerPref === 'openrouter') {
      const ready = !!this.apiKey;
      return {
        ok: ready, provider: 'openrouter', host: hostOf(this.baseUrl), model: this.model,
        models: [this.model], modelPresent: ready,
        error: ready ? null : 'Set OPENROUTER_API_KEY on the Backframe server to enable AI Coach.',
      };
    }
    const failures = [];
    const tryOllama = async () => {
      const { res, json } = await this._fetch('/api/tags', { timeout: 3000 });
      if (!res.ok || !json) throw new Error(`Ollama returned ${res.status}`);
      return { provider: 'ollama', models: (json.models || []).map((m) => String(m.name || m.model || '')).filter(Boolean) };
    };
    const tryOpenAI = async () => {
      const { res, json } = await this._fetch('/v1/models', { timeout: 3000 });
      if (!res.ok || !json) throw new Error(`/v1/models returned ${res.status}`);
      return { provider: 'openai', models: (json.data || []).map((m) => String(m.id || '')).filter(Boolean) };
    };

    let found = null;
    if (this.providerPref === 'ollama') found = await tryOllama().catch((e) => { failures.push(e.message); return null; });
    else if (this.providerPref === 'openai') found = await tryOpenAI().catch((e) => { failures.push(e.message); return null; });
    else {
      found = await tryOllama().catch((e) => { failures.push(e.message); return null; });
      if (!found) found = await tryOpenAI().catch((e) => { failures.push(e.message); return null; });
    }

    if (!found) {
      return {
        ok: false, provider: null, host: hostOf(this.baseUrl), model: this.model,
        models: [], modelPresent: false,
        error: 'Local AI server is offline. Run `ollama serve`.', detail: failures[0] || null,
      };
    }

    let model = this.model;
    const present = (id) => found.models.some((m) => m === id || m.startsWith(`${id}:`));
    if (!present(model) && found.models.length) {
      model = found.models.find((m) => /gemma/i.test(m)) || found.models[0];
    }
    const modelPresent = present(model);
    return {
      ok: modelPresent,
      provider: found.provider,
      host: hostOf(this.baseUrl),
      model,
      models: found.models.slice(0, 30),
      modelPresent,
      error: modelPresent ? null : `Model "${model}" is not pulled. Run: ollama pull ${model}`,
    };
  }

  async status({ force = false } = {}) {
    if (!force && this._status && Date.now() - this._statusAt < 8000) return this._status;
    if (this._statusPromise) return this._statusPromise;
    this._statusPromise = this._discover()
      .then((s) => { this._status = s; this._statusAt = Date.now(); return s; })
      .catch((e) => {
        const s = { ok: false, provider: null, host: hostOf(this.baseUrl), model: this.model, models: [], modelPresent: false, error: e.message };
        this._status = s; this._statusAt = Date.now(); return s;
      })
      .finally(() => { this._statusPromise = null; });
    return this._statusPromise;
  }

  async chat(userKey, body = {}) {
    const key = String(userKey || 'local');
    if (this._busy.has(key)) throw new AIError(429, 'busy', 'The previous AI request is still running.');
    this._busy.add(key);
    try {
      const st = await this.status();
      if (!st.ok) throw new AIError(503, 'model_offline', st.error || 'The AI model is offline.');
      if (!Array.isArray(body.messages) || !body.messages.length) {
        throw new AIError(400, 'bad_messages', 'A message is required.');
      }
      const messages = sanitizeHistory(body.messages.slice(-DEFAULTS.maxMessages));
      if (!messages.length) throw new AIError(400, 'bad_messages', 'A message is required.');

      const context = body.context ?? null;
      const snapshot = formatAnalyticsSnapshot(context, DEFAULTS.maxContextChars);
      const lastIdx = messages.length - 1;
      const lastQuestion = messages[lastIdx].content;
      const isTiny = TINY_MODEL_RE.test(st.model);

      // Attach readable trading stats directly to the user turn so small local models never wait for JSON.
      const userPrompt = snapshot
        ? `${snapshot}\n\nQuestion: ${lastQuestion}\nAnswer using "- **What is working:**", "- **What needs attention:**", and "- **What to fix first:**" citing only the numbers above.`
        : lastQuestion;

      const payloadMessages = isTiny
        ? [{ role: 'user', content: `${loadAgentPrompt()}\n\n${userPrompt}` }]
        : [
            { role: 'system', content: loadAgentPrompt() },
            ...messages.slice(0, lastIdx),
            { role: 'user', content: userPrompt },
          ];

      const temperature = Math.max(0, Math.min(1.0, Number(body.temperature) || (isTiny ? 0.15 : 0.25)));
      const started = Date.now();
      let reply = '';

      if (st.provider === 'ollama') {
        const { res, json, text } = await this._fetch('/api/chat', {
          method: 'POST',
          body: { model: st.model, messages: payloadMessages, stream: false, options: { temperature, num_ctx: 3072 } },
          timeout: this.timeoutMs,
        });
        if (!res.ok) throw new AIError(502, 'model_error', `Model error (${res.status})`, cleanText(json?.error || text, 500));
        reply = json?.message?.content || '';
      } else {
        const { res, json, text } = await this._fetch('/v1/chat/completions', {
          method: 'POST',
          body: { model: st.model, messages: payloadMessages, temperature, stream: false },
          timeout: this.timeoutMs,
        });
        if (!res.ok) throw new AIError(502, 'model_error', `Model error (${res.status})`, cleanText(json?.error?.message || text, 500));
        reply = json?.choices?.[0]?.message?.content || '';
      }

      if (isBrokenReply(reply, context) || (isTiny && !/what is working|what needs attention|what to fix/i.test(reply))) {
        reply = buildGroundedReply(context, lastQuestion);
      }
      if (!reply?.trim()) throw new AIError(502, 'empty_reply', 'Model returned an empty reply.');
      return { text: reply.trim(), model: st.model, provider: st.provider, latencyMs: Date.now() - started };
    } finally {
      this._busy.delete(key);
    }
  }
}

export function createAIService(env = process.env) {
  return new AIService(env);
}
