//! HTTPS GET with the same limits as the Windows client: no cookies, a size cap,
//! and a deadline. Redirects are the caller's to allow.
use crate::error::{AppError, Result};
use std::time::Duration;

pub fn get(
    url: &str,
    timeout: Duration,
    limit: usize,
    follow: bool,
    unreachable: fn() -> AppError,
) -> Result<(u16, Option<String>, Vec<u8>)> {
    let redirect = if follow {
        reqwest::redirect::Policy::custom(|attempt| {
            if attempt.url().scheme() != "https" {
                attempt.error("redirect left HTTPS")
            } else if attempt.previous().len() > 5 {
                attempt.error("too many redirects")
            } else {
                attempt.follow()
            }
        })
    } else {
        reqwest::redirect::Policy::none()
    };
    let client = reqwest::blocking::Client::builder()
        .user_agent("Nagi")
        .redirect(redirect)
        .timeout(timeout)
        .https_only(true)
        .build()
        .map_err(|_| unreachable())?;
    let response = client.get(url).send().map_err(|_| unreachable())?;
    let status = response.status().as_u16();
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let mut body = Vec::new();
    let mut reader = response;
    let mut chunk = [0u8; 8192];
    loop {
        let n = std::io::Read::read(&mut reader, &mut chunk).map_err(|_| unreachable())?;
        if n == 0 {
            break;
        }
        if body.len() + n > limit {
            return Err(unreachable());
        }
        body.extend_from_slice(&chunk[..n]);
    }
    Ok((status, location, body))
}

/// The file a page is showing, asked for again the way a browser would. HTTP is allowed
/// because the tab already opened that address.
pub fn get_page(url: &str, timeout: Duration, limit: usize) -> Result<Vec<u8>> {
    let parsed = url::Url::parse(url)
        .map_err(|_| AppError::Unavailable("The page did not respond.".into()))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(AppError::Unavailable("The page did not respond.".into()));
    }
    let client = reqwest::blocking::Client::builder()
        .user_agent("Nagi")
        .redirect(reqwest::redirect::Policy::limited(5))
        .timeout(timeout)
        .build()
        .map_err(|_| AppError::Unavailable("The page did not respond.".into()))?;
    let response = client
        .get(url)
        .send()
        .map_err(|_| AppError::Unavailable("The page did not respond.".into()))?;
    if !response.status().is_success() {
        return Err(AppError::Unavailable("The page did not respond.".into()));
    }
    let mut body = Vec::new();
    let mut reader = response;
    let mut chunk = [0u8; 8192];
    loop {
        let n = std::io::Read::read(&mut reader, &mut chunk)
            .map_err(|_| AppError::Unavailable("The page did not respond.".into()))?;
        if n == 0 {
            break;
        }
        if body.len() + n > limit {
            return Err(AppError::CannotRead(crate::error::Unread::LargePdf));
        }
        body.extend_from_slice(&chunk[..n]);
    }
    Ok(body)
}
