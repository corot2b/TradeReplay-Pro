// ICT-kill Zones & Levels
// Wickline community script by Tonylo-lab, shared under the MIT license.
// Discussion, updates and likes: https://github.com/keptaduona/wickline/issues/33
if (typeof draw === 'undefined') throw new Error('This script needs Wickline 0.1.24 or newer. Update Wickline to run it.');

// SPDX-License-Identifier: MIT
// ICT Kill Zones & Levels — Wickline editor script, v2.0.1.
// New independent study, not a Pine/TFO port. Requires keyed/grouped inputs and draw API.
// CREATE A NEW SCRIPT. Compact v1.1.0 and its in0..in6 settings remain independent.
// Membership is by candle OPEN time in the selected zone. Boxes contain observed bars
// only and redraw flat to their observed extremes; developing boxes are not signals.
// Session pivots/statistics require an exact observed start, contiguous UTC candles,
// a covered closing boundary AND a later candle confirming the session has ended.
// Calendar OHLC uses previous closed, observed nonempty periods, NOT exchange-session
// OHLC. The initial loaded partial period is excluded. Load enough complete history.
// Events use the first observed candle at/after HH:MM on the SAME local date. Gaps and
// coarse candles delay anchors; no exact intra-candle price/time is reconstructed.
indicator('ICT Kill Zones & Levels', { overlay: true, shortName: 'KZP', inputsInLegend: false, requires: '0.1.24' });

const G_KZ = 'KILLZONES', G_PIVOT = 'PIVOTS', G_RANGE = 'RANGE DATA & LEVELS';
const G_PERIOD = 'DAY / WEEK / MONTH', G_OPEN = 'OPENING PRICES', G_STAMP = 'TIMESTAMPS', G_GLOBAL = 'GLOBAL';
const STYLE_OPTIONS = ['Solid', 'Dashed', 'Dotted'];
function setting(title, value, key, group, config) {
  return input(title, value, { key, group, ...config });
}
const showBoxes = setting('Show Boxes', true, 'kz_boxes', G_KZ, { inline: 'boxes' });
const sessionLimit = setting('Session Limit', 3, 'kz_limit', G_KZ, {
  inline: 'boxes', min: 1, max: 5, step: 1,
  tooltip: 'Recent boxes per session and retained occurrences/periods per feature (1–5). All core history fits; only optional range projections may be budget-limited.',
});
const sessionDefaults = [
  ['asia', 'ASIA', true, '#2962ff', '20:00', '00:00'],
  ['lndn', 'LNDN', true, '#f23645', '02:00', '05:00'],
  ['nyam', 'NYAM', true, '#089981', '09:30', '11:00'],
  ['nyl', 'NYL', false, '#ff9800', '12:00', '13:00'],
  ['nypm', 'NYPM', true, '#e040fb', '13:30', '16:00'],
  ['rth', 'RTH', false, '#787b86', '09:30', '16:00'],
];
const sessions = sessionDefaults.map(([id, name, on, color, start, end]) => ({
  id, name,
  on: setting(name, on, 'kz_' + id + '_on', G_KZ, { inline: id }),
  color: setting(name + ' Color', color, 'kz_' + id + '_color', G_KZ, {
    inline: id, type: 'color', hideLabel: true, tooltip: 'Shared by ' + name + ' box, pivots, midpoint and range levels.',
  }),
  start: setting(name + ' Start', start, 'kz_' + id + '_start', G_KZ, { inline: id, type: 'time', hideLabel: true }),
  end: setting(name + ' End', end, 'kz_' + id + '_end', G_KZ, { inline: id, type: 'time', hideLabel: true }),
}));
const boxOpacity = setting('Box Opacity (%)', 15, 'kz_opacity', G_KZ, { min: 0, max: 80, step: 1 });

