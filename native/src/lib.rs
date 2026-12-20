//! Backframe Native — 100% pure-Rust Android & desktop trading backtesting app (zero WebView).
//!
//! Features:
//! - Interactive candlestick chart with pan, pinch/wheel zoom, volume & crosshair
//! - Real live & historical data from Binance (Crypto) & Yahoo Finance (Forex/Metals/Futures/Stocks)
//! - Zero-lookahead Bar Replay with bar-by-bar SL/TP/Limit/Stop/Break-Even execution
//! - Overlay & sub-pane indicators (EMA, SMA, Bollinger Bands, VWAP, RSI, MACD)
//! - Persistent drawing tools (TrendLine, H-Line, Box, Fib, Long/Short R:R)
//! - Multi-session backtesting manager with per-session paper accounts
//! - Native Analytics (equity curve, drawdown, win rate, profit factor, R-multiples, trade journal)

mod analytics;
mod chart;
mod data;
mod execution;
mod indicators;
mod model;
mod theme;

use std::collections::HashMap;
use std::path::PathBuf;

use eframe::egui::{
    self, vec2, Align, Color32, CornerRadius, Layout, RichText, ScrollArea, Stroke,
};
use serde_json::Value;
use tradereplay_engine::paper::PaperAccountState;

use analytics::{fmt_money, fmt_signed_money};
use chart::{fmt_price, Chart, ChartTradeOverlay};
use data::{secs_for, DataSource, Feed, TIMEFRAMES};
use model::{
    clear_cache, delete_paper, load_drawings, load_journal, load_paper, load_prefs, load_sessions,
    save_drawings, save_journal, save_paper, save_prefs, save_sessions, BacktestSession, DrawTool,
    Drawing, JournalEntry, Prefs, MARKETS,
};
use theme::{Palette, ACCENT, ACCENT_HI, DOWN, UP, WARN};

#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
fn android_main(app: winit::platform::android::activity::AndroidApp) {
    android_logger::init_once(
        android_logger::Config::default().with_max_level(log::LevelFilter::Info),
    );
    let data_dir = app.internal_data_path();
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default().with_fullscreen(true),
        android_app: Some(app),
        ..Default::default()
    };
    eframe::run_native(
        "Backframe",
        options,
        Box::new(move |cc| Ok(Box::new(App::new(cc, data_dir.clone())))),
    )
    .unwrap();
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Tab {
    Chart,
    Trade,
    Sessions,
    Analytics,
    Tools,
}

#[derive(Clone)]
struct Toast {
    text: String,
    color: Color32,
    ttl: f32,
}

struct OrderForm {
    side: &'static str,
    order_type: &'static str,
    qty_text: String,
    risk_pct_text: String,
    use_risk_size: bool,
    price_text: String,
    sl_text: String,
    tp_text: String,
    be_r_text: String,
}

impl OrderForm {
    fn new(risk_pct: f64) -> Self {
        Self {
            side: "buy",
            order_type: "market",
            qty_text: "1".into(),
            risk_pct_text: format!("{risk_pct:.1}"),
            use_risk_size: false,
            price_text: String::new(),
            sl_text: String::new(),
            tp_text: String::new(),
            be_r_text: String::new(),
        }
    }
}

struct NewSessionForm {
    name: String,
    symbol: String,
    interval: String,
    balance_text: String,
    comm_text: String,
    leverage_text: String,
}

impl Default for NewSessionForm {
    fn default() -> Self {
        Self {
            name: String::new(),
            symbol: "BTCUSDT".into(),
            interval: "1h".into(),
            balance_text: "50000".into(),
            comm_text: "0.04".into(),
            leverage_text: "50".into(),
        }
    }
}

pub struct App {
    tab: Tab,
    chart: Chart,
    feed: Feed,
    dir: Option<PathBuf>,
    prefs: Prefs,
    sessions: Vec<BacktestSession>,
    active_idx: usize,
    acct: PaperAccountState,
    drawings: Vec<Drawing>,
    next_draw_id: u64,
    journal: HashMap<String, JournalEntry>,
    selected_trade: Option<String>,
    analytics_all_sessions: bool,
    show_symbol_picker: bool,
    symbol_query: String,
    symbol_cat: &'static str,
    show_draw_bar: bool,
    order_form: OrderForm,
    edit_brackets: HashMap<String, (String, String)>,
    new_session: NewSessionForm,
    show_new_session: bool,
    toast: Option<Toast>,
    pending_target_time: Option<i64>,
    theme_dirty: bool,
}

impl App {
    pub fn new(cc: &eframe::CreationContext<'_>, dir: Option<PathBuf>) -> Self {
        let root = model::data_root(dir);
        let prefs = load_prefs(root.as_deref());
        theme::apply(&cc.egui_ctx, prefs.dark_theme);

        let sessions = load_sessions(root.as_deref());
        let active_idx = sessions
            .iter()
            .position(|s| s.id == prefs.active_session_id)
            .unwrap_or(0);
        let active = sessions[active_idx].clone();
        let acct = load_paper(root.as_deref(), &active);
        let drawings = load_drawings(root.as_deref(), &active.symbol);
        let next_draw_id = drawings.iter().map(|d| d.id).max().unwrap_or(0) + 1;
        let journal = load_journal(root.as_deref());

        let mut feed = Feed::new(cc.egui_ctx.clone());
        feed.request(root.clone(), &active.symbol, &active.interval);

        let mut chart = Chart::default();
        chart.interval_sec = secs_for(&active.interval);
        chart.replay.speed = prefs.replay_speed;
        chart.replay.enabled = active.replay_enabled;

        let order_form = OrderForm::new(prefs.default_risk_pct);

        Self {
            tab: Tab::Chart,
            chart,
            feed,
            dir: root,
            prefs,
            sessions,
            active_idx,
            acct,
            drawings,
            next_draw_id,
            journal,
            selected_trade: None,
            analytics_all_sessions: false,
            show_symbol_picker: false,
            symbol_query: String::new(),
            symbol_cat: "All",
            show_draw_bar: false,
            order_form,
            edit_brackets: HashMap::new(),
            new_session: NewSessionForm::default(),
            show_new_session: false,
            toast: None,
            pending_target_time: active.cursor_time,
            theme_dirty: false,
        }
    }

    fn active_session(&self) -> &BacktestSession {
        &self.sessions[self.active_idx]
    }

    fn notify(&mut self, text: impl Into<String>, color: Color32) {
        self.toast = Some(Toast {
            text: text.into(),
            color,
            ttl: 3.5,
        });
    }

