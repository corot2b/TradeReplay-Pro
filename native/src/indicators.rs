//! Pure-Rust technical indicators computed strictly over revealed bars (no lookahead).

use tradereplay_engine::types::Bar;

pub fn sma(values: &[f64], period: usize) -> Vec<Option<f64>> {
    let n = values.len();
    let p = period.max(1);
    let mut out = vec![None; n];
    if n < p {
        return out;
    }
    let mut sum = 0.0;
    for i in 0..n {
        sum += values[i];
        if i >= p {
            sum -= values[i - p];
        }
        if i + 1 >= p {
            out[i] = Some(sum / p as f64);
        }
    }
    out
}

pub fn ema(values: &[f64], period: usize) -> Vec<Option<f64>> {
    let n = values.len();
    let p = period.max(1);
    let mut out = vec![None; n];
    if n < p {
        return out;
    }
    let k = 2.0 / (p as f64 + 1.0);
    let seed: f64 = values[..p].iter().sum::<f64>() / p as f64;
    out[p - 1] = Some(seed);
    let mut prev = seed;
    for i in p..n {
        let cur = (values[i] - prev) * k + prev;
        out[i] = Some(cur);
        prev = cur;
    }
    out
}

pub struct Bollinger {
    pub upper: Vec<Option<f64>>,
    pub mid: Vec<Option<f64>>,
    pub lower: Vec<Option<f64>>,
}

pub fn bollinger(values: &[f64], period: usize, mult: f64) -> Bollinger {
    let n = values.len();
    let p = period.max(1);
    let mid = sma(values, p);
    let mut upper = vec![None; n];
    let mut lower = vec![None; n];
    if n >= p {
        for i in (p - 1)..n {
            if let Some(m) = mid[i] {
                let var = values[(i + 1 - p)..=i]
                    .iter()
                    .map(|x| (x - m) * (x - m))
                    .sum::<f64>()
                    / p as f64;
                let sd = var.sqrt();
                upper[i] = Some(m + mult * sd);
                lower[i] = Some(m - mult * sd);
            }
        }
    }
    Bollinger { upper, mid, lower }
}

/// Session VWAP (resets at UTC midnight for intraday bars; rolling across whole range on >= 1d).
pub fn vwap(bars: &[Bar], interval_sec: i64) -> Vec<Option<f64>> {
    let mut out = vec![None; bars.len()];
    let mut cum_pv = 0.0;
    let mut cum_v = 0.0;
    let mut prev_day: i64 = i64::MIN;
    let reset_daily = interval_sec < 86_400;

    for (i, b) in bars.iter().enumerate() {
        let day = b.time.div_euclid(86_400);
        if reset_daily && day != prev_day {
            cum_pv = 0.0;
            cum_v = 0.0;
            prev_day = day;
        }
        let typical = (b.high + b.low + b.close) / 3.0;
        let v = b.volume.max(0.0);
        cum_pv += typical * v;
        cum_v += v;
        if cum_v > 0.0 {
            out[i] = Some(cum_pv / cum_v);
        }
    }
    out
}

/// Wilder's Relative Strength Index (0..=100).
pub fn rsi(values: &[f64], period: usize) -> Vec<Option<f64>> {
    let n = values.len();
    let p = period.max(1);
    let mut out = vec![None; n];
    if n <= p {
        return out;
    }
    let mut avg_gain = 0.0;
    let mut avg_loss = 0.0;
    for i in 1..=p {
        let d = values[i] - values[i - 1];
        if d > 0.0 {
            avg_gain += d;
        } else {
            avg_loss -= d;
        }
    }
    avg_gain /= p as f64;
    avg_loss /= p as f64;
    out[p] = Some(calc_rsi(avg_gain, avg_loss));

    for i in (p + 1)..n {
        let d = values[i] - values[i - 1];
        let g = if d > 0.0 { d } else { 0.0 };
        let l = if d < 0.0 { -d } else { 0.0 };
        avg_gain = (avg_gain * (p as f64 - 1.0) + g) / p as f64;
        avg_loss = (avg_loss * (p as f64 - 1.0) + l) / p as f64;
        out[i] = Some(calc_rsi(avg_gain, avg_loss));
    }
    out
}

fn calc_rsi(avg_gain: f64, avg_loss: f64) -> f64 {
    if avg_loss <= 1e-12 {
        if avg_gain <= 1e-12 {
            50.0
        } else {
            100.0
        }
    } else {
        let rs = avg_gain / avg_loss;
        100.0 - (100.0 / (1.0 + rs))
    }
}

