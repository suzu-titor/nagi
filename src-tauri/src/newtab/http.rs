//! One small HTTPS GET through Windows' own client, which brings the system's
//! certificates and proxy. Used for the weather and nothing else.
use crate::error::{AppError, Result};

/// The only hosts that can be asked.
pub const PLACES_HOST: &str = "geocoding-api.open-meteo.com";
pub const FORECAST_HOST: &str = "api.open-meteo.com";

const LIMIT: usize = 256 * 1024;

fn unreachable_service() -> AppError {
    AppError::Unavailable("Couldn't reach Open-Meteo. Check your connection.".into())
}

#[cfg(windows)]
pub fn get(host: &str, path: &str) -> Result<String> {
    use std::{
        ffi::c_void,
        time::{Duration, Instant},
    };
    use windows::{
        core::{w, HSTRING, PCWSTR},
        Win32::Networking::WinHttp::*,
    };

    if host != PLACES_HOST && host != FORECAST_HOST {
        return Err(AppError::Forbidden("Nagi does not ask that server.".into()));
    }

    struct Handle(*mut c_void);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                let _ = WinHttpCloseHandle(self.0);
            }
        }
    }
    let handle = |raw: *mut c_void| {
        (!raw.is_null())
            .then(|| Handle(raw))
            .ok_or_else(unreachable_service)
    };
    let failed = |_| unreachable_service();
    let deadline = Instant::now() + Duration::from_secs(12);

    // SAFETY: every handle is checked, outlives its children and is closed once.
    unsafe {
        let session = handle(WinHttpOpen(
            w!("Nagi"),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        ))?;
        WinHttpSetTimeouts(session.0, 4_000, 4_000, 4_000, 6_000).map_err(failed)?;
        let connection = handle(WinHttpConnect(
            session.0,
            &HSTRING::from(host),
            INTERNET_DEFAULT_HTTPS_PORT,
            0,
        ))?;
        let request = handle(WinHttpOpenRequest(
            connection.0,
            w!("GET"),
            &HSTRING::from(path),
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            WINHTTP_FLAG_SECURE,
        ))?;
        // No cookies and no following anywhere else.
        let off = (WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_REDIRECTS).to_ne_bytes();
        WinHttpSetOption(Some(request.0), WINHTTP_OPTION_DISABLE_FEATURE, Some(&off))
            .map_err(failed)?;
        WinHttpSendRequest(request.0, None, None, 0, 0, 0).map_err(failed)?;
        WinHttpReceiveResponse(request.0, std::ptr::null_mut()).map_err(failed)?;

        let mut status = 0u32;
        let mut size = 4u32;
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some((&raw mut status).cast()),
            &mut size,
            std::ptr::null_mut(),
        )
        .map_err(failed)?;
        if status != 200 {
            return Err(AppError::Unavailable(format!(
                "Open-Meteo answered with error {status}. Try again later."
            )));
        }

        let mut body = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            let mut read = 0u32;
            WinHttpReadData(
                request.0,
                chunk.as_mut_ptr().cast(),
                chunk.len() as u32,
                &mut read,
            )
            .map_err(failed)?;
            if read == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..read as usize]);
            if body.len() > LIMIT || Instant::now() > deadline {
                return Err(unreachable_service());
            }
        }
        String::from_utf8(body).map_err(|_| unreachable_service())
    }
}

#[cfg(not(windows))]
pub fn get(host: &str, path: &str) -> Result<String> {
    if host != PLACES_HOST && host != FORECAST_HOST {
        return Err(AppError::Forbidden("Nagi does not ask that server.".into()));
    }
    let url = format!("https://{host}{path}");
    let (status, _, body) = crate::http_unix::get(
        &url,
        std::time::Duration::from_secs(12),
        LIMIT,
        false,
        unreachable_service,
    )?;
    if status != 200 {
        return Err(AppError::Unavailable(format!(
            "Open-Meteo answered with error {status}. Try again later."
        )));
    }
    String::from_utf8(body).map_err(|_| unreachable_service())
}

/// A value that can sit in a query string, whatever was typed.
pub fn encode(text: &str) -> String {
    url::form_urlencoded::byte_serialize(text.as_bytes()).collect()
}