    fn persist_active_state(&mut self) {
        let cur_t = self.chart.current_bar().map(|b| b.time + self.chart.interval_sec.max(1));
        if let Some(s) = self.sessions.get_mut(self.active_idx) {
            s.replay_enabled = self.chart.replay.enabled;
            if cur_t.is_some() {
                s.cursor_time = cur_t;
            }
            s.updated_at = chrono::Utc::now().timestamp();
            save_paper(self.dir.as_deref(), &s.id, &self.acct);
        }
        save_sessions(self.dir.as_deref(), &self.sessions);
    }

    fn switch_session(&mut self, idx: usize, ctx: &egui::Context) {
        if idx >= self.sessions.len() || idx == self.active_idx {
            self.tab = Tab::Chart;
            return;
        }
        self.persist_active_state();
        self.active_idx = idx;
        let s = self.sessions[idx].clone();
        self.prefs.active_session_id = s.id.clone();
        save_prefs(self.dir.as_deref(), &self.prefs);

        self.acct = load_paper(self.dir.as_deref(), &s);
        self.drawings = load_drawings(self.dir.as_deref(), &s.symbol);
        self.next_draw_id = self.drawings.iter().map(|d| d.id).max().unwrap_or(0) + 1;
        self.pending_target_time = s.cursor_time;
        self.chart.replay.enabled = s.replay_enabled;
        self.chart.replay.playing = false;
        self.chart.loading = true;
        self.chart.error = None;
        self.chart.interval_sec = secs_for(&s.interval);
        self.feed.request(self.dir.clone(), &s.symbol, &s.interval);
        self.sync_edit_bracket_fields();
        self.notify(format!("Opened {}", s.name), ACCENT_HI);
        self.tab = Tab::Chart;
        ctx.request_repaint();
    }

    fn select_symbol(&mut self, symbol: &str, ctx: &egui::Context) {
        let sym = symbol.trim().to_ascii_uppercase();
        if sym.is_empty() || self.active_session().symbol == sym {
            self.show_symbol_picker = false;
            return;
        }
        save_drawings(self.dir.as_deref(), &self.active_session().symbol, &self.drawings);
        if let Some(s) = self.sessions.get_mut(self.active_idx) {
            s.symbol = sym.clone();
            s.cursor_time = None;
            s.updated_at = chrono::Utc::now().timestamp();
        }
        self.drawings = load_drawings(self.dir.as_deref(), &sym);
        self.next_draw_id = self.drawings.iter().map(|d| d.id).max().unwrap_or(0) + 1;
        self.pending_target_time = None;
        save_sessions(self.dir.as_deref(), &self.sessions);
        self.reload(ctx);
        self.sync_edit_bracket_fields();
        self.show_symbol_picker = false;
    }

    fn select_interval(&mut self, interval: &str, ctx: &egui::Context) {
        if self.active_session().interval == interval {
            return;
        }
        let cur_end = if self.chart.replay.enabled {
            self.chart.current_bar().map(|b| b.time + self.chart.interval_sec.max(1))
        } else {
            None
        };
        if let Some(s) = self.sessions.get_mut(self.active_idx) {
            s.interval = interval.to_string();
            s.cursor_time = cur_end;
        }
        self.pending_target_time = cur_end;
        save_sessions(self.dir.as_deref(), &self.sessions);
        self.reload(ctx);
    }

    fn reload(&mut self, ctx: &egui::Context) {
        let s = self.active_session().clone();
        self.chart.loading = true;
        self.chart.error = None;
        self.feed.request(self.dir.clone(), &s.symbol, &s.interval);
        ctx.request_repaint();
    }

    fn load_older(&mut self, ctx: &egui::Context) {
        let Some(first) = self.chart.bars.first() else { return; };
        let s = self.active_session().clone();
        self.chart.loading = true;
        self.feed.request_older(self.dir.clone(), &s.symbol, &s.interval, first.time);
        ctx.request_repaint();
    }

    fn poll_feed(&mut self, ctx: &egui::Context) {
        if let Some(msg) = self.feed.poll() {
            let s = self.active_session();
            if msg.symbol == s.symbol && msg.interval == s.interval {
                self.chart.loading = false;
                if msg.prepend {
                    if !msg.bars.is_empty() {
                        let added = self.chart.prepend_bars(msg.bars);
                        self.notify(format!("Loaded {added} older candles"), ACCENT_HI);
                    } else if let Some(err) = msg.error {
                        self.notify(err, WARN);
                    }
                } else {
                    let sec = secs_for(&msg.interval);
                    let target = self.pending_target_time.take();
                    self.chart.set_bars(msg.bars, msg.source, sec, target);
                    self.chart.error = msg.error.clone();
                    if let Some(bar) = self.chart.current_bar() {
                        self.acct.last.insert(msg.symbol.clone(), bar.close);
                    }
                    if msg.source == DataSource::Cached {
                        self.notify("Offline: using cached history", WARN);
                    } else if msg.source == DataSource::Demo {
                        self.notify("Offline: showing demo candles", WARN);
                    }
                }
            }
            ctx.request_repaint();
        }
    }

    fn process_revealed_bar(&mut self, bar: &tradereplay_engine::types::Bar) {
        let sym = self.active_session().symbol.clone();
        let events = execution::step_bar(&mut self.acct, &sym, bar);
        if !events.is_empty() {
            for ev in events {
                let col = match ev.positive {
                    Some(true) => UP,
                    Some(false) => DOWN,
                    None => ACCENT_HI,
                };
                self.notify(ev.message, col);
            }
            self.sync_edit_bracket_fields();
            self.persist_active_state();
        }
    }

    fn sync_edit_bracket_fields(&mut self) {
        self.edit_brackets
            .retain(|sym, _| self.acct.positions.contains_key(sym));
        for (sym, p) in &self.acct.positions {
            self.edit_brackets.insert(
                sym.clone(),
                (
                    p.sl.map(fmt_price).unwrap_or_default(),
                    p.tp.map(fmt_price).unwrap_or_default(),
                ),
            );
        }
    }

    fn price_info(&self) -> (Option<f64>, f64) {
        let n = self.chart.revealed_len();
        if n == 0 {
            return (None, 0.0);
        }
        let last = self.chart.bars[n - 1].close;
        let want = (86_400 / self.chart.interval_sec.max(1)).max(1) as usize;
        let idx = n.saturating_sub(want + 1);
        let base = self.chart.bars[idx].open;
        let chg = if base != 0.0 { (last - base) / base * 100.0 } else { 0.0 };
        (Some(last), chg)
    }

