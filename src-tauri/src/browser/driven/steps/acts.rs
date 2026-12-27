//! The steps themselves: what a hand does on the page.
use super::*;

impl Hand<'_> {
    pub(super) fn open(&self, url: Url) -> Said<Did> {
        change(self.app, &self.who.thread, |p| {
            p.shown.loading = true;
            p.shown.error = None;
            p.shown.title.clear();
        });
        self.w.navigate(url).map_err(|e| silent(e.into()))?;
        let notes = self.settle()?;
        let failed = pages()
            .get(&self.who.thread)
            .is_some_and(|p| p.shown.error.is_some());
        if failed {
            return Ok(self.whereabouts(notes).saying(
                "Nothing answered at this address. If it is your own server, look whether it \
                 runs and at which port."
                    .into(),
            ));
        }
        self.read(0, FIRST_READ, "The page is open.", notes)
    }

    pub(super) fn read(
        &self,
        from: usize,
        most: usize,
        words: &str,
        notes: Vec<String>,
    ) -> Said<Did> {
        let told = self.script("read", Value::Null)?;
        let text = strip(told["text"].as_str().unwrap_or_default());
        let all = text.chars().count();
        let part: String = text.chars().skip(from).take(most).collect();
        let next = from + part.chars().count();
        let mut words = words.to_string();
        if next < all {
            words.push_str(&format!(
                " This is {} of {all} characters. Read on with offset {next}.",
                part.chars().count()
            ));
        }
        let scroll = &told["scroll"];
        let number = |key: &str| scroll[key].as_f64().unwrap_or(0.0).round();
        words.push_str(&format!(
            " It is {} pixels high, and the window shows {} of them from {} on.",
            number("all"),
            number("view"),
            number("top")
        ));
        if let Some(kind) = told["file"].as_str() {
            words.push_str(&format!(
                " It is a file of the kind {}.",
                json!(strip(kind))
            ));
        }
        Ok(Did {
            text: Some(part),
            ..self.whereabouts(notes).saying(words)
        })
    }

    pub(super) fn click(&self, part: &str) -> Said<Did> {
        let at = self.script("target", json!({ "ref": part }))?;
        let is = |key: &str| at[key] == true;
        if is("gone") {
            return Err(GONE.into());
        }
        if is("set") {
            return Err(
                "Clicking this opens a list of Windows, which you cannot see. Use \
                        browser_type with the entry or value you want."
                    .into(),
            );
        }
        if is("file") {
            return Err("Files cannot be chosen in this page.".into());
        }
        if is("disabled") {
            return Err("This part is disabled right now.".into());
        }
        if is("hidden") {
            return Err("This part cannot be seen right now, so it cannot be clicked.".into());
        }
        if let Some(over) = at["over"].as_str() {
            // The page's words, so they go with the rest of what is the page's.
            let over = strip(over).chars().take(120).collect::<String>();
            let note = format!("What lies over it: {}", json!(over));
            return Ok(self.whereabouts(vec![note]).saying(
                "Nothing was clicked, because something else lies over this part. Close that \
                 first, or scroll."
                    .into(),
            ));
        }
        self.mark(&at);
        self.check()?;
        let mouse = |kind: &str, buttons: u8| {
            let params = json!({
                "type": kind, "x": at["x"], "y": at["y"], "buttons": buttons,
                "button": if kind == "mouseMoved" { "none" } else { "left" },
                "clickCount": u8::from(kind != "mouseMoved"),
            });
            cdp(&self.w, "Input.dispatchMouseEvent", params).map_err(silent)
        };
        mouse("mouseMoved", 0)?;
        mouse("mousePressed", 1)?;
        mouse("mouseReleased", 0)?;
        let notes = self.settle()?;
        Ok(self.whereabouts(notes).saying("Clicked.".into()))
    }

    /// Shows whoever watches where the click goes.
    fn mark(&self, at: &Value) {
        let watched = pages().get(&self.who.thread).is_some_and(|p| p.on_screen);
        let ratio = at["ratio"].as_f64().filter(|r| *r > 0.1).unwrap_or(1.0);
        let of = |key: &str| at["spot"][key].as_f64().unwrap_or(0.0) / ratio;
        if !watched {
            return;
        }
        let (x, y) = (of("x"), of("y"));
        let (right, bottom) = (x + of("width"), y + of("height"));
        let colour = |a: f64| json!({"r": 224, "g": 150, "b": 30, "a": a});
        let _ = cdp(&self.w, "DOM.enable", json!({}));
        let _ = cdp(&self.w, "Overlay.enable", json!({}));
        let quad = json!({
            "quad": [x, y, right, y, right, bottom, x, bottom],
            "color": colour(0.18), "outlineColor": colour(0.9),
        });
        let _ = cdp(&self.w, "Overlay.highlightQuad", quad);
        std::thread::sleep(MARKED);
        let _ = cdp(&self.w, "Overlay.hideHighlight", json!({}));
    }

    pub(super) fn write(&self, part: &str, text: &str, enter: bool) -> Said<Did> {
        if text.chars().count() > MOST_TYPED {
            return Err(format!("Type at most {MOST_TYPED} characters at once."));
        }
        let told = self.script("fill", json!({ "ref": part, "text": text }))?;
        let mut words = "Typed it.".to_string();
        if told["gone"] == true {
            return Err(GONE.into());
        } else if told["disabled"] == true {
            return Err("This part cannot be changed right now.".into());
        } else if told["none"] == true {
            return Err("Nothing can be typed into this part.".into());
        } else if let Some(options) = told["options"].as_str() {
            let note = format!("The entries are: {}", strip(options));
            let words = "It has no entry like that, so nothing was chosen.";
            return Ok(self.whereabouts(vec![note]).saying(words.into()));
        } else if let Some(form) = told["form"].as_str() {
            let shape = match form {
                "date" => "2027-01-31",
                "time" => "14:30",
                "datetime-local" => "2027-01-31T14:30",
                "month" => "2027-01",
                "week" => "2027-W05",
                "color" => "#7a5c3e",
                _ => "a number within its limits",
            };
            return Err(format!("This field takes a value such as {shape}."));
        } else if told["done"] == true {
            words = "Chose it.".into();
        } else {
            self.check()?;
            if text.is_empty() {
                if told["empty"] != true {
                    self.press("Backspace")?;
                }
            } else {
                cdp(&self.w, "Input.insertText", json!({ "text": text })).map_err(silent)?;
            }
        }
        if enter {
            self.press("Enter")?;
            words.push_str(" Pressed Enter.");
        }
        let mut notes = self.settle()?;
        if !enter && told["ready"] == true {
            let now = self.script("value", json!({ "ref": part }))?;
            let now = now["value"].as_str();
            let same = |v: &str| v.replace("\r\n", "\n") == text.replace("\r\n", "\n");
            if let Some(other) = now.filter(|v| !same(v)) {
                let other: String = strip(other).chars().take(300).collect();
                notes.push(format!("The field now holds {}.", json!(other)));
            }
        }
        Ok(self.whereabouts(notes).saying(words))
    }

    pub(super) fn press(&self, keys: &str) -> Said<()> {
        let key = Key::from(keys)?;
        self.check()?;
        for kind in ["keyDown", "keyUp"] {
            let mut params = json!({
                "type": kind, "modifiers": key.with, "key": key.name, "code": key.code,
                "windowsVirtualKeyCode": key.number, "nativeVirtualKeyCode": key.number,
            });
            if kind == "keyDown" && !key.text.is_empty() {
                params["text"] = json!(key.text);
            }
            cdp(&self.w, "Input.dispatchKeyEvent", params).map_err(silent)?;
        }
        Ok(())
    }

    pub(super) fn scroll(&self, to: Option<To>, part: Option<&str>) -> Said<Did> {
        let told = self.script("scroll", json!({ "ref": part, "to": to }))?;
        if told["gone"] == true {
            return Err(GONE.into());
        }
        let words = match (told["moved"].as_i64(), told["left"].as_i64()) {
            (Some(0), _) => "It does not scroll any further that way.".into(),
            (Some(_), Some(left)) => format!("Scrolled. {left} pixels are left below."),
            _ => "It is in view now.".into(),
        };
        let notes = self.settle()?;
        Ok(self.whereabouts(notes).saying(words))
    }

    pub(super) fn wait(&self, text: Option<&str>, gone: bool, seconds: f64) -> Said<Did> {
        let end = Instant::now() + Duration::from_secs_f64(seconds.clamp(0.0, MOST_WAIT));
        let Some(text) = text else {
            self.pause(end.saturating_duration_since(Instant::now()))?;
            let notes = self.settle()?;
            return Ok(self.whereabouts(notes).saying("Waited.".into()));
        };
        loop {
            // Between two pages there is nothing to look at for a moment.
            let has = self.script("holds", json!(text)).map(|t| t["has"] == true);
            self.check()?;
            if has == Ok(!gone) {
                let words = if gone { "It is gone." } else { "It is there." };
                let notes = self.settle()?;
                return Ok(self.whereabouts(notes).saying(words.into()));
            }
            if Instant::now() >= end {
                let words = if gone {
                    "It is still there."
                } else {
                    "It did not come."
                };
                return Ok(self.whereabouts(vec![]).saying(words.into()));
            }
            self.pause(Duration::from_millis(250))?;
        }
    }

    pub(super) fn picture(&self) -> Said<Did> {
        self.check()?;
        let metrics = cdp(&self.w, "Page.getLayoutMetrics", json!({})).map_err(silent)?;
        let view = |key: &str| {
            let at = metrics.pointer(&format!("/cssVisualViewport/{key}"));
            at.and_then(Value::as_f64).unwrap_or(0.0)
        };
        let (width, height) = (view("clientWidth"), view("clientHeight"));
        if width < 1.0 || height < 1.0 {
            return Err(silent(failed()));
        }
        let scale = (MOST_SIDE / width.max(height)).min(1.0);
        let params = json!({"format": "jpeg", "quality": 80, "clip": {
            "x": view("pageX"), "y": view("pageY"), "width": width, "height": height, "scale": scale,
        }});
        let end = Instant::now() + WAIT;
        let taken = native::call_cdp(
            &self.w,
            "Page.captureScreenshot",
            &params,
            end,
            MOST_PICTURE,
        );
        let data = taken.map_err(silent)?["data"].as_str().map(str::to_owned);
        let words = format!("The page as it looks now, {width} by {height} pixels.");
        Ok(Did {
            picture: Some(data.ok_or_else(|| silent(failed()))?),
            ..self.whereabouts(vec![]).saying(words)
        })
    }
}