const showPivots = setting('Show Pivots', true, 'pivot_show', G_PIVOT, { inline: 'pivots' });
const pivotStyle = setting('Pivot Style', 'Solid', 'pivot_style', G_PIVOT, { inline: 'pivots', options: STYLE_OPTIONS });
const pivotWidth = setting('Pivot Width', 1, 'pivot_width', G_PIVOT, { inline: 'pivots', min: 1, max: 4, step: 1 });
const showMidpoints = setting('Midpoints', false, 'pivot_mid', G_PIVOT, { inline: 'midpoints' });
const midpointStyle = setting('Midpoint Style', 'Dotted', 'pivot_mid_style', G_PIVOT, { inline: 'midpoints', options: STYLE_OPTIONS });
const midpointWidth = setting('Midpoint Width', 1, 'pivot_mid_width', G_PIVOT, { inline: 'midpoints', min: 1, max: 4, step: 1 });
const pivotLabels = setting('Pivot Labels', true, 'pivot_labels', G_PIVOT, {});
const pivotExtension = setting('Extend Pivots', 'Until strict break', 'pivot_extension', G_PIVOT, {
  options: ['Until strict break', 'Until next same session', 'Off'],
  tooltip: 'Strict > High / < Low independently, including the breaking candle. Off hides post-session pivots and midpoints. Broken High AND Low names sit below their actual endpoint.',
});
const levelHistory = setting('Session Level History', 'Retained sessions', 'pivot_history', G_PIVOT, {
  options: ['Latest completed', 'Retained sessions'],
  tooltip: 'Boxes retain Session Limit independently. Levels use the latest completed session, or up to Session Limit completed sessions per type.',
});
const breakAlerts = setting('Notify Broken Pivots', false, 'pivot_alerts', G_PIVOT, {
  tooltip: 'Local notices for first strict breaks on the newest observed candle. Same-session/side sources aggregate (max 12 notices). The host suppresses initial/restart replay; not trading alerts.',
});

const showRangeTable = setting('Range Table', false, 'range_table', G_RANGE, { inline: 'table' });
const rangePosition = setting('Table Position', 'Top Right', 'range_position', G_RANGE, {
  inline: 'table', options: ['Top Right', 'Top Left', 'Bottom Right', 'Bottom Left'],
});
const rangeLookback = setting('Completed Sessions', 20, 'range_lookback', G_RANGE, { inline: 'statistics', min: 1, max: 100, step: 1 });
const rangeMethod = setting('Range Statistic', 'Average', 'range_method', G_RANGE, { inline: 'statistics', options: ['Average', 'Median'] });
const showRangeLevels = setting('Range Levels', false, 'range_levels', G_RANGE, { inline: 'range-levels' });
const rangeStyle = setting('Range Level Style', 'Dotted', 'range_style', G_RANGE, { inline: 'range-levels', options: STYLE_OPTIONS });
const rangeWidth = setting('Range Level Width', 1, 'range_width', G_RANGE, { inline: 'range-levels', min: 1, max: 4, step: 1 });
const multiplierText = setting('Prior Range Multipliers', '0.25/0.5/1.0', 'range_multipliers', G_RANGE, {
  type: 'textarea',
  tooltip: 'Up to four positive distinct multipliers ≤10, separated by /, commas or whitespace. After a session completes, project High + range×m and Low − range×m until next same session/cutoff. Not a proprietary TFO calculation.',
});

const periods = [
  ['day', 'Day', '#787b86', 'PD'],
  ['week', 'Week', '#ff9800', 'PW'],
  ['month', 'Month', '#e040fb', 'PM'],
].map(([id, name, color, prefix]) => ({
  id, name, prefix,
  showOpen: setting(name[0] + ' Open', false, id + '_open', G_PERIOD, { inline: id, tooltip: 'Previous ' + name + ' Open (' + prefix + 'O). D/W/M = Day/Week/Month. Uses the previous closed observed period, not the current unfinished period.' }),
  showHL: setting(name[0] + ' H/L', true, id + '_hl', G_PERIOD, { inline: id, tooltip: 'Previous ' + name + ' High/Low (' + prefix + 'H/' + prefix + 'L). D/W/M = Day/Week/Month; uses the previous closed observed period.' }),
  showMid: setting(name[0] + ' Mid', true, id + '_mid', G_PERIOD, { inline: id, tooltip: 'Previous ' + name + ' Midline: midpoint of the previous closed observed period high and low. D/W/M = Day/Week/Month.' }),
  showClose: setting(name[0] + ' Close', false, id + '_close', G_PERIOD, { inline: id, tooltip: 'Previous ' + name + ' Close (' + prefix + 'C). D/W/M = Day/Week/Month; uses the previous closed observed period.' }),
  showDivider: setting(name[0] + ' Divider', false, id + '_divider', G_PERIOD, { inline: id, tooltip: name + ' Divider: marks the first observed candle of each local calendar period. D/W/M = Day/Week/Month; weeks start Monday.' }),
  color: setting(name + ' Color', color, id + '_color', G_PERIOD, { inline: id, type: 'color', hideLabel: true }),
}));
const periodStyle = setting('Period Line Style', 'Dashed', 'period_style', G_PERIOD, { inline: 'period-style', options: STYLE_OPTIONS });
const periodWidth = setting('Period Line Width', 1, 'period_width', G_PERIOD, { inline: 'period-style', min: 1, max: 4, step: 1 });
const periodHistory = setting('Period History', 'Retained periods', 'period_history', G_PERIOD, {
  options: ['Current period', 'Retained periods'],
  tooltip: 'Values belong to the preceding closed observed nonempty calendar period. Initial partial history is excluded; Monday weeks, local calendar dates. Empty holidays/weekends are skipped.',
});

