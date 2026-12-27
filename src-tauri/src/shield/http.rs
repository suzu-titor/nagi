//! HTTPS GET for filter lists. Only the official hosts below may be asked, and
//! the request carries no cookies, no page address and nothing about the person.
use crate::error::{AppError, Result};

/// Hosts Nagi may ask when it updates lists. Nothing else.
pub const HOSTS: &[&str] = &[
    "easylist.to",
    "easylist-downloads.adblockplus.org",
    "ublockorigin.github.io",
    "pgl.yoyo.org",
    // One release of uBlock Origin, for its helper scripts, and where GitHub keeps its files.
    "github.com",
    "release-assets.githubusercontent.com",
];

pub const LIMIT: usize = 8 * 1024 * 1024;

fn unreachable() -> AppError {
    AppError::Unavailable("Couldn't reach the filter list. Check your connection.".into())
}

pub fn allowed(host: &str) -> bool {
    HOSTS.contains(&host)
}

/// Splits an https URL into host and path. Refuses anything else.
pub fn split_url(url: &str) -> Result<(String, String)> {
    let parsed = url::Url::parse(url).map_err(|_| AppError::Invalid("Bad list address.".into()))?;
    if parsed.scheme() != "https" {
        return Err(AppError::Forbidden(
            "Nagi only fetches lists over HTTPS.".into(),
        ));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::Invalid("Bad list address.".into()))?
        .to_owned();
    if !allowed(&host) {
        return Err(AppError::Forbidden("Nagi does not ask that server.".into()));
    }
    let mut path = parsed.path().to_owned();
    if let Some(query) = parsed.query() {
        path.push('?');
        path.push_str(query);
    }
    Ok((host, path))
}

/// What a server said: the file, or where else it is.
pub enum Answer {
    File(Vec<u8>),
    Elsewhere(String),
}

#[cfg(windows)]
pub fn get(host: &str, path: &str) -> Result<Answer> {
    use std::{
        ffi::c_void,
        time::{Duration, Instant},
    };
    use windows::{
        core::{w, HSTRING, PCWSTR},
        Win32::Networking::WinHttp::*,
    };

    if !allowed(host) {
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
            .ok_or_else(unreachable)
    };
    let failed = |_| unreachable();
    let deadline = Instant::now() + Duration::from_secs(25);

    unsafe {
        let session = handle(WinHttpOpen(
            w!("Nagi"),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        ))?;
        WinHttpSetTimeouts(session.0, 6_000, 6_000, 6_000, 12_000).map_err(failed)?;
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
        if status == 302 {
            let mut wide = [0u16; 4096];
            let mut size = size_of_val(&wide) as u32;
            WinHttpQueryHeaders(
                request.0,
                WINHTTP_QUERY_LOCATION,
                PCWSTR::null(),
                Some(wide.as_mut_ptr().cast()),
                &mut size,
                std::ptr::null_mut(),
            )
            .map_err(failed)?;
            let length = (size as usize / 2).min(wide.len());
            return Ok(Answer::Elsewhere(String::from_utf16_lossy(&wide[..length])));
        }
        if status != 200 {
            return Err(AppError::Unavailable(format!(
                "The filter list answered with error {status}."
            )));
        }

        let mut expected: Option<usize> = None;
        let mut length = 0u32;
        let mut length_size = 4u32;
        if WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some((&raw mut length).cast()),
            &mut length_size,
            std::ptr::null_mut(),
        )
        .is_ok()
        {
            expected = Some(length as usize);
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
                return Err(unreachable());
            }
        }
        if let Some(want) = expected {
            if body.len() != want {
                return Err(AppError::Unavailable(
                    "The filter list download was cut off.".into(),
                ));
            }
        }
        Ok(Answer::File(body))
    }
}

#[cfg(not(windows))]
pub fn get(host: &str, path: &str) -> Result<Answer> {
    if !allowed(host) {
        return Err(AppError::Forbidden("Nagi does not ask that server.".into()));
    }
    let url = format!("https://{host}{path}");
    let (status, location, body) = crate::http_unix::get(
        &url,
        std::time::Duration::from_secs(25),
        LIMIT,
        false,
        unreachable,
    )?;
    if status == 302 {
        return Ok(Answer::Elsewhere(location.unwrap_or_default()));
    }
    if status != 200 {
        return Err(AppError::Unavailable(format!(
            "The filter list answered with error {status}."
        )));
    }
    Ok(Answer::File(body))
}

pub fn get_url(url: &str) -> Result<Vec<u8>> {
    let (host, path) = split_url(url)?;
    let next = match get(&host, &path)? {
        Answer::File(body) => return Ok(body),
        Answer::Elsewhere(next) => next,
    };
    // Once, and only to a host that may be asked anyway.
    let (host, path) = split_url(&next)?;
    match get(&host, &path)? {
        Answer::File(body) => Ok(body),
        Answer::Elsewhere(_) => Err(unreachable()),
    }
}
