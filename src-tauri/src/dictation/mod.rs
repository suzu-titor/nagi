//! One verified model shared by the trusted composers. Audio never becomes a file.
mod download;
use crate::error::{AppError, Result};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

const SIZE: usize = 59_707_625;
const SHA: &str = "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898";
const IDLE: Duration = Duration::from_secs(60);

#[derive(Clone)]
pub struct Speech {
    path: PathBuf,
    engine: Arc<Mutex<Option<(WhisperContext, Instant)>>>,
    transfer: Arc<Mutex<()>>,
    cancel: Arc<AtomicBool>,
}

impl Speech {
    pub fn new(data: &Path) -> Self {
        Self {
            path: data.join("ggml-base-q5_1.bin"),
            engine: Arc::default(),
            transfer: Arc::default(),
            cancel: Arc::default(),
        }
    }

    fn install(&self, app: AppHandle) -> Result<()> {
        let _guard = self.transfer.try_lock().map_err(|_| busy())?;
        let mut last = 0;
        let bytes = download::fetch(|received| {
            self.check_cancel()?;
            let percent = received * 100 / SIZE;
            if percent != last {
                last = percent;
                let _ = app.emit_to(crate::UI_WEBVIEW, "dictation-progress", percent);
            }
            Ok(())
        })?;
        verify(&bytes)?;
        let temp = self.path.with_extension("part");
        let result = (|| {
            fs::write(&temp, bytes)?;
            self.check_cancel()?;
            fs::rename(&temp, &self.path)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result
    }

    fn check_cancel(&self) -> Result<()> {
        if self.cancel.load(Ordering::Acquire) {
            return Err(AppError::Unavailable("Download cancelled.".into()));
        }
        Ok(())
    }

    fn decode(&self, audio: &[i16], language: &str) -> Result<String> {
        if audio.is_empty()
            || audio.len() > 16000 * 12
            || !matches!(
                language,
                "auto"
                    | "en"
                    | "es"
                    | "ar"
                    | "fr"
                    | "de"
                    | "it"
                    | "pt"
                    | "ru"
                    | "zh"
                    | "ja"
                    | "ko"
                    | "hi"
                    | "tr"
                    | "nl"
                    | "uk"
                    | "pl"
                    | "fa"
            )
        {
            return Err(AppError::Invalid(
                "Check the dictation language and try again.".into(),
            ));
        }
        if !audio.iter().any(|x| x.unsigned_abs() > 180) {
            return Ok(String::new());
        }
        let mut slot = self.engine.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_none() {
            if self.path.metadata()?.len() != SIZE as u64 {
                return Err(damaged());
            }
            let bytes = fs::read(&self.path)?;
            verify(&bytes)?;
            let mut options = WhisperContextParameters::default();
            options.use_gpu(false);
            let context = WhisperContext::new_from_buffer_with_params(&bytes, options)
                .map_err(|_| damaged())?;
            *slot = Some((context, Instant::now()));
            let cache = self.engine.clone();
            std::thread::spawn(move || {
                let mut left = IDLE;
                loop {
                    std::thread::sleep(left);
                    let mut slot = cache.lock().unwrap_or_else(|e| e.into_inner());
                    let Some((_, at)) = slot.as_ref() else { break };
                    left = IDLE.saturating_sub(at.elapsed());
                    if left.is_zero() {
                        *slot = None;
                        break;
                    }
                }
            });
        }
        let (ctx, used) = slot.as_mut().unwrap();
        *used = Instant::now();
        let failed = |_| AppError::Unavailable("Could not recognise speech. Try again.".into());
        let mut state = ctx.create_state().map_err(failed)?;
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_n_threads(4);
        params.set_language(Some(language));
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        params.set_print_special(false);
        params.set_no_context(true);
        params.set_no_timestamps(true);
        params.set_suppress_nst(true);
        params.set_temperature_inc(0.0);
        let mut samples: Vec<_> = audio.iter().map(|&s| f32::from(s) / 32768.).collect();
        samples.resize(samples.len().max(17600), 0.);
        state.full(params, &samples).map_err(failed)?;
        let mut text = String::new();
        for segment in state.as_iter() {
            if segment.no_speech_probability() < 0.6 {
                text.push_str(&segment.to_str_lossy().map_err(failed)?);
            }
        }
        Ok(text.trim().to_owned())
    }
}

fn verify(bytes: &[u8]) -> Result<()> {
    if bytes.len() != SIZE || format!("{:x}", Sha256::digest(bytes)) != SHA {
        return Err(damaged());
    }
    Ok(())
}

fn damaged() -> AppError {
    AppError::Invalid(
        "Whisper failed its file check. Delete it in Settings and download it again.".into(),
    )
}

fn busy() -> AppError {
    AppError::Unavailable("Dictation is busy. Try again in a moment.".into())
}

#[tauri::command(async)]
pub fn dictation_model(speech: State<'_, Speech>) -> bool {
    speech.path.is_file()
}

#[tauri::command]
pub async fn dictation_download(app: AppHandle, speech: State<'_, Speech>) -> Result<()> {
    let speech = speech.inner().clone();
    speech.cancel.store(false, Ordering::Release);
    tauri::async_runtime::spawn_blocking(move || speech.install(app))
        .await
        .map_err(|_| busy())?
}

#[tauri::command]
pub fn dictation_cancel(speech: State<'_, Speech>) {
    speech.cancel.store(true, Ordering::Release);
}

#[tauri::command(async)]
pub fn dictation_delete(speech: State<'_, Speech>) -> Result<()> {
    let _guard = speech.transfer.try_lock().map_err(|_| busy())?;
    let mut slot = speech.engine.try_lock().map_err(|_| busy())?;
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
    tauri::async_runtime::spawn_blocking(move || speech.decode(&audio, &language))
        .await
        .map_err(|_| busy())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_bad_inputs_before_loading() {
        let speech = Speech::new(Path::new("."));
        assert!(verify(b"incomplete").is_err());
        assert!(speech.decode(&[500], "en\0").is_err());
        assert!(speech.decode(&vec![500; 192001], "auto").is_err());
        assert_eq!(speech.decode(&[0; 16000], "auto").unwrap(), "");
        speech.cancel.store(true, Ordering::Release);
        assert!(speech.check_cancel().is_err());
    }

    #[test]
    #[ignore = "Set NAGI_SPEECH_TEST to a folder with base.bin and a 16 kHz mono SAPI test.wav"]
    fn garden() {
        let root = PathBuf::from(std::env::var_os("NAGI_SPEECH_TEST").unwrap());
        let mut speech = Speech::new(&root);
        speech.path = root.join("base.bin");
        let wav = fs::read(root.join("test.wav")).unwrap();
        let start = wav.windows(4).position(|s| s == b"data").unwrap() + 8;
        let audio: Vec<_> = wav[start..]
            .chunks_exact(2)
            .map(|s| i16::from_le_bytes([s[0], s[1]]))
            .collect();
        for lang in ["auto", "en"] {
            let now = Instant::now();
            let words = speech.decode(&audio, lang).unwrap();
            eprintln!(
                "{lang} {} seconds in {:?}: {words}",
                audio.len() as f64 / 16000.,
                now.elapsed()
            );
            #[cfg(windows)]
            unsafe {
                use windows::Win32::System::{ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS}, Threading::GetCurrentProcess};
                let mut memory = PROCESS_MEMORY_COUNTERS::default();
                GetProcessMemoryInfo(GetCurrentProcess(), &mut memory, size_of::<PROCESS_MEMORY_COUNTERS>() as u32).unwrap();
                eprintln!("Peak working set {} MiB", memory.PeakWorkingSetSize / (1024*1024));
            }
            assert!(words.to_lowercase().contains("garden"));
        }
    }
}
