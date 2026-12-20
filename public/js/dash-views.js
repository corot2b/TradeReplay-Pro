// Pure HTML renderers for Overview, Session Detail, Analytics Filter Bar, Performance, Drawdown, Prop & Education.
import {
  equityAreaSvg, sparklineSvg, profitFactorRingSvg, donutSvg, dualRingDonutSvg,
  radarSvg, bilateralBarSvg, verticalColumnSvg, drawdownBarSvg, divergingRowsSvg,
} from './fxr-charts.js';
import { SESSIONS, WEEKDAYS } from './metrics.js';
import {
  COMMON_TIMEZONES, formatHoldDuration, formatReplaySpan, remainingDaysInfo,
} from './dash-filters.js';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function renderOverviewHtml({
  d, m, s, sessions, journal = [], overviewScope, overviewRange,
  sessionSearch, sessionFilterType, sessionSort, expandedSessions, streak,
  subnavHtml, svgIcon, esc, money, displayTicker,
}) {
  const days = d.daysCount || Object.keys(s?.days || {}).length;
  const fmtSpanHtml = (secs) => {
    const n = Math.max(0, Math.floor(Number(secs) || 0));
    if (!n) return '0<span class="bf-unit">m</span>';
    if (n < 60) return `${n}<span class="bf-unit">s</span>`;
    if (n < 3600) return `${Math.floor(n / 60)}<span class="bf-unit">m</span>`;
    const dNum = Math.floor(n / 86400);
    const hNum = Math.floor((n % 86400) / 3600);
    const mNum = Math.floor((n % 3600) / 60);
    if (dNum > 0) return `${dNum}<span class="bf-unit">d</span> ${hNum}<span class="bf-unit">h</span>`;
    return `${hNum}<span class="bf-unit">h</span> ${mNum}<span class="bf-unit">m</span>`;
  };

  const monthEntries = Object.entries(d.months || {}).sort(([a], [b]) => a.localeCompare(b));
  const timeCols = monthEntries.map(([ym, ms]) => {
    const hrs = Number(((ms || 0) / 3600000).toFixed(2));
    return {
      label: ym,
      shortLabel: ym,
      val: hrs,
      display: formatReplaySpan(Math.round((ms || 0) / 1000)),
    };
  });
  const wrCols = m.byMonth.map((r) => ({
    label: r.label,
    shortLabel: r.label,
    val: r.pct ?? 0,
    display: r.pct == null ? '—' : `${r.pct.toFixed(1)}% (${r.wins}W/${r.losses}L)`,
  }));
  const symMax = Math.max(1, ...m.bySymbol.map((r) => r.total));

  const buyPct = m.buyPct || 0;
  const sellPct = m.sellPct || 0;
  const splitBar = m.trades.length
    ? `<div class="bf-micro-split" title="Buy ${buyPct.toFixed(1)}% / Sell ${sellPct.toFixed(1)}%"><span class="buy" style="width:${buyPct.toFixed(1)}%"></span><span class="sell" style="width:${sellPct.toFixed(1)}%"></span></div>
       <span class="bf-metric-sub">${buyPct.toFixed(0)}% buy · ${sellPct.toFixed(0)}% sell</span>`
    : '<span class="bf-metric-sub">No closed trades</span>';

  const q = String(sessionSearch || '').trim().toLowerCase();
  const filteredSessions = sessions.filter((item) => {
    if (sessionFilterType !== 'all' && (item.mode || 'backtest') !== sessionFilterType) return false;
    if (!q) return true;
    return [item.name, item.symbol, item.strategy, item.description]
      .some((f) => String(f || '').toLowerCase().includes(q));
  }).sort((a, b) => {
    if (sessionSort === 'oldest') return (a.createdAt || 0) - (b.createdAt || 0);
    if (sessionSort === 'balance') return (Number(b.balance) || 0) - (Number(a.balance) || 0);
    if (sessionSort === 'trades') return (b.trades?.length || 0) - (a.trades?.length || 0);
    return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
  });

  const pnlTone = m.pnl > 0 ? 'is-up' : m.pnl < 0 ? 'is-down' : '';
  const fmtSessionDates = (item) => {
    const start = item.startDate ? esc(item.startDate.slice(0, 10)) : new Date(item.createdAt).toLocaleDateString();
    const end = item.endDate ? ` – ${esc(item.endDate.slice(0, 10))}` : '';
    return `${start}${end}`;
  };

  // Active session metrics
  const actTrades = s?.trades || [];
  const actNet = actTrades.reduce((sum, tr) => sum + (Number(tr.pnl) || 0), 0);
  const actStart = Number(s?.balance) || 0;
  const actBal = actStart + actNet;
  const actPct = actStart > 0 ? (actNet / actStart) * 100 : 0;
  const actTone = actNet > 0 ? 'is-up' : actNet < 0 ? 'is-down' : '';
  const actSign = actNet > 0 ? '+' : '';
  const actRem = s ? remainingDaysInfo(s) : { pct: null, label: '' };

  // Desk-wide real stats (no mock numbers)
  const btCount = sessions.filter((x) => (x.mode || 'backtest') !== 'prop').length;
  const propCount = sessions.filter((x) => x.mode === 'prop').length;
  const totalTradesAll = sessions.reduce((sum, x) => sum + (x.trades?.length || 0), 0);
  const jList = Array.isArray(journal) ? journal : [];
  const jVoiceCount = jList.reduce((sum, e) => sum + (Array.isArray(e?.voiceNotes) ? e.voiceNotes.length : 0), 0);
  const jLatest = jList[0] || null;
  const memSnap = typeof window !== 'undefined' && window.__bfAiCompanion?.getMemorySummary
    ? window.__bfAiCompanion.getMemorySummary()
    : { rulesCount: 0, levelsCount: 0, exchangesCount: 0 };
  const voiceSnap = typeof window !== 'undefined' && window.__bfAiCompanion?.getVoiceSettings
    ? window.__bfAiCompanion.getVoiceSettings()
    : null;
  const activeVoiceHit = voiceSnap?.voices?.find((v) => v.id === voiceSnap.voice);
  const voiceLabel = voiceSnap
    ? (voiceSnap.engine === 'local' ? `${activeVoiceHit?.name || voiceSnap.voice} · 24 kHz` : 'Browser Speech')
    : 'Kitten TTS 2 Pico';

  const scopeLabel = overviewScope === 'selected' && s
    ? s.name
    : overviewScope === 'backtest'
      ? 'All backtesting'
      : overviewScope === 'prop'
        ? 'All prop challenges'
        : 'All sessions';

  return `
    ${subnavHtml}

    <!-- Compact Command Header -->
    <section class="bf-desk-header" aria-label="Active trading session">
      <div class="bf-desk-header-left">
        <div class="bf-desk-eyebrow">
          <span class="bf-live-tag">${s?.mode === 'prop' ? 'PROP CHALLENGE' : 'ACTIVE BACKTEST'}</span>
          <span class="mono">${s ? `${esc(displayTicker(s.symbol))} · ${esc(s.tf || '15m')}` : 'NO SESSION'}</span>
          <span>${esc(s?.strategy || 'Discretionary')}</span>
          ${s?.startDate ? `<span class="bf-desk-date">Started ${esc(s.startDate.slice(0, 10))}</span>` : ''}
        </div>
        <h1 class="bf-desk-title">${s ? esc(s.name) : 'Backframe Desk'}</h1>
        ${actRem.pct != null ? `
          <div class="bf-desk-prog" title="${esc(actRem.label)}">
            <i><b style="width:${actRem.pct.toFixed(1)}%"></b></i>
            <span>${esc(actRem.label)}</span>
          </div>
        ` : ''}
      </div>
      <div class="bf-desk-header-right">
        ${s ? `
          <div class="bf-desk-equity">
            <span class="bf-desk-eq-lbl">Session Equity</span>
            <div class="bf-desk-eq-val mono">${money(actBal)}</div>
            <div class="bf-desk-eq-delta mono ${actTone}">${actSign}${money(actNet)} (${actPct >= 0 ? '+' : ''}${actPct.toFixed(2)}%)</div>
          </div>
        ` : ''}
        <div class="bf-desk-ctas">
          ${s ? `<button type="button" class="bf-btn-primary" data-launch="${esc(s.id)}">${svgIcon('play', 12)}<span>Resume Chart</span></button>` : ''}
          <button type="button" class="bf-btn-outline" data-fxr-act="new-backtest">${svgIcon('plus', 13)}<span>New Session</span></button>
        </div>
      </div>
    </section>

    <!-- Solid Surface 5-Metric Ledger Strip -->
    <section class="bf-kpi-panel" aria-label="Performance metrics">
      <div class="bf-kpi-top">
        <span class="bf-kpi-scope">Summary · <strong>${esc(scopeLabel)}</strong></span>
        <div class="bf-ribbon-controls">
          <select class="bf-bare-select" id="fxr-ov-scope" aria-label="Overview scope">
            <option value="selected" ${overviewScope === 'selected' ? 'selected' : ''}>Selected Session</option>
            <option value="backtest" ${overviewScope === 'backtest' ? 'selected' : ''}>Backtesting</option>
            <option value="prop" ${overviewScope === 'prop' ? 'selected' : ''}>Prop Firm</option>
            <option value="all" ${overviewScope === 'all' ? 'selected' : ''}>All Sessions</option>
          </select>
          <span class="bf-ctrl-sep" aria-hidden="true">/</span>
          <select class="bf-bare-select" id="fxr-ov-range" aria-label="Overview date range">
            <option value="lifetime" ${overviewRange === 'lifetime' ? 'selected' : ''}>Lifetime</option>
            <option value="7d" ${overviewRange === '7d' ? 'selected' : ''}>Last 7d</option>
            <option value="30d" ${overviewRange === '30d' ? 'selected' : ''}>Last 30d</option>
            <option value="90d" ${overviewRange === '90d' ? 'selected' : ''}>Last 90d</option>
            <option value="ytd" ${overviewRange === 'ytd' ? 'selected' : ''}>YTD</option>
          </select>
        </div>
      </div>
      <div class="bf-metric-row">
        <div class="bf-metric-cell">
          <span class="bf-metric-lbl">Net P&amp;L</span>
          <strong class="bf-metric-val ${pnlTone}">${m.pnl > 0 ? '+' : ''}${money(m.pnl)}</strong>
          <span class="bf-metric-sub ${pnlTone}">${m.pct >= 0 ? '+' : ''}${m.pct.toFixed(2)}% return</span>
        </div>
        <div class="bf-metric-cell">
          <span class="bf-metric-lbl">Win Rate</span>
          <strong class="bf-metric-val">${m.winRate == null ? '—' : `${m.winRate.toFixed(0)}<span class="bf-unit">%</span>`}</strong>
          <span class="bf-metric-sub">${m.winCount}W · ${m.lossCount}L${m.beCount ? ` · ${m.beCount}B` : ''}</span>
        </div>
        <div class="bf-metric-cell">
          <span class="bf-metric-lbl">Trades Taken</span>
          <strong class="bf-metric-val">${m.trades.length}</strong>
          ${splitBar}
        </div>
        <div class="bf-metric-cell">
          <span class="bf-metric-lbl">Time Invested</span>
          <strong class="bf-metric-val">${fmtSpanHtml(Math.round((d.chartMs || 0) / 1000))}</strong>
          <span class="bf-metric-sub">Active chart time</span>
        </div>
        <div class="bf-metric-cell">
          <span class="bf-metric-lbl">Historical Replayed</span>
          <strong class="bf-metric-val">${fmtSpanHtml(d.replaySeconds || 0)}</strong>
          <span class="bf-metric-sub">${days} UTC ${days === 1 ? 'day' : 'days'}</span>
        </div>
      </div>
    </section>

    <!-- Asymmetric 2-Column Institutional Trading Desk -->
    <div class="bf-desk-grid">
      <div class="bf-desk-main">
        <!-- Sessions Ledger Panel -->
        <section class="bf-panel" aria-label="Trading sessions index">
          <div class="bf-panel-head">
            <div class="bf-index-title">
              <h2>Sessions Ledger</h2>
              <span class="mono">${filteredSessions.length}/${sessions.length}</span>
            </div>
            <div class="bf-index-tools">
              <div class="bf-index-search">
                ${svgIcon('search', 13)}
                <input type="search" id="fxr-sess-search" value="${esc(sessionSearch || '')}" placeholder="Filter sessions…" aria-label="Search sessions">
              </div>
              <select class="bf-tool-select" id="fxr-sess-type" aria-label="Filter session mode">
                <option value="all" ${sessionFilterType === 'all' ? 'selected' : ''}>All Types</option>
                <option value="backtest" ${sessionFilterType === 'backtest' ? 'selected' : ''}>Backtest</option>
                <option value="prop" ${sessionFilterType === 'prop' ? 'selected' : ''}>Prop Firm</option>
              </select>
              <select class="bf-tool-select" id="fxr-sess-sort" aria-label="Sort sessions">
                <option value="newest" ${sessionSort === 'newest' ? 'selected' : ''}>Newest</option>
                <option value="oldest" ${sessionSort === 'oldest' ? 'selected' : ''}>Oldest</option>
                <option value="balance" ${sessionSort === 'balance' ? 'selected' : ''}>Balance</option>
                <option value="trades" ${sessionSort === 'trades' ? 'selected' : ''}>Trades</option>
              </select>
            </div>
          </div>

          <div class="bf-idx-cols" aria-hidden="true">
            <span>Session</span>
            <span>Market</span>
            <span class="num">Balance</span>
            <span class="num">Net P&amp;L</span>
            <span class="num">Trades</span>
            <span class="num">Actions</span>
          </div>

          <div class="bf-idx-body">
            ${filteredSessions.length ? filteredSessions.map((item) => {
              const rem = remainingDaysInfo(item);
              const smTrades = item.trades || [];
              const net = smTrades.reduce((sum, tr) => sum + (Number(tr.pnl) || 0), 0);
              const curBal = (Number(item.balance) || 0) + net;
              const wins = smTrades.filter((tr) => (Number(tr.pnl) || 0) > 0).length;
              const winRate = smTrades.length ? Math.round((wins / smTrades.length) * 100) : null;
              const dCount = Object.keys(item.days || {}).length;
              const isOpen = expandedSessions.has(item.id);
              const isAct = item.id === s?.id;
              const netSign = net > 0 ? '+' : '';
              const netTone = net > 0 ? 'is-up' : net < 0 ? 'is-down' : 'is-flat';
              return `
                <article class="bf-idx-item ${isAct ? 'is-active' : ''}" data-sess-card="${esc(item.id)}">
                  <div class="bf-idx-row">
                    <div class="bf-idx-sess">
                      <button type="button" class="bf-idx-play ${isAct ? 'is-active' : ''}" data-launch="${esc(item.id)}" title="Resume session on chart" aria-label="Open ${esc(item.name)} on chart">${svgIcon('play', 11)}</button>
                      <div class="bf-idx-name-col">
                        <span class="bf-idx-name">${esc(item.name)}</span>
                        <span class="bf-idx-flags">
                          ${isAct ? '<span class="is-active">Active</span>' : ''}
                          ${item.mode === 'prop' ? '<span class="is-prop">Prop</span>' : '<span>Backtest</span>'}
                          <span>${fmtSessionDates(item)}</span>
                        </span>
                      </div>
                    </div>
                    <div class="bf-idx-market">
                      <span class="mono">${esc(displayTicker(item.symbol))} · ${esc(item.tf || '15m')}</span>
                      <small>${esc(item.strategy || 'Discretionary')}</small>
                    </div>
                    <div class="bf-idx-num" data-lbl="Balance"><strong>${money(curBal)}</strong></div>
                    <div class="bf-idx-num" data-lbl="Net P&amp;L"><strong class="${netTone}">${netSign}${money(net)}</strong></div>
                    <div class="bf-idx-num bf-idx-trades" data-lbl="Trades"><strong>${smTrades.length}${winRate != null ? `<small> · ${winRate}%</small>` : ''}</strong></div>
                    <div class="bf-idx-actions">
                      <button type="button" class="bf-row-btn" data-sess-analytics="${esc(item.id)}" title="Analytics" aria-label="Analytics for ${esc(item.name)}">${svgIcon('bars', 14)}</button>
                      <button type="button" class="bf-row-btn" data-sess-edit="${esc(item.id)}" title="Settings" aria-label="Edit ${esc(item.name)}">${svgIcon('edit', 14)}</button>
                      <button type="button" class="bf-row-btn" data-sess-dup="${esc(item.id)}" title="Duplicate" aria-label="Duplicate ${esc(item.name)}">${svgIcon('copy', 14)}</button>
                      <button type="button" class="bf-row-btn is-danger" data-del-session="${esc(item.id)}" title="Delete" aria-label="Delete ${esc(item.name)}">${svgIcon('trash', 14)}</button>
                      <button type="button" class="bf-row-btn" data-sess-toggle="${esc(item.id)}" aria-expanded="${isOpen}" title="Details" aria-label="Toggle ${esc(item.name)} details">${svgIcon(isOpen ? 'chevUp' : 'chevDown', 14)}</button>
                    </div>
                  </div>
                  ${rem.pct != null ? `
                    <div class="bf-idx-prog"><i><b style="width:${rem.pct.toFixed(1)}%"></b></i><span>${esc(rem.label)}</span></div>
                  ` : ''}
                  ${isOpen ? `
                    <div class="bf-idx-drawer">
                      <div><span>Closed Trades</span><strong class="mono">${smTrades.length}</strong></div>
                      <div><span>Win Rate</span><strong class="mono">${winRate != null ? `${winRate}%` : '—'}</strong></div>
                      <div><span>UTC Days</span><strong class="mono">${dCount}</strong></div>
                      <div><span>Timeframe</span><strong class="mono">${esc(item.tf || '15m')}</strong></div>
                      <div><span>Chart Time</span><strong class="mono">${formatReplaySpan(Math.round((item.chartMs || 0) / 1000))}</strong></div>
                      ${item.description ? `<p class="bf-drawer-note">${esc(item.description)}</p>` : ''}
                    </div>
                  ` : ''}
                </article>
              `;
            }).join('') : '<div class="bf-ledger-empty">No sessions match your current filter.</div>'}
          </div>
        </section>

        <!-- Compact 3-Column Performance Diagnostics (No Dead Black Void!) -->
        <section class="bf-diag-grid" aria-label="Diagnostics breakdown">
          <div class="bf-panel bf-diag-card">
            <div class="bf-diag-head">
              <h3>Time Invested</h3>
              <span>${timeCols.length ? `${timeCols.length} mo` : 'Live tracking'}</span>
            </div>
            ${timeCols.length
              ? verticalColumnSvg(timeCols, { width: 320, height: 148, minMax: 0.04, maxBarW: 40, tickCount: 3, formatTick: (v) => v <= 0.001 ? '0h' : `${v.toFixed(1)}h`, color: 'var(--tone-prop, #F59E0B)', suffix: 'h' })
              : `<div class="bf-diag-empty"><strong>0h logged</strong><span>Chart replay time logs automatically by month.</span></div>`}
          </div>
          <div class="bf-panel bf-diag-card">
            <div class="bf-diag-head">
              <h3>Win Rate by Month</h3>
              <span>${wrCols.length ? 'Percent' : 'Pending'}</span>
            </div>
            ${wrCols.length
              ? verticalColumnSvg(wrCols, { width: 320, height: 148, minMax: 100, color: 'var(--up)', suffix: '%' })
              : `<div class="bf-diag-empty"><strong>No closes yet</strong><span>Close trades in replay to plot monthly win rate.</span></div>`}
          </div>
          <div class="bf-panel bf-diag-card">
            <div class="bf-diag-head">
              <h3>Instruments Traded</h3>
              <span>${m.bySymbol.length ? `${m.bySymbol.length} symbols` : 'Pending'}</span>
            </div>
            ${m.bySymbol.length ? m.bySymbol.map((r, idx) => {
              const inks = ['var(--tone-backtest)', 'var(--tone-live)', 'var(--tone-ai)', 'var(--tone-prop)', 'var(--up)', 'var(--tone-journal)'];
              return `<div class="fxr-plot-row bf-inst-row" style="--fill:${(100 * r.total / symMax).toFixed(1)}%;--ink:${inks[idx % inks.length]}"><span>${esc(displayTicker(r.label))}</span><i></i><b>${r.total} · ${money(r.pnl)}</b></div>`;
            }).join('') : `<div class="bf-diag-empty"><strong>No symbols</strong><span>Symbol P&amp;L splits appear after your first close.</span></div>`}
          </div>
        </section>
      </div>

      <!-- Right Institutional Desk Sidebar -->
      <aside class="bf-desk-side" aria-label="Workspace telemetry and shortcuts">
        <section class="bf-panel bf-side-card">
          <div class="bf-side-head">
            <div class="bf-side-title"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.5l-1.9-5.4L5 10.2l5.1-1.9L12 3z"/></svg><span>Atlas Coach &amp; Memory</span></div>
            <span class="bf-side-tag">Local + Vault</span>
          </div>
          <div class="bf-side-stats">
            <div><strong class="mono" id="bf-desk-mem-rules">${memSnap.rulesCount}</strong><span>Rules</span></div>
            <div><strong class="mono" id="bf-desk-mem-levels">${memSnap.levelsCount}</strong><span>Marks</span></div>
            <div><strong class="mono" id="bf-desk-mem-digest">${memSnap.exchangesCount}</strong><span>Digest</span></div>
          </div>
          <div class="bf-side-row">
            <span>Voice Engine</span>
            <strong class="mono" id="bf-desk-voice-name">${esc(voiceLabel)}</strong>
          </div>
          <div class="bf-side-row">
            <span>Chart Markers</span>
            <span>Circle · Cross · Arrow · Zone</span>
          </div>
          <div class="bf-side-btns">
            <button type="button" class="bf-side-btn primary" data-open-atlas>Open Atlas</button>
            <button type="button" class="bf-side-btn" data-open-atlas-memory>Memory</button>
            <button type="button" class="bf-side-btn" data-open-atlas-voice>Voice</button>
          </div>
        </section>

        <section class="bf-panel bf-side-card">
          <div class="bf-side-head">
            <div class="bf-side-title">${svgIcon('book', 14)}<span>Journal &amp; Voice Notes</span></div>
            <button type="button" class="bf-link-btn" data-rail="journal">Open →</button>
          </div>
          <div class="bf-side-stats two">
            <div><strong class="mono">${jList.length}</strong><span>Entries</span></div>
            <div><strong class="mono">${jVoiceCount}</strong><span>Voice Memos</span></div>
          </div>
          ${jLatest ? `
            <div class="bf-side-note">
              <small class="mono">${esc(String(jLatest.date || '').slice(0, 10) || 'Recent')}${jLatest.pair ? ` · ${esc(jLatest.pair)}` : ''}</small>
              <strong>${esc(jLatest.title || jLatest.setup || 'Untitled journal entry')}</strong>
            </div>
          ` : `<p class="bf-side-empty">Log trades with screenshots and recorded voice memos inside Journal.</p>`}
        </section>

        <section class="bf-panel bf-side-card">
          <div class="bf-side-head">
            <div class="bf-side-title">${svgIcon('bars', 14)}<span>Workspace Pulse</span></div>
            <span class="bf-side-tag">${streak || 0}d streak</span>
          </div>
          <div class="bf-side-row">
            <span>Backtest Sessions</span>
            <strong class="mono">${btCount}</strong>
          </div>
          <div class="bf-side-row">
            <span>Prop Challenges</span>
            <strong class="mono">${propCount}</strong>
          </div>
          <div class="bf-side-row">
            <span>Total Closed Trades</span>
            <strong class="mono">${totalTradesAll}</strong>
          </div>
          <div class="bf-side-btns two">
            <button type="button" class="bf-side-btn" data-fxr-act="new-prop">New Prop</button>
            <button type="button" class="bf-side-btn" data-subtab="analytics">Analytics</button>
          </div>
        </section>
      </aside>
    </div>
  `;
}

