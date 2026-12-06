// The AI Suggestions page: a deterministic, evidence-first review of real trades.
//
// This module does not call the model to produce its numbers. `analysis.js` computes everything
// from recorded trades; this renders it in six sections (overall, repeated mistakes, continue,
// stop, action plan, progress). The optional model narrative is clearly labelled and sits beside
// the computed review, never instead of it.

import { equityAreaSvg } from '../fxr-charts.js';
import { money } from './analysis.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const confChip = (c) => {
  const cls = c === 'high' ? 'high' : c === 'medium' ? 'med' : 'low';
  const label = c === 'high' ? 'High confidence' : c === 'medium' ? 'Medium confidence' : 'Small sample';
  return `<span class="ai-conf ai-conf-${cls}" title="Confidence follows the sample size">${label}</span>`;
};

const pct = (v) => (v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(1)}%`);
const rfmt = (v) => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}R`);

function countWord(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function evidenceLine(f) {
  const ev = f.evidence || [];
  if (!ev.length) return '';
  const items = ev.slice(0, 3).map((t) => `${esc(t.symbol || '')} ${t.side || ''} ${t.time ? new Date(t.time).toISOString().slice(5, 16).replace('T', ' ') : ''} ${t.r != null ? rfmt(t.r) : ''}`.trim());
  return `<div class="ai-evidence"><span>Evidence</span>${items.map((x) => `<code>${x}</code>`).join('')}</div>`;
}

function findingCard(f, index) {
  const severity = f.severity === 'violation' ? 'Rule breach' : f.severity === 'warning' ? 'Warning' : 'Observation';
  return `<article class="ai-sug-item ai-sev-${f.severity}" data-ai-finding="${esc(f.id)}">
    <div class="ai-sug-item-head">
      <span class="ai-sug-index">${index + 1}</span>
      <div class="ai-sug-item-title">
        <b>${esc(f.title)}</b>
        <small>${esc(severity)} · ${countWord(f.sampleSize, 'trade', 'trades')} · sample ${f.sampleSize}</small>
      </div>
      ${confChip(f.confidence)}
    </div>
    <p>${esc(f.detail)}</p>
    <div class="ai-sug-metrics">
      <div><span>Sample</span><b>${f.sampleSize}</b></div>
      <div><span>Actual P&amp;L</span><b class="${f.pnl >= 0 ? 'up' : 'down'}">${money(f.pnl)}</b></div>
      <div><span>Sum R</span><b>${rfmt(f.rSum)}</b></div>
      ${f.rule ? `<div><span>Rule</span><b>${esc(f.rule)}</b></div>` : ''}
    </div>
    ${f.advice ? `<div class="ai-sug-advice"><span>Fix</span>${esc(f.advice)}</div>` : ''}
    ${evidenceLine(f)}
  </article>`;
}

function positiveCard(p, index) {
  return `<article class="ai-sug-item ai-positive">
    <div class="ai-sug-item-head">
      <span class="ai-sug-index">${index + 1}</span>
      <div class="ai-sug-item-title"><b>${esc(p.title)}</b><small>${countWord(p.sampleSize, 'trade', 'trades')} · keep doing this</small></div>
      ${p.confidence ? confChip(p.confidence) : ''}
    </div>
    <p>${esc(p.detail)}</p>
  </article>`;
}

/** A short, factual summary. No model needed. */
export function suggestionsSummary(a) {
  if (!a || !a.sample?.trades) return 'There are no closed trades in this scope yet.';
  const m = a.metrics;
  const worst = a.mistakes?.[0];
  const best = a.positives?.[0];
  const parts = [
    `${a.sample.trades} closed trades, ${pct(m.winRate)} win rate, profit factor ${m.profitFactorLabel}, expectancy ${money(m.expectancy)} per trade.`,
    `Maximum drawdown ${m.maxDdPct.toFixed(2)}% of the running peak.`,
  ];
  if (worst) parts.push(`The largest repeated leak is "${worst.title.toLowerCase()}" (${countWord(worst.sampleSize, 'trade', 'trades')}, ${money(worst.pnl)} actual P&L).`);
  if (best) parts.push(`The clearest strength is "${best.title.toLowerCase()}".`);
  return parts.join(' ');
}

function actionPlan(a) {
  const out = [];
  for (const f of (a.mistakes || []).slice(0, 4)) {
    if (!f.advice) continue;
    out.push({
      action: f.advice,
      target: f.rule ? `Rule: ${f.rule}` : `Reduce "${f.title.toLowerCase()}" from ${f.sampleSize}`,
      measure: `${countWord(f.sampleSize, 'occurrence', 'occurrences')} observed; review again after 20 closed trades.`,
      severity: f.severity,
    });
  }
  const cov = a.coverage || {};
  if (!out.length) {
    out.push({
      action: 'Collect more closed trades before changing the plan.',
      target: 'At least 20 trades in one scope',
      measure: `Current sample: ${a.sample?.trades ?? 0}.`,
      severity: 'info',
    });
  }
  if (cov.unknown?.length) {
    out.push({
      action: 'Fill the data gaps so the next review can check more rules.',
      target: 'Recorded stop/risk on every trade, and load candles for archived sessions',
      measure: cov.unknown.slice(0, 2).join(' '),
      severity: 'info',
    });
  }
  return out;
}

function weeklyTable(weeks) {
  if (!weeks?.length) return '<div class="ai-empty">No weekly history yet.</div>';
  const rows = weeks.slice(-10);
  return `<div class="ai-week-table"><table>
    <thead><tr><th>Week</th><th>Trades</th><th>Win rate</th><th>Avg R</th><th>P&amp;L</th></tr></thead>
    <tbody>${rows.map((w) => `<tr>
      <td>${esc(w.week)}</td>
      <td>${w.trades}</td>
      <td>${pct(w.winRate)}</td>
      <td>${rfmt(w.avgR)}</td>
      <td class="${w.pnl >= 0 ? 'up' : 'down'}">${money(w.pnl)}</td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

export function renderSuggestionsHtml({ analysis = null, loading = false, error = null, scope = 'session', narrative = null, narrativeLoading = false, narrativeError = null, rulesText = undefined, rulesStrategyName = null } = {}) {
  if (loading) {
    return `<div class="ai-sug-loading"><div class="spinner"></div><span>Reading closed trades…</span></div>`;
  }
  if (error) {
    return `<div class="ai-sug-error"><b>Could not build the review</b><span>${esc(error)}</span></div>`;
  }
  if (!analysis) {
    return `<div class="ai-empty ai-sug-empty"><b>No review yet</b><span>Open a backtest with closed trades, then refresh.</span></div>`;
  }
  const a = analysis;
  const m = a.metrics;
  if (!a.sample?.trades) {
    return `<div class="ai-empty ai-sug-empty"><b>No closed trades in this scope</b><span>Close a few trades in the replay, then run the review again.</span></div>`;
  }

  const mistakes = a.mistakes || [];
  const stop = mistakes.filter((f) => f.severity === 'violation' || f.severity === 'warning' || f.category === 'risk');
  const plan = actionPlan(a);
  const equity = a.progress?.equity?.length >= 2
    ? equityAreaSvg(a.progress.equity, { height: 210, showXAxis: true, field: 'equity' })
    : '';
  const coverage = a.coverage || {};

  return `<div class="ai-sug">
    <div class="ai-sug-top">
      <div>
        <h2>AI Suggestions</h2>
        <p>Computed from ${countWord(a.sample.trades, 'closed trade', 'closed trades')}${a.sessions?.length ? ` in ${a.sessions.map((s) => esc(s.name)).join(', ')}` : ''}. Every finding shows its sample and actual P&amp;L. No simulated trades.</p>
      </div>
      <div class="ai-sug-scope">
        <button class="btn-ghost ${scope === 'session' ? 'on' : ''}" data-ai-sug-scope="session">This session</button>
        <button class="btn-ghost ${scope === 'all' ? 'on' : ''}" data-ai-sug-scope="all">All sessions</button>
        <button class="btn-primary" data-ai-sug-refresh="1">Refresh review</button>
      </div>
    </div>

    <section class="ai-sug-section" id="ai-sug-a">
      <div class="ai-sug-section-head"><span class="ai-sug-letter">A</span><div><h3>Overall analysis</h3><small>The numbers first, then the main leak and the main strength.</small></div></div>
      <div class="ai-sug-kpis">
        <div><span>Closed trades</span><b>${a.sample.trades}</b></div>
        <div><span>Win rate</span><b>${pct(m.winRate)}</b></div>
        <div><span>Profit factor</span><b>${m.profitFactorLabel}</b></div>
        <div><span>Expectancy</span><b class="${m.expectancy >= 0 ? 'up' : 'down'}">${money(m.expectancy)}</b></div>
        <div><span>Net P&amp;L</span><b class="${m.netPnl >= 0 ? 'up' : 'down'}">${money(m.netPnl)}</b></div>
        <div><span>Max drawdown</span><b class="down">-${m.maxDdPct.toFixed(2)}%</b></div>
      </div>
      <div class="ai-sug-narrative">${esc(suggestionsSummary(a))}</div>
      <div class="ai-sug-model">
        ${narrative
          ? `<div class="ai-sug-model-head"><span class="ai-tag">AI narrative</span><small>Generated from the same evidence; verify against the computed review.</small></div><div class="ai-md">${esc(narrative).replace(/\n/g, '<br>')}</div>`
          : `<div class="ai-sug-model-head"><span class="ai-tag">AI narrative</span><small>Optional written review from the model. The computed review above is the source of truth.</small><button class="btn-ghost" data-ai-sug-narrate="1" ${narrativeLoading ? 'disabled' : ''}>${narrativeLoading ? 'Writing…' : 'Ask the assistant'}</button></div>`}
        ${narrativeError ? `<div class="ai-warn">${esc(narrativeError)}</div>` : ''}
      </div>
    </section>

    <section class="ai-sug-section" id="ai-sug-b">
      <div class="ai-sug-section-head"><span class="ai-sug-letter">B</span><div><h3>Repeated mistakes</h3><small>Ordered by actual P&amp;L. Each count is a rule or behaviour seen in the trades.</small></div></div>
      ${mistakes.length ? mistakes.map(findingCard).join('') : '<div class="ai-empty">No repeated negative pattern with enough evidence yet.</div>'}
    </section>

    <section class="ai-sug-section" id="ai-sug-c">
      <div class="ai-sug-section-head"><span class="ai-sug-letter">C</span><div><h3>Keep doing</h3><small>Behaviours with evidence behind them. Protect these.</small></div></div>
      ${a.positives?.length ? a.positives.map(positiveCard).join('') : '<div class="ai-empty">Not enough trades to confirm a positive habit yet.</div>'}
    </section>

    <section class="ai-sug-section" id="ai-sug-d">
      <div class="ai-sug-section-head"><span class="ai-sug-letter">D</span><div><h3>Stop doing</h3><small>Rule breaches and risk behaviours to remove from the process.</small></div></div>
      ${stop.length ? stop.map(findingCard).join('') : '<div class="ai-empty">No rule breach or risk behaviour found in this sample.</div>'}
    </section>

    <section class="ai-sug-section" id="ai-sug-e">
      <div class="ai-sug-section-head"><span class="ai-sug-letter">E</span><div><h3>Action plan</h3><small>Concrete changes with a target and a way to measure them.</small></div></div>
      <div class="ai-plan">${plan.map((p, i) => `<div class="ai-plan-item">
        <span class="ai-plan-num">${i + 1}</span>
        <div><b>${esc(p.action)}</b><small>${esc(p.target)}</small><em>${esc(p.measure)}</em></div>
      </div>`).join('')}</div>
    </section>

    <section class="ai-sug-section" id="ai-sug-f">
      <div class="ai-sug-section-head"><span class="ai-sug-letter">F</span><div><h3>Historical progress</h3><small>Equity from closed trades; weekly win rate and average R.</small></div></div>
      <div class="ai-sug-chart">${equity || '<div class="ai-empty">Not enough closed trades for a curve.</div>'}</div>
      <div class="ai-progress-row">
        <div><span>Direction</span><b class="${a.progress?.direction === 'improving' ? 'up' : a.progress?.direction === 'worsening' ? 'down' : ''}">${esc(a.progress?.direction || 'unknown')}</b></div>
        <div class="ai-progress-detail">${esc(a.progress?.detail || '')}</div>
      </div>
      ${weeklyTable(a.progress?.weeks || [])}
    </section>

    <section class="ai-sug-section ai-sug-coverage">
      <div class="ai-sug-section-head"><span class="ai-sug-letter">i</span><div><h3>Coverage &amp; confidence</h3><small>What the review could check, and what it could not.</small></div></div>
      <p>Rule source: <b>${esc(coverage.ruleSource === 'json' ? 'structured strategy rules' : coverage.ruleSource === 'text' ? 'parsed from the strategy text' : 'no strategy rules — default checks only')}</b>. ${coverage.evaluated?.length ? esc(coverage.evaluated.slice(0, 4).join(' ')) : ''}</p>
      ${coverage.parsedRules && Object.keys(coverage.parsedRules).length
        ? `<div class="ai-rule-chips">${Object.entries(coverage.parsedRules).map(([k, v]) => `<code>${esc(k)}: ${esc(Array.isArray(v) ? v.join(', ') : v)}</code>`).join('')}</div>`
        : ''}
      ${coverage.unparsed?.length ? `<p class="ai-warn">Not measurable from the strategy text: ${esc(coverage.unparsed.join(' '))}</p>` : ''}
      ${coverage.unknown?.length ? `<ul class="ai-unknown">${coverage.unknown.map((u) => `<li>${esc(u)}</li>`).join('')}</ul>` : ''}
      ${rulesText !== undefined ? `<details class="ai-rule-edit">
        <summary>Edit the rules used above</summary>
        <p>Write plain rules (“risk 1% per trade, max 2 trades per day, stop after 3 losses”) or a JSON object with the keys shown above. The review re-runs with the new text.</p>
        <textarea data-ai-rule-text rows="4" spellcheck="false">${esc(rulesText)}</textarea>
        <div class="ai-rule-actions">
          <button type="button" class="btn-ghost" data-ai-rule-save="1">Save rules</button>
          <span>Stored on ${esc(rulesStrategyName || 'this session')} and used by Observation and the review.</span>
        </div>
      </details>` : ''}
      <p class="ai-fineprint">Confidence is a sample-size label, not a probability of profit. A short sample can look strong or weak by chance. This page is education inside a simulator and never places orders.</p>
    </section>
  </div>`;
}

/** Binds scope/refresh/narrative controls inside a container. */
export function bindSuggestions(root, handlers = {}) {
  if (!root) return;
  root.querySelectorAll('[data-ai-sug-scope]').forEach((b) => b.addEventListener('click', () => handlers.onScope?.(b.dataset.aiSugScope)));
  root.querySelectorAll('[data-ai-sug-refresh]').forEach((b) => b.addEventListener('click', () => handlers.onRefresh?.()));
  root.querySelectorAll('[data-ai-sug-narrate]').forEach((b) => b.addEventListener('click', () => handlers.onNarrate?.()));
  root.querySelectorAll('[data-ai-rule-save]').forEach((b) => b.addEventListener('click', () => {
    const text = root.querySelector('[data-ai-rule-text]')?.value ?? '';
    handlers.onSaveRules?.(text, b);
  }));
}
