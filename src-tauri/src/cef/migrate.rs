//! One-time migration from Nagi's WebView2 profiles to CEF profiles on the same Windows account.
//!
//! Only ever reads Nagi's own data folder, always works on temporary copies, never modifies or
//! deletes the original WebView2 folders, never prints or logs cookie values, and refuses to open
//! or copy Chromium storage written by a newer Chromium version than the bundled CEF.
use crate::{
    cef::view,
    site::{normalize_origin, PermissionState},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex, PoisonError,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;
use tauri_runtime_cef::cef::{ImplBrowser, ImplBrowserHost, ImplCookieManager, ImplRequestContext};
use windows::Win32::{
    Foundation::{LocalFree, HLOCAL},
    Security::Cryptography::*,
};
use windows_core::PCWSTR;

/// Written under `<data>/chromium/` so migration runs once per user folder and records what
/// happened without ever storing any cookie, origin, or user data.
const MARKER: &str = ".webview2-migration.json";
const LOCK_FILE: &str = ".webview2-migration.lock";
const WORK_PREFIX: &str = ".migrate-work-";
static WORK_SEQ: AtomicU64 = AtomicU64::new(1);
/// Chromium stores cookie timestamps in microseconds since 1601-01-01 UTC.
const EPOCH_DIFF_SECS: i64 = 11_644_473_600;
/// Profiles carried over from `<data>/<name>/EBWebView/Default` into `<data>/chromium/<name>`.
const PROFILES: &[&str] = &["pages", "ui", "build-view"];
/// Password manager extension IDs managed by Nagi (`src-tauri/src/passwords.rs`).
const PASSWORD_MANAGER_IDS: &[&str] = &[
    "nngceckbapebfimnlniiiahkandclblb", // Bitwarden
    "aeblfdkhhhdcdjpifhhbdiojplfjncoa", // 1Password
    "ghmbeldphafepmbegfdlkpapadhbakde", // Proton Pass
];
/// Permission preference keys mirrored in `cef/site.rs`.
const PERMISSION_PREF_NAMES: &[&str] = &[
    "media_stream_camera",
    "media_stream_mic",
    "geolocation",
    "notifications",
    "clipboard",
    "sensors",
    "automatic_downloads",
    "file_system_write_guard",
    "autoplay",
    "local_fonts",
    "midi_sysex",
    "window_placement",
];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    pub status: String,
    pub source_version: Option<String>,
    pub cef_version: String,
    pub cookies_found: usize,
    pub cookies_decrypted: usize,
    pub cookies_written: usize,
    pub cookies_unsupported: usize,
    pub cookies_damaged: bool,
    pub cookies_applied: bool,
    pub permissions_migrated: usize,
    pub local_storage_profiles: Vec<String>,
    pub indexeddb_profiles: Vec<String>,
    pub extension_storage_migrated: usize,
    pub storage_damaged: bool,
}

struct PendingCookie {
    host_key: String,
    name: String,
    value: String,
    path: String,
    expires_sec: Option<f64>,
    is_secure: bool,
    is_httponly: bool,
    same_site: Option<&'static str>,
    priority: Option<&'static str>,
    source_scheme: i64,
    source_port: i64,
}

impl Drop for PendingCookie {
    fn drop(&mut self) {
        // Safety: we wipe the owned buffer in place right before deallocation.
        zeroize(unsafe { self.value.as_bytes_mut() });
    }
}

struct PendingPermission {
    origin: String,
    pref_name: &'static str,
    state: PermissionState,
}

struct Pending {
    marker_path: PathBuf,
    report: Report,
    cookies: Vec<PendingCookie>,
    permissions: Vec<PendingPermission>,
}

static HAS_PENDING: AtomicBool = AtomicBool::new(false);
static PENDING: Mutex<Option<Pending>> = Mutex::new(None);
static APPLY_GATE: Mutex<()> = Mutex::new(());

fn zeroize(bytes: &mut [u8]) {
    for b in bytes {
        unsafe { std::ptr::write_volatile(b, 0) };
    }
    std::sync::atomic::compiler_fence(Ordering::SeqCst);
}

/// Rejects symlinks and Windows reparse points so migration never reads or writes outside `<data>`.
fn is_plain_dir(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_dir()
}

fn is_plain_file(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_file()
}

fn parse_major(version: &str) -> Option<u32> {
    let first = version.trim().split('.').next()?;
    let major: u32 = first.parse().ok()?;
    (major > 0).then_some(major)
}

