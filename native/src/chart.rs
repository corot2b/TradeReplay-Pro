//! Interactive candlestick chart: pan (both axes), pinch/wheel zoom,
//! crosshair, volume pane, price/time axes and replay cut-off.

use eframe::egui::{
    self, pos2, vec2, Align2, Color32, FontId, Rect, Response, Sense, Stroke,
};
use tradereplay_engine::types::Bar;

use crate::theme::{self, *};

const MIN_VIS: f32 = 12.0;
const MAX_VIS: f32 = 600.0;

#[derive(Clone)]
pub struct View {
    /// Number of candles across the plot width.
    pub visible: f32,
    /// Candles between the right edge and the newest revealed candle.
    pub offset: f32,
    /// Manual price centre (vertical pan). `None` = auto-fit.
    pub price_center: Option<f64>,
    pub price_zoom: f32,
}

impl Default for View {
    fn default() -> Self {
        Self {
            visible: 120.0,
            offset: 0.0,
            price_center: None,
            price_zoom: 1.0,
        }
    }
}

#[derive(Clone)]
pub struct Replay {
    pub enabled: bool,
    /// Index of the last revealed candle.
    pub cursor: usize,
    pub playing: bool,
    /// Replay speed multiplier (1 = real time for the timeframe).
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

pub struct Chart {
    pub bars: Vec<Bar>,
    pub view: View,
    pub replay: Replay,
    pub interval_sec: i64,
    pub live: bool,
    pub loading: bool,
    pub error: Option<String>,
    pub hover_idx: Option<usize>,
    /// Last displayed price range, used for the next frame's vertical drag.
    last_lo: f64,
    last_hi: f64,
    /// Grace frames after a 2-finger pinch so release-frame pointer jumps don't pan the chart.
    pinch_cooldown: u8,
}

impl Default for Chart {
    fn default() -> Self {
        Self {
            bars: Vec::new(),
            view: View::default(),
            replay: Replay::default(),
            interval_sec: 900,
            live: false,
            loading: true,
            error: None,
            hover_idx: None,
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
    pub fn set_bars(&mut self, bars: Vec<Bar>, live: bool, interval_sec: i64) {
        let keep_replay = self.replay.enabled;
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
        let prev_cursor_end = if keep_replay {
            self.bars
                .get(self.replay.cursor)
                .map(|b| b.time + self.interval_sec.max(1))
        } else {
            None
        };

        self.bars = bars;
        self.interval_sec = new_sec;
        self.live = live;
        self.view.price_center = None;
        self.view.price_zoom = 1.0;
        let len = self.bars.len();
        self.replay.cursor = len.saturating_sub(1);
        if keep_replay && len > 20 {
            if let Some(target_end) = prev_cursor_end {
                let pos = self.bars.partition_point(|b| b.time + new_sec <= target_end);
                self.replay.cursor = if pos > 0 { (pos - 1).min(len - 1) } else { 0 };
            } else {
                self.replay.cursor = len * 2 / 3;
            }
            self.replay.enabled = true;
        } else {
            self.replay.enabled = false;
        }

        let new_end = self.end();
        let mut restored = false;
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
        if !restored {
            if self.replay.enabled && len > 0 {
                self.view.offset = (len - 1 - self.replay.cursor) as f32;
            } else {
                self.view.offset = 0.0;
            }
        }
        self.replay.playing = false;
        self.replay.accum = 0.0;
    }

    fn end(&self) -> f32 {
        if self.replay.enabled {
            (self.replay.cursor + 1) as f32
        } else {
            self.bars.len() as f32
        }
    }

    fn clamp_offset(&mut self) {
        let n = self.end();
        let vis = self.view.visible;
        let min = -vis * 0.35;
        let max = (n - vis * 0.25).max(min);
        self.view.offset = self.view.offset.clamp(min, max);
    }

    pub fn advance_replay(&mut self, dt: f32) {
        if !self.replay.enabled || !self.replay.playing {
            return;
        }
        let len = self.bars.len();
        if len == 0 {
            return;
        }
        let per = (self.interval_sec as f64 / self.replay.speed.max(1.0) as f64).max(0.02);
        self.replay.accum += dt as f64;
        while self.replay.accum >= per {
            self.replay.accum -= per;
            if self.replay.cursor + 1 < len {
                self.replay.cursor += 1;
            } else {
                self.replay.playing = false;
                self.replay.accum = 0.0;
                break;
            }
        }
    }

    pub fn toggle_replay(&mut self) {
        self.replay.enabled = !self.replay.enabled;
        let len = self.bars.len();
        if self.replay.enabled {
            if len > 0 && self.replay.cursor + 1 >= len {
                self.replay.cursor = (len * 2 / 3).max(1).min(len - 1);
            }
            self.view.offset = (len as f32 - 1.0 - self.replay.cursor as f32).max(0.0);
        } else {
            self.replay.playing = false;
            self.replay.accum = 0.0;
            self.view.offset = 0.0;
        }
    }

    pub fn step(&mut self, forward: bool) {
        if !self.replay.enabled {
            self.toggle_replay();
        }
        if forward {
            self.replay.cursor = (self.replay.cursor + 1).min(self.bars.len().saturating_sub(1));
        } else {
            self.replay.cursor = self.replay.cursor.saturating_sub(1);
        }
        self.replay.playing = false;
    }

    pub fn reset_view(&mut self) {
        self.view = View::default();
    }

    pub fn show(&mut self, ui: &mut egui::Ui) {
        let (resp, painter) = ui.allocate_painter(ui.available_size(), Sense::click_and_drag());
        let rect = resp.rect;
        painter.rect_filled(rect, 0.0, BG);
        if rect.width() < 120.0 || rect.height() < 150.0 {
            return;
        }

        let axis_w = if rect.width() > 430.0 { 64.0 } else { 54.0 };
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
        let vol_h = (plot.height() * 0.16).clamp(26.0, 88.0);
        let price_r = Rect::from_min_max(plot.min, pos2(plot.max.x, plot.max.y - vol_h));
        let vol_r = Rect::from_min_max(pos2(plot.min.x, plot.max.y - vol_h + 4.0), plot.max);

        painter.rect_filled(axis, 0.0, PANEL);
        painter.rect_filled(taxis, 0.0, PANEL);
        painter.line_segment(
            [pos2(axis.left(), axis.top()), pos2(axis.left(), axis.bottom())],
            Stroke::new(1.0, BORDER),
        );
        painter.line_segment(
            [pos2(taxis.left(), taxis.top()), pos2(taxis.right(), taxis.top())],
            Stroke::new(1.0, BORDER),
        );

        if self.bars.is_empty() {
            self.paint_empty(&painter, plot);
            return;
        }

        // Input first, then derive the mapping for painting.
        self.handle_input(&resp, ui.ctx(), plot, price_r);
        self.clamp_offset();

        let vis = self.view.visible;
        let n = self.end().max(1.0).min(self.bars.len() as f32);
        let right = n - self.view.offset;
        let left = right - vis;

        let i0 = left.floor().max(0.0) as usize;
        let i1 = (right.ceil().max(0.0) as usize).min(self.bars.len());
        if i1 <= i0 {
            return;
        }

        // Price range over the visible slice.
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        let mut vmax = 0.0f64;
        for b in &self.bars[i0..i1] {
            lo = lo.min(b.low);
            hi = hi.max(b.high);
            vmax = vmax.max(b.volume);
        }
        if !lo.is_finite() || !hi.is_finite() || hi <= lo {
            lo = 0.5;
            hi = 1.5;
        }
        let pad = (hi - lo) * 0.07;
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
                painter.line_segment(
                    [pos2(plot.left(), y), pos2(plot.right(), y)],
                    Stroke::new(1.0, GRID),
                );
                painter.text(
                    pos2(plot.right() + 6.0, y),
                    Align2::LEFT_CENTER,
                    fmt_price(g),
                    FontId::monospace(10.0),
                    TEXT_DIM,
                );
            }
            g += step;
        }

        let bar_step = nice_bars((vis / 4.5).round().max(1.0) as i64);
        let first = ((left / bar_step as f32).ceil() as i64) * bar_step;
        let mut ti = first;
        while (ti as f32) < right {
            if ti >= 0 && (ti as usize) < self.bars.len() {
                let x = x_of(ti as f32 + 0.5);
                if x >= plot.left() + 1.0 && x <= plot.right() - 1.0 {
                    painter.line_segment(
                        [pos2(x, plot.top()), pos2(x, plot.bottom())],
                        Stroke::new(1.0, GRID),
                    );
                    painter.text(
                        pos2(x, plot.bottom() + 3.0),
                        Align2::CENTER_TOP,
                        time_label(self.bars[ti as usize].time, self.interval_sec),
                        FontId::monospace(10.0),
                        TEXT_DIM,
                    );
                }
            }
            ti += bar_step;
        }

        // --- candles ---
        let slot = plot.width() / vis.max(1.0);
        let body_w = (slot * 0.66).clamp(1.0, 26.0);
        let cp = painter.with_clip_rect(price_r);
        let vp = painter.with_clip_rect(vol_r);
        let vol_floor = vol_r.bottom() - 2.0;
        let vol_scale = ((vol_r.height() - 6.0) as f64) / vmax.max(f64::MIN_POSITIVE);
        let vmax_f = vmax;

        for i in i0..i1 {
            let b = &self.bars[i];
            let cx = x_of(i as f32 + 0.5);
            if cx < plot.left() - body_w || cx > plot.right() + body_w {
                continue;
            }
            let up = b.close >= b.open;
            let col = if up { UP } else { DOWN };
            let yh = y_of(b.high);
            let yl = y_of(b.low);
            cp.line_segment([pos2(cx, yh), pos2(cx, yl)], Stroke::new(1.0, col));
            let yo = y_of(b.open);
            let yc = y_of(b.close);
            let top = yo.min(yc);
            let bot = (yo.max(yc)).max(top + 1.0);
            cp.rect_filled(
                Rect::from_min_max(pos2(cx - body_w * 0.5, top), pos2(cx + body_w * 0.5, bot)),
                0.0,
                col,
            );

            if vmax_f > 0.0 && b.volume > 0.0 {
                let vh = ((b.volume * vol_scale) as f32).clamp(1.0, vol_r.height() - 4.0);
                vp.rect_filled(
                    Rect::from_min_max(
                        pos2(cx - body_w * 0.5, vol_floor - vh),
                        pos2(cx + body_w * 0.5, vol_floor),
                    ),
                    0.0,
                    col.gamma_multiply(0.45),
                );
            }
        }

        painter.text(
            pos2(plot.left() + 4.0, vol_r.top() + 2.0),
            Align2::LEFT_TOP,
            "VOL",
            FontId::monospace(9.0),
            TEXT_FAINT,
        );

        // --- last price ---
        let last_i = (i1 - 1).min(self.bars.len() - 1);
        let last = &self.bars[last_i];
        let lcol = if last.close >= last.open { UP } else { DOWN };
        let ly = y_of(last.close).clamp(axis.top() + 10.0, axis.bottom() - 10.0);
        painter.line_segment(
            [pos2(plot.left(), ly), pos2(plot.right(), ly)],
            Stroke::new(1.0, lcol.gamma_multiply(0.7)),
        );
        let badge = Rect::from_min_max(
            pos2(axis.left() + 2.0, ly - 9.0),
            pos2(axis.right() - 2.0, ly + 9.0),
        );
        painter.rect_filled(badge, 3.0, lcol);
        painter.text(
            badge.center(),
            Align2::CENTER_CENTER,
            fmt_price(last.close),
            FontId::monospace(10.0),
            Color32::WHITE,
        );

        // --- replay cut-off ---
        if self.replay.enabled {
            let cx = x_of(self.replay.cursor as f32 + 0.5);
            if cx >= plot.left() && cx <= plot.right() {
                painter.line_segment(
                    [pos2(cx, plot.top()), pos2(cx, plot.bottom())],
                    Stroke::new(1.0, ACCENT_HI),
                );
                let tag = Rect::from_min_size(pos2(cx + 3.0, plot.top() + 4.0), vec2(38.0, 15.0));
                painter.rect_filled(tag, 3.0, ACCENT.gamma_multiply(0.9));
                painter.text(
                    tag.center(),
                    Align2::CENTER_CENTER,
                    "CUT",
                    FontId::monospace(9.0),
                    Color32::WHITE,
                );
            }
        }

        // --- crosshair ---
        let hover = resp
            .hover_pos()
            .or_else(|| if resp.dragged() { resp.interact_pointer_pos() } else { None });
        let hover_in = hover.filter(|p| plot.contains(*p));
        self.hover_idx = hover_in.and_then(|p| {
            let f = ((p.x - plot.left()) / plot.width()).clamp(0.0, 1.0);
            let idx = (left + f * vis).floor();
            if idx >= 0.0 && (idx as usize) < self.bars.len() {
                Some(idx as usize)
            } else {
                None
            }
        });

        let legend_i = self.hover_idx.unwrap_or(last_i);
        if let Some(p) = hover_in {
            let stroke = Stroke::new(1.0, TEXT_DIM.gamma_multiply(0.55));
            theme::dashed(&painter, pos2(p.x, plot.top()), pos2(p.x, plot.bottom()), stroke);
            theme::dashed(&painter, pos2(plot.left(), p.y), pos2(plot.right(), p.y), stroke);

            if p.y <= price_r.bottom() {
                let price = plo + ((price_r.bottom() - p.y) / price_r.height()) as f64 * span;
                let b = Rect::from_min_max(
                    pos2(axis.left() + 2.0, p.y - 9.0),
                    pos2(axis.right() - 2.0, p.y + 9.0),
                );
                painter.rect_filled(b, 3.0, Color32::from_rgb(0x2A, 0x30, 0x3D));
                painter.text(
                    b.center(),
                    Align2::CENTER_CENTER,
                    fmt_price(price),
                    FontId::monospace(10.0),
                    Color32::WHITE,
                );
            }
            let b = &self.bars[legend_i];
            let tag = Rect::from_min_size(pos2(p.x - 32.0, taxis.top() + 2.0), vec2(64.0, 16.0));
            painter.rect_filled(tag, 3.0, Color32::from_rgb(0x2A, 0x30, 0x3D));
            painter.text(
                tag.center(),
                Align2::CENTER_CENTER,
                time_label(b.time, self.interval_sec),
                FontId::monospace(10.0),
                Color32::WHITE,
            );
        }

        // --- OHLC legend ---
        let b = &self.bars[legend_i];
        let chg = if b.open != 0.0 {
            (b.close - b.open) / b.open * 100.0
        } else {
            0.0
        };
        let lc = if b.close >= b.open { UP } else { DOWN };
        let text = format!(
            "O {}   H {}   L {}   C {}   {}{:.2}%",
            fmt_price(b.open),
            fmt_price(b.high),
            fmt_price(b.low),
            fmt_price(b.close),
            if chg >= 0.0 { "+" } else { "" },
            chg
        );
        let galley = painter.layout_no_wrap(text, FontId::monospace(11.0), lc);
        let lrect = Rect::from_min_size(
            pos2(plot.left() + 8.0, plot.top() + 8.0),
            galley.size() + vec2(14.0, 8.0),
        );
        painter.rect_filled(lrect, 4.0, BG.gamma_multiply(0.82));
        painter.rect_stroke(
            lrect,
            4.0,
            Stroke::new(1.0, BORDER),
            egui::StrokeKind::Inside,
        );
        painter.galley(lrect.min + vec2(7.0, 4.0), galley, lc);

        // Loading hint in the corner without hiding the chart.
        if self.loading {
            painter.text(
                pos2(plot.right() - 8.0, plot.top() + 8.0),
                Align2::RIGHT_TOP,
                "loading…",
                FontId::monospace(10.0),
                TEXT_DIM,
            );
        } else if let Some(err) = &self.error {
            let short: String = err.chars().take(46).collect();
            painter.text(
                pos2(plot.right() - 8.0, plot.top() + 8.0),
                Align2::RIGHT_TOP,
                short,
                FontId::monospace(10.0),
                WARN,
            );
        }
    }

