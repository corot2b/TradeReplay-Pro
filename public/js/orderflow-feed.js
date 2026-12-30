// Real-time multi-venue Order Flow, Liquidity Heatmap, Liquidation Cluster & Delta Engine.
// Connects directly from the browser (no API keys) to verified CORS-enabled public feeds:
//   - Binance USD-M Futures (1000-level depth, aggTrade, forceOrder, OI, L/S ratios, funding, taker klines)
//   - Bybit Linear Perpetuals (500-level depth, publicTrade, OI, funding)
//   - OKX Perpetual Swaps (400-level depth normalized by ctVal, trades, OI)
//   - Binance Spot fallback (for spot-only coins & PAXG)
//   - Optional local server OANDA v20 orderBook/positionBook (/api/oanda/books) when configured
//   - Zero-lookahead Chart-Derived Structural Liquidity (EQH/EQL, swings, FVGs, volume nodes)
//     for Bar Replay and exotic symbols without a live centralized order book.

import { klineInterval, closedDeltas } from './orderflow-delta.js';
import { apiUrl, dataMode } from './env.js';
import {
  OrderFlowRingStore,
  SOURCE_TYPES,
  buildCanonicalSnapshot,
  canonicalTickStep,
} from './orderflow-store.js';

const BINANCEF_REST = 'https://fapi.binance.com';
const BINANCEF_WS = 'wss://fstream.binance.com/stream';
const BINANCE_REST = 'https://data-api.binance.vision';
const BINANCE_WS = 'wss://data-stream.binance.vision/stream';
const BYBIT_REST = 'https://api.bybit.com';
const BYBIT_WS = 'wss://stream.bybit.com/v5/public/linear';
const OKX_REST = 'https://www.okx.com';
const OKX_WS = 'wss://ws.okx.com:8443/ws/v5/public';

const EXCHANGE_INFO_TTL = 60 * 60 * 1000;
const SNAPSHOT_CAP = 360;      // rolling depth columns kept per symbol
const TRADE_CAP = 500;         // rolling big trade prints kept per symbol
const LIQ_PRINT_CAP = 120;     // real live forced-liquidation prints
const DEFAULT_SNAP_MS = 2000;  // snapshot sampling cadence (2s => ~12min rolling live history per 360 cols)

// Explicit cross-market mappings for traditional symbols to live centralized perpetual order books.
const PROXY_MAP = {
  // Precious metals
  XAUUSD: { binanceF: 'XAUUSDT', bybitF: 'XAUUSDT', okxF: 'XAU-USDT-SWAP', align: 'add', label: 'XAUUSDT' },
  XAU:    { binanceF: 'XAUUSDT', bybitF: 'XAUUSDT', okxF: 'XAU-USDT-SWAP', align: 'add', label: 'XAUUSDT' },
  GOLD:   { binanceF: 'XAUUSDT', bybitF: 'XAUUSDT', okxF: 'XAU-USDT-SWAP', align: 'add', label: 'XAUUSDT' },
  GCF:    { binanceF: 'XAUUSDT', bybitF: 'XAUUSDT', okxF: 'XAU-USDT-SWAP', align: 'add', label: 'XAUUSDT' },
  XAUT:   { binanceF: 'XAUTUSDT', bybitF: 'XAUTUSDT', okxF: 'XAUT-USDT-SWAP', align: 'add', label: 'XAUTUSDT' },
  PAXG:   { binanceF: 'PAXGUSDT', binanceS: 'PAXGUSDT', align: 'add', label: 'PAXGUSDT' },
  XAGUSD: { binanceF: 'XAGUSDT', bybitF: 'XAGUSDT', okxF: 'XAG-USDT-SWAP', align: 'add', label: 'XAGUSDT' },
  SILVER: { binanceF: 'XAGUSDT', bybitF: 'XAGUSDT', okxF: 'XAG-USDT-SWAP', align: 'add', label: 'XAGUSDT' },
  SIF:    { binanceF: 'XAGUSDT', bybitF: 'XAGUSDT', okxF: 'XAG-USDT-SWAP', align: 'add', label: 'XAGUSDT' },
  XPTUSD: { binanceF: 'XPTUSDT', align: 'add', label: 'XPTUSDT' },
  PLF:    { binanceF: 'XPTUSDT', align: 'add', label: 'XPTUSDT' },
  XPDUSD: { binanceF: 'XPDUSDT', align: 'add', label: 'XPDUSDT' },
  PAF:    { binanceF: 'XPDUSDT', align: 'add', label: 'XPDUSDT' },
  // Energy
  USOIL:    { binanceF: 'CLUSDT', align: 'add', label: 'CLUSDT' },
  WTICOUSD: { binanceF: 'CLUSDT', align: 'add', label: 'CLUSDT' },
  WTI:      { binanceF: 'CLUSDT', align: 'add', label: 'CLUSDT' },
  CLF:      { binanceF: 'CLUSDT', align: 'add', label: 'CLUSDT' },
  UKOIL:    { binanceF: 'CLUSDT', align: 'add', label: 'CLUSDT (proxy)' },
  // Major FX
  EURUSD:   { binanceF: 'EURUSDUSDC', align: 'add', label: 'EURUSDUSDC' },
  GBPUSD:   { binanceF: 'GBPUSDUSDC', align: 'add', label: 'GBPUSDUSDC' },
  USDJPY:   { binanceF: 'USDJPYUSDC', align: 'add', label: 'USDJPYUSDC' },
  // Equity Index proxies (ratio-scaled so e.g. USTEC 21000 matches QQQUSDT 515)
  USTEC:     { binanceF: 'QQQUSDT', align: 'ratio', label: 'QQQUSDT' },
  NAS100:    { binanceF: 'QQQUSDT', align: 'ratio', label: 'QQQUSDT' },
  NAS100USD: { binanceF: 'QQQUSDT', align: 'ratio', label: 'QQQUSDT' },
  US100:     { binanceF: 'QQQUSDT', align: 'ratio', label: 'QQQUSDT' },
  NDX:       { binanceF: 'QQQUSDT', align: 'ratio', label: 'QQQUSDT' },
  NQF:       { binanceF: 'QQQUSDT', align: 'ratio', label: 'QQQUSDT' },
  QQQ:       { binanceF: 'QQQUSDT', align: 'add', label: 'QQQUSDT' },
  US500:     { binanceF: 'SPYUSDT', align: 'ratio', label: 'SPYUSDT' },
  SPX500:    { binanceF: 'SPYUSDT', align: 'ratio', label: 'SPYUSDT' },
  SPX500USD: { binanceF: 'SPYUSDT', align: 'ratio', label: 'SPYUSDT' },
  GSPC:      { binanceF: 'SPYUSDT', align: 'ratio', label: 'SPYUSDT' },
  ESF:       { binanceF: 'SPYUSDT', align: 'ratio', label: 'SPYUSDT' },
  SPY:       { binanceF: 'SPYUSDT', align: 'add', label: 'SPYUSDT' },
};

const KNOWN_OKX_SWAPS = new Set([
  'BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT', 'LTC', 'BCH', 'MATIC', 'POL',
  'UNI', 'NEAR', 'ATOM', 'ARB', 'OP', 'SUI', 'APT', 'AAVE', 'TRX', 'TON', 'SHIB', 'PEPE', 'WIF',
  'FIL', 'ETC', 'INJ', 'RNDR', 'RENDER', 'SEI', 'TIA', 'ORDI', 'ENA', 'HYPE', 'XAU', 'XAG', 'XAUT', 'PAXG',
]);

const KNOWN_BYBIT_LINEAR = new Set([
  'BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT', 'LTC', 'BCH', 'POL',
  'UNI', 'NEAR', 'ATOM', 'ARB', 'OP', 'SUI', 'APT', 'AAVE', 'TRX', 'TON', '1000PEPE', 'WIF',
  'FIL', 'ETC', 'INJ', 'RENDER', 'SEI', 'TIA', 'ORDI', 'ENA', 'HYPE', 'BNB', 'XAU', 'XAG', 'XAUT', 'PAXG',
]);

// Cache of Binance Futures/Spot trading symbols & OKX ctVal
let cachedBfSymbols = null;
let cachedBfAt = 0;
let cachedBsSymbols = null;
let cachedBsAt = 0;
const ctValCache = new Map();

// Session-level per-symbol L2 ring store cache (INDEPENDENT of timeframe & zoom!)
// so switching 1m <-> 5m <-> 15m preserves ALL recorded L2 heatmap history.
const storeCache = new Map();
const PERSIST_PREFIX = 'backframe.of.l2.';

function loadPersistedStore(key, maxSnaps) {
  const store = new OrderFlowRingStore(maxSnaps);
  if (typeof localStorage === 'undefined') return store;
  try {
    const raw = localStorage.getItem(PERSIST_PREFIX + key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.snaps)) store.hydrate(parsed.snaps);
    }
  } catch { /* ignore quota / corrupt */ }
  return store;
}

function persistStore(key, store) {
  if (typeof localStorage === 'undefined' || !store?.length) return;
  try {
    const payload = JSON.stringify({
      savedAt: Date.now(),
      snaps: store.serialize(120, 64),
    });
    if (payload.length < 480_000) localStorage.setItem(PERSIST_PREFIX + key, payload);
  } catch { /* ignore quota */ }
}