const showOpeningPrices = setting('Opening Prices', true, 'opening_show', G_OPEN, {});
const openingText = setting('Opening Price Rows', '0930, blue, NY Open\n1200, orange, Midday\n1600, #ff0000, Close\n// 0000, yellow, Midnight', 'opening_rows', G_OPEN, {
  type: 'textarea',
  tooltip: 'HHMM, color, label — one per row; // comments ignored. Up to eight events. Colors: #RRGGBB/#RGB or standard named colors. First observed bar at/after the time on the same date; lines end that date/cutoff. Gaps/coarse bars delay the anchor.',
});
const openingHistory = setting('Opening Price History', 'Latest occurrence', 'opening_history', G_OPEN, { options: ['Latest occurrence', 'Retained days'] });
const openingStyle = setting('Opening Price Style', 'Dotted', 'opening_style', G_OPEN, { inline: 'opening-style', options: STYLE_OPTIONS });
const openingWidth = setting('Opening Price Width', 1, 'opening_width', G_OPEN, { inline: 'opening-style', min: 1, max: 4, step: 1 });

const showTimestamps = setting('Timestamps', true, 'stamp_show', G_STAMP, {});
const timestampText = setting('Timestamp Rows', '0930, green\n1200, orange\n1600, red\n// 0000, yellow, Midnight', 'stamp_rows', G_STAMP, {
  type: 'textarea', tooltip: 'HHMM, color[, label] — one per row; // comments ignored. Up to eight events. First observed bar at/after time on the same date; never a future marker.',
});
const timestampHistory = setting('Timestamp History', 'Latest occurrence', 'stamp_history', G_STAMP, { options: ['Latest occurrence', 'Retained days'] });
const timestampStyle = setting('Timestamp Style', 'Dotted', 'stamp_style', G_STAMP, { inline: 'stamp-style', options: STYLE_OPTIONS });
const timestampWidth = setting('Timestamp Width', 1, 'stamp_width', G_STAMP, { inline: 'stamp-style', min: 1, max: 4, step: 1 });

const cutoffOn = setting('Session / Opening Cutoff', false, 'global_cutoff_on', G_GLOBAL, {
  inline: 'cutoff', tooltip: 'Stop session pivots/range levels and opening-price lines at the first observed candle at/after the next cutoff (inclusive). Does not change boxes, calendar-period levels, timestamps or statistics.',
});
const cutoffText = setting('Cutoff Time', '18:00', 'global_cutoff_time', G_GLOBAL, { inline: 'cutoff', type: 'time', hideLabel: true });
const zone = setting('Timezone', 'America/New_York', 'global_zone', G_GLOBAL, {
  options: ['America/New_York', 'America/Chicago', 'America/Los_Angeles', 'UTC', 'Europe/London', 'Europe/Berlin', 'Asia/Tokyo', 'Asia/Hong_Kong', 'Asia/Shanghai', 'Asia/Singapore', 'Australia/Sydney', 'Pacific/Auckland'],
  tooltip: 'Applies to sessions, day/week/month boundaries, events and cutoff. True time_utc is required for reliable historical DST. Chart display timezone is independent.',
});
const labelSize = setting('Label Size', 'Tiny', 'global_label_size', G_GLOBAL, { options: ['Tiny', 'Small', 'Normal'] });

