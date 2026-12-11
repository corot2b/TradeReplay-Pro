//! Backframe native — a pure-Rust trading replay app (no WebView).
//!
//! Milestone 1: native shell, live candlestick chart with two-axis panning,
//! pinch/wheel zoom, crosshair, volume, and a replay transport.

mod chart;
mod data;
mod theme;

use std::path::PathBuf;

use eframe::egui::{
    self, vec2, Align, Color32, Layout, RichText, Stroke,
};

use chart::{fmt_price, Chart};
use data::{secs_for, Feed, Session, SYMBOLS, TIMEFRAMES};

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

pub struct App {
    chart: Chart,
    feed: Feed,
    dir: Option<PathBuf>,
    session: Session,
    show_error: bool,
}

impl App {
    pub fn new(cc: &eframe::CreationContext<'_>, dir: Option<PathBuf>) -> Self {
        theme::apply(&cc.egui_ctx);
        let root = data::data_root(dir);
        let session = data::load_session(root.as_deref());
        let mut feed = Feed::new(cc.egui_ctx.clone());
        feed.request(&session.symbol, &session.interval);
        let mut chart = Chart::default();
        chart.interval_sec = secs_for(&session.interval);
        Self {
            chart,
            feed,
            dir: root,
            session,
            show_error: false,
        }
    }

    fn select(&mut self, symbol: &str, ctx: &egui::Context) {
        if self.session.symbol == symbol {
            return;
        }
        self.session.symbol = symbol.to_string();
        self.reload(ctx);
    }

    fn select_interval(&mut self, interval: &str, ctx: &egui::Context) {
        if self.session.interval == interval {
            return;
        }
        self.session.interval = interval.to_string();
        self.chart.interval_sec = secs_for(interval);
        self.reload(ctx);
    }

    fn reload(&mut self, ctx: &egui::Context) {
        data::save_session(self.dir.as_deref(), &self.session);
        self.chart.loading = true;
        self.chart.error = None;
        self.feed.request(&self.session.symbol, &self.session.interval);
        ctx.request_repaint();
    }

    fn poll_feed(&mut self, ctx: &egui::Context) {
        if let Some(msg) = self.feed.poll() {
            if msg.symbol == self.session.symbol && msg.interval == self.session.interval {
                let sec = secs_for(&msg.interval);
                self.chart.set_bars(msg.bars, msg.live, sec);
                self.chart.loading = false;
                self.chart.error = msg.error;
                self.show_error = self.chart.error.is_some();
            }
            ctx.request_repaint();
        }
    }

    /// Last revealed close and 24h percentage change.
    fn price_info(&self) -> (Option<f64>, f64) {
        let len = self.chart.bars.len();
        if len == 0 {
            return (None, 0.0);
        }
        let upto = if self.chart.replay.enabled {
            (self.chart.replay.cursor + 1).min(len)
        } else {
            len
        };
        let last = self.chart.bars[upto - 1].close;
        let want = (86_400 / self.chart.interval_sec.max(1)).max(1) as usize;
        let idx = upto.saturating_sub(want + 1);
        let base = self.chart.bars[idx].open;
        let chg = if base != 0.0 {
            (last - base) / base * 100.0
        } else {
            0.0
        };
        (Some(last), chg)
    }

