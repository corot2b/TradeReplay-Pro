//! Pure-Rust Analytics & Trade Journal view powered by `tradereplay_engine::metrics::compute_metrics`.

use std::collections::HashMap;

use eframe::egui::{self, pos2, vec2, Align2, Color32, CornerRadius, FontId, Rect, Sense, Stroke};
use serde_json::Value;

use crate::model::JournalEntry;
use crate::theme::{self, Palette, ACCENT_HI, DOWN, UP, WARN};

pub fn fmt_money(v: f64) -> String {
    let abs = v.abs();
    let sign = if v < -0.005 { "-" } else { "" };
    format!("{sign}${abs:.2}")
}

pub fn fmt_signed_money(v: f64) -> String {
    let abs = v.abs();
    let sign = if v > 0.005 {
        "+"
    } else if v < -0.005 {
        "-"
    } else {
        ""
    };
    format!("{sign}${abs:.2}")
}

pub fn show(
    ui: &mut egui::Ui,
    pal: Palette,
    metrics: &Value,
    journal: &mut HashMap<String, JournalEntry>,
    selected_trade: &mut Option<String>,
    active_session_id: &str,
) -> bool {
    let mut journal_changed = false;
    let total = metrics["trades"].as_array().map(|a| a.len()).unwrap_or(0);
    let wins = metrics["winCount"].as_u64().unwrap_or(0);
    let losses = metrics["lossCount"].as_u64().unwrap_or(0);
    let net_pnl = metrics["netPnl"].as_f64().unwrap_or(0.0);
    let balance = metrics["balance"].as_f64().unwrap_or(0.0);
    let pct = metrics["pct"].as_f64().unwrap_or(0.0);
    let win_rate = metrics["winRate"].as_f64();
    let pf_label = metrics["profitFactorLabel"].as_str().unwrap_or("—");
    let expectancy = metrics["expectancy"].as_f64().unwrap_or(0.0);
    let max_dd_money = metrics["maxDdMoney"].as_f64().unwrap_or(0.0);
    let max_dd_pct = metrics["maxDdPct"].as_f64().unwrap_or(0.0);
    let avg_win = metrics["avgWin"].as_f64().unwrap_or(0.0);
    let avg_loss = metrics["avgLoss"].as_f64().unwrap_or(0.0);
    let avg_r = metrics["avgR"].as_f64();
    let best_trade = metrics["bestTrade"].as_f64().unwrap_or(0.0);
    let worst_trade = metrics["worstTrade"].as_f64().unwrap_or(0.0);
    let max_w_streak = metrics["maxWinStreak"].as_u64().unwrap_or(0);
    let max_l_streak = metrics["maxLossStreak"].as_u64().unwrap_or(0);

    let pnl_col = if net_pnl > 0.005 {
        UP
    } else if net_pnl < -0.005 {
        DOWN
    } else {
        pal.text
    };

    // 1. KPI Cards (responsive 2-col on phones, 4-col on tablets/desktop)
    let cols = if ui.available_width() >= 760.0 { 4 } else { 2 };
    let wr_str = win_rate.map(|x| format!("{x:.1}%")).unwrap_or_else(|| "—".into());
    let avg_r_str = avg_r.map(|r| format!("{r:+.2}R")).unwrap_or_else(|| "—".into());
    let cards: [(&str, String, Option<String>, Color32); 8] = [
        ("Net P&L", fmt_signed_money(net_pnl), Some(format!("{pct:+.2}%")), pnl_col),
        ("Equity", fmt_money(balance), Some(format!("{total} trades")), pal.text),
        ("Win Rate", wr_str, Some(format!("{wins}W / {losses}L")), if win_rate.unwrap_or(0.0) >= 50.0 { UP } else { pal.text }),
        ("Profit Factor", pf_label.to_string(), Some(format!("Exp {}", fmt_signed_money(expectancy))), if pf_label != "—" && pf_label.parse::<f64>().unwrap_or(0.0) >= 1.2 { UP } else { pal.text }),
        ("Max Drawdown", fmt_money(-max_dd_money), Some(format!("-{max_dd_pct:.2}%")), if max_dd_money > 0.0 { DOWN } else { pal.text }),
        ("Avg R-Multiple", avg_r_str, Some(format!("Win {} / Loss {}", fmt_money(avg_win), fmt_money(-avg_loss))), avg_r.map(|r| if r >= 0.0 { UP } else { DOWN }).unwrap_or(pal.text)),
        ("Best / Worst", fmt_signed_money(best_trade), Some(format!("Worst {}", fmt_signed_money(worst_trade))), UP),
        ("Streaks", format!("{max_w_streak}W / {max_l_streak}L"), Some("Max consecutive".into()), WARN),
    ];

    for chunk in cards.chunks(cols) {
        ui.columns(cols, |uis| {
            for (i, card) in chunk.iter().enumerate() {
                theme::stat_card(&mut uis[i], pal, card.0, &card.1, card.2.as_deref(), card.3);
            }
        });
        ui.add_space(6.0);
    }

    // 2. Native Equity Curve
    theme::card_frame(pal).show(ui, |ui| {
        theme::section_header(ui, pal, "Equity Curve", Some(&format!("{total} closed")));
        ui.add_space(6.0);
        let eq_pts: Vec<f64> = metrics["equityPts"]
            .as_array()
            .map(|a| a.iter().filter_map(|v| v.as_f64()).collect())
            .unwrap_or_default();
        paint_curve(ui, pal, &eq_pts, 140.0, true);
    });
    ui.add_space(8.0);

    // 3. Drawdown Curve
    if total > 0 {
        theme::card_frame(pal).show(ui, |ui| {
            theme::section_header(ui, pal, "Drawdown (%)", Some(&format!("Max -{max_dd_pct:.2}%")));
            ui.add_space(6.0);
            let dd_pts: Vec<f64> = metrics["ddSeries"]
                .as_array()
                .map(|a| a.iter().filter_map(|v| v.as_f64()).collect())
                .unwrap_or_default();
            paint_curve(ui, pal, &dd_pts, 90.0, false);
        });
        ui.add_space(8.0);
    }

    // 4. Long vs Short & Trading Session Breakdown
    if total > 0 {
        let buy = &metrics["sideStats"]["buy"];
        let sell = &metrics["sideStats"]["sell"];
        theme::card_frame(pal).show(ui, |ui| {
            theme::section_header(ui, pal, "Long vs Short", None);
            ui.add_space(4.0);
            bar_row(ui, pal, "Long", buy["pnl"].as_f64().unwrap_or(0.0), buy["total"].as_u64().unwrap_or(0));
            bar_row(ui, pal, "Short", sell["pnl"].as_f64().unwrap_or(0.0), sell["total"].as_u64().unwrap_or(0));
        });
        ui.add_space(8.0);

        if let Some(sessions) = metrics["bySession"].as_array() {
            theme::card_frame(pal).show(ui, |ui| {
                theme::section_header(ui, pal, "By Market Session (UTC)", None);
                ui.add_space(4.0);
                for s in sessions {
                    let lbl = s["label"].as_str().unwrap_or("—");
                    let pnl = s["pnl"].as_f64().unwrap_or(0.0);
                    let cnt = s["total"].as_u64().unwrap_or(0);
                    if cnt > 0 || lbl != "Out of session" {
                        bar_row(ui, pal, lbl, pnl, cnt);
                    }
                }
            });
            ui.add_space(8.0);
        }
    }

    // 5. Trade History & Editable Journal
    theme::card_frame(pal).show(ui, |ui| {
        theme::section_header(ui, pal, "Trade History & Journal", Some("Tap trade to annotate"));
        ui.add_space(6.0);
        let Some(trades) = metrics["trades"].as_array() else {
            ui.label(egui::RichText::new("No closed trades yet. Place a trade on the Chart or Trade tab.").color(pal.text_dim));
            return;
        };
        if trades.is_empty() {
            ui.label(egui::RichText::new("No closed trades yet. Place a trade on the Chart or Trade tab.").color(pal.text_dim));
            return;
        }
        for t in trades.iter().rev().take(100) {
            let id = t["id"].as_str().unwrap_or("").to_string();
            let sym = t["symbol"].as_str().unwrap_or("—");
            let side = t["side"].as_str().unwrap_or("buy");
            let pnl = t["pnl"].as_f64().unwrap_or(0.0);
            let reason = t["reason"].as_str().unwrap_or("Close");
            let entry = t["entry"].as_f64().unwrap_or(0.0);
            let exit = t["exit"].as_f64().unwrap_or(0.0);
            let risk = t["risk"].as_f64().filter(|r| *r > 0.0);
            let is_open = selected_trade.as_deref() == Some(id.as_str());
            let side_col = if side == "buy" { UP } else { DOWN };
            let pnl_c = if pnl >= 0.0 { UP } else { DOWN };

            egui::Frame::NONE
                .fill(if is_open { pal.panel_hi } else { Color32::TRANSPARENT })
                .stroke(Stroke::new(1.0, if is_open { ACCENT_HI } else { pal.border }))
                .corner_radius(CornerRadius::same(7))
                .inner_margin(egui::Margin::symmetric(10, 7))
                .show(ui, |ui| {
                    let resp = ui.horizontal(|ui| {
                        theme::pill(ui, if side == "buy" { "LONG" } else { "SHORT" }, side_col);
                        ui.label(egui::RichText::new(sym).strong().color(pal.text));
                        theme::pill(ui, reason, if reason == "TP" { UP } else if reason == "SL" { DOWN } else { pal.text_dim });
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            ui.label(egui::RichText::new(fmt_signed_money(pnl)).strong().monospace().color(pnl_c));
                            if let Some(r) = risk {
                                ui.label(egui::RichText::new(format!("{:+.2}R", pnl / r)).size(10.5).monospace().color(pal.text_dim));
                            }
                        });
                    }).response.interact(Sense::click());
                    if resp.clicked() {
                        *selected_trade = if is_open { None } else { Some(id.clone()) };
                    }
                    ui.label(
                        egui::RichText::new(format!("Entry {entry:.2} → Exit {exit:.2}"))
                            .size(10.5)
                            .monospace()
                            .color(pal.text_faint),
                    );
                    if is_open {
                        ui.add_space(5.0);
                        let entry_j = journal.entry(id.clone()).or_insert_with(|| JournalEntry {
                            trade_id: id.clone(),
                            session_id: active_session_id.to_string(),
                            setup: String::new(),
                            note: String::new(),
                            rating: 3,
                        });
                        ui.horizontal(|ui| {
                            ui.label(egui::RichText::new("Setup:").size(11.5).color(pal.text_dim));
                            if ui.add(egui::TextEdit::singleline(&mut entry_j.setup).hint_text("e.g. BOS pullback").desired_width(180.0)).changed() {
                                journal_changed = true;
                            }
                        });
                        ui.horizontal(|ui| {
                            ui.label(egui::RichText::new("Rating:").size(11.5).color(pal.text_dim));
                            for star in 1..=5u8 {
                                if theme::chip(ui, pal, &format!("{star}★"), entry_j.rating == star, 32.0) {
                                    entry_j.rating = star;
                                    journal_changed = true;
                                }
                            }
                        });
                        if ui.add(egui::TextEdit::multiline(&mut entry_j.note).hint_text("What went well or what to improve?").desired_rows(2).desired_width(f32::INFINITY)).changed() {
                            journal_changed = true;
                        }
                    }
                });
            ui.add_space(4.0);
        }
    });

    journal_changed
}

