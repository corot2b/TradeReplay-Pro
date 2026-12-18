// RSI with Smoothing
// Wickline community script by zhehinnn, shared under the MIT license.
// Discussion, updates and likes: https://github.com/keptaduona/wickline/issues/73

indicator('Relative Strength Index', { overlay: false });

// ==========================================
// 1. RSI & SMOOTHING INPUTS
// ==========================================
const rsiLength = input('RSI Length', 14, { min: 1 });
const rsiSrcName = input('Source', 'close', {
  options: ['close', 'hlc3', 'hl2', 'ohlc4', 'open', 'high', 'low']
});
const calculateDivergence = input('Calculate Divergence', false);

const maType = input('Smoothing Type', 'SMA + Bollinger Bands', {
  options: ['None', 'SMA', 'SMA + Bollinger Bands', 'EMA', 'SMMA (RMA)', 'WMA', 'VWMA']
});
const maLength = input('Smoothing Length', 34, { min: 1 });
const bbMult = input('BB StdDev', 2.0, { min: 0.001, max: 50, step: 0.5 });

// ==========================================
// 2. RESOLVE SOURCE & COMPUTE RSI
// ==========================================
function getSource(name) {
  switch (name) {
    case 'open': return open;
    case 'high': return high;
    case 'low': return low;
    case 'hl2': return hl2;
    case 'hlc3': return hlc3;
    case 'ohlc4': return ohlc4;
    case 'close':
    default: return close;
  }
}

const rsiSrc = getSource(rsiSrcName);
const rsi = ta.rsi(rsiSrc, rsiLength);

// ==========================================
// 3. SMOOTHING MA & BOLLINGER BANDS
// ==========================================
const isBB = maType === 'SMA + Bollinger Bands';
const enableMA = maType !== 'None';

let smoothingMA = new Array(n).fill(na);
if (enableMA) {
  switch (maType) {
    case 'SMA':
    case 'SMA + Bollinger Bands':
      smoothingMA = ta.sma(rsi, maLength);
      break;
    case 'EMA':
      smoothingMA = ta.ema(rsi, maLength);
      break;
    case 'SMMA (RMA)':
      smoothingMA = ta.rma(rsi, maLength);
      break;
    case 'WMA':
      smoothingMA = ta.wma(rsi, maLength);
      break;
    case 'VWMA':
      smoothingMA = ta.vwma(rsi, volume, maLength);
      break;
  }
}

const smoothingStDev = isBB ? ta.stdev(rsi, maLength) : new Array(n).fill(na);
const bbUpper = new Array(n).fill(na);
const bbLower = new Array(n).fill(na);

if (isBB) {
  for (let i = 0; i < n; i++) {
    if (smoothingMA[i] != null && smoothingStDev[i] != null) {
      bbUpper[i] = smoothingMA[i] + smoothingStDev[i] * bbMult;
      bbLower[i] = smoothingMA[i] - smoothingStDev[i] * bbMult;
    }
  }
}

// ==========================================
// 4. DIVERGENCE DETECTION (Bullish & Bearish)
// ==========================================
const lookbackRight = 5;
const lookbackLeft = 5;
const rangeUpper = 60;
const rangeLower = 5;

const bullCond = new Array(n).fill(false);
const bearCond = new Array(n).fill(false);
const bullLine = new Array(n).fill(na);
const bearLine = new Array(n).fill(na);

if (calculateDivergence) {
  const plRaw = ta.pivotlow(rsi, lookbackLeft, lookbackRight);
  const phRaw = ta.pivothigh(rsi, lookbackLeft, lookbackRight);

  let prevPlIdx = null;
  let prevPlRsi = null;
  let prevPlLow = null;

  let prevPhIdx = null;
  let prevPhRsi = null;
  let prevPhHigh = null;

  for (let i = lookbackRight; i < n; i++) {
    const pivotIdx = i - lookbackRight;

    // --- Regular Bullish Divergence ---
    const plFound = plRaw[i] != null && !Number.isNaN(plRaw[i]);
    if (plFound) {
      const rsiLBR = rsi[pivotIdx];
      const lowLBR = low[pivotIdx];

      if (prevPlIdx !== null) {
        const barsSincePrev = pivotIdx - prevPlIdx;
        const inRange = barsSincePrev >= rangeLower && barsSincePrev <= rangeUpper;
        const rsiHL = rsiLBR > prevPlRsi;
        const priceLL = lowLBR < prevPlLow;

        if (inRange && rsiHL && priceLL) {
          bullCond[pivotIdx] = true;
          const span = pivotIdx - prevPlIdx;
          for (let step = 0; step <= span; step++) {
            bullLine[prevPlIdx + step] = prevPlRsi + ((rsiLBR - prevPlRsi) * step) / span;
          }
        }
      }

      prevPlIdx = pivotIdx;
      prevPlRsi = rsiLBR;
      prevPlLow = lowLBR;
    }

    // --- Regular Bearish Divergence ---
    const phFound = phRaw[i] != null && !Number.isNaN(phRaw[i]);
    if (phFound) {
      const rsiLBR = rsi[pivotIdx];
      const highLBR = high[pivotIdx];

      if (prevPhIdx !== null) {
        const barsSincePrev = pivotIdx - prevPhIdx;
        const inRange = barsSincePrev >= rangeLower && barsSincePrev <= rangeUpper;
        const rsiLH = rsiLBR < prevPhRsi;
        const priceHH = highLBR > prevPhHigh;

        if (inRange && rsiLH && priceHH) {
          bearCond[pivotIdx] = true;
          const span = pivotIdx - prevPhIdx;
          for (let step = 0; step <= span; step++) {
            bearLine[prevPhIdx + step] = prevPhRsi + ((rsiLBR - prevPhRsi) * step) / span;
          }
        }
      }

      prevPhIdx = pivotIdx;
      prevPhRsi = rsiLBR;
      prevPhHigh = highLBR;
    }
  }
}

// ==========================================
// 5. PLOTTING & RENDERING
// ==========================================
const rsiPlot = plot(rsi, { title: 'RSI', color: '#7E57C2', width: 2 });

hline(70, { color: '#787B86' });
hline(50, { color: rgba('#787B86', 0.5) });
hline(30, { color: '#787B86' });
fill(70, 30, { color: rgba('#7E57C2', 0.1) });

// Smoothing MA & Bollinger Bands
plot(smoothingMA, { title: 'RSI-based MA', color: '#FFEB3B', width: 1 });
const uBB = plot(bbUpper, { title: 'Upper Bollinger Band', color: '#4CAF50', width: 1 });
const lBB = plot(bbLower, { title: 'Lower Bollinger Band', color: '#4CAF50', width: 1 });
fill(uBB, lBB, { color: rgba('#4CAF50', 0.1) });

// Divergence Lines & Markers
plot(bullLine, { title: 'Regular Bullish', color: '#4CAF50', width: 2 });
marker(bullCond, {
  position: 'below',
  shape: 'up',
  color: '#4CAF50',
  text: 'Bull'
});

plot(bearLine, { title: 'Regular Bearish', color: '#EF5350', width: 2 });
marker(bearCond, {
  position: 'above',
  shape: 'down',
  color: '#EF5350',
  text: 'Bear'
});
