//! Backframe colour palette, typography, logo and touch-friendly UI helpers.

use eframe::egui::{self, pos2, vec2, Align2, Color32, CornerRadius, FontId, Rect, Stroke, TextStyle};

pub const UP: Color32 = Color32::from_rgb(0x10, 0xB9, 0x81);
pub const DOWN: Color32 = Color32::from_rgb(0xEF, 0x44, 0x44);
pub const WARN: Color32 = Color32::from_rgb(0xF5, 0x9E, 0x0B);
pub const ACCENT: Color32 = Color32::from_rgb(0x25, 0x63, 0xEB);
pub const ACCENT_HI: Color32 = Color32::from_rgb(0x3B, 0x82, 0xF6);

// Indicator colours
pub const EMA_FAST: Color32 = Color32::from_rgb(0x38, 0xBD, 0xF8);
pub const EMA_MID: Color32 = Color32::from_rgb(0xF5, 0x9E, 0x0B);
pub const EMA_SLOW: Color32 = Color32::from_rgb(0xA8, 0x55, 0xF7);
pub const SMA_COL: Color32 = Color32::from_rgb(0xE8, 0x79, 0xF9);
pub const BB_COL: Color32 = Color32::from_rgb(0x60, 0xA5, 0xFA);
pub const VWAP_COL: Color32 = Color32::from_rgb(0x22, 0xD3, 0xEE);
pub const RSI_COL: Color32 = Color32::from_rgb(0xA7, 0x8B, 0xFA);
pub const MACD_LINE: Color32 = Color32::from_rgb(0x38, 0xBD, 0xF8);
pub const MACD_SIG: Color32 = Color32::from_rgb(0xFB, 0x92, 0x3C);

#[derive(Clone, Copy)]
pub struct Palette {
    pub dark: bool,
    pub bg: Color32,
    pub panel: Color32,
    pub panel_hi: Color32,
    pub border: Color32,
    pub grid: Color32,
    pub text: Color32,
    pub text_dim: Color32,
    pub text_faint: Color32,
    pub chip_active: Color32,
    pub badge_bg: Color32,
}

impl Palette {
    pub fn dark() -> Self {
        Self {
            dark: true,
            bg: Color32::from_rgb(0x08, 0x09, 0x0C),
            panel: Color32::from_rgb(0x0F, 0x11, 0x16),
            panel_hi: Color32::from_rgb(0x16, 0x19, 0x21),
            border: Color32::from_rgb(0x1D, 0x22, 0x2E),
            grid: Color32::from_rgb(0x16, 0x1A, 0x23),
            text: Color32::from_rgb(0xE8, 0xEC, 0xF3),
            text_dim: Color32::from_rgb(0x8A, 0x93, 0xA6),
            text_faint: Color32::from_rgb(0x5B, 0x62, 0x72),
            chip_active: ACCENT,
            badge_bg: Color32::from_rgb(0x26, 0x2C, 0x3A),
        }
    }

    pub fn light() -> Self {
        Self {
            dark: false,
            bg: Color32::from_rgb(0xF8, 0xFA, 0xFC),
            panel: Color32::from_rgb(0xFF, 0xFF, 0xFF),
            panel_hi: Color32::from_rgb(0xF1, 0xF5, 0xF9),
            border: Color32::from_rgb(0xDC, 0xE2, 0xEC),
            grid: Color32::from_rgb(0xE9, 0xEE, 0xF5),
            text: Color32::from_rgb(0x0F, 0x17, 0x2A),
            text_dim: Color32::from_rgb(0x47, 0x55, 0x69),
            text_faint: Color32::from_rgb(0x94, 0xA3, 0xB8),
            chip_active: ACCENT,
            badge_bg: Color32::from_rgb(0x1E, 0x29, 0x3B),
        }
    }

    pub fn of(dark: bool) -> Self {
        if dark {
            Self::dark()
        } else {
            Self::light()
        }
    }
}