    fn quick_order(&mut self, side: &'static str) {
        let Some(bar) = self.chart.current_bar().cloned() else {
            self.notify("Wait for candles to load", WARN);
            return;
        };
        let sym = self.active_session().symbol.clone();
        let qty = self.order_form.qty_text.trim().parse::<f64>().unwrap_or(0.0);
        if qty <= 0.0 || !qty.is_finite() {
            self.notify("Enter a valid quantity in Trade tab", WARN);
            return;
        }
        match execution::place_order(&mut self.acct, &sym, side, "market", qty, None, None, None, None, bar.close, bar.time) {
            Ok(msg) => {
                self.notify(msg, if side == "buy" { UP } else { DOWN });
                self.sync_edit_bracket_fields();
                self.persist_active_state();
            }
            Err(err) => self.notify(err, DOWN),
        }
    }

    fn submit_order_form(&mut self) {
        let Some(bar) = self.chart.current_bar().cloned() else {
            self.notify("No market price available yet", WARN);
            return;
        };
        let sym = self.active_session().symbol.clone();
        let parse_opt = |s: &str| -> Option<f64> {
            let t = s.trim();
            if t.is_empty() { None } else { t.parse::<f64>().ok().filter(|v| v.is_finite() && *v > 0.0) }
        };
        let entry_px = if self.order_form.order_type == "market" {
            None
        } else {
            parse_opt(&self.order_form.price_text)
        };
        let ref_px = entry_px.unwrap_or(bar.close);
        let sl = parse_opt(&self.order_form.sl_text);
        let tp = parse_opt(&self.order_form.tp_text);
        let be_r = parse_opt(&self.order_form.be_r_text);

        let qty = if self.order_form.use_risk_size {
            let risk_pct = self.order_form.risk_pct_text.trim().parse::<f64>().unwrap_or(self.prefs.default_risk_pct);
            match sl.and_then(|s| execution::risk_qty(self.acct.equity(), risk_pct, ref_px, s)) {
                Some(q) => q,
                None => {
                    self.notify("Risk sizing requires a valid SL price", WARN);
                    return;
                }
            }
        } else {
            self.order_form.qty_text.trim().parse::<f64>().unwrap_or(0.0)
        };

        match execution::place_order(
            &mut self.acct,
            &sym,
            self.order_form.side,
            self.order_form.order_type,
            qty,
            entry_px,
            sl,
            tp,
            be_r,
            bar.close,
            bar.time,
        ) {
            Ok(msg) => {
                self.notify(msg, if self.order_form.side == "buy" { UP } else { DOWN });
                self.sync_edit_bracket_fields();
                self.persist_active_state();
            }
            Err(err) => self.notify(err, DOWN),
        }
    }

    fn close_position(&mut self, sym: &str) {
        let Some(bar) = self.chart.current_bar().cloned() else { return; };
        let res = self.acct.close_position(sym, Some(bar.close), None, Some(serde_json::json!(bar.time)));
        if res.ok {
            let pnl = res
                .fills
                .first()
                .and_then(|f| f.trade.as_ref())
                .and_then(|id| self.acct.trades.iter().find(|t| &t.id == id))
                .map(|t| t.pnl)
                .unwrap_or(0.0);
            self.notify(format!("Closed {sym} ({})", fmt_signed_money(pnl)), if pnl >= 0.0 { UP } else { DOWN });
            self.sync_edit_bracket_fields();
            self.persist_active_state();
        } else if let Some(err) = res.error {
            self.notify(err, DOWN);
        }
    }

    fn compute_active_metrics(&self) -> Value {
        if self.analytics_all_sessions {
            let mut raw = Vec::new();
            let mut start_sum = 0.0;
            for (i, s) in self.sessions.iter().enumerate() {
                start_sum += s.start_balance;
                let trades = if i == self.active_idx {
                    self.acct.trades.clone()
                } else {
                    load_paper(self.dir.as_deref(), s).trades
                };
                for t in trades {
                    if let Ok(v) = serde_json::to_value(t) {
                        raw.push(v);
                    }
                }
            }
            tradereplay_engine::metrics::compute_metrics(&raw, start_sum)
        } else {
            let raw: Vec<Value> = self
                .acct
                .trades
                .iter()
                .filter_map(|t| serde_json::to_value(t).ok())
                .collect();
            tradereplay_engine::metrics::compute_metrics(&raw, self.active_session().start_balance)
        }
    }

    // --- UI Views ---

