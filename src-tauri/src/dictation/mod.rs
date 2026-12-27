//! Speech to text on this PC. One verified Whisper model serves every message box, and what
//! was said is never written to disk.
mod download;

use crate::error::{AppError, Result};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, State};
use whisper_rs::{
    get_lang_id, install_logging_hooks, FullParams, SamplingStrategy, WhisperContext,
    WhisperContextParameters,
};

const FILE: &str = "ggml-base-q5_1.bin";
const SIZE: usize = 59_707_625;
const SHA: &str = "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898";
/// How long the model stays in memory after the last words.
const IDLE: Duration = Duration::from_secs(60);
const RATE: usize = 16_000;
/// The interface sends eight seconds at most.
const LONGEST: usize = RATE * 12;
/// Whisper refuses less than a second.
const SHORTEST: usize = RATE * 11 / 10;
/// How much sound Whisper looks at, in steps of 20 ms: 15 seconds. It would be 30, which takes
/// twice as long and hears no more in phrases as short as these.
const WINDOW: i32 = 768;
/// Samples below this are silence, in which Whisper would hear words that nobody said.
const SILENCE: u16 = 180;

struct Loaded {
    whisper: WhisperContext,
    used: Instant,
}

#[derive(Clone)]
pub struct Speech {
    path: PathBuf,
    engine: Arc<Mutex<Option<Loaded>>>,
    transfer: Arc<Mutex<()>>,
    /// The last download that was called off, by the number the interface gave it.
    cancelled: Arc<AtomicU64>,
}

impl Speech {
    pub fn new(data: &Path) -> Self {
        Self {
            path: data.join(FILE),
            engine: Arc::default(),
            transfer: Arc::default(),
            cancelled: Arc::default(),
        }
    }

    fn install(&self, app: &AppHandle, id: u64) -> Result<()> {
        let _guard = self.transfer.try_lock().map_err(|_| busy())?;
        let mut last = 0;
        let bytes = download::fetch(|received| {
            self.wanted(id)?;
            let percent = received * 100 / SIZE;
            if percent != last {
                last = percent;
                crate::windowing::tell(app, "dictation:progress", percent);
            }
            Ok(())
        })?;
        verify(&bytes)?;
        let part = self.path.with_extension("part");
        let kept = fs::write(&part, bytes)
            .map_err(AppError::from)
            .and_then(|()| self.wanted(id))
            .and_then(|()| Ok(fs::rename(&part, &self.path)?));
        if kept.is_err() {
            let _ = fs::remove_file(part);
        }
        kept
    }

    fn wanted(&self, id: u64) -> Result<()> {
        if self.cancelled.load(Ordering::Acquire) == id {
            return Err(AppError::Unavailable("The download was cancelled.".into()));
        }
        Ok(())
    }

    fn engine(&self) -> MutexGuard<'_, Option<Loaded>> {
        self.engine.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn load(&self) -> Result<WhisperContext> {
        if self.path.metadata()?.len() != SIZE as u64 {
            return Err(damaged());
        }
        let bytes = fs::read(&self.path)?;
        verify(&bytes)?;
        // It would print every step otherwise.
        install_logging_hooks();
        let mut options = WhisperContextParameters::default();
        options.use_gpu(false);
        WhisperContext::new_from_buffer_with_params(&bytes, options).map_err(|_| damaged())
    }

    /// Gives the memory back once nobody has dictated for a while.
    fn expire(&self) {
        let speech = self.clone();
        std::thread::spawn(move || {
            let mut left = IDLE;
            while !left.is_zero() {
                std::thread::sleep(left);
                let mut slot = speech.engine();
                let Some(loaded) = slot.as_ref() else { return };
                left = IDLE.saturating_sub(loaded.used.elapsed());
                if left.is_zero() {
                    *slot = None;
                }
            }
        });
    }

