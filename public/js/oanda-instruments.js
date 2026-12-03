// Shared OANDA v20 instrument catalog, symbol normalization, and search ranking.
// Works identically in both browser modules and Node (server.mjs / lib/history-sources.mjs).
//
// TradingView displays OANDA symbols without underscores ("OANDA:XAUUSD", "OANDA:NAS100USD"),
// whereas the OANDA v20 REST/Stream API uses underscore-separated instrument IDs ("XAU_USD",
// "NAS100_USD"). Both forms normalize cleanly here.

const row = (instrument, name, sector, type, precision, rank = 50, aliases = '') => {
  const ticker = instrument.replace(/_/g, '');
  const [baseCurrency = ticker, quoteCurrency = 'USD'] = instrument.split('_');
  return {
    full: `OANDA:${ticker}`,
    ticker,
    instrument,
    name,
    exchange: 'OANDA',
    type,
    sector,
    category: sector === 'Forex' ? 'forex' : sector === 'Indices' ? 'indices' : 'futures',
    baseCurrency,
    quoteCurrency,
    precision,
    rank,
    aliases,
  };
};

export const OANDA_CATALOG = [
  // Metals (Precious & Industrial Spot CFDs)
  row('XAU_USD', 'Gold / US Dollar', 'Metals', 'Metal CFD', 3, 1000, 'gold xau spot gold'),
  row('XAG_USD', 'Silver / US Dollar', 'Metals', 'Metal CFD', 5, 930, 'silver xag spot silver'),
  row('XPT_USD', 'Platinum / US Dollar', 'Metals', 'Metal CFD', 3, 760, 'platinum xpt'),
  row('XPD_USD', 'Palladium / US Dollar', 'Metals', 'Metal CFD', 3, 740, 'palladium xpd'),
  row('XCU_USD', 'Copper / US Dollar', 'Metals', 'Metal CFD', 4, 730, 'copper xcu'),
  row('XAU_EUR', 'Gold / Euro', 'Metals', 'Metal CFD', 3, 750, 'gold eur'),
  row('XAU_GBP', 'Gold / British Pound', 'Metals', 'Metal CFD', 3, 720, 'gold gbp'),
  row('XAU_AUD', 'Gold / Australian Dollar', 'Metals', 'Metal CFD', 3, 710, 'gold aud'),
  row('XAU_JPY', 'Gold / Japanese Yen', 'Metals', 'Metal CFD', 0, 700, 'gold jpy'),
  row('XAU_CHF', 'Gold / Swiss Franc', 'Metals', 'Metal CFD', 3, 680, 'gold chf'),
  row('XAU_XAG', 'Gold / Silver Ratio', 'Metals', 'Metal CFD', 4, 670, 'gold silver ratio'),

  // Major Forex
  row('EUR_USD', 'EUR / USD', 'Forex', 'Forex', 5, 990, 'euro fiber eurusd'),
  row('GBP_USD', 'GBP / USD', 'Forex', 'Forex', 5, 980, 'cable pound sterling gbpusd'),
  row('USD_JPY', 'USD / JPY', 'Forex', 'Forex', 3, 975, 'ninja yen usdjpy'),
  row('USD_CHF', 'USD / CHF', 'Forex', 'Forex', 5, 910, 'swissy franc usdchf'),
  row('AUD_USD', 'AUD / USD', 'Forex', 'Forex', 5, 925, 'aussie audusd'),
  row('USD_CAD', 'USD / CAD', 'Forex', 'Forex', 5, 920, 'loonie usdcad'),
  row('NZD_USD', 'NZD / USD', 'Forex', 'Forex', 5, 905, 'kiwi nzdusd'),

  // Minor / Cross Forex
  row('EUR_JPY', 'EUR / JPY', 'Forex', 'Forex', 3, 895, 'yuppy'),
  row('GBP_JPY', 'GBP / JPY', 'Forex', 'Forex', 3, 900, 'geppy dragon beast'),
  row('EUR_GBP', 'EUR / GBP', 'Forex', 'Forex', 5, 890, 'chunnel'),
  row('EUR_AUD', 'EUR / AUD', 'Forex', 'Forex', 5, 845),
  row('EUR_CAD', 'EUR / CAD', 'Forex', 'Forex', 5, 840),
  row('EUR_CHF', 'EUR / CHF', 'Forex', 'Forex', 5, 835),
  row('EUR_NZD', 'EUR / NZD', 'Forex', 'Forex', 5, 825),
  row('GBP_AUD', 'GBP / AUD', 'Forex', 'Forex', 5, 855),
  row('GBP_CAD', 'GBP / CAD', 'Forex', 'Forex', 5, 850),
  row('GBP_CHF', 'GBP / CHF', 'Forex', 'Forex', 5, 830),
  row('GBP_NZD', 'GBP / NZD', 'Forex', 'Forex', 5, 820),
  row('AUD_JPY', 'AUD / JPY', 'Forex', 'Forex', 3, 865),
  row('AUD_CAD', 'AUD / CAD', 'Forex', 'Forex', 5, 815),
  row('AUD_CHF', 'AUD / CHF', 'Forex', 'Forex', 5, 810),
  row('AUD_NZD', 'AUD / NZD', 'Forex', 'Forex', 5, 830),
  row('CAD_JPY', 'CAD / JPY', 'Forex', 'Forex', 3, 835),
  row('CAD_CHF', 'CAD / CHF', 'Forex', 'Forex', 5, 800),
  row('CHF_JPY', 'CHF / JPY', 'Forex', 'Forex', 3, 820),
  row('NZD_JPY', 'NZD / JPY', 'Forex', 'Forex', 3, 825),
  row('NZD_CAD', 'NZD / CAD', 'Forex', 'Forex', 5, 795),
  row('NZD_CHF', 'NZD / CHF', 'Forex', 'Forex', 5, 790),

  // Exotic Forex
  row('USD_MXN', 'USD / MXN', 'Forex', 'Forex', 5, 770, 'peso'),
  row('USD_ZAR', 'USD / ZAR', 'Forex', 'Forex', 5, 760, 'rand'),
  row('USD_TRY', 'USD / TRY', 'Forex', 'Forex', 5, 755, 'lira'),
  row('USD_SGD', 'USD / SGD', 'Forex', 'Forex', 5, 765),
  row('USD_HKD', 'USD / HKD', 'Forex', 'Forex', 5, 750),
  row('USD_CNH', 'USD / CNH', 'Forex', 'Forex', 5, 775, 'yuan'),
  row('USD_SEK', 'USD / SEK', 'Forex', 'Forex', 5, 740),
  row('USD_NOK', 'USD / NOK', 'Forex', 'Forex', 5, 740),
  row('USD_PLN', 'USD / PLN', 'Forex', 'Forex', 5, 730),
  row('USD_DKK', 'USD / DKK', 'Forex', 'Forex', 5, 710),
  row('USD_HUF', 'USD / HUF', 'Forex', 'Forex', 3, 700),
  row('USD_CZK', 'USD / CZK', 'Forex', 'Forex', 5, 700),
  row('EUR_TRY', 'EUR / TRY', 'Forex', 'Forex', 5, 720),
  row('EUR_SEK', 'EUR / SEK', 'Forex', 'Forex', 5, 715),
  row('EUR_NOK', 'EUR / NOK', 'Forex', 'Forex', 5, 715),
  row('EUR_PLN', 'EUR / PLN', 'Forex', 'Forex', 5, 710),
  row('EUR_ZAR', 'EUR / ZAR', 'Forex', 'Forex', 5, 705),
  row('GBP_ZAR', 'GBP / ZAR', 'Forex', 'Forex', 5, 695),

  // Stock Index CFDs
  row('NAS100_USD', 'US Nas 100', 'Indices', 'Index CFD', 2, 970, 'nasdaq ndx us100 nq nas100usd'),
  row('SPX500_USD', 'US SPX 500', 'Indices', 'Index CFD', 2, 965, 'sp500 spx es spy us500'),
  row('US30_USD', 'US Wall St 30', 'Indices', 'Index CFD', 2, 960, 'dow djia dji ym dow30'),
  row('US2000_USD', 'US Russ 2000', 'Indices', 'Index CFD', 2, 860, 'russell rty iwm'),
  row('DE30_EUR', 'Germany 30 / 40', 'Indices', 'Index CFD', 2, 920, 'dax de40 ger40'),
  row('UK100_GBP', 'UK 100', 'Indices', 'Index CFD', 2, 895, 'ftse uk100'),
  row('JP225_USD', 'Japan 225 (USD)', 'Indices', 'Index CFD', 2, 875, 'nikkei n225'),
  row('JP225Y_JPY', 'Japan 225 (JPY)', 'Indices', 'Index CFD', 1, 865, 'nikkei jpy'),
  row('FR40_EUR', 'France 40', 'Indices', 'Index CFD', 2, 845, 'cac40'),
  row('EU50_EUR', 'Europe 50', 'Indices', 'Index CFD', 2, 850, 'stoxx50 eurostoxx'),
  row('HK33_HKD', 'Hong Kong 33', 'Indices', 'Index CFD', 1, 840, 'hang seng hsi'),
  row('AU200_AUD', 'Australia 200', 'Indices', 'Index CFD', 2, 835, 'asx200'),
  row('CN50_USD', 'China A50', 'Indices', 'Index CFD', 2, 830),
  row('SG30_SGD', 'Singapore 30', 'Indices', 'Index CFD', 2, 790),
  row('ES35_EUR', 'Spain 35', 'Indices', 'Index CFD', 2, 785, 'ibex35'),
  row('NL25_EUR', 'Netherlands 25', 'Indices', 'Index CFD', 2, 780, 'aex25'),
  row('CH20_CHF', 'Switzerland 20', 'Indices', 'Index CFD', 2, 785, 'smi'),
  row('CHINAH_HKD', 'China H Shares', 'Indices', 'Index CFD', 1, 775),

  // Energy & Agricultural Commodities
  row('WTICO_USD', 'West Texas Oil', 'Commodities', 'Commodity CFD', 3, 940, 'usoil wti crude oil cl'),
  row('BCO_USD', 'Brent Crude Oil', 'Commodities', 'Commodity CFD', 3, 915, 'ukoil brent oil'),
  row('NATGAS_USD', 'Natural Gas', 'Commodities', 'Commodity CFD', 4, 870, 'ng natgas gas'),
  row('SOYBN_USD', 'Soybeans', 'Commodities', 'Commodity CFD', 3, 760),
  row('CORN_USD', 'Corn', 'Commodities', 'Commodity CFD', 3, 760),
  row('WHEAT_USD', 'Wheat', 'Commodities', 'Commodity CFD', 3, 760),
  row('SUGAR_USD', 'Sugar', 'Commodities', 'Commodity CFD', 4, 750),

  // Government Bond CFDs
  row('USB10Y_USD', 'US 10Y T-Note', 'Bonds', 'Bond CFD', 4, 830, '10y treasury zn'),
  row('USB02Y_USD', 'US 2Y T-Note', 'Bonds', 'Bond CFD', 4, 790, '2y treasury zt'),
  row('USB05Y_USD', 'US 5Y T-Note', 'Bonds', 'Bond CFD', 4, 790, '5y treasury zf'),
  row('USB30Y_USD', 'US T-Bond', 'Bonds', 'Bond CFD', 4, 810, '30y treasury zb'),
  row('DE10YB_EUR', 'Bund', 'Bonds', 'Bond CFD', 4, 815, 'bund'),
  row('UK10YB_GBP', 'UK 10Y Gilt', 'Bonds', 'Bond CFD', 4, 795, 'gilt'),
];

