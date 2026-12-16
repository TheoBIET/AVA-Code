//! Autocomplete in the Code tab from a local model served by Ollama (fill in the middle: the code before and after the
//! cursor). Free and private: nothing leaves the Mac, and the coding agents' plans are never spent on it.

use serde_json::{Value, json};

type Result<T> = std::result::Result<T, String>;

const OLLAMA: &str = "http://127.0.0.1:11434/api/generate";
const BEFORE: usize = 4000;
const AFTER: usize = 1500;

/// The request for `model`: the end of the code before the cursor, the start of the code after it.
fn request(model: &str, before: &str, after: &str) -> Value {
    let start = before.char_indices().rev().nth(BEFORE - 1).map_or(0, |(i, _)| i);
    let end = after.char_indices().nth(AFTER).map_or(after.len(), |(i, _)| i);
    json!({
        "model": model,
        "prompt": &before[start..],
        "suffix": &after[..end],
        "stream": false,
        // The model stays loaded between completions while you type, and frees its gigabytes soon after you stop.
        "keep_alive": "5m",
        "options": { "num_predict": 96, "temperature": 0.1, "stop": ["\n\n\n"] },
    })
}

/// What the model would write at the cursor; empty when it has nothing.
#[tauri::command]
pub async fn code_complete(model: String, before: String, after: String) -> Result<String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .post(OLLAMA)
        .json(&request(&model, &before, &after))
        .send()
        .await
        .map_err(|_| "Ollama is not running on this Mac.".to_owned())?;
    if !response.status().is_success() {
        return Err(format!(
            "Ollama could not run {model}: is it pulled (ollama pull {model})?"
        ));
    }
    let body: Value = response.json().await.map_err(|e| e.to_string())?;
    Ok(body["response"].as_str().unwrap_or_default().trim_end().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sends_the_code_around_the_cursor() {
        let before = "é".repeat(BEFORE + 10);
        let r = request("qwen2.5-coder:1.5b", &before, "fn main() {}");
        assert_eq!(r["prompt"].as_str().map(|p| p.chars().count()), Some(BEFORE));
        assert_eq!(r["suffix"], "fn main() {}");
        assert_eq!(r["stream"], false);
    }
}
