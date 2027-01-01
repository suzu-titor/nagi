//! Compiles the shader, and takes in the plain installer this program carries.
//!
//! NAGI_SETUP is the path of that installer, NAGI_SIZE the size of all that it puts
//! in place, NAGI_LARGEST the file of it that takes the longest and NAGI_LARGEST_SIZE its size.
//! Without them the program builds and paints, and says that it has nothing to install.

use std::{env, fs, path::Path};
use windows::{
    Win32::Graphics::Direct3D::Fxc::{D3DCOMPILE_OPTIMIZATION_LEVEL3, D3DCompile},
    core::PCSTR,
};

fn shader(source: &str, entry: &[u8], target: &[u8], out: &Path) {
    let (mut code, mut said) = (None, None);
    let text = |blob: &windows::Win32::Graphics::Direct3D::ID3DBlob| unsafe {
        std::slice::from_raw_parts(blob.GetBufferPointer() as *const u8, blob.GetBufferSize())
            .to_vec()
    };
    let done = unsafe {
        D3DCompile(
            source.as_ptr() as _,
            source.len(),
            PCSTR(c"sea.hlsl".as_ptr() as _),
            None,
            None,
            PCSTR(entry.as_ptr()),
            PCSTR(target.as_ptr()),
            D3DCOMPILE_OPTIMIZATION_LEVEL3,
            0,
            &mut code,
            Some(&mut said),
        )
    };
    if done.is_err() {
        let said = said.map(|s| String::from_utf8_lossy(&text(&s)).into_owned());
        panic!("sea.hlsl: {}", said.unwrap_or_default());
    }
    fs::write(out, text(&code.unwrap())).unwrap();
}

fn main() {
    let out = env::var("OUT_DIR").unwrap();
    let out = Path::new(&out);
    println!("cargo::rerun-if-changed=src/sea.hlsl");
    let source = fs::read_to_string("src/sea.hlsl").unwrap();
    shader(&source, b"corners\0", b"vs_4_0\0", &out.join("corners.cso"));
    shader(&source, b"paint\0", b"ps_4_0\0", &out.join("paint.cso"));

    println!("cargo::rerun-if-env-changed=NAGI_VERSION");
    println!("cargo::rerun-if-changed=../src-tauri/tauri.conf.json");
    let config = fs::read_to_string("../src-tauri/tauri.conf.json").unwrap();
    let version = env::var("NAGI_VERSION").unwrap_or_else(|_| {
        config
            .split("\"version\": \"")
            .nth(1)
            .and_then(|rest| rest.split('"').next())
            .expect("a version in tauri.conf.json")
            .into()
    });
    println!("cargo::rustc-env=NAGI_VERSION={version}");
    let display_name = env::var("NAGI_DISPLAY_NAME")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Nagi".into());
    println!("cargo::rerun-if-env-changed=NAGI_DISPLAY_NAME");
    println!("cargo::rustc-env=NAGI_DISPLAY_NAME={display_name}");
    for (name, usual) in [
        ("NAGI_SIZE", "0"),
        ("NAGI_NAME", "nagi"),
        ("NAGI_LARGEST", "nagi.exe"),
        ("NAGI_LARGEST_SIZE", "0"),
    ] {
        println!("cargo::rerun-if-env-changed={name}");
        println!(
            "cargo::rustc-env={name}={}",
            env::var(name).unwrap_or(usual.into())
        );
    }
    println!("cargo::rerun-if-env-changed=NAGI_SETUP");
    let inside = env::var("NAGI_SETUP").map(|path| {
        println!("cargo::rerun-if-changed={path}");
        fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
    });
    fs::write(out.join("inside.exe"), inside.unwrap_or_default()).unwrap();

    let mut about = winresource::WindowsResource::new();
    about
        .set_icon("../src-tauri/icons/icon.ico")
        .set_manifest_file("setup.manifest")
        .set("ProductName", &display_name)
        .set("FileDescription", &format!("Installs {display_name}"))
        .set("OriginalFilename", "nagi-setup.exe")
        .set("ProductVersion", &version)
        .set("FileVersion", &version);
    let mut parts = version
        .split('.')
        .map(|p| p.parse::<u64>().unwrap_or_default());
    let mut part = || parts.next().unwrap_or_default();
    let number = part() << 48 | part() << 32 | part() << 16;
    about
        .set_version_info(winresource::VersionInfo::FILEVERSION, number)
        .set_version_info(winresource::VersionInfo::PRODUCTVERSION, number);
    println!("cargo::rerun-if-changed=setup.manifest");
    about.compile().unwrap();
}
