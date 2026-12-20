//! Interactive candlestick chart: pan (both axes), pinch/wheel zoom,
//! crosshair, volume, overlay indicators (EMA/SMA/BB/VWAP), sub-panes (RSI/MACD),
//! live trading lines (Entry/SL/TP/Orders), closed trade markers, interactive
//! drawing tools (Line/H-Line/Box/Fib/Long RR/Short RR) and replay cut-off.

use eframe::egui::{
    self, pos2, vec2, Align2, Color32, FontId, Pos2, Rect, Response, Sense, Stroke,
};
use tradereplay_engine::paper::{Order, Position};
use tradereplay_engine::types::Bar;

use crate::data::DataSource;
use crate::indicators;
use crate::model::{Anchor, DrawTool, Drawing, IndicatorConfig};
use crate::theme::{self, Palette, ACCENT, ACCENT_HI, BB_COL, DOWN, EMA_FAST, EMA_MID, EMA_SLOW, MACD_LINE, MACD_SIG, RSI_COL, SMA_COL, UP, VWAP_COL, WARN};

const MIN_VIS: f32 = 12.0;
const MAX_VIS: f32 = 600.0;

#[derive(Clone)]
pub struct View {
    pub visible: f32,
    pub offset: f32,
    pub price_center: Option<f64>,
    pub price_zoom: f32,
}

impl Default for View {
    fn default() -> Self {
        Self {
            visible: 100.0,
            offset: 2.0,
            price_center: None,
            price_zoom: 1.0,
        }
    }
}

#[derive(Clone)]
pub struct Replay {
    pub enabled: bool,
    pub cursor: usize,
    pub playing: bool,
    pub speed: f32,
    pub accum: f64,
}

impl Default for Replay {
    fn default() -> Self {
        Self {
            enabled: false,
            cursor: 0,
            playing: false,
            speed: 60.0,
            accum: 0.0,
        }
    }
}

#[derive(Clone)]
pub struct ChartTradeOverlay<'a> {
    pub position: Option<&'a Position>,
    pub orders: &'a [Order],
    pub trades: &'a [tradereplay_engine::paper::ClosedTrade],
    pub symbol: &'a str,
}

pub struct Chart {
    pub bars: Vec<Bar>,
    pub view: View,
    pub replay: Replay,
    pub interval_sec: i64,
    pub source: DataSource,
    pub loading: bool,
    pub error: Option<String>,
    pub hover_idx: Option<usize>,
    pub tool: DrawTool,
    pub pending_anchor: Option<Anchor>,
    last_lo: f64,
    last_hi: f64,
    pinch_cooldown: u8,
}

impl Default for Chart {
    fn default() -> Self {
        Self {
            bars: Vec::new(),
            view: View::default(),
            replay: Replay::default(),
            interval_sec: 3600,
            source: DataSource::Demo,
            loading: true,
            error: None,
            hover_idx: None,
            tool: DrawTool::Cursor,
            pending_anchor: None,
            last_lo: 0.0,
            last_hi: 1.0,
            pinch_cooldown: 0,
        }
    }
}

fn idx_to_time(bars: &[Bar], interval_sec: i64, idx: f32) -> f64 {
    let n = bars.len();
    let step = interval_sec.max(1) as f64;
    let idx64 = idx as f64;
    if idx64 <= 0.0 {
        return bars[0].time as f64 + idx64 * step;
    }
    let last_idx = (n - 1) as f64;
    if idx64 >= last_idx {
        return bars[n - 1].time as f64 + (idx64 - last_idx) * step;
    }
    let i = (idx64.floor() as usize).min(n - 2);
    let t0 = bars[i].time as f64;
    let t1 = bars[i + 1].time as f64;
    t0 + (idx64 - i as f64) * (t1 - t0)
}

fn time_to_idx(bars: &[Bar], interval_sec: i64, t: f64) -> f32 {
    let n = bars.len();
    let step = interval_sec.max(1) as f64;
    let first = bars[0].time as f64;
    let last = bars[n - 1].time as f64;
    if t <= first {
        return ((t - first) / step) as f32;
    }
    if t >= last {
        return ((n - 1) as f64 + (t - last) / step) as f32;
    }
    let pos = bars.partition_point(|b| (b.time as f64) < t);
    if pos == 0 {
        return 0.0;
    }
    if pos >= n {
        return (n - 1) as f32;
    }
    if (bars[pos].time as f64 - t).abs() < 1e-6 {
        return pos as f32;
    }
    let t0 = bars[pos - 1].time as f64;
    let t1 = bars[pos].time as f64;
    let span = (t1 - t0).max(1.0);
    ((pos - 1) as f64 + (t - t0) / span) as f32
}

impl Chart {
    pub fn set_bars(&mut self, bars: Vec<Bar>, source: DataSource, interval_sec: i64, target_replay_time: Option<i64>) {
        let keep_replay = self.replay.enabled || target_replay_time.is_some();
        let new_sec = interval_sec.max(1);
        let prev_vis = self.view.visible;
        let prev_range = if !self.bars.is_empty() {
            let old_end = self.end();
            let right = old_end - self.view.offset;
            let left = right - prev_vis;
            Some((
                idx_to_time(&self.bars, self.interval_sec, left),
                idx_to_time(&self.bars, self.interval_sec, right),
            ))
        } else {
            None
        };
        let prev_cursor_end = target_replay_time.or_else(|| {
            if self.replay.enabled {
                self.bars.get(self.replay.cursor).map(|b| b.time + self.interval_sec.max(1))
            } else {
                None
            }
        });

        self.bars = bars;
        self.interval_sec = new_sec;
        self.source = source;
        self.view.price_center = None;
        self.view.price_zoom = 1.0;
        let len = self.bars.len();
        self.replay.cursor = len.saturating_sub(1);
        if keep_replay && len > 20 {
            if let Some(target_end) = prev_cursor_end {
                let pos = self.bars.partition_point(|b| b.time + new_sec <= target_end);
                self.replay.cursor = if pos > 0 { (pos - 1).min(len - 1) } else { (len * 2 / 3).min(len - 1) };
            } else {
                self.replay.cursor = len * 2 / 3;
            }
            self.replay.enabled = true;
        } else {
            self.replay.enabled = false;
        }

        let new_end = self.end();
        let mut restored = false;
        if target_replay_time.is_none() {
            if let (Some((vis_from, vis_to)), Some(first_b), Some(last_b)) =
                (prev_range, self.bars.first(), self.bars.last())
            {
                let data_from = first_b.time as f64;
                let data_to = (last_b.time + new_sec) as f64;
                if vis_to >= data_from && vis_from <= data_to {
                    let left_i = time_to_idx(&self.bars, new_sec, vis_from);
                    let right_i = time_to_idx(&self.bars, new_sec, vis_to);
                    self.view.visible = (right_i - left_i).clamp(16.0, 260.0);
                    self.view.offset = new_end - right_i;
                    self.clamp_offset();
                    restored = true;
                }
            }
        }
        if !restored {
            self.view.offset = -3.0;
        }
        self.replay.playing = false;
        self.replay.accum = 0.0;
        self.pending_anchor = None;
    }