function stripBase(fullSymbol) {
  const s = String(fullSymbol || '').trim().toUpperCase();
  const colon = s.indexOf(':');
  const source = colon >= 0 ? s.slice(0, colon) : 'YAHOO';
  let ticker = colon >= 0 ? s.slice(colon + 1) : s;
  ticker = ticker.replace(/\.P$/i, '').replace(/-SWAP$/i, '').replace(/=X$/i, '').replace(/=F$/i, 'F').replace(/^\^/, '');
  const clean = ticker.replace(/[^A-Z0-9]/g, '');
  return { source, rawTicker: colon >= 0 ? s.slice(colon + 1) : s, clean };
}

/**
 * Pure symbol resolver: maps any Backframe symbol (Binance, Bybit, OKX, Coinbase, Exness, OANDA, Yahoo)
 * to live order-book venues + basis alignment mode. Accepts optional `bfSet` (Set of Binance Futures
 * trading symbols) and `bsSet` (Set of Binance Spot symbols) for dynamic lookup of newly listed perps.
 */
export function resolveOrderFlowTarget(fullSymbol, bfSet = null, bsSet = null) {
  if (!fullSymbol || /^FORMULA:/i.test(fullSymbol) || /^CRYPTOCAP:/i.test(fullSymbol)) {
    return { mode: 'structural', label: 'Chart Structural', align: 'none', isProxy: false, venues: {} };
  }
  const { source, rawTicker, clean } = stripBase(fullSymbol);

  // 1) Explicit proxy table (XAUUSD, XAGUSD, USOIL, EURUSD, GBPUSD, USDJPY, USTEC, US500, GC=F, etc.)
  const proxy = PROXY_MAP[clean];
  if (proxy) {
    const isNativeBf = source === 'BINANCEF' && clean === proxy.binanceF;
    const isNativeBy = source === 'BYBITF' && clean === proxy.bybitF;
    const isNativeOkx = source === 'OKXF' && rawTicker.toUpperCase().startsWith(clean.slice(0, 3));
    const isProxy = !(isNativeBf || isNativeBy || isNativeOkx);
    return {
      mode: 'live',
      label: proxy.label,
      base: clean.replace(/(USD|USDT|USDC)$/, '') || clean,
      align: isProxy ? (proxy.align || 'add') : 'none',
      isProxy,
      oandaInst: (source === 'OANDA' || source === 'EXNESS') && /^[A-Z]{6}$/.test(clean)
        ? `${clean.slice(0, 3)}_${clean.slice(3)}`
        : null,
      venues: {
        ...(proxy.binanceF ? { binanceF: proxy.binanceF } : {}),
        ...(proxy.binanceS ? { binanceS: proxy.binanceS } : {}),
        ...(proxy.bybitF ? { bybitF: proxy.bybitF } : {}),
        ...(proxy.okxF ? { okxF: proxy.okxF } : {}),
      },
    };
  }

  // 2) Exact crypto exchange symbols
  if (source === 'BINANCEF') {
    const base = clean.replace(/(USDT|USDC|BUSD|FDUSD)$/, '');
    const venues = { binanceF: clean };
    if (KNOWN_BYBIT_LINEAR.has(base)) venues.bybitF = `${base}USDT`;
    if (KNOWN_OKX_SWAPS.has(base)) venues.okxF = `${base}-USDT-SWAP`;
    return { mode: 'live', label: clean, base, align: 'none', isProxy: false, venues };
  }
  if (source === 'BINANCE') {
    const base = clean.replace(/(USDT|USDC|FDUSD|BTC|ETH)$/, '');
    const useBf = bfSet ? bfSet.has(clean) : true;
    const venues = {};
    if (useBf) venues.binanceF = clean;
    venues.binanceS = clean;
    if (KNOWN_BYBIT_LINEAR.has(base) && /USDT$/.test(clean)) venues.bybitF = `${base}USDT`;
    if (KNOWN_OKX_SWAPS.has(base) && /USDT$/.test(clean)) venues.okxF = `${base}-USDT-SWAP`;
    return { mode: 'live', label: clean, base, align: 'none', isProxy: false, venues };
  }
  if (source === 'BYBITF' || source === 'BYBIT') {
    const base = clean.replace(/(USDT|USDC)$/, '');
    const bfSym = `${base}USDT`;
    const venues = { bybitF: clean };
    if (!bfSet || bfSet.has(bfSym)) venues.binanceF = bfSym;
    if (KNOWN_OKX_SWAPS.has(base)) venues.okxF = `${base}-USDT-SWAP`;
    return { mode: 'live', label: clean, base, align: source === 'BYBIT' ? 'add' : 'none', isProxy: source === 'BYBIT', venues };
  }
  if (source === 'OKXF' || source === 'OKX') {
    const base = rawTicker.toUpperCase().replace(/-SWAP$/i, '').split('-')[0];
    const okxId = source === 'OKXF' ? `${rawTicker.toUpperCase().replace(/-SWAP$/i, '')}-SWAP` : `${base}-USDT-SWAP`;
    const bfSym = `${base}USDT`;
    const venues = { okxF: okxId };
    if (!bfSet || bfSet.has(bfSym)) venues.binanceF = bfSym;
    if (KNOWN_BYBIT_LINEAR.has(base)) venues.bybitF = bfSym;
    return { mode: 'live', label: okxId, base, align: source === 'OKX' ? 'add' : 'none', isProxy: source === 'OKX', venues };
  }
  if (source === 'COINBASE' || source === 'BITSTAMP' || (source === 'EXNESS' && /^(BTC|ETH|SOL|XRP|LTC|BCH)USD$/.test(clean))) {
    const base = clean.replace(/(USDT|USDC|USD)$/, '');
    const bfSym = `${base}USDT`;
    const venues = {};
    if (!bfSet || bfSet.has(bfSym)) venues.binanceF = bfSym;
    if (KNOWN_BYBIT_LINEAR.has(base)) venues.bybitF = bfSym;
    if (KNOWN_OKX_SWAPS.has(base)) venues.okxF = `${base}-USDT-SWAP`;
    if (!Object.keys(venues).length && bsSet?.has(bfSym)) venues.binanceS = bfSym;
    if (Object.keys(venues).length) {
      return { mode: 'live', label: bfSym, base, align: 'add', isProxy: true, venues };
    }
  }

  // 3) Dynamic Binance Futures lookup (covers AAPL, TSLA, NVDA, MSFT, AMZN, META, GOOGL, QQQ, SPY, etc.)
  const candidates = [];
  if (clean.endsWith('USDT') || clean.endsWith('USDC')) {
    candidates.push(clean);
  } else {
    candidates.push(`${clean}USDT`, `${clean}USDC`);
    if (clean.endsWith('USD') && clean.length > 3) {
      const base = clean.slice(0, -3);
      candidates.push(`${base}USDT`, `${base}USDC`);
    }
  }
  if (bfSet) {
    for (const cand of candidates) {
      if (bfSet.has(cand)) {
        const base = cand.replace(/(USDT|USDC)$/, '');
        const venues = { binanceF: cand };
        if (KNOWN_BYBIT_LINEAR.has(base)) venues.bybitF = `${base}USDT`;
        if (KNOWN_OKX_SWAPS.has(base)) venues.okxF = `${base}-USDT-SWAP`;
        return { mode: 'live', label: cand, base, align: 'add', isProxy: true, venues };
      }
    }
  }
  if (bsSet) {
    for (const cand of candidates) {
      if (bsSet.has(cand)) {
        return { mode: 'live', label: cand, base: cand.replace(/(USDT|USDC)$/, ''), align: 'add', isProxy: true, venues: { binanceS: cand } };
      }
    }
  }

  // 4) FX / Metals OANDA optional server fallback
  if ((source === 'OANDA' || source === 'EXNESS' || source === 'YAHOO') && /^[A-Z]{6}$/.test(clean)) {
    const inst = `${clean.slice(0, 3)}_${clean.slice(3)}`;
    return { mode: 'oanda', label: inst, base: clean.slice(0, 3), align: 'add', isProxy: false, oandaInst: inst, venues: {} };
  }

  // 5) Honest chart-derived structural fallback
  return { mode: 'structural', label: 'Chart Structural', base: clean, align: 'none', isProxy: false, venues: {} };
}

/**
 * Computes basis adjustment to align a proxy feed price to the active chart price.
 * Supports additive offset (e.g. XAUUSD vs XAUUSDT) or multiplicative ratio (e.g. USTEC vs QQQUSDT).
 */
export function computeBasis(chartPrice, feedMid, alignMode) {
  if (!Number.isFinite(chartPrice) || !Number.isFinite(feedMid) || feedMid <= 0 || chartPrice <= 0 || alignMode === 'none') {
    return { offset: 0, ratio: 1, mode: 'none', display: '' };
  }
  if (alignMode === 'ratio') {
    const ratio = chartPrice / feedMid;
    return { offset: 0, ratio, mode: 'ratio', display: `×${ratio.toFixed(2)}` };
  }
  // Auto-switch to ratio if difference exceeds 15% (safety guard for index/ETF mismatches)
  if (Math.abs(chartPrice - feedMid) / feedMid > 0.15) {
    const ratio = chartPrice / feedMid;
    return { offset: 0, ratio, mode: 'ratio', display: `×${ratio.toFixed(2)}` };
  }
  const offset = chartPrice - feedMid;
  return { offset, ratio: 1, mode: 'add', display: `${offset >= 0 ? '+' : ''}${offset.toFixed(chartPrice < 10 ? 5 : 2)}` };
}

