//! Fetches one extension from the Chrome Web Store, checks it and unpacks it.
use crate::error::{AppError, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::Path,
    time::Duration,
};

const STORE: &str = "https://clients2.google.com/service/update2/crx";
/// The only place the store may send a download to.
const FILES: &str = "clients2.googleusercontent.com";
const LARGEST: u64 = 120 * 1024 * 1024;
const LARGEST_UNPACKED: u64 = 600 * 1024 * 1024;
const MOST_FILES: usize = 20_000;
/// Touched whenever the store was asked, so it is asked once a day.
pub const ASKED: &str = "asked";

fn unreachable() -> AppError {
    AppError::Unavailable("Couldn't reach the Chrome Web Store. Check your connection.".into())
}
fn damaged() -> AppError {
    AppError::Forbidden(
        "What arrived was damaged or not signed by its maker, so it was thrown away.".into(),
    )
}

#[derive(Debug, PartialEq, Eq)]
struct Offer {
    url: String,
    version: String,
    sha256: String,
    size: u64,
}

fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let from = tag.find(&format!(" {name}=\""))? + name.len() + 3;
    let rest = &tag[from..];
    Some(&rest[..rest.find('"')?])
}

/// What the store answers with. None if there is nothing newer.
fn offer(answer: &str) -> Result<Option<Offer>> {
    let from = answer.find("<updatecheck ").ok_or_else(unreachable)?;
    let tag = &answer[from..];
    let tag = &tag[..tag.find('>').ok_or_else(unreachable)?];
    match attribute(tag, "status") {
        Some("noupdate") => return Ok(None),
        Some("ok") => {}
        _ => return Err(unreachable()),
    }
    let found = |name| attribute(tag, name).ok_or_else(unreachable);
    let url = url::Url::parse(found("codebase")?).map_err(|_| unreachable())?;
    let version = found("version")?.to_owned();
    let size = found("size")?.parse().map_err(|_| unreachable())?;
    let known = url.scheme() == "https" && url.host_str() == Some(FILES);
    if !known || super::number(&version).is_none() || size > LARGEST {
        return Err(damaged());
    }
    Ok(Some(Offer {
        url: url.into(),
        version,
        sha256: found("hash_sha256")?.to_ascii_lowercase(),
        size,
    }))
}

/// One field of a protocol buffer that holds bytes: its number, itself and what follows it.
fn field(from: &[u8]) -> Option<(u64, &[u8], &[u8])> {
    fn varint(from: &[u8]) -> Option<(u64, &[u8])> {
        let mut value = 0u64;
        for (i, byte) in from.iter().enumerate().take(9) {
            value |= u64::from(byte & 0x7f) << (7 * i);
            if byte & 0x80 == 0 {
                return Some((value, &from[i + 1..]));
            }
        }
        None
    }
    let (tag, rest) = varint(from)?;
    if tag & 7 != 2 {
        return None;
    }
    let (length, rest) = varint(rest)?;
    let length = usize::try_from(length).ok().filter(|n| *n <= rest.len())?;
    Some((tag >> 3, &rest[..length], &rest[length..]))
}
fn fields(mut from: &[u8]) -> Option<Vec<(u64, &[u8])>> {
    let mut all = Vec::new();
    while !from.is_empty() {
        let (number, value, rest) = field(from)?;
        all.push((number, value));
        from = rest;
    }
    Some(all)
}
fn one<'a>(all: &[(u64, &'a [u8])], number: u64) -> Option<&'a [u8]> {
    all.iter().find(|f| f.0 == number).map(|f| f.1)
}

/// The letters an extension is known by: the front of its key's hash, written from a to p.
fn name_of(key: &[u8]) -> String {
    Sha256::digest(key)[..16]
        .iter()
        .flat_map(|b| [b >> 4, b & 15])
        .map(|n| char::from(b'a' + n))
        .collect()
}

struct Opened<'a> {
    /// The maker's public key, which gives the extension its name wherever it is loaded.
    key: &'a [u8],
    archive: &'a [u8],
}