const SHORT_ALIAS = {
  GOLD: 'XAU_USD',
  SILVER: 'XAG_USD',
  PLATINUM: 'XPT_USD',
  PALLADIUM: 'XPD_USD',
  COPPER: 'XCU_USD',
  US100: 'NAS100_USD',
  NAS100: 'NAS100_USD',
  USTEC: 'NAS100_USD',
  NQ: 'NAS100_USD',
  US500: 'SPX500_USD',
  SPX500: 'SPX500_USD',
  SPX: 'SPX500_USD',
  US30: 'US30_USD',
  DJ30: 'US30_USD',
  DOW: 'US30_USD',
  US2000: 'US2000_USD',
  DE40: 'DE30_EUR',
  DE30: 'DE30_EUR',
  GER40: 'DE30_EUR',
  GER30: 'DE30_EUR',
  DAX: 'DE30_EUR',
  UK100: 'UK100_GBP',
  FTSE100: 'UK100_GBP',
  JP225: 'JP225_USD',
  NIKKEI: 'JP225_USD',
  USOIL: 'WTICO_USD',
  WTI: 'WTICO_USD',
  WTICOUSD: 'WTICO_USD',
  UKOIL: 'BCO_USD',
  BRENT: 'BCO_USD',
  BCOUSD: 'BCO_USD',
  NATGAS: 'NATGAS_USD',
};