// All positive intraday frames are supported; exactly 24h, D/W/M and invalid frames hide.
const tf = Number(timeframe.seconds);
if (!Number.isFinite(tf) || tf <= 0 || tf >= 86400 || !timeframe.intraday || !n) return;
if (typeof draw !== 'object' || !draw || ['line', 'box', 'text', 'vline', 'table'].some(k => typeof draw[k] !== 'function')) {
  throw new Error('ICT Kill Zones & Levels requires the new grouped-input/draw-API build. Keep Compact v1.1.0 separate; this script does not run on the older app.');
}
const DAY = 86400, MAX_BARS = 50000, MAX_OBJECTS = 512;
const first = Math.max(0, n - MAX_BARS);
const count = integer(sessionLimit, 1, 5, 'Session Limit');
const lookback = integer(rangeLookback, 1, 100, 'Completed Sessions');
const opacity = finiteRange(boxOpacity, 0, 80, 'Box Opacity');
const fontSize = { Tiny: 10, Small: 12, Normal: 14 }[choice(labelSize, ['Tiny', 'Small', 'Normal'], 'Label Size')];
choice(pivotExtension, ['Until strict break', 'Until next same session', 'Off'], 'Extend Pivots');
choice(levelHistory, ['Latest completed', 'Retained sessions'], 'Session Level History');
choice(periodHistory, ['Current period', 'Retained periods'], 'Period History');
choice(openingHistory, ['Latest occurrence', 'Retained days'], 'Opening Price History');
choice(timestampHistory, ['Latest occurrence', 'Retained days'], 'Timestamp History');
choice(rangeMethod, ['Average', 'Median'], 'Range Statistic');
const tablePositions = { 'Top Right': 'topRight', 'Top Left': 'topLeft', 'Bottom Right': 'bottomRight', 'Bottom Left': 'bottomLeft' };
choice(rangePosition, Object.keys(tablePositions), 'Table Position');
const pivotLine = lineOptions(pivotStyle, pivotWidth, 'Pivot');
const midpointLine = lineOptions(midpointStyle, midpointWidth, 'Midpoint');
const rangeLine = lineOptions(rangeStyle, rangeWidth, 'Range Level');
const periodLine = lineOptions(periodStyle, periodWidth, 'Period');
const openingLine = lineOptions(openingStyle, openingWidth, 'Opening Price');
const stampLine = lineOptions(timestampStyle, timestampWidth, 'Timestamp');
const cutoffSeconds = seconds(cutoffText, 'Cutoff Time');
const multipliers = showRangeLevels ? parseMultipliers(multiplierText) : [];
const openings = showOpeningPrices ? parseEvents(openingText, 'Opening prices', true) : [];
const stamps = showTimestamps ? parseEvents(timestampText, 'Timestamps', false) : [];
let formatter;
try {
  formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
} catch (e) { throw new Error('Invalid IANA timezone: ' + String(zone).slice(0, 80)); }
const utc = new Float64Array(n), local = new Float64Array(n);
const hasUtc = typeof time_utc !== 'undefined' && time_utc && time_utc.length === n;
if (!hasUtc) log('WARNING: time_utc is unavailable. Treating old chart time AS UTC; shifted chart clocks and historical DST cannot be trusted. Update the app before relying on any session/calendar/event time.');
if (first) log('History bounded to the newest ' + MAX_BARS + ' candles. Earlier sessions/periods are unavailable; an initial partial period is not promoted to complete.');
for (let i = first; i < n; i++) {
  utc[i] = hasUtc ? Number(time_utc[i]) : Number(time[i]);
  if (!Number.isFinite(utc[i]) || ![open[i], high[i], low[i], close[i]].every(Number.isFinite) || high[i] < low[i]) {
    throw new Error('Missing/invalid UTC timestamp or OHLC at candle ' + i + '.');
  }
  if (i > first && utc[i] <= utc[i - 1]) throw new Error('Candle UTC times must be strictly increasing (candle ' + i + ').');
  local[i] = wall(utc[i]);
}

