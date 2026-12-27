//! Keys by the names people write, such as "Control+a".
use super::Said;

/// One key as the engine wants it, with the keys held down with it.
#[derive(Debug, PartialEq)]
pub(super) struct Key {
    pub name: String,
    pub code: String,
    pub number: u32,
    pub with: u8,
    pub text: String,
}
impl Key {
    pub fn from(keys: &str) -> Said<Self> {
        let bad =
            || "Give one key, such as Enter, Tab, Escape, ArrowDown, a or Control+a.".to_string();
        let mut parts: Vec<&str> = match keys.strip_suffix("++") {
            Some(held) => held.split('+').chain(["+"]).collect(),
            None if keys == "+" => vec!["+"],
            None => keys.split('+').map(str::trim).collect(),
        };
        let last = parts.pop().filter(|k| !k.is_empty()).ok_or_else(bad)?;
        let mut with = 0;
        for held in parts {
            with |= match held.to_ascii_lowercase().as_str() {
                "alt" => 1,
                "control" | "ctrl" => 2,
                "shift" => 8,
                _ => return Err(bad()),
            };
        }
        let named = |name: &str, number, text: &str| {
            (name.to_string(), name.to_string(), number, text.to_string())
        };
        let (name, code, number, text) = match last.to_ascii_lowercase().as_str() {
            "enter" | "return" => named("Enter", 13, "\r"),
            "tab" => named("Tab", 9, ""),
            "escape" | "esc" => named("Escape", 27, ""),
            "backspace" => named("Backspace", 8, ""),
            "delete" => named("Delete", 46, ""),
            "home" => named("Home", 36, ""),
            "end" => named("End", 35, ""),
            "pageup" => named("PageUp", 33, ""),
            "pagedown" => named("PageDown", 34, ""),
            "arrowleft" | "left" => named("ArrowLeft", 37, ""),
            "arrowup" | "up" => named("ArrowUp", 38, ""),
            "arrowright" | "right" => named("ArrowRight", 39, ""),
            "arrowdown" | "down" => named("ArrowDown", 40, ""),
            "space" => (" ".into(), "Space".into(), 32, " ".into()),
            _ => {
                let mut all = last.chars();
                let (Some(c), None) = (all.next(), all.next()) else {
                    return Err(bad());
                };
                let c = if with & 8 != 0 {
                    c.to_ascii_uppercase()
                } else {
                    c
                };
                let up = c.to_ascii_uppercase();
                let code = match up {
                    'A'..='Z' => format!("Key{up}"),
                    '0'..='9' => format!("Digit{up}"),
                    _ => String::new(),
                };
                let number = if up.is_ascii_alphanumeric() {
                    up as u32
                } else {
                    0
                };
                (c.to_string(), code, number, c.to_string())
            }
        };
        // The clipboard is the person's: what they copied is not for a page or an assistant.
        let clipboard = matches!((with, number), (2 | 10, 67 | 86 | 88 | 45) | (8, 45 | 46));
        if clipboard {
            return Err("The clipboard belongs to the person. Type the text instead.".into());
        }
        Ok(Self {
            // A key held with Control or Alt writes nothing.
            text: if with & 3 == 0 { text } else { String::new() },
            name,
            code,
            number,
            with,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_named_as_people_write_them() {
        let enter = Key::from("Enter").unwrap();
        assert_eq!((enter.number, enter.text.as_str()), (13, "\r"));
        let all = Key::from("ctrl+a").unwrap();
        assert_eq!(
            (all.with, all.code.as_str(), all.text.as_str()),
            (2, "KeyA", "")
        );
        assert_eq!(Key::from("Shift+a").unwrap().name, "A");
        assert_eq!(Key::from("+").unwrap().name, "+");
        assert_eq!(Key::from("Control++").unwrap().with, 2);
        for bad in ["", "Hyper+a", "abc", "Control+"] {
            assert!(Key::from(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_clipboard_stays_with_the_person() {
        for keys in ["Control+v", "Control+Shift+V", "Ctrl+C", "Control+x"] {
            assert!(Key::from(keys).unwrap_err().contains("clipboard"), "{keys}");
        }
        assert!(Key::from("v").is_ok());
        assert!(Key::from("Delete").is_ok());
    }
}
