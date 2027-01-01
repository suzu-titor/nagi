//! The keys a page hands to Nagi. A page has the keyboard in its own webview, so it
//! keeps every key but the combos named here. The interface decides what they do
//! (`src/features/shell/shortcuts.ts`) and sends the list whenever the person changes it.

use crate::error::{AppError, Result};
use std::{collections::HashSet, sync::RwLock};
use tauri::State;

/// The keys Nagi comes with, forwarded until the interface has sent its own list.
pub const DEFAULTS: &[&str] = &[
    "ctrl+l",
    "alt+left",
    "alt+right",
    "ctrl+r",
    "f5",
    "ctrl+h",
    "ctrl+shift+o",
    "ctrl+t",
    "ctrl+shift+n",
    "ctrl+w",
    "ctrl+shift+t",
    "ctrl+shift+m",
    "ctrl+tab",
    "ctrl+shift+tab",
    "ctrl+k",
    "ctrl+j",
    "ctrl+shift+j",
    "ctrl+\\",
    "ctrl+b",
    "f6",
    "shift+f6",
    "f11",
    "alt+space",
    "ctrl+,",
    "ctrl+1",
    "ctrl+2",
    "ctrl+3",
    "ctrl+4",
    "ctrl+5",
    "ctrl+6",
    "ctrl+7",
    "ctrl+8",
    "ctrl+9",
    // The modes, and back to the one before.
    "ctrl+shift+1",
    "ctrl+shift+2",
    "ctrl+shift+3",
    "ctrl+shift+4",
    "ctrl+shift+5",
    "ctrl+shift+6",
    "ctrl+shift+7",
    "ctrl+shift+8",
    "ctrl+shift+9",
    "ctrl+shift+`",
    // The application rail.
    "ctrl+alt+0",
    "ctrl+alt+1",
    "ctrl+alt+2",
    "ctrl+alt+3",
    "ctrl+alt+4",
    "ctrl+alt+5",
    "ctrl+alt+6",
    "ctrl+alt+7",
    "ctrl+alt+8",
    "ctrl+alt+9",
    // Finding on a page, and its size.
    "ctrl+f",
    "f3",
    "shift+f3",
    "ctrl+=",
    "ctrl+shift+=",
    "ctrl+-",
    "ctrl+0",
];

/// The ones among them that WebView2 also answers itself. An app and a PDF keep them.
pub const TOOLS: &[&str] = &[
    "ctrl+f",
    "f3",
    "shift+f3",
    "ctrl+=",
    "ctrl+shift+=",
    "ctrl+-",
    "ctrl+0",
];

const MOST: usize = 200;
const LONGEST: usize = 40;

#[derive(Default)]
struct Keys {
    all: HashSet<String>,
    tools: HashSet<String>,
}

pub struct Forwarded(RwLock<Keys>);

impl Default for Forwarded {
    fn default() -> Self {
        let named = |list: &[&str]| list.iter().map(|&c| c.to_owned()).collect();
        Self(RwLock::new(Keys {
            all: named(DEFAULTS),
            tools: named(TOOLS),
        }))
    }
}

impl Forwarded {
    pub fn has(&self, combo: &str) -> bool {
        let keys = self.0.read().unwrap_or_else(|e| e.into_inner());
        keys.all.contains(combo)
    }

    /// Whether it finds or zooms on the page it was pressed in.
    pub fn is_tool(&self, combo: &str) -> bool {
        let keys = self.0.read().unwrap_or_else(|e| e.into_inner());
        keys.tools.contains(combo)
    }

    pub fn set(&self, combos: Vec<String>, tools: Vec<String>) -> Result<()> {
        if combos.len() > MOST || tools.len() > MOST || combos.iter().any(|c| !forwardable(c)) {
            return Err(AppError::Invalid("Those are not keys Nagi can use.".into()));
        }
        *self.0.write().unwrap_or_else(|e| e.into_inner()) = Keys {
            all: combos.into_iter().collect(),
            tools: tools.into_iter().collect(),
        };
        Ok(())
    }
}

