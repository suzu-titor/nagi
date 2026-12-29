use serde::{ser::SerializeStruct, Serialize, Serializer};

pub type Result<T> = std::result::Result<T, AppError>;

/// Errors that cross IPC as `{ code, message }`. Messages are shown to people,
/// so they must be plain and must not contain secrets.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Forbidden(String),
    #[error("This file changed on disk since you opened it.")]
    ChangedOnDisk,
    #[error("Allow this project to run code first.")]
    Untrusted,
    #[error("The page changed while Nagi was reading it. Try again.")]
    PageChanged,
    #[error("Nagi can't read text from this page. Select some text and copy it into your question instead.")]
    Unreadable,
    /// The person turned reading off for this site.
    #[error("Reading is off for this site.")]
    NotAllowed,
    #[error("{0}")]
    CannotRead(Unread),
    #[error("{0}")]
    Unavailable(String),
    /// The assistant that was asked for can't take a message yet. No other one took its place.
    #[error("{0}")]
    AssistantNotReady(String),
    #[error("Nagi could not read or write its saved data: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Internal(String),
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "not_found",
            Self::Invalid(_) => "invalid",
            Self::Forbidden(_) => "forbidden",
            Self::ChangedOnDisk => "changed_on_disk",
            Self::Untrusted => "untrusted",
            Self::PageChanged => "page_changed",
            Self::Unreadable => "unreadable",
            Self::NotAllowed => "not_allowed",
            Self::CannotRead(why) => why.code(),
            Self::Unavailable(_) => "unavailable",
            Self::AssistantNotReady(_) => "assistant_not_ready",
            Self::Database(_) => "database",
            Self::Io(_) => "io",
            Self::Internal(_) => "internal",
        }
    }
}

/// Why a page that is there gives no text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Unread {
    #[error("This PDF is made of pictures of its pages, so it has no text to read.")]
    ScannedPdf,
    #[error("This PDF needs a password, so Nagi can't read it.")]
    LockedPdf,
    #[error("This PDF is too large for Nagi to read.")]
    LargePdf,
    #[error("Nagi could not read this PDF.")]
    BadPdf,
    #[error("Nagi can't see what is selected in a PDF.")]
    PdfSelection,
    #[error("This site is checking that you are a person. Finish its check, then try again.")]
    PersonCheck,
    #[error("This tab is showing a safety warning, not the site.")]
    WarningPage,
}

impl Unread {
    fn code(self) -> &'static str {
        match self {
            Self::ScannedPdf => "pdf_scanned",
            Self::LockedPdf => "pdf_locked",
            Self::LargePdf => "pdf_large",
            Self::BadPdf => "pdf_damaged",
            Self::PdfSelection => "pdf_selection",
            Self::PersonCheck => "person_check",
            Self::WarningPage => "warning_page",
        }
    }
}

impl From<tauri::Error> for AppError {
    fn from(e: tauri::Error) -> Self {
        Self::Internal(e.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        Self::Invalid(e.to_string())
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        let mut out = s.serialize_struct("AppError", 2)?;
        out.serialize_field("code", self.code())?;
        out.serialize_field("message", &self.to_string())?;
        out.end()
    }
}