export function renderSessionDetailHtml({
  s, m, perf, sessions, subnavHtml, sessionPage, sessionRowsPerPage,
  editingDesc, svgIcon, esc, money,
}) {
  const recentDays = WEEKDAYS.map((day, idx) => {
    const b = m.byWeekday[idx] || { label: day, pnl: 0, total: 0 };
    return { label: day, shortLabel: day.slice(0, 3), val: Number(b.pnl.toFixed(2)), display: `${money(b.pnl)} (${b.total}T)` };
  });
  const rem = remainingDaysInfo(s);
  const allTradesRev = m.trades.slice().reverse();
  const totalPages = Math.max(1, Math.ceil(allTradesRev.length / sessionRowsPerPage));
  const curPage = Math.max(1, Math.min(totalPages, sessionPage));
  const startIdx = (curPage - 1) * sessionRowsPerPage;
  const pageRows = allTradesRev.slice(startIdx, startIdx + sessionRowsPerPage);
  const rrRatio = m.payoffRatio == null ? '—' : m.payoffRatio.toFixed(2);

  let propBanner = '';
  if (s?.mode === 'prop') {
    const tgt = Number(s.targetPct) || 8;
    const maxDd = Number(s.maxDrawdownPct) || 10;
    const status = m.maxDdPct >= maxDd ? 'BREACHED' : m.pct >= tgt ? 'PASSED' : 'ACTIVE';
    const tone = status === 'PASSED' ? 'var(--up)' : status === 'BREACHED' ? 'var(--down)' : 'var(--accent-text)';
    propBanner = `
      <div class="fxr-prop-bar">
        <div><strong>Prop Firm Challenge</strong> · Profit Target: <b>+${tgt}%</b> (${m.pct.toFixed(2)}% current) · Max Drawdown: <b>-${maxDd}%</b> (-${m.maxDdPct.toFixed(2)}% max)</div>
        <span class="fxr-mode-pill" style="color:${tone};border-color:${tone};">${status}</span>
      </div>
    `;
  }

  return `
    ${subnavHtml}
    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;">
      <select id="fxr-session-select" class="fxr-pill-dark" style="min-width:260px;padding:10px 14px;font-weight:600;">
        ${sessions.map((x) => {
          const xNet = (x.trades || []).reduce((sum, tr) => sum + (Number(tr.pnl) || 0), 0);
          return `<option value="${esc(x.id)}" ${x.id === s?.id ? 'selected' : ''}>${esc(x.name)} · ${esc(x.symbol.split(':').pop())} (${money((Number(x.balance) || 0) + xNet)})</option>`;
        }).join('')}
      </select>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="fxr-pill-blue" data-fxr-act="new-backtest">+ New session</button>
        <button class="fxr-pill-dark" data-subtab="analytics">Analytics</button>
        ${s ? `<button class="fxr-pill-dark" data-sess-edit="${esc(s.id)}">Session Settings</button>` : ''}
        ${s ? `<button class="fxr-pill-red" data-del-session="${esc(s.id)}">Delete session</button>` : ''}
      </div>
    </div>

    ${propBanner}

    ${s ? `
      <section class="fxr-card fxr-session-hero">
        <div class="fxr-session-hero-top">
          <div class="fxr-session-hero-info">
            <h2 class="fxr-session-hero-title">${esc(s.name)}</h2>
            <div class="fxr-inline-row">
              <span>${esc(s.strategy || 'Strategy')}</span>
              <span aria-hidden="true">·</span>
              <span class="mono">${esc(s.symbol)}</span>
              <span aria-hidden="true">·</span>
              <span>${esc(s.tf || '15m')}</span>
              <span aria-hidden="true">·</span>
              <span>${s.startDate ? esc(s.startDate.slice(0, 10)) : new Date(s.createdAt).toLocaleDateString()}${s.endDate ? ` – ${esc(s.endDate.slice(0, 10))}` : ''}</span>
              <span aria-hidden="true">·</span>
              <span>${esc(rem.label)}</span>
            </div>
          </div>
          <div class="fxr-session-hero-bal">
            <span class="fxr-muted">Account balance</span>
            <strong class="fxr-hero-balance">${money(m.balance)}</strong>
            <span class="fxr-muted mono">Start ${money(s.balance)}</span>
          </div>
        </div>

        <div class="fxr-session-hero-actions">
          <button class="fxr-pill-blue" data-launch="${esc(s.id)}"><span>Go to chart</span>${svgIcon('play', 12)}</button>
          <button class="fxr-icon-btn fxr-note-btn" id="fxr-desc-edit-btn" title="Edit session notes" aria-label="Edit description">${svgIcon('edit', 14)}<span>Notes</span></button>
        </div>

        ${editingDesc ? `
          <div class="fxr-desc-editor">
            <textarea id="fxr-desc-input" rows="3" placeholder="Add rules, session goals, or post-trade notes...">${esc(s.description || '')}</textarea>
            <div class="fxr-desc-actions">
              <button class="fxr-pill-dark" id="fxr-desc-cancel">Cancel</button>
              <button class="fxr-pill-blue" id="fxr-desc-save">Save notes</button>
            </div>
          </div>
        ` : (s.description ? `<p class="fxr-session-note-text">${esc(s.description)}</p>` : '')}

        <div class="fxr-inline-kpis">
          <div class="fxr-inline-kpi"><span class="lbl">Total P&amp;L</span><strong style="color:${m.pnl >= 0 ? 'var(--up)' : 'var(--down)'}">${money(m.pnl)}</strong></div>
          <div class="fxr-inline-kpi"><span class="lbl">Win Rate</span><strong>${m.winRate == null ? '—' : `${m.winRate.toFixed(1)}%`}</strong></div>
          <div class="fxr-inline-kpi"><span class="lbl">Risk / Reward</span><strong>${rrRatio}</strong></div>
          <div class="fxr-inline-kpi"><span class="lbl">Month</span><strong style="color:${m.monthPnl >= 0 ? 'var(--up)' : 'var(--down)'}">${money(m.monthPnl)}</strong></div>
          <div class="fxr-inline-kpi"><span class="lbl">Week</span><strong style="color:${m.weekPnl >= 0 ? 'var(--up)' : 'var(--down)'}">${money(m.weekPnl)}</strong></div>
          <div class="fxr-inline-kpi"><span class="lbl">Today</span><strong style="color:${m.dayPnl >= 0 ? 'var(--up)' : 'var(--down)'}">${money(m.dayPnl)}</strong></div>
        </div>

        <div class="fxr-hero-equity">
          <div class="fxr-card-head"><h3 class="fxr-card-title">Equity</h3><span class="fxr-muted">${m.trades.length} closed ${m.trades.length === 1 ? 'trade' : 'trades'}</span></div>
          <div class="fxr-detail-chart-wrap">${equityAreaSvg(m.equityPts, { width: 1080, height: 260, showXAxis: true, showDots: true, fontSize: 12.5 })}</div>
        </div>
      </section>
    ` : `
      <div class="fxr-empty-sessions">
        <svg class="es-wireframe" viewBox="0 0 360 150" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <rect x="20" y="10" width="320" height="34" rx="8" stroke="#1F1F24" stroke-width="1.2"/>
          <rect x="34" y="21" width="76" height="12" rx="4" fill="#18181C"/>
          <rect x="150" y="21" width="36" height="12" rx="4" fill="#18181C"/>
          <rect x="220" y="21" width="36" height="12" rx="4" fill="#18181C"/>
          <rect x="304" y="18" width="22" height="18" rx="4" stroke="#27272A" stroke-width="1.2"/>
          <rect x="20" y="54" width="192" height="82" rx="10" stroke="#1F1F24" stroke-width="1.2"/>
          <defs>
            <linearGradient id="esWave" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#3F3F46" stop-opacity="0.55"/>
              <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
            </linearGradient>
          </defs>
          <path d="M22 108 C50 86, 72 122, 102 102 C128 84, 148 118, 174 96 C190 84, 200 76, 210 70 L210 134 L22 134 Z" fill="url(#esWave)"/>
          <path d="M22 108 C50 86, 72 122, 102 102 C128 84, 148 118, 174 96 C190 84, 200 76, 210 70" stroke="#52525B" stroke-width="1.4" fill="none"/>
          <rect x="224" y="54" width="116" height="82" rx="10" stroke="#1F1F24" stroke-width="1.2"/>
          <rect x="236" y="68" width="40" height="7" rx="3" fill="#232328"/>
          <rect x="284" y="68" width="44" height="7" rx="3" fill="#1B1B20"/>
          <rect x="236" y="83" width="32" height="7" rx="3" fill="#1B1B20"/>
          <rect x="284" y="83" width="40" height="7" rx="3" fill="#232328"/>
          <rect x="236" y="98" width="42" height="7" rx="3" fill="#232328"/>
          <rect x="284" y="98" width="30" height="7" rx="3" fill="#1B1B20"/>
          <rect x="236" y="113" width="36" height="7" rx="3" fill="#1B1B20"/>
          <rect x="284" y="113" width="44" height="7" rx="3" fill="#232328"/>
        </svg>
        <h2>Sessions is where your backtesting lives</h2>
        <p>Pick a market, choose a date, and start testing just like a real trading session</p>
        <button type="button" class="es-cta" data-fxr-act="new-backtest">Create your first session</button>
        <button type="button" class="es-link" data-rail="education">Learn how sessions work</button>
      </div>
    `}

    <div class="fxr-grid-2 fxr-perf-duo">
      <section class="fxr-card fxr-chart-card">
        <div class="fxr-card-head"><h3 class="fxr-card-title">Monthly Performance</h3><span class="fxr-muted">Closed trades</span></div>
        ${perf.monthRows.length ? `<div class="fxr-detail-chart-wrap">${divergingRowsSvg(perf.monthRows, 280, false, { width: 600, fontSize: 12.5 })}</div>` : `<div class="fxr-empty-plot">${svgIcon('analytics', 18)}<span>Close trades in this session to compare monthly gains and losses.</span></div>`}
      </section>
      <section class="fxr-card fxr-chart-card">
        <div class="fxr-card-head"><h3 class="fxr-card-title">Daily Performance</h3><span class="fxr-muted">By weekday</span></div>
        <div class="fxr-detail-chart-wrap">${verticalColumnSvg(recentDays, { width: 600, height: 290, currency: true, fontSize: 12.5 })}</div>
      </section>
    </div>

    <div class="fxr-card">
      <div class="fxr-card-head">
        <h3 class="fxr-card-title">Recent Trades</h3>
        <button class="fxr-pill-dark" data-rail="journal">${svgIcon('book', 13)}<span>Journal</span></button>
      </div>
      <div class="fxr-table-wrap">
        <table class="fxr-table">
          <thead><tr><th>Name</th><th>Date</th><th>Symbol</th><th>Side</th><th>RR</th><th>Tags</th><th>ROI</th></tr></thead>
          <tbody>
            ${pageRows.length ? pageRows.map((t) => {
              const rMult = t.risk ? `${(t.pnl / t.risk) >= 0 ? '+' : ''}${(t.pnl / t.risk).toFixed(2)}R` : '—';
              return `
                <tr>
                  <td>${esc(s?.name || t.symbol)}</td>
                  <td>${t.closeTime ? new Date(t.closeTime).toLocaleString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                  <td>${esc(t.symbol)}</td>
                  <td><span class="fxr-side-txt ${t.side === 'buy' ? 'up' : 'down'}">${t.side.toUpperCase()}</span></td>
                  <td>${rMult}</td>
                  <td>${(t.tags || []).map((tg) => `<span class="fxr-muted">#${esc(tg)}</span>`).join(' · ') || '<span class="fxr-muted">—</span>'}</td>
                  <td style="color:${t.pnl >= 0 ? 'var(--up)' : 'var(--down)'};font-weight:700">${money(t.pnl)}</td>
                </tr>
              `;
            }).join('') : '<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:24px;">No closed trades in this session yet.</td></tr>'}
          </tbody>
        </table>
      </div>
      <div class="fxr-pager">
        <div>
          Rows per page:
          <select id="fxr-sess-rpp" class="fxr-filter-select" style="padding:3px 8px;margin-left:6px;">
            ${[5, 10, 25].map((n) => `<option value="${n}" ${n === sessionRowsPerPage ? 'selected' : ''}>${n}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span>${allTradesRev.length ? `${startIdx + 1}–${Math.min(startIdx + sessionRowsPerPage, allTradesRev.length)} of ${allTradesRev.length}` : '0 of 0'}</span>
          <button class="fxr-icon-btn" id="fxr-sess-prev" ${curPage <= 1 ? 'disabled' : ''}>${svgIcon('chevLeft', 14)}</button>
          <button class="fxr-icon-btn" id="fxr-sess-next" ${curPage >= totalPages ? 'disabled' : ''}>${svgIcon('chevRight', 14)}</button>
        </div>
      </div>
    </div>
  `;
}

export function renderAnalyticsFilterBarHtml({
  filterData, draftFilters, filtersOpen, sessions, esc, svgIcon,
}) {
  const f = draftFilters;
  return `
    <div class="fxr-analytics-toolbar">
      <div class="fxr-btn-row">
        <button class="fxr-pill-dark" id="fxr-filter-toggle">
          <span>Filters</span>
          <span class="fxr-days-badge">${filterData.filterCount}</span>
          ${svgIcon(filtersOpen ? 'chevUp' : 'chevDown', 14)}
        </button>
        <select class="fxr-filter-select" id="fxr-fast-scope" aria-label="Analytics Session Scope">
          <option value="selected" ${f.scopeMode === 'selected' && !f.sessionIds.length ? 'selected' : ''}>Selected Session</option>
          <option value="all" ${f.scopeMode === 'all' ? 'selected' : ''}>All Sessions</option>
          ${sessions.map((s) => `<option value="sess:${esc(s.id)}" ${f.sessionIds.includes(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        </select>
      </div>
      <div class="fxr-btn-row">
        <button class="fxr-pill-dark" id="fxr-export-csv" title="Download CSV report">${svgIcon('download', 14)}<span>Download</span></button>
        <button class="fxr-pill-dark" id="fxr-share-report" title="Copy or share performance summary">${svgIcon('share', 14)}<span>Share</span></button>
      </div>
    </div>

    <div class="fxr-filter-panel" id="fxr-filter-panel" ${filtersOpen ? '' : 'hidden'}>
      <label class="fxr-filter-field">Type
        <select id="ff-type">
          <option value="">All (Backtest & Prop)</option>
          <option value="backtest" ${f.types.includes('backtest') && f.types.length === 1 ? 'selected' : ''}>Backtesting only</option>
          <option value="prop" ${f.types.includes('prop') && f.types.length === 1 ? 'selected' : ''}>Prop Firm only</option>
        </select>
      </label>
      <label class="fxr-filter-field">Assets
        <select id="ff-asset">
          <option value="">All Assets</option>
          ${filterData.options.assets.map((a) => `<option value="${esc(a)}" ${f.assets.includes(a) ? 'selected' : ''}>${esc(a)}</option>`).join('')}
        </select>
      </label>
      <label class="fxr-filter-field">Side
        <select id="ff-side">
          <option value="">Long & Short</option>
          <option value="buy" ${f.side === 'buy' ? 'selected' : ''}>Long / Buy</option>
          <option value="sell" ${f.side === 'sell' ? 'selected' : ''}>Short / Sell</option>
        </select>
      </label>
      <label class="fxr-filter-field">Outcome
        <select id="ff-outcome">
          <option value="">Wins, Losses & BE</option>
          <option value="win" ${f.outcome === 'win' ? 'selected' : ''}>Wins only</option>
          <option value="loss" ${f.outcome === 'loss' ? 'selected' : ''}>Losses only</option>
          <option value="be" ${f.outcome === 'be' ? 'selected' : ''}>Breakeven only</option>
        </select>
      </label>
      <label class="fxr-filter-field">Tags
        <select id="ff-tag">
          <option value="">All Tags</option>
          ${filterData.options.tags.map((tg) => `<option value="${esc(tg)}" ${f.tags.includes(tg) ? 'selected' : ''}>#${esc(tg)}</option>`).join('')}
        </select>
      </label>
      <label class="fxr-filter-field">Session Window
        <select id="ff-session">
          <option value="">All Market Sessions</option>
          ${SESSIONS.map((s) => `<option value="${esc(s.id)}" ${f.sessionWindow === s.id ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
        </select>
      </label>
      <label class="fxr-filter-field">Strategy
        <select id="ff-strategy">
          <option value="">All Strategies</option>
          ${filterData.options.strategies.map((st) => `<option value="${esc(st)}" ${f.strategies.includes(st) ? 'selected' : ''}>${esc(st)}</option>`).join('')}
        </select>
      </label>
      <label class="fxr-filter-field">Timezone
        <select id="ff-tz">
          ${COMMON_TIMEZONES.map((tz) => `<option value="${esc(tz)}" ${f.timezone === tz ? 'selected' : ''}>${tz === 'local' ? 'Browser Local' : esc(tz)}</option>`).join('')}
        </select>
      </label>
      <label class="fxr-filter-field">Time From
        <input id="ff-time-from" type="time" value="${esc(f.timeFrom)}">
      </label>
      <label class="fxr-filter-field">Time To
        <input id="ff-time-to" type="time" value="${esc(f.timeTo)}">
      </label>
      <label class="fxr-filter-field">Date From
        <input id="ff-date-from" type="date" value="${esc(f.dateFrom)}">
      </label>
      <label class="fxr-filter-field">Date To
        <input id="ff-date-to" type="date" value="${esc(f.dateTo)}">
      </label>
      <div class="fxr-filter-field" style="grid-column:1 / -1;">
        <span>Day of Week</span>
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
          <div class="fxr-day-pills">
            ${WEEKDAYS.map((w, idx) => `<button type="button" class="fxr-day-pill ${f.days.includes(idx) ? 'on' : ''}" data-ff-day="${idx}">${w}</button>`).join('')}
          </div>
          <button type="button" class="fxr-pill-blue" id="fxr-filter-apply">Apply Filters</button>
        </div>
      </div>
    </div>

    <div class="fxr-active-chips">
      ${filterData.chips.map((c) => `
        <span class="fxr-fchip">
          <span>${esc(c.label)}</span>
          ${c.pinned ? '' : `<button type="button" data-drop-chip="${esc(c.key)}:${esc(c.value || '')}" aria-label="Remove filter">×</button>`}
        </span>
      `).join('')}
      ${filterData.filterCount > 0 ? `<button type="button" class="fxr-pill-dark" id="fxr-clear-filters" style="padding:4px 10px;font-size:11.5px;">Clear filters</button>` : ''}
    </div>
  `;
}

export function renderPerformanceTabHtml({
  m, beThreshold, pnlGranularity, pnlZoom, timeMetric,
  monthMetric, monthBase, monthYear, calDate, esc, money, svgIcon,
}) {
  const bestWin = m.bestTrade;
  const rawCurve = pnlGranularity === 'day' ? m.curveDay
    : pnlGranularity === 'hour' ? m.curveHour
    : pnlGranularity === '15m' ? m.curve15m
    : m.curveAll;
  const startSlice = pnlZoom > 0 && rawCurve.length > 4
    ? Math.min(rawCurve.length - 3, Math.floor((pnlZoom / 100) * rawCurve.length))
    : 0;
  const zoomedCurve = rawCurve.slice(startSlice);

  // Build 4 Radar datasets (Win Rate, Total Trades, Avg RR, Profit)
  // Vertex order: Top = Out of session, Right = Asia, Bottom = New York, Left = London (matches screenshots)
  const orderIds = ['out', 'asia', 'newyork', 'london'];
  const ordBuckets = orderIds.map((id) => m.bySession.find((b) => b.id === id) || { label: id, pct: null, total: 0, avgRR: null, pnl: 0 });
  const maxTrades = Math.max(1, ...ordBuckets.map((b) => b.total));
  const maxAbsPnl = Math.max(1, ...ordBuckets.map((b) => Math.max(0, b.pnl)));
  const maxAbsRR = Math.max(1, ...ordBuckets.map((b) => Math.max(0, b.avgRR || 0)));

  const wrRadar = ordBuckets.map((b) => ({
    label: b.label,
    score: b.pct == null ? 0 : b.pct / 100,
    display: b.pct == null ? '—' : `${b.pct.toFixed(1)}% win rate`,
  }));
  const tradesRadar = ordBuckets.map((b) => ({
    label: b.label,
    score: b.total / maxTrades,
    display: `${b.total} trade${b.total === 1 ? '' : 's'}`,
  }));
  const rrRadar = ordBuckets.map((b) => ({
    label: b.label,
    score: b.avgRR == null || b.avgRR <= 0 ? 0 : b.avgRR / maxAbsRR,
    display: b.avgRR == null ? 'No SL set' : `Avg RR: ${b.avgRR.toFixed(2)}`,
  }));
  const pnlRadar = ordBuckets.map((b) => ({
    label: b.label,
    score: b.pnl <= 0 ? 0 : b.pnl / maxAbsPnl,
    display: `Profit: ${money(b.pnl)}`,
  }));

  const availableYears = m.byYear.map((y) => y.year);
  const selectedYear = availableYears.includes(monthYear) ? monthYear : (availableYears[0] || new Date().getFullYear());
  const yrObj = m.byYear.find((y) => y.year === selectedYear);

  const calY = calDate.getFullYear(), calM = calDate.getMonth();
  const monthName = calDate.toLocaleString('en-US', { month: 'long' });
  const firstDow = (new Date(calY, calM, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(calY, calM + 1, 0).getDate();

  return `
    <div class="fxr-card">
      <div class="fxr-card-head" style="flex-wrap:wrap;">
        <div>
          <h3 class="fxr-card-title">Profit and loss</h3>
          <div class="fxr-muted">Closed trades only · net of commission &amp; swap</div>
        </div>
        <div class="fxr-pnl-controls">
          <div class="fxr-gran-group" role="group" aria-label="P&L granularity">
            ${[['all', 'All'], ['day', 'Day'], ['hour', '1 Hour'], ['15m', '15 Min']].map(([id, lbl]) => `
              <button type="button" class="fxr-gran-btn ${pnlGranularity === id ? 'on' : ''}" data-pnl-gran="${id}">${lbl}</button>
            `).join('')}
          </div>
          <div class="fxr-gran-group" role="group" aria-label="Chart zoom">
            <button type="button" class="fxr-gran-btn" id="fxr-zoom-in" title="Zoom in">+</button>
            <button type="button" class="fxr-gran-btn" id="fxr-zoom-out" title="Zoom out">−</button>
            <button type="button" class="fxr-gran-btn" id="fxr-zoom-home" title="Reset zoom">${svgIcon('home', 12)}</button>
          </div>
        </div>
      </div>

      <div class="fxr-kpi-strip" style="align-items:flex-end;">
        <div class="fxr-kpi-item">
          <div class="lbl">Total Pnl</div>
          <div class="val">${money(m.pnl)}<span class="${m.pct >= 0 ? 'fxr-badge-up' : 'fxr-badge-dn'}">${m.pct >= 0 ? '+' : ''}${m.pct.toFixed(2)}%</span></div>
        </div>
        <div class="fxr-kpi-item">
          <div class="lbl">Account Balance</div>
          <div class="val">${money(m.balance)}</div>
        </div>
        <div class="fxr-kpi-item">
          <div class="lbl">Win Rate</div>
          <div class="val">${m.winRate == null ? '—' : `${m.winRate.toFixed(2)}%`}</div>
        </div>
        <div class="fxr-kpi-item">
          <div class="lbl">Total Trades</div>
          <div class="val">${m.trades.length} <span class="fxr-muted">${m.wins.length}W / ${m.losses.length}L</span></div>
        </div>
        <div class="fxr-kpi-item">
          <div class="lbl">Breakeven Trades</div>
          <div class="val">${m.beCount}</div>
        </div>
        <div class="fxr-kpi-item">
          <div class="lbl">Breakeven Threshold ($)</div>
          <form id="fxr-be-form" class="fxr-be-box">
            <input id="fxr-be-input" type="number" min="0" step="1" value="${beThreshold}">
            <button type="submit" class="fxr-pill-dark" style="padding:5px 10px;font-size:11.5px;">Submit</button>
          </form>
        </div>
      </div>

      ${m.trades.length ? '' : '<p class="fxr-muted" style="margin:0 0 8px;">No closed trades match current filters.</p>'}
      ${equityAreaSvg(zoomedCurve, { height: 215, field: 'pnl', includeZero: true, showXAxis: true, showDots: true })}
    </div>

    <div class="fxr-rr-grid">
      <div class="fxr-card">
        <div class="fxr-rr-head">
          <div><span class="fxr-muted">Average RR</span><strong>${m.avgR == null ? '—' : m.avgR.toFixed(2)}</strong></div>
          <div style="text-align:right;"><span class="fxr-muted">Max RR</span><strong>${m.maxR == null ? '—' : m.maxR.toFixed(2)}</strong></div>
        </div>
        ${sparklineSvg(m.rSeries, { color: 'var(--accent)' })}
      </div>
      <div class="fxr-card">
        <div class="fxr-rr-head">
          <div><span class="fxr-muted">Ideal Average RR</span><strong>${m.idealAvgRR == null ? '—' : m.idealAvgRR.toFixed(2)}</strong></div>
          <div style="text-align:right;"><span class="fxr-muted">Max Ideal RR</span><strong>${m.maxIdealRR == null ? '—' : m.maxIdealRR.toFixed(2)}</strong></div>
        </div>
        ${sparklineSvg(m.idealRSeries, { color: 'var(--up)' })}
      </div>
      <div class="fxr-card">
        <div class="fxr-rr-head">
          <div><span class="fxr-muted">Could have profit/BE</span><strong>${m.couldHaveProfitBeCount}</strong></div>
          <div style="text-align:right;"><span class="fxr-muted">Max Ideal RR</span><strong>${m.couldHaveProfitMaxIdealRR == null ? '—' : m.couldHaveProfitMaxIdealRR.toFixed(2)}</strong></div>
        </div>
        ${sparklineSvg(m.couldHaveSeries, { color: 'var(--tone-prop, var(--accent-text))' })}
      </div>
    </div>

    <div class="fxr-grid-3 fxr-performance-highlights">
      <div class="fxr-card fxr-performance-card">
        <div class="fxr-card-head"><span class="fxr-card-title">Win amounts</span><span class="fxr-muted">Avg vs best</span></div>
        <div class="fxr-amount-compare" role="img">
          <div><span>Average win</span><i><b style="width:${bestWin ? Math.max(0, Math.min(100, (m.avgWin / bestWin) * 100)) : 0}%;"></b></i><strong>${money(m.avgWin)}</strong></div>
          <div><span>Best win</span><i><b style="width:100%;"></b></i><strong>${money(bestWin)}</strong></div>
        </div>
      </div>
      <div class="fxr-card fxr-performance-card">
        <div class="fxr-card-head"><div><div class="fxr-card-title">Expectancy</div><div class="fxr-muted">Net P&amp;L ÷ all closed trades${m.avgR != null ? ` · ${m.avgR.toFixed(2)}R avg` : ''}</div></div><strong class="fxr-performance-value">${money(m.expectancy)}</strong></div>
        <div class="fxr-expectancy-bar"><span style="flex:${Math.max(0.01, m.avgWin)} 1 0;background:var(--up);"></span><span style="flex:${Math.max(0.01, m.avgLoss)} 1 0;background:var(--down);"></span></div>
        <div class="fxr-performance-legend"><span><i class="win"></i>Avg win <b>${money(m.avgWin)}</b></span><span><i class="loss"></i>Avg loss <b>-${money(m.avgLoss)}</b></span></div>
      </div>
      <div class="fxr-card fxr-performance-card">
        <div class="fxr-card-head"><div><div class="fxr-card-title">Profit Factor</div><div class="fxr-muted">Gross profit ÷ gross loss</div></div>${profitFactorRingSvg(m.profitFactor, m.profitFactorLabel)}</div>
        <div class="fxr-drawdown-metric"><span>Max Drawdown</span><strong>-${m.maxDdPct.toFixed(2)}% · ${money(m.maxDdMoney)}</strong></div>
      </div>
    </div>

    <h3 class="fxr-card-title" style="margin-top:4px;">Winners and Losers</h3>
    <div class="fxr-grid-2">
      <div class="fxr-card fxr-card-win">
        <h4>Winners</h4>
        <div class="fxr-kv-row"><span>Total winners</span><strong>${m.wins.length}</strong></div>
        <div class="fxr-kv-row"><span>Best win</span><strong>${money(m.bestTrade)} (${m.bestWinPct.toFixed(2)}%)</strong></div>
        <div class="fxr-kv-row"><span>Average win</span><strong>${money(m.avgWin)} (${m.avgWinPct.toFixed(2)}%)</strong></div>
        <div class="fxr-kv-row"><span>Average duration</span><strong>${formatHoldDuration(m.avgWinHoldMs)}</strong></div>
        <div class="fxr-kv-row"><span>Max consecutive wins</span><strong>${m.maxWinStreak}</strong></div>
        <div class="fxr-kv-row"><span>Avg consecutive wins</span><strong>${m.avgWinStreak.toFixed(1)}</strong></div>
      </div>
      <div class="fxr-card fxr-card-loss">
        <h4>Losers</h4>
        <div class="fxr-kv-row"><span>Total losers</span><strong>${m.losses.length}</strong></div>
        <div class="fxr-kv-row"><span>Worst loss</span><strong>${money(m.worstTrade)} (${m.worstLossPct.toFixed(2)}%)</strong></div>
        <div class="fxr-kv-row"><span>Average loss</span><strong>${money(-m.avgLoss)} (${m.avgLossPct.toFixed(2)}%)</strong></div>
        <div class="fxr-kv-row"><span>Average duration</span><strong>${formatHoldDuration(m.avgLossHoldMs)}</strong></div>
        <div class="fxr-kv-row"><span>Max consecutive losses</span><strong>${m.maxLossStreak}</strong></div>
        <div class="fxr-kv-row"><span>Avg consecutive losses</span><strong>${m.avgLossStreak.toFixed(1)}</strong></div>
      </div>
    </div>

    <h3 class="fxr-card-title" style="margin-top:4px;">Performance by side</h3>
    <div class="fxr-grid-2">
      <div class="fxr-card" style="display:flex;align-items:center;justify-content:space-around;gap:12px;">
        <div>
          <div class="fxr-card-title">Total Trades</div>
          <div class="fxr-trade-legend" style="margin-top:10px;">
            <span><i class="buy"></i>Buy <b>${m.sideStats.buy.total} · ${m.buyPct.toFixed(1)}%</b></span>
            <span><i class="sell"></i>Sell <b>${m.sideStats.sell.total} · ${m.sellPct.toFixed(1)}%</b></span>
          </div>
        </div>
        ${donutSvg(m.buyPct, m.sellPct, `${m.trades.length} T`)}
      </div>
      <div class="fxr-card" style="display:flex;align-items:center;justify-content:space-around;gap:12px;">
        <div>
          <div class="fxr-card-title">Win Rate</div>
          <div class="fxr-trade-legend" style="margin-top:10px;">
            <span><i class="buy"></i>Buy <b>${m.sideStats.buy.pct == null ? '—' : `${m.sideStats.buy.pct.toFixed(1)}%`}</b></span>
            <span><i class="sell"></i>Sell <b>${m.sideStats.sell.pct == null ? '—' : `${m.sideStats.sell.pct.toFixed(1)}%`}</b></span>
          </div>
        </div>
        ${dualRingDonutSvg(m.sideStats.buy.pct, m.sideStats.sell.pct)}
      </div>
    </div>

    <h3 class="fxr-card-title" style="margin-top:4px;">Performance by session</h3>
    <div class="fxr-radar-grid">
      <div class="fxr-card"><div class="fxr-card-head"><span class="fxr-card-title">Win Rate</span></div>${radarSvg(wrRadar, undefined, 'var(--up)')}</div>
      <div class="fxr-card"><div class="fxr-card-head"><span class="fxr-card-title">Total Trades</span></div>${radarSvg(tradesRadar, undefined, 'var(--tone-info)')}</div>
      <div class="fxr-card"><div class="fxr-card-head"><span class="fxr-card-title">Avg RR</span></div>${radarSvg(rrRadar, undefined, 'var(--tone-ai)')}</div>
      <div class="fxr-card"><div class="fxr-card-head"><span class="fxr-card-title">Profit</span></div>${radarSvg(pnlRadar, undefined, 'var(--tone-prop)')}</div>
    </div>

    <div class="fxr-card">
      <div class="fxr-card-head">
        <div><h3 class="fxr-card-title">Performance by time</h3><span class="fxr-muted">Grouped by open hour (${esc(m.timeZone)})</span></div>
        <select class="fxr-filter-select" id="fxr-time-metric" aria-label="Time chart metric">
          <option value="pnl" ${timeMetric === 'pnl' ? 'selected' : ''}>Total Profit/Loss</option>
          <option value="winRate" ${timeMetric === 'winRate' ? 'selected' : ''}>Win Rate %</option>
          <option value="trades" ${timeMetric === 'trades' ? 'selected' : ''}>Total Trades</option>
          <option value="avgRR" ${timeMetric === 'avgRR' ? 'selected' : ''}>Average RR</option>
        </select>
      </div>
      ${m.byHour.length ? bilateralBarSvg(m.byHour, { height: 225, mode: timeMetric }) : '<p class="fxr-muted">No closed trades yet.</p>'}
    </div>

    <div class="fxr-card">
      <div class="fxr-card-head"><h3 class="fxr-card-title">Performance by day</h3><span class="fxr-muted">Net P&amp;L and Win Rate (${esc(m.timeZone)})</span></div>
      ${divergingRowsSvg(m.byWeekday, 250, true, { width: 680 })}
    </div>

    <div class="fxr-card">
      <div class="fxr-card-head" style="flex-wrap:wrap;">
        <h3 class="fxr-card-title">Performance by month</h3>
        ${availableYears.length > 1 ? `
          <select class="fxr-filter-select" id="fxr-month-year" aria-label="Select year">
            ${availableYears.map((y) => `<option value="${y}" ${y === selectedYear ? 'selected' : ''}>${y}</option>`).join('')}
          </select>
        ` : ''}
      </div>
      <div class="fxr-ytd-controls">
        <div class="fxr-radio-pills">
          <button type="button" class="${monthMetric === 'accum' ? 'on' : ''}" data-month-metric="accum"><i class="fxr-radio-dot"></i>Accum. Sessions Gains %</button>
          <button type="button" class="${monthMetric === 'overall' ? 'on' : ''}" data-month-metric="overall"><i class="fxr-radio-dot"></i>Overall Gain $</button>
        </div>
        <div class="fxr-radio-pills">
          <button type="button" class="${monthBase === 'initial' ? 'on' : ''}" data-month-base="initial"><i class="fxr-radio-dot"></i>Initial Balance</button>
          <button type="button" class="${monthBase === 'current' ? 'on' : ''}" data-month-base="current"><i class="fxr-radio-dot"></i>Compounding</button>
        </div>
      </div>
      <div class="fxr-ytd-grid">
        <div class="fxr-ytd-hdr">Year</div>
        ${MONTHS_SHORT.map((lbl) => `<div class="fxr-ytd-hdr">${lbl}</div>`).join('')}
        <div class="fxr-ytd-hdr">YTD</div>
        <div class="fxr-ytd-cell year">${selectedYear}</div>
        ${Array.from({ length: 12 }, (_, idx) => {
          const cell = yrObj?.months[idx];
          if (!cell || !cell.trades) return `<div class="fxr-ytd-cell">-</div>`;
          const val = monthMetric === 'overall'
            ? money(cell.pnl)
            : (() => {
              const p = monthBase === 'current' ? cell.pctCurrent : cell.pctInitial;
              return p == null ? money(cell.pnl) : `${p >= 0 ? '+' : ''}${p.toFixed(2)}%`;
            })();
          const tone = cell.pnl > 0 ? 'pos' : cell.pnl < 0 ? 'neg' : '';
          return `<div class="fxr-ytd-cell ${tone}" title="${MONTHS_SHORT[idx]} ${selectedYear}: ${money(cell.pnl)} (${cell.trades}T)">${val}</div>`;
        }).join('')}
        ${(() => {
          if (!yrObj) return `<div class="fxr-ytd-cell">-</div>`;
          const val = monthMetric === 'overall'
            ? money(yrObj.ytdPnl)
            : (() => {
              const p = monthBase === 'current' ? yrObj.ytdPctCurrent : yrObj.ytdPctInitial;
              return p == null ? money(yrObj.ytdPnl) : `${p >= 0 ? '+' : ''}${p.toFixed(2)}%`;
            })();
          const tone = yrObj.ytdPnl > 0 ? 'pos' : yrObj.ytdPnl < 0 ? 'neg' : '';
          return `<div class="fxr-ytd-cell ${tone}">${val}</div>`;
        })()}
      </div>
    </div>

    <div class="fxr-card">
      <div class="fxr-card-head">
        <h3 class="fxr-card-title">Performance calendar — ${monthName} ${calY}</h3>
        <div class="fxr-muted">${(() => {
          const rows = Object.entries(m.calendar).filter(([key]) => key.startsWith(`${calY}-${String(calM + 1).padStart(2, '0')}`));
          const pnl = rows.reduce((sum, [, b]) => sum + b.pnl, 0);
          const n = rows.reduce((sum, [, b]) => sum + b.total, 0);
          return n ? `Net ${money(pnl)} · ${n} closed ${n === 1 ? 'trade' : 'trades'}` : 'No closed trades this month';
        })()}</div>
        <div style="display:flex;gap:6px;">
          <button class="fxr-pill-dark fxr-cal-nav" data-fxr-act="cal-prev" aria-label="Previous month">${svgIcon('chevLeft', 15)}</button>
          <button class="fxr-pill-dark fxr-cal-nav" data-fxr-act="cal-next" aria-label="Next month">${svgIcon('chevRight', 15)}</button>
        </div>
      </div>
      <div class="fxr-cal-grid">
        ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="fxr-cal-head">${d}</div>`).join('')}
        ${Array.from({ length: firstDow }, () => `<div class="fxr-cal-day" style="opacity:0.25;"></div>`).join('')}
        ${Array.from({ length: daysInMonth }, (_, i) => {
          const day = i + 1;
          const key = `${calY}-${String(calM + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const b = m.calendar[key];
          const tone = b ? (b.pnl > 0 ? ' pos' : b.pnl < 0 ? ' neg' : '') : '';
          const title = b ? `${b.total} trades · ${b.wins}W/${b.losses}L${b.be ? `/${b.be}BE` : ''} · win rate ${b.pct == null ? '—' : `${b.pct.toFixed(0)}%`} · P&L ${money(b.pnl)}` : 'No closed trades';
          return `<div class="fxr-cal-day${tone}" title="${esc(title)}"><div class="top"><span>${b ? `${b.total}T` : ''}</span><span>${day}</span></div><div class="pnl" style="color:${b ? (b.pnl > 0 ? 'var(--up)' : b.pnl < 0 ? 'var(--down)' : 'var(--muted)') : 'var(--muted)'}">${b ? money(b.pnl) : ''}</div>${b ? `<div class="fxr-muted" style="font-size:10px;">${b.pct == null ? '' : `${b.pct.toFixed(0)}% win`}</div>` : ''}</div>`;
        }).join('')}
      </div>
    </div>
  `;
}

export function renderDrawdownTabHtml({ m, ddUnit, ddHelpOpen, money, svgIcon }) {
  const recovery = m.avgRecoveryDays == null ? '—' : m.avgRecoveryDays.toFixed(1);
  const ddSeries = ddUnit === '$' ? m.ddMoneySeries : m.ddSeries;
  const maxDdLabel = ddUnit === '$' ? `-${money(m.maxDdMoney)}` : `-${m.maxDdPct.toFixed(2)}%`;
  const avgDdLabel = ddUnit === '$' ? `-${money(m.avgDdMoney)}` : `-${m.avgDdPct.toFixed(2)}%`;

  const maeCols = m.maeHistogram.map((b) => ({
    label: `MAE ${b.label}R`,
    shortLabel: b.label,
    val: b.count,
    display: `${b.count} trade${b.count === 1 ? '' : 's'}`,
  }));

  return `
    <div class="fxr-card">
      <div class="fxr-card-head" style="flex-wrap:wrap;">
        <div><h3 class="fxr-card-title">Drawdown on Equity</h3><span class="fxr-muted">Retracement from equity high-water mark</span></div>
        <div class="fxr-btn-row">
          <button type="button" class="fxr-pill-dark" id="fxr-dd-help" style="padding:4px 10px;font-size:11.5px;">${svgIcon('info', 13)}<span>How this works?</span></button>
          <div class="fxr-unit-toggle" role="group" aria-label="Drawdown unit">
            <button type="button" class="fxr-gran-btn ${ddUnit === '$' ? 'on' : ''}" data-dd-unit="$">$</button>
            <button type="button" class="fxr-gran-btn ${ddUnit === '%' ? 'on' : ''}" data-dd-unit="%">%</button>
          </div>
        </div>
      </div>
      ${ddHelpOpen ? `<div class="fxr-info-box">Drawdown tracks every drop from a peak in closed equity until a new equity peak is achieved. Switching between <b>$</b> and <b>%</b> lets you compare absolute dollar pain versus % peak drop. MAE measures intratrade adverse excursion in initial Risk (R) before exit.</div>` : ''}
      ${m.trades.length ? drawdownBarSvg(ddSeries, { height: 195, unit: ddUnit, labels: m.ddLabels }) : '<p class="fxr-muted">No closed trades yet — the drawdown chart starts at your first close.</p>'}
    </div>

    <div class="fxr-grid-4">
      <div class="fxr-card"><div class="fxr-muted">Max Drawdown</div><div style="font-size:20px;font-weight:700;margin-top:6px;color:var(--down);">${maxDdLabel}</div></div>
      <div class="fxr-card"><div class="fxr-muted">AVG Drawdown on equity</div><div style="font-size:20px;font-weight:700;margin-top:6px;">${avgDdLabel}</div></div>
      <div class="fxr-card"><div class="fxr-muted">Time to recovery (days)</div><div style="font-size:20px;font-weight:700;margin-top:6px;">${recovery}</div></div>
      <div class="fxr-card"><div class="fxr-muted">Drawdown frequency</div><div style="font-size:20px;font-weight:700;margin-top:6px;">${m.ddFrequency}</div></div>
    </div>

    <div class="fxr-card">
      <div class="fxr-card-head">
        <h3 class="fxr-card-title">Maximum Adverse Excursion</h3>
        <span class="fxr-muted">Frequency by MAE (in R) · ${m.maeCount} trades tracked</span>
      </div>
      ${m.maeCount
        ? verticalColumnSvg(maeCols, { height: 185, color: 'var(--down)' })
        : '<p class="fxr-muted">Place an initial Stop Loss when opening positions to record real intratrade MAE excursion in R-multiples.</p>'}
    </div>

    <h3 class="fxr-card-title" style="margin-top:4px;">Drawdown on Winning Trades</h3>
    <div class="fxr-grid-3">
      <div class="fxr-card"><div class="fxr-muted">AVG Drawdown RR</div><div style="font-size:20px;font-weight:700;margin-top:6px;">${m.winDrawdown.avgRR == null ? '—' : m.winDrawdown.avgRR.toFixed(2)}</div></div>
      <div class="fxr-card"><div class="fxr-muted">Min Drawdown RR</div><div style="font-size:20px;font-weight:700;margin-top:6px;">${m.winDrawdown.minRR == null ? '—' : m.winDrawdown.minRR.toFixed(2)}</div></div>
      <div class="fxr-card"><div class="fxr-muted">Max Drawdown RR</div><div style="font-size:20px;font-weight:700;margin-top:6px;">${m.winDrawdown.maxRR == null ? '—' : m.winDrawdown.maxRR.toFixed(2)}</div></div>
    </div>
  `;
}

export function renderEducationHtml({ svgIcon }) {
  return `
    <div class="fxr-page-head">
      <h1 class="fxr-page-title">Tutorials &amp; Workspace Guide</h1>
      <button class="fxr-pill-blue" data-rail="testing" data-subtab="dashboard"><span>Back to Dashboard</span>${svgIcon('arrowRight', 14)}</button>
    </div>
    <div class="fxr-grid-2">
      <section class="fxr-card">
        <h3 class="fxr-card-title">1. Backtesting &amp; Prop Challenges</h3>
        <p class="fxr-muted" style="line-height:1.6;">Create a Backtesting or Prop Firm session directly from the Command Desk header. Prop sessions continuously enforce profit target (+8% default) and maximum drawdown (-10% default). Press <b>Play</b> on any session row to resume at your exact saved candle &amp; replay cursor.</p>
      </section>
      <section class="fxr-card">
        <h3 class="fxr-card-title">2. Long / Short Position → Instant Order Sync</h3>
        <p class="fxr-muted" style="line-height:1.6;">Draw a <b>Long</b> or <b>Short Position</b> tool directly on the chart. Click its Trade action bar button or the floating <b>+</b> button — the Order Drawer automatically switches to Market, Limit, or Stop with Entry, SL, and TP prefilled.</p>
      </section>
      <section class="fxr-card">
        <h3 class="fxr-card-title">3. Triple-Click Candle Settings &amp; CoRoT2b Indicators</h3>
        <p class="fxr-muted" style="line-height:1.6;">Triple-click any candlestick or click the top Settings gear icon to customize appearance, status line, scales, lines, canvas, alerts, and events. Load or author custom <b>CoRoT2b Script</b> indicators inside the Strategy Editor.</p>
      </section>
      <section class="fxr-card">
        <h3 class="fxr-card-title">4. Analytics, Breakeven Threshold &amp; Drawdown MAE</h3>
        <p class="fxr-muted" style="line-height:1.6;">Filter trades by Session, Asset, Side, Outcome, Tags, Strategy, Day, Time Window, or Timezone. Adjust <b>Breakeven Threshold ($)</b> to reclassify scratch trades cleanly, and inspect real intratrade <b>MAE / MFE R-multiples</b> in Performance, Drawdown, and SL/RR Simulation.</p>
      </section>
    </div>
  `;
}