/// Reads the Chromium/Edge version that last wrote a WebView2 user-data folder.
fn source_version(data: &Path) -> Option<String> {
    for profile in PROFILES {
        let eb = data.join(profile).join("EBWebView");
        if !is_plain_dir(&eb) {
            continue;
        }
        let last = eb.join("Last Version");
        if is_plain_file(&last) {
            if let Ok(text) = fs::read_to_string(&last) {
                let trimmed = text.trim();
                if parse_major(trimmed).is_some() {
                    return Some(trimmed.to_owned());
                }
            }
        }
        let state = eb.join("Local State");
        if is_plain_file(&state) {
            if let Ok(bytes) = fs::read(&state) {
                if let Ok(json) = serde_json::from_slice::<Value>(&bytes) {
                    for pointer in [
                        "/user_experience_metrics/stability/stats_version",
                        "/browser/last_redirect_origin_version",
                    ] {
                        if let Some(v) = json.pointer(pointer).and_then(Value::as_str) {
                            if parse_major(v).is_some() {
                                return Some(v.to_owned());
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

fn has_webview2_profile(data: &Path) -> bool {
    PROFILES
        .iter()
        .any(|name| is_plain_dir(&data.join(name).join("EBWebView")))
}

/// Cleans up only the unique temporary staging directory created by this migration attempt.
struct WorkGuard(PathBuf);
impl Drop for WorkGuard {
    fn drop(&mut self) {
        if is_plain_dir(&self.0) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

/// Exclusive interprocess lock held across marker inspection and file migration so concurrent
/// launches serialize instead of deleting or mixing each other's staging directories.
struct MigrationLock {
    _file: File,
}

impl MigrationLock {
    fn acquire(data: &Path, timeout: Duration) -> Option<Self> {
        if !is_plain_dir(data) {
            return None;
        }
        let lock_path = data.join(LOCK_FILE);
        let deadline = Instant::now() + timeout;
        loop {
            if let Ok(meta) = fs::symlink_metadata(&lock_path) {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & 0x400 != 0 || meta.is_dir() {
                        return None;
                    }
                }
                if meta.file_type().is_symlink() || meta.is_dir() {
                    return None;
                }
            }
            let mut opts = OpenOptions::new();
            opts.create(true).read(true).write(true);
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                opts.share_mode(0);
            }
            match opts.open(&lock_path) {
                Ok(file) => return Some(Self { _file: file }),
                Err(_) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(_) => return None,
            }
        }
    }
}

fn has_reparse_or_symlink(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

/// Rejects reparse points / symlinks on `data` or `chromium` and confirms `chromium` is strictly
/// disjoint from every WebView2 source directory so migration can never touch rollback data.
fn verify_destination_safe(data: &Path, chromium: &Path) -> bool {
    if !is_plain_dir(data) {
        return false;
    }
    if fs::symlink_metadata(chromium).is_ok() {
        if !is_plain_dir(chromium) {
            return false;
        }
        let Ok(dst_canon) = fs::canonicalize(chromium) else {
            return false;
        };
        for &profile in PROFILES {
            let eb = data.join(profile).join("EBWebView");
            if let Ok(src_canon) = fs::canonicalize(&eb) {
                if dst_canon == src_canon
                    || dst_canon.starts_with(&src_canon)
                    || src_canon.starts_with(&dst_canon)
                {
                    return false;
                }
            }
        }
    }
    true
}

/// Checks every existing path component under `root` down to `target` has no reparse point/symlink.
fn verify_subpath_plain(root: &Path, target: &Path) -> bool {
    let Ok(rel) = target.strip_prefix(root) else {
        return false;
    };
    let mut cur = root.to_path_buf();
    if has_reparse_or_symlink(&cur) {
        return false;
    }
    for comp in rel.components() {
        cur.push(comp);
        if has_reparse_or_symlink(&cur) {
            return false;
        }
    }
    true
}

/// Creates a brand-new unique staging directory inside `chromium` without ever deleting any
/// pre-existing directory.
fn create_unique_work_dir(chromium: &Path) -> Option<WorkGuard> {
    if fs::symlink_metadata(chromium).is_ok() {
        if !is_plain_dir(chromium) {
            return None;
        }
    } else if fs::create_dir(chromium).is_err() || !is_plain_dir(chromium) {
        return None;
    }
    let pid = std::process::id();
    for _ in 0..32 {
        let seq = WORK_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = chromium.join(format!("{WORK_PREFIX}{pid}-{seq}"));
        if fs::create_dir(&dir).is_ok() && is_plain_dir(&dir) {
            return Some(WorkGuard(dir));
        }
    }
    None
}

/// Copies a directory tree while skipping symlinks/reparse points and Chromium `LOCK` files.
fn copy_tree_safe(src: &Path, dst: &Path) -> io::Result<()> {
    if !is_plain_dir(src) {
        return Err(io::Error::new(io::ErrorKind::NotFound, "not a directory"));
    }
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        if name.eq_ignore_ascii_case("LOCK") {
            continue;
        }
        let from = entry.path();
        let to = dst.join(&name);
        if is_plain_dir(&from) {
            copy_tree_safe(&from, &to)?;
        } else if is_plain_file(&from) {
            fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// Checks that a copied LevelDB directory has a valid `CURRENT` pointing to an existing non-empty
/// `MANIFEST-*` file. Catches truncated or corrupt LevelDB stores before CEF ever sees them.
fn leveldb_healthy(dir: &Path) -> bool {
    let current = dir.join("CURRENT");
    let Ok(text) = fs::read_to_string(&current) else {
        return false;
    };
    let manifest_name = text.trim();
    if !manifest_name.starts_with("MANIFEST-")
        || manifest_name.contains('/')
        || manifest_name.contains('\\')
        || manifest_name.contains("..")
    {
        return false;
    }
    let manifest = dir.join(manifest_name);
    fs::metadata(&manifest).is_ok_and(|m| m.is_file() && m.len() > 0)
}

fn indexeddb_healthy(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    let mut saw_any = false;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".indexeddb.leveldb") && is_plain_dir(&path) {
            saw_any = true;
            if !leveldb_healthy(&path) {
                return false;
            }
        }
    }
    saw_any
}

/// Decrypts the DPAPI-protected AES-256 key from a copy of Nagi's own WebView2 `Local State`.
fn read_dpapi_key(local_state_copy: &Path) -> Option<Vec<u8>> {
    let bytes = fs::read(local_state_copy).ok()?;
    let json: Value = serde_json::from_slice(&bytes).ok()?;
    let encoded = json.pointer("/os_crypt/encrypted_key")?.as_str()?;
    let raw = STANDARD.decode(encoded).ok()?;
    let blob = raw.strip_prefix(b"DPAPI")?;
    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(blob.len()).ok()?,
        pbData: blob.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(
            &raw const input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &raw mut output,
        )
        .ok()?;
        let slice = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let key = slice.to_vec();
        zeroize(slice);
        let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
        (key.len() == 32).then_some(key)
    }
}

/// Decrypts a Chromium `v10`/`v11` AES-256-GCM ciphertext using Windows CNG.
fn decrypt_aes_gcm(key: &[u8], blob: &[u8]) -> Option<Vec<u8>> {
    if key.len() != 32 || blob.len() < 3 + 12 + 16 {
        return None;
    }
    let rest = blob
        .strip_prefix(b"v10")
        .or_else(|| blob.strip_prefix(b"v11"))?;
    let (nonce, body) = rest.split_at(12);
    let (ciphertext, tag) = body.split_at(body.len().checked_sub(16)?);
    unsafe {
        let mut alg = BCRYPT_ALG_HANDLE::default();
        BCryptOpenAlgorithmProvider(
            &raw mut alg,
            BCRYPT_AES_ALGORITHM,
            PCWSTR::null(),
            BCRYPT_OPEN_ALGORITHM_PROVIDER_FLAGS(0),
        )
        .ok()
        .ok()?;
        let mode: Vec<u16> = BCRYPT_CHAIN_MODE_GCM
            .as_wide()
            .iter()
            .copied()
            .chain(std::iter::once(0))
            .collect();
        let mode_bytes = std::slice::from_raw_parts(mode.as_ptr().cast::<u8>(), mode.len() * 2);
        let prop_ok =
            BCryptSetProperty(BCRYPT_HANDLE(alg.0), BCRYPT_CHAINING_MODE, mode_bytes, 0).is_ok();
        if !prop_ok {
            let _ = BCryptCloseAlgorithmProvider(alg, 0);
            return None;
        }
        let mut key_handle = BCRYPT_KEY_HANDLE::default();
        let key_ok = BCryptGenerateSymmetricKey(alg, &raw mut key_handle, None, key, 0).is_ok();
        if !key_ok {
            let _ = BCryptCloseAlgorithmProvider(alg, 0);
            return None;
        }
        let mut info = BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO {
            cbSize: size_of::<BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO>() as u32,
            dwInfoVersion: BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO_VERSION,
            pbNonce: nonce.as_ptr() as *mut u8,
            cbNonce: nonce.len() as u32,
            pbTag: tag.as_ptr() as *mut u8,
            cbTag: tag.len() as u32,
            ..Default::default()
        };
        let mut plain = vec![0u8; ciphertext.len()];
        let mut written = 0u32;
        let dec_ok = BCryptDecrypt(
            key_handle,
            Some(ciphertext),
            Some((&raw mut info).cast()),
            None,
            Some(&mut plain),
            &raw mut written,
            BCRYPT_FLAGS(0),
        )
        .is_ok();
        let _ = BCryptDestroyKey(key_handle);
        let _ = BCryptCloseAlgorithmProvider(alg, 0);
        if !dec_ok {
            zeroize(&mut plain);
            return None;
        }
        plain.truncate(written as usize);
        Some(plain)
    }
}

/// Chromium Cookies DB v24+ prepends `SHA256(host_key)` (32 bytes) to the encrypted plaintext.
fn strip_host_hash(mut plain: Vec<u8>, host_key: &str, db_version: i64) -> Option<String> {
    let slice: &[u8] = if db_version >= 24 && plain.len() >= 32 {
        let expected = Sha256::digest(host_key.as_bytes());
        if plain[..32] == expected[..] {
            &plain[32..]
        } else {
            &plain[..]
        }
    } else {
        &plain[..]
    };
    let text = std::str::from_utf8(slice).ok().map(str::to_owned);
    zeroize(&mut plain);
    text
}

fn copy_sqlite_with_sidecars(src: &Path, dst: &Path) -> io::Result<()> {
    fs::copy(src, dst)?;
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut from = src.as_os_str().to_owned();
        from.push(suffix);
        let from = PathBuf::from(from);
        if is_plain_file(&from) {
            let mut to = dst.as_os_str().to_owned();
            to.push(suffix);
            let _ = fs::copy(&from, &to);
        }
    }
    Ok(())
}

fn read_cookies_from_copy(
    eb_webview: &Path,
    work: &Path,
    report: &mut Report,
) -> Vec<PendingCookie> {
    let cookies_src = eb_webview.join("Default").join("Network").join("Cookies");
    let local_state_src = eb_webview.join("Local State");
    if !is_plain_file(&cookies_src) {
        return Vec::new();
    }
    let cookies_copy = work.join("Cookies");
    if copy_sqlite_with_sidecars(&cookies_src, &cookies_copy).is_err() {
        report.cookies_damaged = true;
        return Vec::new();
    }
    let mut aes_key = if is_plain_file(&local_state_src) {
        let state_copy = work.join("Local State");
        fs::copy(&local_state_src, &state_copy)
            .ok()
            .and_then(|_| read_dpapi_key(&state_copy))
    } else {
        None
    };

    let conn = match Connection::open_with_flags(&cookies_copy, OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(c) => c,
        Err(_) => {
            report.cookies_damaged = true;
            if let Some(ref mut k) = aes_key {
                zeroize(k);
            }
            return Vec::new();
        }
    };
    let healthy = conn
        .query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0))
        .is_ok_and(|s| s == "ok");
    if !healthy {
        report.cookies_damaged = true;
        if let Some(ref mut k) = aes_key {
            zeroize(k);
        }
        return Vec::new();
    }

    let db_version: i64 = conn
        .query_row("SELECT value FROM meta WHERE key = 'version'", [], |r| {
            r.get::<_, String>(0)
        })
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);

    let sql = "SELECT host_key, name, value, encrypted_value, path, expires_utc, \
               is_secure, is_httponly, samesite, has_expires, priority, \
               source_scheme, source_port FROM cookies";
    let mut stmt = match conn.prepare(sql) {
        Ok(s) => s,
        Err(_) => {
            report.cookies_damaged = true;
            if let Some(ref mut k) = aes_key {
                zeroize(k);
            }
            return Vec::new();
        }
    };

    let mut out = Vec::new();
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, Vec<u8>>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, i64>(5)?,
            row.get::<_, i64>(6)?,
            row.get::<_, i64>(7)?,
            row.get::<_, i64>(8)?,
            row.get::<_, i64>(9)?,
            row.get::<_, i64>(10)?,
            row.get::<_, i64>(11)?,
            row.get::<_, i64>(12)?,
        ))
    });

    if let Ok(rows) = rows {
        for row in rows.flatten() {
            let (
                host_key,
                name,
                plain_val,
                encrypted,
                path,
                expires_utc,
                is_secure,
                is_httponly,
                samesite,
                has_expires,
                priority,
                source_scheme,
                source_port,
            ) = row;
            if host_key.is_empty() || name.is_empty() {
                continue;
            }
            report.cookies_found += 1;

            let expires_sec = if has_expires != 0 && expires_utc > 0 {
                let unix = (expires_utc as f64 / 1_000_000.0) - (EPOCH_DIFF_SECS as f64);
                if unix <= now_secs {
                    continue;
                }
                Some(unix)
            } else {
                None
            };

            let value = if !encrypted.is_empty() {
                if encrypted.starts_with(b"v20") {
                    report.cookies_unsupported += 1;
                    continue;
                }
                let Some(ref key) = aes_key else {
                    report.cookies_unsupported += 1;
                    continue;
                };
                let Some(decrypted) = decrypt_aes_gcm(key, &encrypted) else {
                    report.cookies_unsupported += 1;
                    continue;
                };
                let Some(text) = strip_host_hash(decrypted, &host_key, db_version) else {
                    report.cookies_unsupported += 1;
                    continue;
                };
                text
            } else {
                plain_val
            };

            report.cookies_decrypted += 1;
            out.push(PendingCookie {
                host_key,
                name,
                value,
                path: if path.is_empty() { "/".into() } else { path },
                expires_sec,
                is_secure: is_secure != 0,
                is_httponly: is_httponly != 0,
                same_site: match samesite {
                    0 => Some("None"),
                    1 => Some("Lax"),
                    2 => Some("Strict"),
                    _ => None,
                },
                priority: match priority {
                    0 => Some("Low"),
                    1 => Some("Medium"),
                    2 => Some("High"),
                    _ => None,
                },
                source_scheme,
                source_port,
            });
        }
    }

    if let Some(ref mut k) = aes_key {
        zeroize(k);
    }
    out
}