// Core drawings fit even with every history/toggle at its maximum (496 with table).
// Optional range projections consume only the remainder, newest session first, in
// complete multiplier pairs (two lines + two names). Never drop PDH/PDL or core
// pivots to make room for extra range projections. All omissions are logged.
const bundles = [], latestBreaks = new Map();
let sequence = 0, incomplete = 0, missingPeriods = [];
// Aggregate latest-bar first breaks by session/side: <=12 notices even if all
// 60 retained H/L pivots break together. Stable keys deduplicate per entry/bar.
function recordBreak(s, side, price) {
  const key = 'kzp_' + s.id + '_' + side.toLowerCase(), prior = latestBreaks.get(key);
  if (prior) prior.count++;
  else latestBreaks.set(key, { key, name: s.name, side, price, count: 1 });
}
function bundle(age, index, objects, priority = 0) {
  if (objects.length) bundles.push({ age, index, priority, sequence: sequence++, objects });
}
function object(kind, ...args) { return { kind, args }; }
function addLevel(objects, i1, price, i2, color, style, text, position, labels) {
  if (i1 > i2) return;
  objects.push(object('line', i1, price, i2, price, { color, ...style }));
  if (labels) objects.push(object('text', i2, price, {
    text, color, fontSize, position: position || 'right', align: position === 'below' ? 'center' : 'left', avoidOverlap: true,
  }));
}
const tableRows = [['Session', 'N/' + lookback, 'Last Range', rangeMethod]];
for (const s of sessions) {
  s.color = hexColor(s.color, s.name + ' Color');
  s.startSeconds = seconds(s.start, s.name + ' Start');
  const endSeconds = seconds(s.end, s.name + ' End');
  s.duration = (endSeconds - s.startSeconds + DAY) % DAY;
  if (!s.duration) throw new Error(s.name + ': start and end must differ (sessions must be shorter than 24h).');
  if (!s.on) continue;
  const records = sessionRecords(s);
  const complete = records.filter(r => r.complete && r.end < n);
  const boxRecords = showBoxes ? records.slice(-count) : [];
  const levelRecords = complete.slice(-(levelHistory === 'Latest completed' ? 1 : count));
  const boxAges = new Map(boxRecords.map((r, i) => [r, boxRecords.length - 1 - i]));
  const levelAges = new Map(levelRecords.map((r, i) => [r, levelRecords.length - 1 - i]));
  const visible = new Set([...boxRecords, ...levelRecords]);
  for (const r of visible) {
    const objects = [];
    if (boxAges.has(r)) objects.push(object('box', r.first, r.hi, r.last, r.lo, { color: s.color, opacity, borderWidth: 1 }));
    if ((!r.complete || r.end === n) && boxAges.has(r)) incomplete++;
    if (levelAges.has(r)) {
      const next = r.nextFirst === undefined ? n : r.nextFirst;
      const nextEnd = Math.max(r.last, Math.min(n - 1, next - 1));
      if (showPivots && pivotExtension !== 'Off') {
        let end = pivotExtension === 'Until next same session' ? nextEnd : n - 1;
        end = cutoffEnd(r.end, end);
        let hEnd = end, lEnd = end, hBroken = false, lBroken = false, hBreak = -1, lBreak = -1;
        // Detect strict breaks in BOTH extension modes. Next-session lines keep
        // their selected endpoint, but broken names still belong below it.
        for (let i = r.end; i <= end; i++) {
          if (!hBroken && high[i] > r.hi) {
            hBroken = true; hBreak = i;
            if (pivotExtension === 'Until strict break') hEnd = i;
          }
          if (!lBroken && low[i] < r.lo) {
            lBroken = true; lBreak = i;
            if (pivotExtension === 'Until strict break') lEnd = i;
          }
          if (hBroken && lBroken) break;
        }
        addLevel(objects, r.last, r.hi, hEnd, s.color, pivotLine, s.name + ' High', hBroken ? 'below' : 'right', pivotLabels);
        addLevel(objects, r.last, r.lo, lEnd, s.color, pivotLine, s.name + ' Low', lBroken ? 'below' : 'right', pivotLabels);
        if (showMidpoints) addLevel(objects, r.last, (r.hi + r.lo) / 2, cutoffEnd(r.end, nextEnd), s.color, midpointLine, s.name + ' Mid', 'right', pivotLabels);
        if (breakAlerts && typeof notify === 'function') {
          if (hBreak === n - 1) recordBreak(s, 'High', r.hi);
          if (lBreak === n - 1) recordBreak(s, 'Low', r.lo);
        }
      }
      if (showRangeLevels) {
        const end = cutoffEnd(r.end, nextEnd), range = r.hi - r.lo;
        for (const m of multipliers) {
          const projection = [];
          addLevel(projection, r.end, r.hi + range * m, end, s.color, rangeLine, s.name + ' +' + m + 'R', 'right', true);
          addLevel(projection, r.end, r.lo - range * m, end, s.color, rangeLine, s.name + ' -' + m + 'R', 'right', true);
          bundle(levelAges.get(r), r.last, projection, 1);
        }
      }
    }
    bundle(Math.min(boxAges.get(r) ?? Infinity, levelAges.get(r) ?? Infinity), r.last, objects);
  }
  const sample = complete.slice(-lookback).map(r => r.hi - r.lo);
  tableRows.push([s.name, String(sample.length), sample.length ? formatNumber(sample[sample.length - 1]) : '—', sample.length ? formatNumber(statistic(sample)) : '—']);
}