    fn paint_empty(&self, painter: &egui::Painter, plot: Rect) {
        let msg = if self.loading {
            "Loading candles…"
        } else {
            "No candles"
        };
        painter.text(
            plot.center(),
            Align2::CENTER_CENTER,
            msg,
            FontId::proportional(14.0),
            TEXT_DIM,
        );
        if let Some(err) = &self.error {
            let short: String = err.chars().take(80).collect();
            painter.text(
                plot.center() + vec2(0.0, 22.0),
                Align2::CENTER_CENTER,
                short,
                FontId::proportional(11.0),
                WARN,
            );
        }
    }

    fn handle_input(
        &mut self,
        resp: &Response,
        ctx: &egui::Context,
        plot: Rect,
        price_r: Rect,
    ) {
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
                    self.view.price_zoom =
                        (self.view.price_zoom * z.y.clamp(0.7, 1.4)).clamp(0.15, 20.0);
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
                let c = self
                    .view
                    .price_center
                    .unwrap_or((self.last_hi + self.last_lo) * 0.5);
                self.view.price_center = Some(c + shift);
            }
        }

        if resp.double_clicked() {
            self.reset_view();
        }

        if resp.hovered() {
            let (scroll, pointer) = ctx.input(|i| {
                (
                    i.smooth_scroll_delta.y,
                    i.pointer.hover_pos().unwrap_or(plot.center()),
                )
            });
            if scroll.abs() > 0.01 && plot.x_range().contains(pointer.x) {
                let factor = (scroll * 0.0025).exp();
                self.zoom_time(factor, pointer.x, plot);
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

pub fn fmt_price(p: f64) -> String {
    let a = p.abs();
    let d = if a >= 100.0 {
        2
    } else if a >= 1.0 {
        3
    } else if a >= 0.1 {
        4
    } else if a >= 0.01 {
        5
    } else {
        7
    };
    format!("{p:.d$}", d = d)
}

pub fn fmt_vol(v: f64) -> String {
    if v >= 1e9 {
        format!("{:.2}B", v / 1e9)
    } else if v >= 1e6 {
        format!("{:.1}M", v / 1e6)
    } else if v >= 1e3 {
        format!("{:.1}K", v / 1e3)
    } else {
        format!("{v:.0}")
    }
}

pub fn time_label(sec: i64, interval_sec: i64) -> String {
    use chrono::{TimeZone, Utc};
    let Some(dt) = Utc.timestamp_opt(sec, 0).single() else {
        return String::new();
    };
    if interval_sec >= 86_400 {
        dt.format("%b %d").to_string()
    } else if interval_sec >= 3600 {
        dt.format("%d %H:%M").to_string()
    } else {
        dt.format("%H:%M").to_string()
    }
}

fn nice_step(range: f64, target: f64) -> f64 {
    if !range.is_finite() || range <= 0.0 {
        return 1.0;
    }
    let raw = range / target.max(1.0);
    let mag = 10f64.powf(raw.log10().floor());
    let norm = raw / mag;
    let m = if norm <= 1.0 {
        1.0
    } else if norm <= 2.0 {
        2.0
    } else if norm <= 2.5 {
        2.5
    } else if norm <= 5.0 {
        5.0
    } else {
        10.0
    };
    m * mag
}

fn nice_bars(t: i64) -> i64 {
    const STEPS: [i64; 14] = [1, 2, 3, 4, 6, 8, 12, 24, 48, 96, 168, 336, 720, 1440];
    for s in STEPS {
        if s >= t {
            return s;
        }
    }
    1440
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(n: usize) -> Vec<Bar> {
        (0..n)
            .map(|i| {
                let o = 100.0 + i as f64 * 0.1;
                Bar {
                    time: 1_700_000_000 + i as i64 * 900,
                    utc_time: None,
                    open: o,
                    high: o + 1.0,
                    low: o - 1.0,
                    close: o + 0.4,
                    volume: 10.0 + i as f64,
                }
            })
            .collect()
    }

    fn paint(ctx: &egui::Context, chart: &mut Chart, events: Vec<egui::Event>, t: f64) {
        let mut input = egui::RawInput::default();
        input.screen_rect = Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(800.0, 600.0)));
        input.time = Some(t);
        input.events = events;
        let mut out = ctx.run_ui(input, |ui| {
            ui.set_min_size(vec2(800.0, 600.0));
            chart.show(ui);
        });
        out.textures_delta.clear();
    }

    #[test]
    fn paints_without_panicking() {
        let ctx = egui::Context::default();
        crate::theme::apply(&ctx);
        let mut chart = Chart::default();
        chart.set_bars(sample(300), true, 900);
        paint(&ctx, &mut chart, vec![], 0.0);
        paint(
            &ctx,
            &mut chart,
            vec![egui::Event::PointerMoved(pos2(420.0, 240.0))],
            0.016,
        );
        chart.toggle_replay();
        paint(&ctx, &mut chart, vec![], 0.032);
        assert!(chart.hover_idx.is_some());
        assert!(chart.replay.enabled);
    }

    #[test]
    fn zoom_keeps_anchor() {
        let mut chart = Chart::default();
        chart.set_bars(sample(300), true, 900);
        let plot = Rect::from_min_size(pos2(0.0, 0.0), vec2(700.0, 400.0));
        let anchor_x = 175.0; // 25% across
        let frac = anchor_x / plot.width();
        let n = chart.end();
        let before = (n - chart.view.offset) - chart.view.visible + frac * chart.view.visible;
        chart.zoom_time(2.0, anchor_x, plot);
        let n = chart.end();
        let after = (n - chart.view.offset) - chart.view.visible + frac * chart.view.visible;
        assert!(chart.view.visible < 120.0);
        assert!((before - after).abs() < 0.01, "{before} vs {after}");
    }

    #[test]
    fn replay_advances() {
        let mut chart = Chart::default();
        chart.set_bars(sample(200), true, 900);
        chart.toggle_replay();
        let start = chart.replay.cursor;
        chart.replay.playing = true;
        chart.replay.speed = 300.0;
        for _ in 0..40 {
            chart.advance_replay(0.1);
        }
        assert!(chart.replay.cursor > start);
        assert!(chart.replay.cursor < 200);
    }

    #[test]
    fn formatting() {
        assert_eq!(fmt_price(92_123.456), "92123.46");
        assert_eq!(fmt_vol(1_500.0), "1.5K");
        assert_eq!(time_label(1_700_000_000, 900).len(), 5);
    }

    #[test]
    fn timeframe_switch_preserves_replay_cursor_and_time_window() {
        let base_t = 1_700_000_000i64;
        let bars_1h: Vec<Bar> = (0..120)
            .map(|i| Bar {
                time: base_t + i as i64 * 3600,
                utc_time: None,
                open: 100.0,
                high: 101.0,
                low: 99.0,
                close: 100.5,
                volume: 10.0,
            })
            .collect();
        let bars_15m: Vec<Bar> = (0..480)
            .map(|i| Bar {
                time: base_t + i as i64 * 900,
                utc_time: None,
                open: 100.0,
                high: 101.0,
                low: 99.0,
                close: 100.5,
                volume: 5.0,
            })
            .collect();

        let mut chart = Chart::default();
        chart.set_bars(bars_1h, true, 3600);
        chart.replay.enabled = true;
        chart.replay.cursor = 60; // ends at base_t + 61 * 3600
        chart.view.visible = 40.0;
        chart.view.offset = 0.0;

        chart.set_bars(bars_15m, true, 900);
        assert!(chart.replay.enabled);
        let expected_end = base_t + 61 * 3600;
        assert_eq!(
            chart.bars[chart.replay.cursor].time + 900,
            expected_end,
            "15m replay cursor should end at the same UTC instant as 1h"
        );
        let right_idx = chart.end() - chart.view.offset;
        let right_time = idx_to_time(&chart.bars, chart.interval_sec, right_idx);
        assert!(
            (right_time - expected_end as f64).abs() <= 900.0,
            "visible right edge stayed at {right_time} vs {expected_end}"
        );
    }
}
