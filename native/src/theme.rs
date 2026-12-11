//! Backframe colour palette and egui theme.

use eframe::egui::{self, Color32, FontId, Stroke, TextStyle};

pub const BG: Color32 = Color32::from_rgb(0x08, 0x09, 0x0C);
pub const PANEL: Color32 = Color32::from_rgb(0x0F, 0x11, 0x16);
pub const PANEL_HI: Color32 = Color32::from_rgb(0x16, 0x19, 0x21);
pub const BORDER: Color32 = Color32::from_rgb(0x1B, 0x1E, 0x28);
pub const GRID: Color32 = Color32::from_rgb(0x18, 0x1B, 0x23);
pub const TEXT: Color32 = Color32::from_rgb(0xE5, 0xE7, 0xEB);
pub const TEXT_DIM: Color32 = Color32::from_rgb(0x8A, 0x93, 0xA6);
pub const TEXT_FAINT: Color32 = Color32::from_rgb(0x5B, 0x62, 0x72);
pub const ACCENT: Color32 = Color32::from_rgb(0x25, 0x63, 0xEB);
pub const ACCENT_HI: Color32 = Color32::from_rgb(0x3B, 0x82, 0xF6);
pub const UP: Color32 = Color32::from_rgb(0x10, 0xB9, 0x81);
pub const DOWN: Color32 = Color32::from_rgb(0xEF, 0x44, 0x44);
pub const WARN: Color32 = Color32::from_rgb(0xF5, 0x9E, 0x0B);

pub fn apply(ctx: &egui::Context) {
    ctx.set_theme(egui::ThemePreference::Dark);
    let mut style = (*ctx.style_of(egui::Theme::Dark)).clone();

    let mut v = egui::Visuals::dark();
    v.panel_fill = BG;
    v.window_fill = PANEL;
    v.extreme_bg_color = Color32::from_rgb(0x05, 0x06, 0x09);
    v.faint_bg_color = PANEL_HI;
    v.override_text_color = Some(TEXT);
    v.hyperlink_color = ACCENT_HI;
    v.selection.bg_fill = ACCENT.gamma_multiply(0.45);
    v.selection.stroke = Stroke::new(1.0, Color32::WHITE);

    v.widgets.noninteractive.bg_fill = PANEL;
    v.widgets.noninteractive.weak_bg_fill = PANEL;
    v.widgets.noninteractive.bg_stroke = Stroke::new(1.0, BORDER);
    v.widgets.noninteractive.fg_stroke = Stroke::new(1.0, TEXT_DIM);

    v.widgets.inactive.bg_fill = PANEL_HI;
    v.widgets.inactive.weak_bg_fill = PANEL_HI;
    v.widgets.inactive.bg_stroke = Stroke::new(1.0, BORDER);
    v.widgets.inactive.fg_stroke = Stroke::new(1.0, TEXT);

    v.widgets.hovered.bg_fill = Color32::from_rgb(0x21, 0x25, 0x31);
    v.widgets.hovered.weak_bg_fill = Color32::from_rgb(0x21, 0x25, 0x31);
    v.widgets.hovered.bg_stroke = Stroke::new(1.0, ACCENT);
    v.widgets.hovered.fg_stroke = Stroke::new(1.0, Color32::WHITE);

    v.widgets.active.bg_fill = ACCENT.gamma_multiply(0.85);
    v.widgets.active.weak_bg_fill = ACCENT.gamma_multiply(0.85);
    v.widgets.active.bg_stroke = Stroke::new(1.0, ACCENT_HI);
    v.widgets.active.fg_stroke = Stroke::new(1.0, Color32::WHITE);

    style.visuals = v;
    style.spacing.item_spacing = egui::vec2(6.0, 5.0);
    style.spacing.button_padding = egui::vec2(9.0, 4.0);
    style.spacing.interact_size.y = 26.0;
    style.spacing.slider_width = 140.0;
    style.spacing.scroll.bar_width = 6.0;

    style
        .text_styles
        .insert(TextStyle::Body, FontId::proportional(14.0));
    style
        .text_styles
        .insert(TextStyle::Button, FontId::proportional(13.0));
    style
        .text_styles
        .insert(TextStyle::Small, FontId::proportional(11.0));
    style
        .text_styles
        .insert(TextStyle::Monospace, FontId::monospace(12.0));
    style
        .text_styles
        .insert(TextStyle::Heading, FontId::proportional(20.0));

    ctx.set_style_of(egui::Theme::Dark, style);
}

/// The Backframe "BF" monogram.
pub fn logo(ui: &mut egui::Ui, size: f32) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(size, size), egui::Sense::hover());
    let p = ui.painter();
    let outer = rect.shrink(0.5);
    p.rect_filled(outer, size * 0.26, Color32::from_rgb(0x1D, 0x3F, 0x9A));
    p.rect_filled(outer.shrink(size * 0.11), size * 0.19, ACCENT);
    p.text(
        outer.center(),
        egui::Align2::CENTER_CENTER,
        "BF",
        FontId::new(size * 0.42, egui::FontFamily::Proportional),
        Color32::WHITE,
    );
}

pub fn chip(ui: &mut egui::Ui, label: &str, selected: bool, width: f32) -> bool {
    let text = egui::RichText::new(label)
        .size(12.0)
        .color(if selected { Color32::WHITE } else { TEXT_DIM });
    let mut btn = egui::Button::new(text)
        .min_size(egui::vec2(width, 24.0))
        .corner_radius(5.0)
        .stroke(Stroke::new(
            1.0,
            if selected { ACCENT_HI } else { BORDER },
        ));
    btn = btn.fill(if selected {
        ACCENT.gamma_multiply(0.85)
    } else {
        PANEL_HI
    });
    ui.add(btn).clicked()
}

pub fn dashed(painter: &egui::Painter, a: egui::Pos2, b: egui::Pos2, stroke: Stroke) {
    let delta = b - a;
    let len = delta.length();
    if len <= 0.1 {
        return;
    }
    let dir = delta / len;
    let dash = 4.0;
    let gap = 3.0;
    let mut t = 0.0;
    while t < len {
        let e = (t + dash).min(len);
        painter.line_segment([a + dir * t, a + dir * e], stroke);
        t += dash + gap;
    }
}