export function mapPrice(price, basis) {
  if (!basis || basis.mode === 'none') return price;
  if (basis.mode === 'ratio') return price * basis.ratio;
  return price + basis.offset;
}

export function unmapPrice(chartPrice, basis) {
  if (!basis || basis.mode === 'none') return chartPrice;
  if (basis.mode === 'ratio') return basis.ratio > 0 ? chartPrice / basis.ratio : chartPrice;
  return chartPrice - basis.offset;
}

/** Choose a readable price-bin step given visible span and density mode ('auto'|'fine'|'coarse'). */
export function chooseBinStep(priceRange, precision = 2, mode = 'auto') {
  const safeRange = Math.max(priceRange || 1, 10 ** -precision * 10);
  const targetBins = mode === 'fine' ? 110 : mode === 'coarse' ? 38 : 68;
  const raw = safeRange / targetBins;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const nice = norm < 1.5 ? 1 : norm < 3.2 ? 2 : norm < 7 ? 5 : 10;
  return Math.max(nice * mag, 10 ** -(precision + 1));
}

/**
 * Aggregate raw bids/asks from multiple venues into aligned USD notional bins.
 * venuesBooks: { binanceF?: { bids: Map, asks: Map }, bybitF?: ..., okxF?: ... }
 * Returns { step, mid, bids: [{p, usd, qty}], asks: [{p, usd, qty}], totalBidUsd, totalAskUsd, bidWalls, askWalls }
 */
export function aggregateBooks(venueBooks, step, basis, midRaw) {
  const bidBins = new Map();
  const askBins = new Map();
  let totalBidUsd = 0;
  let totalAskUsd = 0;
  const inv = 1 / step;
  const roundBin = (p) => Math.round(p * inv) * step;

  for (const book of Object.values(venueBooks)) {
    if (!book) continue;
    const ctVal = book.ctVal || 1;
    if (book.bids) {
      for (const [price, qty] of book.bids) {
        if (!(qty > 0) || !(price > 0)) continue;
        const size = qty * ctVal;
        const usd = size * price;
        const mp = mapPrice(price, basis);
        const bp = roundBin(mp);
        const prev = bidBins.get(bp);
        if (prev) { prev.usd += usd; prev.qty += size; }
        else bidBins.set(bp, { p: bp, usd, qty: size });
        totalBidUsd += usd;
      }
    }
    if (book.asks) {
      for (const [price, qty] of book.asks) {
        if (!(qty > 0) || !(price > 0)) continue;
        const size = qty * ctVal;
        const usd = size * price;
        const mp = mapPrice(price, basis);
        const bp = roundBin(mp);
        const prev = askBins.get(bp);
        if (prev) { prev.usd += usd; prev.qty += size; }
        else askBins.set(bp, { p: bp, usd, qty: size });
        totalAskUsd += usd;
      }
    }
  }

  const bids = [...bidBins.values()].sort((a, b) => b.p - a.p);
  const asks = [...askBins.values()].sort((a, b) => a.p - b.p);
  const mid = Number.isFinite(midRaw) ? mapPrice(midRaw, basis) : (bids[0]?.p && asks[0]?.p ? (bids[0].p + asks[0].p) / 2 : 0);

  const bidWalls = [...bids].sort((a, b) => b.usd - a.usd).slice(0, 3);
  const askWalls = [...asks].sort((a, b) => b.usd - a.usd).slice(0, 3);
  return { step, mid, bids, asks, totalBidUsd, totalAskUsd, bidWalls, askWalls };
}

/**
 * Isolated-margin liquidation cluster estimator grounded in REAL Open Interest, Top-Trader L/S Ratio,
 * Funding Rate, and recent OHLCV entry volume distribution.
 * Returns { bins: [{ p, longUsd, shortUsd, totalUsd }], maxUsd, longTotalUsd, shortTotalUsd, nearestLong, nearestShort }
 */
export function computeLiquidationClusters(bars, oiUsd, longShare = 0.5, fundingRate = 0, step = 1, currentPrice = null, basis = null) {
  if (!Array.isArray(bars) || !bars.length || !(oiUsd > 0)) {
    return { bins: [], maxUsd: 0, longTotalUsd: 0, shortTotalUsd: 0, nearestLong: null, nearestShort: null };
  }
  const refPrice = Number.isFinite(currentPrice) && currentPrice > 0 ? currentPrice : bars[bars.length - 1].close;
  if (!(refPrice > 0)) return { bins: [], maxUsd: 0, longTotalUsd: 0, shortTotalUsd: 0, nearestLong: null, nearestShort: null };

  const clampedLong = Math.max(0.25, Math.min(0.75, longShare));
  const clampedShort = 1 - clampedLong;
  // Funding skew shifts effective crowd leverage slightly toward the paying side
  const fundingBias = Math.max(-0.08, Math.min(0.08, fundingRate * 800));
  const longWeightBase = clampedLong + fundingBias * 0.5;
  const shortWeightBase = Math.max(0.15, 1 - longWeightBase);

  // Leverage tiers & realistic market participation weights + maintenance margin rate
  const tiers = [
    { lev: 100, w: 0.08, mmr: 0.004 },
    { lev: 50,  w: 0.16, mmr: 0.005 },
    { lev: 25,  w: 0.24, mmr: 0.0065 },
    { lev: 20,  w: 0.20, mmr: 0.008 },
    { lev: 10,  w: 0.20, mmr: 0.01 },
    { lev: 5,   w: 0.12, mmr: 0.012 },
  ];

  // Use the most recent ~120 bars weighted exponentially toward recent positioning
  const start = Math.max(0, bars.length - 120);
  const windowBars = bars.slice(start);
  let totalW = 0;
  const barWeights = windowBars.map((b, i) => {
    const recency = 0.25 + 0.75 * ((i + 1) / windowBars.length);
    const vol = Math.max(1e-9, b.volume || Math.max(b.high - b.low, refPrice * 0.0005));
    const w = vol * recency;
    totalW += w;
    return w;
  });
  if (!(totalW > 0)) return { bins: [], maxUsd: 0, longTotalUsd: 0, shortTotalUsd: 0, nearestLong: null, nearestShort: null };

  const inv = 1 / Math.max(step, refPrice * 0.0001);
  const roundBin = (p) => Math.round(p * inv) * step;
  const map = new Map();
  let longTotalUsd = 0;
  let shortTotalUsd = 0;

  for (let i = 0; i < windowBars.length; i++) {
    const b = windowBars[i];
    const entryRaw = (b.high + b.low + b.close * 2) / 4;
    const entry = entryRaw;
    const barOiShare = (barWeights[i] / totalW) * oiUsd;

    // Slight intrabar directional attribution
    const range = Math.max(1e-9, b.high - b.low);
    const closePos = (b.close - b.low) / range; // 0..1
    const lShare = Math.max(0.2, Math.min(0.8, longWeightBase * (0.85 + 0.3 * closePos)));
    const sShare = Math.max(0.2, 1 - lShare);
    const norm = lShare + sShare;

    for (const tier of tiers) {
      // Exact isolated-margin liquidation distance
      const longLiq = entry * (1 - 1 / tier.lev + tier.mmr);
      const shortLiq = entry * (1 + 1 / tier.lev - tier.mmr);
      const lUsd = barOiShare * (lShare / norm) * tier.w;
      const sUsd = barOiShare * (sShare / norm) * tier.w;

      // Only keep resting liquidations that haven't already been swept below/above current price
      if (longLiq < refPrice && longLiq > refPrice * 0.72) {
        const bp = roundBin(longLiq);
        const cur = map.get(bp) || { p: bp, longUsd: 0, shortUsd: 0, totalUsd: 0 };
        cur.longUsd += lUsd;
        cur.totalUsd += lUsd;
        map.set(bp, cur);
        longTotalUsd += lUsd;
      }
      if (shortLiq > refPrice && shortLiq < refPrice * 1.28) {
        const bp = roundBin(shortLiq);
        const cur = map.get(bp) || { p: bp, longUsd: 0, shortUsd: 0, totalUsd: 0 };
        cur.shortUsd += sUsd;
        cur.totalUsd += sUsd;
        map.set(bp, cur);
        shortTotalUsd += sUsd;
      }
    }
  }

  // Note: basis is already incorporated if callers pass chart-space bars!
  void basis;
  const bins = [...map.values()].sort((a, b) => a.p - b.p);
  let maxUsd = 0;
  let nearestLong = null;
  let nearestShort = null;
  for (const bin of bins) {
    if (bin.totalUsd > maxUsd) maxUsd = bin.totalUsd;
    if (bin.longUsd > 0 && bin.p < refPrice) {
      if (!nearestLong || bin.longUsd > nearestLong.longUsd * 1.4 || (refPrice - bin.p < refPrice - nearestLong.p && bin.longUsd > maxUsd * 0.2)) {
        nearestLong = bin;
      }
    }
    if (bin.shortUsd > 0 && bin.p > refPrice) {
      if (!nearestShort || (bin.p - refPrice < nearestShort.p - refPrice && bin.shortUsd > maxUsd * 0.2)) {
        nearestShort = bin;
      }
    }
  }
  return { bins, maxUsd, longTotalUsd, shortTotalUsd, nearestLong, nearestShort, shortWeightBase };
}