    fn top_bar(&mut self, ui: &mut egui::Ui, pal: Palette) {
        let narrow = ui.available_width() < 520.0;
        let sym = self.active_session().symbol.clone();

        ui.horizontal(|ui| {
            theme::logo(ui, 26.0);
            if !narrow {
                ui.label(RichText::new("Backframe").size(15.5).strong().color(pal.text));
            }
            if theme::chip(ui, pal, &format!("{sym} ▾"), self.show_symbol_picker, 92.0) {
                self.show_symbol_picker = !self.show_symbol_picker;
            }
            let (last, chg) = self.price_info();
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                let (col, tag) = if self.feed.loading {
                    (WARN, "SYNC")
                } else {
                    match self.chart.source {
                        DataSource::Live => (UP, "LIVE"),
                        DataSource::Cached => (ACCENT_HI, "CACHE"),
                        DataSource::Demo => (WARN, "DEMO"),
                    }
                };
                theme::pill(ui, tag, col);
                if let Some(p) = last {
                    if !narrow {
                        ui.label(
                            RichText::new(format!("{chg:+.2}%"))
                                .size(11.0)
                                .monospace()
                                .color(if chg >= 0.0 { UP } else { DOWN }),
                        );
                    }
                    ui.label(RichText::new(fmt_price(p)).size(14.5).strong().monospace().color(pal.text));
                }
            });
        });

        if self.tab == Tab::Chart {
            ui.add_space(2.0);
            ScrollArea::horizontal().id_salt("tf-scroll").show(ui, |ui| {
                ui.horizontal(|ui| {
                    let active_tf = self.active_session().interval.clone();
                    for tf in TIMEFRAMES {
                        if theme::chip(ui, pal, tf.label, tf.label == active_tf, 36.0) {
                            self.select_interval(tf.label, ui.ctx());
                        }
                    }
                    ui.separator();
                    if theme::chip(ui, pal, "Replay", self.chart.replay.enabled, 56.0) {
                        self.chart.toggle_replay();
                        self.persist_active_state();
                    }
                    if theme::chip(ui, pal, "Draw", self.show_draw_bar, 48.0) {
                        self.show_draw_bar = !self.show_draw_bar;
                        if !self.show_draw_bar {
                            self.chart.tool = DrawTool::Cursor;
                            self.chart.pending_anchor = None;
                        }
                    }
                    if theme::chip(ui, pal, "Fit", false, 34.0) {
                        self.chart.reset_view();
                    }
                    if theme::chip(ui, pal, "+Older", false, 52.0) {
                        self.load_older(ui.ctx());
                    }
                });
            });

            if self.show_draw_bar {
                ui.add_space(2.0);
                ScrollArea::horizontal().id_salt("draw-scroll").show(ui, |ui| {
                    ui.horizontal(|ui| {
                        for tool in DrawTool::ALL {
                            if theme::chip(ui, pal, tool.label(), self.chart.tool == tool, 48.0) {
                                self.chart.tool = tool;
                                self.chart.pending_anchor = None;
                            }
                        }
                        if theme::chip(ui, pal, "Undo", false, 44.0) && !self.drawings.is_empty() {
                            self.drawings.pop();
                            save_drawings(self.dir.as_deref(), &self.active_session().symbol, &self.drawings);
                        }
                    });
                });
            }
        }

        if let Some(toast) = &self.toast {
            ui.add_space(2.0);
            egui::Frame::NONE
                .fill(toast.color.gamma_multiply(0.18))
                .stroke(Stroke::new(1.0, toast.color.gamma_multiply(0.55)))
                .corner_radius(CornerRadius::same(6))
                .inner_margin(egui::Margin::symmetric(8, 3))
                .show(ui, |ui| {
                    ui.label(RichText::new(&toast.text).size(11.5).strong().color(toast.color));
                });
        }
    }

    fn chart_bottom_strip(&mut self, ui: &mut egui::Ui, pal: Palette) {
        let narrow = ui.available_width() < 520.0;
        let sym = self.active_session().symbol.clone();

        // Compact quick-trade row
        ui.horizontal(|ui| {
            if theme::solid_button(ui, "BUY", UP, vec2(60.0, 30.0)) {
                self.quick_order("buy");
            }
            if theme::solid_button(ui, "SELL", DOWN, vec2(60.0, 30.0)) {
                self.quick_order("sell");
            }
            if let Some(pos) = self.acct.positions.get(&sym) {
                let pnl = self.acct.unrealized(&sym);
                let pcol = if pnl >= 0.0 { UP } else { DOWN };
                ui.label(
                    RichText::new(format!(
                        "{} {:.2}  {}",
                        if pos.qty > 0.0 { "L" } else { "S" },
                        pos.qty.abs(),
                        fmt_signed_money(pnl)
                    ))
                    .size(11.5)
                    .strong()
                    .monospace()
                    .color(pcol),
                );
                if theme::chip(ui, pal, "Close", false, 48.0) {
                    self.close_position(&sym);
                }
            } else {
                ui.label(
                    RichText::new(format!("Eq {}", fmt_money(self.acct.equity())))
                        .size(11.5)
                        .monospace()
                        .color(pal.text_dim),
                );
                if theme::chip(ui, pal, "Order…", false, 56.0) {
                    self.tab = Tab::Trade;
                }
            }
        });

        ui.add_space(2.0);
        // Replay transport bar
        ui.horizontal(|ui| {
            let playing = self.chart.replay.playing;
            let play_bg = if playing { ACCENT } else { pal.panel_hi };
            let play_btn = egui::Button::new(
                RichText::new(if playing { "Pause" } else { "Play" })
                    .size(12.0)
                    .strong()
                    .color(if playing { Color32::WHITE } else { pal.text }),
            )
            .min_size(vec2(52.0, 28.0))
            .corner_radius(CornerRadius::same(6))
            .fill(play_bg)
            .stroke(Stroke::new(1.0, if playing { ACCENT_HI } else { pal.border }));
            if ui.add(play_btn).clicked() {
                if !self.chart.replay.enabled {
                    self.chart.toggle_replay();
                }
                self.chart.replay.playing = !self.chart.replay.playing;
                self.chart.replay.accum = 0.0;
            }
            if theme::chip(ui, pal, "«", false, 30.0) {
                self.chart.step(false);
                if let Some(b) = self.chart.current_bar() {
                    self.acct.last.insert(sym.clone(), b.close);
                }
            }
            if theme::chip(ui, pal, "»", false, 30.0) {
                if let Some(bar) = self.chart.step(true) {
                    self.process_revealed_bar(&bar);
                }
            }

            let len = self.chart.bars.len().max(1);
            let mut pos = (self.chart.replay.cursor + 1).clamp(1, len) as f32;
            let reserved = if narrow { 72.0 } else { 118.0 };
            let w = (ui.available_width() - reserved).max(48.0);
            let resp = ui.add_sized(
                [w, 24.0],
                egui::Slider::new(&mut pos, 1.0..=len as f32).show_value(false),
            );
            if resp.changed() {
                self.chart.replay.enabled = true;
                self.chart.replay.playing = false;
                self.chart.replay.cursor = (pos.round() as usize).saturating_sub(1).min(len - 1);
                self.chart.view.offset = -3.0;
                if let Some(b) = self.chart.current_bar() {
                    self.acct.last.insert(sym, b.close);
                }
            }

            let mut speed = self.chart.replay.speed;
            egui::ComboBox::from_id_salt("speed")
                .selected_text(RichText::new(format!("{}×", speed as i64)).size(11.0))
                .width(56.0)
                .show_ui(ui, |ui| {
                    for s in [1.0f32, 10.0, 60.0, 300.0] {
                        if ui.selectable_label((speed - s).abs() < 0.5, format!("{}×", s as i64)).clicked() {
                            speed = s;
                        }
                    }
                });
            if (speed - self.chart.replay.speed).abs() > 0.1 {
                self.chart.replay.speed = speed;
                self.prefs.replay_speed = speed;
                save_prefs(self.dir.as_deref(), &self.prefs);
            }
            if !narrow {
                ui.label(
                    RichText::new(format!("{}/{}", self.chart.revealed_len(), len))
                        .size(10.0)
                        .monospace()
                        .color(pal.text_dim),
                );
            }
        });
    }

    fn bottom_nav(&mut self, ui: &mut egui::Ui, pal: Palette) {
        let items = [
            (Tab::Chart, "Chart"),
            (Tab::Trade, "Trade"),
            (Tab::Sessions, "Sessions"),
            (Tab::Analytics, "Analytics"),
            (Tab::Tools, "Tools"),
        ];
        ui.columns(items.len(), |uis| {
            for (i, (tab, label)) in items.iter().enumerate() {
                let active = self.tab == *tab;
                let text = if *tab == Tab::Trade && !self.acct.positions.is_empty() {
                    format!("{label} ({})", self.acct.positions.len())
                } else {
                    label.to_string()
                };
                let btn = egui::Button::new(
                    RichText::new(text)
                        .size(12.0)
                        .strong()
                        .color(if active { Color32::WHITE } else { pal.text_dim }),
                )
                .min_size(vec2(uis[i].available_width(), 34.0))
                .corner_radius(CornerRadius::same(7))
                .fill(if active { ACCENT } else { Color32::TRANSPARENT })
                .stroke(Stroke::NONE);
                if uis[i].add(btn).clicked() {
                    self.tab = *tab;
                    if *tab == Tab::Trade {
                        self.sync_edit_bracket_fields();
                    }
                }
            }
        });
    }

    fn symbol_picker_modal(&mut self, ctx: &egui::Context, pal: Palette) {
        if !self.show_symbol_picker {
            return;
        }
        let mut pick: Option<String> = None;
        let mut close = false;
        egui::Window::new("Select Market")
            .collapsible(false)
            .resizable(false)
            .anchor(egui::Align2::CENTER_CENTER, vec2(0.0, 0.0))
            .default_width(340.0)
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.add(egui::TextEdit::singleline(&mut self.symbol_query).hint_text("Search BTC, EURUSD, AAPL…").desired_width(220.0));
                    if theme::chip(ui, pal, "Close", false, 54.0) {
                        close = true;
                    }
                });
                ui.add_space(4.0);
                ScrollArea::horizontal().id_salt("cat-scroll").show(ui, |ui| {
                    ui.horizontal(|ui| {
                        for cat in ["All", "Crypto", "Forex", "Metals", "Futures", "Stocks", "ETFs"] {
                            if theme::chip(ui, pal, cat, self.symbol_cat == cat, 46.0) {
                                self.symbol_cat = cat;
                            }
                        }
                    });
                });
                ui.add_space(4.0);
                let q = self.symbol_query.trim().to_ascii_lowercase();
                ScrollArea::vertical().max_height(300.0).show(ui, |ui| {
                    for m in MARKETS {
                        if self.symbol_cat != "All" && m.category != self.symbol_cat {
                            continue;
                        }
                        if !q.is_empty() && !m.symbol.to_ascii_lowercase().contains(&q) && !m.label.to_ascii_lowercase().contains(&q) {
                            continue;
                        }
                        let active = self.active_session().symbol == m.symbol;
                        let resp = ui.horizontal(|ui| {
                            if theme::chip(ui, pal, m.symbol, active, 102.0) {
                                pick = Some(m.symbol.to_string());
                            }
                            ui.label(RichText::new(m.label).size(12.0).color(pal.text_dim));
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                theme::pill(ui, m.category, ACCENT_HI);
                            });
                        });
                        if resp.response.clicked() {
                            pick = Some(m.symbol.to_string());
                        }
                    }
                    if !q.is_empty() {
                        ui.separator();
                        let custom = self.symbol_query.trim().to_ascii_uppercase();
                        if ui.button(format!("Load custom ticker: {custom}")).clicked() {
                            pick = Some(custom);
                        }
                    }
                });
            });
        if close {
            self.show_symbol_picker = false;
        }
        if let Some(s) = pick {
            self.select_symbol(&s, ctx);
        }
    }

    fn trade_tab(&mut self, ui: &mut egui::Ui, pal: Palette) {
        let sym = self.active_session().symbol.clone();
        let cur_px = self.chart.current_bar().map(|b| b.close).unwrap_or(0.0);
        let atr = indicators::last_atr(&self.chart.bars[..self.chart.revealed_len()], 14);

        // Account summary row
        ui.columns(2, |uis| {
            theme::stat_card(&mut uis[0], pal, "Equity", &fmt_money(self.acct.equity()), Some(&format!("Cash {}", fmt_money(self.acct.cash))), pal.text);
            let op = self.acct.open_pnl();
            theme::stat_card(&mut uis[1], pal, "Open P&L", &fmt_signed_money(op), Some(&format!("{} open", self.acct.positions.len())), if op >= 0.0 { UP } else { DOWN });
        });
        ui.add_space(8.0);

        // Order Ticket
        theme::card_frame(pal).show(ui, |ui| {
            theme::section_header(ui, pal, &format!("New Order · {sym}"), Some(&format!("Px {}", fmt_price(cur_px))));
            ui.add_space(6.0);
            ui.columns(2, |uis| {
                let buy_bg = if self.order_form.side == "buy" { UP } else { pal.panel_hi };
                let sell_bg = if self.order_form.side == "sell" { DOWN } else { pal.panel_hi };
                let w0 = uis[0].available_width();
                let w1 = uis[1].available_width();
                if theme::solid_button(&mut uis[0], "BUY / LONG", buy_bg, vec2(w0, 34.0)) {
                    self.order_form.side = "buy";
                }
                if theme::solid_button(&mut uis[1], "SELL / SHORT", sell_bg, vec2(w1, 34.0)) {
                    self.order_form.side = "sell";
                }
            });
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                for (val, lbl) in [("market", "Market"), ("limit", "Limit"), ("stop", "Stop")] {
                    if theme::chip(ui, pal, lbl, self.order_form.order_type == val, 68.0) {
                        self.order_form.order_type = val;
                        if val != "market" && self.order_form.price_text.is_empty() && cur_px > 0.0 {
                            self.order_form.price_text = fmt_price(cur_px);
                        }
                    }
                }
            });

            if self.order_form.order_type != "market" {
                ui.horizontal(|ui| {
                    ui.label("Entry Price:");
                    ui.add(egui::TextEdit::singleline(&mut self.order_form.price_text).desired_width(140.0));
                });
            }

            ui.horizontal(|ui| {
                ui.checkbox(&mut self.order_form.use_risk_size, "Size by Risk %");
                if self.order_form.use_risk_size {
                    ui.add(egui::TextEdit::singleline(&mut self.order_form.risk_pct_text).desired_width(60.0));
                    ui.label("%");
                } else {
                    ui.label("Qty:");
                    ui.add(egui::TextEdit::singleline(&mut self.order_form.qty_text).desired_width(100.0));
                }
            });

            ui.horizontal(|ui| {
                ui.label("Stop Loss:");
                ui.add(egui::TextEdit::singleline(&mut self.order_form.sl_text).hint_text("Optional").desired_width(110.0));
                if let Some(a) = atr {
                    if theme::chip(ui, pal, "1.5 ATR", false, 56.0) {
                        let ref_p = self.order_form.price_text.parse::<f64>().unwrap_or(cur_px);
                        let sl = if self.order_form.side == "buy" { ref_p - a * 1.5 } else { ref_p + a * 1.5 };
                        self.order_form.sl_text = fmt_price(sl);
                    }
                }
            });
            ui.horizontal(|ui| {
                ui.label("Take Profit:");
                ui.add(egui::TextEdit::singleline(&mut self.order_form.tp_text).hint_text("Optional").desired_width(110.0));
                if let Ok(sl) = self.order_form.sl_text.trim().parse::<f64>() {
                    let ref_p = self.order_form.price_text.parse::<f64>().unwrap_or(cur_px);
                    let risk = (ref_p - sl).abs();
                    if risk > 0.0 {
                        for rr in [2.0f64, 3.0] {
                            if theme::chip(ui, pal, &format!("1:{rr:.0}"), false, 40.0) {
                                let tp = if self.order_form.side == "buy" { ref_p + risk * rr } else { ref_p - risk * rr };
                                self.order_form.tp_text = fmt_price(tp);
                            }
                        }
                    }
                }
            });
            ui.horizontal(|ui| {
                ui.label("Auto Break-Even (R):");
                ui.add(egui::TextEdit::singleline(&mut self.order_form.be_r_text).hint_text("e.g. 1.0").desired_width(80.0));
            });

            // Live risk preview
            if let Ok(sl) = self.order_form.sl_text.trim().parse::<f64>() {
                let ref_p = self.order_form.price_text.parse::<f64>().unwrap_or(cur_px);
                let qty_est = if self.order_form.use_risk_size {
                    let rp = self.order_form.risk_pct_text.trim().parse::<f64>().unwrap_or(1.0);
                    execution::risk_qty(self.acct.equity(), rp, ref_p, sl).unwrap_or(0.0)
                } else {
                    self.order_form.qty_text.trim().parse::<f64>().unwrap_or(0.0)
                };
                let risk_usd = qty_est * (ref_p - sl).abs();
                ui.label(
                    RichText::new(format!("Est. Qty: {qty_est:.4}   Risk: {}", fmt_money(risk_usd)))
                        .size(11.0)
                        .monospace()
                        .color(pal.text_dim),
                );
            }

            ui.add_space(4.0);
            let bg = if self.order_form.side == "buy" { UP } else { DOWN };
            let lbl = format!("Place {} {} Order", self.order_form.side.to_ascii_uppercase(), self.order_form.order_type.to_ascii_uppercase());
            if theme::solid_button(ui, &lbl, bg, vec2(ui.available_width(), 38.0)) {
                self.submit_order_form();
            }
        });

        ui.add_space(8.0);
        // Open Positions
        theme::card_frame(pal).show(ui, |ui| {
            theme::section_header(ui, pal, "Open Positions", Some(&format!("{}", self.acct.positions.len())));
            ui.add_space(4.0);
            let syms: Vec<String> = self.acct.positions.keys().cloned().collect();
            if syms.is_empty() {
                ui.label(RichText::new("No open positions").color(pal.text_faint));
            }
            for psym in syms {
                let pos = self.acct.positions[&psym].clone();
                let pnl = self.acct.unrealized(&psym);
                let is_long = pos.qty > 0.0;
                ui.horizontal(|ui| {
                    theme::pill(ui, if is_long { "LONG" } else { "SHORT" }, if is_long { UP } else { DOWN });
                    ui.label(RichText::new(&psym).strong());
                    ui.label(RichText::new(format!("{:.4} @ {}", pos.qty.abs(), fmt_price(pos.avg))).monospace().size(11.5).color(pal.text_dim));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if theme::chip(ui, pal, "Close", false, 50.0) {
                            self.close_position(&psym);
                        }
                        ui.label(RichText::new(fmt_signed_money(pnl)).strong().monospace().color(if pnl >= 0.0 { UP } else { DOWN }));
                    });
                });
                let mut update_bracket = None;
                {
                    let entry = self.edit_brackets.entry(psym.clone()).or_insert_with(|| {
                        (
                            pos.sl.map(fmt_price).unwrap_or_default(),
                            pos.tp.map(fmt_price).unwrap_or_default(),
                        )
                    });
                    ui.horizontal(|ui| {
                        ui.label("SL:");
                        ui.add(egui::TextEdit::singleline(&mut entry.0).desired_width(86.0));
                        ui.label("TP:");
                        ui.add(egui::TextEdit::singleline(&mut entry.1).desired_width(86.0));
                        if theme::chip(ui, pal, "Update", false, 54.0) {
                            let sl = if entry.0.trim().is_empty() {
                                Some(None)
                            } else {
                                entry.0.trim().parse::<f64>().ok().map(Some)
                            };
                            let tp = if entry.1.trim().is_empty() {
                                Some(None)
                            } else {
                                entry.1.trim().parse::<f64>().ok().map(Some)
                            };
                            update_bracket = Some((sl, tp));
                        }
                    });
                }
                if let Some((sl, tp)) = update_bracket {
                    let res = self.acct.set_bracket(&psym, sl, tp, None);
                    if res.ok {
                        self.notify("Updated SL/TP", ACCENT_HI);
                        self.persist_active_state();
                    } else if let Some(err) = res.error {
                        self.notify(err, DOWN);
                    }
                }
                ui.separator();
            }
        });

        ui.add_space(8.0);
        // Pending Orders
        theme::card_frame(pal).show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new("Pending Orders").size(14.0).strong());
                if !self.acct.orders.is_empty() {
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if theme::chip(ui, pal, "Cancel All", false, 72.0) {
                            self.acct.cancel_all(None);
                            self.persist_active_state();
                        }
                    });
                }
            });
            if self.acct.orders.is_empty() {
                ui.label(RichText::new("No pending limit/stop orders").color(pal.text_faint));
            }
            let orders = self.acct.orders.clone();
            for o in orders {
                ui.horizontal(|ui| {
                    theme::pill(ui, &format!("{} {}", o.side.to_ascii_uppercase(), o.order_type.to_ascii_uppercase()), if o.side == "buy" { UP } else { DOWN });
                    ui.label(format!("{} {:.4} @ {}", o.symbol, o.qty, o.price.map(fmt_price).unwrap_or_default()));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if theme::chip(ui, pal, "Cancel", false, 56.0) {
                            self.acct.cancel_order(&o.id);
                            self.persist_active_state();
                        }
                    });
                });
            }
        });
    }

    fn sessions_tab(&mut self, ui: &mut egui::Ui, pal: Palette) {
        ui.horizontal(|ui| {
            ui.label(RichText::new("Backtesting Sessions").size(16.0).strong());
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if theme::solid_button(ui, if self.show_new_session { "Cancel" } else { "+ New" }, ACCENT, vec2(74.0, 30.0)) {
                    self.show_new_session = !self.show_new_session;
                }
            });
        });
        ui.add_space(6.0);

        if self.show_new_session {
            theme::card_frame(pal).show(ui, |ui| {
                ui.label(RichText::new("Create Session").strong());
                ui.horizontal(|ui| {
                    ui.label("Name:");
                    ui.add(egui::TextEdit::singleline(&mut self.new_session.name).hint_text("e.g. Gold NY Pullback").desired_width(180.0));
                });
                ui.horizontal(|ui| {
                    ui.label("Symbol:");
                    egui::ComboBox::from_id_salt("new-sess-sym")
                        .selected_text(&self.new_session.symbol)
                        .show_ui(ui, |ui| {
                            for m in MARKETS {
                                ui.selectable_value(&mut self.new_session.symbol, m.symbol.to_string(), format!("{} — {}", m.symbol, m.label));
                            }
                        });
                });
                ui.horizontal(|ui| {
                    ui.label("Timeframe:");
                    for tf in TIMEFRAMES {
                        if theme::chip(ui, pal, tf.label, self.new_session.interval == tf.label, 38.0) {
                            self.new_session.interval = tf.label.to_string();
                        }
                    }
                });
                ui.horizontal(|ui| {
                    ui.label("Balance ($):");
                    ui.add(egui::TextEdit::singleline(&mut self.new_session.balance_text).desired_width(90.0));
                    ui.label("Comm %:");
                    ui.add(egui::TextEdit::singleline(&mut self.new_session.comm_text).desired_width(54.0));
                });
                if theme::solid_button(ui, "Create & Open Session", UP, vec2(ui.available_width(), 34.0)) {
                    let id = format!("sess-{}", chrono::Utc::now().timestamp_millis());
                    let name = if self.new_session.name.trim().is_empty() {
                        format!("{} {} Replay", self.new_session.symbol, self.new_session.interval)
                    } else {
                        self.new_session.name.trim().to_string()
                    };
                    let bal = self.new_session.balance_text.trim().parse::<f64>().unwrap_or(50_000.0).max(100.0);
                    let mut s = BacktestSession::new(id, name, self.new_session.symbol.clone(), self.new_session.interval.clone(), bal);
                    s.commission = self.new_session.comm_text.trim().parse::<f64>().unwrap_or(0.04).max(0.0);
                    s.leverage = self.new_session.leverage_text.trim().parse::<f64>().unwrap_or(50.0).clamp(1.0, 500.0);
                    self.sessions.insert(0, s);
                    self.active_idx += 1;
                    self.show_new_session = false;
                    self.new_session.name.clear();
                    save_sessions(self.dir.as_deref(), &self.sessions);
                    self.switch_session(0, ui.ctx());
                }
            });
            ui.add_space(8.0);
        }

        let mut open_idx = None;
        let mut del_idx = None;
        for (i, s) in self.sessions.iter().enumerate() {
            let is_active = i == self.active_idx;
            let acct_stats = if is_active {
                self.acct.stats()
            } else {
                load_paper(self.dir.as_deref(), s).stats()
            };
            let pnl_col = if acct_stats.net > 0.0 { UP } else if acct_stats.net < 0.0 { DOWN } else { pal.text_dim };
            egui::Frame::NONE
                .fill(pal.panel)
                .stroke(Stroke::new(if is_active { 1.5 } else { 1.0 }, if is_active { ACCENT_HI } else { pal.border }))
                .corner_radius(CornerRadius::same(10))
                .inner_margin(egui::Margin::same(12))
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(RichText::new(&s.name).size(14.0).strong().color(pal.text));
                        if is_active {
                            theme::pill(ui, "ACTIVE", ACCENT_HI);
                        }
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            ui.label(RichText::new(fmt_signed_money(acct_stats.net)).strong().monospace().color(pnl_col));
                        });
                    });
                    ui.label(
                        RichText::new(format!(
                            "{} · {} · Start {} · {} trades",
                            s.symbol,
                            s.interval,
                            fmt_money(s.start_balance),
                            acct_stats.trades
                        ))
                        .size(11.5)
                        .color(pal.text_dim),
                    );
                    ui.add_space(4.0);
                    ui.horizontal(|ui| {
                        if theme::solid_button(ui, if is_active { "Open Chart" } else { "Launch" }, ACCENT, vec2(96.0, 28.0)) {
                            open_idx = Some(i);
                        }
                        if self.sessions.len() > 1 && theme::chip(ui, pal, "Delete", false, 58.0) {
                            del_idx = Some(i);
                        }
                    });
                });
            ui.add_space(6.0);
        }

        if let Some(i) = open_idx {
            self.switch_session(i, ui.ctx());
        }
        if let Some(i) = del_idx {
            if self.sessions.len() > 1 {
                let was_active = i == self.active_idx;
                let removed = self.sessions.remove(i);
                delete_paper(self.dir.as_deref(), &removed.id);
                if i < self.active_idx {
                    self.active_idx -= 1;
                } else if was_active || self.active_idx >= self.sessions.len() {
                    self.active_idx = 0;
                }
                if was_active || removed.id == self.prefs.active_session_id {
                    let s = self.sessions[self.active_idx].clone();
                    self.acct = load_paper(self.dir.as_deref(), &s);
                    self.drawings = load_drawings(self.dir.as_deref(), &s.symbol);
                    self.next_draw_id = self.drawings.iter().map(|d| d.id).max().unwrap_or(0) + 1;
                    self.pending_target_time = s.cursor_time;
                    self.chart.replay.enabled = s.replay_enabled;
                    self.chart.replay.playing = false;
                    self.prefs.active_session_id = s.id.clone();
                    save_prefs(self.dir.as_deref(), &self.prefs);
                    self.sync_edit_bracket_fields();
                    self.reload(ui.ctx());
                }
                save_sessions(self.dir.as_deref(), &self.sessions);
                self.notify(format!("Deleted {}", removed.name), WARN);
            }
        }
    }

    fn analytics_tab(&mut self, ui: &mut egui::Ui, pal: Palette) {
        ui.horizontal(|ui| {
            ui.label(RichText::new("Analytics").size(16.0).strong());
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if theme::chip(ui, pal, "All Sessions", self.analytics_all_sessions, 84.0) {
                    self.analytics_all_sessions = true;
                }
                if theme::chip(ui, pal, "Active", !self.analytics_all_sessions, 62.0) {
                    self.analytics_all_sessions = false;
                }
            });
        });
        ui.add_space(6.0);
        let metrics = self.compute_active_metrics();
        let sid = self.active_session().id.clone();
        if analytics::show(ui, pal, &metrics, &mut self.journal, &mut self.selected_trade, &sid) {
            save_journal(self.dir.as_deref(), &self.journal);
        }
    }

    fn tools_tab(&mut self, ui: &mut egui::Ui, pal: Palette) {
        let mut prefs_changed = false;
        theme::card_frame(pal).show(ui, |ui| {
            theme::section_header(ui, pal, "Indicators", Some("Zero-lookahead"));
            ui.add_space(4.0);
            prefs_changed |= ui.checkbox(&mut self.prefs.indicators.ema_fast_on, format!("EMA {}", self.prefs.indicators.ema_fast)).changed();
            prefs_changed |= ui.checkbox(&mut self.prefs.indicators.ema_mid_on, format!("EMA {}", self.prefs.indicators.ema_mid)).changed();
            prefs_changed |= ui.checkbox(&mut self.prefs.indicators.ema_slow_on, format!("EMA {}", self.prefs.indicators.ema_slow)).changed();
            prefs_changed |= ui.checkbox(&mut self.prefs.indicators.sma_on, format!("SMA {}", self.prefs.indicators.sma_period)).changed();
            prefs_changed |= ui.checkbox(&mut self.prefs.indicators.bb_on, format!("Bollinger Bands ({}, {:.1})", self.prefs.indicators.bb_period, self.prefs.indicators.bb_mult)).changed();
            prefs_changed |= ui.checkbox(&mut self.prefs.indicators.vwap_on, "Session VWAP").changed();
            prefs_changed |= ui.checkbox(&mut self.prefs.indicators.rsi_on, format!("RSI ({}) sub-pane", self.prefs.indicators.rsi_period)).changed();
            prefs_changed |= ui.checkbox(&mut self.prefs.indicators.macd_on, "MACD (12, 26, 9) sub-pane").changed();
            prefs_changed |= ui.checkbox(&mut self.prefs.indicators.volume_on, "Volume histogram").changed();
        });
        ui.add_space(8.0);

        theme::card_frame(pal).show(ui, |ui| {
            theme::section_header(ui, pal, "Drawings", Some(&format!("{} on chart", self.drawings.len())));
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                if theme::chip(ui, pal, "Undo Last", false, 78.0) && !self.drawings.is_empty() {
                    self.drawings.pop();
                    save_drawings(self.dir.as_deref(), &self.active_session().symbol, &self.drawings);
                }
                if theme::chip(ui, pal, "Clear Symbol", false, 88.0) {
                    self.drawings.clear();
                    save_drawings(self.dir.as_deref(), &self.active_session().symbol, &self.drawings);
                    self.notify("Cleared drawings", WARN);
                }
            });
        });
        ui.add_space(8.0);

        theme::card_frame(pal).show(ui, |ui| {
            theme::section_header(ui, pal, "Appearance & Account", None);
            ui.add_space(4.0);
            if ui.checkbox(&mut self.prefs.dark_theme, "Dark mode").changed() {
                prefs_changed = true;
                self.theme_dirty = true;
            }
            ui.horizontal(|ui| {
                if theme::chip(ui, pal, "Reset Active Account", false, 140.0) {
                    let s = self.active_session().clone();
                    self.acct = PaperAccountState::from_saved(serde_json::to_value(s.paper_settings()).ok().as_ref(), None);
                    self.sync_edit_bracket_fields();
                    self.persist_active_state();
                    self.notify("Account reset to starting balance", WARN);
                }
                if theme::chip(ui, pal, "Clear Cache", false, 92.0) {
                    clear_cache(self.dir.as_deref());
                    self.notify("Cleared offline candle cache", ACCENT_HI);
                }
            });
            ui.add_space(6.0);
            ui.label(
                RichText::new("Backframe Native · Pure Rust (egui / eframe / OpenGL ES) · No WebView")
                    .size(11.0)
                    .color(pal.text_faint),
            );
        });

        if prefs_changed {
            save_prefs(self.dir.as_deref(), &self.prefs);
        }
    }
}