    pub fn prepend_bars(&mut self, mut older: Vec<Bar>) -> usize {
        if older.is_empty() {
            return 0;
        }
        let earliest = self.bars.first().map(|b| b.time).unwrap_or(i64::MAX);
        older.retain(|b| b.time < earliest);
        older.sort_by_key(|b| b.time);
        older.dedup_by_key(|b| b.time);
        let added = older.len();
        if added == 0 {
            return 0;
        }
        older.append(&mut self.bars);
        self.bars = older;
        if self.replay.enabled {
            self.replay.cursor = (self.replay.cursor + added).min(self.bars.len().saturating_sub(1));
        }
        added
    }

    pub fn revealed_len(&self) -> usize {
        let len = self.bars.len();
        if len == 0 {
            return 0;
        }
        if self.replay.enabled {
            (self.replay.cursor + 1).min(len)
        } else {
            len
        }
    }

    pub fn current_bar(&self) -> Option<&Bar> {
        let n = self.revealed_len();
        if n == 0 {
            None
        } else {
            self.bars.get(n - 1)
        }
    }

    pub fn end(&self) -> f32 {
        self.revealed_len() as f32
    }

    fn clamp_offset(&mut self) {
        let n = self.end();
        let vis = self.view.visible;
        let min = -vis * 0.35;
        let max = (n - vis * 0.25).max(min);
        self.view.offset = self.view.offset.clamp(min, max);
    }

    /// Advances replay clock and returns every newly revealed bar so execution evaluates each one.
    pub fn advance_replay(&mut self, dt: f32) -> Vec<Bar> {
        let mut revealed = Vec::new();
        if !self.replay.enabled || !self.replay.playing {
            return revealed;
        }
        let len = self.bars.len();
        if len == 0 {
            return revealed;
        }
        let per = (self.interval_sec as f64 / self.replay.speed.max(1.0) as f64).max(0.03);
        self.replay.accum += dt as f64;
        while self.replay.accum >= per {
            self.replay.accum -= per;
            if self.replay.cursor + 1 < len {
                self.replay.cursor += 1;
                revealed.push(self.bars[self.replay.cursor].clone());
            } else {
                self.replay.playing = false;
                self.replay.accum = 0.0;
                break;
            }
        }
        revealed
    }

    pub fn toggle_replay(&mut self) {
        self.replay.enabled = !self.replay.enabled;
        let len = self.bars.len();
        if self.replay.enabled {
            if len > 0 && self.replay.cursor + 1 >= len {
                self.replay.cursor = (len * 2 / 3).max(1).min(len - 1);
            }
            self.view.offset = -3.0;
        } else {
            self.replay.playing = false;
            self.replay.accum = 0.0;
            self.view.offset = -3.0;
        }
    }

    /// Steps replay forward or back and returns the newly revealed bar when stepping forward.
    pub fn step(&mut self, forward: bool) -> Option<Bar> {
        if !self.replay.enabled {
            self.toggle_replay();
        }
        self.replay.playing = false;
        let len = self.bars.len();
        if len == 0 {
            return None;
        }
        if forward {
            if self.replay.cursor + 1 < len {
                self.replay.cursor += 1;
                return Some(self.bars[self.replay.cursor].clone());
            }
            None
        } else {
            self.replay.cursor = self.replay.cursor.saturating_sub(1);
            None
        }
    }

    pub fn reset_view(&mut self) {
        self.view = View::default();
    }