/// Parses non-default site permissions from a copy of WebView2's `Default/Preferences`.
fn read_permissions_from_prefs(prefs: &Value) -> Vec<PendingPermission> {
    let mut out = Vec::new();
    for &pref_name in PERMISSION_PREF_NAMES {
        let Some(rules) = prefs
            .pointer(&format!("/profile/content_settings/exceptions/{pref_name}"))
            .and_then(Value::as_object)
        else {
            continue;
        };
        for (pattern, rule) in rules {
            let state = match rule["setting"].as_i64() {
                Some(1) => PermissionState::Allow,
                Some(2) => PermissionState::Deny,
                _ => continue,
            };
            let Some(site) = pattern.split(',').next().filter(|s| !s.contains('*')) else {
                continue;
            };
            if let Ok(origin) = normalize_origin(site) {
                out.push(PendingPermission {
                    origin,
                    pref_name,
                    state,
                });
            }
        }
    }
    out
}

fn write_report(marker: &Path, report: &Report) {
    if let Some(parent) = marker.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(report) {
        let _ = fs::write(marker, bytes);
    }
}

/// Runs before `CefInitialize`. Inspects `<data>/*/EBWebView`, copies only version-safe and
/// integrity-checked storage into `<data>/chromium/`, and stages decrypted cookies & permissions
/// in memory to be written via CEF once the `pages` profile opens.
pub(crate) fn before_cef(data: &Path) {
    before_cef_with_lock_timeout(data, Duration::from_secs(5));
}