/**
 * Pure Chart-Derived Structural Liquidity (EQH/EQL stop pools, swing highs/lows, unfilled FVGs,
 * and volume profile nodes). Zero lookahead — strictly operates on the provided bars array.
 */
export function computeStructuralLiquidity(bars, options = {}) {
  const maxBars = options.lookback || 240;
  if (!Array.isArray(bars) || bars.length < 10) {
    return { pools: [], fvgs: [], volNodes: [] };
  }
  const start = Math.max(0, bars.length - maxBars);
  const sub = bars.slice(start);
  const lastClose = sub[sub.length - 1].close;

  // Compute ATR(14) for adaptive clustering tolerance
  let atrSum = 0;
  let atrCnt = 0;
  for (let i = Math.max(1, sub.length - 28); i < sub.length; i++) {
    const tr = Math.max(
      sub[i].high - sub[i].low,
      Math.abs(sub[i].high - sub[i - 1].close),
      Math.abs(sub[i].low - sub[i - 1].close),
    );
    atrSum += tr;
    atrCnt++;
  }
  const atr = atrCnt > 0 ? atrSum / atrCnt : Math.max(lastClose * 0.002, 1e-5);
  const eqTol = atr * 0.18;

  // Swing pivots (window = 3 each side)
  const highs = [];
  const lows = [];
  const w = 3;
  for (let i = w; i < sub.length - w; i++) {
    const b = sub[i];
    let isH = true;
    let isL = true;
    for (let k = 1; k <= w; k++) {
      if (sub[i - k].high > b.high || sub[i + k].high >= b.high) isH = false;
      if (sub[i - k].low < b.low || sub[i + k].low <= b.low) isL = false;
    }
    if (isH) highs.push({ price: b.high, time: b.time, idx: start + i, swept: false });
    if (isL) lows.push({ price: b.low, time: b.time, idx: start + i, swept: false });
  }

  // Mark swept highs/lows
  for (const h of highs) {
    for (let i = h.idx - start + 1; i < sub.length; i++) {
      if (sub[i].high > h.price) { h.swept = true; break; }
    }
  }
  for (const l of lows) {
    for (let i = l.idx - start + 1; i < sub.length; i++) {
      if (sub[i].low < l.price) { l.swept = true; break; }
    }
  }

  // Cluster unswept highs/lows into liquidity pools (EQH/EQL get boosted strength)
  const cluster = (pivots, side) => {
    const pools = [];
    for (const p of pivots) {
      if (p.swept) continue;
      let hit = null;
      for (const pool of pools) {
        if (Math.abs(pool.price - p.price) <= eqTol) { hit = pool; break; }
      }
      if (hit) {
        hit.price = (hit.price * hit.touches + p.price) / (hit.touches + 1);
        hit.touches++;
        hit.startTime = Math.min(hit.startTime, p.time);
        hit.strength = Math.min(1, hit.strength + 0.3);
      } else {
        pools.push({ side, price: p.price, startTime: p.time, touches: 1, strength: 0.4, halfBand: atr * 0.14 });
      }
    }
    return pools
      .sort((a, b) => b.touches - a.touches || Math.abs(a.price - lastClose) - Math.abs(b.price - lastClose))
      .slice(0, 6);
  };

  const pools = [...cluster(highs, 'buy-side'), ...cluster(lows, 'sell-side')];

  // Unfilled Fair Value Gaps (last 60 bars)
  const fvgs = [];
  const fvgStart = Math.max(2, sub.length - 60);
  for (let i = fvgStart; i < sub.length; i++) {
    const a = sub[i - 2];
    const c = sub[i];
    if (c.low > a.high && c.low - a.high > atr * 0.15) {
      let filled = false;
      for (let j = i + 1; j < sub.length; j++) if (sub[j].low <= a.high) { filled = true; break; }
      if (!filled) fvgs.push({ side: 'bull', low: a.high, high: c.low, startTime: sub[i - 1].time });
    } else if (c.high < a.low && a.low - c.high > atr * 0.15) {
      let filled = false;
      for (let j = i + 1; j < sub.length; j++) if (sub[j].high >= a.low) { filled = true; break; }
      if (!filled) fvgs.push({ side: 'bear', low: c.high, high: a.low, startTime: sub[i - 1].time });
    }
  }

  // Coarse Volume Profile Nodes across window
  let minP = Infinity;
  let maxP = -Infinity;
  for (const b of sub) { if (b.low < minP) minP = b.low; if (b.high > maxP) maxP = b.high; }
  const volNodes = [];
  if (maxP > minP) {
    const nBins = 40;
    const step = (maxP - minP) / nBins;
    const bins = new Float64Array(nBins);
    for (const b of sub) {
      const vol = Math.max(0, b.volume || 0) || (b.high - b.low);
      const lo = Math.max(0, Math.floor((b.low - minP) / step));
      const hi = Math.min(nBins - 1, Math.floor((b.high - minP) / step));
      const share = vol / (hi - lo + 1);
      for (let k = lo; k <= hi; k++) bins[k] += share;
    }
    let peak = 0;
    for (let k = 0; k < nBins; k++) if (bins[k] > peak) peak = bins[k];
    if (peak > 0) {
      for (let k = 0; k < nBins; k++) {
        if (bins[k] / peak > 0.25) {
          volNodes.push({ low: minP + k * step, high: minP + (k + 1) * step, weight: bins[k] / peak });
        }
      }
    }
  }

  return { pools, fvgs: fvgs.slice(-8), volNodes, atr };
}

