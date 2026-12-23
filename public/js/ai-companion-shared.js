// Browser-safe shared companion prompt, full chart context formatter, action parser,
// and English-default greeting/check-in builders (Hinglish & Auto selectable).
// Used by ai-vault-client.js so the phone app (Android/Tauri APK) and GitHub Pages have
// the exact same full chart vision, drawing/order control, and proactive coaching as Node server.mjs.

export const DEFAULT_AI_LANGUAGE = 'en';
export const ALLOWED_AI_LANGUAGES = new Set(['en', 'auto', 'hinglish']);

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

function cleanText(val, max = 200) {
  return String(val ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function fmtSignedMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0';
  return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
}

function cleanDateStr(val) {
  if (!val) return '';
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/.test(s)) return s.slice(0, 16);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function validateCompanionAction(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const type = String(raw.type || '').trim();
  if (!ALLOWED_COMPANION_ACTIONS.has(type)) return null;
  if (type === 'draw_hline') {
    const price = Number(raw.price);
    if (!Number.isFinite(price) || price <= 0) return null;
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : '#3B82F6';
    return { type, price, color, label: cleanText(raw.label || 'AI Level', 40) };
  }
  if (type === 'draw_zone') {
    const top = Number(raw.top);
    const bottom = Number(raw.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= 0 || bottom <= 0 || top === bottom) return null;
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : '#10B981';
    return { type, top: Math.max(top, bottom), bottom: Math.min(top, bottom), color, label: cleanText(raw.label || 'AI Zone', 40) };
  }
  if (type === 'draw_trendline') {
    const p1Price = Number(raw.p1Price ?? raw.price1);
    const p2Price = Number(raw.p2Price ?? raw.price2);
    if (!Number.isFinite(p1Price) || !Number.isFinite(p2Price) || p1Price <= 0 || p2Price <= 0) return null;
    const barsBack1 = Math.max(2, Math.min(200, Math.round(Number(raw.barsBack1) || 30)));
    const barsBack2 = Math.max(0, Math.min(180, Math.round(Number(raw.barsBack2) || 0)));
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : '#60A5FA';
    return { type, p1Price, p2Price, barsBack1, barsBack2, color, label: cleanText(raw.label || 'AI Trendline', 40) };
  }
  if (type === 'draw_circle') {
    const price = Number(raw.price);
    if (!Number.isFinite(price) || price <= 0) return null;
    const barsBack = Math.max(0, Math.min(160, Math.round(Number(raw.barsBack) || 0)));
    const radiusBars = Math.max(2, Math.min(24, Math.round(Number(raw.radiusBars) || 6)));
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : '#3B82F6';
    return { type, price, barsBack, radiusBars, color, label: cleanText(raw.label || 'Watch Area', 36) };
  }
  if (type === 'draw_cross') {
    const price = Number(raw.price);
    if (!Number.isFinite(price) || price <= 0) return null;
    const barsBack = Math.max(0, Math.min(160, Math.round(Number(raw.barsBack) || 0)));
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : '#F43F5E';
    return { type, price, barsBack, color, label: cleanText(raw.label || 'Key Spot', 36) };
  }
  if (type === 'draw_arrow') {
    const price = Number(raw.price);
    if (!Number.isFinite(price) || price <= 0) return null;
    const direction = String(raw.direction || 'up').toLowerCase() === 'down' ? 'down' : 'up';
    const barsBack = Math.max(0, Math.min(160, Math.round(Number(raw.barsBack) || 0)));
    const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : (direction === 'up' ? '#10B981' : '#F43F5E');
    return { type, price, direction, barsBack, color, label: cleanText(raw.label || (direction === 'up' ? 'Long Bias' : 'Short Bias'), 32) };
  }
  if (type === 'clear_ai_drawings') return { type };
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
      name: cleanText(raw.name || '', 80),
      symbol,
      tf,
      balance,
      mode,
      strategy: cleanText(raw.strategy || '', 60),
      description: cleanText(raw.description || '', 300),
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
    const id = cleanText(raw.id || '', 80);
    const name = cleanText(raw.name || '', 80);
    return id || name ? { type, id, name } : null;
  }
  if (type === 'update_session') {
    const id = cleanText(raw.id || '', 80);
    const name = cleanText(raw.name || '', 80);
    const newName = cleanText(raw.newName || '', 80);
    const balance = raw.balance != null && Number.isFinite(Number(raw.balance)) ? Math.max(100, Number(raw.balance)) : undefined;
    const strategy = raw.strategy !== undefined ? cleanText(raw.strategy, 60) : undefined;
    const description = raw.description !== undefined ? cleanText(raw.description, 300) : undefined;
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
    const tags = Array.isArray(raw.tags) ? raw.tags.map((x) => cleanText(x, 24)).filter(Boolean).slice(0, 6) : [];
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
    return { type, symbol: raw.symbol ? String(raw.symbol).trim().toUpperCase().slice(0, 32) : '' };
  }
  if (type === 'cancel_order') {
    return { type, id: cleanText(raw.id || 'all', 64) };
  }
  if (type === 'add_strategy') {
    const name = cleanText(raw.name || '', 80);
    return name ? { type, name, rules: cleanText(raw.rules || '', 500) } : null;
  }
  if (type === 'delete_strategy') {
    const id = cleanText(raw.id || '', 80);
    const name = cleanText(raw.name || '', 80);
    return id || name ? { type, id, name } : null;
  }
  if (type === 'add_journal_note') {
    const note = cleanText(raw.note || raw.text || '', 1000);
    return note ? { type, pair: cleanText(raw.pair || raw.title || '', 80), note } : null;
  }
  if (type === 'delete_journal_note') {
    const id = cleanText(raw.id || '', 80);
    return id ? { type, id } : null;
  }
  if (type === 'remember_note') {
    const note = cleanText(raw.note || '', 300);
    return note ? { type, note } : null;
  }
  return null;
}