fn before_cef_with_lock_timeout(data: &Path, lock_timeout: Duration) {
    let chromium = data.join("chromium");
    if !verify_destination_safe(data, &chromium) {
        return;
    }
    let Some(_lock) = MigrationLock::acquire(data, lock_timeout) else {
        return;
    };
    // Re-check destination safety after acquiring the lock.
    if !verify_destination_safe(data, &chromium) {
        return;
    }
    let marker = chromium.join(MARKER);
    if has_reparse_or_symlink(&marker) {
        return;
    }
    if marker.exists() {
        // If a previous first launch closed before staged cookies/permissions were written,
        // retry only that phase from the untouched WebView2 copy.
        if let Some(existing) = fs::read(&marker)
            .ok()
            .and_then(|b| serde_json::from_slice::<Report>(&b).ok())
        {
            if !existing.cookies_applied
                && matches!(existing.status.as_str(), "migrated" | "partial")
                && has_webview2_profile(data)
            {
                stage_cookies_and_permissions_only(data, &chromium, &marker, existing);
            }
        }
        return;
    }
    // Never overwrite an already-populated CEF profile that predates this migration.
    if chromium.join("pages").join("Preferences").exists() || !has_webview2_profile(data) {
        return;
    }

    let cef_version = crate::engine::version();
    let cef_major = parse_major(&cef_version).unwrap_or(0);
    let src_ver = source_version(data);
    let src_major = src_ver.as_deref().and_then(parse_major);

    let mut report = Report {
        status: "migrated".into(),
        source_version: src_ver,
        cef_version,
        ..Default::default()
    };

    let Some(src_major) = src_major else {
        report.status = "skipped_damaged".into();
        report.storage_damaged = true;
        write_report(&marker, &report);
        return;
    };
    if cef_major > 0 && src_major > cef_major {
        // Never let an older Chromium open databases written by a newer WebView2.
        report.status = "skipped_newer".into();
        write_report(&marker, &report);
        return;
    }

    let Some(work_guard) = create_unique_work_dir(&chromium) else {
        return;
    };
    let work = work_guard.0.clone();

    // Validate Preferences on a copy before touching anything: a corrupt Preferences file signals
    // a damaged source profile, so we leave a clean empty CEF profile and original untouched.
    let pages_eb = data.join("pages").join("EBWebView");
    let pages_prefs_src = pages_eb.join("Default").join("Preferences");
    let mut permissions = Vec::new();
    if is_plain_file(&pages_prefs_src) {
        let prefs_copy = work.join("Preferences");
        match fs::copy(&pages_prefs_src, &prefs_copy)
            .ok()
            .and_then(|_| fs::read(&prefs_copy).ok())
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .filter(Value::is_object)
        {
            Some(prefs) => {
                permissions = read_permissions_from_prefs(&prefs);
                report.permissions_migrated = permissions.len();
            }
            None => {
                report.status = "skipped_damaged".into();
                report.storage_damaged = true;
                write_report(&marker, &report);
                return;
            }
        }
    }

    // Read cookies in memory from a copy (decrypted on the same Windows account).
    let cookies = if is_plain_dir(&pages_eb) {
        read_cookies_from_copy(&pages_eb, &work, &mut report)
    } else {
        Vec::new()
    };

    // Copy Local Storage and IndexedDB for pages, ui, and build-view after verifying LevelDB.
    for &name in PROFILES {
        let src_default = data.join(name).join("EBWebView").join("Default");
        if !is_plain_dir(&src_default) {
            continue;
        }
        let dst_profile = chromium.join(name);

        let ls_src = src_default.join("Local Storage").join("leveldb");
        if is_plain_dir(&ls_src) {
            let ls_stage = work.join(format!("{name}-ls"));
            let ls_dst = dst_profile.join("Local Storage").join("leveldb");
            if verify_subpath_plain(&chromium, &ls_dst)
                && copy_tree_safe(&ls_src, &ls_stage).is_ok()
                && leveldb_healthy(&ls_stage)
            {
                if fs::create_dir_all(ls_dst.parent().unwrap()).is_ok()
                    && fs::rename(&ls_stage, &ls_dst).is_ok()
                {
                    report.local_storage_profiles.push(name.into());
                }
            } else {
                report.storage_damaged = true;
            }
        }

        let idb_src = src_default.join("IndexedDB");
        if is_plain_dir(&idb_src) {
            let idb_stage = work.join(format!("{name}-idb"));
            let idb_dst = dst_profile.join("IndexedDB");
            if verify_subpath_plain(&chromium, &idb_dst)
                && copy_tree_safe(&idb_src, &idb_stage).is_ok()
                && indexeddb_healthy(&idb_stage)
            {
                if fs::create_dir_all(&dst_profile).is_ok()
                    && fs::rename(&idb_stage, &idb_dst).is_ok()
                {
                    report.indexeddb_profiles.push(name.into());
                }
            }
        }
    }

    // Carry over Nagi's chosen password manager extension storage (never third-party extensions).
    let pages_default = pages_eb.join("Default");
    for area in ["Local Extension Settings", "Sync Extension Settings"] {
        for &id in PASSWORD_MANAGER_IDS {
            let src = pages_default.join(area).join(id);
            if !is_plain_dir(&src) {
                continue;
            }
            let stage = work.join(format!("ext-{area}-{id}"));
            let dst = chromium.join("pages").join(area).join(id);
            if verify_subpath_plain(&chromium, &dst)
                && copy_tree_safe(&src, &stage).is_ok()
                && leveldb_healthy(&stage)
            {
                if let Some(parent) = dst.parent() {
                    if fs::create_dir_all(parent).is_ok() && fs::rename(&stage, &dst).is_ok() {
                        report.extension_storage_migrated += 1;
                    }
                }
            }
        }
    }

    if report.cookies_damaged || report.storage_damaged || report.cookies_unsupported > 0 {
        if report.cookies_decrypted == 0
            && report.local_storage_profiles.is_empty()
            && report.permissions_migrated == 0
        {
            report.status = "skipped_damaged".into();
        } else {
            report.status = "partial".into();
        }
    }

    let has_runtime_work = !cookies.is_empty() || !permissions.is_empty();
    report.cookies_applied = !has_runtime_work;
    write_report(&marker, &report);

    if has_runtime_work {
        *PENDING.lock().unwrap_or_else(PoisonError::into_inner) = Some(Pending {
            marker_path: marker,
            report,
            cookies,
            permissions,
        });
        HAS_PENDING.store(true, Ordering::Release);
    }
}