const KNOWN_QUOTES = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'TRY', 'ZAR', 'MXN', 'CNH', 'SEK', 'NOK', 'PLN', 'DKK', 'HUF', 'CZK', 'XAG', 'XAU'];

const byInstrument = new Map();
const byPlain = new Map();

function indexEntry(entry) {
  byInstrument.set(entry.instrument, entry);
  byPlain.set(entry.ticker, entry);
  byPlain.set(entry.instrument, entry);
}

for (const entry of OANDA_CATALOG) indexEntry(entry);

/** Normalizes "OANDA:XAUUSD", "XAUUSD", "XAU_USD", "XAU/USD", "GOLD", etc. → "XAU_USD". */
export function toOandaInstrument(input) {
  let raw = String(input || '').trim().toUpperCase();
  if (raw.startsWith('OANDA:')) raw = raw.slice(6);
  raw = raw.replace(/=X$/i, '').replace(/[\s/]+/g, '_');
  if (!raw) return '';
  if (SHORT_ALIAS[raw]) return SHORT_ALIAS[raw];
  const plain = raw.replace(/_/g, '');
  if (SHORT_ALIAS[plain]) return SHORT_ALIAS[plain];
  const hit = byInstrument.get(raw) || byPlain.get(plain);
  if (hit) return hit.instrument;
  if (/^[A-Z0-9]+_[A-Z0-9]+$/.test(raw)) return raw;
  if (/^[A-Z]{6}$/.test(plain)) return `${plain.slice(0, 3)}_${plain.slice(3)}`;
  const quote = KNOWN_QUOTES.find((q) => plain.endsWith(q) && plain.length > q.length);
  if (quote) return `${plain.slice(0, -quote.length)}_${quote}`;
  return raw;
}