pub fn apply(ctx: &egui::Context, dark: bool) {
    let pal = Palette::of(dark);
    ctx.set_theme(if dark {
        egui::ThemePreference::Dark
    } else {
        egui::ThemePreference::Light
    });
    let theme = if dark {
        egui::Theme::Dark
    } else {
        egui::Theme::Light
    };
    let mut style = (*ctx.style_of(theme)).clone();

    let mut v = if dark {
        egui::Visuals::dark()
    } else {
        egui::Visuals::light()
    };
    v.panel_fill = pal.bg;
    v.window_fill = pal.panel;
    v.extreme_bg_color = if dark {
        Color32::from_rgb(0x05, 0x06, 0x09)
    } else {
        Color32::from_rgb(0xEF, 0xF3, 0xF8)
    };
    v.faint_bg_color = pal.panel_hi;
    v.override_text_color = Some(pal.text);
    v.hyperlink_color = ACCENT_HI;
    v.selection.bg_fill = ACCENT.gamma_multiply(0.35);
    v.selection.stroke = Stroke::new(1.0, ACCENT_HI);

    v.widgets.noninteractive.bg_fill = pal.panel;
    v.widgets.noninteractive.weak_bg_fill = pal.panel;
    v.widgets.noninteractive.bg_stroke = Stroke::new(1.0, pal.border);
    v.widgets.noninteractive.fg_stroke = Stroke::new(1.0, pal.text_dim);

    v.widgets.inactive.bg_fill = pal.panel_hi;
    v.widgets.inactive.weak_bg_fill = pal.panel_hi;
    v.widgets.inactive.bg_stroke = Stroke::new(1.0, pal.border);
    v.widgets.inactive.fg_stroke = Stroke::new(1.0, pal.text);
    v.widgets.inactive.corner_radius = CornerRadius::same(6);

    v.widgets.hovered.bg_fill = if dark {
        Color32::from_rgb(0x20, 0x25, 0x33)
    } else {
        Color32::from_rgb(0xE2, 0xE8, 0xF0)
    };
    v.widgets.hovered.weak_bg_fill = v.widgets.hovered.bg_fill;
    v.widgets.hovered.bg_stroke = Stroke::new(1.0, ACCENT);
    v.widgets.hovered.fg_stroke = Stroke::new(1.0, pal.text);
    v.widgets.hovered.corner_radius = CornerRadius::same(6);

    v.widgets.active.bg_fill = ACCENT.gamma_multiply(0.9);
    v.widgets.active.weak_bg_fill = ACCENT.gamma_multiply(0.9);
    v.widgets.active.bg_stroke = Stroke::new(1.0, ACCENT_HI);
    v.widgets.active.fg_stroke = Stroke::new(1.0, Color32::WHITE);
    v.widgets.active.corner_radius = CornerRadius::same(6);

    style.visuals = v;
    style.spacing.item_spacing = vec2(6.0, 6.0);
    style.spacing.button_padding = vec2(10.0, 5.0);
    style.spacing.interact_size.y = 30.0;
    style.spacing.slider_width = 140.0;
    style.spacing.scroll.bar_width = 6.0;

    style
        .text_styles
        .insert(TextStyle::Body, FontId::proportional(13.5));
    style
        .text_styles
        .insert(TextStyle::Button, FontId::proportional(12.5));
    style
        .text_styles
        .insert(TextStyle::Small, FontId::proportional(11.0));
    style
        .text_styles
        .insert(TextStyle::Monospace, FontId::monospace(11.5));
    style
        .text_styles
        .insert(TextStyle::Heading, FontId::proportional(19.0));

    ctx.set_style_of(theme, style);
}

/// Crisp Backframe logo: rounded electric-blue viewport frame with 3 ascending candlesticks.
pub fn logo(ui: &mut egui::Ui, size: f32) {
    let (rect, _) = ui.allocate_exact_size(vec2(size, size), egui::Sense::hover());
    let p = ui.painter();
    let r = size * 0.24;

    // Outer rounded gradient approximation
    p.rect_filled(rect, r, Color32::from_rgb(0x1D, 0x4E, 0xD8));
    let top_half = Rect::from_min_max(rect.min, pos2(rect.max.x, rect.center().y + size * 0.08));
    p.rect_filled(top_half, CornerRadius { nw: r as u8, ne: r as u8, sw: 0, se: 0 }, ACCENT_HI);

    // Inner subtle frame
    let inner = rect.shrink(size * 0.14);
    p.rect_stroke(
        inner,
        size * 0.14,
        Stroke::new((size * 0.055).max(1.0), Color32::from_rgba_unmultiplied(255, 255, 255, 70)),
        egui::StrokeKind::Inside,
    );

    // Three ascending candlesticks
    let bar_w = (size * 0.13).max(2.0);
    let wick_w = (size * 0.045).max(1.0);
    let xs = [0.31f32, 0.50, 0.69];
    let candles: [(f32, f32, f32, f32); 3] = [
        // (wick_top, body_top, body_bot, wick_bot) as fraction from top
        (0.50, 0.57, 0.72, 0.79),
        (0.35, 0.43, 0.61, 0.70),
        (0.21, 0.29, 0.50, 0.58),
    ];
    for (fx, (wt, bt, bb, wb)) in xs.iter().zip(candles.iter()) {
        let cx = rect.left() + size * fx;
        let col = if *fx > 0.6 {
            Color32::from_rgb(0xBF, 0xDB, 0xFE)
        } else {
            Color32::WHITE
        };
        p.line_segment(
            [pos2(cx, rect.top() + size * wt), pos2(cx, rect.top() + size * wb)],
            Stroke::new(wick_w, col),
        );
        p.rect_filled(
            Rect::from_min_max(
                pos2(cx - bar_w * 0.5, rect.top() + size * bt),
                pos2(cx + bar_w * 0.5, rect.top() + size * bb),
            ),
            (size * 0.04).max(1.0),
            col,
        );
    }
}