fn stage_cookies_and_permissions_only(
    data: &Path,
    chromium: &Path,
    marker: &Path,
    mut report: Report,
) {
    let Some(work_guard) = create_unique_work_dir(chromium) else {
        return;
    };
    let work = work_guard.0.clone();
    let pages_eb = data.join("pages").join("EBWebView");
    let permissions = {
        let src = pages_eb.join("Default").join("Preferences");
        let copy = work.join("Preferences");
        if is_plain_file(&src) {
            fs::copy(&src, &copy)
                .ok()
                .and_then(|_| fs::read(&copy).ok())
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .map(|prefs| read_permissions_from_prefs(&prefs))
                .unwrap_or_default()
        } else {
            Vec::new()
        }
    };
    report.cookies_found = 0;
    report.cookies_decrypted = 0;
    report.cookies_unsupported = 0;
    report.cookies_damaged = false;
    let cookies = if is_plain_dir(&pages_eb) {
        read_cookies_from_copy(&pages_eb, &work, &mut report)
    } else {
        Vec::new()
    };
    if cookies.is_empty() && permissions.is_empty() {
        report.cookies_applied = true;
        write_report(marker, &report);
        return;
    }
    *PENDING.lock().unwrap_or_else(PoisonError::into_inner) = Some(Pending {
        marker_path: marker.to_path_buf(),
        report,
        cookies,
        permissions,
    });
    HAS_PENDING.store(true, Ordering::Release);
}