export const CASUAL_CHAT_RE = /^\s*(hi+|hey+|hello+|yo+|sup|hola|namaste|kya\s+hal|kaise\s+ho|good\s+(morning|afternoon|evening|night)|how\s+are\s+you|who\s+are\s+you|what\s+can\s+you\s+do|thanks?|thank\s+you|ty|shukriya|ok(ay)?|cool|nice|great|got\s+it|bye|goodbye)[!?.,\s]*$/i;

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

  let stripped = src.replace(/\[\[ACTION:(\{[\s\S]*?\})\]\]/g, (_, jsonStr) => {
    tryPush(jsonStr);
    return '\n';
  });
  stripped = stripped.replace(/(?:^|\n|\s)ACTION:(\{[^\n]*\})/g, (_, jsonStr) => {
    tryPush(jsonStr);
    return '\n';
  });
  stripped = stripped.replace(/(?:\[\[)?ACTION:\s*\{[\s\S]*$/g, '');
  stripped = stripped.replace(/\[\[ACTION:[^\]]*$/g, '');
  stripped = stripped.replace(/<think>[\s\S]*?<\/think>/gi, '');

  return {
    text: stripped.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
    actions,
  };
}

export const TRADER_SKILLS = [
  { id: '01trader-alerts', name: 'Alerts', rule: 'Track exact trigger prices, stop rules, % change vs prior close, and session open/close windows.' },
  { id: '02trader-analyst', name: 'Analyst', rule: 'Ground equity/macro commentary in verified fundamentals (revenue, margins, EPS, earnings/filings).' },
  { id: '03trader-broker', name: 'Broker', rule: 'Gate executions: confirm exact symbol, side, size, SL, and TP before placing real orders.' },
  { id: '04trader-budget', name: 'Budget', rule: 'Protect cash buffers and cap single-position risk/exposure relative to session balance.' },
  { id: '05trader-copycat', name: 'Copycat', rule: 'Factor in institutional accumulation/distribution and 13F-style positioning when relevant.' },
  { id: '06trader-news', name: 'News', rule: 'Account for macro/headline catalysts before chasing breakouts around high-impact sessions.' },
  { id: '07trader-pelosi', name: 'Disclosures', rule: 'Flag notable STOCK Act / policy-linked congressional disclosures on US equities when relevant.' },
  { id: '08trader-rebalance', name: 'Rebalance', rule: 'Measure target vs current exposure and suggest exact trim/add deltas.' },
  { id: '09trader-risk', name: 'Risk Gate', rule: 'Always state entry zone, exact invalidation beyond rejection wick + ATR, R:R multiple, and flag missing SL immediately.' },
  { id: '10trader-screener', name: 'Screener', rule: 'Screen setups objectively by trend, ATR volatility, wick rejections, and clean structure.' },
  { id: '11trader-tax', name: 'Tax Lots', rule: 'Keep holding periods, cost basis, and wash-sale windows in mind on equity exits.' },
];

export function formatAppContext(ctx, { compact = false } = {}) {
  if (!ctx || typeof ctx !== 'object') return 'Active View: Backframe workspace.';
  const lines = [];
  lines.push(`View: ${cleanText(ctx.view || 'dashboard', 32)}${ctx.mode ? ` | ${cleanText(ctx.mode, 24)}` : ''}`);

  if (ctx.chart && typeof ctx.chart === 'object') {
    const c = ctx.chart;
    const rpState = c.replayActive ? ` | REPLAY(${c.replayPlaying ? 'PLAY' : 'PAUSE'}${c.replayStep ? ` ${c.replayStep}s` : ''})` : '';
    lines.push(`Chart: ${cleanText(c.symbol || '—', 32)} ${cleanText(c.tf || '—', 12)}${rpState}`);
    if (c.lastBar) {
      const b = c.lastBar;
      lines.push(`Last(0): O=${b.open} H=${b.high} L=${b.low} C=${b.close}${c.trend ? ` | ${cleanText(c.trend, 32)}` : ''}`);
    }
    if (c.range && Number.isFinite(Number(c.range.high)) && Number.isFinite(Number(c.range.low))) {
      lines.push(`Win(${c.barCount || 0}): H=${c.range.high} L=${c.range.low}${Number.isFinite(Number(c.atr)) ? ` ATR=${c.atr}` : ''}`);
    }
    if (Number.isFinite(Number(c.sessionHigh)) && Number.isFinite(Number(c.sessionLow))) {
      lines.push(`SessHL: ${c.sessionHigh}/${c.sessionLow}`);
    }
    if (Array.isArray(c.swingHighs) && c.swingHighs.length) {
      lines.push(`SwHi: ${c.swingHighs.slice(0, compact ? 4 : 6).map((p) => `${p.price}(${p.touches || 1}x)`).join(', ')}`);
    }
    if (Array.isArray(c.swingLows) && c.swingLows.length) {
      lines.push(`SwLo: ${c.swingLows.slice(0, compact ? 4 : 6).map((p) => `${p.price}(${p.touches || 1}x)`).join(', ')}`);
    }
    if (Array.isArray(c.recentBars) && c.recentBars.length) {
      const barLimit = compact ? 6 : 12;
      lines.push(`Bars: ${c.recentBars.slice(-barLimit).map((b) => `[${b.barsBack}]${b.open}/${b.high}/${b.low}/${b.close}`).join(' | ')}`);
    }
    if (Array.isArray(c.indicators) && c.indicators.length) {
      lines.push(`Ind: ${c.indicators.slice(0, compact ? 6 : 12).join(', ')}`);
    }
    if (Array.isArray(c.drawings) && c.drawings.length) {
      lines.push(`Drawings(${c.drawings.length}):`);
      for (const d of c.drawings.slice(0, compact ? 8 : 20)) {
        const tag = d.aiAdded ? '[AI]' : '';
        const lbl = d.label ? `"${cleanText(d.label, 28)}"` : '';
        if (d.price != null) {
          const touches = d.wickTouches != null ? ` ${d.wickTouches}w/${d.bodyBreaks || 0}b` : '';
          lines.push(`- ${cleanText(d.type, 20)}${lbl}${tag}@${d.price}${touches}`);
        } else if (d.top != null && d.bottom != null) {
          lines.push(`- ${cleanText(d.type, 20)}${lbl}${tag}[${d.bottom}-${d.top}]`);
        } else if (d.p1 && d.p2) {
          lines.push(`- ${cleanText(d.type, 20)}${lbl}${tag} ${d.p1.price}->${d.p2.price}`);
        } else {
          lines.push(`- ${cleanText(d.type, 20)}${lbl}${tag}`);
        }
      }
    } else if (!compact) {
      lines.push('Drawings: none');
    }
  }

  if (ctx.session && typeof ctx.session === 'object') {
    const s = ctx.session;
    lines.push(`Session: "${cleanText(s.name || 'Untitled', 50)}" ${cleanText(s.symbol || '', 24)} ${cleanText(s.tf || '', 12)} Bal=${s.balance ?? '—'} PnL=${s.netPnl ?? 0} Tr=${s.tradesCount ?? 0}${s.winRate != null ? `(${s.winRate}%)` : ''}`);
  }
  if (!compact && Array.isArray(ctx.sessions) && ctx.sessions.length) {
    lines.push(`Sessions(${ctx.sessions.length}): ${ctx.sessions.slice(0, 10).map((s) => `"${cleanText(s.name, 40)}" ${cleanText(s.symbol, 20)} ${cleanText(s.tf, 8)} Bal:${s.balance} PnL:${fmtSignedMoney(s.netPnl)}${s.active ? '*' : ''}`).join('; ')}`);
  }
  if (Array.isArray(ctx.openPositions) && ctx.openPositions.length) {
    lines.push(`Pos(${ctx.openPositions.length}): ${ctx.openPositions.slice(0, compact ? 5 : 8).map((p) => `${p.side} ${p.qty ?? ''} ${p.symbol}@${p.entry} SL:${p.sl ?? 'none'} TP:${p.tp ?? 'none'} u:${p.upnl ?? 0}`).join('; ')}`);
  }
  if (Array.isArray(ctx.pendingOrders) && ctx.pendingOrders.length) {
    lines.push(`Orders(${ctx.pendingOrders.length}): ${ctx.pendingOrders.slice(0, compact ? 4 : 8).map((o) => `[${o.id || ''}]${o.type} ${o.side} ${o.qty ?? ''} ${o.symbol}@${o.price}`).join('; ')}`);
  }
  if (!compact && Array.isArray(ctx.recentTrades) && ctx.recentTrades.length) {
    lines.push(`Closed: ${ctx.recentTrades.slice(-6).map((t) => `${t.symbol} ${t.side} ${fmtSignedMoney(t.pnl)}`).join('; ')}`);
  }
  if (!compact && Array.isArray(ctx.strategies) && ctx.strategies.length) {
    lines.push(`Strategies: ${ctx.strategies.slice(0, 8).map((s) => `"${cleanText(s.name, 36)}"`).join(', ')}`);
  }
  if (!compact && Array.isArray(ctx.journal) && ctx.journal.length) {
    lines.push(`Journal: ${ctx.journal.slice(0, 5).map((j) => `${cleanText(j.pair || 'Note', 24)}:${cleanText(j.note, 70)}`).join(' | ')}`);
  }
  return lines.join('\n');
}

function fmtSmartPx(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  if (abs >= 1000) return String(Number(n.toFixed(2)));
  if (abs >= 10) return String(Number(n.toFixed(3)));
  return String(Number(n.toFixed(5)));
}

export function buildLocalAnalystReply({ message = '', appContext = null, language = DEFAULT_AI_LANGUAGE, traderName = '' } = {}) {
  const q = String(message || '').trim();
  const isHi = language === 'hinglish';
  const c = appContext?.chart || null;
  const sym = c?.symbol ? String(c.symbol).split(':').pop() : 'chart';
  const tf = c?.tf || '';
  const lastClose = Number(c?.lastBar?.close);
  const atr = Number(c?.atr) || (Number.isFinite(lastClose) ? Math.abs(lastClose) * 0.004 : 1);
  const rangeHi = Number(c?.range?.high);
  const rangeLo = Number(c?.range?.low);
  const swingsHi = (Array.isArray(c?.swingHighs) ? c.swingHighs : []).map((x) => ({ price: Number(x.price), touches: Number(x.touches) || 1 })).filter((x) => Number.isFinite(x.price));
  const swingsLo = (Array.isArray(c?.swingLows) ? c.swingLows : []).map((x) => ({ price: Number(x.price), touches: Number(x.touches) || 1 })).filter((x) => Number.isFinite(x.price));
  const actions = [];

  if (!c || !Number.isFinite(lastClose)) {
    const namePart = traderName ? `, ${traderName}` : '';
    return {
      text: isHi
        ? `Atlas ready hai${namePart}. Pehle ek chart kholo — main exact swing highs/lows, demand/supply zone, invalidation aur R:R sidha chart pe mark kar dunga.`
        : `Atlas is ready${namePart}. Open any chart and I'll map live swing liquidity, invalidation, and R:R straight onto the candles.`,
      actions: [],
      model: 'Atlas · Local Desk',
    };
  }

  const resAbove = swingsHi.filter((s) => s.price >= lastClose).sort((a, b) => a.price - b.price)[0]
    || (Number.isFinite(rangeHi) ? { price: rangeHi, touches: 1 } : { price: lastClose + atr * 2, touches: 1 });
  const supBelow = swingsLo.filter((s) => s.price <= lastClose).sort((a, b) => b.price - a.price)[0]
    || (Number.isFinite(rangeLo) ? { price: rangeLo, touches: 1 } : { price: lastClose - atr * 2, touches: 1 });

  const span = Math.max(atr * 0.35, Math.abs(resAbove.price - supBelow.price) * 0.08);
  const trendText = String(c.trend || 'ranging / sideways');
  const isBull = /bull/i.test(trendText);
  const isBear = /bear/i.test(trendText);
  const bias = isBull ? 'bullish' : isBear ? 'bearish' : 'range';
  const entryPx = isBear ? resAbove.price : supBelow.price;
  const invPx = isBear ? resAbove.price + Math.max(atr * 0.6, span * 0.5) : supBelow.price - Math.max(atr * 0.6, span * 0.5);
  const targetPx = isBear ? supBelow.price : resAbove.price;
  const risk = Math.max(1e-6, Math.abs(entryPx - invPx));
  const reward = Math.abs(targetPx - entryPx);
  const rr = (reward / risk).toFixed(1);

  const wantsClear = /clear|clean|mark|level|draw|support|resistance|target|where|zone|setup|entry|look/i.test(q);
  const openNoSl = Array.isArray(appContext?.openPositions) ? appContext.openPositions.find((p) => !p.sl || Number(p.sl) <= 0) : null;

  if (wantsClear || q.length > 0) {
    actions.push({ type: 'clear_ai_drawings' });
    actions.push({
      type: 'draw_zone',
      top: Number(fmtSmartPx(resAbove.price + span * 0.25)),
      bottom: Number(fmtSmartPx(resAbove.price - span * 0.35)),
      color: '#F43F5E',
      label: `Supply (${resAbove.touches}x)`,
    });
    actions.push({
      type: 'draw_zone',
      top: Number(fmtSmartPx(supBelow.price + span * 0.35)),
      bottom: Number(fmtSmartPx(supBelow.price - span * 0.25)),
      color: '#10B981',
      label: `Demand (${supBelow.touches}x)`,
    });
    actions.push({
      type: 'draw_cross',
      price: Number(fmtSmartPx(invPx)),
      barsBack: 0,
      color: '#F59E0B',
      label: 'Invalidation',
    });
    actions.push({
      type: 'draw_arrow',
      direction: isBear ? 'down' : 'up',
      price: Number(fmtSmartPx(targetPx)),
      barsBack: 0,
      color: isBear ? '#F43F5E' : '#10B981',
      label: isBear ? 'Target Low' : 'Target High',
    });
  }

  const slWarn = openNoSl
    ? (isHi
      ? ` **Risk Alert:** ${openNoSl.side} ${openNoSl.symbol} bina SL ke hai — turant ${fmtSmartPx(invPx)} pe invalidation lagao.`
      : ` **Risk Alert:** Your ${openNoSl.side} ${openNoSl.symbol} has no SL — protect it at **${fmtSmartPx(invPx)}**.`)
    : '';

  const text = isHi
    ? `**${sym} ${tf}** abhi **${fmtSmartPx(lastClose)}** pe hai (${bias}). Demand **${fmtSmartPx(supBelow.price)}** (${supBelow.touches}x wick) aur supply **${fmtSmartPx(resAbove.price)}** (${resAbove.touches}x) chart pe mark kar diya hai — clean ${isBear ? 'short' : 'long'} trigger **${fmtSmartPx(entryPx)}**, invalidation **${fmtSmartPx(invPx)}**, target **${fmtSmartPx(targetPx)}** (~${rr}R).${slWarn}`
    : `**${sym} ${tf}** is trading at **${fmtSmartPx(lastClose)}** (${bias} bias, ATR ${fmtSmartPx(atr)}). I marked demand at **${fmtSmartPx(supBelow.price)}** (${supBelow.touches}x) and supply at **${fmtSmartPx(resAbove.price)}** (${resAbove.touches}x) — best ${isBear ? 'short' : 'long'} plan is near **${fmtSmartPx(entryPx)}**, invalidation **${fmtSmartPx(invPx)}**, target **${fmtSmartPx(targetPx)}** (**${rr}R**).${slWarn}`;

  return { text, actions, model: 'Atlas · Local Desk' };
}

const INSTANT_QUESTION_RE = /(\?|\b(?:why|how|what|when|where|which|explain|analy[sz]e|audit|review|check|bias|should|setup|plan|predict|forecast|target|entry|support|resistance|liquidity|smc|kya|kyun|kyu|kaise|batao|bata|samjhao|kahan|kidhar)\b)/i;
const KNOWN_QUICK_SYMBOLS = new Set([
  'XAUUSD', 'XAGUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'USDCAD', 'AUDUSD', 'NZDUSD',
  'EURGBP', 'EURJPY', 'GBPJPY', 'AUDJPY', 'US30', 'NAS100', 'SPX500', 'USTEC', 'UK100',
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'BTCUSD', 'ETHUSD', 'SOLUSD',
]);
const QUICK_INDICATORS = new Set(['rsi', 'ema', 'sma', 'vwap', 'macd', 'bb', 'bollinger', 'atr', 'stoch', 'stochastic', 'adx', 'ichimoku', 'supertrend', 'volume']);

function parseSingleInstantCommand(raw, appContext) {
  const s = String(raw || '').trim().replace(/[.!]+$/, '').trim();
  if (!s || s.length > 72 || INSTANT_QUESTION_RE.test(s)) return null;
  const low = s.toLowerCase().replace(/\s+/g, ' ');

  // Remember rule / note
  const memM = s.match(/^(?:remember|rule|save\s+rule)\s*[:\-]\s*(.+)$/i);
  if (memM && memM[1].trim().length >= 3) {
    return { action: { type: 'remember_note', note: cleanText(memM[1], 240) }, label: 'Saved rule' };
  }

  // Clear AI drawings
  if (/^(?:clear|delete|remove|hatao|saaf(?:\s+karo)?)\s+(?:all\s+)?(?:old\s+)?(?:ai\s+)?(?:drawings?|levels?|lines?|marks?|markers?)(?:\s+(?:hatao|karo|clear))?$/.test(low)
    || /^(?:ai\s+)?(?:drawings?|lines?)\s+(?:clear|remove|hatao)(?:\s+karo)?$/.test(low)) {
    return { action: { type: 'clear_ai_drawings' }, label: 'Cleared AI drawings' };
  }

  // Replay controls
  if (/^(?:play|resume|start(?:\s+replay)?|replay\s+play|chalao|chala\s+do)$/.test(low)) {
    return { action: { type: 'replay_control', command: 'play' }, label: 'Replay play' };
  }
  if (/^(?:pause|stop(?:\s+replay)?|replay\s+(?:pause|stop)|rok\s+do|roko)$/.test(low)) {
    return { action: { type: 'replay_control', command: 'pause' }, label: 'Replay paused' };
  }
  if (/^(?:step|next(?:\s+candle|\s+bar)?|replay\s+step|1\s+candle|aage\s+badho)$/.test(low)) {
    return { action: { type: 'replay_control', command: 'step' }, label: 'Stepped 1 candle' };
  }

  // Close positions / cancel orders
  if (/^(?:close\s+all(?:\s+positions?)?|exit\s+all|sab\s+close(?:\s+karo)?)$/.test(low)) {
    return { action: { type: 'close_position', symbol: 'all' }, label: 'Closed all positions' };
  }
  if (/^(?:cancel\s+(?:all\s+)?orders?|orders?\s+cancel(?:\s+karo)?)$/.test(low)) {
    return { action: { type: 'cancel_order', id: 'all' }, label: 'Canceled orders' };
  }

  // SL / TP update
  const slM = low.match(/\bsl\s*(?:@|at|=)?\s*(\d+(?:\.\d+)?)/);
  const tpM = low.match(/\btp\s*(?:@|at|=)?\s*(\d+(?:\.\d+)?)/);
  const isOrder = /^(?:buy|sell|long|short)\b/.test(low);
  if (!isOrder && (slM || tpM) && /^(?:set\s+|move\s+)?(?:sl|tp)\b/.test(low)) {
    const sl = slM ? Number(slM[1]) : undefined;
    const tp = tpM ? Number(tpM[1]) : undefined;
    const action = validateCompanionAction({ type: 'set_sl_tp', sl, tp });
    if (action) return { action, label: `Updated ${sl != null ? `SL ${sl}` : ''}${sl != null && tp != null ? ' / ' : ''}${tp != null ? `TP ${tp}` : ''}` };
  }

  // Market buy/sell with explicit quantity
  const ordM = low.match(/^(buy|sell)\s+(\d+(?:\.\d+)?)(?:\s+(?:lots?|qty))?(?:\s+sl\s*(\d+(?:\.\d+)?))?(?:\s+tp\s*(\d+(?:\.\d+)?))?$/);
  if (ordM) {
    const side = ordM[1];
    const qty = Number(ordM[2]);
    const sl = ordM[3] ? Number(ordM[3]) : null;
    const tp = ordM[4] ? Number(ordM[4]) : null;
    const action = validateCompanionAction({ type: 'place_order', side, orderType: 'market', qty, sl, tp });
    if (action) return { action, label: `${side.toUpperCase()} ${qty}` };
  }

  // Horizontal line at exact price
  const hlineM = s.match(/^(?:hline|line|level|mark|draw)\s+(?:at\s+|@\s*)?(\d+(?:\.\d+)?)(?:\s+([a-zA-Z][a-zA-Z0-9 _-]{0,22}))?$/i);
  if (hlineM) {
    const price = Number(hlineM[1]);
    const label = cleanText(hlineM[2] || 'Key Level', 28);
    const action = validateCompanionAction({ type: 'draw_hline', price, color: '#E4E4E7', label });
    if (action) return { action, label: `Marked ${price}` };
  }

  // Add / remove indicator
  const indM = low.match(/^(add|enable|show|remove|hide|del|delete)\s+([a-z0-9_-]{2,20})(?:\s+indicator)?$/);
  if (indM && QUICK_INDICATORS.has(indM[2])) {
    const isAdd = ['add', 'enable', 'show'].includes(indM[1]);
    return {
      action: { type: isAdd ? 'add_indicator' : 'remove_indicator', indicator: indM[2] },
      label: `${isAdd ? 'Added' : 'Removed'} ${indM[2].toUpperCase()}`,
    };
  }

  // Timeframe switch
  const tfM = s.match(/^(?:(?:switch|change|go|set|open|tf|timeframe)\s+(?:to\s+)?)?(1m|3m|5m|15m|30m|45m|1h|2h|3h|4h|1d|1w|1M)(?:\s+(?:chart|tf|timeframe|kholo|lagao|pe|par))?$/i);
  if (tfM) {
    const rawTf = tfM[1] === '1M' ? '1M' : tfM[1].toLowerCase() === '1d' ? '1D' : tfM[1].toLowerCase() === '1w' ? '1W' : tfM[1].toLowerCase();
    const action = validateCompanionAction({ type: 'set_timeframe', tf: rawTf });
    if (action) return { action, label: `TF → ${action.tf}` };
  }

  // View navigation
  const viewM = low.match(/^(?:(?:open|go\s+to|show|view)\s+)?(chart|dashboard|desk|sessions?|trades?|analytics|strateg(?:y|ies)|journal|prop|settings|education|live)(?:\s+(?:page|tab|view|kholo|open))?$/);
  if (viewM) {
    const map = { desk: 'dashboard', session: 'sessions', trade: 'trades', strategy: 'strategies' };
    const view = map[viewM[1]] || viewM[1];
    const action = validateCompanionAction({ type: 'open_view', view });
    if (action) return { action, label: `Opened ${view}` };
  }

  // Symbol switch (explicit verb or known ticker)
  const symM = s.match(/^(?:(?:open|switch|change|load|symbol|pair)\s+(?:to\s+)?)?([A-Za-z0-9:._=/-]{3,20})(?:\s+(?:chart|kholo|lagao|open))?$/i);
  if (symM) {
    const sym = symM[1].toUpperCase();
    const stripped = sym.includes(':') ? sym.split(':').pop() : sym;
    const hasVerb = /^(?:open|switch|change|load|symbol|pair)\s+/i.test(s) || /\s+(?:chart|kholo|lagao)$/i.test(s);
    if (KNOWN_QUICK_SYMBOLS.has(stripped) || (hasVerb && /^[A-Z]{3,10}$/.test(stripped))) {
      const action = validateCompanionAction({ type: 'set_symbol', symbol: sym });
      if (action) return { action, label: `Symbol → ${stripped}` };
    }
  }

  // Chart mode
  if (/^(?:backtest|replay)\s+mode$/.test(low)) return { action: { type: 'set_chart_mode', mode: 'backtest' }, label: 'Backtest mode' };
  if (/^live\s+mode$/.test(low)) return { action: { type: 'set_chart_mode', mode: 'live' }, label: 'Live mode' };

  return null;
}

/** Zero-latency deterministic command router (0 ms, works offline on any phone). */
export function parseInstantCommand(text, appContext = null) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 140 || INSTANT_QUESTION_RE.test(raw)) return null;
  const parts = raw.split(/\s*(?:,|;|\band\b|\baur\b)\s*/i).map((p) => p.trim()).filter(Boolean);
  if (!parts.length || parts.length > 4) return null;
  const matched = [];
  for (const part of parts) {
    const hit = parseSingleInstantCommand(part, appContext);
    if (!hit) return null;
    matched.push(hit);
  }
  return {
    actions: matched.map((m) => m.action),
    labels: matched.map((m) => m.label),
  };
}

export function buildClientCompanionPrompt({ traderName = '', language = DEFAULT_AI_LANGUAGE, notes = [], rules = [], includeActions = true, ctxText = '', compact = true } = {}) {
  const langRule = language === 'hinglish'
    ? 'Reply in crisp Roman-script Hinglish (no Devanagari).'
    : language === 'auto'
      ? 'Match user language (English or Roman-script Hinglish).'
      : 'Reply in crisp, punchy English.';

  const actionsBlock = includeActions
    ? compact
      ? `\nActions — emit [[ACTION:{...}]] on its own line using ONLY live prices from STATE (never invent prices):
draw_hline{price,color,label} | draw_zone{top,bottom,color,label} | draw_trendline{p1Price,p2Price,barsBack1,barsBack2,color,label} | draw_circle{price,barsBack,radiusBars,color,label} | draw_cross{price,barsBack,color,label} | draw_arrow{direction,price,barsBack,color,label} | clear_ai_drawings
set_timeframe{tf} | set_symbol{symbol} | set_chart_mode{mode} | add_indicator{indicator} | remove_indicator{indicator} | open_view{view} | replay_control{command,speed}
place_order{side,orderType,qty,sl,tp} | set_sl_tp{sl,tp} | close_position{symbol} | cancel_order{id}
create_session{name,symbol,tf,balance,mode,launch} | open_session{name} | update_session{name,balance} | delete_session{name}
add_strategy{name,rules} | add_journal_note{pair,note} | remember_note{note}
Minimal chart colors: "#E4E4E7" (neutral/key flip), "#22C55E" (demand/target), "#F43F5E" (invalidation/supply).`
      : `\nActions — You have FULL control over the Backframe chart & app. Emit exact [[ACTION:{...}]] tags on their own line.
STRICT PRICE RULE: Replace every placeholder (<...>) ONLY with exact numbers from LIVE BACKFRAME STATE below (Latest Candle, Recent Bars, Recent Window, Swing Highs, Swing Lows). NEVER emit prices outside the visible chart range.
- [[ACTION:{"type":"draw_circle","price":<REAL_SWING_OR_CLOSE>,"barsBack":<0_TO_11>,"radiusBars":6,"color":"#E4E4E7","label":"Watch Entry"}]]
- [[ACTION:{"type":"draw_cross","price":<INVALIDATION_PRICE>,"barsBack":0,"color":"#F43F5E","label":"Invalidation"}]]
- [[ACTION:{"type":"draw_arrow","direction":"up","price":<TARGET_PRICE>,"barsBack":0,"color":"#22C55E","label":"Target"}]]
- [[ACTION:{"type":"draw_zone","top":<REAL_ZONE_TOP>,"bottom":<REAL_ZONE_BOTTOM>,"color":"#22C55E","label":"Demand Zone"}]]
- [[ACTION:{"type":"draw_hline","price":<REAL_KEY_LEVEL>,"color":"#E4E4E7","label":"Key Flip"}]]
- [[ACTION:{"type":"draw_trendline","p1Price":<REAL_P1_PRICE>,"p2Price":<REAL_P2_PRICE>,"barsBack1":35,"barsBack2":2,"color":"#D4D4D8","label":"Trend"}]]
- [[ACTION:{"type":"clear_ai_drawings"}]]
- [[ACTION:{"type":"create_session","name":"Session Name","symbol":"<SYMBOL>","tf":"1h","balance":10000,"mode":"backtest","launch":true}]]
- [[ACTION:{"type":"open_session","name":"Session"}]] | [[ACTION:{"type":"update_session","name":"Session","balance":25000}]] | [[ACTION:{"type":"delete_session","name":"Session"}]]
- [[ACTION:{"type":"replay_control","command":"play","speed":3600}]]
- [[ACTION:{"type":"place_order","side":"sell","orderType":"market","qty":0.1,"sl":<REAL_SL>,"tp":<REAL_TP>}]]
- [[ACTION:{"type":"set_sl_tp","sl":<REAL_SL>,"tp":<REAL_TP>}]] | [[ACTION:{"type":"close_position","symbol":"all"}]] | [[ACTION:{"type":"cancel_order","id":"all"}]]
- [[ACTION:{"type":"set_timeframe","tf":"15m"}]] | [[ACTION:{"type":"set_symbol","symbol":"<SYMBOL>"}]] | [[ACTION:{"type":"set_chart_mode","mode":"backtest"}]]
- [[ACTION:{"type":"add_indicator","indicator":"rsi"}]] | [[ACTION:{"type":"remove_indicator","indicator":"rsi"}]]
- [[ACTION:{"type":"open_view","view":"sessions"}]] (chart, dashboard, sessions, trades, analytics, strategies, journal, prop, settings, education, live)
- [[ACTION:{"type":"add_strategy","name":"Sweep","rules":"..."}]] | [[ACTION:{"type":"delete_strategy","name":"Old"}]]
- [[ACTION:{"type":"add_journal_note","pair":"<SYMBOL>","note":"..."}]] | [[ACTION:{"type":"remember_note","note":"..."}]]`
    : '\nPlain text only. Do NOT emit ACTION tags.';

  const skillsBlock = compact
    ? `\nSkills (11/11): ${TRADER_SKILLS.map((s) => s.name).join(', ')} — always enforce exact invalidation, R:R, and missing-SL warnings.`
    : `\nActive Trader Skills (11/11 always on):\n${TRADER_SKILLS.map((s) => `- ${s.id}: ${s.rule}`).join('\n')}`;

  const rulesBlock = Array.isArray(rules) && rules.length ? `\nRules:\n${rules.slice(compact ? -5 : -10).map((r) => `- ${r}`).join('\n')}` : '';
  const notesBlock = Array.isArray(notes) && notes.length ? `\nNotes:\n${notes.slice(compact ? -4 : -8).map((n) => `- ${typeof n === 'string' ? n : n.text}`).join('\n')}` : '';

  return [
    `Atlas — decisive prop-desk trading coach in Backframe${traderName ? ` for ${traderName}` : ''}. State clear bias, entry, invalidation, and R:R using ONLY live STATE numbers. ${langRule} Keep replies concise (1-3 sentences unless asked for depth).`,
    skillsBlock,
    actionsBlock,
    rulesBlock,
    notesBlock,
    ctxText ? `\nSTATE:\n${ctxText}` : '',
  ].filter(Boolean).join('\n');
}

export function buildLocalGreeting({ traderName = '', language = DEFAULT_AI_LANGUAGE, appContext = null } = {}) {
  const namePart = traderName ? `, ${traderName}` : '';
  const sym = appContext?.chart?.symbol ? String(appContext.chart.symbol).split(':').pop() : null;
  const tf = appContext?.chart?.tf || null;
  const drawCount = Array.isArray(appContext?.chart?.drawings) ? appContext.chart.drawings.length : 0;

  if (language !== 'hinglish') {
    if (sym) {
      return `Hey${namePart}! I'm Atlas — ${sym}${tf ? ` (${tf})` : ''} is open${drawCount ? ` with ${drawCount} drawing${drawCount === 1 ? '' : 's'}` : ''}. Want me to mark levels, check risk, or review your setup?`;
    }
    return `Hey${namePart}! I'm Atlas — ready when you are. Ask me to open a chart, draw levels, or manage your session.`;
  }
  if (sym) {
    return `Hey${namePart}! Main Atlas hoon. ${sym}${tf ? ` (${tf})` : ''} khula hai${drawCount ? ` — ${drawCount} drawing${drawCount === 1 ? '' : 's'} dikh rahi hain` : ''}. Levels mark karu, session banau, ya setup check karein?`;
  }
  return `Hey${namePart}! Main Atlas hoon. Bolo bhai — chart kholu, levels mark karu, ya trade setup review karein?`;
}

export function buildLocalCheckIn({ eventType = 'idle', eventDetail = '', traderName = '', language = DEFAULT_AI_LANGUAGE, appContext = null } = {}) {
  const namePart = traderName ? ` ${traderName}` : '';
  const sym = appContext?.chart?.symbol ? String(appContext.chart.symbol).split(':').pop() : 'chart';
  const tf = appContext?.chart?.tf || '';
  const price = appContext?.chart?.lastBar?.close;
  const pTxt = Number.isFinite(Number(price)) ? ` @ ${price}` : '';
  const isEn = language !== 'hinglish';

  if (eventType === 'open_no_sl') {
    return isEn
      ? `Heads-up${namePart} — open position on ${sym} has no Stop Loss. Where is your invalidation?`
      : `Arre${namePart}, dhyan do — ${sym} par open position bina Stop Loss ke hai! Invalidation kahan rakhna hai? Bolo to main SL laga doon.`;
  }
  if (eventType === 'position_opened') {
    const det = eventDetail ? ` (${eventDetail})` : '';
    return isEn
      ? `Trade entered on ${sym}${det}. Double-check your stop loss and target before price moves.`
      : `Badhiya${namePart}, ${sym} par nayi trade open hui${det}. Stop loss aur target ek baar confirm kar lena — discipline first!`;
  }
  if (eventType === 'position_closed') {
    const det = eventDetail ? ` (${eventDetail})` : '';
    return isEn
      ? `Trade closed on ${sym}${det}. Want to log this in your journal while it's fresh?`
      : `Trade close ho gayi ${sym} par${det}. Journal mein note add kar du taaki review easy rahe?`;
  }
  if (eventType === 'draw_added') {
    const det = eventDetail ? ` (${eventDetail})` : '';
    return isEn
      ? `New drawing on ${sym} ${tf}${det}. Want me to verify wick alignment?`
      : `Dekha tumne ${sym} ${tf} par nayi drawing lagayi${det}. Wick touches check karu kya sahi level hai?`;
  }
  if (eventType === 'chart_changed') {
    return isEn
      ? `Switched to ${sym} ${tf}${pTxt}. Long or short bias here?`
      : `${sym} ${tf}${pTxt} pe aa gaye. Kya view ban raha hai — buy ya sell? Bolo to key levels draw kar doon.`;
  }
  if (eventType === 'replay_toggled') {
    const playing = /play/i.test(eventDetail);
    return isEn
      ? (playing ? `Replay running on ${sym} ${tf}. Watch structure closely.` : `Replay paused on ${sym} ${tf}. Good spot to plan your next move.`)
      : (playing ? `${sym} ${tf} ka replay chal raha hai. Structure aur liquidity sweep pe nazar rakhna.` : `Replay pause kiya ${sym} ${tf} par. Next setup mark karna hai to batao.`);
  }
  if (eventType === 'view_changed') {
    const v = cleanText(eventDetail || appContext?.view || 'workspace', 24);
    return isEn
      ? `Opened ${v}. Tell me if you want a quick review.`
      : `${v} section khul gaya hai. Kuch review ya setup check karna hai to bas bol dena.`;
  }
  return isEn
    ? `How's the session going${namePart}? Say "Hey Atlas" anytime you want a chart check.`
    : `Sab sahi chal raha hai${namePart}? Levels ya risk check karwana ho to bas bolo "Hey Atlas".`;
}