/// Opens a CRX3 file, if it is signed with the very key that `id` stands for.
fn open<'a>(file: &'a [u8], id: &str) -> Option<Opened<'a>> {
    let word = |at: usize| Some(u32::from_le_bytes(file.get(at..at + 4)?.try_into().ok()?));
    if file.get(..4)? != b"Cr24" || word(4)? != 3 {
        return None;
    }
    let end = 12usize.checked_add(word(8)? as usize)?;
    let header = fields(file.get(12..end)?)?;
    let archive = file.get(end..)?;
    let signed = one(&header, 10_000)?;
    let mut said = b"CRX3 SignedData\0".to_vec();
    said.extend((signed.len() as u32).to_le_bytes());
    said.extend(signed);
    said.extend(archive);
    let hash = Sha256::digest(&said);
    for (_, proof) in header.iter().filter(|f| f.0 == 2) {
        let proof = fields(proof)?;
        let (key, signature) = (one(&proof, 1)?, one(&proof, 2)?);
        if name_of(key) == id {
            return signature_holds(key, &hash, signature).then_some(Opened { key, archive });
        }
    }
    None
}

/// RSA with SHA-256, checked by Windows.
#[cfg(windows)]
fn signature_holds(key: &[u8], hash: &[u8], signature: &[u8]) -> bool {
    use windows::Win32::Security::Cryptography::*;
    unsafe {
        let mut info = std::ptr::null_mut::<CERT_PUBLIC_KEY_INFO>();
        let mut size = 0u32;
        if CryptDecodeObjectEx(
            X509_ASN_ENCODING,
            X509_PUBLIC_KEY_INFO,
            key,
            CRYPT_DECODE_ALLOC_FLAG,
            None,
            Some((&raw mut info).cast()),
            &mut size,
        )
        .is_err()
            || info.is_null()
        {
            return false;
        }
        let mut handle = BCRYPT_KEY_HANDLE::default();
        let taken = CryptImportPublicKeyInfoEx2(
            X509_ASN_ENCODING,
            info,
            CRYPT_IMPORT_PUBLIC_KEY_FLAGS(0),
            None,
            &mut handle,
        )
        .is_ok();
        let _ = windows::Win32::Foundation::LocalFree(Some(windows::Win32::Foundation::HLOCAL(
            info.cast(),
        )));
        if !taken {
            return false;
        }
        let padding = BCRYPT_PKCS1_PADDING_INFO {
            pszAlgId: BCRYPT_SHA256_ALGORITHM,
        };
        let holds = BCryptVerifySignature(
            handle,
            Some((&raw const padding).cast()),
            hash,
            signature,
            BCRYPT_PAD_PKCS1,
        )
        .is_ok();
        let _ = BCryptDestroyKey(handle);
        holds
    }
}
#[cfg(not(windows))]
fn signature_holds(_key: &[u8], _hash: &[u8], _signature: &[u8]) -> bool {
    false
}

/// Unpacks an extension into a folder that is not there yet. Its manifest gets the maker's key,
/// without which it would be a stranger to its own servers.
fn unpack(opened: &Opened, into: &Path) -> Result<()> {
    let mut zip = zip::ZipArchive::new(Cursor::new(opened.archive)).map_err(|_| damaged())?;
    if zip.len() > MOST_FILES {
        return Err(damaged());
    }
    let mut left = LARGEST_UNPACKED;
    for i in 0..zip.len() {
        let mut file = zip.by_index(i).map_err(|_| damaged())?;
        let name = file.enclosed_name().ok_or_else(damaged)?;
        // The store's own notes, which a browser refuses to load from a folder.
        if name.starts_with("_metadata") {
            continue;
        }
        let to = into.join(&name);
        if file.is_dir() {
            fs::create_dir_all(&to)?;
            continue;
        }
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out = fs::File::create(&to)?;
        let wrote = std::io::copy(&mut (&mut file).take(left + 1), &mut out)?;
        left = left.checked_sub(wrote).ok_or_else(damaged)?;
    }
    let path = into.join("manifest.json");
    let text = fs::read_to_string(&path).map_err(|_| damaged())?;
    let mut manifest: serde_json::Value =
        serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| damaged())?;
    let all = manifest.as_object_mut().ok_or_else(damaged)?;
    all.insert("key".into(), STANDARD.encode(opened.key).into());
    fs::write(&path, serde_json::to_vec(&manifest)?)?;
    Ok(())
}

