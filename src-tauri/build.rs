fn main() {
    println!("cargo::rerun-if-env-changed=NAGI_DISPLAY_NAME");
    let windows = tauri_build::WindowsAttributes::new().app_manifest(include_str!("app.manifest"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("Tauri's build step failed");
}
