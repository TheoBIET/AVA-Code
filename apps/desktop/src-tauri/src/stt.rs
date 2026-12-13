//! Dictation from a local model: whisper.cpp (`whisper-cli`, from Homebrew) and a Whisper model downloaded once into
//! the app data folder. The UI records 16 kHz mono WAV; nothing leaves the Mac.

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;

use base64::Engine;
use serde::Serialize;
use tauri::State;
use tauri::ipc::Channel;

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// id, file, size in MB, what it is good for.
const MODELS: [(&str, &str, u64, &str); 3] = [
    ("base", "ggml-base.bin", 148, "Quick, fine for short English notes."),
    ("small", "ggml-small.bin", 488, "Better in French and other languages."),
    (
        "large-v3-turbo-q5_0",
        "ggml-large-v3-turbo-q5_0.bin",
        574,
        "The most accurate, still quick on Apple silicon.",
    ),
];

const SOURCE: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechModel {
    id: &'static str,
    size_mb: u64,
    detail: &'static str,
    downloaded: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechStatus {
    /// `whisper-cli`, when installed.
    program: Option<String>,
    models: Vec<SpeechModel>,
}

fn models_dir(store: &Store) -> PathBuf {
    store.dir().join("whisper")
}

fn model_file(store: &Store, id: &str) -> Result<PathBuf> {
    let (_, file, _, _) = MODELS.iter().find(|m| m.0 == id).ok_or("Unknown speech model.")?;
    Ok(models_dir(store).join(file))
}

#[tauri::command]
pub fn stt_status(store: State<'_, Store>) -> SpeechStatus {
    SpeechStatus {
        program: crate::agents::find_program("whisper-cli").map(|p| p.display().to_string()),
        models: MODELS
            .iter()
            .map(|&(id, file, size_mb, detail)| SpeechModel {
                id,
                size_mb,
                detail,
                downloaded: models_dir(&store).join(file).is_file(),
            })
            .collect(),
    }
}

/// Installs whisper.cpp with Homebrew, in Terminal, where its progress shows.
#[tauri::command]
pub fn stt_install(store: State<'_, Store>) -> Result<()> {
    if !cfg!(target_os = "macos") {
        return Err(
            "Installing whisper.cpp from AVA is not available on Linux yet: build it, and put \
                    `whisper-cli` on your PATH."
                .into(),
        );
    }
    crate::agents::run_script_in_terminal(
        &store.dir(),
        "brew install whisper-cpp && echo && echo 'whisper.cpp is installed: back to AVA Code.'",
    )
}

/// Installs whisper.cpp with Homebrew here, without Terminal, telling each line Homebrew writes (cleaned).
#[tauri::command]
pub async fn stt_setup_whisper(on_line: Channel<String>) -> Result<()> {
    if !cfg!(target_os = "macos") {
        return Err(
            "Installing whisper.cpp from AVA is not available on Linux yet: build it, and put \
                    `whisper-cli` on your PATH."
                .into(),
        );
    }
    if crate::agents::find_program("whisper-cli").is_some() {
        return Ok(());
    }
    let brew = crate::agents::find_program("brew").ok_or("Homebrew is needed: https://brew.sh")?;
    crate::github::blocking(move || {
        let mut child = std::process::Command::new(brew)
            .args(["install", "whisper-cpp"])
            .env("HOMEBREW_NO_AUTO_UPDATE", "1")
            .env("HOMEBREW_NO_ENV_HINTS", "1")
            .env("HOMEBREW_NO_INSTALL_CLEANUP", "1")
            .env("NONINTERACTIVE", "1")
            .env("NO_COLOR", "1")
            .env("PATH", crate::agents::program_path())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("Homebrew did not start: {e}"))?;
        let stderr = child.stderr.take();
        let errors = on_line.clone();
        // The last thing Homebrew complained about, for the error.
        let last_error = std::thread::spawn(move || {
            let mut last = None;
            if let Some(stderr) = stderr {
                for line in BufReader::new(stderr).lines().map_while(std::result::Result::ok) {
                    if let Some(line) = progress_line(&line) {
                        let _ = errors.send(line.clone());
                        last = Some(line);
                    }
                }
            }
            last
        });
        if let Some(stdout) = child.stdout.take() {
            for line in BufReader::new(stdout).lines().map_while(std::result::Result::ok) {
                if let Some(line) = progress_line(&line) {
                    let _ = on_line.send(line);
                }
            }
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        let last = last_error.join().ok().flatten();
        if status.success() && crate::agents::find_program("whisper-cli").is_some() {
            Ok(())
        } else {
            Err(last.unwrap_or_else(|| "brew install whisper-cpp failed.".to_owned()))
        }
    })
    .await
}

/// A line of Homebrew's output worth showing: colours, its `==>` arrows and bare progress bars taken out.
fn progress_line(raw: &str) -> Option<String> {
    let mut text = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // An escape sequence: `ESC [ … letter`.
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        text.push(c);
    }
    // A progress bar redraws itself with carriage returns: its last state counts.
    let text = text.rsplit('\r').find(|part| !part.trim().is_empty()).unwrap_or("");
    let text = text.trim().trim_start_matches("==>").trim();
    let bar = text.chars().all(|c| "#=-.%0123456789 ".contains(c));
    (!text.is_empty() && !bar).then(|| text.to_owned())
}

