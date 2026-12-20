// Pure HTML renderers for Overview, Session Detail, Analytics Filter Bar, Performance, Drawdown, Prop & Education.
import {
  equityAreaSvg, sparklineSvg, profitFactorRingSvg, donutSvg, dualRingDonutSvg,
  radarSvg, bilateralBarSvg, verticalColumnSvg, deskColumnChartSvg, drawdownBarSvg, divergingRowsSvg,
} from './fxr-charts.js';
import { SESSIONS, WEEKDAYS } from './metrics.js';
import {
  COMMON_TIMEZONES, formatHoldDuration, formatReplaySpan, remainingDaysInfo,
} from './dash-filters.js';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const fmtMonthShort = (ym) => {
  const parts = String(ym || '').split('-');
  if (parts.length !== 2) return String(ym || '');
  const idx = Number(parts[1]) - 1;
  return `${MONTHS_SHORT[idx] || parts[1]} ${parts[0]}`;
};

export function renderOverviewHtml({
  d, m, s, sessions, journal = [], overviewScope, overviewRange,
  sessionSearch, sessionFilterType, sessionSort, expandedSessions, streak,
  subnavHtml, svgIcon, esc, money, displayTicker,
}) {
  const days = d.daysCount || Object.keys(s?.days || {}).length;
  const fmtSpanParts = (secs) => {
    const n = Math.max(0, Math.floor(Number(secs) || 0));
    if (!n) return '0<span class="bdesk-unit">min</span>';
    if (n < 60) return `${n}<span class="bdesk-unit">sec</span>`;
    if (n < 3600) return `${Math.floor(n / 60)}<span class="bdesk-unit">min</span>`;
    const dNum = Math.floor(n / 86400);
    const hNum = Math.floor((n % 86400) / 3600);
    const mNum = Math.floor((n % 3600) / 60);
    if (dNum > 0) return `${dNum}<span class="bdesk-unit">d</span> ${hNum}<span class="bdesk-unit">hr</span>`;
    return `${hNum}<span class="bdesk-unit">hr</span> ${mNum}<span class="bdesk-unit">min</span>`;
  };

  const monthEntries = Object.entries(d.months || {}).sort(([a], [b]) => a.localeCompare(b));
  const timeCols = monthEntries.map(([ym, ms]) => {
    const hrs = Number(((ms || 0) / 3600000).toFixed(2));
    const lbl = fmtMonthShort(ym);
    return {
      label: lbl,
      shortLabel: lbl,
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
    ? `<div class="bdesk-split" title="Buy ${buyPct.toFixed(1)}% / Sell ${sellPct.toFixed(1)}%"><span class="buy" style="width:${buyPct.toFixed(1)}%"></span><span class="sell" style="width:${sellPct.toFixed(1)}%"></span></div>
       <div class="bdesk-split-lbl"><span class="is-up">${buyPct.toFixed(1)}% buys</span><span class="bdesk-dot">·</span><span class="is-down">${sellPct.toFixed(1)}% sells</span></div>`
    : '<span class="bdesk-kpi-sub">No closed trades yet</span>';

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
  const fmtShortDate = (raw) => {
    if (!raw) return '';
    const dt = new Date(typeof raw === 'string' && raw.length === 10 ? `${raw}T00:00:00` : raw);
    if (Number.isNaN(dt.getTime())) return String(raw).slice(0, 10);
    return dt.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: '2-digit' });
  };
  const fmtSessionDates = (item) => {
    const start = item.startDate ? fmtShortDate(item.startDate) : fmtShortDate(item.createdAt);
    const end = item.endDate ? ` – ${fmtShortDate(item.endDate)}` : '';
    return `${start}${end}`;
  };
  const fmtDurationDays = (item) => {
    if (!item?.startDate || !item?.endDate) return '';
    const a = new Date(`${String(item.startDate).slice(0, 10)}T00:00:00`).getTime();
    const b = new Date(`${String(item.endDate).slice(0, 10)}T00:00:00`).getTime();
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return '';
    const diff = Math.round((b - a) / 86400000);
    return diff > 0 ? `${diff}d span` : '';
  };

  // Real workspace summaries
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

  const infoDot = (tip) => `<span class="sref-info bdesk-info" title="${esc(tip)}" aria-label="${esc(tip)}">i</span>`;
  const progPct = sessions.length ? Math.round((filteredSessions.length / sessions.length) * 100) : 0;

  return `
    ${subnavHtml}

    <!-- Elevated Quick-Action Launcher Strip -->
    <section class="bdesk-launchers" aria-label="Quick start actions">
      <button type="button" class="bdesk-launch is-primary" data-fxr-act="new-backtest">
        <span class="bdesk-launch-ico">${svgIcon('plus', 17)}</span>
        <span class="bdesk-launch-copy">
          <strong>Backtesting session</strong>
          <small>Launch a historical replay</small>
        </span>
        <span class="bdesk-launch-arrow" aria-hidden="true">→</span>
      </button>
      <button type="button" class="bdesk-launch is-prop" data-fxr-act="new-prop">
        <span class="bdesk-launch-ico">${svgIcon('trophy', 17)}</span>
        <span class="bdesk-launch-copy">
          <strong>Prop firm challenge</strong>
          <small>Test drawdown &amp; target rules</small>
        </span>
        <span class="bdesk-launch-arrow" aria-hidden="true">→</span>
      </button>
      <button type="button" class="bdesk-launch" data-rail="education">
        <span class="bdesk-launch-ico">${svgIcon('book', 16)}</span>
        <span class="bdesk-launch-copy">
          <strong>Tutorials &amp; guides</strong>
          <small>Workflows, shortcuts &amp; tips</small>
        </span>
        <span class="bdesk-launch-arrow" aria-hidden="true">→</span>
      </button>
    </section>

    <!-- Performance Header & Controls -->
    <div class="bdesk-perf-head">
      <div class="bdesk-perf-title">
        <h2>Performance</h2>
        <span class="bdesk-pnl-chip ${pnlTone}">
          Net P&amp;L <strong class="num">${m.pnl > 0 ? '+' : ''}${money(m.pnl)}</strong>
          <em>(${m.pct >= 0 ? '+' : ''}${m.pct.toFixed(2)}%)</em>
        </span>
      </div>
      <div class="bdesk-filters">
        <select class="bdesk-pill-select" id="fxr-ov-scope" aria-label="Overview scope">
          <option value="selected" ${overviewScope === 'selected' ? 'selected' : ''}>Selected Session</option>
          <option value="backtest" ${overviewScope === 'backtest' ? 'selected' : ''}>Backtesting</option>
          <option value="prop" ${overviewScope === 'prop' ? 'selected' : ''}>Prop Firm</option>
          <option value="all" ${overviewScope === 'all' ? 'selected' : ''}>All Sessions</option>
        </select>
        <select class="bdesk-pill-select" id="fxr-ov-range" aria-label="Overview date range">
          <option value="lifetime" ${overviewRange === 'lifetime' ? 'selected' : ''}>Lifetime</option>
          <option value="7d" ${overviewRange === '7d' ? 'selected' : ''}>Last 7d</option>
          <option value="30d" ${overviewRange === '30d' ? 'selected' : ''}>Last 30d</option>
          <option value="90d" ${overviewRange === '90d' ? 'selected' : ''}>Last 90d</option>
          <option value="ytd" ${overviewRange === 'ytd' ? 'selected' : ''}>YTD</option>
        </select>
      </div>
    </div>

    <!-- Asymmetric Bento Row 1: 2x2 KPIs + Tall Time Invested Column Chart -->
    <section class="bdesk-bento-top" aria-label="Key metrics and time invested">
      <div class="bdesk-kpi-2x2">
        <div class="bdesk-card bdesk-kpi">
          ${infoDot('Total active time spent reviewing and replaying charts.')}
          <span class="bdesk-kpi-lbl">${svgIcon('bars', 14)}<span>Time invested</span></span>
          <strong class="bdesk-kpi-val num">${fmtSpanParts(Math.round((d.chartMs || 0) / 1000))}</strong>
          <span class="bdesk-kpi-sub">Active chart session time</span>
        </div>
        <div class="bdesk-card bdesk-kpi">
          ${infoDot('Total market history replayed across UTC trading days.')}
          <span class="bdesk-kpi-lbl">${svgIcon('clock', 14)}<span>History replayed</span></span>
          <strong class="bdesk-kpi-val num">${fmtSpanParts(d.replaySeconds || 0)}</strong>
          <span class="bdesk-kpi-sub">${days} UTC ${days === 1 ? 'day' : 'days'} covered</span>
        </div>
        <div class="bdesk-card bdesk-kpi">
          ${infoDot('Closed trades split between long (buy) and short (sell) positions.')}
          <span class="bdesk-kpi-lbl">${svgIcon('performance', 14)}<span>Trades taken</span></span>
          <strong class="bdesk-kpi-val num">${m.trades.length}</strong>
          ${splitBar}
        </div>
        <div class="bdesk-card bdesk-kpi">
          ${infoDot('Percentage of closed trades ending in positive net P&L.')}
          <span class="bdesk-kpi-lbl">${svgIcon('award', 14)}<span>Overall win rate</span></span>
          <strong class="bdesk-kpi-val num">${m.winRate == null ? '—' : `${m.winRate.toFixed(0)}<span class="bdesk-unit">%</span>`}</strong>
          <span class="bdesk-kpi-sub">${m.winCount}W · ${m.lossCount}L${m.beCount ? ` · ${m.beCount}B` : ''}</span>
        </div>
      </div>

      <div class="bdesk-card bdesk-chart-card">
        <div class="bdesk-card-head">
          <h3>Time Invested</h3>
          <span class="bdesk-card-meta">${timeCols.length ? `${timeCols.length} ${timeCols.length === 1 ? 'month' : 'months'}` : 'Monthly hours'}</span>
        </div>
        <div class="bdesk-chart-body">
          ${timeCols.length
            ? deskColumnChartSvg(timeCols, {
                width: 540,
                height: 224,
                minMax: 0.25,
                tickCount: 6,
                colorTop: '#FBBF24',
                colorBottom: '#D97706',
                formatTick: (v) => (v <= 0.001 ? '0h' : `${v.toFixed(v < 1 ? 2 : 1)}h`),
              })
            : `<div class="bdesk-chart-empty"><strong class="num">0.0h</strong><span>Log replay time on a chart to populate monthly bars.</span></div>`}
        </div>
      </div>
    </section>

    <!-- Bento Row 2: Win Rate + Clean Non-Clipped Trades by Symbol -->
    <section class="bdesk-bento-mid" aria-label="Win rate and symbol breakdown">
      <div class="bdesk-card bdesk-chart-card">
        <div class="bdesk-card-head">
          <h3>Win Rate</h3>
          <span class="bdesk-card-meta">${wrCols.length ? 'By month' : '0% – 100%'}</span>
        </div>
        <div class="bdesk-chart-body">
          ${wrCols.length
            ? deskColumnChartSvg(wrCols, {
                width: 540,
                height: 210,
                minMax: 100,
                tickCount: 6,
                colorTop: '#3B82F6',
                colorBottom: '#1D4ED8',
                suffix: '%',
                formatTick: (v) => `${Math.round(v)}%`,
              })
            : `<div class="bdesk-chart-empty"><strong class="num">—</strong><span>Close trades to see monthly win rate accuracy.</span></div>`}
        </div>
      </div>

      <div class="bdesk-card bdesk-chart-card">
        <div class="bdesk-card-head">
          <h3>Trades by Symbol</h3>
          <span class="bdesk-card-meta">${m.bySymbol.length ? `${m.bySymbol.length} ${m.bySymbol.length === 1 ? 'market' : 'markets'}` : 'Instrument share'}</span>
        </div>
        <div class="bdesk-chart-body bdesk-sym-body">
          ${m.bySymbol.length
            ? `<div class="bdesk-sym-list">
                ${m.bySymbol.slice(0, 6).map((r, idx) => {
                  const pct = Math.max(8, (r.total / symMax) * 100);
                  const tone = r.pnl > 0 ? 'is-up' : r.pnl < 0 ? 'is-down' : '';
                  const grads = ['g1', 'g2', 'g3', 'g4'];
                  return `
                    <div class="bdesk-sym-row">
                      <div class="bdesk-sym-meta">
                        <span class="bdesk-sym-name" title="${esc(r.label)}">${esc(displayTicker(r.label))}</span>
                        <span class="bdesk-sym-stats num"><b>${r.total}</b> ${r.total === 1 ? 'trade' : 'trades'} · <em class="${tone}">${r.pnl > 0 ? '+' : ''}${money(r.pnl)}</em></span>
                      </div>
                      <div class="bdesk-sym-track">
                        <div class="bdesk-sym-fill ${grads[idx % grads.length]}" style="width:${pct.toFixed(1)}%"></div>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>`
            : `<div class="bdesk-chart-empty"><strong class="num">0</strong><span>Symbol distribution appears after your first closed trade.</span></div>`}
        </div>
      </div>
    </section>

    <!-- Recent Sessions Card Stack -->
    <section class="bdesk-sessions" aria-label="Recent sessions">
      <div class="bdesk-sessions-head">
        <h3>Recent Sessions</h3>
        <div class="bdesk-sessions-prog">
          <span class="num">${filteredSessions.length}</span> out of <span class="num">${sessions.length}</span> ${sessions.length === 1 ? 'session' : 'sessions'}
          <i aria-hidden="true"><b style="width:${progPct}%"></b></i>
        </div>
      </div>

      <div class="bdesk-sessions-bar">
        <div class="bdesk-search">
          ${svgIcon('search', 14)}
          <input type="search" id="fxr-sess-search" value="${esc(sessionSearch || '')}" placeholder="Search sessions, symbols, strategies…" aria-label="Search sessions">
        </div>
        <div class="bdesk-sessions-tools">
          <select class="bdesk-pill-select" id="fxr-sess-type" aria-label="Filter session mode">
            <option value="all" ${sessionFilterType === 'all' ? 'selected' : ''}>All Types</option>
            <option value="backtest" ${sessionFilterType === 'backtest' ? 'selected' : ''}>Backtest</option>
            <option value="prop" ${sessionFilterType === 'prop' ? 'selected' : ''}>Prop Firm</option>
          </select>
          <select class="bdesk-pill-select" id="fxr-sess-sort" aria-label="Sort sessions">
            <option value="newest" ${sessionSort === 'newest' ? 'selected' : ''}>Newest to oldest</option>
            <option value="oldest" ${sessionSort === 'oldest' ? 'selected' : ''}>Oldest to newest</option>
            <option value="balance" ${sessionSort === 'balance' ? 'selected' : ''}>Highest balance</option>
            <option value="trades" ${sessionSort === 'trades' ? 'selected' : ''}>Most trades</option>
          </select>
        </div>
      </div>

      <div class="bdesk-sess-list">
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
          const spanBadge = fmtDurationDays(item);
          const netTone = net > 0 ? 'is-up' : net < 0 ? 'is-down' : '';
          return `
            <article class="bdesk-sess-card ${isAct ? 'is-active' : ''}" data-sess-card="${esc(item.id)}">
              <div class="bdesk-sess-main">
                <button type="button" class="bdesk-play-btn ${isAct ? 'is-active' : ''}" data-launch="${esc(item.id)}" title="Resume session on chart" aria-label="Open ${esc(item.name)} on chart">${svgIcon('play', 12)}</button>
                <div class="bdesk-sess-info">
                  <div class="bdesk-sess-top">
                    <strong class="bdesk-sess-name">${esc(item.name)}</strong>
                    <span class="bdesk-chip ${item.mode === 'prop' ? 'is-prop' : ''}">${item.mode === 'prop' ? 'Prop' : 'Backtest'}</span>
                    ${spanBadge ? `<span class="bdesk-chip is-subtle">${esc(spanBadge)}</span>` : ''}
                    ${isAct ? '<span class="bdesk-chip is-live">Active</span>' : ''}
                  </div>
                  <div class="bdesk-sess-meta">
                    <span>${esc(fmtSessionDates(item))}</span>
                    <span class="bdesk-dot">·</span>
                    <span class="num bdesk-bal">${money(curBal)}</span>
                    <span class="bdesk-dot">·</span>
                    <span class="bdesk-sym-tag num">${esc(displayTicker(item.symbol))} · ${esc(item.tf || '15m')}</span>
                  </div>
                </div>
                <div class="bdesk-sess-right">
                  <div class="bdesk-rem-meter">
                    <i aria-hidden="true"><b style="width:${rem.pct != null ? rem.pct.toFixed(1) : '18'}%"></b></i>
                    <span>${esc(rem.label && rem.label !== 'Automatic' ? rem.label : `${smTrades.length} ${smTrades.length === 1 ? 'trade' : 'trades'}`)}</span>
                  </div>
                  <div class="bdesk-sess-actions">
                    <button type="button" class="bdesk-ico-btn is-danger" data-del-session="${esc(item.id)}" title="Delete" aria-label="Delete ${esc(item.name)}">${svgIcon('trash', 14)}</button>
                    <button type="button" class="bdesk-ico-btn" data-sess-edit="${esc(item.id)}" title="Settings" aria-label="Edit ${esc(item.name)}">${svgIcon('edit', 14)}</button>
                    <button type="button" class="bdesk-ico-btn" data-sess-analytics="${esc(item.id)}" title="Analytics" aria-label="Analytics for ${esc(item.name)}">${svgIcon('bars', 14)}</button>
                    <button type="button" class="bdesk-ico-btn" data-sess-dup="${esc(item.id)}" title="Duplicate" aria-label="Duplicate ${esc(item.name)}">${svgIcon('copy', 14)}</button>
                    <button type="button" class="bdesk-summary-btn" data-sess-analytics="${esc(item.id)}">${svgIcon('search', 12)}<span>Summary</span></button>
                    <button type="button" class="bdesk-ico-btn bdesk-chev-btn" data-sess-toggle="${esc(item.id)}" aria-expanded="${isOpen}" title="Details" aria-label="Toggle ${esc(item.name)} details">${svgIcon(isOpen ? 'chevUp' : 'chevDown', 14)}</button>
                  </div>
                </div>
              </div>
              ${isOpen ? `
                <div class="bdesk-sess-drawer">
                  <div><span>Net P&amp;L</span><strong class="num ${netTone}">${net > 0 ? '+' : ''}${money(net)}</strong></div>
                  <div><span>Closed Trades</span><strong class="num">${smTrades.length}</strong></div>
                  <div><span>Win Rate</span><strong class="num">${winRate != null ? `${winRate}%` : '—'}</strong></div>
                  <div><span>UTC Days</span><strong class="num">${dCount}</strong></div>
                  <div><span>Chart Time</span><strong class="num">${formatReplaySpan(Math.round((item.chartMs || 0) / 1000))}</strong></div>
                  ${item.description ? `<p class="bdesk-drawer-note">${esc(item.description)}</p>` : ''}
                </div>
              ` : ''}
            </article>
          `;
        }).join('') : '<div class="bdesk-empty-list">No sessions match your current filter.</div>'}
      </div>
    </section>

    <!-- Compact Backframe Workspace Strip -->
    <section class="bdesk-util-strip" aria-label="Workspace tools">
      <div class="bdesk-card bdesk-util-card">
        <div class="bdesk-util-head">
          <span>Atlas Companion</span>
          <small class="num" id="bf-desk-voice-name">${esc(voiceLabel)}</small>
        </div>
        <div class="bdesk-util-stats">
          <span><b class="num" id="bf-desk-mem-rules">${memSnap.rulesCount}</b> rules</span>
          <span><b class="num" id="bf-desk-mem-levels">${memSnap.levelsCount}</b> marks</span>
          <span><b class="num" id="bf-desk-mem-digest">${memSnap.exchangesCount}</b> notes</span>
        </div>
        <div class="bdesk-util-btns">
          <button type="button" class="bf-side-btn primary" data-open-atlas>Open Atlas</button>
          <button type="button" class="bf-side-btn" data-open-atlas-memory>Memory</button>
          <button type="button" class="bf-side-btn" data-open-atlas-voice>Voice</button>
        </div>
      </div>

      <div class="bdesk-card bdesk-util-card">
        <div class="bdesk-util-head">
          <span>Trade Journal</span>
          <button type="button" class="bf-link-btn" data-rail="journal">Open →</button>
        </div>
        <div class="bdesk-util-stats">
          <span><b class="num">${jList.length}</b> entries</span>
          <span><b class="num">${jVoiceCount}</b> voice memos</span>
        </div>
        <p class="bdesk-util-note">${jLatest ? esc(jLatest.title || jLatest.setup || 'Latest entry saved') : 'Log setups with screenshots and voice notes.'}</p>
      </div>

      <div class="bdesk-card bdesk-util-card">
        <div class="bdesk-util-head">
          <span>Workspace</span>
          <small class="num">${streak || 0}d streak</small>
        </div>
        <div class="bdesk-util-stats">
          <span><b class="num">${btCount}</b> backtest</span>
          <span><b class="num">${propCount}</b> prop</span>
          <span><b class="num">${totalTradesAll}</b> closed</span>
        </div>
        <div class="bdesk-util-btns">
          <button type="button" class="bf-side-btn" data-subtab="analytics">Open Analytics</button>
        </div>
      </div>
    </section>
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

  const fmtPrettyDate = (raw) => {
    if (!raw) return '';
    const d = new Date(raw.length === 10 ? `${raw}T00:00:00` : raw);
    if (Number.isNaN(d.getTime())) return String(raw).slice(0, 10);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  };
  const fmtSessionRange = (item) => {
    if (!item) return '';
    const start = item.startDate ? fmtPrettyDate(item.startDate) : fmtPrettyDate(item.createdAt);
    const end = item.endDate ? ` - ${fmtPrettyDate(item.endDate)}` : '';
    return `${start}${end}`;
  };
  const actStartStr = fmtSessionRange(s);
  const actRemText = rem?.label && rem.label !== 'Automatic' ? rem.label : 'Active';
  const kpiTone = (v) => (v > 0 ? 'var(--up)' : v < 0 ? 'var(--down)' : 'var(--text-strong)');
  const infoDot = (tip) => `<span class="sref-info" title="${esc(tip)}" aria-label="${esc(tip)}">i</span>`;

  return `
    ${subnavHtml}

    <div class="sref-topbar">
      <div class="sref-picker-wrap">
        <span class="sref-picker-label">Select session</span>
        ${s ? `
          <div class="sref-picker-card">
            <div class="sref-picker-text">
              <strong class="sref-picker-name">${esc(s.name)}</strong>
              <span class="sref-picker-sym">${esc(s.symbol)}</span>
              <span class="sref-picker-meta">Current Balance: ${money(m.balance)}</span>
              <span class="sref-picker-meta">${esc(actStartStr)}</span>
            </div>
            <span class="sref-picker-chev" aria-hidden="true">${svgIcon('chevDown', 14)}</span>
            <select id="fxr-session-select" class="sref-native-select" aria-label="Select session">
              ${sessions.map((x) => {
                const xNet = (x.trades || []).reduce((sum, tr) => sum + (Number(tr.pnl) || 0), 0);
                return `<option value="${esc(x.id)}" ${x.id === s?.id ? 'selected' : ''}>${esc(x.name)} · ${esc(x.symbol)} (${money((Number(x.balance) || 0) + xNet)})</option>`;
              }).join('')}
            </select>
          </div>
        ` : `
          <div class="sref-picker-card sref-picker-empty">
            <span class="sref-picker-meta">No sessions yet</span>
          </div>
        `}
      </div>

      <div class="sref-actions">
        <button type="button" class="sref-btn sref-btn-blue" data-fxr-act="new-backtest"><span>+</span><span>New session</span></button>
        <button type="button" class="sref-btn sref-btn-dark" data-subtab="analytics"><span>Analytics</span>${svgIcon('chevDown', 12)}</button>
        ${s ? `<button type="button" class="sref-btn sref-btn-ghost" data-sess-edit="${esc(s.id)}">Session Settings</button>` : ''}
        ${s ? `<button type="button" class="sref-btn sref-btn-danger" data-del-session="${esc(s.id)}">Delete session</button>` : ''}
      </div>
    </div>

    ${propBanner}

    ${s ? `
      <div class="sref-hero-grid">
        <section class="sref-card sref-hero-card">
          <div class="sref-hero-top">
            <div class="sref-hero-left">
              <h2 class="sref-hero-name">${esc(s.name)}</h2>
              <p class="sref-hero-sub">${esc(s.strategy || 'No strategy')} - <span class="mono">${esc(s.symbol)}</span></p>
            </div>
            <div class="sref-hero-bal">
              <span class="sref-hero-bal-lbl">Account balance</span>
              <strong class="sref-hero-bal-val">${money(m.balance)}</strong>
            </div>
          </div>
          <div class="sref-hero-dates">
            <span class="sref-hero-date-txt">${esc(actStartStr)}</span>
            <span class="sref-rem-pill"><i aria-hidden="true"></i>${esc(actRemText)}</span>
          </div>
          <div class="sref-hero-cta">
            <button type="button" class="sref-btn sref-btn-blue sref-btn-go" data-launch="${esc(s.id)}"><span>Go to chart</span>${svgIcon('play', 11)}</button>
          </div>
        </section>

        <section class="sref-card sref-desc-card">
          <div class="sref-desc-head">
            <h3>Description</h3>
            <button type="button" class="sref-circle-btn" id="fxr-desc-edit-btn" title="Edit description" aria-label="Edit description">${svgIcon('edit', 14)}</button>
          </div>
          ${editingDesc ? `
            <div class="sref-desc-editor">
              <textarea id="fxr-desc-input" rows="3" placeholder="Add rules, session goals, or post-trade notes...">${esc(s.description || '')}</textarea>
              <div class="sref-desc-actions">
                <button type="button" class="sref-btn sref-btn-dark" id="fxr-desc-cancel">Cancel</button>
                <button type="button" class="sref-btn sref-btn-blue" id="fxr-desc-save">Save</button>
              </div>
            </div>
          ` : (s.description
            ? `<p class="sref-desc-body">${esc(s.description)}</p>`
            : `<p class="sref-desc-body sref-desc-empty">No description yet.</p>`)}
        </section>
      </div>

      ${m.trades.length ? `
        <section class="sref-card sref-chart-box">
          <div class="fxr-card-head"><h3 class="fxr-card-title">Equity</h3><span class="fxr-muted">${m.trades.length} closed ${m.trades.length === 1 ? 'trade' : 'trades'}</span></div>
          <div class="fxr-detail-chart-wrap">${equityAreaSvg(m.equityPts, { width: 1080, height: 240, showXAxis: true, showDots: true, fontSize: 12.5 })}</div>
        </section>
        <div class="fxr-grid-2 fxr-perf-duo">
          <section class="fxr-card fxr-chart-card">
            <div class="fxr-card-head"><h3 class="fxr-card-title">Monthly Performance</h3><span class="fxr-muted">Closed trades</span></div>
            ${perf.monthRows.length ? `<div class="fxr-detail-chart-wrap">${divergingRowsSvg(perf.monthRows, 260, false, { width: 600, fontSize: 12.5 })}</div>` : `<div class="fxr-empty-plot">${svgIcon('analytics', 18)}<span>No monthly data yet.</span></div>`}
          </section>
          <section class="fxr-card fxr-chart-card">
            <div class="fxr-card-head"><h3 class="fxr-card-title">Daily Performance</h3><span class="fxr-muted">By weekday</span></div>
            <div class="fxr-detail-chart-wrap">${verticalColumnSvg(recentDays, { width: 600, height: 260, currency: true, fontSize: 12.5 })}</div>
          </section>
        </div>
      ` : `<p class="sref-no-analytics">No analytics here yet.</p>`}

      <div class="sref-kpi-grid">
        <div class="sref-kpi-card">
          ${infoDot('Net realized profit and loss across closed trades.')}
          <span class="sref-kpi-lbl">Total Pnl</span>
          <strong class="sref-kpi-val" style="color:${kpiTone(m.pnl)}">${money(m.pnl)}</strong>
        </div>
        <div class="sref-kpi-card">
          ${infoDot('Percentage of closed trades ending in profit.')}
          <span class="sref-kpi-lbl">Win Rate</span>
          <strong class="sref-kpi-val">${m.winRate == null ? '0%' : `${m.winRate.toFixed(0)}%`}</strong>
        </div>
        <div class="sref-kpi-card">
          ${infoDot('Average reward-to-risk payoff ratio.')}
          <span class="sref-kpi-lbl">Risk/Reward</span>
          <strong class="sref-kpi-val">${m.payoffRatio == null ? '0.00' : rrRatio}</strong>
        </div>
        <div class="sref-kpi-card">
          ${infoDot('Net gain or loss during the current month.')}
          <span class="sref-kpi-lbl">Month Gain/Loss</span>
          <strong class="sref-kpi-val" style="color:${kpiTone(m.monthPnl)}">${money(m.monthPnl)}</strong>
        </div>
        <div class="sref-kpi-card">
          ${infoDot('Net gain or loss during the current week.')}
          <span class="sref-kpi-lbl">Week Gain/Loss</span>
          <strong class="sref-kpi-val" style="color:${kpiTone(m.weekPnl)}">${money(m.weekPnl)}</strong>
        </div>
        <div class="sref-kpi-card">
          ${infoDot('Net gain or loss today.')}
          <span class="sref-kpi-lbl">Daily Gain/Loss</span>
          <strong class="sref-kpi-val" style="color:${kpiTone(m.dayPnl)}">${money(m.dayPnl)}</strong>
        </div>
      </div>

      <section class="sref-trades-section">
        <div class="sref-trades-head">
          <h3>Recent Trades</h3>
          <button type="button" class="sref-btn sref-btn-dark sref-journal-btn" data-rail="journal">${svgIcon('book', 14)}<span>Journal</span></button>
        </div>
        ${pageRows.length ? `
          <div class="sref-card sref-trades-card">
            <div class="fxr-table-wrap">
              <table class="fxr-table">
                <thead><tr><th>Name</th><th>Date</th><th>Symbol</th><th>Side</th><th>RR</th><th>Tags</th><th>ROI</th></tr></thead>
                <tbody>
                  ${pageRows.map((t) => {
                    const rMult = t.risk ? `${(t.pnl / t.risk) >= 0 ? '+' : ''}${(t.pnl / t.risk).toFixed(2)}R` : '—';
                    return `
                      <tr>
                        <td>${esc(s?.name || t.symbol)}</td>
                        <td>${t.closeTime ? new Date(t.closeTime).toLocaleString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                        <td class="mono">${esc(t.symbol)}</td>
                        <td><span class="fxr-side-txt ${t.side === 'buy' ? 'up' : 'down'}">${t.side.toUpperCase()}</span></td>
                        <td class="mono">${rMult}</td>
                        <td>${(t.tags || []).map((tg) => `<span class="fxr-muted">#${esc(tg)}</span>`).join(' · ') || '<span class="fxr-muted">—</span>'}</td>
                        <td class="mono" style="color:${t.pnl >= 0 ? 'var(--up)' : 'var(--down)'};font-weight:700">${money(t.pnl)}</td>
                      </tr>
                    `;
                  }).join('')}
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
        ` : `
          <div class="sref-trades-empty">
            <svg class="sref-empty-bars" viewBox="0 0 220 112" width="210" height="106" fill="none" aria-hidden="true">
              <rect x="6" y="8" width="208" height="26" rx="5" fill="#181A22" stroke="#262A36" stroke-width="1"/>
              <rect x="176" y="15" width="24" height="12" rx="3" fill="#232631"/>
              <rect x="6" y="43" width="208" height="26" rx="5" fill="#181A22" stroke="#262A36" stroke-width="1"/>
              <rect x="176" y="50" width="24" height="12" rx="3" fill="#232631"/>
              <rect x="6" y="78" width="208" height="26" rx="5" fill="#181A22" stroke="#262A36" stroke-width="1"/>
              <rect x="176" y="85" width="24" height="12" rx="3" fill="#232631"/>
            </svg>
            <h4>No trades taken yet</h4>
            <p>Get started by placing some orders</p>
            <button type="button" class="sref-btn sref-btn-blue sref-btn-go" data-launch="${esc(s.id)}"><span>Go to chart</span>${svgIcon('arrowRight', 13)}</button>
          </div>
        `}
      </section>
    ` : `
      <div class="fxr-empty-sessions">
        <h2>Sessions is where your backtesting lives</h2>
        <p>Pick a market, choose a date, and start testing just like a real trading session</p>
        <button type="button" class="es-cta" data-fxr-act="new-backtest">Create your first session</button>
        <button type="button" class="es-link" data-rail="education">Learn how sessions work</button>
      </div>
    `}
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
