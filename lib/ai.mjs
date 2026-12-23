// Server-side AI service for Backframe Analytics Improvement Coach.
// Reads coaching instructions from AGENT.md in the repository root and talks to
// OpenRouter's openrouter/free router. Credentials are server-only.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_OPENCODE_MODEL,
  OpenCodeError,
  getOpenCodeStatus,
  normalizeOpenCodeModel,
  runOpenCode,
} from './opencode.mjs';
import {
  DEFAULT_OPENCODE_API_ENDPOINT,
  DEFAULT_OPENCODE_API_MODEL,
  DIRECT_CHAT_URLS,
  defaultModelFor,
  normalizeModelForProvider,
  normalizeOpenCodeApiModel,
  normalizeOpenCodeEndpoint,
  providerLabel,
} from '../public/js/ai-models.js';

const OPENCODE_CONSOLE_URL = 'https://opencode.ai/inference/openai/v1/chat/completions';
const OPENCODE_GO_URL = 'https://opencode.ai/inference/go/openai/v1/chat/completions';

async function runDirectOpenAiChat({
  provider,
  apiKey = '',
  model = '',
  messages = [],
  temperature = 0.35,
  maxTokens = 900,
  timeoutMs = 60000,
} = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new AIError(400, 'missing_api_key', `Add your ${providerLabel(provider)} API key inside the encrypted AI Vault first.`);
  const url = DIRECT_CHAT_URLS[provider];
  if (!url) throw new AIError(400, 'bad_provider', `Unsupported provider: ${provider}`);
  const normModel = normalizeModelForProvider(provider, model || defaultModelFor(provider));
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.min(Math.max(1000, timeoutMs), 60000));
  let res, text, json;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ model: normModel, messages, temperature, max_tokens: maxTokens, stream: false }),
      signal: ctrl.signal,
    });
    text = await res.text();
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  } catch (err) {
    throw new AIError(502, 'network_error', `${providerLabel(provider)} request failed: ${cleanText(err?.message || err, 240)}`);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const rawMsg = json?.error?.message || (typeof json?.error === 'string' ? json.error : '') || text || `HTTP ${res.status}`;
    throw new AIError(res.status === 401 ? 401 : 502, `${provider}_error`, cleanText(String(rawMsg).replaceAll(key, '[redacted]'), 400));
  }
  const replyText = extractChoiceText(json?.choices?.[0]);
  if (!replyText.trim()) throw new AIError(502, 'empty_reply', `${providerLabel(provider)} returned an empty response.`);
  return { text: replyText, model: json?.model || normModel, provider, latencyMs: Date.now() - started };
}

function sanitizeOpenCodeSessionId(raw) {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 96);
  return cleaned || 'backframe-node';
}

export async function runOpenCodeApiChat({
  apiKey = '',
  endpoint = DEFAULT_OPENCODE_API_ENDPOINT,
  model = DEFAULT_OPENCODE_API_MODEL,
  sessionId = '',
  messages = [],
  temperature = 0.35,
  maxTokens = 1400,
  timeoutMs = 60000,
} = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new AIError(400, 'missing_api_key', 'Enter your OpenCode Console or Go API key (oc_sk_...) in Vault first.');
  }
  if (key.length > 400 || /[\x00-\x1f\x7f]/.test(key)) {
    throw new AIError(400, 'invalid_api_key', 'Invalid OpenCode API key format.');
  }
  const normEndpoint = normalizeOpenCodeEndpoint(endpoint);
  const url = normEndpoint === 'go' ? OPENCODE_GO_URL : OPENCODE_CONSOLE_URL;
  const normModel = normalizeOpenCodeApiModel(model);
  const cleanMsgs = (Array.isArray(messages) ? messages : [])
    .slice(-16)
    .filter((m) => m && (m.role === 'system' || m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 16000) }))
    .filter((m) => m.content.length > 0);
  if (!cleanMsgs.length) {
    throw new AIError(400, 'bad_messages', 'A message is required.');
  }
  const temp = Number.isFinite(Number(temperature)) ? Math.max(0, Math.min(1, Number(temperature))) : 0.35;
  const tokens = Number.isFinite(Number(maxTokens)) ? Math.max(64, Math.min(4096, Math.round(Number(maxTokens)))) : 1400;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${key}`,
  };
  if (normEndpoint === 'go') {
    headers['x-opencode-session'] = sanitizeOpenCodeSessionId(sessionId);
  }
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.min(Math.max(1000, timeoutMs), 60000));
  let res, text, json;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: normModel,
        messages: cleanMsgs,
        temperature: temp,
        max_tokens: tokens,
        stream: false,
      }),
      signal: ctrl.signal,
    });
    text = await res.text();
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  } catch (err) {
    throw new AIError(502, 'opencode_network_error', `OpenCode API request failed: ${cleanText(err?.message || err, 240)}`);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const rawMsg = json?.error?.message || (typeof json?.error === 'string' ? json.error : '') || text || `HTTP ${res.status}`;
    const scrubbed = String(rawMsg).replaceAll(key, '[redacted]');
    if (res.status === 401) {
      throw new AIError(401, 'opencode_auth_error', 'Invalid OpenCode API key. Check your Console or Go key (oc_sk_...) in Vault.');
    }
    if (res.status === 403) {
      throw new AIError(403, 'opencode_forbidden', 'OpenCode rejected this model or key. Free-tier models only run inside the official OpenCode CLI — choose a paid Console/Go model with an oc_sk_... key.');
    }
    throw new AIError(502, 'opencode_error', `OpenCode API error (${res.status}): ${cleanText(scrubbed, 400)}`);
  }
  const replyText = extractChoiceText(json?.choices?.[0]);
  if (!replyText.trim()) {
    throw new AIError(502, 'empty_reply', 'OpenCode API returned an empty response. Try switching to another model.');
  }
  return {
    text: replyText,
    model: json?.model || normModel,
    provider: 'opencode-api',
    endpoint: normEndpoint,
    latencyMs: Date.now() - started,
  };
}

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

const FALLBACK_PROMPT = `You are the Trading Performance Coach inside Backframe.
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

/** Converts OpenCode CLI errors into the API error shape the routes and UI already understand. */
function toAIError(err) {
  if (err instanceof AIError) return err;
  if (err instanceof OpenCodeError) {
    const status = err.code === 'opencode_unavailable' || err.code === 'opencode_spawn_failed'
      ? 503
      : err.code === 'opencode_timeout'
        ? 504
        : err.code === 'model_not_free'
          ? 400
          : 502;
    return new AIError(status, err.code || 'opencode_error', err.message || 'OpenCode request failed.', err.detail || null);
  }
  return new AIError(502, 'opencode_error', err?.message || 'OpenCode request failed.');
}