// Nonempty local calendar aggregates. A first loaded period beginning mid-period
// is unknown; subsequent boundary-observed periods are usable once they close.
// Market-closed hours/holidays are not synthesized or treated as missing candles.
// Retain up to Session Limit target periods by default. Each receives its own
// preceding closed source OHLC; lines/names end on that target's last candle.
// Equal source prices/session pivots remain separate objects, never deduplicated.
const calendar = { day: calendarRecords('day'), week: calendarRecords('week'), month: calendarRecords('month') };
for (const p of periods) {
  p.color = hexColor(p.color, p.name + ' Color');
  const records = calendar[p.id], retained = records.slice(-(periodHistory === 'Current period' ? 1 : count));
  for (let j = 0; j < retained.length; j++) {
    const r = retained[j], previous = r.previous, objects = [];
    if (p.showDivider) objects.push(object('vline', r.first, { color: p.color, ...periodLine, text: p.name + ' ' + dateText(r.start), avoidOverlap: true }));
    if (previous && previous.eligible) {
      if (p.showOpen) addLevel(objects, r.first, previous.open, r.last, p.color, periodLine, p.prefix + 'O', 'right', true);
      if (p.showHL) {
        addLevel(objects, r.first, previous.hi, r.last, p.color, periodLine, p.prefix + 'H', 'right', true);
        addLevel(objects, r.first, previous.lo, r.last, p.color, periodLine, p.prefix + 'L', 'right', true);
      }
      if (p.showMid) addLevel(objects, r.first, (previous.hi + previous.lo) / 2, r.last, p.color, periodLine, p.prefix + ' Mid', 'right', true);
      if (p.showClose) addLevel(objects, r.first, previous.close, r.last, p.color, periodLine, p.prefix + 'C', 'right', true);
    } else if (j === retained.length - 1 && (p.showOpen || p.showHL || p.showMid || p.showClose)) missingPeriods.push(p.name);
    bundle(retained.length - 1 - j, r.first, objects);
  }
}