impl eframe::App for App {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        if self.theme_dirty {
            theme::apply(&ctx, self.prefs.dark_theme);
            self.theme_dirty = false;
        }
        let pal = Palette::of(self.prefs.dark_theme);

        self.poll_feed(&ctx);

        let dt = ctx.input(|i| i.stable_dt);
        if let Some(ref mut t) = self.toast {
            t.ttl -= dt;
            if t.ttl <= 0.0 {
                self.toast = None;
            } else {
                ctx.request_repaint();
            }
        }

        let revealed = self.chart.advance_replay(dt);
        for bar in &revealed {
            self.process_revealed_bar(bar);
        }
        if self.chart.replay.playing {
            ctx.request_repaint();
        }

        // Top Header
        egui::Panel::top("backframe-top")
            .frame(egui::Frame::NONE.fill(pal.panel).stroke(Stroke::new(1.0, pal.border)).inner_margin(egui::Margin::symmetric(10, 6)))
            .show(ui, |ui| self.top_bar(ui, pal));

        // Bottom Navigation + Chart Controls
        egui::Panel::bottom("backframe-bottom")
            .frame(egui::Frame::NONE.fill(pal.panel).stroke(Stroke::new(1.0, pal.border)).inner_margin(egui::Margin::symmetric(10, 6)))
            .show(ui, |ui| {
                if self.tab == Tab::Chart {
                    self.chart_bottom_strip(ui, pal);
                    ui.add_space(3.0);
                    ui.separator();
                    ui.add_space(3.0);
                }
                self.bottom_nav(ui, pal);
            });

