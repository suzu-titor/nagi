//! The words, the buttons and the wordmark, drawn over the sea.

use crate::view::{Button, Font, Kind, View, Words};
use std::{cell::RefCell, collections::HashMap};
use windows::{
    Win32::Graphics::{
        Direct2D::{Common::*, *},
        DirectWrite::*,
        Dxgi::{IDXGIDevice, IDXGISurface},
    },
    core::{Interface, Result, w},
};
use windows_numerics::{Matrix3x2, Vector2};

const NEWSREADER: &[u8] = include_bytes!("../art/newsreader.woff2");
const INTER: &[u8] = include_bytes!("../art/inter.woff2");
/// The wordmark of assets/brand/nagi.svg.
const NAGI: &str = include_str!("../art/nagi.path");
/// Its size there.
const NAGI_WIDTH: f32 = 358.1;

const PAPER: [f32; 3] = [0.968, 0.965, 0.953];
const INK: [f32; 3] = [0.078, 0.078, 0.075];

pub struct Ink {
    context: ID2D1DeviceContext,
    write: IDWriteFactory6,
    fonts: IDWriteFontCollection2,
    /// Reads the fonts from memory for as long as they are used.
    _loader: IDWriteInMemoryFontFileLoader,
    brush: ID2D1SolidColorBrush,
    nagi: ID2D1PathGeometry1,
    round: ID2D1StrokeStyle1,
    set: RefCell<HashMap<(Font, String), IDWriteTextLayout>>,
}

fn mixed(day: f32, night: [f32; 3], light: [f32; 3], alpha: f32) -> D2D1_COLOR_F {
    let c = |i: usize| night[i] + (light[i] - night[i]) * day;
    D2D1_COLOR_F {
        r: c(0),
        g: c(1),
        b: c(2),
        a: alpha,
    }
}

fn box_of([x, y, w, h]: [f32; 4]) -> D2D_RECT_F {
    D2D_RECT_F {
        left: x,
        top: y,
        right: x + w,
        bottom: y + h,
    }
}

fn round_box(rect: [f32; 4], radius: f32) -> D2D1_ROUNDED_RECT {
    D2D1_ROUNDED_RECT {
        rect: box_of(rect),
        radiusX: radius,
        radiusY: radius,
    }
}

/// Fonts that travel in this file, for the letters of the installer alone.
fn fonts(
    write: &IDWriteFactory6,
) -> Result<(IDWriteInMemoryFontFileLoader, IDWriteFontCollection2)> {
    unsafe {
        let loader = write.CreateInMemoryFontFileLoader()?;
        write.RegisterFontFileLoader(&loader)?;
        let set: IDWriteFontSetBuilder1 = write.CreateFontSetBuilder()?.cast()?;
        for font in [NEWSREADER, INTER] {
            let plain = write.UnpackFontFile(
                DWRITE_CONTAINER_TYPE_WOFF2,
                font.as_ptr() as _,
                font.len() as u32,
            )?;
            let size = plain.GetFileSize()?;
            let (mut start, mut held) = (std::ptr::null_mut(), std::ptr::null_mut());
            plain.ReadFileFragment(&mut start, 0, size, &mut held)?;
            let file = loader.CreateInMemoryFontFileReference(write, start as _, size as u32, None);
            plain.ReleaseFileFragment(held);
            set.AddFontFile(&file?)?;
        }
        let set = set.CreateFontSet()?;
        let all =
            write.CreateFontCollectionFromFontSet(&set, DWRITE_FONT_FAMILY_MODEL_TYPOGRAPHIC)?;
        Ok((loader, all))
    }
}

/// Reads the few commands the wordmark is written in: M, L, Q, C and Z, all absolute.
fn shape(factory: &ID2D1Factory1, path: &str) -> Result<ID2D1PathGeometry1> {
    unsafe {
        let made = factory.CreatePathGeometry()?;
        let pen = made.Open()?;
        pen.SetFillMode(D2D1_FILL_MODE_WINDING);
        let mut words = path.split_ascii_whitespace();
        let mut open = false;
        while let Some(command) = words.next() {
            let mut p = || {
                let mut n = || {
                    words
                        .next()
                        .and_then(|n| n.parse().ok())
                        .unwrap_or_default()
                };
                Vector2 { X: n(), Y: n() }
            };
            match command {
                "M" => {
                    pen.BeginFigure(p(), D2D1_FIGURE_BEGIN_FILLED);
                    open = true;
                }
                "L" => pen.AddLine(p()),
                "Q" => pen.AddQuadraticBezier(&D2D1_QUADRATIC_BEZIER_SEGMENT {
                    point1: p(),
                    point2: p(),
                }),
                "C" => pen.AddBezier(&D2D1_BEZIER_SEGMENT {
                    point1: p(),
                    point2: p(),
                    point3: p(),
                }),
                _ if open => {
                    pen.EndFigure(D2D1_FIGURE_END_CLOSED);
                    open = false;
                }
                _ => {}
            }
        }
        pen.Close()?;
        Ok(made)
    }
}

