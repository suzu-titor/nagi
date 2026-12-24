#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().nth(1).as_deref() == Some(nagi_lib::agent::approval::FLAG) {
        return nagi_lib::agent::approval::run_bridge();
    }
    nagi_lib::run()
}
