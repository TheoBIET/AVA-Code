//! API list prices, to estimate what agent usage would cost on the API (subscriptions bill differently).
//! USD per million tokens, from Anthropic's and OpenAI's price lists (Orca, MIT, keeps the same tables). A model
//! missing here stays unpriced rather than guessed.

/// Tokens of one request, as the logs report them. `input` excludes cache reads and writes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write_5m: u64,
    pub cache_write_1h: u64,
}

impl Tokens {
    pub fn prompt(&self) -> u64 {
        self.input + self.cache_read + self.cache_write_5m + self.cache_write_1h
    }

    pub fn max(self, other: Self) -> Self {
        Self {
            input: self.input.max(other.input),
            output: self.output.max(other.output),
            cache_read: self.cache_read.max(other.cache_read),
            cache_write_5m: self.cache_write_5m.max(other.cache_write_5m),
            cache_write_1h: self.cache_write_1h.max(other.cache_write_1h),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Rates {
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write_5m: f64,
    cache_write_1h: f64,
}

/// Base rates, and the rates for a whole request whose prompt is over a threshold.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Price {
    base: Rates,
    long: Option<(u64, Rates)>,
}

impl Price {
    /// USD for one request.
    pub fn cost(&self, t: &Tokens) -> f64 {
        let r = match self.long {
            Some((threshold, long)) if t.prompt() > threshold => long,
            _ => self.base,
        };
        (t.input as f64 * r.input
            + t.output as f64 * r.output
            + t.cache_read as f64 * r.cache_read
            + t.cache_write_5m as f64 * r.cache_write_5m
            + t.cache_write_1h as f64 * r.cache_write_1h)
            / 1_000_000.0
    }
}

const fn claude_rates(input: f64, output: f64, cache_read: f64) -> Rates {
    // Cache writes: 1.25× input for 5 minutes, 2× for 1 hour.
    Rates {
        input,
        output,
        cache_read,
        cache_write_5m: input * 1.25,
        cache_write_1h: input * 2.0,
    }
}

const fn openai_rates(input: f64, cached: f64, output: f64) -> Rates {
    Rates {
        input,
        output,
        cache_read: cached,
        cache_write_5m: input,
        cache_write_1h: input,
    }
}

const fn flat(base: Rates) -> Price {
    Price { base, long: None }
}

/// A Claude model id such as `claude-opus-5-5`, `claude-sonnet-4-5-20250929` or `claude-3-5-haiku-20241022`.
pub fn claude(model: &str) -> Option<Price> {
    let model = model.to_ascii_lowercase().replace('.', "-");
    let parts: Vec<&str> = model.split('-').collect();
    let at = parts
        .iter()
        .position(|p| matches!(*p, "fable" | "mythos" | "opus" | "sonnet" | "haiku"))?;
    let family = parts[at];
    // Versions are short numbers; a date (20250929) is not one.
    let version = |p: &&&str| p.len() <= 2 && p.chars().all(|c| c.is_ascii_digit());
    let after: Vec<&str> = parts[at + 1..].iter().take_while(version).copied().collect();
    let before: Vec<&str> = parts[..at].iter().rev().take_while(version).copied().collect();
    let numbers: Vec<&str> = if after.is_empty() {
        before.into_iter().rev().collect()
    } else {
        after
    };
    let major = *numbers.first()?;
    let minor = numbers.get(1).copied().unwrap_or("0");

    let price = match (family, major, minor) {
        ("fable" | "mythos", "5", "2") => flat(claude_rates(8.0, 40.0, 0.2)),
        ("fable" | "mythos", "5", "1") => flat(claude_rates(10.0, 50.0, 0.25)),
        ("fable" | "mythos", "5", "0") => flat(claude_rates(10.0, 50.0, 1.0)),
        ("opus", "5", "5") => flat(claude_rates(4.0, 20.0, 0.2)),
        ("opus", "5", "0") | ("opus", "4", "5" | "6" | "7" | "8") => flat(claude_rates(5.0, 25.0, 0.5)),
        ("opus", "4", "0" | "1") => flat(claude_rates(15.0, 75.0, 1.5)),
        ("sonnet", "5", "5") => flat(claude_rates(2.0, 10.0, 0.1)),
        ("sonnet", "5", "0") => flat(claude_rates(2.0, 10.0, 0.2)),
        ("sonnet", "4", "0" | "5") => Price {
            base: claude_rates(3.0, 15.0, 0.3),
            long: Some((200_000, claude_rates(6.0, 22.5, 0.6))),
        },
        ("sonnet", "4", "6") | ("sonnet", "3", "5" | "7") => flat(claude_rates(3.0, 15.0, 0.3)),
        ("haiku", "5", "5") => Price {
            base: claude_rates(0.1, 0.5, 0.01),
            long: Some((100_000, claude_rates(0.5, 2.5, 0.05))),
        },
        ("haiku", "4", "5") => flat(claude_rates(1.0, 5.0, 0.1)),
        ("haiku", "3", "5") => flat(claude_rates(0.8, 4.0, 0.08)),
        ("haiku", "3", "0") => flat(claude_rates(0.25, 1.25, 0.03)),
        _ => return None,
    };
    Some(price)
}

/// An OpenAI model id as Codex logs it, e.g. `gpt-5.5`, `gpt-6-astra-high` or `gpt-5.1-codex-max`.
pub fn codex(model: &str) -> Option<Price> {
    let mut model = model.to_ascii_lowercase();
    if let Some(at) = model.find('(') {
        model.truncate(at);
    }
    let model = model.trim();
    // Reasoning effort suffixes do not change the price.
    let model = ["-minimal", "-low", "-medium", "-high", "-xhigh", "-auto", "-none"]
        .iter()
        .find_map(|s| model.strip_suffix(s))
        .unwrap_or(model);

    const LONG: u64 = 272_000;
    let tiered = |base: Rates, long: Rates| Price {
        base,
        long: Some((LONG, long)),
    };
    // Most specific prefix first.
    let table: [(&str, Price); 21] = [
        (
            "gpt-6.2-astra",
            tiered(openai_rates(8.0, 0.4, 40.0), openai_rates(16.0, 0.8, 60.0)),
        ),
        (
            "gpt-6.2-sol",
            tiered(openai_rates(2.0, 0.1, 10.0), openai_rates(4.0, 0.2, 15.0)),
        ),
        (
            "gpt-6.1-terra",
            tiered(openai_rates(1.0, 0.05, 5.0), openai_rates(2.0, 0.1, 7.5)),
        ),
        (
            "gpt-6.1-sol",
            tiered(openai_rates(2.0, 0.1, 10.0), openai_rates(4.0, 0.2, 15.0)),
        ),
        (
            "gpt-6-astra",
            tiered(openai_rates(10.0, 1.0, 50.0), openai_rates(20.0, 2.0, 75.0)),
        ),
        (
            "gpt-6-sol",
            tiered(openai_rates(2.0, 0.2, 10.0), openai_rates(4.0, 0.4, 15.0)),
        ),
        (
            "gpt-6-luna",
            tiered(openai_rates(0.1, 0.01, 0.5), openai_rates(0.2, 0.02, 0.75)),
        ),
        (
            "gpt-5.6-terra",
            tiered(openai_rates(2.0, 0.2, 12.0), openai_rates(4.0, 0.4, 18.0)),
        ),
        (
            "gpt-5.6-luna",
            tiered(openai_rates(0.2, 0.02, 1.2), openai_rates(0.4, 0.04, 1.8)),
        ),
        (
            "gpt-5.6",
            tiered(openai_rates(4.0, 0.4, 20.0), openai_rates(8.0, 0.8, 30.0)),
        ),
        (
            "gpt-5.5-pro",
            tiered(openai_rates(30.0, 30.0, 180.0), openai_rates(60.0, 60.0, 270.0)),
        ),
        (
            "gpt-5.5",
            tiered(openai_rates(5.0, 0.5, 30.0), openai_rates(10.0, 1.0, 45.0)),
        ),
        (
            "gpt-5.4-pro",
            tiered(openai_rates(30.0, 30.0, 180.0), openai_rates(60.0, 60.0, 270.0)),
        ),
        ("gpt-5.4-mini", flat(openai_rates(0.75, 0.075, 4.5))),
        ("gpt-5.4-nano", flat(openai_rates(0.2, 0.02, 1.25))),
        (
            "gpt-5.4",
            tiered(openai_rates(2.5, 0.25, 15.0), openai_rates(5.0, 0.5, 22.5)),
        ),
        ("gpt-5.2-pro", flat(openai_rates(21.0, 21.0, 168.0))),
        ("gpt-5.3", flat(openai_rates(1.75, 0.175, 14.0))),
        ("gpt-5.2", flat(openai_rates(1.75, 0.175, 14.0))),
        ("gpt-5.1", flat(openai_rates(1.25, 0.125, 10.0))),
        ("gpt-5", flat(openai_rates(1.25, 0.125, 10.0))),
    ];
    table.iter().find_map(|(prefix, price)| {
        let rest = model.strip_prefix(prefix)?;
        // `gpt-5` must not match `gpt-50`; `gpt-5-codex` and `gpt-5.1-codex-max` must match.
        (rest.is_empty() || rest.starts_with('-')).then_some(*price)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tokens(input: u64, output: u64, cache_read: u64) -> Tokens {
        Tokens {
            input,
            output,
            cache_read,
            ..Tokens::default()
        }
    }

    #[test]
    fn reads_claude_model_ids() {
        assert_eq!(claude("claude-opus-5-5"), claude("claude-opus-5.5"));
        assert_eq!(claude("claude-opus-4-8-20260101").unwrap().base.input, 5.0);
        assert_eq!(claude("claude-sonnet-4-5-20250929").unwrap().base.input, 3.0);
        assert_eq!(claude("claude-3-5-haiku-20241022").unwrap().base.input, 0.8);
        assert_eq!(claude("claude-opus-4-20250514").unwrap().base.input, 15.0);
        assert_eq!(claude("claude-fable-5").unwrap().base.cache_read, 1.0);
        assert!(claude("<synthetic>").is_none());
        assert!(claude("claude-opus-9").is_none());
    }

    #[test]
    fn prices_a_claude_request() {
        let opus = claude("claude-opus-5-5").unwrap();
        // 1M input at $4, 1M output at $20, 1M cache reads at $0.20, 1M 1-hour writes at $8.
        let t = Tokens {
            cache_write_1h: 1_000_000,
            ..tokens(1_000_000, 1_000_000, 1_000_000)
        };
        assert!((opus.cost(&t) - 32.2).abs() < 1e-9);
    }

    #[test]
    fn bills_a_long_prompt_at_long_context_rates() {
        let haiku = claude("claude-haiku-5-5").unwrap();
        assert!((haiku.cost(&tokens(100_000, 0, 0)) - 0.01).abs() < 1e-9);
        assert!((haiku.cost(&tokens(100_001, 0, 0)) - 0.0500005).abs() < 1e-9);
    }

    #[test]
    fn reads_codex_model_ids() {
        assert_eq!(codex("gpt-6-astra-high"), codex("gpt-6-astra"));
        assert_eq!(codex("gpt-5.1-codex-max").unwrap().base.input, 1.25);
        assert_eq!(codex("gpt-5.6-sol").unwrap().base.input, 4.0);
        assert_eq!(codex("gpt-5.4-mini").unwrap().base.input, 0.75);
        assert!(codex("gpt-50").is_none());
        assert!(codex("o3").is_none());
    }
}