/// A page must keep its typing: only chords with Ctrl or Alt, and function keys.
fn forwardable(combo: &str) -> bool {
    let function = combo
        .rsplit('+')
        .next()
        .and_then(|key| key.strip_prefix('f'))
        .is_some_and(|n| n.parse::<u8>().is_ok_and(|n| (1..=24).contains(&n)));
    combo.len() <= LONGEST && (function || combo.starts_with("ctrl+") || combo.starts_with("alt+"))
}

/// Names a key that has just gone down in a page. Asks Windows what else is held down, so only
/// on the thread that got the key.
#[cfg(windows)]
pub fn pressed(key: u32) -> Option<String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::*;
    let down = |k: VIRTUAL_KEY| unsafe { GetKeyState(k.0 as i32) } < 0;
    // Ctrl with the right Alt is AltGr, which types characters.
    let altgr = down(VK_CONTROL) && down(VK_RMENU);
    if down(VK_LWIN) || down(VK_RWIN) || altgr {
        return None;
    }
    combo_name(key, down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU))
}

/// The key that a US keyboard has in the same place, for those that move with the layout. Plus and
/// minus are meant wherever they are, and so are letters and digits.
pub(crate) fn by_place(key: u32, scan: u32) -> u32 {
    if !matches!(key, 0xba | 0xbc | 0xbe..=0xc0 | 0xdb..=0xdf | 0xe2) {
        return key;
    }
    match scan {
        0x0c => 0xbd,
        0x0d => 0xbb,
        0x1a => 0xdb,
        0x1b => 0xdd,
        0x27 => 0xba,
        0x28 => 0xde,
        0x29 => 0xc0,
        0x2b => 0xdc,
        0x33 => 0xbc,
        0x34 => 0xbe,
        0x35 => 0xbf,
        _ => key,
    }
}

/// The key pressed on a page, as `combo_name` takes it.
#[cfg(all(windows, not(feature = "cef")))]
pub fn key_of(
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2AcceleratorKeyPressedEventArgs,
) -> windows::core::Result<u32> {
    let (mut key, mut place) = (0, Default::default());
    unsafe {
        args.VirtualKey(&mut key)?;
        args.PhysicalKeyStatus(&mut place)?;
    }
    Ok(by_place(key, place.ScanCode))
}

/// Names a key press as the interface does, such as "ctrl+shift+t".
pub fn combo_name(key: u32, ctrl: bool, shift: bool, alt: bool) -> Option<String> {
    let name: String = match key {
        0x30..=0x39 | 0x41..=0x5a => char::from_u32(key)?.to_ascii_lowercase().into(),
        // The number pad's digits.
        0x60..=0x69 => (key - 0x60).to_string(),
        0x70..=0x87 => format!("f{}", key - 0x6f),
        0x08 => "backspace".into(),
        0x09 => "tab".into(),
        0x0d => "enter".into(),
        0x1b => "escape".into(),
        0x20 => "space".into(),
        0x21 => "pageup".into(),
        0x22 => "pagedown".into(),
        0x23 => "end".into(),
        0x24 => "home".into(),
        0x25 => "left".into(),
        0x26 => "up".into(),
        0x27 => "right".into(),
        0x28 => "down".into(),
        0x2d => "insert".into(),
        0x2e => "delete".into(),
        0xba => ";".into(),
        // The number pad's plus and minus are the ones above the letters.
        0xbb | 0x6b => "=".into(),
        0xbc => ",".into(),
        0xbd | 0x6d => "-".into(),
        0xbe => ".".into(),
        0xbf => "/".into(),
        0xc0 => "`".into(),
        0xdb => "[".into(),
        0xdc => "\\".into(),
        0xdd => "]".into(),
        0xde => "'".into(),
        _ => return None,
    };
    let mut combo = String::new();
    for (held, word) in [(ctrl, "ctrl+"), (alt, "alt+"), (shift, "shift+")] {
        if held {
            combo.push_str(word);
        }
    }
    combo.push_str(&name);
    Some(combo)
}