    fn recognise(&self, audio: &[i16], language: &str) -> Result<String> {
        if audio.is_empty() || audio.len() > LONGEST || !known(language) {
            return Err(AppError::Invalid(
                "Nagi could not use this recording. Try again.".into(),
            ));
        }
        if !audio.iter().any(|x| x.unsigned_abs() > SILENCE) {
            return Ok(String::new());
        }
        supported()?;
        let mut slot = self.engine();
        if slot.is_none() {
            *slot = Some(Loaded {
                whisper: self.load()?,
                used: Instant::now(),
            });
            self.expire();
        }
        let Some(loaded) = slot.as_mut() else {
            return Err(busy());
        };
        let words = transcribe(&loaded.whisper, audio, language);
        loaded.used = Instant::now();
        words
    }
}

fn transcribe(whisper: &WhisperContext, audio: &[i16], language: &str) -> Result<String> {
    let failed = |_| AppError::Unavailable("Nagi could not recognise that. Try again.".into());
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_n_threads(threads());
    params.set_language(Some(language));
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_print_special(false);
    params.set_no_context(true);
    params.set_no_timestamps(true);
    // No "[music]" or "(coughs)", and no second and third try at what stays unclear.
    params.set_suppress_nst(true);
    params.set_temperature_inc(0.0);
    params.set_audio_ctx(WINDOW);
    let mut samples: Vec<_> = audio.iter().map(|&s| f32::from(s) / 32768.0).collect();
    samples.resize(samples.len().max(SHORTEST), 0.0);
    let mut state = whisper.create_state().map_err(failed)?;
    state.full(params, &samples).map_err(failed)?;
    let mut text = String::new();
    for segment in state.as_iter() {
        if segment.no_speech_probability() < 0.6 {
            text.push_str(&segment.to_str_lossy().map_err(failed)?);
        }
    }
    Ok(text.trim().to_owned())
}

/// Half of the processor at most, so that typing and pages stay smooth.
fn threads() -> i32 {
    let all = std::thread::available_parallelism().map_or(2, |n| n.get());
    (all / 2).clamp(1, 4) as i32
}

/// "auto", or the two letters of a language that Whisper knows.
fn known(language: &str) -> bool {
    let letters = language.len() == 2 && language.bytes().all(|b| b.is_ascii_lowercase());
    language == "auto" || (letters && get_lang_id(language).is_some())
}

/// whisper.cpp is built for these, and would end Nagi on a processor without them.
fn supported() -> Result<()> {
    #[cfg(target_arch = "x86_64")]
    if !(is_x86_feature_detected!("avx2")
        && is_x86_feature_detected!("fma")
        && is_x86_feature_detected!("f16c")
        && is_x86_feature_detected!("bmi2"))
    {
        return Err(AppError::Unavailable(
            "Dictation needs a newer processor than the one in this PC.".into(),
        ));
    }
    Ok(())
}

fn verify(bytes: &[u8]) -> Result<()> {
    if bytes.len() != SIZE || format!("{:x}", Sha256::digest(bytes)) != SHA {
        return Err(damaged());
    }
    Ok(())
}

fn damaged() -> AppError {
    AppError::Invalid(
        "The speech model is damaged. Delete it in Settings under AI and agents, then download it again."
            .into(),
    )
}

fn busy() -> AppError {
    AppError::Unavailable("Dictation is busy. Try again in a moment.".into())
}

/// Whether the model is on this PC.
#[tauri::command(async)]
pub fn dictation_model(speech: State<'_, Speech>) -> bool {
    speech.path.is_file()
}

#[tauri::command]
pub async fn dictation_download(app: AppHandle, speech: State<'_, Speech>, id: u64) -> Result<()> {
    supported()?;
    let speech = speech.inner().clone();
    tauri::async_runtime::spawn_blocking(move || speech.install(&app, id))
        .await
        .map_err(|_| busy())?
}

#[tauri::command]
pub fn dictation_cancel(speech: State<'_, Speech>, id: u64) {
    speech.cancelled.store(id, Ordering::Release);
}

#[tauri::command(async)]
pub fn dictation_delete(speech: State<'_, Speech>) -> Result<()> {
    let _guard = speech.transfer.try_lock().map_err(|_| busy())?;
    // Waits for a phrase that is still being recognised.
    let mut slot = speech.engine();
    if speech.path.exists() {
        fs::remove_file(&speech.path)?;
    }
    *slot = None;
    Ok(())
}