pub(crate) fn has_pending() -> bool {
    HAS_PENDING.load(Ordering::Acquire)
}

fn cdp_cookie_param(c: &PendingCookie) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("name".into(), json!(c.name));
    obj.insert("value".into(), json!(c.value));
    obj.insert("path".into(), json!(c.path));
    obj.insert("secure".into(), json!(c.is_secure));
    obj.insert("httpOnly".into(), json!(c.is_httponly));
    if c.host_key.starts_with('.') {
        obj.insert("domain".into(), json!(c.host_key));
    } else {
        // Host-only cookies must pass `url` without `domain` so Chromium preserves host-only scope.
        let scheme = if c.is_secure || c.source_scheme == 2 {
            "https"
        } else {
            "http"
        };
        let port = if c.source_port > 0 && c.source_port != 80 && c.source_port != 443 {
            format!(":{}", c.source_port)
        } else {
            String::new()
        };
        obj.insert(
            "url".into(),
            json!(format!("{scheme}://{}{port}/", c.host_key)),
        );
    }
    if let Some(expires) = c.expires_sec {
        obj.insert("expires".into(), json!(expires));
    }
    if let Some(ss) = c.same_site {
        obj.insert("sameSite".into(), json!(ss));
    }
    if let Some(prio) = c.priority {
        obj.insert("priority".into(), json!(prio));
    }
    Value::Object(obj)
}

