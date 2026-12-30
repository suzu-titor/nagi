//! Unpacks what Notion exports, a zip as it came, into a folder of Nagi's own that is gone when
//! the import is over. Nothing in the zip can be written anywhere else, only pages and tables
//! come out, and there is a limit to how much.
use super::*;
use std::io::Read;

/// Entries in all the zips together.
const MOST_ENTRIES: usize = 40_000;
/// Bytes that are written, in all.
const MOST_BYTES: u64 = 1024 * 1024 * 1024;
const MOST_NAMED: usize = 20;
const FOLDERS: &str = "nagi-unpack-";

pub(super) struct Unpacked {
    dir: PathBuf,
    /// What was not taken out, by name, the first few.
    pub left_out: Vec<String>,
}

impl Drop for Unpacked {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

impl Unpacked {
    /// Where the pages are, past the folders that an export wraps them in.
    pub(super) fn root(&self) -> PathBuf {
        let mut at = self.dir.join("pages");
        loop {
            let Ok(entries) = fs::read_dir(&at) else {
                return at;
            };
            let entries: Vec<_> = entries.flatten().take(2).collect();
            let [only] = entries.as_slice() else {
                return at;
            };
            let name = only.file_name().to_string_lossy().into_owned();
            if !only.path().is_dir() || !(name.starts_with("Export-") || name == "Private & Shared")
            {
                return at;
            }
            at = only.path();
        }
    }
}

struct Budget {
    entries: usize,
    bytes: u64,
}

fn unreadable() -> AppError {
    AppError::Invalid("That file is not a zip that Nagi can read.".into())
}

fn too_large() -> AppError {
    AppError::Invalid(
        "That export is too large: more than 40,000 files, or 1 GB of pages. Export less at a time."
            .into(),
    )
}

/// The parts of the path of an entry. `None` when it could lead out of the folder, which no
/// export does, so then the whole zip is refused.
fn parts(name: &str) -> Option<Vec<String>> {
    let name = name.replace('\\', "/");
    if name.starts_with('/') {
        return None;
    }
    let mut out = Vec::new();
    for part in name.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        let drive = part.len() == 2 && part.ends_with(':');
        // Windows drops dots and spaces at the end, so `.. ` is `..` there.
        if drive || part.trim_end_matches([' ', '.']).is_empty() {
            return None;
        }
        out.push(part.to_string());
    }
    Some(out)
}

