#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if !nagi_lib::side_job() {
        nagi_lib::run()
    }
}
