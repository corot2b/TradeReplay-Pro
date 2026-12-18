// Quad Stochastic
// Wickline community script by opsec-ai, shared under the MIT license.
// Discussion, updates and likes: https://github.com/keptaduona/wickline/issues/85

// Quad Stochastic %D
// Wickline community script by opsec-ai, shared under the MIT license.
//
// Combines 4 Stochastic %D lines with lookback periods: 9, 20, 40, 60
// Uses StochasticFull (KPeriod, DPeriod=3, slowing_period=3, Simple smoothing)
// Place in a separate pane to overlay with volume
indicator('Quad Stochastic %D', { overlay: false, precision: 1 });

const overBought = input('Overbought', 80);
const overSold = input('Oversold', 20);
const slowingPeriod = input('Slowing Period', 3, { min: 1 });
const dPeriod = input('%D Period', 3, { min: 1 });

// StochasticFull in ThinkScript: StochasticFull(KPeriod, DPeriod, slowing_period, Simple)
// %K = SMA(stoch(KPeriod), slowingPeriod)
// %D = SMA(%K, dPeriod)

const lengths = [9, 20, 40, 60];
const colors = ['#FFFFFF', '#AAAAFF', '#8888FF', '#6666FF'];
const titles = ['%D (9)', '%D (20)', '%D (40)', '%D (60)'];

for (let i = 0; i < lengths.length; i++) {
  const kRaw = ta.stoch(close, high, low, lengths[i]);
  const kSlow = ta.sma(kRaw, slowingPeriod);
  const d = ta.sma(kSlow, dPeriod);
  plot(d, { title: titles[i], color: colors[i], lineWidth: 2 });
}

// Reference lines
hline(50, { title: 'Midline', color: '#808080', lineWidth: 1, lineStyle: 'dashed' });
hline(overBought, { title: 'Overbought', color: '#FF0000', lineWidth: 1, lineStyle: 'dashed' });
hline(overSold, { title: 'Oversold', color: '#00FF00', lineWidth: 1, lineStyle: 'dashed' });