pub struct Macd {
    pub line: Vec<Option<f64>>,
    pub signal: Vec<Option<f64>>,
    pub hist: Vec<Option<f64>>,
}

pub fn macd(values: &[f64], fast: usize, slow: usize, sig: usize) -> Macd {
    let n = values.len();
    let ef = ema(values, fast);
    let es = ema(values, slow);
    let mut line = vec![None; n];
    let mut compact = Vec::new();
    let mut compact_idx = Vec::new();

    for i in 0..n {
        if let (Some(a), Some(b)) = (ef[i], es[i]) {
            let v = a - b;
            line[i] = Some(v);
            compact.push(v);
            compact_idx.push(i);
        }
    }
    let sig_compact = ema(&compact, sig);
    let mut signal = vec![None; n];
    let mut hist = vec![None; n];
    for (k, &orig_i) in compact_idx.iter().enumerate() {
        if let (Some(l), Some(s)) = (line[orig_i], sig_compact[k]) {
            signal[orig_i] = Some(s);
            hist[orig_i] = Some(l - s);
        }
    }
    Macd { line, signal, hist }
}

/// Average True Range (Wilder's) for quick stop-loss suggestion.
pub fn last_atr(bars: &[Bar], period: usize) -> Option<f64> {
    let p = period.max(1);
    if bars.len() <= p {
        return None;
    }
    let mut sum = 0.0;
    let start = bars.len() - p;
    for i in start..bars.len() {
        let b = &bars[i];
        let prev_c = bars[i - 1].close;
        let tr = (b.high - b.low)
            .max((b.high - prev_c).abs())
            .max((b.low - prev_c).abs());
        sum += tr;
    }
    Some(sum / p as f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sma_and_ema_basic_accuracy() {
        let vals = vec![1.0, 2.0, 3.0, 4.0, 5.0];
        let s = sma(&vals, 3);
        assert_eq!(s[0], None);
        assert_eq!(s[1], None);
        assert!((s[2].unwrap() - 2.0).abs() < 1e-9);
        assert!((s[4].unwrap() - 4.0).abs() < 1e-9);

        let e = ema(&vals, 3);
        assert!((e[2].unwrap() - 2.0).abs() < 1e-9);
        assert!((e[3].unwrap() - 3.0).abs() < 1e-9);
        assert!((e[4].unwrap() - 4.0).abs() < 1e-9);
    }

    #[test]
    fn rsi_handles_uptrend_and_flat() {
        let up: Vec<f64> = (0..30).map(|i| 100.0 + i as f64).collect();
        let r_up = rsi(&up, 14);
        assert_eq!(r_up.last().copied().flatten(), Some(100.0));

        let flat = vec![50.0; 30];
        let r_flat = rsi(&flat, 14);
        assert_eq!(r_flat.last().copied().flatten(), Some(50.0));
    }

    #[test]
    fn bollinger_brackets_mid() {
        let vals = vec![10.0, 12.0, 11.0, 13.0, 12.0, 14.0];
        let bb = bollinger(&vals, 3, 2.0);
        for i in 2..vals.len() {
            assert!(bb.upper[i].unwrap() > bb.mid[i].unwrap());
            assert!(bb.lower[i].unwrap() < bb.mid[i].unwrap());
        }
    }

    #[test]
    fn vwap_resets_each_utc_day_intraday() {
        let bars = vec![
            Bar { time: 0, utc_time: None, open: 100.0, high: 100.0, low: 100.0, close: 100.0, volume: 10.0 },
            Bar { time: 86_400, utc_time: None, open: 200.0, high: 200.0, low: 200.0, close: 200.0, volume: 10.0 },
        ];
        let v = vwap(&bars, 3600);
        assert!((v[0].unwrap() - 100.0).abs() < 1e-9);
        assert!((v[1].unwrap() - 200.0).abs() < 1e-9);
    }

    #[test]
    fn macd_outputs_after_slow_plus_signal() {
        let vals: Vec<f64> = (0..60).map(|i| 100.0 + (i as f64 * 0.25).sin() * 5.0).collect();
        let m = macd(&vals, 12, 26, 9);
        assert!(m.line[25].is_some());
        assert!(m.signal[33].is_some());
        assert!(m.hist[33].is_some());
    }
}