#[tauri::command]
pub async fn dictation_text(
    speech: State<'_, Speech>,
    audio: Vec<i16>,
    language: String,
) -> Result<String> {
    let speech = speech.inner().clone();
    tauri::async_runtime::spawn_blocking(move || speech.recognise(&audio, &language))
        .await
        .map_err(|_| busy())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_bad_input_before_loading_anything() {
        let folder = tempfile::tempdir().unwrap();
        let speech = Speech::new(folder.path());
        let loud = vec![500; LONGEST + 1];
        assert!(speech.recognise(&[], "auto").is_err());
        assert!(speech.recognise(&loud, "auto").is_err());
        for language in ["en\0", "EN", "", "xx", "english"] {
            assert!(!known(language), "{language:?}");
        }
        assert!(["auto", "en", "fa", "uk"].into_iter().all(known));
        assert_eq!(speech.recognise(&[0; RATE], "auto").unwrap(), "");
        assert!(speech.recognise(&loud[..RATE], "auto").is_err(), "no model");
    }

    #[test]
    fn a_wrong_file_is_never_loaded() {
        let folder = tempfile::tempdir().unwrap();
        let speech = Speech::new(folder.path());
        for size in [10, SIZE] {
            fs::write(&speech.path, vec![0; size]).unwrap();
            let said = speech.recognise(&[500; RATE], "en").unwrap_err();
            assert_eq!(said.to_string(), damaged().to_string());
        }
        assert!(speech.engine().is_none());
    }

    #[test]
    fn calls_off_one_download_and_not_the_next() {
        let speech = Speech::new(Path::new("."));
        assert!(speech.wanted(1).is_ok());
        speech.cancelled.store(1, Ordering::Release);
        assert!(speech.wanted(1).is_err());
        assert!(speech.wanted(2).is_ok());
    }

    /// The samples of a 16 kHz mono WAV file.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn wav(path: &Path) -> Vec<i16> {
        let bytes = fs::read(path).unwrap();
        let start = bytes.windows(4).position(|s| s == b"data").unwrap() + 8;
        let (pairs, _) = bytes[start..].as_chunks::<2>();
        pairs.iter().map(|s| i16::from_le_bytes(*s)).collect()
    }

    #[cfg(windows)]
    fn peak_memory() -> usize {
        use windows::Win32::System::{
            ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
            Threading::GetCurrentProcess,
        };
        let mut memory = PROCESS_MEMORY_COUNTERS::default();
        let size = size_of_val(&memory) as u32;
        unsafe { GetProcessMemoryInfo(GetCurrentProcess(), &mut memory, size) }.unwrap();
        memory.PeakWorkingSetSize / (1024 * 1024)
    }

    #[test]
    #[cfg(windows)]
    #[ignore = "Set NAGI_SPEECH_TEST to a folder with base.bin, the model, and test.wav, made-up speech about a garden"]
    fn hears_a_garden() {
        let root = PathBuf::from(std::env::var_os("NAGI_SPEECH_TEST").unwrap());
        let mut speech = Speech::new(&root);
        speech.path = root.join("base.bin");
        let audio = wav(&root.join("test.wav"));
        let seconds = audio.len() as f64 / RATE as f64;
        for language in ["auto", "auto", "en", "en"] {
            let start = Instant::now();
            let words = speech.recognise(&audio, language).unwrap();
            let took = start.elapsed();
            eprintln!("{language}: {seconds:.1} s of speech in {took:?}: {words}");
            assert!(words.to_lowercase().contains("garden"));
        }
        eprintln!("Peak memory of the test: {} MB", peak_memory());
    }

    #[test]
    #[cfg(windows)]
    #[ignore = "Downloads 60 MB from Hugging Face"]
    fn the_address_still_gives_the_model() {
        verify(&download::fetch(|_| Ok(())).unwrap()).unwrap();
    }
}
