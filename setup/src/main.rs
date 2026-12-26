//! nagi-setup.exe: the plain installer in a window worth looking at.
//!
//! It carries the plain one whole and runs it without a window, so there is one way of
//! installing and not two. Given any argument, such as /S, it only passes that on.
#![windows_subsystem = "windows"]

mod app;
mod colours;
mod ink;
mod install;
mod sea;
mod sky;
mod view;
mod window;

use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};

/// What stands after the program's own name, as it was written.
fn arguments() -> String {
    let line = unsafe { windows::Win32::System::Environment::GetCommandLineW().to_string() }
        .unwrap_or_default();
    let rest = match line.strip_prefix('"') {
        Some(quoted) => quoted.split_once('"').map(|(_, rest)| rest),
        None => line.split_once(' ').map(|(_, rest)| rest),
    };
    rest.unwrap_or_default().trim().to_owned()
}

fn main() {
    let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    #[cfg(feature = "pictures")]
    if std::env::args().nth(1).as_deref() == Some("--picture") {
        return window::picture(std::env::args().skip(2).collect());
    }
    let given = arguments();
    if !given.is_empty() {
        std::process::exit(install::plainly(&given));
    }
    if window::run().is_err() {
        // Nothing can be painted here. The plain one needs no graphics card.
        std::process::exit(install::plainly(""));
    }
}
