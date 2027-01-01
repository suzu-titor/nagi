fn main() {
    println!("cargo::rerun-if-env-changed=NAGI_DISPLAY_NAME");
    tauri_build::try_build(
        tauri_build::Attributes::new().capabilities_path_pattern("../src-tauri/capabilities/**/*"),
    )
    .expect("Nagi's build settings are not valid");
}