    /// Paint chart. Returns `Some(new_drawing)` if the user completed a drawing this frame.
    #[allow(clippy::too_many_arguments)]
    pub fn show(
        &mut self,
        ui: &mut egui::Ui,
        pal: Palette,
        ind: &IndicatorConfig,
        trade_ov: &ChartTradeOverlay<'_>,
        drawings: &[Drawing],
        next_draw_id: u64,
    ) -> Option<Drawing> {
        let (resp, painter) = ui.allocate_painter(ui.available_size(), Sense::click_and_drag());
        let rect = resp.rect;
        painter.rect_filled(rect, 0.0, pal.bg);
        if rect.width() < 120.0 || rect.height() < 160.0 {
            return None;
        }

        let axis_w = if rect.width() > 430.0 { 68.0 } else { 58.0 };
        let time_h = 20.0;
        let plot = Rect::from_min_max(
            pos2(rect.left(), rect.top()),
            pos2(rect.right() - axis_w, rect.bottom() - time_h),
        );
        let axis = Rect::from_min_max(pos2(plot.right(), rect.top()), pos2(rect.right(), plot.bottom()));
        let taxis = Rect::from_min_max(
            pos2(plot.left(), plot.bottom()),
            pos2(plot.right(), rect.bottom()),
        );

        let sub_count = (ind.rsi_on as usize) + (ind.macd_on as usize);
        let sub_h = if sub_count > 0 {
            (plot.height() * 0.16).clamp(48.0, 96.0)
        } else {
            0.0
        };
        let main_h = (plot.height() - sub_h * sub_count as f32).max(90.0);
        let vol_h = if ind.volume_on {
            (main_h * 0.15).clamp(24.0, 68.0)
        } else {
            0.0
        };
        let price_r = Rect::from_min_max(plot.min, pos2(plot.max.x, plot.top() + main_h - vol_h));
        let vol_r = Rect::from_min_max(pos2(plot.min.x, price_r.bottom() + 2.0), pos2(plot.max.x, plot.top() + main_h));

        painter.rect_filled(axis, 0.0, pal.panel);
        painter.rect_filled(taxis, 0.0, pal.panel);
        painter.line_segment([pos2(axis.left(), axis.top()), pos2(axis.left(), axis.bottom())], Stroke::new(1.0, pal.border));
        painter.line_segment([pos2(taxis.left(), taxis.top()), pos2(taxis.right(), taxis.top())], Stroke::new(1.0, pal.border));

        if self.bars.is_empty() {
            self.paint_empty(&painter, pal, plot);
            return None;
        }

        let vis_before = self.view.visible;
        let n_rev = self.revealed_len().max(1);
        let right_est = n_rev as f32 - self.view.offset;
        let left_est = right_est - vis_before;

        // Drawing tool click handling (anchor in time + price coordinates)
        let mut completed_drawing: Option<Drawing> = None;
        if self.tool != DrawTool::Cursor {
            if resp.clicked() {
                if let Some(p) = resp.interact_pointer_pos().filter(|p| price_r.contains(*p)) {
                    let f = ((p.x - plot.left()) / plot.width()).clamp(0.0, 1.0);
                    let idx_f = left_est + f * vis_before;
                    let time = idx_to_time(&self.bars[..n_rev], self.interval_sec, idx_f).round() as i64;
                    let span_est = (self.last_hi - self.last_lo).max(f64::MIN_POSITIVE);
                    let price = self.last_lo + ((price_r.bottom() - p.y) / price_r.height().max(1.0)) as f64 * span_est;
                    let anchor = Anchor { time, price };
                    if self.tool == DrawTool::HLine {
                        completed_drawing = Some(Drawing {
                            id: next_draw_id,
                            kind: DrawTool::HLine,
                            a: anchor.clone(),
                            b: anchor,
                        });
                        self.pending_anchor = None;
                    } else if let Some(first) = self.pending_anchor.take() {
                        completed_drawing = Some(Drawing {
                            id: next_draw_id,
                            kind: self.tool,
                            a: first,
                            b: anchor,
                        });
                    } else {
                        self.pending_anchor = Some(anchor);
                    }
                }
            }
        } else {
            self.handle_input(&resp, ui.ctx(), plot, price_r);
        }
        self.clamp_offset();

        let vis = self.view.visible;
        let n = n_rev as f32;
        let right = n - self.view.offset;
        let left = right - vis;
        let i0 = left.floor().max(0.0) as usize;
        let i1 = (right.ceil().max(0.0) as usize).min(n_rev);
        if i1 <= i0 {
            return completed_drawing;
        }

        // Strict zero-lookahead slice for all calculations & indicators
        let revealed = &self.bars[..n_rev];

        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        let mut vmax = 0.0f64;
        for b in &revealed[i0..i1] {
            lo = lo.min(b.low);
            hi = hi.max(b.high);
            vmax = vmax.max(b.volume);
        }
        if !lo.is_finite() || !hi.is_finite() || hi <= lo {
            lo = 0.5;
            hi = 1.5;
        }
        let pad = (hi - lo) * 0.08;
        let (mut plo, mut phi) = (lo - pad, hi + pad);
        if let Some(c) = self.view.price_center {
            let range = (phi - plo) / self.view.price_zoom.max(0.05) as f64;
            plo = c - range * 0.5;
            phi = c + range * 0.5;
        }
        self.last_lo = plo;
        self.last_hi = phi;
        if phi <= plo {
            phi = plo + 1.0;
        }
        let span = (phi - plo).max(f64::MIN_POSITIVE);
        let x_of = |i: f32| plot.left() + ((i - left) / vis) * plot.width();
        let y_of = |p: f64| price_r.bottom() - (((p - plo) / span) as f32) * price_r.height();

        // --- grid ---
        let step = nice_step(span, 5.0);
        let mut g = (plo / step).ceil() * step;
        while g < phi {
            let y = y_of(g);
            if y > price_r.top() + 2.0 && y < price_r.bottom() - 2.0 {
                painter.line_segment([pos2(plot.left(), y), pos2(plot.right(), y)], Stroke::new(1.0, pal.grid));
                painter.text(pos2(plot.right() + 6.0, y), Align2::LEFT_CENTER, fmt_price(g), FontId::monospace(10.0), pal.text_dim);
            }
            g += step;
        }

        let bar_step = nice_bars((vis / 4.5).round().max(1.0) as i64);
        let first = ((left / bar_step as f32).ceil() as i64) * bar_step;
        let mut ti = first;
        while (ti as f32) < right {
            if ti >= 0 && (ti as usize) < revealed.len() {
                let x = x_of(ti as f32 + 0.5);
                if x >= plot.left() + 1.0 && x <= plot.right() - 1.0 {
                    painter.line_segment([pos2(x, plot.top()), pos2(x, plot.bottom())], Stroke::new(1.0, pal.grid));
                    painter.text(pos2(x, plot.bottom() + 3.0), Align2::CENTER_TOP, time_label(revealed[ti as usize].time, self.interval_sec), FontId::monospace(10.0), pal.text_dim);
                }
            }
            ti += bar_step;
        }

        // --- replay watermark ---
        if self.replay.enabled {
            painter.text(
                price_r.center(),
                Align2::CENTER_CENTER,
                "REPLAY MODE",
                FontId::proportional((price_r.width() * 0.055).clamp(20.0, 42.0)),
                ACCENT_HI.gamma_multiply(0.08),
            );
        }

        // --- candles & volume ---
        let slot = plot.width() / vis.max(1.0);
        let body_w = (slot * 0.66).clamp(1.0, 26.0);
        let cp = painter.with_clip_rect(price_r);
        let vp = painter.with_clip_rect(vol_r);
        let vol_floor = vol_r.bottom() - 2.0;
        let vol_scale = ((vol_r.height() - 6.0) as f64) / vmax.max(f64::MIN_POSITIVE);

        for i in i0..i1 {
            let b = &revealed[i];
            let cx = x_of(i as f32 + 0.5);
            if cx < plot.left() - body_w || cx > plot.right() + body_w {
                continue;
            }
            let up = b.close >= b.open;
            let col = if up { UP } else { DOWN };
            cp.line_segment([pos2(cx, y_of(b.high)), pos2(cx, y_of(b.low))], Stroke::new(1.0, col));
            let yo = y_of(b.open);
            let yc = y_of(b.close);
            let top = yo.min(yc);
            let bot = yo.max(yc).max(top + 1.0);
            cp.rect_filled(Rect::from_min_max(pos2(cx - body_w * 0.5, top), pos2(cx + body_w * 0.5, bot)), 0.0, col);

            if ind.volume_on && vmax > 0.0 && b.volume > 0.0 {
                let vh = ((b.volume * vol_scale) as f32).clamp(1.0, (vol_r.height() - 4.0).max(1.0));
                vp.rect_filled(Rect::from_min_max(pos2(cx - body_w * 0.5, vol_floor - vh), pos2(cx + body_w * 0.5, vol_floor)), 0.0, col.gamma_multiply(0.42));
            }
        }
        if ind.volume_on {
            painter.text(pos2(plot.left() + 4.0, vol_r.top() + 2.0), Align2::LEFT_TOP, "VOL", FontId::monospace(9.0), pal.text_faint);
        }

        // --- overlay indicators (strictly revealed bars) ---
        let closes: Vec<f64> = revealed.iter().map(|b| b.close).collect();
        let mut legend_badges: Vec<(String, Color32)> = Vec::new();

        if ind.bb_on {
            let bb = indicators::bollinger(&closes, ind.bb_period, ind.bb_mult);
            draw_band(&cp, &bb.upper, &bb.lower, i0, i1, &x_of, &y_of, BB_COL.gamma_multiply(0.08));
            draw_line_series(&cp, &bb.upper, i0, i1, &x_of, &y_of, BB_COL.gamma_multiply(0.7), 1.1);
            draw_line_series(&cp, &bb.mid, i0, i1, &x_of, &y_of, BB_COL.gamma_multiply(0.5), 1.0);
            draw_line_series(&cp, &bb.lower, i0, i1, &x_of, &y_of, BB_COL.gamma_multiply(0.7), 1.1);
            legend_badges.push((format!("BB({})", ind.bb_period), BB_COL));
        }
        if ind.ema_fast_on {
            let s = indicators::ema(&closes, ind.ema_fast);
            draw_line_series(&cp, &s, i0, i1, &x_of, &y_of, EMA_FAST, 1.5);
            if let Some(v) = s.last().copied().flatten() {
                legend_badges.push((format!("EMA{} {}", ind.ema_fast, fmt_price(v)), EMA_FAST));
            }
        }
        if ind.ema_mid_on {
            let s = indicators::ema(&closes, ind.ema_mid);
            draw_line_series(&cp, &s, i0, i1, &x_of, &y_of, EMA_MID, 1.5);
            if let Some(v) = s.last().copied().flatten() {
                legend_badges.push((format!("EMA{} {}", ind.ema_mid, fmt_price(v)), EMA_MID));
            }
        }
        if ind.ema_slow_on {
            let s = indicators::ema(&closes, ind.ema_slow);
            draw_line_series(&cp, &s, i0, i1, &x_of, &y_of, EMA_SLOW, 1.5);
            if let Some(v) = s.last().copied().flatten() {
                legend_badges.push((format!("EMA{} {}", ind.ema_slow, fmt_price(v)), EMA_SLOW));
            }
        }
        if ind.sma_on {
            let s = indicators::sma(&closes, ind.sma_period);
            draw_line_series(&cp, &s, i0, i1, &x_of, &y_of, SMA_COL, 1.4);
            if let Some(v) = s.last().copied().flatten() {
                legend_badges.push((format!("SMA{} {}", ind.sma_period, fmt_price(v)), SMA_COL));
            }
        }
        if ind.vwap_on {
            let s = indicators::vwap(revealed, self.interval_sec);
            draw_line_series(&cp, &s, i0, i1, &x_of, &y_of, VWAP_COL, 1.5);
            if let Some(v) = s.last().copied().flatten() {
                legend_badges.push((format!("VWAP {}", fmt_price(v)), VWAP_COL));
            }
        }

        // --- persistent user drawings ---
        let d_pos = |a: &Anchor| {
            let idx = time_to_idx(revealed, self.interval_sec, a.time as f64) + 0.5;
            pos2(x_of(idx), y_of(a.price))
        };
        for d in drawings {
            paint_drawing(&cp, plot, d, &d_pos, pal);
        }
        if let Some(first) = &self.pending_anchor {
            let p0 = d_pos(first);
            cp.circle_filled(p0, 4.5, ACCENT_HI);
            if let Some(hover) = resp.hover_pos().filter(|p| price_r.contains(*p)) {
                theme::dashed(&cp, p0, hover, Stroke::new(1.2, ACCENT_HI));
            }
        }

        // --- closed trade markers (▲ / ▼) ---
        for t in trade_ov.trades {
            if t.symbol != trade_ov.symbol {
                continue;
            }
            if let Some(et) = t.entry_time.as_ref().and_then(|v| v.as_f64()).map(|x| if x > 1e12 { x / 1000.0 } else { x }) {
                if et >= revealed[i0].time as f64 - self.interval_sec as f64 && et <= revealed[i1 - 1].time as f64 + self.interval_sec as f64 {
                    let ix = time_to_idx(revealed, self.interval_sec, et) + 0.5;
                    let px = x_of(ix);
                    let py = y_of(t.entry);
                    let is_long = t.side == "long" || t.side == "buy";
                    let col = if is_long { UP } else { DOWN };
                    cp.circle_filled(pos2(px, py), 4.0, col);
                }
            }
            if let Some(xt) = t.exit_time.as_ref().and_then(|v| v.as_f64()).map(|x| if x > 1e12 { x / 1000.0 } else { x }) {
                if xt >= revealed[i0].time as f64 - self.interval_sec as f64 && xt <= revealed[i1 - 1].time as f64 + self.interval_sec as f64 {
                    let ix = time_to_idx(revealed, self.interval_sec, xt) + 0.5;
                    let px = x_of(ix);
                    let py = y_of(t.exit);
                    let col = if t.pnl >= 0.0 { UP } else { DOWN };
                    cp.circle_stroke(pos2(px, py), 4.5, Stroke::new(1.8, col));
                }
            }
        }

        // --- active position & bracket lines (Entry / SL / TP) ---
        let last_i = (i1 - 1).min(revealed.len() - 1);
        let last = &revealed[last_i];
        if let Some(pos) = trade_ov.position {
            let is_long = pos.qty > 0.0;
            let pnl = (last.close - pos.avg) * pos.qty;
            let entry_col = if is_long { ACCENT_HI } else { WARN };
            paint_trade_line(
                &cp, &painter, plot, axis, price_r, y_of(pos.avg),
                &format!("{} {:.3} ({:+0.2})", if is_long { "LONG" } else { "SHORT" }, pos.qty.abs(), pnl),
                &fmt_price(pos.avg), entry_col, false,
            );
            if let Some(sl) = pos.sl {
                let sl_pnl = (sl - pos.avg) * pos.qty;
                paint_trade_line(
                    &cp, &painter, plot, axis, price_r, y_of(sl),
                    &format!("SL ({:+0.2})", sl_pnl),
                    &fmt_price(sl), DOWN, true,
                );
            }
            if let Some(tp) = pos.tp {
                let tp_pnl = (tp - pos.avg) * pos.qty;
                paint_trade_line(
                    &cp, &painter, plot, axis, price_r, y_of(tp),
                    &format!("TP ({:+0.2})", tp_pnl),
                    &fmt_price(tp), UP, true,
                );
            }
        }

        // --- pending orders ---
        for ord in trade_ov.orders {
            if ord.symbol != trade_ov.symbol {
                continue;
            }
            if let Some(p) = ord.price {
                let col = if ord.side == "buy" { UP } else { DOWN };
                paint_trade_line(
                    &cp, &painter, plot, axis, price_r, y_of(p),
                    &format!("{} {} {:.3}", ord.side.to_ascii_uppercase(), ord.order_type.to_ascii_uppercase(), ord.qty),
                    &fmt_price(p), col.gamma_multiply(0.85), true,
                );
            }
        }

        // --- last price line & badge ---
        let lcol = if last.close >= last.open { UP } else { DOWN };
        let ly = y_of(last.close).clamp(price_r.top() + 9.0, price_r.bottom() - 9.0);
        theme::dashed(&painter, pos2(plot.left(), ly), pos2(plot.right(), ly), Stroke::new(1.0, lcol.gamma_multiply(0.65)));
        theme::price_tag(
            &painter,
            Rect::from_min_max(pos2(axis.left() + 2.0, ly - 9.0), pos2(axis.right() - 2.0, ly + 9.0)),
            &fmt_price(last.close),
            lcol,
            Color32::WHITE,
        );

        // --- replay cut-off line ---
        if self.replay.enabled {
            let cx = x_of(self.replay.cursor as f32 + 0.5);
            if cx >= plot.left() && cx <= plot.right() {
                painter.line_segment([pos2(cx, plot.top()), pos2(cx, plot.bottom())], Stroke::new(1.0, ACCENT_HI));
                theme::price_tag(&painter, Rect::from_min_size(pos2(cx + 3.0, plot.top() + 4.0), vec2(34.0, 15.0)), "CUT", ACCENT, Color32::WHITE);
            }
        }

        // --- sub-panes (RSI / MACD) ---
        let mut sub_y = plot.top() + main_h;
        if ind.rsi_on {
            let sr = Rect::from_min_max(pos2(plot.left(), sub_y), pos2(plot.right(), sub_y + sub_h));
            let saxis = Rect::from_min_max(pos2(axis.left(), sub_y), pos2(axis.right(), sub_y + sub_h));
            paint_rsi(&painter, sr, saxis, pal, &closes, ind.rsi_period, i0, i1, &x_of);
            sub_y += sub_h;
        }
        if ind.macd_on {
            let sr = Rect::from_min_max(pos2(plot.left(), sub_y), pos2(plot.right(), sub_y + sub_h));
            let saxis = Rect::from_min_max(pos2(axis.left(), sub_y), pos2(axis.right(), sub_y + sub_h));
            paint_macd(&painter, sr, saxis, pal, &closes, i0, i1, &x_of);
        }

        // --- crosshair ---
        let hover = resp.hover_pos().or_else(|| if resp.dragged() { resp.interact_pointer_pos() } else { None });
        let hover_in = hover.filter(|p| plot.contains(*p));
        self.hover_idx = hover_in.and_then(|p| {
            let f = ((p.x - plot.left()) / plot.width()).clamp(0.0, 1.0);
            let idx = (left + f * vis).floor();
            if idx >= 0.0 && (idx as usize) < revealed.len() {
                Some(idx as usize)
            } else {
                None
            }
        });
        let legend_i = self.hover_idx.unwrap_or(last_i);
        if let Some(p) = hover_in {
            let stroke = Stroke::new(1.0, pal.text_dim.gamma_multiply(0.55));
            theme::dashed(&painter, pos2(p.x, plot.top()), pos2(p.x, plot.bottom()), stroke);
            theme::dashed(&painter, pos2(plot.left(), p.y), pos2(plot.right(), p.y), stroke);
            if p.y <= price_r.bottom() {
                let price = plo + ((price_r.bottom() - p.y) / price_r.height()) as f64 * span;
                theme::price_tag(
                    &painter,
                    Rect::from_min_max(pos2(axis.left() + 2.0, p.y - 9.0), pos2(axis.right() - 2.0, p.y + 9.0)),
                    &fmt_price(price),
                    pal.badge_bg,
                    Color32::WHITE,
                );
            }
            let b = &revealed[legend_i];
            theme::price_tag(
                &painter,
                Rect::from_min_size(pos2(p.x - 32.0, taxis.top() + 2.0), vec2(64.0, 16.0)),
                &time_label(b.time, self.interval_sec),
                pal.badge_bg,
                Color32::WHITE,
            );
        }

        // --- OHLC + indicator legend ---
        let b = &revealed[legend_i];
        let chg = if b.open != 0.0 { (b.close - b.open) / b.open * 100.0 } else { 0.0 };
        let lc = if b.close >= b.open { UP } else { DOWN };
        let text = format!(
            "O {}  H {}  L {}  C {}  {}{:.2}%",
            fmt_price(b.open), fmt_price(b.high), fmt_price(b.low), fmt_price(b.close),
            if chg >= 0.0 { "+" } else { "" }, chg
        );
        let galley = painter.layout_no_wrap(text, FontId::monospace(10.5), lc);
        let lrect = Rect::from_min_size(pos2(plot.left() + 6.0, plot.top() + 6.0), galley.size() + vec2(12.0, 6.0));
        painter.rect_filled(lrect, 4.0, pal.bg.gamma_multiply(0.84));
        painter.rect_stroke(lrect, 4.0, Stroke::new(1.0, pal.border), egui::StrokeKind::Inside);
        painter.galley(lrect.min + vec2(6.0, 3.0), galley, lc);

        if !legend_badges.is_empty() {
            let mut bx = plot.left() + 8.0;
            let by = lrect.bottom() + 4.0;
            for (lbl, col) in legend_badges {
                let g = painter.layout_no_wrap(lbl, FontId::monospace(9.5), col);
                if bx + g.size().x > plot.right() - 8.0 {
                    break;
                }
                let bg = Rect::from_min_size(pos2(bx - 3.0, by - 1.0), g.size() + vec2(6.0, 2.0));
                painter.rect_filled(bg, 3.0, pal.bg.gamma_multiply(0.75));
                painter.galley(pos2(bx, by), g, col);
                bx += bg.width() + 4.0;
            }
        }

        if self.tool != DrawTool::Cursor {
            let hint = if self.pending_anchor.is_some() {
                format!("{}: tap 2nd point", self.tool.label())
            } else {
                format!("{}: tap chart", self.tool.label())
            };
            theme::price_tag(
                &painter,
                Rect::from_min_size(pos2(plot.right() - 126.0, plot.top() + 6.0), vec2(120.0, 18.0)),
                &hint,
                ACCENT.gamma_multiply(0.9),
                Color32::WHITE,
            );
        } else if self.loading {
            painter.text(pos2(plot.right() - 8.0, plot.top() + 8.0), Align2::RIGHT_TOP, "syncing…", FontId::monospace(10.0), pal.text_dim);
        }

        completed_drawing
    }