/// Applies staged cookies and site permissions to CEF's `pages` profile before the first web page
/// loads. Must be called off the main/UI thread (e.g. from async commands).
pub(crate) fn apply_if_pending(app: &AppHandle) {
    if !HAS_PENDING.load(Ordering::Acquire) {
        return;
    }
    let _gate = APPLY_GATE.lock().unwrap_or_else(PoisonError::into_inner);
    if !HAS_PENDING.load(Ordering::Acquire) {
        return;
    }
    let Some(mut pending) = PENDING
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
    else {
        HAS_PENDING.store(false, Ordering::Release);
        return;
    };
    HAS_PENDING.store(false, Ordering::Release);

    let Ok(w) = crate::browser::pages_profile_webview(app) else {
        return;
    };

    if !pending.permissions.is_empty() {
        let perms = std::mem::take(&mut pending.permissions);
        let _ = view::run(&w, move |browser| {
            for p in perms {
                crate::site::apply_migrated_permission(browser, &p.origin, p.pref_name, p.state);
            }
        });
    }

    if !pending.cookies.is_empty() {
        let mut written = 0usize;
        for chunk in pending.cookies.chunks(100) {
            let params = json!({
                "cookies": chunk.iter().map(cdp_cookie_param).collect::<Vec<_>>()
            });
            let deadline = Instant::now() + Duration::from_secs(10);
            if view::call(&w, "Network.setCookies", &params, deadline, 64 * 1024).is_ok() {
                written += chunk.len();
            }
        }
        let _ = view::run(&w, |browser| {
            if let Some(cm) = browser
                .host()
                .and_then(|h| h.request_context())
                .and_then(|c| c.cookie_manager(None))
            {
                cm.flush_store(None);
            }
        });
        pending.report.cookies_written = written;
    }
    pending.report.cookies_applied = true;
    write_report(&pending.marker_path, &pending.report);
    // `pending` drops here, zeroizing all cookie values in memory.
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_chromium_major_versions() {
        assert_eq!(parse_major("146.0.3856.59"), Some(146));
        assert_eq!(parse_major("156.0.8078.149\r\n"), Some(156));
        assert_eq!(parse_major("0.0.0.0"), None);
        assert_eq!(parse_major("not-a-version"), None);
        assert_eq!(parse_major(""), None);
    }

    #[test]
    fn strips_v24_host_hash_prefix_only_when_matching() {
        let mut plain = Sha256::digest(b"example.com").to_vec();
        plain.extend_from_slice(b"session-token");
        assert_eq!(
            strip_host_hash(plain, "example.com", 24).as_deref(),
            Some("session-token")
        );
        assert_eq!(
            strip_host_hash(b"plain-old".to_vec(), "example.com", 21).as_deref(),
            Some("plain-old")
        );
    }

    #[test]
    fn detects_healthy_and_damaged_leveldb_directories() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!leveldb_healthy(dir.path()));
        fs::write(dir.path().join("CURRENT"), "MANIFEST-000001\n").unwrap();
        assert!(!leveldb_healthy(dir.path()), "missing manifest");
        fs::write(dir.path().join("MANIFEST-000001"), b"").unwrap();
        assert!(!leveldb_healthy(dir.path()), "empty manifest");
        fs::write(dir.path().join("MANIFEST-000001"), b"data").unwrap();
        assert!(leveldb_healthy(dir.path()));
        fs::write(dir.path().join("CURRENT"), "../MANIFEST-000001\n").unwrap();
        assert!(!leveldb_healthy(dir.path()), "path traversal rejected");
    }

    #[test]
    fn parses_non_default_permissions_from_webview2_preferences() {
        let prefs = json!({
            "profile": {
                "content_settings": {
                    "exceptions": {
                        "notifications": {
                            "https://mail.example:443,*": { "setting": 1 },
                            "https://ads.example:443,*": { "setting": 2 },
                            "*,*": { "setting": 2 }
                        },
                        "geolocation": {
                            "http://127.0.0.1:8080,*": { "setting": 1 }
                        }
                    }
                }
            }
        });
        let found = read_permissions_from_prefs(&prefs);
        assert_eq!(found.len(), 3);
        assert!(found.iter().any(|p| p.origin == "https://mail.example"
            && p.pref_name == "notifications"
            && p.state == PermissionState::Allow));
        assert!(found.iter().any(|p| p.origin == "https://ads.example"
            && p.pref_name == "notifications"
            && p.state == PermissionState::Deny));
        assert!(found.iter().any(|p| p.origin == "http://127.0.0.1:8080"
            && p.pref_name == "geolocation"
            && p.state == PermissionState::Allow));
    }

    #[test]
    fn newer_or_damaged_profile_leaves_original_untouched_and_chromium_empty() {
        let dir = tempfile::tempdir().unwrap();
        let eb = dir.path().join("pages").join("EBWebView");
        let ls = eb.join("Default").join("Local Storage").join("leveldb");
        fs::create_dir_all(&ls).unwrap();
        fs::write(eb.join("Last Version"), "999.0.0.1").unwrap();
        fs::write(eb.join("Default").join("Preferences"), "{}").unwrap();
        fs::write(ls.join("CURRENT"), "MANIFEST-000001\n").unwrap();
        fs::write(ls.join("MANIFEST-000001"), b"newer-data").unwrap();

        before_cef(dir.path());

        let report: Report =
            serde_json::from_slice(&fs::read(dir.path().join("chromium").join(MARKER)).unwrap())
                .unwrap();
        assert_eq!(report.status, "skipped_newer");
        assert!(!dir
            .path()
            .join("chromium")
            .join("pages")
            .join("Local Storage")
            .exists());
        assert_eq!(fs::read(ls.join("MANIFEST-000001")).unwrap(), b"newer-data");
    }

    #[test]
    fn damaged_preferences_skips_migration_and_keeps_original() {
        let dir = tempfile::tempdir().unwrap();
        let eb = dir.path().join("pages").join("EBWebView");
        fs::create_dir_all(eb.join("Default")).unwrap();
        fs::write(eb.join("Last Version"), "120.0.0.1").unwrap();
        fs::write(eb.join("Default").join("Preferences"), b"{not valid json").unwrap();

        before_cef(dir.path());

        let report: Report =
            serde_json::from_slice(&fs::read(dir.path().join("chromium").join(MARKER)).unwrap())
                .unwrap();
        assert_eq!(report.status, "skipped_damaged");
        assert_eq!(
            fs::read(eb.join("Default").join("Preferences")).unwrap(),
            b"{not valid json"
        );
    }

    #[test]
    fn junction_as_chromium_destination_is_rejected_without_deleting_source_files() {
        let dir = tempfile::tempdir().unwrap();
        let eb = dir.path().join("pages").join("EBWebView");
        fs::create_dir_all(eb.join("Default")).unwrap();
        fs::create_dir_all(eb.join(".migrate-work")).unwrap();
        fs::write(eb.join("Last Version"), "120.0.0.1").unwrap();
        fs::write(eb.join("Default").join("Preferences"), "{}").unwrap();
        fs::write(eb.join(".migrate-work").join("keep.txt"), b"rollback-data").unwrap();

        let chromium = dir.path().join("chromium");
        let status = std::process::Command::new("cmd")
            .args([
                "/C",
                "mklink",
                "/J",
                chromium.to_str().unwrap(),
                eb.to_str().unwrap(),
            ])
            .status()
            .unwrap();
        assert!(status.success(), "mklink /J must create a junction");

        before_cef(dir.path());

        assert_eq!(
            fs::read(eb.join(".migrate-work").join("keep.txt")).unwrap(),
            b"rollback-data",
            "junction destination must never delete files inside EBWebView"
        );
        assert!(
            !eb.join(MARKER).exists(),
            "migration must not write marker through a junction into EBWebView"
        );
    }

    #[test]
    fn second_start_during_copy_does_not_clobber_active_staging_dir() {
        let dir = tempfile::tempdir().unwrap();
        let eb = dir.path().join("pages").join("EBWebView");
        let ls = eb.join("Default").join("Local Storage").join("leveldb");
        fs::create_dir_all(&ls).unwrap();
        fs::write(eb.join("Last Version"), "120.0.0.1").unwrap();
        fs::write(eb.join("Default").join("Preferences"), "{}").unwrap();
        fs::write(ls.join("CURRENT"), "MANIFEST-000001\n").unwrap();
        fs::write(ls.join("MANIFEST-000001"), b"ls-data").unwrap();

        let chromium = dir.path().join("chromium");
        let _lock = MigrationLock::acquire(dir.path(), Duration::from_secs(1)).unwrap();
        let work_guard = create_unique_work_dir(&chromium).unwrap();
        let sentinel = work_guard.0.join("in-flight.tmp");
        fs::write(&sentinel, b"copying").unwrap();

        // A concurrent second launch must wait/bail without deleting the active staging dir.
        before_cef_with_lock_timeout(dir.path(), Duration::from_millis(150));

        assert!(
            sentinel.exists(),
            "concurrent launch must never delete another attempt's staging files"
        );
        assert!(
            !chromium.join(MARKER).exists(),
            "concurrent launch must not publish a marker while the first attempt holds the lock"
        );
        drop(work_guard);
        drop(_lock);

        // Once the first attempt finishes, a normal start migrates cleanly.
        before_cef(dir.path());
        assert!(chromium
            .join("pages")
            .join("Local Storage")
            .join("leveldb")
            .join("MANIFEST-000001")
            .exists());
    }
}
