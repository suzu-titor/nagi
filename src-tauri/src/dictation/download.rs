use super::SIZE;
use crate::error::{AppError, Result};

fn unreachable() -> AppError {
    AppError::Unavailable("Could not download Whisper. Check your connection and try again.".into())
}

// WinHTTP follows the repository's HTTPS redirect to signed storage. No cookies.
#[cfg(windows)]
pub fn fetch(mut progress: impl FnMut(usize) -> Result<()>) -> Result<Vec<u8>> {
    let host = "huggingface.co";
    let path = "/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin";
    use std::{
        ffi::c_void,
        time::{Duration, Instant},
    };
    use windows::{
        core::{w, HSTRING, PCWSTR},
        Win32::Networking::WinHttp::*,
    };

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
    let deadline = Instant::now() + Duration::from_secs(600);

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
        let off = WINHTTP_DISABLE_COOKIES.to_ne_bytes();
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
            return Err(unreachable());
        }
        let mut body = Vec::with_capacity(SIZE);
        let mut chunk = [0u8; 32768];
        loop {
            progress(body.len())?;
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
            if body.len() + read as usize > SIZE || Instant::now() > deadline {
                return Err(unreachable());
            }
            body.extend_from_slice(&chunk[..read as usize]);
        }
        Ok(body)
    }
}

#[cfg(not(windows))]
pub fn fetch(_: impl FnMut(usize) -> Result<()>) -> Result<Vec<u8>> {
    Err(unreachable())
}
