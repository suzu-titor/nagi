//! Which keys are Build's own while its page is in front.

// On macOS the page keeps every key for now.
#![cfg_attr(target_os = "macos", allow(dead_code))]

/// Keys that mean something in Build. There they do what Build says, as the person sees it in
/// its menus; everywhere else they stay Nagi's.
const THEIRS: &[&str] = &[
    "ctrl+b",
    "ctrl+j",
    "ctrl+t",
    "ctrl+d",
    "ctrl+n",
    "ctrl+w",
    "ctrl+r",
    "ctrl+k",
    "ctrl+p",
    "ctrl+f",
    "ctrl+u",
    "ctrl+s",
    "ctrl+o",
    "ctrl+z",
    "ctrl+[",
    "ctrl+]",
    "ctrl+=",
    "ctrl+shift+=",
    "ctrl+-",
    "ctrl+0",
    "ctrl+enter",
    "ctrl+tab",
    "ctrl+shift+tab",
    "ctrl+alt+b",
    "ctrl+alt+e",
    "ctrl+alt+a",
    "ctrl+alt+n",
    "ctrl+alt+[",
    "ctrl+alt+]",
    "ctrl+shift+f6",
    "ctrl+f6",
    "f6",
    "shift+f6",
    "f3",
    "shift+f3",
    "f5",
    "alt+left",
    "alt+right",
    "alt+up",
];

/// Whether Build keeps a key that Nagi would take from any other page.
pub(super) fn is_theirs(combo: &str) -> bool {
    let digit = |start: &str| {
        combo
            .strip_prefix(start)
            .is_some_and(|key| key.len() == 1 && key.as_bytes()[0].is_ascii_digit())
    };
    // Nearly every letter with Ctrl and Shift is one of Build's.
    let letter = combo
        .strip_prefix("ctrl+shift+")
        .is_some_and(|key| key.len() == 1 && key.as_bytes()[0].is_ascii_lowercase());
    THEIRS.contains(&combo) || digit("ctrl+") || digit("ctrl+shift+") || letter
}

#[cfg(test)]
mod tests {
    use super::is_theirs;

    #[test]
    fn build_keeps_its_own_keys_and_leaves_nagi_the_way_out() {
        for combo in ["ctrl+k", "ctrl+1", "ctrl+shift+o", "ctrl+w", "ctrl+tab"] {
            assert!(is_theirs(combo), "{combo}");
        }
        for combo in [
            "alt+space",
            "ctrl+,",
            "f11",
            "ctrl+l",
            "ctrl+\\",
            "ctrl+alt+3",
        ] {
            assert!(!is_theirs(combo), "{combo}");
        }
    }
}