/// A name that Windows cannot give a file.
fn unusable(part: &str) -> bool {
    let stem = part
        .split('.')
        .next()
        .unwrap_or(part)
        .trim_end()
        .to_ascii_lowercase();
    let device = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || (stem.len() == 4
            && (stem.starts_with("com") || stem.starts_with("lpt"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    device
        || part
            .chars()
            .any(|c| c.is_control() || "<>:\"|?*".contains(c))
}

fn kind_of(name: &str) -> String {
    Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

/// Writes one entry to a new file, as far as the budget goes.
fn write(from: &mut impl Read, to: &Path, budget: &mut Budget) -> Result<bool> {
    let made = fs::OpenOptions::new().write(true).create_new(true).open(to);
    let Ok(mut file) = made else {
        return Ok(false);
    };
    let written =
        std::io::copy(&mut from.take(budget.bytes + 1), &mut file).map_err(|_| unreadable())?;
    budget.bytes = budget.bytes.checked_sub(written).ok_or_else(too_large)?;
    Ok(true)
}

fn take_out(
    zip: &Path,
    dir: &Path,
    nested: bool,
    budget: &mut Budget,
    left_out: &mut Vec<String>,
) -> Result<()> {
    let mut archive = zip::ZipArchive::new(fs::File::open(zip)?).map_err(|_| unreadable())?;
    budget.entries = budget
        .entries
        .checked_sub(archive.len())
        .ok_or_else(too_large)?;
    for at in 0..archive.len() {
        let mut entry = archive.by_index(at).map_err(|_| unreadable())?;
        let name = entry.name().map_err(|_| unreadable())?.into_owned();
        let parts = parts(&name).ok_or_else(|| {
            AppError::Invalid(
                "That zip has a file that would be written outside its folder, so Nagi left it alone."
                    .into(),
            )
        })?;
        let link = entry
            .unix_mode()
            .is_some_and(|m| m & 0o170_000 == 0o120_000);
        let Some(last) = parts.last().filter(|_| !entry.is_dir()) else {
            continue;
        };
        let kind = kind_of(last);
        // A large export is a zip of zips.
        let inner = kind == "zip" && !nested;
        if !inner && !matches!(kind.as_str(), "md" | "markdown" | "csv") {
            continue;
        }
        let mut named = |name: &str| {
            if left_out.len() < MOST_NAMED {
                left_out.push(name.into());
            }
        };
        if link || parts.iter().any(|p| unusable(p)) {
            named(&name);
            continue;
        }
        if inner {
            let part = dir.join("part.zip");
            let _ = fs::remove_file(&part);
            write(&mut entry, &part, budget)?;
            take_out(&part, dir, true, budget, left_out)?;
            fs::remove_file(&part)?;
            continue;
        }
        let mut to = dir.join("pages");
        to.extend(&parts);
        let made = match to.parent().map(fs::create_dir_all) {
            Some(Ok(())) => write(&mut entry, &to, budget)?,
            _ => false,
        };
        if !made {
            named(&name);
        }
    }
    Ok(())
}

/// Folders that a crash left behind, older than a day.
fn sweep(temp: &Path) {
    let day = std::time::Duration::from_secs(24 * 60 * 60);
    let Ok(entries) = fs::read_dir(temp) else {
        return;
    };
    for entry in entries.flatten() {
        let ours = entry.file_name().to_string_lossy().starts_with(FOLDERS);
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|at| at.elapsed().is_ok_and(|age| age > day));
        if ours && old {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn unpack_within(zip: &Path, temp: &Path, mut budget: Budget) -> Result<Unpacked> {
    sweep(temp);
    let mut out = Unpacked {
        dir: temp.join(format!("{FOLDERS}{}", new_id())),
        left_out: Vec::new(),
    };
    fs::create_dir_all(out.dir.join("pages"))?;
    let dir = out.dir.clone();
    take_out(zip, &dir, false, &mut budget, &mut out.left_out)?;
    Ok(out)
}

pub(super) fn unpack(zip: &Path) -> Result<Unpacked> {
    unpack_within(
        zip,
        &std::env::temp_dir(),
        Budget {
            entries: MOST_ENTRIES,
            bytes: MOST_BYTES,
        },
    )
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::io::Write;

    pub(in crate::notes) fn zipped(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, content) in entries {
            zip.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(content).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn try_it(temp: &Path, entries: &[(&str, &[u8])], budget: (usize, u64)) -> Result<Unpacked> {
        let zip = temp.join("export.zip");
        fs::write(&zip, zipped(entries)).unwrap();
        let budget = Budget {
            entries: budget.0,
            bytes: budget.1,
        };
        unpack_within(&zip, temp, budget)
    }

    fn left(temp: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(temp)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn only_pages_and_tables_come_out_also_of_the_zips_inside_and_all_of_it_goes_again() {
        let temp = tempfile::tempdir().unwrap();
        let inner = zipped(&[("Export-ab/Deep/Two.md", b"two")]);
        let out = try_it(
            temp.path(),
            &[
                ("Export-ab/One.md", b"one"),
                ("Export-ab/Table.csv", b"a,b"),
                ("Export-ab/picture.png", b"png"),
                ("Export-ab/NUL.md", b"device"),
                ("Export-ab-Part-2.zip", &inner),
            ],
            (100, 10_000),
        )
        .unwrap();
        let root = out.root();
        assert!(root.ends_with("Export-ab"), "{root:?}");
        assert_eq!(left(&root), ["Deep", "One.md", "Table.csv"]);
        assert_eq!(fs::read_to_string(root.join("Deep/Two.md")).unwrap(), "two");
        assert_eq!(out.left_out, ["Export-ab/NUL.md"]);
        drop(out);
        assert_eq!(left(temp.path()), ["export.zip"]);
    }

    #[test]
    fn a_path_out_of_the_folder_refuses_the_whole_zip_and_leaves_nothing() {
        let temp = tempfile::tempdir().unwrap();
        for name in [
            "../out.md",
            "a/../../out.md",
            "a/.. /out.md",
            "/out.md",
            "C:/out.md",
            "a\\..\\..\\out.md",
        ] {
            let refused = try_it(
                temp.path(),
                &[("fine.md", b"ok"), (name, b"no")],
                (100, 10_000),
            );
            assert!(refused.is_err(), "{name}");
            assert_eq!(left(temp.path()), ["export.zip"], "{name}");
        }
    }

    #[test]
    fn there_is_a_limit_to_how_many_and_how_much() {
        let temp = tempfile::tempdir().unwrap();
        let two: &[(&str, &[u8])] = &[("a.md", b"12345"), ("b.md", b"12345")];
        assert!(try_it(temp.path(), two, (1, 100)).is_err());
        assert!(try_it(temp.path(), two, (10, 9)).is_err());
        assert!(try_it(temp.path(), two, (10, 10)).is_ok());
        let inner = zipped(two);
        assert!(try_it(temp.path(), &[("part.zip", &inner)], (2, 10_000)).is_err());
        assert_eq!(left(temp.path()), ["export.zip"]);
    }

    #[test]
    fn what_is_no_zip_is_said_to_be_none() {
        let temp = tempfile::tempdir().unwrap();
        let zip = temp.path().join("export.zip");
        fs::write(&zip, "words").unwrap();
        let budget = Budget {
            entries: 1,
            bytes: 1,
        };
        assert!(unpack_within(&zip, temp.path(), budget).is_err());
    }
}