    fn paint_empty(&self, painter: &egui::Painter, pal: Palette, plot: Rect) {
        let msg = if self.loading { "Loading market candles…" } else { "No candles" };
        painter.text(plot.center(), Align2::CENTER_CENTER, msg, FontId::proportional(14.0), pal.text_dim);
        if let Some(err) = &self.error {
            let short: String = err.chars().take(72).collect();
            painter.text(plot.center() + vec2(0.0, 22.0), Align2::CENTER_CENTER, short, FontId::proportional(11.0), WARN);
        }
    }

    fn handle_input(&mut self, resp: &Response, ctx: &egui::Context, plot: Rect, price_r: Rect) {
        let vis = self.view.visible;
        let mt = ctx.input(|i| i.multi_touch());
        if let Some(mt) = mt {
            self.pinch_cooldown = 3;
            if plot.contains(mt.center_pos) {
                let z = mt.zoom_delta_2d;
                if (z.x - 1.0).abs() > 0.001 {
                    self.zoom_time(z.x.clamp(0.7, 1.4), mt.center_pos.x, plot);
                }
                if (z.y - 1.0).abs() > 0.001 {
                    self.view.price_zoom = (self.view.price_zoom * z.y.clamp(0.7, 1.4)).clamp(0.15, 20.0);
                }
            }
            return;
        }
        if self.pinch_cooldown > 0 {
            self.pinch_cooldown -= 1;
        } else if resp.dragged() {
            let d = resp.drag_delta();
            if d.x.abs() > 0.01 {
                self.view.offset += d.x / plot.width().max(1.0) * vis;
            }
            if d.y.abs() > 0.01 {
                let range = (self.last_hi - self.last_lo).max(f64::MIN_POSITIVE);
                let shift = d.y as f64 / price_r.height().max(1.0) as f64 * range;
                let c = self.view.price_center.unwrap_or((self.last_hi + self.last_lo) * 0.5);
                self.view.price_center = Some(c + shift);
            }
        }
        if resp.double_clicked() {
            self.reset_view();
        }
        if resp.hovered() {
            let (scroll, pointer) = ctx.input(|i| (i.smooth_scroll_delta.y, i.pointer.hover_pos().unwrap_or(plot.center())));
            if scroll.abs() > 0.01 && plot.x_range().contains(pointer.x) {
                self.zoom_time((scroll * 0.0025).exp(), pointer.x, plot);
            }
        }
    }