const days = calendar.day;
for (const e of openings) {
  const occurrences = eventOccurrences(e, days).slice(-(openingHistory === 'Latest occurrence' ? 1 : count));
  for (let j = 0; j < occurrences.length; j++) {
    const r = occurrences[j], objects = [];
    addLevel(objects, r.index, open[r.index], cutoffEnd(r.index, r.last), e.color, openingLine, e.label, 'right', true);
    bundle(occurrences.length - 1 - j, r.index, objects);
  }
}
for (const e of stamps) {
  const occurrences = eventOccurrences(e, days).slice(-(timestampHistory === 'Latest occurrence' ? 1 : count));
  for (let j = 0; j < occurrences.length; j++) {
    const r = occurrences[j];
    bundle(occurrences.length - 1 - j, r.index, [object('vline', r.index, { color: e.color, ...stampLine, text: e.label, avoidOverlap: true })]);
  }
}
if (!hasUtc) bundle(-1, n - 1, [object('text', n - 1, close[n - 1], { text: 'UTC REQUIRED: CHECK SESSION TIMES', color: '#ff9800', fontSize, position: 'above', align: 'right', avoidOverlap: true })]);
const tableCost = showRangeTable ? 1 : 0;
let used = tableCost, omitted = 0;
bundles.sort((a, b) => a.priority - b.priority || a.age - b.age || b.index - a.index || a.sequence - b.sequence);
for (const b of bundles) {
  if (used + b.objects.length > MAX_OBJECTS) { omitted += b.objects.length; continue; }
  for (const o of b.objects) draw[o.kind](...o.args);
  used += b.objects.length;
}
if (showRangeTable) draw.table(tableRows, { position: tablePositions[rangePosition], fontSize });
for (const e of latestBreaks.values()) {
  const detail = e.count === 1 ? formatNumber(e.price) : e.count + ' retained pivots';
  notify(e.key, e.name + ' ' + e.side + ' broken: ' + detail);
}
if (incomplete) log(incomplete + ' retained developing/partial session box(es): observed range only, no completed pivots or range statistics. Load finer/full history.');
if (missingPeriods.length) log('Previous completed observed ' + missingPeriods.join('/') + ' OHLC unavailable. Load more calendar history; no replacement values were fabricated.');
if (omitted) log('Drawing budget: ' + used + '/512 objects. Omitted ' + omitted + ' optional range-projection objects in complete multiplier pairs; all core boxes/pivots/calendar/opening/timestamps retained. Newest range sessions have priority. Reduce history/multipliers to show more projections.');
log('KZP: ' + used + ' drawing objects; zone ' + zone + '. Open-time membership and first-at/after events are approximate on coarse/gapped candles. Ranges are completed observed H−L; not proprietary TFO parity or trade signals.');