impl Ink {
    pub fn new(dxgi: &IDXGIDevice) -> Result<Self> {
        unsafe {
            let factory: ID2D1Factory1 =
                D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
            let device = factory.CreateDevice(dxgi)?;
            let context = device.CreateDeviceContext(D2D1_DEVICE_CONTEXT_OPTIONS_NONE)?;
            context.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
            let write: IDWriteFactory6 = DWriteCreateFactory(DWRITE_FACTORY_TYPE_ISOLATED)?;
            let (loader, fonts) = fonts(&write)?;
            let brush = context.CreateSolidColorBrush(&D2D1_COLOR_F::default(), None)?;
            let nagi = shape(&factory, NAGI)?;
            let round = factory.CreateStrokeStyle(
                &D2D1_STROKE_STYLE_PROPERTIES1 {
                    startCap: D2D1_CAP_STYLE_ROUND,
                    endCap: D2D1_CAP_STYLE_ROUND,
                    ..Default::default()
                },
                None,
            )?;
            Ok(Self {
                context,
                write,
                fonts,
                _loader: loader,
                brush,
                nagi,
                round,
                set: Default::default(),
            })
        }
    }

    /// Lets go of the picture it drew on, before that changes its size.
    pub fn rest(&self) {
        unsafe { self.context.SetTarget(None) };
    }

