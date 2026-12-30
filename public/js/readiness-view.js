// Backframe — Readiness & Behavior Analytics Renderer
// Displays the 5-Point Honest Trading Scorecard + Post-Loss/Post-Win Window Analyzer +
// Streak Triggers + Tilt Sizing + Outlier Dependency + Strategy Sample Readiness +
// Rule Adherence & What-If Leak Calculators + Backtest vs Live/Prop/Paper comparison.

import { WINDOW_PRESETS_MIN, SAMPLE_TARGETS } from './readiness.js';
import { SESSIONS } from './metrics.js';

const fmtSigned = (money, v) => {
  const n = Number(v) || 0;
  return `${n > 0 ? '+' : ''}${money(n)}`;
};
const toneOf = (v) => (v > 0 ? 'is-pos' : v < 0 ? 'is-neg' : 'is-flat');
const fmtWinRate = (wr) => (wr == null ? '—' : `${wr.toFixed(1)}%`);
const fmtR = (r) => (r == null ? '—' : `${r > 0 ? '+' : ''}${r.toFixed(2)}R`);
const fmtDate = (ms) => {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
};
const fmtGap = (min) => {
  if (min == null || !Number.isFinite(min)) return '—';
  if (min < 1) return `${Math.round(min * 60)}s`;
  if (min < 60) return `${min.toFixed(0)}m`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
};

function statusBadge(status) {
  if (status === 'pass') return '<span class="rd-badge is-pass">PASS</span>';
  if (status === 'fail') return '<span class="rd-badge is-fail">FAIL</span>';
  return '<span class="rd-badge is-pending">PENDING</span>';
}

function windowCard(title, sub, data, bucketId, expandedBucket, money, esc) {
  const open = expandedBucket === bucketId;
  const riskTxt = data.riskMultiple != null
    ? `${data.riskMultiple.toFixed(2)}× ${data.riskMultiple > 1.25 ? '⚠' : ''}`
    : '—';
  return `
    <article class="rd-win-card ${bucketId === 'afterLoss' || bucketId === 'afterLossStreak' ? 'is-risk' : bucketId === 'afterWin' || bucketId === 'afterWinStreak' ? 'is-euphoria' : 'is-calm'}">
      <div class="rd-win-head">
        <div>
          <h4>${esc(title)}</h4>
          <small>${esc(sub)}</small>
        </div>
        <span class="rd-count num">${data.total}T</span>
      </div>
      <div class="rd-win-main num ${toneOf(data.netPnl)}">${fmtSigned(money, data.netPnl)}</div>
      <div class="rd-win-meta">
        <span><b>${data.wins}W</b> / <b>${data.losses}L</b>${data.be ? ` / ${data.be}B` : ''}</span>
        <span>WR <b>${fmtWinRate(data.winRate)}</b></span>
        <span>Avg R <b>${fmtR(data.avgR)}</b></span>
        <span>Size <b>${riskTxt}</b></span>
      </div>
      ${data.netWithout != null ? `
        <div class="rd-win-cf">
          <span>P&amp;L without these:</span>
          <strong class="num ${toneOf(data.netWithout)}">${fmtSigned(money, data.netWithout)}</strong>
        </div>` : ''}
      ${data.total > 0 ? `
        <button type="button" class="rd-expand-btn" data-rd-expand="${esc(bucketId)}" aria-expanded="${open}">
          ${open ? 'Hide trades ▲' : `View ${data.total} trade${data.total === 1 ? '' : 's'} ▼`}
        </button>` : ''}
      ${open && data.trades.length ? `
        <div class="rd-trade-mini">
          ${data.trades.slice().reverse().slice(0, 25).map((item) => {
            const t = item.trade;
            return `<div class="rd-trade-row">
              <span class="mono">${esc(t.symbol)}</span>
              <span class="rd-muted">${fmtGap(item.gapMin)} after ${item.prevOutcome || '—'}</span>
              <span class="rd-muted">${item.riskRatio != null ? `${item.riskRatio.toFixed(1)}×` : '—'}</span>
              <strong class="num ${toneOf(t.pnl)}">${fmtSigned(money, t.pnl)}</strong>
            </div>`;
          }).join('')}
        </div>` : ''}
    </article>
  `;
}