pub fn chip(ui: &mut egui::Ui, pal: Palette, label: &str, selected: bool, min_w: f32) -> bool {
    let text = egui::RichText::new(label)
        .size(12.0)
        .strong()
        .color(if selected { Color32::WHITE } else { pal.text_dim });
    let btn = egui::Button::new(text)
        .min_size(vec2(min_w, 28.0))
        .corner_radius(CornerRadius::same(6))
        .fill(if selected { pal.chip_active } else { pal.panel_hi })
        .stroke(Stroke::new(1.0, if selected { ACCENT_HI } else { pal.border }));
    ui.add(btn).clicked()
}

pub fn solid_button(ui: &mut egui::Ui, label: &str, bg: Color32, min_size: egui::Vec2) -> bool {
    let btn = egui::Button::new(
        egui::RichText::new(label)
            .size(13.0)
            .strong()
            .color(Color32::WHITE),
    )
    .min_size(min_size)
    .corner_radius(CornerRadius::same(7))
    .fill(bg)
    .stroke(Stroke::NONE);
    ui.add(btn).clicked()
}

pub fn pill(ui: &mut egui::Ui, label: &str, color: Color32) {
    let bg = color.gamma_multiply(0.18);
    let fg = color;
    egui::Frame::NONE
        .fill(bg)
        .stroke(Stroke::new(1.0, color.gamma_multiply(0.45)))
        .corner_radius(CornerRadius::same(5))
        .inner_margin(egui::Margin::symmetric(6, 2))
        .show(ui, |ui| {
            ui.label(egui::RichText::new(label).size(10.0).strong().monospace().color(fg));
        });
}

pub fn card_frame(pal: Palette) -> egui::Frame {
    egui::Frame::NONE
        .fill(pal.panel)
        .stroke(Stroke::new(1.0, pal.border))
        .corner_radius(CornerRadius::same(10))
        .inner_margin(egui::Margin::same(12))
}

pub fn stat_card(ui: &mut egui::Ui, pal: Palette, label: &str, value: &str, sub: Option<&str>, val_color: Color32) {
    card_frame(pal).show(ui, |ui| {
        ui.set_min_width(ui.available_width().max(80.0));
        ui.label(egui::RichText::new(label).size(10.5).color(pal.text_dim));
        ui.add_space(2.0);
        ui.label(egui::RichText::new(value).size(16.5).strong().monospace().color(val_color));
        if let Some(s) = sub {
            ui.add_space(1.0);
            ui.label(egui::RichText::new(s).size(10.0).color(pal.text_faint));
        }
    });
}

pub fn section_header(ui: &mut egui::Ui, pal: Palette, title: &str, right_hint: Option<&str>) {
    ui.horizontal(|ui| {
        ui.label(egui::RichText::new(title).size(14.0).strong().color(pal.text));
        if let Some(h) = right_hint {
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.label(egui::RichText::new(h).size(11.0).color(pal.text_dim));
            });
        }
    });
}

pub fn dashed(painter: &egui::Painter, a: egui::Pos2, b: egui::Pos2, stroke: Stroke) {
    let delta = b - a;
    let len = delta.length();
    if len <= 0.1 {
        return;
    }
    let dir = delta / len;
    let dash = 5.0;
    let gap = 3.5;
    let mut t = 0.0;
    while t < len {
        let e = (t + dash).min(len);
        painter.line_segment([a + dir * t, a + dir * e], stroke);
        t += dash + gap;
    }
}

pub fn price_tag(painter: &egui::Painter, rect: Rect, text: &str, bg: Color32, fg: Color32) {
    painter.rect_filled(rect, 3.0, bg);
    painter.text(
        rect.center(),
        Align2::CENTER_CENTER,
        text,
        FontId::monospace(10.0),
        fg,
    );
}
