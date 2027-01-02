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
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Mutex, PoisonError,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;
use tauri_runtime_cef::cef::{
    rc::Rc as _, wrap_completion_callback, CompletionCallback, ImplBrowser, ImplBrowserHost,
    ImplCompletionCallback, ImplCookieManager, ImplRequestContext, WrapCompletionCallback,
};
use windows::Win32::{
    Foundation::{LocalFree, HLOCAL},
    Security::Cryptography::*,
    Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH},
};
use windows_core::{HSTRING, PCWSTR};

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
    #[serde(default)]
    pub cookies_partitioned_skipped: usize,
    pub cookies_damaged: bool,
    pub cookies_applied: bool,
    #[serde(default)]
    pub cookies_retry: bool,
    pub permissions_migrated: usize,
    #[serde(default)]
    pub permissions_applied: bool,
    #[serde(default)]
    pub permissions_retry: bool,
    pub local_storage_profiles: Vec<String>,
    pub indexeddb_profiles: Vec<String>,
    pub extension_storage_migrated: usize,
    pub storage_damaged: bool,
    #[serde(default)]
    pub committed_stores: Vec<String>,
    #[serde(default)]
    pub pending_stores: Vec<String>,
    #[serde(default)]
    pub damaged_stores: Vec<String>,
    #[serde(default)]
    pub skipped_existing_stores: Vec<String>,
    #[serde(default)]
    pub notice_shown: bool,
}

enum ReadOutcome<T> {
    Ok(T),
    Missing,
    TransientIo,
    Corrupt,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CookiePartition {
    top_level_site: String,
    has_cross_site_ancestor: bool,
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
    partition: Option<CookiePartition>,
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

/// Reads the Chromium/Edge version that last wrote a WebView2 user-data folder, distinguishing
/// transient I/O errors (such as a temporary file lock) from genuinely corrupt files.
fn source_version_checked(data: &Path) -> ReadOutcome<String> {
    let mut saw_io_error = false;
    for profile in PROFILES {
        let eb = data.join(profile).join("EBWebView");
        if !is_plain_dir(&eb) {
            continue;
        }
        let last = eb.join("Last Version");
        if is_plain_file(&last) {
            match fs::read_to_string(&last) {
                Ok(text) => {
                    let trimmed = text.trim();
                    if parse_major(trimmed).is_some() {
                        return ReadOutcome::Ok(trimmed.to_owned());
                    }
                }
                Err(_) => saw_io_error = true,
            }
        }
        let state = eb.join("Local State");
        if is_plain_file(&state) {
            match fs::read(&state) {
                Ok(bytes) => {
                    if let Ok(json) = serde_json::from_slice::<Value>(&bytes) {
                        for pointer in [
                            "/user_experience_metrics/stability/stats_version",
                            "/browser/last_redirect_origin_version",
                        ] {
                            if let Some(v) = json.pointer(pointer).and_then(Value::as_str) {
                                if parse_major(v).is_some() {
                                    return ReadOutcome::Ok(v.to_owned());
                                }
                            }
                        }
                    }
                }
                Err(_) => saw_io_error = true,
            }
        }
    }
    if saw_io_error {
        ReadOutcome::TransientIo
    } else {
        ReadOutcome::Corrupt
    }
}

fn read_preferences_checked(src: &Path, work: &Path) -> ReadOutcome<Value> {
    if fs::symlink_metadata(src).is_err() {
        return ReadOutcome::Missing;
    }
    if !is_plain_file(src) {
        return ReadOutcome::Corrupt;
    }
    let copy = work.join("Preferences");
    if fs::copy(src, &copy).is_err() {
        return ReadOutcome::TransientIo;
    }
    let Ok(bytes) = fs::read(&copy) else {
        return ReadOutcome::TransientIo;
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(val) if val.is_object() => ReadOutcome::Ok(val),
        _ => ReadOutcome::Corrupt,
    }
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

const SQLITE_SIDECARS: &[&str] = &["-wal", "-shm", "-journal"];

fn sidecar_path(base: &Path, suffix: &str) -> PathBuf {
    let mut out = base.as_os_str().to_owned();
    out.push(suffix);
    PathBuf::from(out)
}

fn sqlite_file_stamp(path: &Path) -> io::Result<Option<(u64, Option<SystemTime>)>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "reparse point on sqlite file",
                    ));
                }
            }
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "not a plain sqlite file",
                ));
            }
            Ok(Some((meta.len(), meta.modified().ok())))
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

fn remove_sqlite_copy(dst: &Path) {
    let _ = fs::remove_file(dst);
    for suffix in SQLITE_SIDECARS {
        let _ = fs::remove_file(sidecar_path(dst, suffix));
    }
}

/// Copies a SQLite database together with every present sidecar (`-wal`, `-shm`, `-journal`) as a
/// consistent snapshot. Never silently ignores a sidecar copy error (which could let SQLite read
/// a stale main file without uncheckpointed WAL deletions).
fn copy_sqlite_with_sidecars(src: &Path, dst: &Path) -> io::Result<()> {
    let before_main = sqlite_file_stamp(src)?
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "sqlite main file missing"))?;
    let mut before_sidecars = [None; 3];
    for (slot, suffix) in before_sidecars.iter_mut().zip(SQLITE_SIDECARS) {
        *slot = sqlite_file_stamp(&sidecar_path(src, suffix))?;
    }

    if let Err(err) = fs::copy(src, dst) {
        remove_sqlite_copy(dst);
        return Err(err);
    }

    for (before_sc, suffix) in before_sidecars.iter().zip(SQLITE_SIDECARS) {
        let from = sidecar_path(src, suffix);
        let now_sc = match sqlite_file_stamp(&from) {
            Ok(stamp) => stamp,
            Err(err) => {
                remove_sqlite_copy(dst);
                return Err(err);
            }
        };
        if before_sc.is_some() || now_sc.is_some() {
            if before_sc != &now_sc {
                remove_sqlite_copy(dst);
                return Err(io::Error::new(
                    io::ErrorKind::WouldBlock,
                    "sqlite sidecar changed during snapshot",
                ));
            }
            if let Err(err) = fs::copy(&from, sidecar_path(dst, suffix)) {
                remove_sqlite_copy(dst);
                return Err(err);
            }
        }
    }

    let after_main = sqlite_file_stamp(src)?;
    if after_main != Some(before_main) {
        remove_sqlite_copy(dst);
        return Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            "sqlite main file changed during snapshot",
        ));
    }
    for (before_sc, suffix) in before_sidecars.iter().zip(SQLITE_SIDECARS) {
        let after_sc = sqlite_file_stamp(&sidecar_path(src, suffix))?;
        if &after_sc != before_sc {
            remove_sqlite_copy(dst);
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "sqlite sidecar changed after copy",
            ));
        }
    }

    Ok(())
}