/// Checks a whole file and puts it on the shelf under its version.
fn shelve(file: &[u8], home: &Path, id: &str, version: &str) -> Result<()> {
    let opened = open(file, id).ok_or_else(damaged)?;
    let making = home.join(format!(".new-{}", crate::store::new_id()));
    fs::create_dir_all(&making)?;
    let done = unpack(&opened, &making).and_then(|()| {
        let place = home.join(version);
        if place.exists() {
            fs::remove_dir_all(&place)?;
        }
        Ok(fs::rename(&making, &place)?)
    });
    if done.is_err() {
        let _ = fs::remove_dir_all(&making);
    }
    done
}

/// Copies that a newer one has replaced, and what a stopped download left.
fn tidy(home: &Path, keep: &[&str]) {
    for old in fs::read_dir(home).into_iter().flatten().flatten() {
        let name = old.file_name();
        if old.path().is_dir() && !keep.iter().any(|k| name == *k) {
            let _ = fs::remove_dir_all(old.path());
        } else if old.path().extension().is_some_and(|e| e == "part") {
            let _ = fs::remove_file(old.path());
        }
    }
}

/// Seconds between tries that got nothing.
const PATIENCE: [u64; 5] = [1, 3, 6, 12, 20];

enum Trouble {
    /// The connection ended early or never came about.
    Cut,
    /// What came is not what was offered.
    Wrong,
}