        // Main Body
        let tab = self.tab;
        egui::CentralPanel::default()
            .frame(egui::Frame::NONE.fill(pal.bg))
            .show(ui, |ui| {
                if tab == Tab::Chart {
                    let sym = self.active_session().symbol.clone();
                    let ov = ChartTradeOverlay {
                        position: self.acct.positions.get(&sym),
                        orders: &self.acct.orders,
                        trades: &self.acct.trades,
                        symbol: &sym,
                    };
                    if let Some(new_d) = self.chart.show(ui, pal, &self.prefs.indicators, &ov, &self.drawings, self.next_draw_id) {
                        self.next_draw_id += 1;
                        self.drawings.push(new_d);
                        save_drawings(self.dir.as_deref(), &sym, &self.drawings);
                        self.chart.tool = DrawTool::Cursor;
                        self.notify("Drawing saved", ACCENT_HI);
                    }
                } else {
                    ScrollArea::vertical().id_salt("tab-scroll").show(ui, |ui| {
                        egui::Frame::NONE.inner_margin(egui::Margin::same(12)).show(ui, |ui| {
                            match tab {
                                Tab::Chart => {}
                                Tab::Trade => self.trade_tab(ui, pal),
                                Tab::Sessions => self.sessions_tab(ui, pal),
                                Tab::Analytics => self.analytics_tab(ui, pal),
                                Tab::Tools => self.tools_tab(ui, pal),
                            }
                        });
                    });
                }
            });

        self.symbol_picker_modal(&ctx, pal);
    }

    fn on_exit(&mut self, _gl: Option<&eframe::glow::Context>) {
        self.persist_active_state();
        save_drawings(self.dir.as_deref(), &self.active_session().symbol, &self.drawings);
        save_journal(self.dir.as_deref(), &self.journal);
        save_prefs(self.dir.as_deref(), &self.prefs);
    }
}
