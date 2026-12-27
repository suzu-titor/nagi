use super::SIZE;
use crate::error::{AppError, Result};

fn unreachable() -> AppError {
    AppError::Unavailable("Could not download Whisper. Check your connection and try again.".into())
}

const HOST: &str = "huggingface.co";
/// One revision of the makers' repository, so the file behind the address never changes.
const PATH: &str =
    "/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base-q5_1.bin";

/// The whole model, or an error. WinHTTP follows the redirect to Hugging Face's storage, never
/// away from HTTPS, and sends no cookies. `progress` hears how much is there and can stop it.
#[cfg(windows)]
pub fn fetch(mut progress: impl FnMut(usize) -> Result<()>) -> Result<Vec<u8>> {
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
    // A line that stalls gives up after twelve seconds. This is for one that only trickles.
    let deadline = Instant::now() + Duration::from_secs(3600);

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
            &HSTRING::from(HOST),
            INTERNET_DEFAULT_HTTPS_PORT,
            0,
        ))?;
        let request = handle(WinHttpOpenRequest(
            connection.0,
            w!("GET"),
            &HSTRING::from(PATH),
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
pub fn fetch(mut progress: impl FnMut(usize) -> Result<()>) -> Result<Vec<u8>> {
    progress(0)?;
    let url = format!("https://{HOST}{PATH}");
    let (status, _, body) = crate::http_unix::get(
        &url,
        std::time::Duration::from_secs(3600),
        SIZE,
        true,
        unreachable,
    )?;
    if status != 200 {
        return Err(unreachable());
    }
    progress(body.len())?;
    Ok(body)
}