    fn zoom_time(&mut self, factor: f32, anchor_x: f32, plot: Rect) {
        let n = self.end();
        let vis = self.view.visible;
        let left = (n - self.view.offset) - vis;
        let frac = ((anchor_x - plot.left()) / plot.width()).clamp(0.0, 1.0);
        let anchor = left + frac * vis;
        let new_vis = (vis / factor.max(0.05)).clamp(MIN_VIS, MAX_VIS.max(vis));
        self.view.visible = new_vis;
        self.view.offset = n - (anchor - frac * new_vis) - new_vis;
    }
}

fn draw_line_series(
    painter: &egui::Painter,
    series: &[Option<f64>],
    i0: usize,
    i1: usize,
    x_of: &impl Fn(f32) -> f32,
    y_of: &impl Fn(f64) -> f32,
    color: Color32,
    width: f32,
) {
    let mut pts = Vec::new();
    for i in i0..i1.min(series.len()) {
        if let Some(v) = series[i] {
            pts.push(pos2(x_of(i as f32 + 0.5), y_of(v)));
        } else if pts.len() >= 2 {
            painter.add(egui::Shape::line(std::mem::take(&mut pts), Stroke::new(width, color)));
        } else {
            pts.clear();
        }
    }
    if pts.len() >= 2 {
        painter.add(egui::Shape::line(pts, Stroke::new(width, color)));
    }
}

