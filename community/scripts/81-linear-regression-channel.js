// Linear Regression Channel
// Wickline community script by mcconkiee, shared under the MIT license.
// Discussion, updates and likes: https://github.com/keptaduona/wickline/issues/81

indicator('Linear Regression Channel', { overlay: true });

const barsBack = input('Bars back', 100, { min: 2 });
const mult     = input('Deviation multiplier', 2, { min: 0, step: 0.1 });
const srcName  = input('Source', 'close', { options: ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'] });
const src = { close, open, high, low, hl2, hlc3, ohlc4 }[srcName];

// Fit a least-squares line to the last `len` bars (x = 0 oldest .. len-1 newest)
const len = Math.min(barsBack, n);
const start = n - len;

let sx = 0, sy = 0, sxy = 0, sxx = 0;
for (let k = 0; k < len; k++) {
  const y = src[start + k];
  sx += k; sy += y; sxy += k * y; sxx += k * k;
}
const den = len * sxx - sx * sx;
const slope = den === 0 ? 0 : (len * sxy - sx * sy) / den;
const intercept = (sy - slope * sx) / len;

// Standard deviation of price around the regression line
let ss = 0;
for (let k = 0; k < len; k++) {
  const r = src[start + k] - (intercept + slope * k);
  ss += r * r;
}
const dev = Math.sqrt(ss / len) * mult;

const mid = new Array(n).fill(na);
const up  = new Array(n).fill(na);
const lo  = new Array(n).fill(na);
for (let k = 0; k < len; k++) {
  const v = intercept + slope * k;
  mid[start + k] = v;
  up[start + k]  = v + dev;
  lo[start + k]  = v - dev;
}

const pu = plot(up,  { title: 'Upper',  color: '#F23645', width: 1 });
const pm = plot(mid, { title: 'Base',   color: '#787B86', width: 1 });
const pl = plot(lo,  { title: 'Lower',  color: '#089981', width: 1 });
fill(pu, pl, { color: rgba('#4FA3F7', 0.08) });