/// Validates a Chromium serialized schemeful `top_frame_site_key` (e.g. `https://example.com`).
/// Rejects opaque, nonce-bearing, or non-HTTP(S) partition keys whose isolation cannot be
/// faithfully reproduced via CDP `CookiePartitionKey`.
fn parse_partition_site(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let parsed = url::Url::parse(raw).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.host_str().filter(|h| !h.is_empty())?;
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some()
        || !(parsed.path().is_empty() || parsed.path() == "/")
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return None;
    }
    let canonical = format!("{}://{}", parsed.scheme(), host);
    (raw == canonical).then_some(canonical)
}

fn read_cookies_from_copy(
    eb_webview: &Path,
    work: &Path,
    report: &mut Report,
) -> Vec<PendingCookie> {
    let cookies_src = eb_webview.join("Default").join("Network").join("Cookies");
    let local_state_src = eb_webview.join("Local State");
    if fs::symlink_metadata(&cookies_src).is_err() {
        return Vec::new();
    }
    if !is_plain_file(&cookies_src) {
        report.cookies_damaged = true;
        return Vec::new();
    }
    let cookies_copy = work.join("Cookies");
    if copy_sqlite_with_sidecars(&cookies_src, &cookies_copy).is_err() {
        report.cookies_retry = true;
        return Vec::new();
    }
    let mut aes_key = if fs::symlink_metadata(&local_state_src).is_ok() {
        if !is_plain_file(&local_state_src) {
            report.cookies_damaged = true;
            return Vec::new();
        }
        let state_copy = work.join("Local State");
        if fs::copy(&local_state_src, &state_copy).is_err() {
            report.cookies_retry = true;
            return Vec::new();
        }
        read_dpapi_key(&state_copy)
    } else {
        None
    };

    // Open our private copy read-write so SQLite can recover any copied `-wal`/`-journal`
    // sidecars without touching the original WebView2 directory.
    let conn = match Connection::open_with_flags(&cookies_copy, OpenFlags::SQLITE_OPEN_READ_WRITE) {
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

    let mut has_top_frame_site_key = false;
    let mut has_cross_site_ancestor = false;
    if let Ok(mut info) = conn.prepare("PRAGMA table_info(cookies)") {
        if let Ok(cols) = info.query_map([], |r| r.get::<_, String>(1)) {
            for name in cols.flatten() {
                if name == "top_frame_site_key" {
                    has_top_frame_site_key = true;
                } else if name == "has_cross_site_ancestor" {
                    has_cross_site_ancestor = true;
                }
            }
        }
    }

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);

    let top_col = if has_top_frame_site_key {
        "top_frame_site_key"
    } else {
        "''"
    };
    let cross_col = if has_cross_site_ancestor {
        "has_cross_site_ancestor"
    } else {
        "-1"
    };
    let sql = format!(
        "SELECT host_key, name, value, encrypted_value, path, expires_utc, \
         is_secure, is_httponly, samesite, has_expires, priority, \
         source_scheme, source_port, {top_col}, {cross_col} FROM cookies"
    );
    let mut stmt = match conn.prepare(&sql) {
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
            row.get::<_, String>(13)?,
            row.get::<_, i64>(14)?,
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
                top_frame_site_key,
                cross_site_ancestor,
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

            let partition = if !top_frame_site_key.is_empty() {
                if !has_cross_site_ancestor
                    || !(cross_site_ancestor == 0 || cross_site_ancestor == 1)
                {
                    report.cookies_partitioned_skipped += 1;
                    continue;
                }
                let Some(top_level_site) = parse_partition_site(&top_frame_site_key) else {
                    report.cookies_partitioned_skipped += 1;
                    continue;
                };
                Some(CookiePartition {
                    top_level_site,
                    has_cross_site_ancestor: cross_site_ancestor != 0,
                })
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
                partition,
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

/// Atomically replaces the migration marker from a flushed temporary file so a crash or full disk
/// can never leave a torn JSON file behind.
fn write_report(marker: &Path, report: &Report) -> bool {
    if has_reparse_or_symlink(marker) {
        return false;
    }
    let Some(parent) = marker.parent() else {
        return false;
    };
    if fs::symlink_metadata(parent).is_ok() {
        if !is_plain_dir(parent) {
            return false;
        }
    } else if fs::create_dir_all(parent).is_err() || !is_plain_dir(parent) {
        return false;
    }
    let Ok(bytes) = serde_json::to_vec_pretty(report) else {
        return false;
    };
    let seq = WORK_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!("{MARKER}.tmp.{}-{seq}", std::process::id()));
    let write_ok = (|| -> io::Result<()> {
        let mut file = OpenOptions::new().create_new(true).write(true).open(&tmp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if write_ok.is_err() {
        let _ = fs::remove_file(&tmp);
        return false;
    }
    let src_h = HSTRING::from(tmp.as_os_str());
    let dst_h = HSTRING::from(marker.as_os_str());
    let moved = unsafe {
        MoveFileExW(
            PCWSTR(src_h.as_ptr()),
            PCWSTR(dst_h.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
        .is_ok()
    };
    if !moved {
        let _ = fs::remove_file(&tmp);
    }
    moved
}

fn push_unique(list: &mut Vec<String>, item: &str) {
    if !list.iter().any(|s| s == item) {
        list.push(item.to_owned());
    }
}

fn remove_item(list: &mut Vec<String>, item: &str) {
    list.retain(|s| s != item);
}

enum StoreKind<'a> {
    LocalStorage(&'a str),
    IndexedDb(&'a str),
    Extension,
}

#[allow(clippy::too_many_arguments)]
fn migrate_one_store(
    key: &str,
    src: &Path,
    dst: &Path,
    stage_name: &str,
    work: &Path,
    chromium: &Path,
    kind: StoreKind<'_>,
    check_healthy: fn(&Path) -> bool,
    report: &mut Report,
) {
    if report.committed_stores.iter().any(|s| s == key)
        || report.damaged_stores.iter().any(|s| s == key)
    {
        return;
    }
    if fs::symlink_metadata(dst).is_ok() {
        // Never overwrite a store the person already created in Chromium in the meantime.
        remove_item(&mut report.pending_stores, key);
        push_unique(&mut report.skipped_existing_stores, key);
        return;
    }
    if !verify_subpath_plain(chromium, dst) {
        push_unique(&mut report.pending_stores, key);
        return;
    }
    let stage = work.join(stage_name);
    if copy_tree_safe(src, &stage).is_err() {
        push_unique(&mut report.pending_stores, key);
        return;
    }
    if !check_healthy(&stage) {
        remove_item(&mut report.pending_stores, key);
        push_unique(&mut report.damaged_stores, key);
        report.storage_damaged = true;
        return;
    }
    let Some(parent) = dst.parent() else {
        push_unique(&mut report.pending_stores, key);
        return;
    };
    if fs::create_dir_all(parent).is_err() || fs::rename(&stage, dst).is_err() {
        push_unique(&mut report.pending_stores, key);
        return;
    }
    remove_item(&mut report.pending_stores, key);
    push_unique(&mut report.committed_stores, key);
    match kind {
        StoreKind::LocalStorage(profile) => {
            push_unique(&mut report.local_storage_profiles, profile)
        }
        StoreKind::IndexedDb(profile) => push_unique(&mut report.indexeddb_profiles, profile),
        StoreKind::Extension => report.extension_storage_migrated += 1,
    }
}

fn migrate_stores(
    data: &Path,
    chromium: &Path,
    work: &Path,
    only_pending: bool,
    report: &mut Report,
) {
    let should_run = |key: &str, report: &Report| -> bool {
        if only_pending {
            report.pending_stores.iter().any(|s| s == key)
        } else {
            true
        }
    };

    for &name in PROFILES {
        let src_default = data.join(name).join("EBWebView").join("Default");
        if !is_plain_dir(&src_default) {
            continue;
        }
        let dst_profile = chromium.join(name);

        let ls_key = format!("ls:{name}");
        let ls_src = src_default.join("Local Storage").join("leveldb");
        if is_plain_dir(&ls_src) && should_run(&ls_key, report) {
            let ls_dst = dst_profile.join("Local Storage").join("leveldb");
            migrate_one_store(
                &ls_key,
                &ls_src,
                &ls_dst,
                &format!("{name}-ls"),
                work,
                chromium,
                StoreKind::LocalStorage(name),
                leveldb_healthy,
                report,
            );
        }

        let idb_key = format!("idb:{name}");
        let idb_src = src_default.join("IndexedDB");
        if is_plain_dir(&idb_src) && should_run(&idb_key, report) {
            let idb_dst = dst_profile.join("IndexedDB");
            migrate_one_store(
                &idb_key,
                &idb_src,
                &idb_dst,
                &format!("{name}-idb"),
                work,
                chromium,
                StoreKind::IndexedDb(name),
                indexeddb_healthy,
                report,
            );
        }
    }

    // Carry over Nagi's chosen password manager extension storage (never third-party extensions).
    let pages_default = data.join("pages").join("EBWebView").join("Default");
    for area in ["Local Extension Settings", "Sync Extension Settings"] {
        for &id in PASSWORD_MANAGER_IDS {
            let ext_key = format!("ext:{area}:{id}");
            let src = pages_default.join(area).join(id);
            if !is_plain_dir(&src) || !should_run(&ext_key, report) {
                continue;
            }
            let dst = chromium.join("pages").join(area).join(id);
            migrate_one_store(
                &ext_key,
                &src,
                &dst,
                &format!("ext-{area}-{id}"),
                work,
                chromium,
                StoreKind::Extension,
                leveldb_healthy,
                report,
            );
        }
    }
}

fn recompute_status(report: &mut Report) {
    let any_success = report.cookies_decrypted > 0
        || report.cookies_written > 0
        || !report.committed_stores.is_empty()
        || !report.local_storage_profiles.is_empty()
        || !report.indexeddb_profiles.is_empty()
        || report.extension_storage_migrated > 0
        || report.permissions_migrated > 0;
    let any_retry =
        !report.pending_stores.is_empty() || report.cookies_retry || report.permissions_retry;
    let any_loss = report.cookies_damaged
        || report.storage_damaged
        || report.cookies_unsupported > 0
        || report.cookies_partitioned_skipped > 0
        || !report.damaged_stores.is_empty()
        || !report.skipped_existing_stores.is_empty();

    report.status = if any_retry {
        if any_success {
            "partial".into()
        } else {
            "retry".into()
        }
    } else if any_loss {
        if any_success {
            "partial".into()
        } else {
            "skipped_damaged".into()
        }
    } else {
        "migrated".into()
    };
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

    let mut torn_marker = false;
    if marker.exists() {
        let Ok(bytes) = fs::read(&marker) else {
            // Transient error reading the marker; retry on next launch.
            return;
        };
        match serde_json::from_slice::<Report>(&bytes) {
            Ok(existing) => {
                if !has_webview2_profile(data) {
                    return;
                }
                if existing.status == "retry" {
                    // Previous start hit a transient lock before completing; fall through and
                    // retry non-destructively (never overwriting existing stores).
                    torn_marker = true;
                } else if matches!(existing.status.as_str(), "migrated" | "partial")
                    && (!existing.pending_stores.is_empty()
                        || !existing.cookies_applied
                        || !existing.permissions_applied
                        || existing.cookies_retry
                        || existing.permissions_retry)
                {
                    retry_incomplete(data, &chromium, &marker, existing);
                    return;
                } else {
                    return;
                }
            }
            Err(_) => {
                // Torn or unreadable marker: remove it and recover safely without overwriting any
                // stores the person may already have created in Chromium.
                let _ = fs::remove_file(&marker);
                torn_marker = true;
            }
        }
    }

    // Never overwrite an already-populated CEF profile that predates this migration (unless we are
    // recovering from a torn or retryable marker).
    if (!torn_marker && chromium.join("pages").join("Preferences").exists())
        || !has_webview2_profile(data)
    {
        return;
    }

    let cef_version = crate::engine::version();
    let cef_major = parse_major(&cef_version).unwrap_or(0);

    let mut report = Report {
        status: "migrated".into(),
        cef_version,
        ..Default::default()
    };

    let src_ver = match source_version_checked(data) {
        ReadOutcome::Ok(v) => v,
        ReadOutcome::TransientIo => {
            report.status = "retry".into();
            write_report(&marker, &report);
            return;
        }
        ReadOutcome::Missing | ReadOutcome::Corrupt => {
            report.status = "skipped_damaged".into();
            report.storage_damaged = true;
            write_report(&marker, &report);
            return;
        }
    };
    let src_major = parse_major(&src_ver).unwrap_or(0);
    report.source_version = Some(src_ver);

    if cef_major > 0 && src_major > cef_major {
        // Never let an older Chromium open databases written by a newer WebView2.
        report.status = "skipped_newer".into();
        report.cookies_applied = true;
        report.permissions_applied = true;
        write_report(&marker, &report);
        return;
    }

    let Some(work_guard) = create_unique_work_dir(&chromium) else {
        return;
    };
    let work = work_guard.0.clone();

    // Validate Preferences on a copy before touching anything: distinguish transient locks from
    // genuinely corrupt JSON so temporary locks remain retryable on the next launch.
    let pages_eb = data.join("pages").join("EBWebView");
    let pages_prefs_src = pages_eb.join("Default").join("Preferences");
    let mut permissions = Vec::new();
    match read_preferences_checked(&pages_prefs_src, &work) {
        ReadOutcome::Ok(prefs) => {
            permissions = read_permissions_from_prefs(&prefs);
            report.permissions_migrated = permissions.len();
        }
        ReadOutcome::Missing => {}
        ReadOutcome::TransientIo => {
            report.status = "retry".into();
            write_report(&marker, &report);
            return;
        }
        ReadOutcome::Corrupt => {
            report.status = "skipped_damaged".into();
            report.storage_damaged = true;
            report.cookies_applied = true;
            report.permissions_applied = true;
            write_report(&marker, &report);
            return;
        }
    }

    // Read cookies in memory from a copy (decrypted on the same Windows account).
    let cookies = if is_plain_dir(&pages_eb) {
        read_cookies_from_copy(&pages_eb, &work, &mut report)
    } else {
        Vec::new()
    };

    migrate_stores(data, &chromium, &work, false, &mut report);
    recompute_status(&mut report);

    report.cookies_applied = cookies.is_empty() && !report.cookies_retry;
    report.permissions_applied = permissions.is_empty();
    let has_runtime_work = !cookies.is_empty() || !permissions.is_empty();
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

fn retry_incomplete(data: &Path, chromium: &Path, marker: &Path, mut report: Report) {
    let had_retry = report.status == "retry"
        || !report.pending_stores.is_empty()
        || report.cookies_retry
        || report.permissions_retry;
    let Some(work_guard) = create_unique_work_dir(chromium) else {
        return;
    };
    let work = work_guard.0.clone();

    // Retry only uncommitted stores without overwriting anything created in the meantime.
    if !report.pending_stores.is_empty() {
        migrate_stores(data, chromium, &work, true, &mut report);
    }

    let pages_eb = data.join("pages").join("EBWebView");
    let permissions = if !report.permissions_applied || report.permissions_retry {
        report.permissions_retry = false;
        let src = pages_eb.join("Default").join("Preferences");
        match read_preferences_checked(&src, &work) {
            ReadOutcome::Ok(prefs) => {
                let p = read_permissions_from_prefs(&prefs);
                report.permissions_migrated = p.len();
                if p.is_empty() {
                    report.permissions_applied = true;
                }
                p
            }
            ReadOutcome::Missing => {
                report.permissions_applied = true;
                Vec::new()
            }
            ReadOutcome::TransientIo => {
                report.permissions_retry = true;
                Vec::new()
            }
            ReadOutcome::Corrupt => {
                report.storage_damaged = true;
                report.permissions_applied = true;
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };

    let cookies = if !report.cookies_applied || report.cookies_retry {
        report.cookies_found = 0;
        report.cookies_decrypted = 0;
        report.cookies_unsupported = 0;
        report.cookies_partitioned_skipped = 0;
        report.cookies_damaged = false;
        report.cookies_retry = false;
        if is_plain_dir(&pages_eb) {
            read_cookies_from_copy(&pages_eb, &work, &mut report)
        } else {
            Vec::new()
        }
    } else {
        Vec::new()
    };

    if !report.cookies_applied {
        report.cookies_applied = cookies.is_empty() && !report.cookies_retry;
    }

    recompute_status(&mut report);
    let still_retry = report.status == "retry"
        || !report.pending_stores.is_empty()
        || report.cookies_retry
        || report.permissions_retry;
    if had_retry && !still_retry && report.status != "migrated" {
        report.notice_shown = false;
    }
    write_report(marker, &report);

    if !cookies.is_empty() || !permissions.is_empty() {
        *PENDING.lock().unwrap_or_else(PoisonError::into_inner) = Some(Pending {
            marker_path: marker.to_path_buf(),
            report,
            cookies,
            permissions,
        });
        HAS_PENDING.store(true, Ordering::Release);
    }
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
    if let Some(ref p) = c.partition {
        obj.insert(
            "partitionKey".into(),
            json!({
                "topLevelSite": p.top_level_site,
                "hasCrossSiteAncestor": p.has_cross_site_ancestor,
            }),
        );
    }
    Value::Object(obj)
}

wrap_completion_callback! {
    struct FlushDone {
        tx: mpsc::Sender<()>,
    }

    impl CompletionCallback {
        fn on_complete(&self) {
            let _ = self.tx.send(());
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SingleCookieOutcome {
    Written,
    Rejected,
    Failed,
}

fn apply_pending_with<FPerm, FBatch, FOne, FFlush>(
    pending: &mut Pending,
    mut apply_perms: FPerm,
    mut set_cookie_batch: FBatch,
    mut set_cookie_one: FOne,
    mut flush_cookies: FFlush,
) where
    FPerm: FnMut(&[PendingPermission]) -> Option<Vec<bool>>,
    FBatch: FnMut(&[PendingCookie]) -> bool,
    FOne: FnMut(&PendingCookie) -> SingleCookieOutcome,
    FFlush: FnMut() -> bool,
{
    let skipped_before = pending.report.cookies_partitioned_skipped;
    let unsupported_before = pending.report.cookies_unsupported;

    if !pending.permissions.is_empty() {
        let perms = std::mem::take(&mut pending.permissions);
        let remaining = match apply_perms(&perms) {
            Some(results) if results.len() == perms.len() => perms
                .into_iter()
                .zip(results)
                .filter_map(|(p, ok)| (!ok).then_some(p))
                .collect::<Vec<_>>(),
            _ => perms,
        };
        if remaining.is_empty() {
            pending.report.permissions_applied = true;
            pending.report.permissions_retry = false;
        } else {
            pending.report.permissions_applied = false;
            pending.report.permissions_retry = true;
        }
        pending.permissions = remaining;
    }

    if !pending.cookies.is_empty() {
        let all = std::mem::take(&mut pending.cookies);
        let mut unpartitioned = Vec::new();
        let mut partitioned = Vec::new();
        for c in all {
            if c.partition.is_some() {
                partitioned.push(c);
            } else {
                unpartitioned.push(c);
            }
        }

        let mut written_this_run = 0usize;
        let mut remaining_cookies = Vec::new();
        let mut transport_failed = false;

        let mut iter = unpartitioned.into_iter();
        loop {
            let chunk: Vec<PendingCookie> = iter.by_ref().take(100).collect();
            if chunk.is_empty() {
                break;
            }
            if transport_failed {
                remaining_cookies.extend(chunk);
                continue;
            }
            if set_cookie_batch(&chunk) {
                written_this_run += chunk.len();
            } else {
                for c in chunk {
                    if transport_failed {
                        remaining_cookies.push(c);
                        continue;
                    }
                    match set_cookie_one(&c) {
                        SingleCookieOutcome::Written => written_this_run += 1,
                        SingleCookieOutcome::Rejected => pending.report.cookies_unsupported += 1,
                        SingleCookieOutcome::Failed => {
                            transport_failed = true;
                            remaining_cookies.push(c);
                        }
                    }
                }
            }
        }

        // Partitioned cookies are always written individually with their full partitionKey and
        // never merged into unpartitioned storage if rejected.
        for c in partitioned {
            if transport_failed {
                remaining_cookies.push(c);
                continue;
            }
            match set_cookie_one(&c) {
                SingleCookieOutcome::Written => written_this_run += 1,
                SingleCookieOutcome::Rejected => pending.report.cookies_partitioned_skipped += 1,
                SingleCookieOutcome::Failed => {
                    transport_failed = true;
                    remaining_cookies.push(c);
                }
            }
        }

        let flushed = if written_this_run > 0 {
            flush_cookies()
        } else {
            true
        };
        if flushed {
            pending.report.cookies_written += written_this_run;
        }
        if flushed && remaining_cookies.is_empty() {
            pending.report.cookies_applied = true;
            pending.report.cookies_retry = false;
        } else {
            pending.report.cookies_applied = false;
            pending.report.cookies_retry = true;
        }
        pending.cookies = remaining_cookies;
    }

    recompute_status(&mut pending.report);
    if !pending.report.cookies_applied
        || !pending.report.permissions_applied
        || pending.report.cookies_partitioned_skipped > skipped_before
        || pending.report.cookies_unsupported > unsupported_before
    {
        pending.report.notice_shown = false;
    }
    write_report(&pending.marker_path, &pending.report);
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
        // Profile is not open yet; re-arm so the next navigation applies it.
        *PENDING.lock().unwrap_or_else(PoisonError::into_inner) = Some(pending);
        HAS_PENDING.store(true, Ordering::Release);
        return;
    };

    apply_pending_with(
        &mut pending,
        |perms| {
            let items: Vec<(String, &'static str, PermissionState)> = perms
                .iter()
                .map(|p| (p.origin.clone(), p.pref_name, p.state))
                .collect();
            view::run(&w, move |browser| {
                items
                    .into_iter()
                    .map(|(origin, pref_name, state)| {
                        crate::site::apply_migrated_permission(browser, &origin, pref_name, state)
                    })
                    .collect::<Vec<bool>>()
            })
            .ok()
        },
        |chunk| {
            let params = json!({
                "cookies": chunk.iter().map(cdp_cookie_param).collect::<Vec<_>>()
            });
            let deadline = Instant::now() + Duration::from_secs(10);
            view::call(&w, "Network.setCookies", &params, deadline, 64 * 1024).is_ok()
        },
        |cookie| {
            let params = cdp_cookie_param(cookie);
            let deadline = Instant::now() + Duration::from_secs(10);
            match view::call(&w, "Network.setCookie", &params, deadline, 64 * 1024) {
                Ok(val) if val["success"].as_bool() == Some(true) => SingleCookieOutcome::Written,
                Ok(_) => SingleCookieOutcome::Rejected,
                Err(_) => SingleCookieOutcome::Failed,
            }
        },
        || {
            let (tx, rx) = mpsc::channel();
            let queued = view::run(&w, move |browser| {
                browser
                    .host()
                    .and_then(|h| h.request_context())
                    .and_then(|c| c.cookie_manager(None))
                    .is_some_and(|cm| cm.flush_store(Some(&mut FlushDone::new(tx))) != 0)
            })
            .unwrap_or(false);
            queued && rx.recv_timeout(Duration::from_secs(10)).is_ok()
        },
    );
    // `pending` drops here, zeroizing all cookie values in memory.
}

/// Plain-English notice for the person if any browsing data could not be carried over.
fn notice_for_report(report: &Report) -> Option<String> {
    if report.notice_shown {
        return None;
    }
    match report.status.as_str() {
        "skipped_newer" => Some(
            "Your previous browsing profile was written by a newer browser version, so Nagi started with a fresh one. You may need to sign in to your sites again; your old profile was left untouched."
                .into(),
        ),
        "skipped_damaged" => Some(
            "Nagi couldn't read your previous browsing profile, so it started with a fresh one. You may need to sign in to your sites again; your old profile was left untouched."
                .into(),
        ),
        "retry" => Some(
            "Some of your browsing data was in use during the update. Nagi will try bringing the rest over next time it starts."
                .into(),
        ),
        _ => {
            if !report.pending_stores.is_empty()
                || report.cookies_retry
                || report.permissions_retry
            {
                return Some(
                    "Some of your browsing data was in use during the update. Nagi will try bringing the rest over next time it starts."
                        .into(),
                );
            }
            let cookies_lost = report.cookies_damaged
                || report.cookies_unsupported > 0
                || report.cookies_partitioned_skipped > 0;
            let storage_lost = report.storage_damaged
                || !report.damaged_stores.is_empty()
                || !report.skipped_existing_stores.is_empty();
            match (cookies_lost, storage_lost) {
                (true, true) => Some(
                    "Some sign-ins and site data couldn't be carried over after the update. You may need to sign in to some sites again; your old profile was left untouched."
                        .into(),
                ),
                (true, false) => {
                    if !report.cookies_damaged
                        && report.cookies_unsupported == 0
                        && report.cookies_partitioned_skipped > 0
                    {
                        Some(
                            "Some embedded site sign-ins couldn't be carried over after the update, so you may need to sign in to those sites again. Your old profile was left untouched."
                                .into(),
                        )
                    } else {
                        Some(
                            "Some sign-ins couldn't be carried over after the update, so you may need to sign in to those sites again. Your old profile was left untouched."
                                .into(),
                        )
                    }
                }
                (false, true) => Some(
                    "Some site data couldn't be carried over after the update. Your old profile was left untouched."
                        .into(),
                ),
                (false, false) => None,
            }
        }
    }
}

/// Returns a one-time plain-English notice if the WebView2-to-Chromium move could not carry
/// everything over, and records that it was shown.
pub(crate) fn take_notice(data: &Path) -> Option<String> {
    let _gate = APPLY_GATE.lock().unwrap_or_else(PoisonError::into_inner);
    let chromium = data.join("chromium");
    if !verify_destination_safe(data, &chromium) {
        return None;
    }
    let marker = chromium.join(MARKER);
    if !is_plain_file(&marker) {
        return None;
    }
    let bytes = fs::read(&marker).ok()?;
    let mut report: Report = serde_json::from_slice(&bytes).ok()?;
    let message = notice_for_report(&report)?;
    report.notice_shown = true;
    write_report(&marker, &report);
    if let Some(ref mut pending) = *PENDING.lock().unwrap_or_else(PoisonError::into_inner) {
        if pending.marker_path == marker {
            pending.report.notice_shown = true;
        }
    }
    Some(message)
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

    #[test]
    fn torn_marker_recovers_missing_stores_without_overwriting_existing_cef_data() {
        let dir = tempfile::tempdir().unwrap();
        let pages_ls = dir
            .path()
            .join("pages")
            .join("EBWebView")
            .join("Default")
            .join("Local Storage")
            .join("leveldb");
        let ui_ls = dir
            .path()
            .join("ui")
            .join("EBWebView")
            .join("Default")
            .join("Local Storage")
            .join("leveldb");
        fs::create_dir_all(&pages_ls).unwrap();
        fs::create_dir_all(&ui_ls).unwrap();
        fs::write(
            dir.path()
                .join("pages")
                .join("EBWebView")
                .join("Last Version"),
            "120.0.0.1",
        )
        .unwrap();
        fs::write(
            dir.path()
                .join("pages")
                .join("EBWebView")
                .join("Default")
                .join("Preferences"),
            "{}",
        )
        .unwrap();
        fs::write(pages_ls.join("CURRENT"), "MANIFEST-000001\n").unwrap();
        fs::write(pages_ls.join("MANIFEST-000001"), b"pages-from-wv2").unwrap();
        fs::write(ui_ls.join("CURRENT"), "MANIFEST-000001\n").unwrap();
        fs::write(ui_ls.join("MANIFEST-000001"), b"ui-from-wv2").unwrap();

        // Simulate a torn marker plus data already created in chromium/ui in the meantime.
        let chromium = dir.path().join("chromium");
        let existing_ui = chromium.join("ui").join("Local Storage").join("leveldb");
        fs::create_dir_all(&existing_ui).unwrap();
        fs::write(existing_ui.join("MANIFEST-000001"), b"user-new-ui-data").unwrap();
        fs::write(chromium.join(MARKER), b"{\"status\": \"mig").unwrap();

        before_cef(dir.path());

        let report: Report =
            serde_json::from_slice(&fs::read(chromium.join(MARKER)).unwrap()).unwrap();
        assert!(
            chromium
                .join("pages")
                .join("Local Storage")
                .join("leveldb")
                .join("MANIFEST-000001")
                .exists(),
            "missing pages store must be recovered after torn marker"
        );
        assert_eq!(
            fs::read(existing_ui.join("MANIFEST-000001")).unwrap(),
            b"user-new-ui-data",
            "existing Chromium store must never be overwritten during recovery"
        );
        assert!(report.skipped_existing_stores.iter().any(|s| s == "ls:ui"));
    }

    #[test]
    fn locked_preferences_stays_retryable_and_migrates_once_unlocked() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let eb = dir.path().join("pages").join("EBWebView");
        let ls = eb.join("Default").join("Local Storage").join("leveldb");
        fs::create_dir_all(&ls).unwrap();
        fs::write(eb.join("Last Version"), "120.0.0.1").unwrap();
        let prefs_path = eb.join("Default").join("Preferences");
        fs::write(&prefs_path, "{}").unwrap();
        fs::write(ls.join("CURRENT"), "MANIFEST-000001\n").unwrap();
        fs::write(ls.join("MANIFEST-000001"), b"ls-after-unlock").unwrap();

        // Hold an exclusive lock on Preferences so copying it fails transiently.
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&prefs_path)
            .unwrap();

        before_cef(dir.path());
        let first: Report =
            serde_json::from_slice(&fs::read(dir.path().join("chromium").join(MARKER)).unwrap())
                .unwrap();
        assert_eq!(
            first.status, "retry",
            "locked Preferences must stay retryable"
        );
        assert!(!first.storage_damaged);
        drop(lock);

        before_cef(dir.path());
        let second: Report =
            serde_json::from_slice(&fs::read(dir.path().join("chromium").join(MARKER)).unwrap())
                .unwrap();
        assert_eq!(second.status, "migrated");
        assert_eq!(
            fs::read(
                dir.path()
                    .join("chromium")
                    .join("pages")
                    .join("Local Storage")
                    .join("leveldb")
                    .join("MANIFEST-000001")
            )
            .unwrap(),
            b"ls-after-unlock"
        );
    }

    #[test]
    fn failed_indexeddb_copy_is_partial_and_retried_without_overwriting_committed_stores() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let def = dir.path().join("pages").join("EBWebView").join("Default");
        let ls = def.join("Local Storage").join("leveldb");
        let idb = def
            .join("IndexedDB")
            .join("http_127.0.0.1_41937.indexeddb.leveldb");
        fs::create_dir_all(&ls).unwrap();
        fs::create_dir_all(&idb).unwrap();
        fs::write(
            dir.path()
                .join("pages")
                .join("EBWebView")
                .join("Last Version"),
            "120.0.0.1",
        )
        .unwrap();
        fs::write(def.join("Preferences"), "{}").unwrap();
        fs::write(ls.join("CURRENT"), "MANIFEST-000001\n").unwrap();
        fs::write(ls.join("MANIFEST-000001"), b"ls-ok").unwrap();
        fs::write(idb.join("CURRENT"), "MANIFEST-000001\n").unwrap();
        let locked_manifest = idb.join("MANIFEST-000001");
        fs::write(&locked_manifest, b"idb-ok").unwrap();

        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&locked_manifest)
            .unwrap();

        before_cef(dir.path());
        let first: Report =
            serde_json::from_slice(&fs::read(dir.path().join("chromium").join(MARKER)).unwrap())
                .unwrap();
        assert_eq!(
            first.status, "partial",
            "failed IndexedDB copy must surface as partial"
        );
        assert!(first.pending_stores.iter().any(|s| s == "idb:pages"));
        assert!(first.committed_stores.iter().any(|s| s == "ls:pages"));
        drop(lock);

        // Simulate the user modifying the already-committed Local Storage before retry.
        let committed_ls = dir
            .path()
            .join("chromium")
            .join("pages")
            .join("Local Storage")
            .join("leveldb")
            .join("MANIFEST-000001");
        fs::write(&committed_ls, b"user-updated-ls").unwrap();

        before_cef(dir.path());
        let second: Report =
            serde_json::from_slice(&fs::read(dir.path().join("chromium").join(MARKER)).unwrap())
                .unwrap();
        assert_eq!(second.status, "migrated");
        assert!(second.pending_stores.is_empty());
        assert_eq!(
            fs::read(&committed_ls).unwrap(),
            b"user-updated-ls",
            "retry must never overwrite already-committed user data"
        );
        assert_eq!(
            fs::read(
                dir.path()
                    .join("chromium")
                    .join("pages")
                    .join("IndexedDB")
                    .join("http_127.0.0.1_41937.indexeddb.leveldb")
                    .join("MANIFEST-000001")
            )
            .unwrap(),
            b"idb-ok"
        );
    }

    fn create_cookies_schema(conn: &Connection, include_cross_site: bool) {
        let extra = if include_cross_site {
            ", top_frame_site_key TEXT NOT NULL DEFAULT '', has_cross_site_ancestor INTEGER NOT NULL DEFAULT 0"
        } else {
            ", top_frame_site_key TEXT NOT NULL DEFAULT ''"
        };
        conn.execute_batch(&format!(
            "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
             INSERT INTO meta VALUES ('version', '24');
             CREATE TABLE cookies (
                 host_key TEXT NOT NULL,
                 name TEXT NOT NULL,
                 value TEXT NOT NULL,
                 encrypted_value BLOB NOT NULL,
                 path TEXT NOT NULL,
                 expires_utc INTEGER NOT NULL,
                 is_secure INTEGER NOT NULL,
                 is_httponly INTEGER NOT NULL,
                 samesite INTEGER NOT NULL,
                 has_expires INTEGER NOT NULL,
                 priority INTEGER NOT NULL,
                 source_scheme INTEGER NOT NULL,
                 source_port INTEGER NOT NULL
                 {extra}
             );"
        ))
        .unwrap();
    }

    #[test]
    fn locked_sqlite_wal_does_not_restore_deleted_cookies_and_marks_retry() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let stage = tempfile::tempdir().unwrap();
        let tmp_db = stage.path().join("Cookies");

        // Build a real WAL-mode Cookies DB with two checkpointed cookies, then delete one only in
        // the uncheckpointed -wal file.
        let conn = Connection::open(&tmp_db).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
            .unwrap();
        create_cookies_schema(&conn, true);
        conn.execute(
            "INSERT INTO cookies VALUES ('example.com', 'kept', 'v1', X'', '/', 0, 1, 1, 1, 0, 1, 2, 443, '', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO cookies VALUES ('example.com', 'logged_out', 'v2', X'', '/', 0, 1, 1, 1, 0, 1, 2, 443, '', 0)",
            [],
        )
        .unwrap();
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .unwrap();
        conn.execute("DELETE FROM cookies WHERE name = 'logged_out'", [])
            .unwrap();

        let eb = dir.path().join("pages").join("EBWebView");
        let net = eb.join("Default").join("Network");
        fs::create_dir_all(&net).unwrap();
        let cookies_src = net.join("Cookies");
        let wal_src = sidecar_path(&cookies_src, "-wal");
        // Snapshot the open WAL DB using shared read mode before closing `conn` (closing cleanly
        // would auto-checkpoint the WAL into the main DB).
        let copy_shared = |from: &Path, to: &Path| {
            let mut src = OpenOptions::new()
                .read(true)
                .share_mode(0x7)
                .open(from)
                .unwrap();
            let mut dst = File::create(to).unwrap();
            io::copy(&mut src, &mut dst).unwrap();
        };
        copy_shared(&tmp_db, &cookies_src);
        copy_shared(&sidecar_path(&tmp_db, "-wal"), &wal_src);
        drop(conn);

        assert!(
            wal_src.exists(),
            "WAL file with uncheckpointed deletion must exist"
        );

        // Lock ONLY Cookies-wal: Cookies itself remains readable, which used to reimport the
        // deleted cookie from the stale main DB.
        let wal_lock = OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&wal_src)
            .unwrap();

        let work1 = tempfile::tempdir().unwrap();
        let mut report1 = Report::default();
        let first = read_cookies_from_copy(&eb, work1.path(), &mut report1);
        assert!(
            first.is_empty(),
            "missing WAL must never fall back to stale main DB cookies"
        );
        assert!(
            report1.cookies_retry,
            "locked WAL must mark cookies for retry"
        );
        assert!(!report1.cookies_damaged);
        drop(wal_lock);

        let work2 = tempfile::tempdir().unwrap();
        let mut report2 = Report::default();
        let second = read_cookies_from_copy(&eb, work2.path(), &mut report2);
        assert!(!report2.cookies_retry);
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].name, "kept");
        assert!(
            !second.iter().any(|c| c.name == "logged_out"),
            "deleted cookie in WAL must stay deleted after recovery"
        );
    }

    #[test]
    fn partitioned_cookies_preserve_partition_key_and_skip_unrepresentable_partitions() {
        let dir = tempfile::tempdir().unwrap();
        let eb = dir.path().join("pages").join("EBWebView");
        let net = eb.join("Default").join("Network");
        fs::create_dir_all(&net).unwrap();

        let conn = Connection::open(net.join("Cookies")).unwrap();
        create_cookies_schema(&conn, true);
        // Same host_key, name and path under two distinct top-level sites.
        conn.execute(
            "INSERT INTO cookies VALUES ('embed.example', 'sid', 'val-a', X'', '/', 0, 1, 1, 0, 0, 1, 2, 443, 'https://site-a.example', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO cookies VALUES ('embed.example', 'sid', 'val-b', X'', '/', 0, 1, 1, 0, 0, 1, 2, 443, 'https://site-b.example', 0)",
            [],
        )
        .unwrap();
        // Opaque / nonce partition key that cannot be represented in CDP CookiePartitionKey.
        conn.execute(
            "INSERT INTO cookies VALUES ('embed.example', 'sid', 'val-nonce', X'', '/', 0, 1, 1, 0, 0, 1, 2, 443, 'https://site-c.example nonce-abc', 1)",
            [],
        )
        .unwrap();
        // Ordinary unpartitioned cookie.
        conn.execute(
            "INSERT INTO cookies VALUES ('plain.example', 'theme', 'dark', X'', '/', 0, 1, 0, 1, 0, 1, 2, 443, '', 0)",
            [],
        )
        .unwrap();
        drop(conn);

        let work = tempfile::tempdir().unwrap();
        let mut report = Report::default();
        let cookies = read_cookies_from_copy(&eb, work.path(), &mut report);
        assert_eq!(report.cookies_found, 4);
        assert_eq!(report.cookies_partitioned_skipped, 1);
        assert_eq!(cookies.len(), 3);

        let params: Vec<Value> = cookies.iter().map(cdp_cookie_param).collect();
        let a = params.iter().find(|p| p["value"] == "val-a").unwrap();
        assert_eq!(a["partitionKey"]["topLevelSite"], "https://site-a.example");
        assert_eq!(a["partitionKey"]["hasCrossSiteAncestor"], true);

        let b = params.iter().find(|p| p["value"] == "val-b").unwrap();
        assert_eq!(b["partitionKey"]["topLevelSite"], "https://site-b.example");
        assert_eq!(b["partitionKey"]["hasCrossSiteAncestor"], false);

        let plain = params.iter().find(|p| p["value"] == "dark").unwrap();
        assert!(plain.get("partitionKey").is_none());

        // Older schema missing `has_cross_site_ancestor` must skip partitioned cookies rather than
        // dropping their partition key and merging them into unpartitioned storage.
        let legacy_dir = tempfile::tempdir().unwrap();
        let legacy_eb = legacy_dir.path().join("pages").join("EBWebView");
        let legacy_net = legacy_eb.join("Default").join("Network");
        fs::create_dir_all(&legacy_net).unwrap();
        let legacy_conn = Connection::open(legacy_net.join("Cookies")).unwrap();
        create_cookies_schema(&legacy_conn, false);
        legacy_conn
            .execute(
                "INSERT INTO cookies VALUES ('embed.example', 'sid', 'val-legacy', X'', '/', 0, 1, 1, 0, 0, 1, 2, 443, 'https://site-a.example')",
                [],
            )
            .unwrap();
        drop(legacy_conn);

        let legacy_work = tempfile::tempdir().unwrap();
        let mut legacy_report = Report::default();
        let legacy_cookies =
            read_cookies_from_copy(&legacy_eb, legacy_work.path(), &mut legacy_report);
        assert!(legacy_cookies.is_empty());
        assert_eq!(legacy_report.cookies_partitioned_skipped, 1);
    }

    fn sample_cookie(name: &str, partition: Option<CookiePartition>) -> PendingCookie {
        PendingCookie {
            host_key: "example.com".into(),
            name: name.into(),
            value: "secret".into(),
            path: "/".into(),
            expires_sec: None,
            is_secure: true,
            is_httponly: true,
            same_site: Some("Lax"),
            priority: Some("Medium"),
            source_scheme: 2,
            source_port: 443,
            partition,
        }
    }

    #[test]
    fn failed_permission_cookie_batch_or_flush_does_not_mark_complete() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("chromium").join(MARKER);

        // 1. Permission write fails -> permissions_applied stays false and retryable.
        let mut p1 = Pending {
            marker_path: marker.clone(),
            report: Report {
                status: "migrated".into(),
                cef_version: "158.0.0.0".into(),
                permissions_migrated: 1,
                cookies_applied: true,
                permissions_applied: false,
                ..Default::default()
            },
            cookies: Vec::new(),
            permissions: vec![PendingPermission {
                origin: "https://mail.example".into(),
                pref_name: "notifications",
                state: PermissionState::Allow,
            }],
        };
        apply_pending_with(
            &mut p1,
            |_| Some(vec![false]),
            |_| true,
            |_| SingleCookieOutcome::Written,
            || true,
        );
        let saved1: Report = serde_json::from_slice(&fs::read(&marker).unwrap()).unwrap();
        assert!(!saved1.permissions_applied);
        assert!(saved1.permissions_retry);
        assert_eq!(p1.permissions.len(), 1);

        // 2. Cookie batch times out and single fallback fails -> cookies_applied stays false.
        let mut p2 = Pending {
            marker_path: marker.clone(),
            report: Report {
                status: "migrated".into(),
                cef_version: "158.0.0.0".into(),
                cookies_found: 1,
                cookies_decrypted: 1,
                cookies_applied: false,
                permissions_applied: true,
                ..Default::default()
            },
            cookies: vec![sample_cookie("sid", None)],
            permissions: Vec::new(),
        };
        apply_pending_with(
            &mut p2,
            |_| Some(Vec::new()),
            |_| false,
            |_| SingleCookieOutcome::Failed,
            || true,
        );
        let saved2: Report = serde_json::from_slice(&fs::read(&marker).unwrap()).unwrap();
        assert!(!saved2.cookies_applied);
        assert!(saved2.cookies_retry);
        assert_eq!(saved2.cookies_written, 0);
        assert_eq!(p2.cookies.len(), 1);

        // 3. Cookie writes succeed in memory, but flush_store fails -> cookies_applied stays false.
        let mut p3 = Pending {
            marker_path: marker.clone(),
            report: Report {
                status: "migrated".into(),
                cef_version: "158.0.0.0".into(),
                cookies_found: 2,
                cookies_decrypted: 2,
                cookies_applied: false,
                permissions_applied: true,
                ..Default::default()
            },
            cookies: vec![
                sample_cookie("plain", None),
                sample_cookie(
                    "part",
                    Some(CookiePartition {
                        top_level_site: "https://site-a.example".into(),
                        has_cross_site_ancestor: true,
                    }),
                ),
            ],
            permissions: Vec::new(),
        };
        apply_pending_with(
            &mut p3,
            |_| Some(Vec::new()),
            |_| true,
            |_| SingleCookieOutcome::Written,
            || false,
        );
        let saved3: Report = serde_json::from_slice(&fs::read(&marker).unwrap()).unwrap();
        assert!(
            !saved3.cookies_applied,
            "unflushed cookies must not count as complete"
        );
        assert!(saved3.cookies_retry);
        assert_eq!(saved3.cookies_written, 0);

        // 4. All writes + flush succeed, except a partitioned cookie CEF rejects -> counted as
        // cookies_partitioned_skipped (never merged), and clean writes are confirmed complete.
        let mut p4 = Pending {
            marker_path: marker.clone(),
            report: Report {
                status: "migrated".into(),
                cef_version: "158.0.0.0".into(),
                cookies_found: 2,
                cookies_decrypted: 2,
                cookies_applied: false,
                permissions_applied: true,
                ..Default::default()
            },
            cookies: vec![
                sample_cookie("plain", None),
                sample_cookie(
                    "part",
                    Some(CookiePartition {
                        top_level_site: "https://site-a.example".into(),
                        has_cross_site_ancestor: true,
                    }),
                ),
            ],
            permissions: Vec::new(),
        };
        apply_pending_with(
            &mut p4,
            |_| Some(Vec::new()),
            |_| true,
            |_| SingleCookieOutcome::Rejected,
            || true,
        );
        let saved4: Report = serde_json::from_slice(&fs::read(&marker).unwrap()).unwrap();
        assert!(saved4.cookies_applied);
        assert!(!saved4.cookies_retry);
        assert_eq!(saved4.cookies_written, 1);
        assert_eq!(saved4.cookies_partitioned_skipped, 1);
        assert_eq!(saved4.status, "partial");

        // Plain-English notice is returned once and then silenced.
        let msg = take_notice(dir.path()).expect("partial migration must inform the user");
        assert!(msg.contains("embedded site sign-ins"));
        assert!(
            take_notice(dir.path()).is_none(),
            "notice must only be shown once"
        );
    }
}
