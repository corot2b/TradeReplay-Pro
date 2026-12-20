// Minimal client & view for Dashboard -> Analytics -> "Ask AI to Improve"

import { apiUrl, dataMode, isRemoteServer } from './env.js';
import { getAuthHeaders } from './backend-sync.js';
import { sessionOfHour, tzParts } from './metrics.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function getAiStatus(force = false) {
  try {
    if ((await dataMode()) !== 'server') {
      return { ok: false, error: 'Connect to the Backframe server to use Atlas AI Coach.' };
    }
    const r = await fetch(apiUrl(`api/ai/status${force ? '?force=1' : ''}`), {
      credentials: isRemoteServer() ? 'omit' : 'same-origin',
      headers: getAuthHeaders(),
    });
    const data = await r.json().catch(() => null);
    return data || { ok: false, error: `AI status unavailable (${r.status})` };
  } catch (e) {
    return { ok: false, error: e.message || 'AI status unavailable' };
  }
}

export async function sendAiImproveChat({ messages, context }) {
  if ((await dataMode()) !== 'server') {
    throw new Error('AI Coach requires the Backframe server with your encrypted OpenRouter key.');
  }
  const r = await fetch(apiUrl('api/ai/chat'), {
    method: 'POST',
    credentials: isRemoteServer() ? 'omit' : 'same-origin',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify({ messages, context }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error || `Request failed (${r.status})`);
  return data;
}

export function buildAnalyticsAiContext(am, session = null, strategy = null) {
  const trades = Array.isArray(am?.trades) ? am.trades : [];
  const tz = am?.timeZone || 'UTC';
  const packRow = (r) => (r ? {
    label: r.label,
    trades: Number(r.total) || 0,
    wins: Number(r.wins) || 0,
    losses: Number(r.losses) || 0,
    winRatePct: r.pct == null ? null : Number(r.pct.toFixed(1)),
    pnl: Number((Number(r.pnl) || 0).toFixed(2)),
  } : null);
  const sortedSess = [...(am?.bySession || [])].filter((r) => (r?.total || 0) > 0).sort((a, b) => (b.pnl || 0) - (a.pnl || 0));
  const sortedPairs = [...(am?.bySymbol || [])].filter((r) => (r?.total || 0) > 0).sort((a, b) => (b.pnl || 0) - (a.pnl || 0));

  return {
    scope: session ? session.name : 'Selected analytics scope',
    strategy: strategy ? { name: strategy.name, rules: strategy.rules || '' } : null,
    summary: {
      totalTrades: trades.length,
      wins: Number(am?.winCount || 0),
      losses: Number(am?.lossCount || 0),
      breakeven: Number(am?.beCount || 0),
      winRatePct: am?.winRate == null ? null : Number(am.winRate.toFixed(1)),
      profitFactor: am?.profitFactor == null ? null : Number(am.profitFactor.toFixed(2)),
      payoffRatio: am?.payoffRatio == null ? null : Number(am.payoffRatio.toFixed(2)),
      expectancy: Number((am?.expectancy || 0).toFixed(2)),
      netPnl: Number((am?.netPnl || 0).toFixed(2)),
      maxDrawdownPct: Number((am?.maxDdPct || 0).toFixed(2)),
      avgWin: Number((am?.avgWin || 0).toFixed(2)),
      avgLoss: Number((am?.avgLoss || 0).toFixed(2)),
      avgR: am?.avgR == null ? null : Number(am.avgR.toFixed(2)),
      rCount: Number(am?.rCount || 0),
    },
    bestSession: packRow(sortedSess[0] || null),
    worstSession: sortedSess.length > 1 ? packRow(sortedSess[sortedSess.length - 1]) : null,
    bestSymbol: packRow(sortedPairs[0] || null),
    worstSymbol: sortedPairs.length > 1 ? packRow(sortedPairs[sortedPairs.length - 1]) : null,
    recentTrades: trades.slice(-20).map((t) => {
      const ts = t.openTime || t.closeTime;
      return {
        symbol: t.symbol,
        side: t.side,
        pnl: Number((Number(t.pnl) || 0).toFixed(2)),
        r: t.risk ? Number((t.pnl / t.risk).toFixed(2)) : null,
        hasInitialStop: !!t.risk,
        session: ts ? sessionOfHour(tzParts(ts, tz).hour).label : null,
      };
    }),
  };
}

export function renderAnalyticsAiHtml({ status = null, messages = [], busy = false, am = null } = {}) {
  const tradesCount = am?.trades?.length || 0;
  const wr = (am?.winRate || 0).toFixed(1);
  const pf = am?.profitFactor == null ? '—' : am.profitFactor.toFixed(2);
  const net = Number(am?.netPnl || 0);
  const dd = (am?.maxDdPct || 0).toFixed(2);

  const srcTag = status?.keySource === 'vault' ? ' · Vault' : '';
  const statusHtml = status?.ok
    ? `<span class="ai-status-pill online">● ${esc(status.model)}${srcTag} ready</span>`
    : `<span class="ai-status-pill offline">● ${esc(status?.error || 'Checking AI Vault…')}</span>`;

  const threadHtml = messages.length
    ? messages.map((m) => `<div class="ai-chat-msg ai-chat-${esc(m.role)}">
        <div class="ai-chat-meta"><b>${m.role === 'user' ? 'You' : m.role === 'error' ? 'Notice' : esc(m.model || 'AI Coach')}</b>${m.latencyMs ? `<span>${(m.latencyMs / 1000).toFixed(1)}s</span>` : ''}</div>
        <div class="ai-chat-body">${esc(m.content).replace(/\n/g, '<br>')}</div>
      </div>`).join('')
    : `<div class="ai-chat-empty">
        <p>Chat with the AI about your trades, what went wrong, and what to fix next. Uses your real Analytics metrics and <code>AGENT.md</code> guidelines.</p>
      </div>`;

  return `<div class="ai-improve-wrap">
    <div class="ai-improve-head">
      <div>
        <h3>Ask AI to Improve</h3>
        <small>${tradesCount} trades · ${wr}% WR · PF ${pf} · Net ${net >= 0 ? '+' : '-'}$${Math.abs(net).toFixed(2)} · Max DD -${dd}%</small>
      </div>
      <div class="ai-improve-actions">
        ${statusHtml}
        <button type="button" class="btn-ghost" data-ai-clear>Clear chat</button>
      </div>
    </div>

    <div class="ai-quick-prompts">
      <button type="button" data-ai-q="Review my performance: what am I doing right, what went wrong, and what should I fix first?">Full review &amp; what to fix</button>
      <button type="button" data-ai-q="Where are my biggest losses coming from and why did my drawdown happen?">Why did losses happen?</button>
      <button type="button" data-ai-q="Which session or symbol should I stop trading or focus on?">Best &amp; worst sessions/pairs</button>
      <button type="button" data-ai-q="Give me a concrete 3-step plan for my next 10 backtest trades.">Next 10-trade plan</button>
    </div>

    <div class="ai-chat-thread" data-ai-thread>
      ${threadHtml}
      ${busy ? '<div class="ai-chat-thinking">Analyzing your trades…</div>' : ''}
    </div>

    <form class="ai-chat-form" data-ai-form>
      <input type="text" data-ai-input placeholder="Ask what you did wrong, what you want to fix, or how to improve…" autocomplete="off" ${busy ? 'disabled' : ''}>
      <button type="submit" class="btn-primary" ${busy ? 'disabled' : ''}>${busy ? 'Sending…' : 'Ask AI'}</button>
    </form>
  </div>`;
}