#[tauri::command]
pub fn keys_forward(
    forwarded: State<'_, Forwarded>,
    combos: Vec<String>,
    tools: Vec<String>,
) -> Result<()> {
    forwarded.set(combos, tools)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_keys_as_the_interface_does() {
        let name = |key, ctrl, shift, alt| combo_name(key, ctrl, shift, alt);
        assert_eq!(
            name(0x4a, true, false, false).as_deref(),
            Some("ctrl+j"),
            "a letter"
        );
        assert_eq!(
            name(0x54, true, true, false).as_deref(),
            Some("ctrl+shift+t")
        );
        assert_eq!(
            name(9, true, true, false).as_deref(),
            Some("ctrl+shift+tab")
        );
        assert_eq!(name(0x25, false, false, true).as_deref(), Some("alt+left"));
        assert_eq!(name(0x74, false, false, false).as_deref(), Some("f5"));
        assert_eq!(name(0x75, false, true, false).as_deref(), Some("shift+f6"));
        assert_eq!(name(0xdc, true, false, false).as_deref(), Some("ctrl+\\"));
        assert_eq!(name(0xbc, true, false, false).as_deref(), Some("ctrl+,"));
        assert_eq!(name(0x6b, true, false, false).as_deref(), Some("ctrl+="));
        assert_eq!(name(0x6d, true, false, false).as_deref(), Some("ctrl+-"));
        assert_eq!(name(0x61, true, false, false).as_deref(), Some("ctrl+1"));
        assert_eq!(name(0x32, true, false, true).as_deref(), Some("ctrl+alt+2"));
        assert_eq!(
            name(0x20, true, true, true).as_deref(),
            Some("ctrl+alt+shift+space")
        );
        assert_eq!(
            name(0x11, true, false, false),
            None,
            "Ctrl alone is no combo"
        );
    }

    #[test]
    fn a_key_that_moves_with_the_layout_is_known_by_its_place() {
        let german = |key, scan| combo_name(by_place(key, scan), true, false, false);
        assert_eq!(german(0xbf, 0x2b).as_deref(), Some("ctrl+\\"), "#");
        assert_eq!(german(0xdc, 0x29).as_deref(), Some("ctrl+`"), "^");
        assert_eq!(german(0xbd, 0x35).as_deref(), Some("ctrl+-"));
        assert_eq!(german(0xbb, 0x1b).as_deref(), Some("ctrl+="));
        assert_eq!(german(0x5a, 0x15).as_deref(), Some("ctrl+z"));
    }

    #[test]
    fn a_page_keeps_everything_that_was_not_asked_for() {
        let forwarded = Forwarded::default();
        assert!(forwarded.has("ctrl+t") && !forwarded.has("ctrl+c"));
        forwarded
            .set(vec!["ctrl+shift+y".into(), "f8".into()], vec!["f8".into()])
            .unwrap();
        assert!(forwarded.has("ctrl+shift+y") && forwarded.has("f8"));
        assert!(
            !forwarded.has("ctrl+t"),
            "a changed key stops being forwarded"
        );
        assert!(forwarded.is_tool("f8") && !forwarded.is_tool("ctrl+f"));
    }

    #[test]
    fn typing_can_never_be_taken_from_a_page() {
        let forwarded = Forwarded::default();
        for bad in ["a", "shift+a", "enter", "f25", ""] {
            assert!(forwarded.set(vec![bad.into()], vec![]).is_err(), "{bad}");
        }
        assert!(forwarded
            .set(vec!["ctrl+a".into(); MOST + 1], vec![])
            .is_err());
        assert!(forwarded.has("ctrl+t"), "a refused list changes nothing");
    }
}