function finiteRange(value, min, max, name) {
  const v = Number(value);
  if (!Number.isFinite(v) || v < min || v > max) throw new Error(name + ': expected ' + min + ' through ' + max + '.');
  return v;
}
function integer(value, min, max, name) {
  const v = finiteRange(value, min, max, name);
  if (!Number.isInteger(v)) throw new Error(name + ': expected a whole number.');
  return v;
}
function choice(value, options, name) {
  if (!options.includes(value)) throw new Error(name + ': select ' + options.join(', ') + '.');
  return value;
}
function lineOptions(style, width, name) {
  return { style: choice(style, STYLE_OPTIONS, name + ' Style').toLowerCase(), width: integer(width, 1, 4, name + ' Width') };
}
function seconds(text, name) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(text).trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(name + ': use HH:MM, 00:00 through 23:59.');
  return Number(m[1]) * 3600 + Number(m[2]) * 60;
}
function hexColor(value, name) {
  const v = String(value).trim();
  if (!/^#[0-9a-f]{6}$/i.test(v)) throw new Error(name + ': expected #RRGGBB.');
  return v.toLowerCase();
}
function wall(value) {
  const fields = {};
  for (const p of formatter.formatToParts(new Date(value * 1000))) if (p.type !== 'literal') fields[p.type] = Number(p.value);
  return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour % 24, fields.minute, fields.second) / 1000;
}
function sessionRecords(s) {
  const records = [];
  let current = null;
  for (let i = first; i < n; i++) {
    const key = Math.floor((local[i] - s.startSeconds) / DAY);
    const elapsed = local[i] - (key * DAY + s.startSeconds);
    const inside = elapsed >= 0 && elapsed < s.duration;
    if (current && (!inside || key !== current.key)) {
      current.end = i;
      current.complete = current.complete && wall(utc[current.last] + tf) >= current.wallEnd;
      current = null;
    }
    if (!inside) continue;
    if (!current) {
      current = { key, first: i, last: i, end: n, complete: elapsed === 0,
        wallEnd: key * DAY + s.startSeconds + s.duration, hi: high[i], lo: low[i] };
      if (records.length) records[records.length - 1].nextFirst = i;
      records.push(current);
    } else if (utc[i] - utc[current.last] > tf * 1.5) current.complete = false;
    current.last = i;
    current.hi = Math.max(current.hi, high[i]); current.lo = Math.min(current.lo, low[i]);
  }
  return records;
}
function cutoffEnd(start, end) {
  if (!cutoffOn || start > end) return end;
  let target = Math.floor(local[start] / DAY) * DAY + cutoffSeconds;
  if (local[start] > target) target += DAY;
  for (let i = start; i <= end; i++) if (local[i] >= target) return i;
  return end;
}
function periodStart(value, kind) {
  const day = Math.floor(value / DAY) * DAY;
  if (kind === 'day') return day;
  const date = new Date(day * 1000);
  if (kind === 'week') return day - ((date.getUTCDay() + 6) % 7) * DAY;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000;
}
function calendarRecords(kind) {
  const records = [];
  let current = null;
  for (let i = first; i < n; i++) {
    const start = periodStart(local[i], kind);
    if (!current || start !== current.start) {
      current = { start, first: i, last: i, open: open[i], hi: high[i], lo: low[i], close: close[i],
        eligible: records.length > 0 || local[i] === start, previous: current };
      records.push(current);
    }
    current.last = i; current.hi = Math.max(current.hi, high[i]); current.lo = Math.min(current.lo, low[i]); current.close = close[i];
  }
  return records;
}
function eventOccurrences(event, records) {
  const result = [];
  for (const r of records) {
    for (let i = r.first; i <= r.last; i++) {
      if (local[i] - r.start >= event.seconds) { result.push({ index: i, last: r.last }); break; }
    }
  }
  return result;
}
function parseMultipliers(text) {
  if (String(text).length > 1000) throw new Error('Prior Range Multipliers: maximum 1000 characters.');
  const tokens = String(text).trim().split(/[\s,;/]+/).filter(Boolean);
  if (!tokens.length || tokens.length > 4) throw new Error('Prior Range Multipliers: use one to four distinct positive values ≤10.');
  const result = tokens.map(token => {
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) throw new Error('Prior Range Multipliers: invalid value "' + token.slice(0, 40) + '".');
    return finiteRange(Number(token), Number.MIN_VALUE, 10, 'Prior Range Multiplier');
  });
  if (new Set(result).size !== result.length) throw new Error('Prior Range Multipliers: duplicate values are not allowed.');
  return result;
}
function parseEvents(text, name, requireLabel) {
  text = String(text);
  if (text.length > 1000) throw new Error(name + ': maximum 1000 characters.');
  const colors = {
    black: '#000000', silver: '#c0c0c0', gray: '#808080', grey: '#808080', white: '#ffffff', maroon: '#800000',
    red: '#ff0000', purple: '#800080', fuchsia: '#ff00ff', green: '#008000', lime: '#00ff00', olive: '#808000',
    yellow: '#ffff00', navy: '#000080', blue: '#0000ff', teal: '#008080', aqua: '#00ffff', cyan: '#00ffff', orange: '#ffa500',
  };
  const result = [];
  const lines = text.split(/\r?\n/);
  for (let line = 0; line < lines.length; line++) {
    const row = lines[line].trim();
    if (!row || row.startsWith('//')) continue;
    const fail = message => { throw new Error(name + ' line ' + (line + 1) + ': ' + message); };
    if (result.length >= 8) fail('maximum eight enabled event rows.');
    const cells = row.includes(',') ? row.split(',').map(x => x.trim()) : row.split(/\s+/);
    if (cells.length < (requireLabel ? 3 : 2) || cells.length > 3) fail('use HHMM, color' + (requireLabel ? ', label.' : '[, label].'));
    const m = /^(\d{2}):?(\d{2})$/.exec(cells[0]);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) fail('invalid time; use 0000–2359 or HH:MM.');
    const raw = cells[1].toLowerCase();
    let color = colors[raw];
    if (/^#[0-9a-f]{6}$/.test(raw)) color = raw;
    else if (/^#[0-9a-f]{3}$/.test(raw)) color = '#' + [...raw.slice(1)].map(x => x + x).join('');
    if (!color) fail('unsupported color "' + raw.slice(0, 40) + '"; use #RRGGBB/#RGB or a standard named color.');
    const label = cells[2] || (m[1] + ':' + m[2]);
    if ((requireLabel && !cells[2]) || label.length > 40 || /[\x00-\x1f\x7f]/.test(label)) fail('label must have 1–40 printable characters.');
    result.push({ seconds: Number(m[1]) * 3600 + Number(m[2]) * 60, color, label });
  }
  return result;
}
function statistic(sample) {
  if (rangeMethod === 'Average') return sample.reduce((a, b) => a + b, 0) / sample.length;
  const ordered = sample.slice().sort((a, b) => a - b), mid = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2;
}
function formatNumber(value) { return Number(value.toPrecision(7)).toString(); }
function dateText(value) { return new Date(value * 1000).toISOString().slice(0, 10); }