    fn layout(&self, font: Font, text: &str) -> Result<IDWriteTextLayout> {
        let key = (font, text.to_owned());
        if let Some(known) = self.set.borrow().get(&key) {
            return Ok(known.clone());
        }
        let (family, size, weight, line, spacing, wide) = match font {
            Font::Title => (w!("Newsreader 16pt"), 64.0, 400.0, 67.0, -1.4, 620.0),
            Font::Text => (w!("Inter"), 17.0, 400.0, 25.5, -0.1, 440.0),
            Font::Label => (w!("Inter"), 15.0, 560.0, 20.0, -0.05, 300.0),
            Font::Note => (w!("Inter"), 14.0, 400.0, 20.0, 0.0, 420.0),
        };
        let axis = |tag, value| DWRITE_FONT_AXIS_VALUE {
            axisTag: tag,
            value,
        };
        let layout = unsafe {
            let format = self.write.CreateTextFormat(
                family,
                &self.fonts,
                &[
                    axis(DWRITE_FONT_AXIS_TAG_WEIGHT, weight),
                    axis(DWRITE_FONT_AXIS_TAG_OPTICAL_SIZE, size),
                ],
                size,
                w!("en"),
            )?;
            let format: IDWriteTextFormat = format.cast()?;
            format.SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, line, line * 0.78)?;
            let text: Vec<u16> = text.encode_utf16().collect();
            let layout = self.write.CreateTextLayout(&text, &format, wide, 400.0)?;
            layout.cast::<IDWriteTextLayout1>()?.SetCharacterSpacing(
                0.0,
                spacing,
                0.0,
                DWRITE_TEXT_RANGE {
                    startPosition: 0,
                    length: text.len() as u32,
                },
            )?;
            layout
        };
        self.set.borrow_mut().insert(key, layout.clone());
        Ok(layout)
    }

    /// How wide and how tall these words come out.
    pub fn measure(&self, font: Font, text: &str) -> [f32; 2] {
        let mut found = DWRITE_TEXT_METRICS::default();
        match self.layout(font, text) {
            Ok(layout) if unsafe { layout.GetMetrics(&mut found) }.is_ok() => {
                [found.widthIncludingTrailingWhitespace, found.height]
            }
            _ => [0.0, 0.0],
        }
    }

    fn colour(&self, colour: D2D1_COLOR_F) -> &ID2D1SolidColorBrush {
        unsafe { self.brush.SetColor(&colour) };
        &self.brush
    }

    fn words(&self, view: &View, words: &Words) -> Result<()> {
        let layout = self.layout(words.font, &words.text)?;
        let strong = if words.font == Font::Note { 0.86 } else { 1.0 };
        let ink = self.colour(mixed(view.day, PAPER, INK, words.alpha * strong));
        let at = Vector2 {
            X: words.at[0],
            Y: words.at[1],
        };
        unsafe {
            self.context
                .DrawTextLayout(at, &layout, ink, D2D1_DRAW_TEXT_OPTIONS_NONE)
        };
        Ok(())
    }

    fn button(&self, view: &View, button: &Button) -> Result<()> {
        let c = &self.context;
        let [x, y, w, h] = button.at;
        let ink = |alpha: f32| mixed(view.day, PAPER, INK, alpha * button.alpha);
        let field = |alpha: f32| mixed(view.day, [1.0; 3], [1.0; 3], alpha * button.alpha);
        let warm = button.warm;
        unsafe {
            match button.kind {
                Kind::Main => {
                    c.FillRoundedRectangle(
                        &round_box(button.at, 13.0),
                        self.colour(mixed(
                            view.day,
                            [0.925 + 0.06 * warm; 3],
                            [0.122 + 0.07 * warm; 3],
                            button.alpha,
                        )),
                    );
                }
                Kind::Quiet => c.FillRoundedRectangle(
                    &round_box(button.at, 13.0),
                    self.colour(field(0.1 * warm + 0.22 * view.day * warm)),
                ),
                Kind::Minimise | Kind::Close => c.FillRoundedRectangle(
                    &round_box([x + 5.0, y + 3.0, w - 10.0, h - 6.0], 9.0),
                    self.colour(field((0.12 + 0.2 * view.day) * warm)),
                ),
            }
            let (cx, cy) = (x + w / 2.0, y + h / 2.0);
            let line = |a: [f32; 2], b: [f32; 2]| {
                let at = |p: [f32; 2]| Vector2 {
                    X: cx + p[0],
                    Y: cy + p[1],
                };
                c.DrawLine(at(a), at(b), self.colour(ink(0.92)), 1.1, &self.round);
            };
            match button.kind {
                Kind::Minimise => line([-5.0, 0.5], [5.0, 0.5]),
                Kind::Close => {
                    line([-4.8, -4.8], [4.8, 4.8]);
                    line([-4.8, 4.8], [4.8, -4.8]);
                }
                Kind::Main | Kind::Quiet => {
                    let layout = self.layout(Font::Label, &button.label)?;
                    let [wide, tall] = self.measure(Font::Label, &button.label);
                    let colour = match button.kind {
                        Kind::Main => mixed(view.day, INK, PAPER, button.alpha),
                        _ => ink(1.0),
                    };
                    c.DrawTextLayout(
                        Vector2 {
                            X: cx - wide / 2.0,
                            Y: cy - tall / 2.0,
                        },
                        &layout,
                        self.colour(colour),
                        D2D1_DRAW_TEXT_OPTIONS_NONE,
                    );
                }
            }
            if button.focus {
                let small = matches!(button.kind, Kind::Minimise | Kind::Close);
                let out = if small { -5.0 } else { 3.5 };
                c.DrawRoundedRectangle(
                    &round_box(
                        [x - out, y - out, w + 2.0 * out, h + 2.0 * out],
                        if small { 9.0 } else { 16.0 },
                    ),
                    self.colour(ink(1.0)),
                    2.0,
                    None,
                );
            }
        }
        Ok(())
    }

    pub fn draw(&self, surface: &IDXGISurface, view: &View) -> Result<()> {
        let c = &self.context;
        unsafe {
            let dpi = 96.0 * view.scale;
            let page = c.CreateBitmapFromDxgiSurface(
                surface,
                Some(&D2D1_BITMAP_PROPERTIES1 {
                    pixelFormat: D2D1_PIXEL_FORMAT {
                        format: crate::sea::FORMAT,
                        alphaMode: D2D1_ALPHA_MODE_IGNORE,
                    },
                    dpiX: dpi,
                    dpiY: dpi,
                    bitmapOptions: D2D1_BITMAP_OPTIONS_TARGET | D2D1_BITMAP_OPTIONS_CANNOT_DRAW,
                    ..Default::default()
                }),
            )?;
            c.SetTarget(&page);
            c.SetDpi(dpi, dpi);
            c.BeginDraw();
            let small = view.mark[2] / NAGI_WIDTH;
            c.SetTransform(&Matrix3x2 {
                M11: small,
                M22: small,
                M31: view.mark[0],
                M32: view.mark[1],
                ..Default::default()
            });
            c.FillGeometry(
                &self.nagi,
                self.colour(mixed(view.day, PAPER, INK, 1.0)),
                None,
            );
            c.SetTransform(&Matrix3x2::identity());
            for words in &view.words {
                self.words(view, words)?;
            }
            for button in &view.buttons {
                // A pressed one gives a little.
                let s = 1.0 - 0.025 * button.press;
                let (x, y) = (
                    button.at[0] + button.at[2] / 2.0,
                    button.at[1] + button.at[3] / 2.0,
                );
                c.SetTransform(&Matrix3x2 {
                    M11: s,
                    M22: s,
                    M31: x - x * s,
                    M32: y - y * s,
                    ..Default::default()
                });
                self.button(view, button)?;
            }
            c.SetTransform(&Matrix3x2::identity());
            let done = c.EndDraw(None, None);
            c.SetTarget(None);
            done
        }
    }
}