/// Downloads a model, telling its progress (bytes done, bytes in all); a `.part` file until complete.
#[tauri::command]
pub async fn stt_download(store: State<'_, Store>, model: String, on_progress: Channel<(u64, u64)>) -> Result<()> {
    let target = model_file(&store, &model)?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_owned();
    std::fs::create_dir_all(models_dir(&store)).map_err(|e| e.to_string())?;
    let mut response = reqwest::get(format!("{SOURCE}/{name}"))
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("The download failed ({}).", response.status()));
    }
    let total = response.content_length().unwrap_or(0);
    let part = target.with_extension("part");
    let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut done = 0u64;
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        let _ = on_progress.send((done, total));
    }
    file.flush().map_err(|e| e.to_string())?;
    std::fs::rename(&part, &target).map_err(|e| e.to_string())
}

/// The text said in a recording (WAV, base64), in `language` (`auto`, `fr`, `en`…).
#[tauri::command]
pub async fn stt_transcribe(store: State<'_, Store>, model: String, language: String, audio: String) -> Result<String> {
    let program = crate::agents::find_program("whisper-cli").ok_or("whisper.cpp is not installed.")?;
    let model = model_file(&store, &model)?;
    if !model.is_file() {
        return Err("Download the speech model first, in Settings → Dictation.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(audio)
        .map_err(|e| e.to_string())?;
    let language = if language.chars().all(|c| c.is_ascii_alphabetic()) && !language.is_empty() {
        language
    } else {
        "auto".to_owned()
    };
    crate::github::blocking(move || {
        let wav = std::env::temp_dir().join(format!("ava-dictation-{}.wav", uuid::Uuid::new_v4()));
        std::fs::write(&wav, bytes).map_err(|e| e.to_string())?;
        let out = std::process::Command::new(program)
            .arg("-m")
            .arg(&model)
            .arg("-f")
            .arg(&wav)
            .args(["-l", &language, "-nt", "-np"])
            .output();
        let _ = std::fs::remove_file(&wav);
        let out = out.map_err(|e| e.to_string())?;
        if !out.status.success() {
            let said = String::from_utf8_lossy(&out.stderr);
            return Err(said
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("whisper.cpp failed")
                .to_owned());
        }
        Ok(clean(&String::from_utf8_lossy(&out.stdout)))
    })
    .await
}

/// One line of text, without whisper's markers of silence or noise.
fn clean(text: &str) -> String {
    let words: Vec<&str> = text.split_whitespace().filter(|w| !marker(w)).collect();
    words.join(" ")
}

/// `[BLANK_AUDIO]`, `(music)`: what whisper hears that is not speech.
fn marker(word: &str) -> bool {
    (word.starts_with('[') && word.ends_with(']')) || (word.starts_with('(') && word.ends_with(')'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_homebrew_lines_worth_showing() {
        assert_eq!(
            progress_line(
                "\u{1b}[34m==>\u{1b}[0m \u{1b}[1mPouring whisper-cpp--1.8.2.arm64_sequoia.bottle.tar.gz\u{1b}[0m"
            ),
            Some("Pouring whisper-cpp--1.8.2.arm64_sequoia.bottle.tar.gz".to_owned())
        );
        assert_eq!(progress_line("######################################## 100.0%"), None);
        assert_eq!(
            progress_line("#####   12.5%\r##########  40.0%\rFetching done"),
            Some("Fetching done".to_owned())
        );
        assert_eq!(progress_line("   "), None);
    }

    #[test]
    fn cleans_the_transcript() {
        assert_eq!(
            clean(" Bonjour,\n  le monde [BLANK_AUDIO] (music)\n"),
            "Bonjour, le monde"
        );
    }
}