/** OANDA "XAU_USD" → TradingView-style compact ticker "XAUUSD". */
export function toTvTicker(instrument) {
  return String(instrument || '').trim().toUpperCase().replace(/^OANDA:/, '').replace(/_/g, '');
}

/** Classifies a broker instrument record from /v3/accounts/{id}/instruments into a readable sector. */
export function oandaSectorFor(apiInst) {
  const name = String(apiInst?.name || '').toUpperCase();
  const type = String(apiInst?.type || '').toUpperCase();
  if (type === 'METAL' || /^(XAU|XAG|XPT|XPD|XCU)_/.test(name)) return 'Metals';
  if (type === 'CURRENCY') return 'Forex';
  if (/^(USB\d+Y|DE10YB|UK10YB|JP\d+YB)/.test(name)) return 'Bonds';
  if (/^(WTICO|BCO|NATGAS|SOYBN|CORN|WHEAT|SUGAR)_/.test(name)) return 'Commodities';
  return 'Indices';
}

/** Returns metadata for any OANDA ticker or instrument string. */
export function oandaSymbolMeta(input) {
  const instrument = toOandaInstrument(input);
  const known = byInstrument.get(instrument) || byPlain.get(toTvTicker(input));
  if (known) return known;
  const ticker = toTvTicker(instrument);
  const [baseCurrency = ticker, quoteCurrency = 'USD'] = instrument.split('_');
  const isJpy = quoteCurrency === 'JPY';
  const sector = oandaSectorFor({ name: instrument, type: /^[A-Z]{3}_[A-Z]{3}$/.test(instrument) ? 'CURRENCY' : 'CFD' });
  return {
    full: `OANDA:${ticker}`,
    ticker,
    instrument,
    name: `${baseCurrency} / ${quoteCurrency}`,
    exchange: 'OANDA',
    type: sector === 'Forex' ? 'Forex' : `${sector.replace(/s$/, '')} CFD`,
    sector,
    category: sector === 'Forex' ? 'forex' : sector === 'Indices' ? 'indices' : 'futures',
    baseCurrency,
    quoteCurrency,
    precision: sector === 'Forex' ? (isJpy ? 3 : 5) : 2,
    rank: 100,
    aliases: '',
  };
}