fn bar_row(ui: &mut egui::Ui, pal: Palette, label: &str, pnl: f64, count: u64) {
    let col = if pnl > 0.005 {
        UP
    } else if pnl < -0.005 {
        DOWN
    } else {
        pal.text_dim
    };
    ui.horizontal(|ui| {
        ui.label(egui::RichText::new(label).size(12.0).color(pal.text));
        ui.label(egui::RichText::new(format!("({count})")).size(11.0).color(pal.text_faint));
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            ui.label(egui::RichText::new(fmt_signed_money(pnl)).size(12.0).strong().monospace().color(col));
        });
    });
}

fn paint_curve(ui: &mut egui::Ui, pal: Palette, pts: &[f64], height: f32, is_equity: bool) {
    let desired = vec2(ui.available_width().max(120.0), height);
    let (resp, painter) = ui.allocate_painter(desired, Sense::hover());
    let rect = resp.rect;
    painter.rect_filled(rect, 6.0, pal.panel_hi);
    painter.rect_stroke(rect, 6.0, Stroke::new(1.0, pal.border), egui::StrokeKind::Inside);

    if pts.len() < 2 {
        painter.text(
            rect.center(),
            Align2::CENTER_CENTER,
            "Close trades to plot curve",
            FontId::proportional(12.0),
            pal.text_faint,
        );
        return;
    }

    let inner = rect.shrink2(vec2(10.0, 12.0));
    let mut lo = pts.iter().copied().fold(f64::INFINITY, f64::min);
    let mut hi = pts.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if (hi - lo).abs() < 1e-9 {
        lo -= 1.0;
        hi += 1.0;
    }
    let pad = (hi - lo) * 0.1;
    lo -= pad;
    hi += pad;
    let span = (hi - lo).max(1e-9);

    let to_pt = |i: usize, v: f64| {
        let fx = i as f32 / (pts.len() - 1).max(1) as f32;
        let fy = ((v - lo) / span) as f32;
        pos2(inner.left() + fx * inner.width(), inner.bottom() - fy * inner.height())
    };

    // Baseline (start balance for equity, 0% for drawdown)
    let base_v = if is_equity { pts[0] } else { 0.0 };
    if base_v >= lo && base_v <= hi {
        let by = to_pt(0, base_v).y;
        theme::dashed(&painter, pos2(inner.left(), by), pos2(inner.right(), by), Stroke::new(1.0, pal.text_faint));
    }

    let last_v = *pts.last().unwrap_or(&0.0);
    let line_col = if is_equity {
        if last_v >= pts[0] { UP } else { DOWN }
    } else {
        DOWN
    };

    let screen_pts: Vec<egui::Pos2> = pts.iter().enumerate().map(|(i, &v)| to_pt(i, v)).collect();
    // Translucent vertical fill strips for crisp software/GLES compatibility
    let base_y = if is_equity { to_pt(0, base_v).y.clamp(inner.top(), inner.bottom()) } else { inner.top() };
    for w in screen_pts.windows(2) {
        let p0 = w[0];
        let p1 = w[1];
        let mesh_col = line_col.gamma_multiply(0.14);
        let d0 = p0.y - base_y;
        let d1 = p1.y - base_y;
        if (d0 < 0.0 && d1 > 0.0) || (d0 > 0.0 && d1 < 0.0) {
            let t = ((base_y - p0.y) / (p1.y - p0.y)).clamp(0.0, 1.0);
            let mid = pos2(p0.x + t * (p1.x - p0.x), base_y);
            painter.add(egui::Shape::convex_polygon(
                vec![p0, mid, pos2(p0.x, base_y)],
                mesh_col,
                Stroke::NONE,
            ));
            painter.add(egui::Shape::convex_polygon(
                vec![mid, p1, pos2(p1.x, base_y)],
                mesh_col,
                Stroke::NONE,
            ));
        } else if d0.abs() > 1e-4 && d1.abs() > 1e-4 {
            painter.add(egui::Shape::convex_polygon(
                vec![p0, p1, pos2(p1.x, base_y), pos2(p0.x, base_y)],
                mesh_col,
                Stroke::NONE,
            ));
        } else if d0.abs() > 1e-4 {
            painter.add(egui::Shape::convex_polygon(
                vec![p0, p1, pos2(p0.x, base_y)],
                mesh_col,
                Stroke::NONE,
            ));
        } else if d1.abs() > 1e-4 {
            painter.add(egui::Shape::convex_polygon(
                vec![p0, p1, pos2(p1.x, base_y)],
                mesh_col,
                Stroke::NONE,
            ));
        }
    }
    painter.add(egui::Shape::line(screen_pts.clone(), Stroke::new(2.0, line_col)));

    // Labels
    painter.text(
        pos2(inner.left() + 2.0, inner.top() - 2.0),
        Align2::LEFT_TOP,
        if is_equity { fmt_money(hi) } else { format!("{hi:.1}%") },
        FontId::monospace(9.5),
        pal.text_faint,
    );
    painter.text(
        pos2(inner.left() + 2.0, inner.bottom() + 2.0),
        Align2::LEFT_BOTTOM,
        if is_equity { fmt_money(lo) } else { format!("{lo:.1}%") },
        FontId::monospace(9.5),
        pal.text_faint,
    );

    if let Some(hover) = resp.hover_pos().filter(|p| inner.contains(*p)) {
        let f = ((hover.x - inner.left()) / inner.width()).clamp(0.0, 1.0);
        let idx = (f * (pts.len() - 1) as f32).round() as usize;
        let pt = screen_pts[idx];
        painter.circle_filled(pt, 4.0, line_col);
        let txt = if is_equity {
            fmt_money(pts[idx])
        } else {
            format!("{:.2}%", pts[idx])
        };
        let label_pos = pos2(
            pt.x.clamp(inner.left() + 34.0, inner.right() - 34.0),
            (pt.y - 12.0).max(inner.top() + 8.0),
        );
        painter.text(label_pos, Align2::CENTER_BOTTOM, txt, FontId::monospace(10.0), pal.text);
    }
}
