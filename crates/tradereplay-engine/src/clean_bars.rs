use crate::types::Bar;

fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    v.min(hi).max(lo)
}

pub fn clean_spikes(bars: &[Bar], k: usize, min_tol: f64, vol_mult: f64, skip_last: usize) -> Vec<Bar> {
    let n = bars.len();
    if n < 2 * k + 1 {
        return bars.to_vec();
    }
    let rel: Vec<f64> = bars
        .iter()
        .map(|b| if b.close > 0.0 { (b.close - b.open).abs() / b.close } else { 0.0 })
        .collect();
    let mut out = bars.to_vec();
    let limit = n.saturating_sub(skip_last);
    for i in 0..limit {
        let a = i.saturating_sub(k);
        let z = (i + k).min(n - 1);
        let mut bodies = Vec::with_capacity(2 * k * 2);
        let mut ranges = Vec::with_capacity(2 * k);
        for j in a..=z {
            if j == i {
                continue;
            }
            bodies.push(bars[j].open);
            bodies.push(bars[j].close);
            ranges.push(rel[j]);
        }
        if bodies.is_empty() {
            continue;
        }
        bodies.sort_by(|x, y| x.total_cmp(y));
        let trim = if bodies.len() >= 12 { 2 } else { 0 };
        let lo = bodies[trim];
        let hi = bodies[bodies.len() - 1 - trim];
        ranges.sort_by(|x, y| x.total_cmp(y));
        let med = ranges[ranges.len() >> 1];
        let tol = min_tol.max(med * vol_mult);

        let b = &mut out[i];
        let max_ok = hi * (1.0 + tol);
        let min_ok = lo * (1.0 - tol);
        if b.open > max_ok || b.open < min_ok {
            b.open = clamp(b.open, lo, hi);
        }
        if b.close > max_ok || b.close < min_ok {
            b.close = clamp(b.close, lo, hi);
        }
        let top = b.open.max(b.close);
        let bot = b.open.min(b.close);
        if b.high > top.max(hi) * (1.0 + tol) {
            b.high = top.max(hi);
        }
        if b.low < bot.min(lo) * (1.0 - tol) {
            b.low = bot.min(lo);
        }
        b.high = b.high.max(top);
        b.low = b.low.min(bot);
    }
    out
}

pub fn clean_spikes_default(bars: &[Bar]) -> Vec<Bar> {
    clean_spikes(bars, 5, 0.02, 6.0, 2)
}

pub fn fix_fx_daily_closes(bars: &mut [Bar]) {
    if bars.len() < 3 {
        return;
    }
    let done_len = bars.len() - 1;
    let flat = bars[..done_len]
        .iter()
        .filter(|b| b.high > b.low && (b.close - b.open).abs() < 0.05 * (b.high - b.low))
        .count();
    if (flat as f64) < (done_len as f64) * 0.4 {
        return;
    }
    for i in 0..done_len {
        let next_open = bars[i + 1].open;
        let b = &mut bars[i];
        b.close = next_open;
        b.high = b.high.max(b.close);
        b.low = b.low.min(b.close);
    }
}

pub fn fix_fx_intraday_bars(bars: &mut [Bar], max_gap: i64) {
    for i in 1..bars.len() {
        let prev_close = bars[i - 1].close;
        let prev_time = bars[i - 1].time;
        let b = &mut bars[i];
        if (b.high - b.low).abs() > f64::EPSILON || b.time - prev_time > max_gap {
            continue;
        }
        b.open = prev_close;
        b.high = b.high.max(b.open);
        b.low = b.low.min(b.open);
    }
}
