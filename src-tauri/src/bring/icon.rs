//! The icon of another browser, from its own program, as Windows would draw it.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::HashMap;
use windows::{
    core::{HSTRING, PWSTR},
    Win32::{
        Foundation::{ERROR_SUCCESS, MAX_PATH},
        Graphics::Gdi::*,
        System::Registry::*,
        UI::{Shell::SHDefExtractIconW, WindowsAndMessaging::*},
    },
};

const SIZE: u32 = 64;
const LIST: &str = r"SOFTWARE\Clients\StartMenuInternet";

/// Every browser that told Windows about itself: its name there and where its icon is.
#[derive(Default)]
pub struct Icons {
    known: Option<Vec<(String, String)>>,
    made: HashMap<&'static str, Option<String>>,
}

fn names(root: HKEY) -> Vec<String> {
    let mut all = Vec::new();
    unsafe {
        let mut key = HKEY::default();
        if RegOpenKeyExW(root, &HSTRING::from(LIST), None, KEY_READ, &mut key) != ERROR_SUCCESS {
            return all;
        }
        for i in 0..64 {
            let mut name = [0u16; 256];
            let mut size = name.len() as u32;
            let got = RegEnumKeyExW(
                key,
                i,
                Some(PWSTR(name.as_mut_ptr())),
                &mut size,
                None,
                None,
                None,
                None,
            );
            if got != ERROR_SUCCESS {
                break;
            }
            all.push(String::from_utf16_lossy(&name[..size as usize]));
        }
        let _ = RegCloseKey(key);
    }
    all
}

fn value(root: HKEY, path: &str) -> Option<String> {
    let mut text = [0u16; 2048];
    let mut size = size_of_val(&text) as u32;
    let got = unsafe {
        RegGetValueW(
            root,
            &HSTRING::from(path),
            None,
            RRF_RT_REG_SZ,
            None,
            Some(text.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    let end = text.iter().position(|c| *c == 0)?;
    (got == ERROR_SUCCESS && end > 0).then(|| String::from_utf16_lossy(&text[..end]))
}

/// What a browser is called on Windows' list, in small letters.
fn called(id: &str) -> &'static [&'static str] {
    match id {
        "chrome" => &["google chrome"],
        "edge" => &["microsoft edge"],
        "firefox" => &["firefox"],
        "brave" => &["brave"],
        "operagx" => &["opera gx", "operagx"],
        "opera" => &["opera"],
        "vivaldi" => &["vivaldi"],
        "zen" => &["zen"],
        "helium" => &["helium"],
        "librewolf" => &["librewolf"],
        "waterfox" => &["waterfox"],
        "thorium" => &["thorium"],
        _ => &["chromium"],
    }
}

impl Icons {
    pub fn of(&mut self, id: &'static str) -> Option<String> {
        if let Some(made) = self.made.get(id) {
            return made.clone();
        }
        let known = self.known.get_or_insert_with(|| {
            let mut all = Vec::new();
            for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
                for key in names(root) {
                    let shown = value(root, &format!("{LIST}\\{key}")).unwrap_or_default();
                    let Some(icon) = value(root, &format!("{LIST}\\{key}\\DefaultIcon")) else {
                        continue;
                    };
                    all.push((format!("{key} {shown}").to_lowercase(), icon));
                }
            }
            all
        });
        let mut found = known.iter().filter(|(name, _)| {
            // Opera's name is also the front of its sister's.
            let sister = id == "opera" && name.contains("gx");
            !sister && called(id).iter().any(|word| name.starts_with(word))
        });
        let made = found.find_map(|(_, icon)| {
            let (path, index) = match icon.rsplit_once(',') {
                Some((path, n)) => (path, n.trim().parse().unwrap_or(0)),
                None => (icon.as_str(), 0),
            };
            draw(path.trim_matches('"'), index)
        });
        self.made.insert(id, made.clone());
        made
    }
}

fn draw(path: &str, index: i32) -> Option<String> {
    if path.len() >= MAX_PATH as usize {
        return None;
    }
    unsafe {
        let mut icon = HICON::default();
        SHDefExtractIconW(&HSTRING::from(path), index, 0, Some(&mut icon), None, SIZE)
            .ok()
            .ok()?;
        let pixels = read(icon);
        let _ = DestroyIcon(icon);
        let (width, height, rgba) = pixels?;
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.write_header().ok()?.write_image_data(&rgba).ok()?;
        Some(format!("data:image/png;base64,{}", STANDARD.encode(png)))
    }
}

unsafe fn read(icon: HICON) -> Option<(u32, u32, Vec<u8>)> {
    let mut parts = ICONINFO::default();
    GetIconInfo(icon, &mut parts).ok()?;
    let mut shape = BITMAP::default();
    GetObjectW(
        parts.hbmColor.into(),
        size_of::<BITMAP>() as i32,
        Some((&raw mut shape).cast()),
    );
    let (width, height) = (shape.bmWidth, shape.bmHeight);
    let mut out = None;
    if (1..=512).contains(&width) && (1..=512).contains(&height) {
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pixels = vec![0u8; (width * height * 4) as usize];
        let screen = GetDC(None);
        let lines = GetDIBits(
            screen,
            parts.hbmColor,
            0,
            height as u32,
            Some(pixels.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        ReleaseDC(None, screen);
        // An icon without see-through parts would come out as nothing at all.
        if lines == height && pixels.as_chunks::<4>().0.iter().any(|p| p[3] > 0) {
            for p in pixels.as_chunks_mut::<4>().0 {
                p.swap(0, 2);
            }
            out = Some((width as u32, height as u32, pixels));
        }
    }
    let _ = DeleteObject(parts.hbmColor.into());
    let _ = DeleteObject(parts.hbmMask.into());
    out
}