export function renderReadinessTabHtml({ report, ui, esc, money, svgIcon }) {
  const { scorecard, postTrade, sample, outlier, discipline, modeCompare, rules } = report;
  const active = postTrade.active;
  const pctScore = Math.round((scorecard.passed / scorecard.outOf) * 100);
  const ringTone = scorecard.passed >= 4 ? 'is-pass' : scorecard.passed >= 2 ? 'is-warn' : 'is-fail';

  const ruleRows = discipline.rules.map((r) => `
    <div class="rd-rule-row ${r.enabled ? '' : 'is-off'}">
      <div class="rd-rule-info">
        <strong>${esc(r.label)}</strong>
        <small>${!r.enabled ? 'Disabled' : r.checked === 0 ? 'No matching opportunities' : `${r.checked - r.broken}/${r.checked} followed · ${r.broken} broken`}</small>
      </div>
      <div class="rd-rule-bar">
        <i style="width:${r.followedPct == null ? 0 : r.followedPct}%" class="${r.followedPct == null ? '' : r.followedPct >= 80 ? 'is-pass' : r.followedPct >= 60 ? 'is-warn' : 'is-fail'}"></i>
      </div>
      <span class="rd-rule-pct num">${r.followedPct == null ? '—' : `${r.followedPct.toFixed(0)}%`}</span>
      <span class="rd-rule-cost num ${toneOf(r.brokenPnl)}">${r.broken > 0 ? fmtSigned(money, r.brokenPnl) : '—'}</span>
    </div>
  `).join('');

  const whatIfItems = [
    ['Actual Net P&L', discipline.whatIf.actualNet, null],
    [`Skip ${rules.windowMin}m post-loss`, discipline.whatIf.noCooldownNet, discipline.whatIf.noCooldownDelta],
    [`Stop after -${rules.dailyLossPct}% daily loss`, discipline.whatIf.dailyCapNet, discipline.whatIf.dailyCapDelta],
    [`Cap at ${rules.maxTradesPerDay} trades/day`, discipline.whatIf.maxTradesNet, discipline.whatIf.maxTradesDelta],
    [`Skip >${rules.tiltRiskMultiple}× tilt sizing`, discipline.whatIf.noTiltSizeNet, discipline.whatIf.noTiltSizeDelta],
    ['Clean rule-only trades', discipline.whatIf.cleanOnlyNet, discipline.whatIf.cleanOnlyDelta],
  ];

  const challengePct = Math.min(100, Math.round((discipline.lastNClean / Math.max(1, discipline.cleanChallengeTarget)) * 100));

  return `
    <div class="rd-wrap">
      <!-- 1) Honest X / 5 Readiness Scorecard -->
      <section class="fxr-card rd-hero">
        <div class="rd-hero-left">
          <div class="rd-score-ring ${ringTone}" style="--p:${pctScore}%">
            <div>
              <strong class="num">${scorecard.passed}/${scorecard.outOf}</strong>
              <span>SCORE</span>
            </div>
          </div>
          <div class="rd-hero-copy">
            <span class="rd-kicker">Trading Readiness Audit · ${report.totalTrades} closed trades</span>
            <h2>${esc(scorecard.verdict)}</h2>
            <p>${scorecard.passed} passed · ${scorecard.failed} failed · ${scorecard.pending} waiting for data. Based strictly on your logged trades — zero guessed metrics.</p>
          </div>
        </div>
        <button type="button" class="fxr-pill-dark" id="rd-toggle-rules">
          ${svgIcon('filter', 14)}<span>${ui.rulesOpen ? 'Hide Thresholds' : 'Configure Rules'}</span>
        </button>
      </section>

      <!-- Rule Configuration Drawer -->
      <section class="fxr-card rd-config" ${ui.rulesOpen ? '' : 'hidden'}>
        <div class="rd-config-grid">
          <label>Cooldown Window (min)
            <select id="rd-opt-window">
              ${WINDOW_PRESETS_MIN.map((m) => `<option value="${m}" ${rules.windowMin === m ? 'selected' : ''}>${m < 60 ? `${m}m` : `${m / 60}h`} (${m} min)</option>`).join('')}
            </select>
          </label>
          <label>Strategy Sample Target
            <select id="rd-opt-sample">
              ${SAMPLE_TARGETS.map((n) => `<option value="${n}" ${rules.sampleTarget === n ? 'selected' : ''}>${n} trades</option>`).join('')}
            </select>
          </label>
          <label>Remove Top N Wins
            <select id="rd-opt-outlier">
              ${[1, 2, 3, 5].map((n) => `<option value="${n}" ${rules.outlierCount === n ? 'selected' : ''}>Top ${n} trade${n > 1 ? 's' : ''}</option>`).join('')}
            </select>
          </label>
          <label>Max Trades / Day (0 = off)
            <input id="rd-opt-maxday" type="number" min="0" max="50" step="1" value="${rules.maxTradesPerDay}">
          </label>
          <label>Daily Loss Cap % (0 = off)
            <input id="rd-opt-dailyloss" type="number" min="0" max="50" step="0.5" value="${rules.dailyLossPct}">
          </label>
          <label>Tilt Size Cap (× median risk)
            <input id="rd-opt-tilt" type="number" min="0" max="10" step="0.1" value="${rules.tiltRiskMultiple}">
          </label>
          <label>Rule Compliance Target %
            <input id="rd-opt-compliance" type="number" min="50" max="100" step="5" value="${rules.minCompliancePct}">
          </label>
          <label class="rd-check-label">
            <input id="rd-opt-sl" type="checkbox" ${rules.requireSl ? 'checked' : ''}>
            <span>Require Initial Stop Loss</span>
          </label>
        </div>
        <div class="rd-config-sessions">
          <span>Allowed sessions:</span>
          <div class="rd-sess-chips">
            ${SESSIONS.map((s) => `<button type="button" class="fxr-day-pill ${rules.allowedSessions.includes(s.id) ? 'on' : ''}" data-rd-sess="${esc(s.id)}">${esc(s.label)}</button>`).join('')}
          </div>
          <button type="button" class="fxr-pill-blue" id="rd-save-rules">Apply &amp; Save</button>
        </div>
      </section>

      <!-- 5-Test Overview Strip -->
      <section class="rd-tests-grid">
        ${scorecard.tests.map((t) => `
          <div class="rd-test-pill is-${t.status}">
            <div class="rd-test-top">
              <span class="rd-test-num">TEST ${t.num}</span>
              ${statusBadge(t.status)}
            </div>
            <strong>${esc(t.title)}</strong>
            <p>${esc(t.detail)}</p>
          </div>
        `).join('')}
      </section>

      <!-- 2) Test 1: Post-Loss & Post-Win Window Analyzer (Core Request!) -->
      <section class="fxr-card">
        <div class="fxr-card-head" style="flex-wrap:wrap;gap:10px;">
          <div>
            <h3 class="fxr-card-title">Test 1 · Post-Trade Window Behavior (Revenge &amp; Euphoria Check)</h3>
            <span class="fxr-muted">Entries taken within <b>${rules.windowMin} min</b> after a loss or win · baseline median risk: ${report.medianRisk == null ? '—' : money(report.medianRisk)}</span>
          </div>
          <div class="rd-win-pills" role="group" aria-label="Post-trade window">
            ${WINDOW_PRESETS_MIN.map((m) => `<button type="button" class="fxr-gran-btn ${rules.windowMin === m ? 'on' : ''}" data-rd-window="${m}">${m < 60 ? `${m}m` : `${m / 60}h`}</button>`).join('')}
          </div>
        </div>

        ${active.missingTimeCount > 0 ? `<p class="rd-note">Note: ${active.missingTimeCount} trade(s) are missing separate open/close timestamps; cooldown math counts only ${active.timedPairs} timestamped pair(s).</p>` : ''}

        <div class="rd-win-grid">
          ${windowCard(`After 1 Loss (≤${rules.windowMin}m)`, 'Revenge / recovery impulse trades', active.afterLoss, 'afterLoss', ui.expandedBucket, money, esc)}
          ${windowCard(`After 1 Win (≤${rules.windowMin}m)`, 'Overconfidence / profit give-back', active.afterWin, 'afterWin', ui.expandedBucket, money, esc)}
          ${windowCard(`After 2+ Losses (≤${rules.windowMin}m)`, 'Tilt streak entries', active.afterLossStreak, 'afterLossStreak', ui.expandedBucket, money, esc)}
          ${windowCard(`After 2+ Wins (≤${rules.windowMin}m)`, 'Euphoria streak entries', active.afterWinStreak, 'afterWinStreak', ui.expandedBucket, money, esc)}
          ${windowCard(`Calm / Spaced (>${rules.windowMin}m)`, 'Baseline disciplined pacing', active.calm, 'calm', ui.expandedBucket, money, esc)}
        </div>

        <div class="fxr-table-wrap" style="margin-top:14px;">
          <table class="fxr-table rd-matrix">
            <thead>
              <tr>
                <th>Window</th>
                <th>After Loss Count</th>
                <th>After Loss WR</th>
                <th>After Loss P&amp;L</th>
                <th>Loss Size ×</th>
                <th>After Win Count</th>
                <th>After Win WR</th>
                <th>After Win P&amp;L</th>
                <th>Win Size ×</th>
              </tr>
            </thead>
            <tbody>
              ${postTrade.matrix.map((row) => `
                <tr class="${row.windowMin === rules.windowMin ? 'is-active' : ''}">
                  <td class="mono"><b>${row.windowMin < 60 ? `${row.windowMin}m` : `${row.windowMin / 60}h`}</b></td>
                  <td class="num">${row.afterLoss.total} (${row.afterLoss.wins}W/${row.afterLoss.losses}L)</td>
                  <td class="num">${fmtWinRate(row.afterLoss.winRate)}</td>
                  <td class="num ${toneOf(row.afterLoss.netPnl)}">${fmtSigned(money, row.afterLoss.netPnl)}</td>
                  <td class="num">${row.afterLoss.riskMultiple == null ? '—' : `${row.afterLoss.riskMultiple.toFixed(2)}×`}</td>
                  <td class="num">${row.afterWin.total} (${row.afterWin.wins}W/${row.afterWin.losses}L)</td>
                  <td class="num">${fmtWinRate(row.afterWin.winRate)}</td>
                  <td class="num ${toneOf(row.afterWin.netPnl)}">${fmtSigned(money, row.afterWin.netPnl)}</td>
                  <td class="num">${row.afterWin.riskMultiple == null ? '—' : `${row.afterWin.riskMultiple.toFixed(2)}×`}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>

      <!-- 3) Test 2 (Sample Size) & Test 3 (Best-2 Outlier Test) side by side -->
      <div class="fxr-grid-2">
        <section class="fxr-card">
          <div class="fxr-card-head">
            <div>
              <h3 class="fxr-card-title">Test 2 · Sample Size &amp; Strategy Readiness</h3>
              <span class="fxr-muted">Target: ${sample.target}+ trades · switches: ${sample.stratSwitches} (${sample.strategyHopRatePct}%)</span>
            </div>
            ${statusBadge(scorecard.tests[1].status)}
          </div>
          ${sample.strategies.length ? `
            <div class="rd-strat-list">
              ${sample.strategies.map((st) => `
                <div class="rd-strat-item">
                  <div class="rd-strat-head">
                    <strong>${esc(st.name)}</strong>
                    <span class="rd-badge ${st.status === 'validated' ? 'is-pass' : st.status === 'building' ? 'is-pending' : 'is-fail'}">${st.status.toUpperCase()}</span>
                  </div>
                  <div class="rd-prog"><i style="width:${st.progressPct}%"></i></div>
                  <div class="rd-strat-meta num">
                    <span>${st.total}/${sample.target} trades</span>
                    <span>WR ${fmtWinRate(st.winRate)}</span>
                    <span>PF ${st.profitFactor == null ? '—' : st.profitFactor.toFixed(2)}</span>
                    <span class="${toneOf(st.netPnl)}">${fmtSigned(money, st.netPnl)}</span>
                  </div>
                </div>
              `).join('')}
            </div>` : '<p class="fxr-muted">No strategy trades yet.</p>'}
        </section>

        <section class="fxr-card">
          <div class="fxr-card-head">
            <div>
              <h3 class="fxr-card-title">Test 3 · Best ${outlier.outlierCount} Trades (Outlier Test)</h3>
              <span class="fxr-muted">Is profit consistent or carried by lucky hits?</span>
            </div>
            ${statusBadge(scorecard.tests[2].status)}
          </div>
          <div class="rd-outlier-kpis">
            <div><span>Raw Net P&amp;L</span><strong class="num ${toneOf(outlier.rawNetPnl)}">${fmtSigned(money, outlier.rawNetPnl)}</strong></div>
            <div><span>Top ${outlier.outlierCount} Removed</span><strong class="num is-neg">-${money(outlier.removedSum)}</strong></div>
            <div><span>Remaining Net P&amp;L</span><strong class="num ${toneOf(outlier.adjustedNetPnl)}">${fmtSigned(money, outlier.adjustedNetPnl)}</strong></div>
            <div><span>Adj. Profit Factor</span><strong class="num">${outlier.adjustedProfitFactor == null ? '—' : outlier.adjustedProfitFactor.toFixed(2)}</strong></div>
            <div><span>Top ${outlier.outlierCount} % of Profit</span><strong class="num">${outlier.shareOfGrossPct.toFixed(1)}%</strong></div>
            <div><span>Adj. Win Rate</span><strong class="num">${fmtWinRate(outlier.adjustedWinRate)}</strong></div>
          </div>
          ${outlier.removedTrades.length ? `
            <div class="rd-trade-mini" style="margin-top:10px;">
              ${outlier.removedTrades.map((t, i) => `
                <div class="rd-trade-row">
                  <span class="mono">#${i + 1} ${esc(t.symbol)}</span>
                  <span class="rd-muted">${esc(t.side.toUpperCase())}</span>
                  <span class="rd-muted">${fmtDate(t.closeTime)}</span>
                  <strong class="num is-pos">${fmtSigned(money, t.pnl)}</strong>
                </div>
              `).join('')}
            </div>` : '<p class="fxr-muted">No winning trades yet to run outlier removal.</p>'}
        </section>
      </div>

      <!-- 4) Test 4: Rule Discipline + What-If Leaks + Clean 25 Trades -->
      <section class="fxr-card">
        <div class="fxr-card-head" style="flex-wrap:wrap;gap:10px;">
          <div>
            <h3 class="fxr-card-title">Test 4 · Rule Adherence &amp; "What-If" Leak Calculator</h3>
            <span class="fxr-muted">${discipline.cleanCount}/${discipline.totalTrades} fully clean trades (${discipline.compliancePct == null ? '—' : `${discipline.compliancePct}%`}) · current clean streak: <b>${discipline.cleanTailStreak}</b></span>
          </div>
          ${statusBadge(scorecard.tests[3].status)}
        </div>

        <div class="rd-challenge">
          <div class="rd-challenge-head">
            <span>Next ${discipline.cleanChallengeTarget} Clean Trades Focus</span>
            <strong class="num">${discipline.lastNClean}/${discipline.cleanChallengeTarget} clean in last ${discipline.lastNCount}</strong>
          </div>
          <div class="rd-prog is-wide"><i style="width:${challengePct}%"></i></div>
        </div>

        <div class="rd-disc-split">
          <div class="rd-rule-list">
            <div class="rd-rule-hdr"><span>Rule</span><span></span><span>Followed</span><span>Broken P&amp;L</span></div>
            ${ruleRows}
          </div>
          <div class="rd-whatif">
            <h4>Counterfactual "What-If" P&amp;L</h4>
            ${whatIfItems.map(([lbl, val, delta]) => `
              <div class="rd-wi-row">
                <span>${esc(lbl)}</span>
                <div class="rd-wi-vals num">
                  <strong class="${toneOf(val)}">${fmtSigned(money, val)}</strong>
                  ${delta != null && Math.abs(delta) > 0.005 ? `<small class="${delta > 0 ? 'is-pos' : 'is-neg'}">(${delta > 0 ? '+' : ''}${money(delta)})</small>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      </section>

      <!-- 5) Test 5: Backtest vs Live/Prop/Paper Parity -->
      <section class="fxr-card">
        <div class="fxr-card-head">
          <div>
            <h3 class="fxr-card-title">Test 5 · Backtest vs Live / Prop / Paper Comparison</h3>
            <span class="fxr-muted">Spot execution drop-off when real psychology enters.</span>
          </div>
          ${statusBadge(scorecard.tests[4].status)}
        </div>
        <div class="fxr-table-wrap">
          <table class="fxr-table">
            <thead>
              <tr>
                <th>Mode</th>
                <th>Trades</th>
                <th>Win Rate</th>
                <th>Profit Factor</th>
                <th>Expectancy</th>
                <th>Max DD</th>
                <th>Avg R</th>
                <th>SL Logged</th>
                <th>1h Post-Loss %</th>
                <th>Net P&amp;L</th>
              </tr>
            </thead>
            <tbody>
              ${modeCompare.modes.map((m) => `
                <tr class="${m.total ? '' : 'is-dim'}">
                  <td><strong>${esc(m.label)}</strong></td>
                  <td class="num">${m.total}</td>
                  <td class="num">${fmtWinRate(m.winRate)}</td>
                  <td class="num">${m.profitFactor == null ? '—' : m.profitFactor.toFixed(2)}</td>
                  <td class="num ${toneOf(m.expectancy)}">${m.total ? fmtSigned(money, m.expectancy) : '—'}</td>
                  <td class="num">${m.total ? `-${m.maxDdPct.toFixed(2)}%` : '—'}</td>
                  <td class="num">${fmtR(m.avgR)}</td>
                  <td class="num">${m.slPct == null ? '—' : `${m.slPct.toFixed(0)}%`}</td>
                  <td class="num">${m.total ? `${m.postLossSharePct.toFixed(1)}%` : '—'}</td>
                  <td class="num ${toneOf(m.netPnl)}">${m.total ? fmtSigned(money, m.netPnl) : '—'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        ${modeCompare.parityGap ? `
          <div class="rd-gap-strip">
            <span><b>${esc(modeCompare.parityGap.liveLabel)} vs ${esc(modeCompare.parityGap.refLabel)} Gap:</b></span>
            <span>WR ${modeCompare.parityGap.winRateDelta == null ? '—' : `${modeCompare.parityGap.winRateDelta >= 0 ? '+' : ''}${modeCompare.parityGap.winRateDelta}pp`}</span>
            <span>Exp ${modeCompare.parityGap.expectancyDelta >= 0 ? '+' : ''}${money(modeCompare.parityGap.expectancyDelta)}</span>
            <span>Max DD ${modeCompare.parityGap.ddDeltaPct >= 0 ? '+' : ''}${modeCompare.parityGap.ddDeltaPct}pp</span>
            <span>Revenge Share ${modeCompare.parityGap.revengeDeltaPct >= 0 ? '+' : ''}${modeCompare.parityGap.revengeDeltaPct}pp</span>
          </div>` : `<p class="rd-note" style="margin-top:10px;">Trade in a Prop Challenge, Paper Live, or connected MT5 account alongside Backtesting to unlock the live-vs-backtest gap delta.</p>`}
      </section>
    </div>
  `;
}
