//! One moment of the window, as the painter is told about it. All in the window's own pixels.

pub const WIDTH: f32 = 960.0;
pub const HEIGHT: f32 = 620.0;
/// Where the sea begins.
pub const HORIZON: f32 = 442.0;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Font {
    Title,
    Text,
    Label,
    Note,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Main,
    Quiet,
    Minimise,
    Close,
}

pub struct Words {
    pub font: Font,
    pub text: String,
    pub at: [f32; 2],
    pub alpha: f32,
}

pub struct Button {
    pub kind: Kind,
    pub label: String,
    /// Left, top, width, height.
    pub at: [f32; 4],
    pub alpha: f32,
    /// How far the pointer has warmed it, and how far it is pressed.
    pub warm: f32,
    pub press: f32,
    pub focus: bool,
}

pub struct View {
    /// Real pixels to one of the window's.
    pub scale: f32,
    pub time: f32,
    pub wind: f32,
    /// 0 is night, 1 the dawn that Nagi's welcome opens with.
    pub dawn: f32,
    pub dark_windows: bool,
    /// How far the line of light has come and how bright it is, then a lone gleam's place and light.
    pub light: [f32; 4],
    /// Rings on the water: place, age, strength.
    pub rings: [[f32; 4]; 8],
    /// From the ink of the night, 0, to that of the day.
    pub day: f32,
    /// The wordmark's left, top and width.
    pub mark: [f32; 3],
    pub words: Vec<Words>,
    pub buttons: Vec<Button>,
}
