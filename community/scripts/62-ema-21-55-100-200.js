// 均线组 (EMA 21/55/100/200)
// Wickline community script by gpu7825-arch, shared under the MIT license.
// Discussion, updates and likes: https://github.com/keptaduona/wickline/issues/62

indicator('均线组 (EMA)', { overlay: true });

const len1 = input('EMA 1 长度', 21,  { min: 1 });
const len2 = input('EMA 2 长度', 55,  { min: 1 });
const len3 = input('EMA 3 长度', 100, { min: 1 });
const len4 = input('EMA 4 长度', 200, { min: 1 });

plot(ta.ema(close, len1), { title: 'EMA 1', color: '#2979ff', linewidth: 1.5 });
plot(ta.ema(close, len2), { title: 'EMA 2', color: '#00bcd4', linewidth: 1.5 });
plot(ta.ema(close, len3), { title: 'EMA 3', color: '#ff9800', linewidth: 1.8 });
plot(ta.ema(close, len4), { title: 'EMA 4', color: '#ff5252', linewidth: 2.2 });
