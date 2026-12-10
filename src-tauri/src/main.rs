// Esconde a janela de console extra no Windows (em release).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    claude_facil_lib::run()
}