fn size_of(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// A hash as it may be in a file's name.
fn short_name(sha256: &str) -> Result<&str> {
    let plain = sha256.len() == 64 && sha256.bytes().all(|b| b.is_ascii_hexdigit());
    plain.then_some(&sha256[..32]).ok_or_else(damaged)
}

/// Adds what is missing to the part of a file that is here. False once nobody waits for it.
async fn more(
    client: &reqwest::Client,
    offer: &Offer,
    part: &Path,
    progress: &(dyn Fn(u8) -> bool + Send + Sync),
) -> std::result::Result<bool, Trouble> {
    let have = size_of(part);
    if have == offer.size {
        return Ok(true);
    }
    let mut ask = client.get(&offer.url);
    if have > 0 {
        ask = ask.header("range", format!("bytes={have}-"));
    }
    let mut coming = ask.send().await.map_err(|_| Trouble::Cut)?;
    // A server that does not know how to go on sends all of it again.
    let goes_on = have > 0 && coming.status().as_u16() == 206;
    if !goes_on && coming.status().as_u16() != 200 {
        return Err(if have > 0 && coming.status().as_u16() == 416 {
            Trouble::Wrong
        } else {
            Trouble::Cut
        });
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(goes_on)
        .truncate(!goes_on)
        .open(part)
        .map_err(|_| Trouble::Cut)?;
    let mut size = if goes_on { have } else { 0 };
    while let Some(piece) = coming.chunk().await.map_err(|_| Trouble::Cut)? {
        size += piece.len() as u64;
        if size > offer.size {
            return Err(Trouble::Wrong);
        }
        file.write_all(&piece).map_err(|_| Trouble::Cut)?;
        // The last of it is the checking and unpacking.
        if !progress((size * 95 / offer.size.max(1)) as u8) {
            return Ok(false);
        }
    }
    if size == offer.size {
        Ok(true)
    } else {
        Err(Trouble::Cut)
    }
}

/// Brings the newest version to the shelf and returns it, or None if it is there already.
/// `progress` hears percentages and answers false once nobody waits for this any more.
pub async fn fetch(
    shelf: &Path,
    id: &str,
    known: Option<&str>,
    progress: &(dyn Fn(u8) -> bool + Send + Sync),
) -> Result<Option<String>> {
    let home = shelf.join(id);
    fs::create_dir_all(&home)?;
    let client = reqwest::Client::builder()
        .user_agent("Nagi")
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| unreachable())?;
    let engine = tauri::webview_version().unwrap_or_else(|_| "140.0.0.0".into());
    let engine = engine.split(' ').next().unwrap_or_default();
    let have = known.map(|v| format!("%26v%3D{v}")).unwrap_or_default();
    let ask = format!(
        "{STORE}?response=updatecheck&acceptformat=crx3&prodversion={engine}&x=id%3D{id}{have}%26uc"
    );
    let answer = client.get(ask).send().await.map_err(|_| unreachable())?;
    let answer = answer.error_for_status().map_err(|_| unreachable())?;
    let answer = answer.text().await.map_err(|_| unreachable())?;
    let offered = offer(&answer)?;
    fs::write(home.join(ASKED), "")?;
    let Some(offer) = offered.filter(|o| known != Some(o.version.as_str())) else {
        return Ok(None);
    };

    // Named by what the whole of it must be, so only the rest of the very same file is added.
    let part = home.join(format!("{}.part", short_name(&offer.sha256)?));
    let mut wait = PATIENCE.iter();
    loop {
        let before = size_of(&part);
        match more(&client, &offer, &part, progress).await {
            Ok(true) => break,
            Ok(false) => return Ok(None),
            Err(Trouble::Wrong) => {
                let _ = fs::remove_file(&part);
                return Err(damaged());
            }
            Err(Trouble::Cut) => {
                // A slow connection that gets somewhere may take as long as it needs.
                if size_of(&part) > before {
                    wait = PATIENCE.iter();
                }
                let seconds = *wait.next().ok_or_else(unreachable)?;
                let rest = move || std::thread::sleep(Duration::from_secs(seconds));
                let _ = tauri::async_runtime::spawn_blocking(rest).await;
            }
        }
    }
    let file = fs::read(&part)?;
    fs::remove_file(&part)?;
    let hash: String = Sha256::digest(&file)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if hash != offer.sha256 {
        return Err(damaged());
    }
    let (version, name) = (offer.version.clone(), id.to_owned());
    let place = home.clone();
    tauri::async_runtime::spawn_blocking(move || shelve(&file, &place, &name, &version))
        .await
        .map_err(|_| damaged())??;
    // The one in use stays until the next time, for the pages that are open with it.
    tidy(&home, &[&offer.version, known.unwrap_or_default()]);
    Ok(Some(offer.version))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tiny extension signed with a key made for this test. `testdata/make.py` makes it.
    const SMALL: &[u8] = include_bytes!("testdata/small.crx");
    #[cfg(windows)]
    const ID: &str = include_str!("testdata/small.id");

    #[test]
    fn reads_what_the_store_answers() {
        let answer = r#"<gupdate><app appid="x" status="ok"><updatecheck codebase="https://clients2.googleusercontent.com/crx/a.crx" hash_sha256="AB12" size="77" status="ok" version="2026.11.2"/></app></gupdate>"#;
        let got = offer(answer).unwrap().unwrap();
        assert_eq!((got.version.as_str(), got.size), ("2026.11.2", 77));
        assert_eq!(got.sha256, "ab12");
        let none = r#"<app status="ok"><updatecheck status="noupdate"/></app>"#;
        assert_eq!(offer(none).unwrap(), None);
        assert!(offer("<html>no</html>").is_err());
        for bad in [
            answer.replace("clients2.googleusercontent.com", "example.com"),
            answer.replace("https://", "http://"),
            answer.replace("2026.11.2", "..\\up"),
            answer.replace("\"77\"", "\"999999999\""),
        ] {
            assert!(offer(&bad).is_err(), "{bad}");
        }
    }

    /// Answers each request in turn: what it says first, and how much of `SMALL` it then sends.
    fn server(answers: Vec<(&'static str, std::ops::Range<usize>)>) -> (String, Asked) {
        use std::io::Read;
        let door = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/a.crx", door.local_addr().unwrap());
        let asked = std::thread::spawn(move || {
            let mut asked = Vec::new();
            for (status, piece) in answers {
                let (mut guest, _) = door.accept().unwrap();
                let mut words = [0; 4096];
                let n = guest.read(&mut words).unwrap();
                asked.push(String::from_utf8_lossy(&words[..n]).to_lowercase());
                let whole = SMALL.len() - piece.start;
                write!(
                    guest,
                    "HTTP/1.1 {status}\r\ncontent-length: {whole}\r\n\r\n"
                )
                .unwrap();
                guest.write_all(&SMALL[piece]).unwrap();
            }
            asked
        });
        (url, asked)
    }
    type Asked = std::thread::JoinHandle<Vec<String>>;

    #[test]
    fn a_download_that_broke_off_goes_on_where_it_was() {
        let home = tempfile::tempdir().unwrap();
        let part = home.path().join("a.part");
        let all = SMALL.len();
        let go = |url: String| {
            let offer = Offer {
                version: "1".into(),
                url,
                sha256: String::new(),
                size: all as u64,
            };
            let client = reqwest::Client::new();
            tauri::async_runtime::block_on(more(&client, &offer, &part, &|_| true))
        };

        let (url, asked) = server(vec![("200 OK", 0..100), ("206 Partial Content", 100..all)]);
        assert!(matches!(go(url.clone()), Err(Trouble::Cut)));
        assert_eq!(size_of(&part), 100);
        assert!(matches!(go(url), Ok(true)));
        assert_eq!(fs::read(&part).unwrap(), SMALL);
        let asked = asked.join().unwrap();
        assert!(!asked[0].contains("range:"));
        assert!(asked[1].contains("range: bytes=100-"));

        // One that cannot go on starts over, and nothing is there twice.
        fs::write(&part, &SMALL[..60]).unwrap();
        let (url, asked) = server(vec![("200 OK", 0..all)]);
        assert!(matches!(go(url), Ok(true)));
        assert_eq!(fs::read(&part).unwrap(), SMALL);
        asked.join().unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn only_the_right_signature_opens_it() {
        let id = ID.trim();
        assert!(open(SMALL, id).is_some());
        assert!(open(SMALL, "nngceckbapebfimnlniiiahkandclblb").is_none());
        // One bit of the contents, of the signature and of the header.
        for at in [SMALL.len() - 30, SMALL.len() / 2, 40] {
            let mut other = SMALL.to_vec();
            other[at] ^= 1;
            assert!(open(&other, id).is_none(), "changed at {at}");
        }
        for short in [0, 3, 11, 40, 200] {
            assert!(open(&SMALL[..short], id).is_none());
        }
    }

    #[cfg(windows)]
    #[test]
    fn it_is_put_on_the_shelf_whole_and_keeps_its_name() {
        let dir = tempfile::tempdir().unwrap();
        shelve(SMALL, dir.path(), ID.trim(), "1.2.3").unwrap();
        shelve(SMALL, dir.path(), ID.trim(), "1.2.3").unwrap();
        let home = dir.path().join("1.2.3");
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(home.join("manifest.json")).unwrap()).unwrap();
        let key = STANDARD.decode(manifest["key"].as_str().unwrap()).unwrap();
        assert_eq!(name_of(&key), ID.trim());
        assert!(home.join("popup/index.html").is_file());
        assert!(!home.join("_metadata").exists());
        assert!(shelve(b"Cr24", dir.path(), ID.trim(), "2.0").is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1, "no leftovers");
        shelve(SMALL, dir.path(), ID.trim(), "1.3").unwrap();
        tidy(dir.path(), &["1.3"]);
        assert!(!home.exists() && dir.path().join("1.3").exists());
    }
}
