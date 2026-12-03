// Exness historical tick archive catalog (https://ticks.ex2archive.com/) & symbol mapping.
// Completely public, keyless spot FX, Metals (XAUUSD back to 2015), Indices, Oil, and Crypto.

const row = (ticker, name, sector, type, precision, rank = 50, aliases = '') => ({
  full: `EXNESS:${ticker}`,
  ticker,
  name,
  exchange: 'Exness',
  type,
  sector,
  category: sector === 'Forex' ? 'forex' : sector === 'Indices' ? 'indices' : sector === 'Crypto' ? 'crypto' : 'futures',
  precision,
  rank,
  aliases,
});

export const EXNESS_CATALOG = [
  // Precious Metals
  row('XAUUSD', 'Gold / US Dollar (Spot)', 'Metals', 'Spot Metal', 3, 1000, 'gold xau spot gold xauusd oanda gold'),
  row('XAGUSD', 'Silver / US Dollar (Spot)', 'Metals', 'Spot Metal', 5, 920, 'silver xag xagusd'),
  row('XPTUSD', 'Platinum / US Dollar', 'Metals', 'Spot Metal', 3, 740, 'platinum xpt'),
  row('XPDUSD', 'Palladium / US Dollar', 'Metals', 'Spot Metal', 3, 720, 'palladium xpd'),
  row('XAUEUR', 'Gold / Euro', 'Metals', 'Spot Metal', 3, 750, 'gold eur'),
  row('XAUGBP', 'Gold / British Pound', 'Metals', 'Spot Metal', 3, 720, 'gold gbp'),
  row('XAUAUD', 'Gold / Australian Dollar', 'Metals', 'Spot Metal', 3, 710, 'gold aud'),
  row('XAUHKD', 'Gold / Hong Kong Dollar', 'Metals', 'Spot Metal', 2, 680, 'gold hkd'),

  // Major & Cross Forex
  row('EURUSD', 'EUR / USD', 'Forex', 'Forex', 5, 980, 'euro eurusd'),
  row('GBPUSD', 'GBP / USD', 'Forex', 'Forex', 5, 970, 'cable gbpusd'),
  row('USDJPY', 'USD / JPY', 'Forex', 'Forex', 3, 965, 'usdjpy yen'),
  row('USDCHF', 'USD / CHF', 'Forex', 'Forex', 5, 900, 'usdchf swissy'),
  row('AUDUSD', 'AUD / USD', 'Forex', 'Forex', 5, 915, 'audusd aussie'),
  row('USDCAD', 'USD / CAD', 'Forex', 'Forex', 5, 910, 'usdcad loonie'),
  row('NZDUSD', 'NZD / USD', 'Forex', 'Forex', 5, 895, 'nzdusd kiwi'),
  row('EURJPY', 'EUR / JPY', 'Forex', 'Forex', 3, 885),
  row('GBPJPY', 'GBP / JPY', 'Forex', 'Forex', 3, 890),
  row('EURGBP', 'EUR / GBP', 'Forex', 'Forex', 5, 880),
  row('EURAUD', 'EUR / AUD', 'Forex', 'Forex', 5, 835),
  row('EURCAD', 'EUR / CAD', 'Forex', 'Forex', 5, 830),
  row('GBPAUD', 'GBP / AUD', 'Forex', 'Forex', 5, 845),
  row('AUDJPY', 'AUD / JPY', 'Forex', 'Forex', 3, 855),
  row('CADJPY', 'CAD / JPY', 'Forex', 'Forex', 3, 825),
  row('NZDJPY', 'NZD / JPY', 'Forex', 'Forex', 3, 815),

  // Indices CFDs
  row('USTEC', 'US Tech 100 (Nasdaq)', 'Indices', 'Index CFD', 2, 960, 'nasdaq nas100 nas100usd ndx us100'),
  row('US500', 'US SPX 500', 'Indices', 'Index CFD', 2, 955, 'sp500 spx spx500 spx500usd spy'),
  row('US30', 'US Wall St 30 (Dow)', 'Indices', 'Index CFD', 2, 950, 'dow djia us30usd'),
  row('DE30', 'Germany 30 / 40 (DAX)', 'Indices', 'Index CFD', 2, 905, 'dax de40'),
  row('UK100', 'UK 100 (FTSE)', 'Indices', 'Index CFD', 2, 880, 'ftse'),
  row('JP225', 'Japan 225 (Nikkei)', 'Indices', 'Index CFD', 2, 870, 'nikkei jp225usd'),

  // Commodities
  row('USOIL', 'WTI Crude Oil', 'Commodities', 'Commodity CFD', 3, 930, 'wti crude oil wtico'),
  row('UKOIL', 'Brent Crude Oil', 'Commodities', 'Commodity CFD', 3, 905, 'brent oil bco'),

  // Crypto Spots
  row('BTCUSD', 'Bitcoin / US Dollar', 'Crypto', 'Crypto', 2, 890, 'bitcoin btc'),
  row('ETHUSD', 'Ethereum / US Dollar', 'Crypto', 'Crypto', 2, 860, 'ethereum eth'),
];