fn draw_band(
    painter: &egui::Painter,
    upper: &[Option<f64>],
    lower: &[Option<f64>],
    i0: usize,
    i1: usize,
    x_of: &impl Fn(f32) -> f32,
    y_of: &impl Fn(f64) -> f32,
    fill: Color32,
) {
    let end = i1.min(upper.len()).min(lower.len());
    for i in i0..end.saturating_sub(1) {
        if let (Some(u0), Some(u1), Some(l0), Some(l1)) = (upper[i], upper[i + 1], lower[i], lower[i + 1]) {
            let x0 = x_of(i as f32 + 0.5);
            let x1 = x_of(i as f32 + 1.5);
            painter.add(egui::Shape::convex_polygon(
                vec![pos2(x0, y_of(u0)), pos2(x1, y_of(u1)), pos2(x1, y_of(l1)), pos2(x0, y_of(l0))],
                fill,
                Stroke::NONE,
            ));
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_trade_line(
    cp: &egui::Painter,
    painter: &egui::Painter,
    plot: Rect,
    axis: Rect,
    price_r: Rect,
    y: f32,
    label: &str,
    price_lbl: &str,
    col: Color32,
    dashed: bool,
) {
    if y < price_r.top() || y > price_r.bottom() {
        return;
    }
    let stroke = Stroke::new(1.2, col);
    if dashed {
        theme::dashed(cp, pos2(plot.left(), y), pos2(plot.right(), y), stroke);
    } else {
        cp.line_segment([pos2(plot.left(), y), pos2(plot.right(), y)], stroke);
    }
    let g = painter.layout_no_wrap(label.to_string(), FontId::monospace(9.5), Color32::WHITE);
    let tag_r = Rect::from_min_size(pos2(plot.left() + 6.0, y - 16.0), g.size() + vec2(10.0, 4.0));
    painter.rect_filled(tag_r, 3.0, col.gamma_multiply(0.92));
    painter.galley(tag_r.min + vec2(5.0, 2.0), g, Color32::WHITE);
    theme::price_tag(
        painter,
        Rect::from_min_max(pos2(axis.left() + 2.0, y - 8.5), pos2(axis.right() - 2.0, y + 8.5)),
        price_lbl,
        col,
        Color32::WHITE,
    );
}

fn paint_drawing(
    cp: &egui::Painter,
    plot: Rect,
    d: &Drawing,
    to_pos: &impl Fn(&Anchor) -> Pos2,
    pal: Palette,
) {
    let a = to_pos(&d.a);
    let b = to_pos(&d.b);
    match d.kind {
        DrawTool::Cursor => {}
        DrawTool::TrendLine => {
            cp.line_segment([a, b], Stroke::new(1.8, ACCENT_HI));
            cp.circle_filled(a, 3.0, ACCENT_HI);
            cp.circle_filled(b, 3.0, ACCENT_HI);
        }
        DrawTool::HLine => {
            cp.line_segment([pos2(plot.left(), a.y), pos2(plot.right(), a.y)], Stroke::new(1.3, WARN));
            theme::price_tag(cp, Rect::from_min_size(pos2(plot.right() - 68.0, a.y - 16.0), vec2(62.0, 14.0)), &fmt_price(d.a.price), WARN, Color32::BLACK);
        }
        DrawTool::Rect => {
            let r = Rect::from_two_pos(a, b);
            cp.rect_filled(r, 0.0, ACCENT.gamma_multiply(0.16));
            cp.rect_stroke(r, 0.0, Stroke::new(1.2, ACCENT_HI), egui::StrokeKind::Inside);
        }
        DrawTool::Fib => {
            let levels = [0.0f64, 0.236, 0.382, 0.5, 0.618, 0.786, 1.0];
            let x0 = a.x.min(b.x);
            let x1 = a.x.max(b.x).max(x0 + 60.0);
            for lv in levels {
                let y = a.y + (b.y - a.y) * lv as f32;
                let price = d.a.price + (d.b.price - d.a.price) * lv;
                let col = if (lv - 0.618).abs() < 0.01 { WARN } else { ACCENT_HI.gamma_multiply(0.8) };
                cp.line_segment([pos2(x0, y), pos2(x1, y)], Stroke::new(1.0, col));
                cp.text(pos2(x0 + 2.0, y - 2.0), Align2::LEFT_BOTTOM, format!("{lv:.3} ({})", fmt_price(price)), FontId::monospace(9.0), pal.text_dim);
            }
        }
        DrawTool::LongPos | DrawTool::ShortPos => {
            let is_long = d.kind == DrawTool::LongPos;
            let x0 = a.x.min(b.x);
            let x1 = a.x.max(b.x).max(x0 + 70.0);
            let risk = (b.y - a.y).abs().max(12.0);
            let tp_y = if is_long { a.y - risk * 2.0 } else { a.y + risk * 2.0 };
            let sl_y = if is_long { a.y + risk } else { a.y - risk };
            let tp_r = Rect::from_two_pos(pos2(x0, a.y), pos2(x1, tp_y));
            let sl_r = Rect::from_two_pos(pos2(x0, a.y), pos2(x1, sl_y));
            cp.rect_filled(tp_r, 0.0, UP.gamma_multiply(0.18));
            cp.rect_stroke(tp_r, 0.0, Stroke::new(1.0, UP), egui::StrokeKind::Inside);
            cp.rect_filled(sl_r, 0.0, DOWN.gamma_multiply(0.18));
            cp.rect_stroke(sl_r, 0.0, Stroke::new(1.0, DOWN), egui::StrokeKind::Inside);
            cp.text(pos2(x0 + 4.0, a.y - 2.0), Align2::LEFT_BOTTOM, if is_long { "LONG 1:2 RR" } else { "SHORT 1:2 RR" }, FontId::monospace(9.5), Color32::WHITE);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_rsi(
    painter: &egui::Painter,
    rect: Rect,
    axis: Rect,
    pal: Palette,
    closes: &[f64],
    period: usize,
    i0: usize,
    i1: usize,
    x_of: &impl Fn(f32) -> f32,
) {
    painter.rect_filled(rect, 0.0, pal.bg);
    painter.line_segment([rect.left_top(), rect.right_top()], Stroke::new(1.0, pal.border));
    let sp = painter.with_clip_rect(rect);
    let y_of = |v: f64| rect.bottom() - ((v.clamp(0.0, 100.0) / 100.0) as f32) * (rect.height() - 6.0) - 3.0;
    let y70 = y_of(70.0);
    let y30 = y_of(30.0);
    sp.rect_filled(Rect::from_min_max(pos2(rect.left(), y70), pos2(rect.right(), y30)), 0.0, RSI_COL.gamma_multiply(0.06));
    theme::dashed(&sp, pos2(rect.left(), y70), pos2(rect.right(), y70), Stroke::new(0.8, pal.text_faint));
    theme::dashed(&sp, pos2(rect.left(), y30), pos2(rect.right(), y30), Stroke::new(0.8, pal.text_faint));

    let series = indicators::rsi(closes, period);
    draw_line_series(&sp, &series, i0, i1, x_of, &y_of, RSI_COL, 1.4);

    let last_v = series.last().copied().flatten();
    let lbl = last_v.map(|v| format!("RSI({period}) {v:.1}")).unwrap_or_else(|| format!("RSI({period})"));
    painter.text(pos2(rect.left() + 6.0, rect.top() + 3.0), Align2::LEFT_TOP, lbl, FontId::monospace(9.5), RSI_COL);
    painter.text(pos2(axis.left() + 6.0, y70), Align2::LEFT_CENTER, "70", FontId::monospace(9.0), pal.text_faint);
    painter.text(pos2(axis.left() + 6.0, y30), Align2::LEFT_CENTER, "30", FontId::monospace(9.0), pal.text_faint);
}

#[allow(clippy::too_many_arguments)]
fn paint_macd(
    painter: &egui::Painter,
    rect: Rect,
    axis: Rect,
    pal: Palette,
    closes: &[f64],
    i0: usize,
    i1: usize,
    x_of: &impl Fn(f32) -> f32,
) {
    painter.rect_filled(rect, 0.0, pal.bg);
    painter.line_segment([rect.left_top(), rect.right_top()], Stroke::new(1.0, pal.border));
    let sp = painter.with_clip_rect(rect);
    let m = indicators::macd(closes, 12, 26, 9);

    let mut max_abs = 1e-6f64;
    for i in i0..i1.min(closes.len()) {
        for v in [m.line[i], m.signal[i], m.hist[i]].into_iter().flatten() {
            max_abs = max_abs.max(v.abs());
        }
    }
    let y_of = |v: f64| rect.center().y - (v / max_abs) as f32 * (rect.height() * 0.42);
    let y0 = y_of(0.0);
    theme::dashed(&sp, pos2(rect.left(), y0), pos2(rect.right(), y0), Stroke::new(0.8, pal.text_faint));

    let bw = ((rect.width() / (i1.saturating_sub(i0)).max(1) as f32) * 0.55).clamp(1.0, 12.0);
    for i in i0..i1.min(m.hist.len()) {
        if let Some(h) = m.hist[i] {
            let cx = x_of(i as f32 + 0.5);
            let yh = y_of(h);
            let col = if h >= 0.0 { UP.gamma_multiply(0.55) } else { DOWN.gamma_multiply(0.55) };
            sp.rect_filled(Rect::from_min_max(pos2(cx - bw * 0.5, y0.min(yh)), pos2(cx + bw * 0.5, y0.max(yh))), 0.0, col);
        }
    }
    draw_line_series(&sp, &m.line, i0, i1, x_of, &y_of, MACD_LINE, 1.3);
    draw_line_series(&sp, &m.signal, i0, i1, x_of, &y_of, MACD_SIG, 1.2);
    painter.text(pos2(rect.left() + 6.0, rect.top() + 3.0), Align2::LEFT_TOP, "MACD(12,26,9)", FontId::monospace(9.5), MACD_LINE);
    painter.text(pos2(axis.left() + 6.0, y0), Align2::LEFT_CENTER, "0", FontId::monospace(9.0), pal.text_faint);
}

pub fn fmt_price(p: f64) -> String {
    let a = p.abs();
    let d = if a >= 100.0 { 2 } else if a >= 1.0 { 3 } else if a >= 0.1 { 4 } else if a >= 0.01 { 5 } else { 7 };
    format!("{p:.d$}")
}

pub fn fmt_vol(v: f64) -> String {
    if v >= 1e9 { format!("{:.2}B", v / 1e9) } else if v >= 1e6 { format!("{:.1}M", v / 1e6) } else if v >= 1e3 { format!("{:.1}K", v / 1e3) } else { format!("{v:.0}") }
}

pub fn time_label(sec: i64, interval_sec: i64) -> String {
    use chrono::{TimeZone, Utc};
    let Some(dt) = Utc.timestamp_opt(sec, 0).single() else { return String::new(); };
    if interval_sec >= 86_400 {
        dt.format("%b %d").to_string()
    } else if interval_sec >= 3600 {
        dt.format("%d %H:%M").to_string()
    } else {
        dt.format("%H:%M").to_string()
    }
}

fn nice_step(range: f64, target: f64) -> f64 {
    if !range.is_finite() || range <= 0.0 { return 1.0; }
    let raw = range / target.max(1.0);
    let mag = 10f64.powf(raw.log10().floor());
    let norm = raw / mag;
    let m = if norm <= 1.0 { 1.0 } else if norm <= 2.0 { 2.0 } else if norm <= 2.5 { 2.5 } else if norm <= 5.0 { 5.0 } else { 10.0 };
    m * mag
}

fn nice_bars(t: i64) -> i64 {
    const STEPS: [i64; 14] = [1, 2, 3, 4, 6, 8, 12, 24, 48, 96, 168, 336, 720, 1440];
    for s in STEPS { if s >= t { return s; } }
    1440
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(n: usize) -> Vec<Bar> {
        (0..n).map(|i| {
            let o = 100.0 + i as f64 * 0.1;
            Bar { time: 1_700_000_000 + i as i64 * 900, utc_time: None, open: o, high: o + 1.0, low: o - 1.0, close: o + 0.4, volume: 10.0 + i as f64 }
        }).collect()
    }

    fn paint(ctx: &egui::Context, chart: &mut Chart, events: Vec<egui::Event>, t: f64) {
        let mut input = egui::RawInput::default();
        input.screen_rect = Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(800.0, 600.0)));
        input.time = Some(t);
        input.events = events;
        let pal = Palette::dark();
        let ind = IndicatorConfig::default();
        let ov = ChartTradeOverlay { position: None, orders: &[], trades: &[], symbol: "BTCUSDT" };
        let mut out = ctx.run_ui(input, |ui| {
            ui.set_min_size(vec2(800.0, 600.0));
            let _ = chart.show(ui, pal, &ind, &ov, &[], 1);
        });
        out.textures_delta.clear();
    }

    #[test]
    fn paints_with_indicators_and_replay() {
        let ctx = egui::Context::default();
        crate::theme::apply(&ctx, true);
        let mut chart = Chart::default();
        chart.set_bars(sample(300), DataSource::Live, 900, None);
        paint(&ctx, &mut chart, vec![], 0.0);
        paint(&ctx, &mut chart, vec![egui::Event::PointerMoved(pos2(420.0, 240.0))], 0.016);
        chart.toggle_replay();
        paint(&ctx, &mut chart, vec![], 0.032);
        assert!(chart.hover_idx.is_some());
        assert!(chart.replay.enabled);
    }

    #[test]
    fn zoom_keeps_anchor() {
        let mut chart = Chart::default();
        chart.set_bars(sample(300), DataSource::Live, 900, None);
        let plot = Rect::from_min_size(pos2(0.0, 0.0), vec2(700.0, 400.0));
        let anchor_x = 175.0;
        let frac = anchor_x / plot.width();
        let before = (chart.end() - chart.view.offset) - chart.view.visible + frac * chart.view.visible;
        chart.zoom_time(2.0, anchor_x, plot);
        let after = (chart.end() - chart.view.offset) - chart.view.visible + frac * chart.view.visible;
        assert!(chart.view.visible < 100.0);
        assert!((before - after).abs() < 0.01, "{before} vs {after}");
    }

    #[test]
    fn replay_advances_and_returns_bars() {
        let mut chart = Chart::default();
        chart.set_bars(sample(200), DataSource::Live, 900, None);
        chart.toggle_replay();
        let start = chart.replay.cursor;
        chart.replay.playing = true;
        chart.replay.speed = 300.0;
        let mut revealed = Vec::new();
        for _ in 0..40 {
            revealed.extend(chart.advance_replay(0.1));
        }
        assert!(chart.replay.cursor > start);
        assert_eq!(revealed.len(), chart.replay.cursor - start);
    }

    #[test]
    fn prepend_older_bars_shifts_replay_cursor() {
        let mut chart = Chart::default();
        chart.set_bars(sample(100), DataSource::Live, 900, None);
        chart.replay.enabled = true;
        chart.replay.cursor = 50;
        let cur_t = chart.bars[50].time;
        let older: Vec<Bar> = (0..20).map(|i| Bar {
            time: 1_700_000_000 - (20 - i) * 900, utc_time: None, open: 99.0, high: 100.0, low: 98.0, close: 99.5, volume: 1.0
        }).collect();
        let added = chart.prepend_bars(older);
        assert_eq!(added, 20);
        assert_eq!(chart.bars[chart.replay.cursor].time, cur_t);
    }

    #[test]
    fn formatting() {
        assert_eq!(fmt_price(92_123.456), "92123.46");
        assert_eq!(fmt_vol(1_500.0), "1.5K");
        assert_eq!(time_label(1_700_000_000, 900).len(), 5);
    }
}