    fn top_bar(&mut self, ui: &mut egui::Ui) {
        let narrow = ui.available_width() < 560.0;
        ui.add_space(2.0);
        ui.horizontal(|ui| {
            theme::logo(ui, 24.0);
            if !narrow {
                ui.label(
                    RichText::new("Backframe")
                        .size(16.0)
                        .strong()
                        .color(Color32::WHITE),
                );
            }
            ui.add_space(2.0);

            let mut pick = None;
            egui::ComboBox::from_id_salt("symbol")
                .selected_text(RichText::new(&self.session.symbol).size(13.0))
                .width(if narrow { 104.0 } else { 118.0 })
                .show_ui(ui, |ui| {
                    for s in SYMBOLS {
                        if ui.selectable_label(*s == self.session.symbol, s).clicked() {
                            pick = Some(s.to_string());
                        }
                    }
                });

            let (last, chg) = self.price_info();
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                let (dot, text) = if self.feed.loading {
                    (theme::WARN, "SYNC")
                } else if self.chart.live {
                    (theme::UP, "LIVE")
                } else {
                    (theme::WARN, "DEMO")
                };
                ui.label(
                    RichText::new(text)
                        .size(9.5)
                        .monospace()
                        .color(dot),
                );
                if let Some(p) = last {
                    if !narrow {
                        ui.label(
                            RichText::new(format!(
                                "{}{:.2}%",
                                if chg >= 0.0 { "+" } else { "" },
                                chg
                            ))
                            .size(11.0)
                            .monospace()
                            .color(if chg >= 0.0 { theme::UP } else { theme::DOWN }),
                        );
                    }
                    ui.label(
                        RichText::new(fmt_price(p))
                            .size(15.0)
                            .monospace()
                            .strong()
                            .color(Color32::WHITE),
                    );
                }
            });

            if let Some(s) = pick {
                self.select(&s, ui.ctx());
            }
        });

        ui.add_space(2.0);
        ui.horizontal(|ui| {
            for tf in TIMEFRAMES {
                let selected = tf.label == self.session.interval;
                if theme::chip(ui, tf.label, selected, 34.0) {
                    self.select_interval(tf.label, ui.ctx());
                }
            }
            ui.add_space(4.0);
            if theme::chip(ui, "Replay", self.chart.replay.enabled, 56.0) {
                self.chart.toggle_replay();
            }
            if theme::chip(ui, "Fit", false, 32.0) {
                self.chart.reset_view();
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if theme::chip(ui, "Reload", false, 52.0) {
                    self.reload(ui.ctx());
                }
            });
        });
        ui.add_space(1.0);
    }

    fn bottom_bar(&mut self, ui: &mut egui::Ui) {
        let narrow = ui.available_width() < 560.0;
        ui.add_space(3.0);
        ui.horizontal(|ui| {
            let playing = self.chart.replay.playing;
            let play_label = if playing { "Pause" } else { "Play" };
            let mut play = egui::Button::new(RichText::new(play_label).size(12.0))
                .min_size(vec2(50.0, 24.0))
                .corner_radius(5.0)
                .stroke(Stroke::new(1.0, theme::BORDER));
            play = play.fill(if playing {
                theme::ACCENT.gamma_multiply(0.85)
            } else {
                theme::PANEL_HI
            });
            if ui.add(play).clicked() {
                if !self.chart.replay.enabled {
                    self.chart.toggle_replay();
                }
                self.chart.replay.playing = !self.chart.replay.playing;
                self.chart.replay.accum = 0.0;
            }
            if theme::chip(ui, "«", false, 26.0) {
                self.chart.step(false);
            }
            if theme::chip(ui, "»", false, 26.0) {
                self.chart.step(true);
            }

            let len = self.chart.bars.len().max(1);
            let mut pos = (self.chart.replay.cursor + 1).clamp(1, len) as f32;
            let reserved = if narrow { 86.0 } else { 120.0 };
            let w = (ui.available_width() - reserved).max(60.0);
            let resp = ui.add_sized(
                [w, 22.0],
                egui::Slider::new(&mut pos, 1.0..=len as f32).show_value(false),
            );
            if resp.changed() {
                self.chart.replay.enabled = true;
                self.chart.replay.playing = false;
                self.chart.replay.cursor =
                    (pos.round() as usize).saturating_sub(1).min(len - 1);
                self.chart.view.offset =
                    (len as f32 - 1.0 - self.chart.replay.cursor as f32).max(0.0);
            }

            let mut speed = self.chart.replay.speed;
            egui::ComboBox::from_id_salt("speed")
                .selected_text(RichText::new(format!("{}×", speed as i64)).size(11.0))
                .width(58.0)
                .show_ui(ui, |ui| {
                    for s in [1.0f32, 10.0, 60.0, 300.0] {
                        if ui
                            .selectable_label((speed - s).abs() < 0.5, format!("{}×", s as i64))
                            .clicked()
                        {
                            speed = s;
                        }
                    }
                });
            self.chart.replay.speed = speed;

            if !narrow {
                let shown = if self.chart.replay.enabled {
                    self.chart.replay.cursor + 1
                } else {
                    len
                };
                ui.label(
                    RichText::new(format!("{}/{}", shown, len))
                        .size(10.0)
                        .monospace()
                        .color(theme::TEXT_DIM),
                );
            }
        });

        if self.show_error {
            if let Some(err) = self.chart.error.clone() {
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new("offline demo data —")
                            .size(10.0)
                            .color(theme::WARN),
                    );
                    ui.label(RichText::new(err).size(10.0).color(theme::TEXT_DIM));
                    if theme::chip(ui, "hide", false, 42.0) {
                        self.show_error = false;
                    }
                });
            }
        }
        ui.add_space(4.0);
    }
}

impl eframe::App for App {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        self.poll_feed(&ctx);

        let dt = ctx.input(|i| i.stable_dt);
        self.chart.advance_replay(dt);
        if self.chart.replay.playing {
            ctx.request_repaint();
        }

        egui::Panel::top("backframe-top")
            .frame(
                egui::Frame::NONE
                    .fill(theme::BG)
                    .inner_margin(egui::Margin::symmetric(10, 4)),
            )
            .show(ui, |ui| self.top_bar(ui));

        egui::Panel::bottom("backframe-bottom")
            .frame(
                egui::Frame::NONE
                    .fill(theme::BG)
                    .inner_margin(egui::Margin::symmetric(10, 2)),
            )
            .show(ui, |ui| self.bottom_bar(ui));

        egui::CentralPanel::default()
            .frame(egui::Frame::NONE.fill(theme::BG))
            .show(ui, |ui| self.chart.show(ui));
    }
}