const ALIAS_TO_EXNESS = {
  GOLD: 'XAUUSD',
  SILVER: 'XAGUSD',
  PLATINUM: 'XPTUSD',
  PALLADIUM: 'XPDUSD',
  NAS100: 'USTEC',
  NAS100USD: 'USTEC',
  US100: 'USTEC',
  SPX500: 'US500',
  SPX500USD: 'US500',
  SPX: 'US500',
  US30USD: 'US30',
  DE40: 'DE30',
  DE30EUR: 'DE30',
  UK100GBP: 'UK100',
  JP225USD: 'JP225',
  WTICOUSD: 'USOIL',
  WTI: 'USOIL',
  BCOUSD: 'UKOIL',
  BRENT: 'UKOIL',
};

const byTicker = new Map(EXNESS_CATALOG.map((r) => [r.ticker, r]));

/** Converts "EXNESS:XAUUSD", "XAU_USD", "GOLD", "NAS100USD", etc. → "XAUUSD" / "USTEC". */
export function toExnessSymbol(input) {
  let raw = String(input || '').trim().toUpperCase();
  if (raw.includes(':')) raw = raw.split(':').slice(1).join(':');
  raw = raw.replace(/=X$/i, '').replace(/[\s/_-]+/g, '');
  if (!raw) return '';
  if (ALIAS_TO_EXNESS[raw]) return ALIAS_TO_EXNESS[raw];
  return raw.replace(/[^A-Z0-9]/g, '');
}

export function exnessSymbolMeta(input) {
  const ticker = toExnessSymbol(input);
  const hit = byTicker.get(ticker);
  if (hit) return hit;
  const isJpy = ticker.endsWith('JPY');
  const isMetal = /^(XAU|XAG|XPT|XPD)/.test(ticker);
  const sector = isMetal ? 'Metals' : /^[A-Z]{6}$/.test(ticker) ? 'Forex' : 'CFDs';
  return {
    full: `EXNESS:${ticker}`,
    ticker,
    name: /^[A-Z]{6}$/.test(ticker) ? `${ticker.slice(0, 3)} / ${ticker.slice(3)}` : ticker,
    exchange: 'Exness',
    type: isMetal ? 'Spot Metal' : sector === 'Forex' ? 'Forex' : 'CFD',
    sector,
    category: sector === 'Forex' ? 'forex' : 'futures',
    precision: isMetal ? 3 : sector === 'Forex' ? (isJpy ? 3 : 5) : 2,
    rank: 100,
    aliases: '',
  };
}

export function allExnessInstruments() {
  return [...EXNESS_CATALOG].sort((a, b) => b.rank - a.rank || a.ticker.localeCompare(b.ticker));
}

/** Searches built-in Exness spot gold/FX/CFDs catalog (matches XAUUSD, gold, oanda, etc.). */
export function searchExnessCatalog(query, limit = 12) {
  let raw = String(query || '').trim();
  if (!raw) return [];
  const exPrefixed = /^exness:/i.test(raw);
  if (exPrefixed) raw = raw.slice(7).trim();
  const qNorm = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const qLower = raw.toLowerCase();
  if (!qNorm && exPrefixed) return allExnessInstruments().slice(0, limit);
  if (!qNorm) return [];

  const aliasHit = ALIAS_TO_EXNESS[qNorm];
  const scored = [];
  for (const item of EXNESS_CATALOG) {
    const t = item.ticker;
    const nameL = item.name.toLowerCase();
    const aliasL = item.aliases.toLowerCase();
    const sectL = item.sector.toLowerCase();
    let score = 0;
    if ((aliasHit && item.ticker === aliasHit) || t === qNorm) score = 100;
    else if (t.startsWith(qNorm)) score = 80;
    else if (t.includes(qNorm)) score = 68;
    else if (aliasL.split(/\s+/).some((w) => w && w === qLower)) score = 84;
    else if (nameL.includes(qLower) || aliasL.includes(qLower) || sectL.includes(qLower)) score = 50;
    if (!score) continue;
    scored.push({ item, score: score + (exPrefixed ? 10 : 0) });
  }
  scored.sort((a, b) => b.score - a.score || b.item.rank - a.item.rank || a.item.ticker.localeCompare(b.item.ticker));
  return scored.slice(0, limit).map(({ item }) => ({
    full: item.full,
    ticker: item.ticker,
    name: item.name,
    exchange: 'Exness',
    type: item.type,
    category: item.category,
  }));
}