/**
 * Merges live instruments returned by OANDA `/v3/accounts/{accountId}/instruments` into the
 * shared in-memory catalog and returns all known rows ordered by popularity.
 */
export function mergeOandaInstruments(apiInstruments = []) {
  for (const inst of Array.isArray(apiInstruments) ? apiInstruments : []) {
    const isCatalogRow = !!(inst?.full && inst?.instrument);
    const code = String(isCatalogRow ? inst.instrument : inst?.name || '').toUpperCase();
    if (!code || !/^[A-Z0-9_]+$/.test(code)) continue;
    const prev = byInstrument.get(code);
    const sector = prev?.sector || inst.sector || oandaSectorFor(inst);
    const type = prev?.type || inst.type || (sector === 'Forex' ? 'Forex' : `${sector.replace(/s$/, '')} CFD`);
    const ticker = toTvTicker(code);
    const [baseCurrency = ticker, quoteCurrency = 'USD'] = code.split('_');
    const precision = Number.isInteger(inst.displayPrecision)
      ? inst.displayPrecision
      : (Number.isInteger(inst.precision) ? inst.precision : (prev?.precision ?? 5));
    indexEntry({
      full: `OANDA:${ticker}`,
      ticker,
      instrument: code,
      name: prev?.name || (isCatalogRow ? inst.name : inst.displayName) || `${baseCurrency} / ${quoteCurrency}`,
      exchange: 'OANDA',
      type,
      sector,
      category: prev?.category || inst.category || (sector === 'Forex' ? 'forex' : sector === 'Indices' ? 'indices' : 'futures'),
      baseCurrency,
      quoteCurrency,
      precision,
      rank: prev?.rank ?? inst.rank ?? 300,
      aliases: prev?.aliases || inst.aliases || '',
    });
  }
  return [...byInstrument.values()].sort((a, b) => b.rank - a.rank || a.ticker.localeCompare(b.ticker));
}

export function allOandaInstruments() {
  return [...byInstrument.values()].sort((a, b) => b.rank - a.rank || a.ticker.localeCompare(b.ticker));
}

/** Searches all catalog/account OANDA instruments by ticker, pair name, sector, or alias. */
export function searchOandaCatalog(query, limit = 16) {
  let raw = String(query || '').trim();
  if (!raw) return [];
  const oandaPrefixed = /^oanda:/i.test(raw);
  if (oandaPrefixed) raw = raw.slice(6).trim();
  const qNorm = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const qLower = raw.toLowerCase();
  const aliasTarget = SHORT_ALIAS[qNorm] || null;
  if (!qNorm && oandaPrefixed) return allOandaInstruments().slice(0, limit);
  if (!qNorm) return [];

  const scored = [];
  for (const item of byInstrument.values()) {
    const t = item.ticker;
    const nameL = item.name.toLowerCase();
    const sectL = item.sector.toLowerCase();
    const aliasL = item.aliases.toLowerCase();
    let score = 0;
    if (aliasTarget && item.instrument === aliasTarget) score = 100;
    else if (t === qNorm) score = 100;
    else if (item.baseCurrency === qNorm) score = 92;
    else if (t.startsWith(qNorm)) score = 80;
    else if (t.includes(qNorm)) score = 68;
    else if (nameL.startsWith(qLower)) score = 62;
    else if (aliasL.split(/\s+/).some((w) => w && w === qLower)) score = 86;
    else if (nameL.includes(qLower) || aliasL.includes(qLower) || sectL.includes(qLower)) score = 48;
    if (!score) continue;
    scored.push({ item, score: score + (oandaPrefixed ? 10 : 0) });
  }
  scored.sort((a, b) => b.score - a.score || b.item.rank - a.item.rank || a.item.ticker.localeCompare(b.item.ticker));
  return scored.slice(0, limit).map(({ item }) => ({
    full: item.full,
    ticker: item.ticker,
    name: item.name,
    exchange: 'OANDA',
    type: item.type,
    category: item.category,
  }));
}