/** Flattens chat messages into one prompt for `opencode run` (which reads stdin, never argv). */
function flattenMessagesForOpenCode(messages) {
  return messages
    .filter((m) => m && typeof m.content === 'string' && m.content.trim())
    .map((m) => {
      const role = m.role === 'system' ? 'SYSTEM INSTRUCTIONS' : m.role === 'assistant' ? 'ATLAS' : 'TRADER';
      return `[${role}]\n${m.content}`;
    })
    .concat('[ATLAS]')
    .join('\n\n');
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

  async _fetch(reqPath, { method = 'GET', body, timeout = 4000, apiKeyOverride = '' } = {}) {
    if (!this.baseUrl) throw new AIError(503, 'ai_disabled', 'AI URL is disabled.');
    const activeKey = cleanText(apiKeyOverride || this.apiKey || '', 400).trim();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(`${this.baseUrl}${reqPath}`, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(activeKey ? { Authorization: `Bearer ${activeKey}` } : {}),
          'X-Title': 'Backframe',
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

  async status({ force = false, apiKey = '', model = '', provider = '' } = {}) {
    const overrideKey = cleanText(apiKey || '', 400).trim();
    const overrideModel = cleanText(model || this.model || DEFAULTS.model, 120) || DEFAULTS.model;
    if (provider === 'opencode') {
      const oc = await getOpenCodeStatus({ force });
      const chosen = normalizeOpenCodeModel(model || DEFAULTS.model);
      const ids = (oc.models || []).map((m) => m.id).filter(Boolean);
      const known = ids.length ? ids : [DEFAULT_OPENCODE_MODEL];
      const effectiveModel = known.includes(chosen) ? chosen : (oc.defaultModel && known.includes(oc.defaultModel) ? oc.defaultModel : known[0]);
      return {
        ok: Boolean(oc.available),
        provider: 'opencode',
        host: 'local-cli',
        model: effectiveModel || DEFAULT_OPENCODE_MODEL,
        models: known.slice(0, 30),
        freeModels: (oc.models || []).slice(0, 30).map((m) => ({ id: m.id, label: m.label || m.id })),
        modelPresent: Boolean(oc.available),
        keyless: true,
        billing: 'free',
        version: oc.version || null,
        error: oc.available ? null : (oc.error || 'OpenCode CLI is not available on this server.'),
      };
    }
    if (provider === 'opencode-api') {
      const effectiveModel = normalizeOpenCodeApiModel(model || DEFAULT_OPENCODE_API_MODEL);
      return {
        ok: Boolean(overrideKey),
        provider: 'opencode-api',
        host: 'opencode.ai',
        model: effectiveModel,
        models: [effectiveModel],
        modelPresent: Boolean(overrideKey),
        keyless: false,
        error: overrideKey ? null : 'Add your OpenCode Console or Go API key (oc_sk_...) in Settings or Atlas Vault.',
      };
    }
    if (provider === 'cerebras' || provider === 'groq') {
      const effectiveModel = normalizeModelForProvider(provider, model || defaultModelFor(provider));
      return {
        ok: Boolean(overrideKey),
        provider,
        host: provider === 'cerebras' ? 'api.cerebras.ai' : 'api.groq.com',
        model: effectiveModel,
        models: [effectiveModel],
        modelPresent: Boolean(overrideKey),
        keyless: false,
        error: overrideKey ? null : `Add your ${providerLabel(provider)} free-tier API key in Settings or Atlas Vault.`,
      };
    }
    if (overrideKey) {
      return {
        ok: true,
        provider: 'openrouter',
        host: hostOf(this.baseUrl),
        model: overrideModel,
        models: [overrideModel],
        modelPresent: true,
        error: null,
      };
    }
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

  async chat(userKey, body = {}, { apiKey = '', model = '', provider = '', opencodeEndpoint = DEFAULT_OPENCODE_API_ENDPOINT, opencodeSessionId = '' } = {}) {
    const key = String(userKey || 'local');
    if (this._busy.has(key)) throw new AIError(429, 'busy', 'The previous AI request is still running.');
    this._busy.add(key);
    try {
      const useOpenCode = provider === 'opencode';
      const useOpenCodeApi = provider === 'opencode-api';
      const useDirectFast = provider === 'cerebras' || provider === 'groq';
      const overrideKey = cleanText(apiKey || '', 400).trim();
      const st = await this.status({ apiKey: overrideKey, model, provider: useOpenCode ? 'opencode' : (useOpenCodeApi || useDirectFast) ? provider : '' });
      if (!st.ok) {
        throw new AIError(503, useOpenCode ? 'opencode_unavailable' : (useOpenCodeApi || useDirectFast) ? 'missing_api_key' : 'model_offline', st.error || 'The AI model is offline.');
      }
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

      const started = Date.now();
      let reply = '';
      let replyModel = st.model;
      let replyProvider = st.provider;

      if (useOpenCode) {
        const history = messages.slice(0, lastIdx)
          .map((m) => `${m.role === 'assistant' ? 'Atlas' : 'Trader'}: ${m.content}`)
          .join('\n');
        const prompt = [
          loadAgentPrompt(),
          snapshot ? `Trader Analytics Snapshot:\n${snapshot}` : '',
          history ? `Recent conversation:\n${history}` : '',
          `Trader: ${lastQuestion}`,
          'Reply as Atlas, the trading performance coach. When analytics are provided, answer using the exact sections "- **What is working:**", "- **What needs attention:**", and "- **What to fix first:**", citing only the numbers above.',
        ].filter(Boolean).join('\n\n');
        try {
          const out = await runOpenCode({ model: st.model, prompt, timeoutMs: this.timeoutMs });
          reply = out.text || '';
          replyModel = out.model || st.model;
          replyProvider = 'opencode';
        } catch (err) {
          throw toAIError(err);
        }
      } else if (useOpenCodeApi) {
        const out = await runOpenCodeApiChat({
          apiKey: overrideKey,
          endpoint: opencodeEndpoint,
          model: st.model,
          sessionId: opencodeSessionId,
          messages: payloadMessages,
          temperature: Math.max(0, Math.min(1.0, Number(body.temperature) || 0.25)),
          maxTokens: 1400,
          timeoutMs: this.timeoutMs,
        });
        reply = out.text || '';
        replyModel = out.model || st.model;
        replyProvider = 'opencode-api';
      } else if (useDirectFast) {
        const out = await runDirectOpenAiChat({
          provider,
          apiKey: overrideKey,
          model: st.model,
          messages: payloadMessages,
          temperature: Math.max(0, Math.min(1.0, Number(body.temperature) || 0.25)),
          maxTokens: 900,
          timeoutMs: this.timeoutMs,
        });
        reply = out.text || '';
        replyModel = out.model || st.model;
        replyProvider = provider;
      } else {
        const temperature = Math.max(0, Math.min(1.0, Number(body.temperature) || (isTiny ? 0.15 : 0.25)));
        if (st.provider === 'ollama') {
          const { res, json, text } = await this._fetch('/api/chat', {
            method: 'POST',
            body: { model: st.model, messages: payloadMessages, stream: false, options: { temperature, num_ctx: 3072 } },
            timeout: this.timeoutMs,
            apiKeyOverride: overrideKey,
          });
          if (!res.ok) throw new AIError(502, 'model_error', `Model error (${res.status})`, cleanText(json?.error || text, 500));
          reply = json?.message?.content || '';
        } else {
          const { res, json, text } = await this._fetch('/v1/chat/completions', {
            method: 'POST',
            body: { model: st.model, messages: payloadMessages, temperature, stream: false },
            timeout: this.timeoutMs,
            apiKeyOverride: overrideKey,
          });
          if (!res.ok) throw new AIError(502, 'model_error', `Model error (${res.status})`, cleanText(json?.error?.message || text, 500));
          reply = extractChoiceText(json?.choices?.[0]);
        }
      }

      if (isBrokenReply(reply, context) || (isTiny && !/what is working|what needs attention|what to fix/i.test(reply))) {
        reply = buildGroundedReply(context, lastQuestion);
      }
      if (!reply?.trim()) {
        reply = buildGroundedReply(context, lastQuestion) || 'Unable to generate a response right now. Please try again.';
      }
      return { text: reply.trim(), model: replyModel, provider: replyProvider, latencyMs: Date.now() - started };
    } finally {
      this._busy.delete(key);
    }
  }
}

export const ALLOWED_COMPANION_ACTIONS = new Set([
  'draw_hline',
  'draw_zone',
  'draw_trendline',
  'draw_circle',
  'draw_cross',
  'draw_arrow',
  'clear_ai_drawings',
  'set_timeframe',
  'set_symbol',
  'set_chart_mode',
  'add_indicator',
  'remove_indicator',
  'open_view',
  'create_session',
  'open_session',
  'update_session',
  'delete_session',
  'replay_control',
  'place_order',
  'set_sl_tp',
  'close_position',
  'cancel_order',
  'add_strategy',
  'delete_strategy',
  'add_journal_note',
  'delete_journal_note',
  'remember_note',
]);

const ALLOWED_VIEWS = new Set(['chart', 'dashboard', 'sessions', 'trades', 'analytics', 'strategies', 'journal', 'prop', 'settings', 'education', 'live']);
const ALLOWED_TFS = new Set(['1m', '3m', '5m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1D', '1W', '1M']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function cleanDateStr(val) {
  if (!val) return '';
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/.test(s)) return s.slice(0, 16);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function validateCompanionAction(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const type = String(raw.type || '').trim();
  if (!ALLOWED_COMPANION_ACTIONS.has(type)) return null;
  if (type === 'draw_hline') {
    const price = Number(raw.price);
    if (!Number.isFinite(price) || price <= 0) return null;
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : '#3B82F6';
    const label = cleanText(raw.label || 'AI Level', 40).trim();
    return { type, price, color, label };
  }
  if (type === 'draw_zone') {
    const top = Number(raw.top);
    const bottom = Number(raw.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= 0 || bottom <= 0 || top === bottom) return null;
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : '#10B981';
    const label = cleanText(raw.label || 'AI Zone', 40).trim();
    return { type, top: Math.max(top, bottom), bottom: Math.min(top, bottom), color, label };
  }
  if (type === 'draw_trendline') {
    const p1Price = Number(raw.p1Price ?? raw.price1);
    const p2Price = Number(raw.p2Price ?? raw.price2);
    if (!Number.isFinite(p1Price) || !Number.isFinite(p2Price) || p1Price <= 0 || p2Price <= 0) return null;
    const barsBack1 = Math.max(2, Math.min(200, Math.round(Number(raw.barsBack1) || 30)));
    const barsBack2 = Math.max(0, Math.min(180, Math.round(Number(raw.barsBack2) || 0)));
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : '#60A5FA';
    const label = cleanText(raw.label || 'AI Trendline', 40).trim();
    return { type, p1Price, p2Price, barsBack1, barsBack2, color, label };
  }
  if (type === 'draw_circle') {
    const price = Number(raw.price);
    if (!Number.isFinite(price) || price <= 0) return null;
    const barsBack = Math.max(0, Math.min(160, Math.round(Number(raw.barsBack) || 0)));
    const radiusBars = Math.max(2, Math.min(24, Math.round(Number(raw.radiusBars) || 6)));
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : '#3B82F6';
    const label = cleanText(raw.label || 'Watch Area', 36).trim();
    return { type, price, barsBack, radiusBars, color, label };
  }
  if (type === 'draw_cross') {
    const price = Number(raw.price);
    if (!Number.isFinite(price) || price <= 0) return null;
    const barsBack = Math.max(0, Math.min(160, Math.round(Number(raw.barsBack) || 0)));
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : '#F43F5E';
    const label = cleanText(raw.label || 'Key Spot', 36).trim();
    return { type, price, barsBack, color, label };
  }
  if (type === 'draw_arrow') {
    const price = Number(raw.price);
    if (!Number.isFinite(price) || price <= 0) return null;
    const direction = String(raw.direction || 'up').toLowerCase() === 'down' ? 'down' : 'up';
    const barsBack = Math.max(0, Math.min(160, Math.round(Number(raw.barsBack) || 0)));
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : (direction === 'up' ? '#10B981' : '#F43F5E');
    const label = cleanText(raw.label || (direction === 'up' ? 'Long Bias' : 'Short Bias'), 32).trim();
    return { type, price, direction, barsBack, color, label };
  }
  if (type === 'clear_ai_drawings') {
    return { type };
  }
  if (type === 'set_timeframe') {
    const tf = String(raw.tf || '').trim();
    const match = [...ALLOWED_TFS].find((t) => t.toLowerCase() === tf.toLowerCase());
    return match ? { type, tf: match } : null;
  }
  if (type === 'set_symbol') {
    const symbol = String(raw.symbol || '').trim().toUpperCase().replace(/[^A-Z0-9:._=/-]/g, '').slice(0, 32);
    return symbol.length >= 2 ? { type, symbol } : null;
  }
  if (type === 'set_chart_mode') {
    const mode = String(raw.mode || '').trim().toLowerCase();
    return mode === 'backtest' || mode === 'live' ? { type, mode } : null;
  }
  if (type === 'add_indicator' || type === 'remove_indicator') {
    const indicator = String(raw.indicator || raw.name || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
    return indicator ? { type, indicator } : null;
  }
  if (type === 'open_view') {
    const view = String(raw.view || '').trim().toLowerCase();
    return ALLOWED_VIEWS.has(view) ? { type, view } : null;
  }
  if (type === 'create_session') {
    const balance = raw.balance != null ? Math.max(100, Number(raw.balance) || 10000) : 10000;
    const mode = raw.mode === 'prop' ? 'prop' : 'backtest';
    const tfRaw = String(raw.tf || '').trim();
    const tf = tfRaw ? ([...ALLOWED_TFS].find((t) => t.toLowerCase() === tfRaw.toLowerCase()) || '') : '';
    const symbol = raw.symbol ? String(raw.symbol).trim().toUpperCase().replace(/[^A-Z0-9:._=/-]/g, '').slice(0, 32) : '';
    const endRaw = String(raw.endDate || '').trim().toLowerCase();
    const endDate = endRaw === 'today' || endRaw === 'live' ? '' : cleanDateStr(raw.endDate);
    return {
      type,
      name: cleanText(raw.name || '', 80).trim(),
      symbol,
      tf,
      balance,
      mode,
      strategy: cleanText(raw.strategy || '', 60).trim(),
      description: cleanText(raw.description || '', 300).trim(),
      startDate: cleanDateStr(raw.startDate),
      endDate,
      endMode: endDate ? 'custom' : 'automatic',
      targetPct: mode === 'prop' && raw.targetPct != null ? Math.max(1, Math.min(100, Number(raw.targetPct) || 8)) : undefined,
      maxDrawdownPct: mode === 'prop' && raw.maxDrawdownPct != null ? Math.max(1, Math.min(100, Number(raw.maxDrawdownPct) || 10)) : undefined,
      leverage: raw.leverage != null ? Math.min(500, Math.max(1, Number(raw.leverage) || 100)) : undefined,
      launch: raw.launch !== false,
    };
  }
  if (type === 'open_session' || type === 'delete_session') {
    const id = cleanText(raw.id || '', 80).trim();
    const name = cleanText(raw.name || '', 80).trim();
    return id || name ? { type, id, name } : null;
  }
  if (type === 'update_session') {
    const id = cleanText(raw.id || '', 80).trim();
    const name = cleanText(raw.name || '', 80).trim();
    const newName = cleanText(raw.newName || '', 80).trim();
    const balance = raw.balance != null && Number.isFinite(Number(raw.balance)) ? Math.max(100, Number(raw.balance)) : undefined;
    const strategy = raw.strategy !== undefined ? cleanText(raw.strategy, 60).trim() : undefined;
    const description = raw.description !== undefined ? cleanText(raw.description, 300).trim() : undefined;
    return (newName || balance !== undefined || strategy !== undefined || description !== undefined)
      ? { type, id, name, newName, balance, strategy, description }
      : null;
  }
  if (type === 'replay_control') {
    const command = String(raw.command || raw.action || '').trim().toLowerCase();
    if (!['play', 'pause', 'step', 'stop', 'toggle'].includes(command)) return null;
    const speed = raw.speed != null && Number.isFinite(Number(raw.speed)) ? Math.max(1, Math.min(86400 * 7, Number(raw.speed))) : undefined;
    return { type, command, speed };
  }
  if (type === 'place_order') {
    const side = String(raw.side || '').trim().toLowerCase();
    if (side !== 'buy' && side !== 'sell') return null;
    const orderType = String(raw.orderType || raw.kind || 'market').trim().toLowerCase();
    if (!['market', 'limit', 'stop'].includes(orderType)) return null;
    const qty = Number(raw.qty);
    if (!Number.isFinite(qty) || qty <= 0) return null;
    const price = raw.price != null && Number.isFinite(Number(raw.price)) && Number(raw.price) > 0 ? Number(raw.price) : null;
    if (orderType !== 'market' && price == null) return null;
    const sl = raw.sl != null && Number.isFinite(Number(raw.sl)) && Number(raw.sl) > 0 ? Number(raw.sl) : null;
    const tp = raw.tp != null && Number.isFinite(Number(raw.tp)) && Number(raw.tp) > 0 ? Number(raw.tp) : null;
    const tags = Array.isArray(raw.tags) ? raw.tags.map((x) => cleanText(x, 24).trim()).filter(Boolean).slice(0, 6) : [];
    return { type, side, orderType, qty, price, sl, tp, tags };
  }
  if (type === 'set_sl_tp') {
    const symbol = raw.symbol ? String(raw.symbol).trim().toUpperCase().slice(0, 32) : '';
    const sl = raw.sl === null ? null : (raw.sl !== undefined && Number.isFinite(Number(raw.sl)) && Number(raw.sl) > 0 ? Number(raw.sl) : undefined);
    const tp = raw.tp === null ? null : (raw.tp !== undefined && Number.isFinite(Number(raw.tp)) && Number(raw.tp) > 0 ? Number(raw.tp) : undefined);
    if (sl === undefined && tp === undefined) return null;
    return { type, symbol, sl, tp };
  }
  if (type === 'close_position') {
    const symbol = raw.symbol ? String(raw.symbol).trim().toUpperCase().slice(0, 32) : '';
    return { type, symbol };
  }
  if (type === 'cancel_order') {
    const id = cleanText(raw.id || 'all', 64).trim();
    return { type, id };
  }
  if (type === 'add_strategy') {
    const name = cleanText(raw.name || '', 80).trim();
    const rules = cleanText(raw.rules || '', 500).trim();
    return name ? { type, name, rules } : null;
  }
  if (type === 'delete_strategy') {
    const id = cleanText(raw.id || '', 80).trim();
    const name = cleanText(raw.name || '', 80).trim();
    return id || name ? { type, id, name } : null;
  }
  if (type === 'add_journal_note') {
    const note = cleanText(raw.note || raw.text || '', 1000).trim();
    const pair = cleanText(raw.pair || raw.title || '', 80).trim();
    return note ? { type, pair, note } : null;
  }
  if (type === 'delete_journal_note') {
    const id = cleanText(raw.id || '', 80).trim();
    return id ? { type, id } : null;
  }
  if (type === 'remember_note') {
    const note = cleanText(raw.note || '', 300).trim();
    return note ? { type, note } : null;
  }
  return null;
}

/** Extracts visible text safely across OpenRouter string, array-part, and reasoning models. */
export function extractChoiceText(choice) {
  const msg = choice?.message;
  if (!msg) return '';
  if (typeof msg.content === 'string' && msg.content.trim()) return msg.content;
  if (Array.isArray(msg.content)) {
    const joined = msg.content
      .map((part) => (typeof part === 'string' ? part : (part?.type === 'text' || part?.text ? String(part.text || '') : '')))
      .join('')
      .trim();
    if (joined) return joined;
  }
  return '';
}

const CASUAL_CHAT_RE = /^\s*(hi+|hey+|hello+|yo+|sup|hola|namaste|good\s+(morning|afternoon|evening|night)|how\s+are\s+you|who\s+are\s+you|what\s+can\s+you\s+do|thanks?|thank\s+you|ty|ok(ay)?|cool|nice|great|got\s+it|bye|goodbye)[!?.,\s]*$/i;

/** Extracts [[ACTION:{...}]] and bare ACTION:{...} directives, and strips any truncated/unclosed ACTION fragments. */
export function parseCompanionActions(rawText) {
  const actions = [];
  const src = String(rawText || '');
  const tryPush = (jsonStr) => {
    try {
      const parsed = JSON.parse(jsonStr);
      const valid = validateCompanionAction(parsed);
      if (valid && actions.length < 8) actions.push(valid);
    } catch { /* ignore malformed directive */ }
  };

  // 1. Standard bracketed [[ACTION:{...}]]
  let stripped = src.replace(/\[\[ACTION:(\{[\s\S]*?\})\]\]/g, (_, jsonStr) => {
    tryPush(jsonStr);
    return '\n';
  });
  // 2. Unbracketed complete single-line ACTION:{...}
  stripped = stripped.replace(/(?:^|\n|\s)ACTION:(\{[^\n]*\})/g, (_, jsonStr) => {
    tryPush(jsonStr);
    return '\n';
  });
  // 3. Truncated / unclosed [[ACTION:... or ACTION:{... fragments (never leak raw JSON into UI)
  stripped = stripped.replace(/(?:\[\[)?ACTION:\s*\{[\s\S]*$/g, '');
  stripped = stripped.replace(/\[\[ACTION:[^\]]*$/g, '');
  // 4. Strip leftover <think>...</think> blocks emitted by reasoning models
  stripped = stripped.replace(/<think>[\s\S]*?<\/think>/gi, '');

  return {
    text: stripped
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    actions,
  };
}

/** Formats the full live Backframe app state (chart, sessions, trades, strategies, journal, positions) for the AI. */
export function formatAppContext(ctx) {
  if (!ctx || typeof ctx !== 'object') return 'Current view: Backframe workspace.';
  const lines = [];
  lines.push(`Active View: ${cleanText(ctx.view || 'dashboard', 32)}${ctx.mode ? ` | Mode: ${cleanText(ctx.mode, 24)}` : ''}`);

  if (ctx.chart && typeof ctx.chart === 'object') {
    const c = ctx.chart;
    const rpState = c.replayActive ? ` | REPLAY ON (${c.replayPlaying ? 'PLAYING' : 'PAUSED'}${c.replayStep ? `, step ${c.replayStep}s` : ''})` : '';
    lines.push(`Chart: ${cleanText(c.symbol || '—', 32)} | Timeframe: ${cleanText(c.tf || '—', 12)}${rpState}`);
    if (c.lastBar) {
      const b = c.lastBar;
      lines.push(`Latest Candle (barsBack=0): O=${b.open} H=${b.high} L=${b.low} C=${b.close}${c.trend ? ` | Short-term bias: ${cleanText(c.trend, 32)}` : ''}`);
    }
    if (c.range && Number.isFinite(Number(c.range.high)) && Number.isFinite(Number(c.range.low))) {
      lines.push(`Recent Window (${c.barCount || 0} bars): High=${c.range.high} Low=${c.range.low}${Number.isFinite(Number(c.atr)) ? ` | Avg Bar Range=${c.atr}` : ''}`);
    }
    if (Number.isFinite(Number(c.sessionHigh)) && Number.isFinite(Number(c.sessionLow))) {
      lines.push(`Session Range: High=${c.sessionHigh} Low=${c.sessionLow}`);
    }
    if (Array.isArray(c.swingHighs) && c.swingHighs.length) {
      lines.push(`Detected Swing Highs (resistance candidates): ${c.swingHighs.slice(0, 6).map((p) => `${p.price} (${p.touches || 1}x)`).join(', ')}`);
    }
    if (Array.isArray(c.swingLows) && c.swingLows.length) {
      lines.push(`Detected Swing Lows (support candidates): ${c.swingLows.slice(0, 6).map((p) => `${p.price} (${p.touches || 1}x)`).join(', ')}`);
    }
    if (Array.isArray(c.recentBars) && c.recentBars.length) {
      lines.push(`Recent Bars (barsBack: O/H/L/C): ${c.recentBars.slice(-12).map((b) => `[${b.barsBack}] ${b.open}/${b.high}/${b.low}/${b.close}`).join(' | ')}`);
    }
    if (Array.isArray(c.indicators) && c.indicators.length) {
      lines.push(`Active Indicators: ${c.indicators.slice(0, 12).join(', ')}`);
    }
    if (Array.isArray(c.drawings) && c.drawings.length) {
      lines.push(`User Drawings on Chart (${c.drawings.length} total):`);
      for (const d of c.drawings.slice(0, 20)) {
        const tag = d.aiAdded ? ' [AI]' : '';
        const lbl = d.label ? ` "${cleanText(d.label, 36)}"` : '';
        if (d.price != null) {
          const touches = d.wickTouches != null ? ` | nearby wick touches: ${d.wickTouches}, closes across: ${d.bodyBreaks || 0}` : '';
          lines.push(`  - ${cleanText(d.type, 24)}${lbl}${tag} @ ${d.price}${touches}`);
        } else if (d.top != null && d.bottom != null) {
          lines.push(`  - ${cleanText(d.type, 24)}${lbl}${tag} zone [${d.bottom} – ${d.top}]`);
        } else if (d.p1 && d.p2) {
          lines.push(`  - ${cleanText(d.type, 24)}${lbl}${tag} from ${d.p1.price} → ${d.p2.price}`);
        } else {
          lines.push(`  - ${cleanText(d.type, 24)}${lbl}${tag}`);
        }
      }
    } else {
      lines.push('User Drawings on Chart: none yet.');
    }
  }

  if (ctx.session && typeof ctx.session === 'object') {
    const s = ctx.session;
    lines.push(`Active Session: "${cleanText(s.name || 'Untitled', 60)}" [id:${cleanText(s.id || '', 40)}] (${cleanText(s.symbol || '', 24)} ${cleanText(s.tf || '', 12)}, ${cleanText(s.mode || 'backtest', 16)}) | Balance: ${s.balance ?? '—'} | Net P&L: ${s.netPnl ?? 0} | Trades: ${s.tradesCount ?? 0}${s.winRate != null ? ` (${s.winRate}% WR)` : ''}`);
  }

  if (Array.isArray(ctx.sessions) && ctx.sessions.length) {
    lines.push(`All Sessions (${ctx.sessions.length}):`);
    for (const s of ctx.sessions.slice(0, 12)) {
      lines.push(`  - "${cleanText(s.name, 50)}" [id:${cleanText(s.id, 36)}] ${cleanText(s.symbol, 24)} ${cleanText(s.tf, 8)} (${cleanText(s.mode || 'backtest', 10)}) Bal:${s.balance} PnL:${fmtSignedMoney(s.netPnl)} Trades:${s.tradesCount}${s.startDate ? ` From:${cleanText(s.startDate, 10)}` : ''}${s.active ? ' *ACTIVE*' : ''}`);
    }
  }

  if (Array.isArray(ctx.openPositions) && ctx.openPositions.length) {
    lines.push(`Open Positions (${ctx.openPositions.length}): ${ctx.openPositions.slice(0, 8).map((p) => `${p.side} ${p.qty ?? ''} ${p.symbol} @ ${p.entry} (SL:${p.sl ?? 'none'} TP:${p.tp ?? 'none'} uPnL:${p.upnl ?? 0})`).join('; ')}`);
  }
  if (Array.isArray(ctx.pendingOrders) && ctx.pendingOrders.length) {
    lines.push(`Pending Orders (${ctx.pendingOrders.length}): ${ctx.pendingOrders.slice(0, 8).map((o) => `[id:${o.id || ''}] ${o.type} ${o.side} ${o.qty ?? ''} ${o.symbol} @ ${o.price}`).join('; ')}`);
  }
  if (Array.isArray(ctx.recentTrades) && ctx.recentTrades.length) {
    lines.push(`Recent Closed Trades: ${ctx.recentTrades.slice(-8).map((t) => `${t.symbol} ${t.side} ${fmtSignedMoney(t.pnl)}`).join('; ')}`);
  }
  if (Array.isArray(ctx.strategies) && ctx.strategies.length) {
    lines.push(`Saved Strategies (${ctx.strategies.length}): ${ctx.strategies.slice(0, 10).map((s) => `"${cleanText(s.name, 40)}" [id:${s.id}]${s.rules ? ` (${cleanText(s.rules, 80)})` : ''}`).join('; ')}`);
  }
  if (Array.isArray(ctx.journal) && ctx.journal.length) {
    lines.push(`Recent Journal Notes (${ctx.journal.length}): ${ctx.journal.slice(0, 6).map((j) => `[id:${j.id}] ${cleanText(j.pair || 'Note', 30)}: ${cleanText(j.note, 90)}`).join(' | ')}`);
  }
  return lines.join('\n');
}

function companionSystemPrompt({ traderName = '', language = 'en', notes = [], memoryBlock = '', includeActions = true } = {}) {
  const langRule = language === 'hinglish'
    ? 'Reply ALWAYS in natural, crisp Roman-script Hinglish (everyday Hindi + English mix, no Devanagari).'
    : language === 'auto'
      ? 'Match user language (English if English; Roman-script Hinglish if Hinglish/Hindi).'
      : 'Reply in crisp, concise English.';

  const vaultMem = Array.isArray(notes) && notes.length
    ? `\nVault Notes:\n${notes.slice(-8).map((n) => `- ${n.text}`).join('\n')}`
    : '';
  const folderMem = memoryBlock ? `\n${memoryBlock}` : '';

  const agentSpec = cleanText(loadAgentPrompt(), 4800);
  const actionsBlock = includeActions
    ? `\nActions — Emit exact [[ACTION:{...}]] brackets on its own line when drawing, analyzing/marking levels, placing/closing orders, switching symbol/timeframe/view, managing sessions, or saving notes. NEVER emit ACTION tags for casual greetings ("hi", "hello", "hey").
STRICT PRICE RULE: Replace every placeholder (<...>) ONLY with exact live prices from the chart context (Latest Candle, Recent Bars, Recent Window, Swing Highs, Swing Lows). NEVER emit numbers outside the visible chart range.
- [[ACTION:{"type":"draw_circle","price":<REAL_SWING_OR_CLOSE>,"barsBack":<0_TO_11>,"radiusBars":6,"color":"#3B82F6","label":"Watch Entry"}]]
- [[ACTION:{"type":"draw_cross","price":<INVALIDATION_PRICE>,"barsBack":0,"color":"#F43F5E","label":"Invalidation"}]]
- [[ACTION:{"type":"draw_arrow","direction":"up","price":<TARGET_PRICE>,"barsBack":0,"color":"#10B981","label":"Target"}]]
- [[ACTION:{"type":"draw_zone","top":<REAL_ZONE_TOP>,"bottom":<REAL_ZONE_BOTTOM>,"color":"#10B981","label":"Demand Zone"}]]
- [[ACTION:{"type":"draw_hline","price":<REAL_KEY_LEVEL>,"color":"#3B82F6","label":"Key Flip"}]]
- [[ACTION:{"type":"draw_trendline","p1Price":<REAL_P1_PRICE>,"p2Price":<REAL_P2_PRICE>,"barsBack1":35,"barsBack2":2,"color":"#60A5FA","label":"Trend"}]]
- [[ACTION:{"type":"clear_ai_drawings"}]]
- [[ACTION:{"type":"create_session","name":"Session Name","symbol":"<SYMBOL>","tf":"1h","balance":10000,"mode":"backtest","startDate":"2025-10-01","endDate":"","strategy":"","launch":true}]]
- [[ACTION:{"type":"open_session","name":"Session"}]] | [[ACTION:{"type":"update_session","name":"Session","balance":25000}]] | [[ACTION:{"type":"delete_session","name":"Session"}]]
- [[ACTION:{"type":"replay_control","command":"play","speed":3600}]]
- [[ACTION:{"type":"place_order","side":"sell","orderType":"market","qty":0.1,"sl":<REAL_SL>,"tp":<REAL_TP>}]]
- [[ACTION:{"type":"set_sl_tp","sl":<REAL_SL>,"tp":<REAL_TP>}]] | [[ACTION:{"type":"close_position","symbol":"all"}]] | [[ACTION:{"type":"cancel_order","id":"all"}]]
- [[ACTION:{"type":"set_timeframe","tf":"15m"}]] | [[ACTION:{"type":"set_symbol","symbol":"<SYMBOL>"}]] | [[ACTION:{"type":"set_chart_mode","mode":"backtest"}]]
- [[ACTION:{"type":"add_indicator","indicator":"rsi"}]] | [[ACTION:{"type":"remove_indicator","indicator":"rsi"}]]
- [[ACTION:{"type":"open_view","view":"sessions"}]] (chart, dashboard, sessions, trades, analytics, strategies, journal, prop, settings, education, live)
- [[ACTION:{"type":"add_strategy","name":"Sweep","rules":"..."}]] | [[ACTION:{"type":"delete_strategy","name":"Old"}]]
- [[ACTION:{"type":"add_journal_note","pair":"<SYMBOL>","note":"..."}]] | [[ACTION:{"type":"remember_note","note":"..."}]]`
    : '\nRespond warmly and concisely in plain conversational text. Do NOT emit any JSON or ACTION tags.';

  return `${agentSpec}

Persona: **Atlas** inside Backframe${traderName ? `, coaching ${traderName}` : ''}. ${langRule}${actionsBlock}${folderMem}${vaultMem}`;
}

export function buildLocalGreeting({ traderName = '', language = 'en', appContext = null } = {}) {
  const hour = new Date().getHours();
  const namePart = traderName ? `, ${traderName}` : '';
  const timeWord = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const sym = appContext?.chart?.symbol ? String(appContext.chart.symbol).split(':').pop() : null;
  const tf = appContext?.chart?.tf || null;
  const drawCount = Array.isArray(appContext?.chart?.drawings) ? appContext.chart.drawings.length : 0;

  if (language === 'hinglish') {
    if (sym) {
      return `Hey${namePart}! Main Atlas hoon. ${sym} (${tf || 'chart'}) khula hai${drawCount ? ` — ${drawCount} drawing${drawCount === 1 ? '' : 's'} dikh rahi hain` : ''}. Levels check karu, session banau, ya trade setup review karein?`;
    }
    return `Hey${namePart}! Main Atlas hoon. Bolo bhai — session banau, chart kholu, ya setup review karein?`;
  }
  if (sym) {
    return `${timeWord}${namePart}! I'm Atlas — I see ${sym}${tf ? ` (${tf})` : ''} open${drawCount ? ` with ${drawCount} drawing${drawCount === 1 ? '' : 's'}` : ''}. Want me to verify your levels, create a session, or plan your next entry?`;
  }
  return `${timeWord}${namePart}! I'm Atlas — ready when you are. I can check your chart levels, create sessions, manage replay trades, or coach your next setup.`;
}

export function buildLocalCheckIn({ eventType = 'idle', eventDetail = '', traderName = '', language = 'en', appContext = null } = {}) {
  const namePart = traderName ? ` ${traderName}` : '';
  const sym = appContext?.chart?.symbol ? String(appContext.chart.symbol).split(':').pop() : 'your chart';
  const tf = appContext?.chart?.tf || '';
  const price = appContext?.chart?.lastBar?.close;
  const isHi = language === 'hinglish';

  if (eventType === 'open_no_sl') {
    return isHi
      ? `Heads-up${namePart} — ${sym} par open position bina Stop Loss ke hai. Invalidation kahan rakh rahe ho? Bolo to main SL laga doon.`
      : `Heads-up${namePart} — you have an open position on ${sym} with no Stop Loss. Where is your invalidation? Tell me and I'll place SL for you.`;
  }
  if (eventType === 'position_opened') {
    const det = eventDetail ? ` (${eventDetail})` : '';
    return isHi
      ? `Badhiya${namePart}, ${sym} par nayi trade open hui${det}. Stop loss aur target ek baar confirm kar lena.`
      : `Trade entered on ${sym}${det}. Double-check your stop loss and target before price moves.`;
  }
  if (eventType === 'position_closed') {
    const det = eventDetail ? ` (${eventDetail})` : '';
    return isHi
      ? `Trade close ho gayi ${sym} par${det}. Journal mein note add kar du taaki review easy rahe?`
      : `Trade closed on ${sym}${det}. Want to log this in your journal while it's fresh?`;
  }
  if (eventType === 'draw_added') {
    const det = eventDetail ? ` (${eventDetail})` : '';
    return isHi
      ? `Dekha tumne ${sym} ${tf} par nayi drawing lagayi${det}. Check karu wick touches aur rejection sahi hai ya shift karna chahiye?`
      : `Noticed a new drawing on ${sym} ${tf}${det}. Want me to verify the wick touches and check if it sits at clean structure?`;
  }
  if (eventType === 'chart_changed') {
    const pTxt = Number.isFinite(Number(price)) ? ` @ ${price}` : '';
    return isHi
      ? `${sym} ${tf}${pTxt} pe switch kiya. Kya bias dekh rahe ho — bullish ya bearish? Chaaho to main 2–3 clean key levels mark kar du.`
      : `Switched to ${sym} ${tf}${pTxt}. What's your bias here — long or short? Want me to mark 2–3 clean key levels?`;
  }
  if (eventType === 'replay_toggled') {
    const playing = /play/i.test(eventDetail);
    return isHi
      ? (playing ? `${sym} ${tf} ka replay chal raha hai. Structure aur liquidity sweep pe nazar rakhna.` : `Replay pause kiya ${sym} ${tf} par. Next setup mark karna hai to batao.`)
      : (playing ? `Replay running on ${sym} ${tf}. Watch structure closely.` : `Replay paused on ${sym} ${tf}. Good spot to plan your next move.`);
  }
  if (eventType === 'view_changed') {
    const v = cleanText(eventDetail || appContext?.view || 'workspace', 24);
    return isHi
      ? `${v} section khul gaya hai. Kuch review ya setup check karna hai to bas bol dena.`
      : `Opened ${v}. Tell me if you want a quick review.`;
  }
  return isHi
    ? `Sab sahi chal raha hai${namePart}? Agar setup dekhna hai ya levels double-check karne hain to bas "Hey Atlas" bolo.`
    : `How's the session looking${namePart}? If you want a second pair of eyes on your setup or risk, just say "Hey Atlas".`;
}

/** Pure wake-word parser: detects "Atlas", "Hey Atlas", "Hi Atlas", "Hy Atlas", "Ok Atlas" and extracts the trailing command. */
export function extractWakeWordCommand(transcript) {
  const raw = String(transcript || '').trim();
  if (!raw) return { matched: false, command: '' };
  const match = raw.match(/(?:^|[\s,.!?])(?:hey|hi|hy|yo|ok|okay|hello)?\s*,?\s*atlas\b[\s,.!?:-]*(.*)$/i);
  if (!match) return { matched: false, command: '' };
  return { matched: true, command: String(match[1] || '').trim() };
}

// Attach companion methods onto AIService prototype so both createAIService() and tests share them.
AIService.prototype.companionGreeting = async function companionGreeting({ apiKey = '', model = DEFAULTS.model, provider = '', traderName = '', language = 'en', notes = [], memoryBlock = '', appContext = null } = {}) {
  const fallback = buildLocalGreeting({ traderName, language, appContext });
  // Keep OpenCode CLI, paid OpenCode API, and free-tier fast providers local on page load to save latency & quota.
  if (provider === 'opencode' || provider === 'opencode-api' || provider === 'cerebras' || provider === 'groq') {
    return {
      text: fallback,
      model: provider === 'opencode' ? normalizeOpenCodeModel(model || this.model) : normalizeModelForProvider(provider, model || defaultModelFor(provider)),
      live: false,
      provider,
    };
  }
  const key = cleanText(apiKey || this.apiKey || '', 400).trim();
  if (!key) return { text: fallback, model: null, live: false };

  const effectiveModel = cleanText(model || this.model || DEFAULTS.model, 120) || DEFAULTS.model;
  const ctxText = formatAppContext(appContext);
  const sys = companionSystemPrompt({ traderName, language, notes, memoryBlock });
  const prompt = `Greet the trader in 1 short complete plain-text sentence (no markdown asterisks, no ACTION tags). Mention the active symbol or session if open.\n\n${ctxText}`;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
      const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
          'X-Title': 'Backframe',
        },
        body: JSON.stringify({
          model: effectiveModel,
          messages: [{ role: 'system', content: sys }, { role: 'user', content: prompt }],
          temperature: 0.55,
          max_tokens: 180,
          provider: { sort: 'latency' },
          stream: false,
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) return { text: fallback, model: effectiveModel, live: false };
      const json = await res.json().catch(() => null);
      const raw = json?.choices?.[0]?.message?.content || '';
      const { text } = parseCompanionActions(raw);
      return { text: text || fallback, model: json?.model || effectiveModel, live: Boolean(text) };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { text: fallback, model: effectiveModel, live: false };
  }
};

AIService.prototype.companionChat = async function companionChat(userKey, { apiKey = '', model = DEFAULTS.model, provider = '', opencodeEndpoint = DEFAULT_OPENCODE_API_ENDPOINT, opencodeSessionId = '', traderName = '', language = 'en', notes = [], memoryBlock = '', messages = [], appContext = null } = {}) {
  const key = String(userKey || 'local');
  if (this._busy.has(key)) throw new AIError(429, 'busy', 'Wait for the previous reply to finish.');
  const useOpenCode = provider === 'opencode';
  const useOpenCodeApi = provider === 'opencode-api';
  const useDirectFast = provider === 'cerebras' || provider === 'groq';
  const authKey = cleanText(apiKey || this.apiKey || '', 400).trim();
  if (!useOpenCode && !authKey) {
    throw new AIError(400, 'missing_api_key', useOpenCodeApi
      ? 'Add your OpenCode Console or Go API key (oc_sk_...) inside the encrypted AI Vault first.'
      : useDirectFast
        ? `Add your ${providerLabel(provider)} API key inside the encrypted AI Vault first.`
        : 'Add your OpenRouter API key inside the encrypted AI Vault first.');
  }
  // Keep recent 6 messages for crisp, low-latency replies; long-term recall comes from memory/.
  const cleaned = sanitizeHistory(Array.isArray(messages) ? messages.slice(-6) : []);
  if (!cleaned.length) throw new AIError(400, 'bad_messages', 'Please type a message.');

  const effectiveModel = useOpenCode
    ? normalizeOpenCodeModel(model || this.model)
    : useOpenCodeApi
      ? normalizeOpenCodeApiModel(model || DEFAULT_OPENCODE_API_MODEL)
      : useDirectFast
        ? normalizeModelForProvider(provider, model || defaultModelFor(provider))
        : cleanText(model || this.model || DEFAULTS.model, 120) || DEFAULTS.model;
  const ctxText = formatAppContext(appContext);
  const lastIdx = cleaned.length - 1;
  const lastUserText = cleaned[lastIdx].content;
  const isCasual = CASUAL_CHAT_RE.test(lastUserText);
  const sys = companionSystemPrompt({ traderName, language, notes, memoryBlock, includeActions: !isCasual });
  const payloadMessages = [
    { role: 'system', content: sys },
    ...cleaned.slice(0, lastIdx),
    {
      role: 'user',
      content: isCasual
        ? lastUserText
        : `[LIVE CONTEXT]\n${ctxText}\n\n[USER]\n${lastUserText}`,
    },
  ];

  this._busy.add(key);
  try {
    const started = Date.now();
    if (useOpenCode) {
      const prompt = flattenMessagesForOpenCode(payloadMessages);
      let out;
      try {
        out = await runOpenCode({ model: effectiveModel, prompt, timeoutMs: Math.min(this.timeoutMs, 120000) });
      } catch (err) {
        throw toAIError(err);
      }
      const rawReply = out.text || '';
      const parsed = rawReply.trim() ? parseCompanionActions(rawReply) : { text: '', actions: [] };
      let finalText = parsed.text;
      if (!finalText) {
        if (parsed.actions.length) {
          finalText = `Done — applied ${parsed.actions.length} ${parsed.actions.length === 1 ? 'action' : 'actions'} on your workspace.`;
        } else if (isCasual) {
          finalText = buildLocalGreeting({ traderName, language, appContext });
        } else {
          throw new AIError(502, 'empty_reply', 'OpenCode returned an empty reply. Try resending or picking another free model.');
        }
      }
      return {
        text: finalText,
        actions: isCasual ? [] : parsed.actions,
        model: out.model || effectiveModel,
        provider: 'opencode',
        latencyMs: Date.now() - started,
      };
    }
    if (useOpenCodeApi) {
      const out = await runOpenCodeApiChat({
        apiKey: authKey,
        endpoint: opencodeEndpoint,
        model: effectiveModel,
        sessionId: opencodeSessionId,
        messages: payloadMessages,
        temperature: isCasual ? 0.5 : 0.3,
        maxTokens: 1400,
        timeoutMs: Math.min(this.timeoutMs, 60000),
      });
      const parsed = out.text.trim() ? parseCompanionActions(out.text) : { text: '', actions: [] };
      let finalText = parsed.text;
      if (!finalText) {
        if (parsed.actions.length) {
          finalText = `Done — applied ${parsed.actions.length} ${parsed.actions.length === 1 ? 'action' : 'actions'} on your workspace.`;
        } else if (isCasual) {
          finalText = buildLocalGreeting({ traderName, language, appContext });
        } else {
          throw new AIError(502, 'empty_reply', 'OpenCode API returned an empty reply. Try resending or picking another model.');
        }
      }
      return {
        text: finalText,
        actions: isCasual ? [] : parsed.actions,
        model: out.model || effectiveModel,
        provider: 'opencode-api',
        latencyMs: Date.now() - started,
      };
    }
    if (useDirectFast) {
      const out = await runDirectOpenAiChat({
        provider,
        apiKey: authKey,
        model: effectiveModel,
        messages: payloadMessages,
        temperature: isCasual ? 0.5 : 0.3,
        maxTokens: 700,
        timeoutMs: Math.min(this.timeoutMs, 35000),
      });
      const parsed = out.text.trim() ? parseCompanionActions(out.text) : { text: '', actions: [] };
      let finalText = parsed.text;
      if (!finalText) {
        if (parsed.actions.length) {
          finalText = `Done — applied ${parsed.actions.length} ${parsed.actions.length === 1 ? 'action' : 'actions'} on your workspace.`;
        } else if (isCasual) {
          finalText = buildLocalGreeting({ traderName, language, appContext });
        } else {
          throw new AIError(502, 'empty_reply', `${providerLabel(provider)} returned an empty reply.`);
        }
      }
      return {
        text: finalText,
        actions: isCasual ? [] : parsed.actions,
        model: out.model || effectiveModel,
        provider,
        latencyMs: Date.now() - started,
      };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(this.timeoutMs, 35000));
    let res, json, text;
    try {
      res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authKey}`,
          'X-Title': 'Backframe',
        },
        body: JSON.stringify({
          model: effectiveModel,
          messages: payloadMessages,
          temperature: isCasual ? 0.5 : 0.3,
          max_tokens: 1400,
          provider: { sort: 'latency' },
          stream: false,
        }),
        signal: ctrl.signal,
      });
      text = await res.text();
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const msg = cleanText(json?.error?.message || text || `OpenRouter error (${res.status})`, 400);
      throw new AIError(res.status === 401 ? 401 : 502, 'openrouter_error', msg);
    }
    const rawReply = extractChoiceText(json?.choices?.[0]);
    const parsed = rawReply.trim() ? parseCompanionActions(rawReply) : { text: '', actions: [] };

    let finalText = parsed.text;
    if (!finalText) {
      if (parsed.actions.length) {
        finalText = `Done — applied ${parsed.actions.length} ${parsed.actions.length === 1 ? 'action' : 'actions'} on your workspace.`;
      } else if (isCasual) {
        finalText = buildLocalGreeting({ traderName, language, appContext });
      } else {
        throw new AIError(502, 'empty_reply', 'Model returned an empty reply. Try switching to a non-reasoning chat model or resending.');
      }
    }
    return {
      text: finalText,
      actions: isCasual ? [] : parsed.actions,
      model: json?.model || effectiveModel,
      latencyMs: Date.now() - started,
    };
  } finally {
    this._busy.delete(key);
  }
};

AIService.prototype.companionCheckIn = async function companionCheckIn({ apiKey = '', model = DEFAULTS.model, provider = '', traderName = '', language = 'en', notes = [], memoryBlock = '', eventType = 'idle', eventDetail = '', appContext = null } = {}) {
  const fallback = buildLocalCheckIn({ eventType, eventDetail, traderName, language, appContext });
  // Keep OpenCode CLI, paid OpenCode API, and free-tier fast provider check-ins local.
  if (provider === 'opencode' || provider === 'opencode-api' || provider === 'cerebras' || provider === 'groq') {
    return { text: fallback, model: 'Atlas', live: false, provider };
  }
  const key = cleanText(apiKey || this.apiKey || '', 400).trim();
  if (!key) return { text: fallback, model: 'Atlas', live: false };

  const effectiveModel = cleanText(model || this.model || DEFAULTS.model, 120) || DEFAULTS.model;
  const ctxText = formatAppContext(appContext);
  const sys = companionSystemPrompt({ traderName, language, notes, memoryBlock });
  const eventHint = eventType === 'open_no_sl'
    ? 'The trader has an open position WITHOUT a Stop Loss. Warn them sharply in 1–2 sentences and ask where invalidation sits.'
    : eventType === 'draw_added'
      ? `The trader just added a drawing on the chart${eventDetail ? ` (${eventDetail})` : ''}. Comment concisely vs nearby swing highs/lows and ask ONE sharp question.`
      : eventType === 'chart_changed'
        ? 'The trader just switched symbol or timeframe. Briefly note the bias and ask what setup they want.'
        : 'Brief proactive coaching check-in (1–2 sentences) watching what the trader is doing.';
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
      const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
          'X-Title': 'Backframe',
        },
        body: JSON.stringify({
          model: effectiveModel,
          messages: [
            { role: 'system', content: sys },
            { role: 'user', content: `[CHECK-IN]\n${eventHint}\nNo ACTION tags, no markdown asterisks, max 2 short sentences.\n\n${ctxText}` },
          ],
          temperature: 0.45,
          max_tokens: 130,
          provider: { sort: 'latency' },
          stream: false,
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) return { text: fallback, model: effectiveModel, live: false };
      const json = await res.json().catch(() => null);
      const raw = json?.choices?.[0]?.message?.content || '';
      const { text } = parseCompanionActions(raw);
      return { text: text || fallback, model: json?.model || effectiveModel, live: Boolean(text) };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { text: fallback, model: effectiveModel, live: false };
  }
};

export function createAIService(env = process.env) {
  return new AIService(env);
}
