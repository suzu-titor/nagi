#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // A sign-in took this for the browser. The link goes to the Nagi that waits for it.
    if nagi_lib::agent::signin::hand_over() {
        return;
    }
    match std::env::args().nth(1).as_deref() {
        Some(nagi_lib::agent::approval::FLAG) => return nagi_lib::agent::approval::run_bridge(),
        Some(nagi_lib::findings::FLAG) => return nagi_lib::findings::run_bridge(),
        Some(nagi_lib::browser::pdf::FLAG) => return nagi_lib::browser::pdf::run_reader(),
        _ => {}
    }
    nagi_lib::run()
}
