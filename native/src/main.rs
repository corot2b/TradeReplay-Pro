use backframe_native::App;

fn main() -> eframe::Result {
    let options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_title("Backframe")
            .with_inner_size([1280.0, 800.0])
            .with_min_inner_size([420.0, 560.0]),
        ..Default::default()
    };
    eframe::run_native(
        "Backframe",
        options,
        Box::new(|cc| Ok(Box::new(App::new(cc, None)))),
    )
}