async function fetchJson(url, timeoutMs = 8000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function loadExchangeCatalogs() {
  const now = Date.now();
  const tasks = [];
  if (!cachedBfSymbols || now - cachedBfAt > EXCHANGE_INFO_TTL) {
    tasks.push(
      fetchJson(`${BINANCEF_REST}/fapi/v1/exchangeInfo`, 9000)
        .then((d) => {
          const s = new Set();
          for (const sym of d?.symbols || []) if (sym.status === 'TRADING') s.add(sym.symbol);
          if (s.size) { cachedBfSymbols = s; cachedBfAt = Date.now(); }
        })
        .catch(() => {}),
    );
  }
  if (!cachedBsSymbols || now - cachedBsAt > EXCHANGE_INFO_TTL) {
    tasks.push(
      fetchJson(`${BINANCE_REST}/api/v3/exchangeInfo?permissions=SPOT`, 9000)
        .then((d) => {
          const s = new Set();
          for (const sym of d?.symbols || []) if (sym.status === 'TRADING') s.add(sym.symbol);
          if (s.size) { cachedBsSymbols = s; cachedBsAt = Date.now(); }
        })
        .catch(() => {}),
    );
  }
  if (tasks.length) await Promise.all(tasks);
}

async function getOkxCtVal(instId) {
  if (ctValCache.has(instId)) return ctValCache.get(instId);
  try {
    const d = await fetchJson(`${OKX_REST}/api/v5/public/instruments?instType=SWAP&instId=${encodeURIComponent(instId)}`, 6000);
    const v = Number(d?.data?.[0]?.ctVal);
    if (Number.isFinite(v) && v > 0) {
      ctValCache.set(instId, v);
      return v;
    }
  } catch { /* fallback 1 */ }
  return 1;
}

/**
 * Live multi-venue Order Flow & Heatmap Feed attached to one ChartView.
 * Emits updates via `onUpdate(reason)` throttled cleanly for canvas painting.
 */
export class OrderFlowFeed {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.active = false;
    this.symbol = '';
    this.tfSec = 3600;
    this.target = { mode: 'structural', label: 'Chart Structural', venues: {}, align: 'none', isProxy: false };
    this.enabledVenues = { binance: true, bybit: true, okx: true };
    this.basisEnabled = true;
    this.binDensity = 'auto';
    this.histDepth = 1200;
    this.sourceType = SOURCE_TYPES.UNAVAILABLE;
    this.store = new OrderFlowRingStore(this.histDepth);
    this.chartPrice = null;
    this.gen = 0;

    // Raw venue order books: { bids: Map<price, qty>, asks: Map<price, qty>, ctVal, ok, lastTs, lastUpdateId, synced }
    this.books = {};
    this.venueMeta = {
      binance: { ok: false, levels: 0, label: 'BN', error: null },
      bybit:   { ok: false, levels: 0, label: 'BY', error: null },
      okx:     { ok: false, levels: 0, label: 'OKX', error: null },
      oanda:   { ok: false, levels: 0, label: 'OANDA', error: null },
    };

    // Derived snapshot state
    this.basis = { offset: 0, ratio: 1, mode: 'none', display: '' };
    this.feedMid = null;
    this.latestBook = null;      // output of aggregateBooks
    this.columns = [];           // rolling snapshots [{ t, step, bids: Map, asks: Map, mid, maxUsd }]
    this.trades = [];            // real aggressive trade prints [{ t, chartPrice, usd, qty, isBuy, venue }]
    this.liqPrints = [];         // real forced liquidation events [{ t, chartPrice, usd, isLongLiq }]
    this.barDelta = new Map();   // candleOpenSec -> { buyVol, sellVol, delta, usd }
    this.sessionCvd = 0;

    // Derivatives / liquidation telemetry
    this.oiUsd = 0;
    this.oiByVenue = { binance: 0, bybit: 0, okx: 0 };
    this.longShare = 0.5;
    this.topLongShare = null;
    this.globalLongShare = null;
    this.fundingRate = 0;
    this.takerRatio = null;
    this.liqData = null;         // output of computeLiquidationClusters
    this.oandaBook = null;       // optional OANDA v20 orderBook/positionBook

    this.lastSnapshotAt = 0;
    this.lastUpdateAt = 0;
    this.status = 'idle';        // idle | connecting | live | structural | error
    this.wsList = [];
    this.timers = [];
    this.emitTimer = null;
    this.tradeWindow = [];
  }

  setVenueEnabled(venue, on) {
    if (this.enabledVenues[venue] === !!on) return;
    this.enabledVenues[venue] = !!on;
    if (venue === 'binance' && !on) {
      this.fundingRate = 0;
      this.topLongShare = this.globalLongShare = this.takerRatio = null;
      this.longShare = 0.5;
    }
    this.recomputeOi();
    this.feedMid = null;
    this.updateFeedMid();
    this.recomputeBook();
    this.clearHistory();
    this.scheduleEmit('venue');
  }

  recomputeOi() {
    this.oiUsd = Object.entries(this.oiByVenue)
      .reduce((sum, [venue, usd]) => sum + (this.enabledVenues[venue] ? usd : 0), 0);
    this.recomputeLiq();
  }

  setOptions({ basisEnabled, binDensity, histDepth } = {}) {
    if (typeof basisEnabled === 'boolean') this.basisEnabled = basisEnabled;
    if (binDensity) this.binDensity = binDensity;
    if (Number.isFinite(histDepth) && histDepth > 0) {
      this.histDepth = Math.max(60, Math.min(3600, Math.round(histDepth)));
      this.store.setCapacity(this.histDepth);
    }
    this.recomputeBook();
    this.scheduleEmit('opts');
  }

  // Timeframe-independent key so changing 1m <-> 5m <-> 15m NEVER discards recorded L2 depth!
  historyKey() {
    return [this.symbol, this.basisEnabled, ...Object.values(this.enabledVenues)].join('|');
  }

  clearHistory() {
    this.columns = [];
    this.store.clear();
    this.trades = [];
    this.liqPrints = [];
    this.sessionCvd = 0;
    this.barDelta.clear();
    this.tradeWindow = [];
    this.historyGeneration = (this.historyGeneration || 0) + 1;
    if (this.symbol) {
      const key = this.historyKey();
      storeCache.delete(key);
      try { if (typeof localStorage !== 'undefined') localStorage.removeItem(PERSIST_PREFIX + key); } catch { /* noop */ }
    }
    this.takeSnapshot(true);
    this.scheduleEmit('clear');
  }

  /** Strict causal slice of REAL recorded L2 snapshots <= cutoffSec (for deterministic replay). */
  getRecordedReplaySnapshots(symbol, cutoffSec, limit = 1200) {
    const key = [symbol, this.basisEnabled, ...Object.values(this.enabledVenues)].join('|');
    const cached = storeCache.get(key)?.store;
    if (cached?.length) {
      const s = cached.sliceCausal(cutoffSec, limit);
      if (s.length) return s;
    }
    const hydrated = loadPersistedStore(key, this.histDepth);
    if (hydrated.length) {
      storeCache.set(key, { savedAt: Date.now(), store: hydrated, trades: [] });
      return hydrated.sliceCausal(cutoffSec, limit);
    }
    return [];
  }

  updateChartPrice(price, bars = null, tfSec = null) {
    if (Number.isFinite(price) && price > 0) {
      this.chartPrice = price;
      if (this.feedMid > 0) {
        this.basis = this.basisEnabled
          ? computeBasis(this.chartPrice, this.feedMid, this.target.align)
          : { offset: 0, ratio: 1, mode: 'none', display: '' };
      }
    }
    if (tfSec > 0) this.tfSec = tfSec;
    if (bars && bars.length) this._lastBars = bars;
  }

  async connect(fullSymbol, tfSec = 3600, chartPrice = null, bars = null) {
    this.stop();
    const myGen = ++this.gen;
    this.active = true;
    this.symbol = fullSymbol;
    this.tfSec = tfSec || 3600;
    this.chartPrice = Number.isFinite(chartPrice) && chartPrice > 0 ? chartPrice : null;
    this._lastBars = bars || null;
    this.tradeWindow = [];
    this.columns = [];
    this.lastUpdateAt = 0;
    this.topLongShare = this.globalLongShare = this.takerRatio = null;
    this.status = 'connecting';
    this.feedMid = null;
    this.basis = { offset: 0, ratio: 1, mode: 'none', display: '' };
    this.latestBook = null;
    this.liqData = null;
    this.oandaBook = null;
    this.books = {};
    this.oiByVenue = { binance: 0, bybit: 0, okx: 0 };
    this.oiUsd = 0;
    this.longShare = 0.5;
    this.fundingRate = 0;
    this.trades = [];
    this.liqPrints = [];
    this.barDelta.clear();
    this.sessionCvd = 0;
    for (const v of Object.values(this.venueMeta)) { v.ok = false; v.levels = 0; v.error = null; }

    // Fast synchronous preliminary resolve so UI responds immediately
    this.target = resolveOrderFlowTarget(fullSymbol, cachedBfSymbols, cachedBsSymbols);
    this.scheduleEmit('connecting');

    // Load dynamic exchange catalogs once (cached 1h)
    await loadExchangeCatalogs();
    if (myGen !== this.gen || !this.active) return;

    this.target = resolveOrderFlowTarget(fullSymbol, cachedBfSymbols, cachedBsSymbols);
    if (this.target.mode === 'structural') {
      this.sourceType = SOURCE_TYPES.UNAVAILABLE;
      this.status = 'structural';
      this.scheduleEmit('structural');
      return;
    }

    // Restore rolling live L2 ring store (preserved across timeframe changes & reloads!)
    const hKey = this.historyKey();
    const cached = storeCache.get(hKey);
    if (cached?.store) {
      this.store = cached.store;
      this.store.setCapacity(this.histDepth);
      this.trades = (cached.trades || []).slice(-TRADE_CAP);
    } else {
      this.store = loadPersistedStore(hKey, this.histDepth);
      storeCache.set(hKey, { savedAt: Date.now(), store: this.store, trades: [] });
      this.trades = [];
    }
    this.columns = [];

    if (this.target.mode === 'oanda') {
      await this.pollOandaBook(myGen);
      if (myGen !== this.gen || !this.active) return;
      this.status = this.venueMeta.oanda.ok ? 'live' : 'structural';
      if (this.venueMeta.oanda.ok) {
        const t = setInterval(() => this.pollOandaBook(myGen), 20000);
        this.timers.push(t);
      }
      this.scheduleEmit('ready');
      return;
    }

    // Live crypto / metals / FX / equity perp venues
    const { binanceF, binanceS, bybitF, okxF } = this.target.venues;
    const boot = [];
    if (binanceF) boot.push(this.startBinance(myGen, binanceF, true));
    else if (binanceS) boot.push(this.startBinance(myGen, binanceS, false));
    if (bybitF) boot.push(this.startBybit(myGen, bybitF));
    if (okxF) boot.push(this.startOkx(myGen, okxF));
    if (binanceF) boot.push(this.fetchBinanceDerivatives(myGen, binanceF));
    if (binanceF) boot.push(this.fetchBinanceHistoricalDelta(myGen, binanceF));

    await Promise.allSettled(boot);
    if (myGen !== this.gen || !this.active) return;

    if (this.target.oandaInst && !Object.keys(this.getActiveBooks()).length) {
      await this.pollOandaBook(myGen);
      if (myGen !== this.gen || !this.active) return;
    }
    const anyOk = Object.keys(this.getActiveBooks()).length > 0;
    this.status = anyOk ? 'live' : 'structural';
    this.recomputeBook();
    this.takeSnapshot(true);
    this.recomputeLiq();

    // Periodic snapshots & derivatives refresh
    const snapTimer = setInterval(() => {
      if (myGen !== this.gen || !this.active) return;
      this.recomputeBook();
      this.takeSnapshot(false);
    }, DEFAULT_SNAP_MS);
    this.timers.push(snapTimer);

    if (binanceF) {
      const drvTimer = setInterval(() => {
        if (myGen !== this.gen || !this.active) return;
        this.fetchBinanceDerivatives(myGen, binanceF);
      }, 25000);
      this.timers.push(drvTimer);
    }
    this.scheduleEmit('ready');
  }

  stop() {
    this.active = false;
    this.gen++;
    // Persist rolling L2 ring store (timeframe-independent!) before closing
    if (this.symbol && this.store?.length) {
      const hKey = this.historyKey();
      storeCache.set(hKey, {
        savedAt: Date.now(),
        store: this.store,
        trades: this.trades.slice(-TRADE_CAP),
      });
      if (this.sourceType === SOURCE_TYPES.LIVE_L2) persistStore(hKey, this.store);
    }
    for (const ws of this.wsList) { try { ws.onclose = null; ws.close(); } catch { /* noop */ } }
    this.wsList = [];
    for (const t of this.timers) { clearInterval(t); clearTimeout(t); }
    this.timers = [];
    if (this.emitTimer) { clearTimeout(this.emitTimer); this.emitTimer = null; }
  }

  scheduleEmit(reason = 'tick') {
    if (!this.active || this.emitTimer) return;
    const delay = reason === 'ready' || reason === 'opts' || reason === 'clear' || reason === 'venue' ? 16 : 90;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      if (this.active) this.onUpdate?.(reason);
    }, delay);
  }

  // ---------------- Binance Futures / Spot ----------------
  async startBinance(myGen, sym, isFutures) {
    const restBase = isFutures ? BINANCEF_REST : BINANCE_REST;
    const depthPath = isFutures
      ? `/fapi/v1/depth?symbol=${encodeURIComponent(sym)}&limit=1000`
      : `/api/v3/depth?symbol=${encodeURIComponent(sym)}&limit=5000`;

    const book = { bids: new Map(), asks: new Map(), ctVal: 1, lastUpdateId: 0, ok: false };
    this.books.binance = book;

    let syncing = false;
    let pending = [];
    const invalidate = () => {
      book.ok = book.synced = this.venueMeta.binance.ok = false;
      this.venueMeta.binance.levels = 0;
      this.recomputeBook();
      this.scheduleEmit('depth');
    };
    // Buffer socket events while fetching a snapshot. A gap invalidates the
    // book immediately; applying later diffs to a disconnected book invents depth.
    const applyDiff = d => {
      if (!Number.isSafeInteger(d.U) || !Number.isSafeInteger(d.u) || d.U > d.u ||
          (isFutures && !Number.isSafeInteger(d.pu))) return false;
      if (d.u <= book.lastUpdateId) return true;
      if (isFutures && book.synced ? d.pu !== book.lastUpdateId : d.U > book.lastUpdateId + 1) return false;
      for (const [side, changes] of [[book.bids, d.b], [book.asks, d.a]]) {
        for (const [p, q] of changes || []) {
          if (+q <= 0) side.delete(+p); else side.set(+p, +q);
        }
      }
      book.lastUpdateId = d.u;
      book.synced = true;
      if (book.bids.size > 1600) trimBookSide(book.bids, true, 1000);
      if (book.asks.size > 1600) trimBookSide(book.asks, false, 1000);
      return true;
    };
    // Atomic staging fetch: keep last-good live book on screen while REST resync runs
    // so the heatmap never blinks blank every 15s. Real WS gaps still call invalidate().
    const loadSnap = async () => {
      if (syncing || myGen !== this.gen) return;
      syncing = true;
      pending = [];
      const hadLiveBook = book.ok && (book.bids.size > 0 || book.asks.size > 0);
      try {
        const d = await fetchJson(restBase + depthPath, 7000);
        if (myGen !== this.gen) return;
        if (!Number.isSafeInteger(d.lastUpdateId) || d.lastUpdateId <= 0) return invalidate();
        const prevBids = book.bids;
        const prevAsks = book.asks;
        const prevId = book.lastUpdateId;
        const prevSynced = book.synced;
        const nextBids = new Map();
        const nextAsks = new Map();
        for (const [p, q] of d.bids || []) { const fp = +p, fq = +q; if (fq > 0) nextBids.set(fp, fq); }
        for (const [p, q] of d.asks || []) { const fp = +p, fq = +q; if (fq > 0) nextAsks.set(fp, fq); }
        book.bids = nextBids;
        book.asks = nextAsks;
        book.lastUpdateId = d.lastUpdateId;
        book.synced = false;
        if (!pending.every(applyDiff)) {
          book.bids = prevBids;
          book.asks = prevAsks;
          book.lastUpdateId = prevId;
          book.synced = prevSynced;
          return invalidate();
        }
        book.ok = book.bids.size > 0 || book.asks.size > 0;
        this.venueMeta.binance.ok = book.ok;
        this.venueMeta.binance.levels = book.bids.size + book.asks.size;
        this.venueMeta.binance.error = null;
        this.updateFeedMid();
        this.recomputeBook();
        this.scheduleEmit('depth');
      } catch (e) {
        if (myGen !== this.gen) return;
        this.venueMeta.binance.error = e.message;
        if (!hadLiveBook) invalidate();
      } finally {
        syncing = false;
        pending = [];
      }
    };

    // Periodic clean resync keeps book drift-free even after network hiccups
    const resync = setInterval(() => { if (myGen === this.gen) loadSnap(); }, 25000);
    this.timers.push(resync);

    // WebSocket: depth diff + aggTrade + (futures) forced liquidations
    const ls = sym.toLowerCase();
    const streams = isFutures
      ? `${ls}@depth@500ms/${ls}@aggTrade/!forceOrder@arr`
      : `${ls}@depth@1000ms/${ls}@aggTrade`;
    const wsUrl = `${isFutures ? BINANCEF_WS : BINANCE_WS}?streams=${streams}`;

    const openWs = () => {
      if (myGen !== this.gen || !this.active) return;
      let ws;
      try { ws = new WebSocket(wsUrl); } catch { return; }
      this.wsList.push(ws);
      ws.onmessage = (ev) => {
        if (myGen !== this.gen) return;
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        const st = msg.stream || '';
        const d = msg.data || msg;
        if (st.includes('@depth')) {
          if (syncing) { pending.push(d); return; }
          if (!book.ok || !applyDiff(d)) {
            invalidate();
            void loadSnap();
            return;
          }
          this.venueMeta.binance.ok = true;
          this.venueMeta.binance.levels = book.bids.size + book.asks.size;
          this.updateFeedMid();
          this.lastUpdateAt = Date.now();
          this.scheduleEmit('depth');
        } else if (st.includes('@aggTrade')) {
          const price = +d.p;
          const qty = +d.q;
          const isBuy = !d.m; // m=true means buyer was maker => aggressive sell
          const tMs = d.T || Date.now();
          this.recordTrade(tMs, price, qty, isBuy, 'BN');
        } else if (this.enabledVenues.binance && st.includes('forceOrder') && d.o) {
          const o = d.o;
          if (String(o.s || '').toUpperCase() === sym.toUpperCase()) {
            const price = +(o.ap || o.p);
            const qty = +o.q;
            const usd = price * qty;
            if (usd > 0) {
              this.liqPrints.push({
                t: Math.floor((o.T || Date.now()) / 1000),
                chartPrice: mapPrice(price, this.basis),
                usd,
                isLongLiq: o.S === 'SELL', // forced sell = long liquidated
              });
              if (this.liqPrints.length > LIQ_PRINT_CAP) this.liqPrints.splice(0, this.liqPrints.length - LIQ_PRINT_CAP);
              this.scheduleEmit('liq');
            }
          }
        }
      };
      ws.onclose = () => {
        this.wsList = this.wsList.filter(s => s !== ws);
        if (myGen === this.gen && this.active) {
          invalidate();
          const rt = setTimeout(() => { openWs(); void loadSnap(); }, 3000);
          this.timers.push(rt);
        }
      };
      ws.onerror = () => { try { ws.close(); } catch { /* noop */ } };
    };
    openWs();
    await loadSnap();
  }

  // ---------------- Bybit Linear ----------------
  async startBybit(myGen, sym) {
    const book = { bids: new Map(), asks: new Map(), ctVal: 1, ok: false };
    this.books.bybit = book;

    const loadRest = async () => {
      try {
        const [ob, ti] = await Promise.all([
          fetchJson(`${BYBIT_REST}/v5/market/orderbook?category=linear&symbol=${encodeURIComponent(sym)}&limit=500`, 7000),
          fetchJson(`${BYBIT_REST}/v5/market/tickers?category=linear&symbol=${encodeURIComponent(sym)}`, 7000).catch(() => null),
        ]);
        if (myGen !== this.gen) return;
        if (ob?.retCode === 0 && ob.result) {
          book.bids.clear();
          book.asks.clear();
          for (const [p, q] of ob.result.b || []) { const fp = +p, fq = +q; if (fq > 0) book.bids.set(fp, fq); }
          for (const [p, q] of ob.result.a || []) { const fp = +p, fq = +q; if (fq > 0) book.asks.set(fp, fq); }
          book.ok = book.bids.size > 0 || book.asks.size > 0;
          this.venueMeta.bybit.ok = book.ok;
          this.venueMeta.bybit.levels = book.bids.size + book.asks.size;
          this.updateFeedMid();
          this.recomputeBook();
          this.scheduleEmit('depth');
        }
        const tItem = ti?.result?.list?.[0];
        if (tItem?.openInterestValue) {
          this.oiByVenue.bybit = +tItem.openInterestValue || 0;
          this.recomputeOi();
        }
      } catch (e) {
        this.venueMeta.bybit.error = e.message;
      }
    };

    await loadRest();
    if (myGen !== this.gen) return;

    const openWs = () => {
      if (myGen !== this.gen || !this.active) return;
      let ws;
      try { ws = new WebSocket(BYBIT_WS); } catch { return; }
      this.wsList.push(ws);
      let pingT = null;
      ws.onopen = () => {
        if (myGen !== this.gen) { ws.close(); return; }
        ws.send(JSON.stringify({ op: 'subscribe', args: [`orderbook.500.${sym}`, `publicTrade.${sym}`] }));
        pingT = setInterval(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ op: 'ping' })); }, 20000);
        this.timers.push(pingT);
      };
      ws.onmessage = (ev) => {
        if (myGen !== this.gen) return;
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        const topic = msg.topic || '';
        if (topic.startsWith('orderbook.') && msg.data) {
          if (msg.type === 'snapshot') {
            book.bids.clear();
            book.asks.clear();
          }
          for (const [p, q] of msg.data.b || []) {
            const fp = +p, fq = +q;
            if (fq <= 0) book.bids.delete(fp); else book.bids.set(fp, fq);
          }
          for (const [p, q] of msg.data.a || []) {
            const fp = +p, fq = +q;
            if (fq <= 0) book.asks.delete(fp); else book.asks.set(fp, fq);
          }
          this.venueMeta.bybit.ok = true;
          this.venueMeta.bybit.levels = book.bids.size + book.asks.size;
          this.updateFeedMid();
          this.lastUpdateAt = Date.now();
          this.scheduleEmit('depth');
        } else if (topic.startsWith('publicTrade.') && Array.isArray(msg.data)) {
          for (const tr of msg.data) {
            this.recordTrade(+tr.T || Date.now(), +tr.p, +tr.v, tr.S === 'Buy', 'BY');
          }
        }
      };
      ws.onclose = () => {
        if (pingT) clearInterval(pingT);
        if (myGen === this.gen && this.active) {
          const rt = setTimeout(openWs, 3500);
          this.timers.push(rt);
        }
      };
      ws.onerror = () => { try { ws.close(); } catch { /* noop */ } };
    };
    openWs();
  }

  // ---------------- OKX Perpetual Swap ----------------
  async startOkx(myGen, instId) {
    const ctVal = await getOkxCtVal(instId);
    if (myGen !== this.gen) return;
    const book = { bids: new Map(), asks: new Map(), ctVal, ok: false };
    this.books.okx = book;

    const loadRest = async () => {
      try {
        const [ob, oi] = await Promise.all([
          fetchJson(`${OKX_REST}/api/v5/market/books?instId=${encodeURIComponent(instId)}&sz=400`, 7000),
          fetchJson(`${OKX_REST}/api/v5/public/open-interest?instType=SWAP&instId=${encodeURIComponent(instId)}`, 7000).catch(() => null),
        ]);
        if (myGen !== this.gen) return;
        const row = ob?.data?.[0];
        if (row) {
          book.bids.clear();
          book.asks.clear();
          for (const lvl of row.bids || []) { const fp = +lvl[0], fq = +lvl[1]; if (fq > 0) book.bids.set(fp, fq); }
          for (const lvl of row.asks || []) { const fp = +lvl[0], fq = +lvl[1]; if (fq > 0) book.asks.set(fp, fq); }
          book.ok = book.bids.size > 0 || book.asks.size > 0;
          this.venueMeta.okx.ok = book.ok;
          this.venueMeta.okx.levels = book.bids.size + book.asks.size;
          this.updateFeedMid();
          this.recomputeBook();
          this.scheduleEmit('depth');
        }
        const oiRow = oi?.data?.[0];
        if (oiRow?.oiUsd) {
          this.oiByVenue.okx = +oiRow.oiUsd || 0;
          this.recomputeOi();
        }
      } catch (e) {
        this.venueMeta.okx.error = e.message;
      }
    };

    await loadRest();
    if (myGen !== this.gen) return;
    const poll = setInterval(() => { if (myGen === this.gen) loadRest(); }, 4500);
    this.timers.push(poll);

    const openWs = () => {
      if (myGen !== this.gen || !this.active) return;
      let ws;
      try { ws = new WebSocket(OKX_WS); } catch { return; }
      this.wsList.push(ws);
      let okxPing = null;
      ws.onopen = () => {
        if (myGen !== this.gen) { ws.close(); return; }
        ws.send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'trades', instId }] }));
        okxPing = setInterval(() => { if (ws.readyState === 1) ws.send('ping'); }, 20000);
        this.timers.push(okxPing);
      };
      ws.onmessage = (ev) => {
        if (myGen !== this.gen || ev.data === 'pong') return;
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.arg?.channel === 'trades' && Array.isArray(msg.data)) {
          for (const tr of msg.data) {
            this.recordTrade(+tr.ts || Date.now(), +tr.px, (+tr.sz) * ctVal, tr.side === 'buy', 'OKX');
          }
        }
      };
      ws.onclose = () => {
        if (okxPing) clearInterval(okxPing);
        if (myGen === this.gen && this.active) {
          const rt = setTimeout(openWs, 4000);
          this.timers.push(rt);
        }
      };
      ws.onerror = () => { try { ws.close(); } catch { /* noop */ } };
    };
    openWs();
  }

  // ---------------- Binance Derivatives / OI / L/S / Funding ----------------
  async fetchBinanceDerivatives(myGen, sym) {
    const enc = encodeURIComponent(sym);
    const [oiRes, premRes, topRes, globRes, takerRes] = await Promise.allSettled([
      fetchJson(`${BINANCEF_REST}/fapi/v1/openInterest?symbol=${enc}`, 6000),
      fetchJson(`${BINANCEF_REST}/fapi/v1/premiumIndex?symbol=${enc}`, 6000),
      fetchJson(`${BINANCEF_REST}/futures/data/topLongShortPositionRatio?symbol=${enc}&period=5m&limit=3`, 6000),
      fetchJson(`${BINANCEF_REST}/futures/data/globalLongShortAccountRatio?symbol=${enc}&period=5m&limit=3`, 6000),
      fetchJson(`${BINANCEF_REST}/futures/data/takerlongshortRatio?symbol=${enc}&period=5m&limit=3`, 6000),
    ]);
    if (myGen !== this.gen || !this.enabledVenues.binance) return;

    const mark = premRes.status === 'fulfilled' ? +premRes.value?.markPrice : 0;
    if (premRes.status === 'fulfilled' && premRes.value) {
      this.fundingRate = +premRes.value.lastFundingRate || 0;
    }
    if (oiRes.status === 'fulfilled' && oiRes.value?.openInterest) {
      const refP = mark || this.feedMid || this.chartPrice || 0;
      this.oiByVenue.binance = (+oiRes.value.openInterest || 0) * refP;
      this.recomputeOi();
    }
    if (topRes.status === 'fulfilled' && Array.isArray(topRes.value) && topRes.value.length) {
      this.topLongShare = +topRes.value.at(-1).longAccount || null;
    }
    if (globRes.status === 'fulfilled' && Array.isArray(globRes.value) && globRes.value.length) {
      this.globalLongShare = +globRes.value.at(-1).longAccount || null;
    }
    if (takerRes.status === 'fulfilled' && Array.isArray(takerRes.value) && takerRes.value.length) {
      this.takerRatio = +takerRes.value.at(-1).buySellRatio || null;
    }
    // Weight top-trader position ratio higher (actual notional exposure!) than retail account count
    if (this.topLongShare != null && this.globalLongShare != null) {
      this.longShare = this.topLongShare * 0.7 + this.globalLongShare * 0.3;
    } else {
      this.longShare = this.topLongShare ?? this.globalLongShare ?? 0.5;
    }
    this.recomputeLiq();
    this.scheduleEmit('drv');
  }

  // Real historical per-candle taker buy vs sell delta directly from Binance Futures klines (index 9!)
  async fetchBinanceHistoricalDelta(myGen, sym) {
    if (!this.enabledVenues.binance) return;
    const history = this.historyGeneration;
    const interval = klineInterval(this.tfSec);
    const end = Date.now();
    try {
      const klines = await fetchJson(`${BINANCEF_REST}/fapi/v1/klines?symbol=${encodeURIComponent(sym)}&interval=${interval}&limit=200`, 7000);
      if (myGen !== this.gen || !Array.isArray(klines)) return;
      if (!this.enabledVenues.binance || history !== this.historyGeneration) return;
      for (const [time, delta] of closedDeltas(klines, this.tfSec, end)) {
        if (!this.barDelta.has(time)) this.barDelta.set(time, { ...delta, isHist: true });
      }
      this.scheduleEmit('delta');
    } catch { /* non-fatal */ }
  }

  // Optional real OANDA v20 orderBook / positionBook via local server
  async pollOandaBook(myGen) {
    if (!this.target.oandaInst || await dataMode() !== 'server' || myGen !== this.gen) return;
    try {
      const d = await fetchJson(apiUrl(`/api/oanda/books?symbol=${encodeURIComponent(this.target.oandaInst)}`), 8000);
      if (myGen !== this.gen || !d?.orderBook?.buckets?.length) return;
      const bids = new Map();
      const asks = new Map();
      const cur = +d.orderBook.price || 0;
      for (const b of d.orderBook.buckets) {
        const p = +b.price;
        const longPct = +b.longCountPercent || 0;
        const shortPct = +b.shortCountPercent || 0;
        const totalPct = longPct + shortPct;
        if (!(p > 0) || !(totalPct > 0)) continue;
        // Scale bucket percentage into notional proxy units so the heatmap renders meaningfully
        const notional = totalPct * 1e5;
        if (p <= cur) bids.set(p, notional / Math.max(p, 1e-6));
        else asks.set(p, notional / Math.max(p, 1e-6));
      }
      this.oandaBook = d;
      this.books.oanda = { bids, asks, ctVal: 1, ok: true };
      this.venueMeta.oanda.ok = true;
      this.venueMeta.oanda.levels = bids.size + asks.size;
      if (cur > 0 && this.getActiveBooks().oanda) {
        this.feedMid = cur;
        if (this.chartPrice > 0) {
          this.basis = this.basisEnabled ? computeBasis(this.chartPrice, this.feedMid, 'add') : { offset: 0, ratio: 1, mode: 'none', display: '' };
        }
      }
      this.recomputeBook();
      this.takeSnapshot(true);
      this.scheduleEmit('depth');
    } catch { /* unconfigured OANDA is normal */ }
  }

  recordTrade(tMs, price, qty, isBuy, venue) {
    const key = { BN: 'binance', BY: 'bybit', OKX: 'okx' }[venue] || venue;
    if (this.enabledVenues[key] === false) return;
    if (!(price > 0) || !(qty > 0)) return;
    const usd = price * qty;
    const tSec = Math.floor(tMs / 1000);
    const cp = mapPrice(price, this.basis);
    this.sessionCvd += isBuy ? usd : -usd;

    // Update live candle delta bucket
    const bucket = Math.floor(tSec / Math.max(1, this.tfSec)) * Math.max(1, this.tfSec);
    const bd = this.barDelta.get(bucket) || { buyVol: 0, sellVol: 0, delta: 0, usd: 0, isHist: false };
    if (bd.isHist) { bd.isHist = false; }
    if (isBuy) { bd.buyVol += qty; bd.delta += qty; bd.usd += usd; }
    else { bd.sellVol += qty; bd.delta -= qty; bd.usd -= usd; }
    this.barDelta.set(bucket, bd);
    if (this.barDelta.size > 1500) this.barDelta.delete(this.barDelta.keys().next().value);

    // Filter dust so trade bubble buffer keeps meaningful aggressive prints
    this.tradeWindow.push(usd);
    if (this.tradeWindow.length > 200) this.tradeWindow.shift();
    const minUsd = this.tradeWindow.length >= 20 ? percentileOf(this.tradeWindow, 0.55) : 0;
    if (usd >= Math.max(minUsd, 500)) {
      this.trades.push({ t: tSec, ms: tMs, chartPrice: cp, rawPrice: price, usd, qty, isBuy, venue });
      if (this.trades.length > TRADE_CAP) this.trades.splice(0, this.trades.length - TRADE_CAP);
    }
    this.lastUpdateAt = Date.now();
    this.scheduleEmit('trade');
  }

  updateFeedMid() {
    // Prefer Binance Futures mid, fallback Bybit -> OKX
    for (const key of ['binance', 'bybit', 'okx']) {
      if (!this.enabledVenues[key]) continue;
      const b = this.books[key];
      if (!b?.ok || !b.bids.size || !b.asks.size) continue;
      let maxBid = -Infinity;
      let minAsk = Infinity;
      for (const p of b.bids.keys()) if (p > maxBid) maxBid = p;
      for (const p of b.asks.keys()) if (p < minAsk) minAsk = p;
      if (maxBid > 0 && minAsk < Infinity && minAsk >= maxBid) {
        this.feedMid = (maxBid + minAsk) / 2;
        if (this.chartPrice > 0) {
          this.basis = this.basisEnabled
            ? computeBasis(this.chartPrice, this.feedMid, this.target.align)
            : { offset: 0, ratio: 1, mode: 'none', display: '' };
        }
        return;
      }
    }
  }

  getActiveBooks() {
    const out = {};
    if (this.enabledVenues.binance && this.books.binance?.ok) out.binance = this.books.binance;
    if (this.enabledVenues.bybit && this.books.bybit?.ok) out.bybit = this.books.bybit;
    if (this.enabledVenues.okx && this.books.okx?.ok) out.okx = this.books.okx;
    if (this.books.oanda?.ok && !Object.keys(out).length && !['binance', 'bybit', 'okx'].some(key => this.books[key]?.ok)) out.oanda = this.books.oanda;
    return out;
  }

  recomputeBook() {
    const active = this.getActiveBooks();
    if (!Object.keys(active).length) {
      if (this.active && this.status === 'live') this.status = 'structural';
      this.sourceType = SOURCE_TYPES.UNAVAILABLE;
      this.latestBook = null;
      return;
    }
    const ref = this.chartPrice || this.feedMid || 100;
    const isOandaOnly = Boolean(active.oanda) && Object.keys(active).length === 1;
    this.sourceType = isOandaOnly ? SOURCE_TYPES.OANDA_BOOK : SOURCE_TYPES.LIVE_L2;
    // Estimate visible span for display/DOM summary
    let span = ref * 0.015;
    if (this._lastBars?.length >= 20) {
      const tail = this._lastBars.slice(-80);
      let lo = Infinity, hi = -Infinity;
      for (const b of tail) { if (b.low < lo) lo = b.low; if (b.high > hi) hi = b.high; }
      if (hi > lo) span = Math.max(ref * 0.004, Math.min(ref * 0.08, hi - lo));
    }
    const prec = ref < 5 ? 5 : ref < 50 ? 3 : ref < 1000 ? 2 : 1;
    const step = this.binDensity === 'tick'
      ? canonicalTickStep(ref)
      : chooseBinStep(span, prec, this.binDensity);
    this.latestBook = aggregateBooks(active, step, this.basis, this.feedMid);
    this.latestBook.sourceType = this.sourceType;
    if (this.active) this.status = 'live';
  }

  takeSnapshot(force = false) {
    const active = this.getActiveBooks();
    if (!Object.keys(active).length) return;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!force && this.store.length && nowSec - this.store.snaps[this.store.length - 1].t < 1) return;

    const isOandaOnly = Boolean(active.oanda) && Object.keys(active).length === 1;
    const srcType = isOandaOnly ? SOURCE_TYPES.OANDA_BOOK : SOURCE_TYPES.LIVE_L2;
    const ref = this.chartPrice || this.feedMid || 100;
    // Store at FINE canonical step so zooming in or changing timeframe/aggregation NEVER loses resolution!
    const fineStep = canonicalTickStep(ref);
    const fineBook = aggregateBooks(active, fineStep, this.basis, this.feedMid);
    const bidsMap = new Map();
    const asksMap = new Map();
    let maxUsd = 0;
    for (const r of fineBook.bids) {
      bidsMap.set(r.p, r.usd);
      if (r.usd > maxUsd) maxUsd = r.usd;
    }
    for (const r of fineBook.asks) {
      asksMap.set(r.p, r.usd);
      if (r.usd > maxUsd) maxUsd = r.usd;
    }

    const snap = buildCanonicalSnapshot({
      t: nowSec,
      bids: bidsMap,
      asks: asksMap,
      step: fineStep,
      mid: fineBook.mid,
      sourceType: srcType,
      quality: isOandaOnly ? 'percentage_book' : 'live_ws',
      venueCount: Object.keys(active).length,
    });
    if (snap) {
      this.store.push(snap);
      // Periodically flush compact L2 snapshot buffer for persistence across reloads
      if (srcType === SOURCE_TYPES.LIVE_L2 && this.store.length % 15 === 0) {
        persistStore(this.historyKey(), this.store);
      }
    }

    // Keep lightweight compatibility mirror for legacy readers
    this.columns.push({
      t: nowSec,
      step: fineStep,
      mid: fineBook.mid,
      bestBid: fineBook.bids[0]?.p ?? null,
      bestAsk: fineBook.asks[0]?.p ?? null,
      bids: bidsMap,
      asks: asksMap,
      maxUsd,
      sourceType: srcType,
    });
    const cap = Math.max(SNAPSHOT_CAP, this.histDepth);
    if (this.columns.length > cap) this.columns.splice(0, this.columns.length - cap);
    this.lastSnapshotAt = Date.now();
  }

  recomputeLiq() {
    if (!this._lastBars?.length || !(this.oiUsd > 0)) {
      this.liqData = null;
      return;
    }
    const ref = this.chartPrice || this.feedMid || this._lastBars.at(-1).close;
    const tail = this._lastBars.slice(-100);
    let lo = Infinity, hi = -Infinity;
    for (const b of tail) { if (b.low < lo) lo = b.low; if (b.high > hi) hi = b.high; }
    const span = Math.max(ref * 0.015, hi - lo);
    const prec = ref < 5 ? 5 : ref < 50 ? 3 : ref < 1000 ? 2 : 1;
    const step = chooseBinStep(span * 1.4, prec, this.binDensity);
    this.liqData = computeLiquidationClusters(this._lastBars, this.oiUsd, this.longShare, this.fundingRate, step, ref, this.basis);
  }

  activeVenueList() {
    const out = [];
    for (const key of ['binance', 'bybit', 'okx', 'oanda']) {
      if (key !== 'oanda' && !this.enabledVenues[key]) continue;
      if (this.venueMeta[key]?.ok) out.push(this.venueMeta[key].label);
    }
    return out;
  }
}

function trimBookSide(map, isBid, keep) {
  const keys = [...map.keys()].sort((a, b) => (isBid ? b - a : a - b));
  for (let i = keep; i < keys.length; i++) map.delete(keys[i]);
}

function percentileOf(arr, q) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
}
