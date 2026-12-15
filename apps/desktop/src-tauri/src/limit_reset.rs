//! When a usage limit resets, from what the agent says of it: Claude Code's "resets 3pm (Europe/Paris)" and "resets Dec
//! 18, 9am", Codex's "try again at 3:45 PM", "try again at Dec 18th, 2026 3:45 PM" and "try again in 2 hours 3 minutes",
//! or headless Claude Code's `…reached|1765540800`. When the message gives no time, the account's windows as the quota
//! counter knows them (quota.rs) say it. Pure, with the clock and the time zone given, for the tests.

use jiff::civil::{Date, Time, Weekday};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};

use crate::quota::QuotaWindow;

const MINUTE: u64 = 60_000;
/// A clock time this little past is the reset itself, just gone by (the message is read again as it resets, or the
/// clocks differ), not tomorrow's.
const JUST_PAST: i64 = 10 * 60_000;
/// How full a window must be to be the one that stopped the agent, when the message does not say which.
const NEARLY_FULL: f64 = 90.0;

/// A time as the message writes it, before it is a date: what is missing is worked out from when it was said.
#[derive(Default)]
struct Said {
    year: Option<i16>,
    month: Option<i8>,
    day: Option<i8>,
    weekday: Option<Weekday>,
    tomorrow: bool,
    time: Option<Time>,
}

/// When the limit of `message`, said at `at`, resets: milliseconds since the epoch. `local` is the Mac's time zone, for
/// a message that names none. `None` when it says no time.
pub fn resets_at(message: &str, at: u64, local: &TimeZone) -> Option<u64> {
    if let Some(epoch) = epoch(message) {
        return Some(epoch);
    }
    // Lowercased letter by letter, so the places found hold in both.
    let lower = message.to_ascii_lowercase();
    for cue in ["try again in ", "resets in ", "reset in "] {
        if let Some((_, rest)) = lower.split_once(cue) {
            return duration(rest).map(|wait| at + wait);
        }
    }
    let start = ["resets at ", "resets ", "reset at ", "try again at ", "try again on "]
        .iter()
        .find_map(|cue| lower.find(cue).map(|i| i + cue.len()))?;
    let when = message[start..].split(['·', '∙', '|', '\n']).next().unwrap_or_default();
    let (when, zone) = when.split_once('(').unwrap_or((when, ""));
    // A name cut by the terminal's width is no zone: the Mac's, which is the one Claude Code writes.
    let zone = TimeZone::get(zone.split(')').next().unwrap_or_default().trim()).unwrap_or_else(|_| local.clone());
    moment(&said(when)?, at, &zone)
}

/// `Claude AI usage limit reached|1765540800`: seconds since the epoch.
fn epoch(message: &str) -> Option<u64> {
    let digits: String = message
        .split_once('|')?
        .1
        .trim_start()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    (digits.len() == 10).then(|| digits.parse::<u64>().ok().map(|s| s * 1000))?
}

/// `3 days 4 hours 5 minutes`, `2h 3m`, `less than a minute`: milliseconds.
fn duration(text: &str) -> Option<u64> {
    let mut total = 0;
    let mut number: Option<u64> = None;
    // `2h` is two words, as `2 h`.
    let mut spaced = String::new();
    for c in text.chars() {
        if c.is_ascii_alphabetic() && spaced.ends_with(|p: char| p.is_ascii_digit()) {
            spaced.push(' ');
        }
        spaced.push(c);
    }
    if spaced.trim_start().starts_with("less than a minute") {
        return Some(MINUTE);
    }
    let mut any = false;
    for word in spaced.split(|c: char| c.is_whitespace() || c == ',') {
        let word = word.trim_end_matches(['.', ')']);
        if let Ok(n) = word.parse() {
            number = Some(n);
            continue;
        }
        let unit = match word {
            "" | "and" => continue,
            "w" | "week" | "weeks" => 7 * 24 * 60 * MINUTE,
            "d" | "day" | "days" => 24 * 60 * MINUTE,
            "h" | "hr" | "hrs" | "hour" | "hours" => 60 * MINUTE,
            "m" | "min" | "mins" | "minute" | "minutes" => MINUTE,
            "s" | "sec" | "secs" | "second" | "seconds" => 1000,
            _ => break,
        };
        let Some(n) = number.take() else { break };
        total += n * unit;
        any = true;
    }
    any.then_some(total)
}

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];
const WEEKDAYS: [(&str, Weekday); 7] = [
    ("mon", Weekday::Monday),
    ("tue", Weekday::Tuesday),
    ("wed", Weekday::Wednesday),
    ("thu", Weekday::Thursday),
    ("fri", Weekday::Friday),
    ("sat", Weekday::Saturday),
    ("sun", Weekday::Sunday),
];

/// The words of a time, up to the first that says none: `Dec 18th, 2026 3:45 PM.`
fn said(when: &str) -> Option<Said> {
    let lower = when.to_ascii_lowercase();
    let mut words = lower
        .split(|c: char| c.is_whitespace() || c == ',' || c == '\u{202f}')
        .map(|w| w.trim_end_matches('.'))
        .filter(|w| !w.is_empty())
        .peekable();
    let mut out = Said::default();
    while let Some(word) = words.next() {
        let start = word.get(..3).unwrap_or_default();
        let name = word.chars().all(|c| c.is_ascii_alphabetic());
        if matches!(word, "at" | "on" | "today") {
            continue;
        } else if word == "tomorrow" {
            out.tomorrow = true;
        } else if let Some(month) = MONTHS.iter().position(|m| name && *m == start) {
            out.month = i8::try_from(month + 1).ok();
        } else if let Some((_, day)) = WEEKDAYS.iter().find(|(d, _)| name && *d == start) {
            out.weekday = Some(*day);
        } else if let Some(time) = clock(word, words.peek().copied()) {
            if matches!(words.peek(), Some(&("am" | "pm"))) {
                words.next();
            }
            out.time = Some(time);
        } else if let Some(n) = word
            .trim_end_matches(|c: char| c.is_ascii_alphabetic())
            .parse::<i16>()
            .ok()
            .filter(|_| word.starts_with(|c: char| c.is_ascii_digit()))
            // `18th` is a day, `25pm` no time at all.
            .filter(|_| {
                let suffix = word.trim_start_matches(|c: char| c.is_ascii_digit());
                matches!(suffix, "" | "st" | "nd" | "rd" | "th")
            })
        {
            match n {
                1..=31 => out.day = i8::try_from(n).ok(),
                2000.. => out.year = Some(n),
                _ => break,
            }
        } else {
            break;
        }
    }
    (out.time.is_some() || out.day.is_some() || out.weekday.is_some() || out.tomorrow).then_some(out)
}

/// `3pm`, `3:45pm`, `3:45 PM` (`next` is `pm`), `15:00`.
fn clock(word: &str, next: Option<&str>) -> Option<Time> {
    let half = |w: &str| match w {
        "am" => Some(false),
        "pm" => Some(true),
        _ => None,
    };
    let digits = word.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    let pm = match &word[digits.len()..] {
        "" => next.and_then(half),
        suffix => Some(half(suffix)?),
    };
    let (hour, minute) = digits.split_once(':').unwrap_or((digits, ""));
    // `18` alone is a day.
    if minute.is_empty() && pm.is_none() {
        return None;
    }
    let hour: i8 = hour.parse().ok()?;
    let minute: i8 = if minute.is_empty() { 0 } else { minute.parse().ok()? };
    let hour = match pm {
        Some(_) if !(1..=12).contains(&hour) => return None,
        Some(pm) => hour % 12 + if pm { 12 } else { 0 },
        None => hour,
    };
    Time::new(hour, minute, 0, 0).ok()
}

/// The moment `said` names, read at `at` in `zone`: the next one when it gives no date, a clock time already past being
/// tomorrow's.
fn moment(said: &Said, at: u64, zone: &TimeZone) -> Option<u64> {
    let at = i64::try_from(at).ok()?;
    let today = Timestamp::from_millisecond(at)
        .ok()?
        .to_zoned_datetime(zone.clone())
        .date();
    let time = said.time.unwrap_or(Time::midnight());
    let on = |date: Date| -> Option<i64> {
        Some(
            date.to_datetime(time)
                .to_zoned_datetime(zone.clone())
                .ok()?
                .timestamp()
                .as_millisecond(),
        )
    };
    let past = |ms: i64| ms < at - JUST_PAST;
    let ms = if let Some(day) = said.day {
        let month = said.month.unwrap_or(today.month());
        let date = Date::new(said.year.unwrap_or(today.year()), month, day).ok()?;
        match on(date)? {
            // "Jan 2" said in December; "the 2nd" said on the 30th.
            ms if past(ms) && said.year.is_none() && said.month.is_some() => {
                on(Date::new(date.year() + 1, month, day).ok()?)?
            }
            ms if past(ms) && said.month.is_none() => on(date.checked_add(1.month()).ok()?)?,
            ms => ms,
        }
    } else if let Some(weekday) = said.weekday {
        let ahead = (0..7).find(|n| {
            today
                .checked_add(i64::from(*n).days())
                .is_ok_and(|d| d.weekday() == weekday)
        })?;
        let date = today.checked_add(i64::from(ahead).days()).ok()?;
        match on(date)? {
            ms if past(ms) => on(date.checked_add(7.days()).ok()?)?,
            ms => ms,
        }
    } else if said.tomorrow {
        on(today.tomorrow().ok()?)?
    } else {
        match on(today)? {
            ms if past(ms) => on(today.tomorrow().ok()?)?,
            ms => ms,
        }
    };
    u64::try_from(ms).ok()
}

/// When the window that stopped the agent resets, from the account's quota: the one the message names, else the full
/// ones (the last to reset), else the fullest when it is nearly full (the counter may be a few minutes behind).
pub fn from_quota(windows: &[QuotaWindow], message: &str, now: u64) -> Option<u64> {
    let lower = message.to_ascii_lowercase();
    let ahead: Vec<(&QuotaWindow, u64)> = windows
        .iter()
        .filter_map(|w| Some((w, w.resets_at.filter(|at| *at > now)?)))
        .collect();
    let named = |start: &str| {
        ahead
            .iter()
            .filter(|(w, _)| w.label.starts_with(start))
            .max_by(|a, b| a.0.used_percent.total_cmp(&b.0.used_percent))
            .map(|(_, at)| *at)
    };
    if lower.contains("weekly") {
        return named("Weekly");
    }
    if lower.contains("5-hour") || lower.contains("session limit") {
        return named("5-hour");
    }
    still_full(windows, now).or_else(|| {
        ahead
            .iter()
            .filter(|(w, _)| w.used_percent >= NEARLY_FULL)
            .max_by(|a, b| a.0.used_percent.total_cmp(&b.0.used_percent))
            .map(|(_, at)| *at)
    })
}

/// When the last of the windows at 100% resets: the account is still at its limit until then.
pub fn still_full(windows: &[QuotaWindow], now: u64) -> Option<u64> {
    windows
        .iter()
        .filter(|w| w.used_percent >= 100.0)
        .filter_map(|w| w.resets_at.filter(|at| *at > now))
        .max()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paris() -> TimeZone {
        TimeZone::get("Europe/Paris").expect("the system's time zones")
    }

    /// A moment in Paris, as milliseconds.
    fn at(text: &str) -> u64 {
        let local: jiff::civil::DateTime = text.parse().unwrap();
        let ms = local.to_zoned_datetime(paris()).unwrap().timestamp().as_millisecond();
        u64::try_from(ms).unwrap()
    }

    #[track_caller]
    fn check(message: &str, said: &str, resets: &str) {
        assert_eq!(resets_at(message, at(said), &paris()), Some(at(resets)), "{message}");
    }

    #[test]
    fn reads_claude_codes_times() {
        let said = "2026-12-15T13:20";
        check(
            "You've hit your limit · resets 3pm (Europe/Paris)",
            said,
            "2026-12-15T15:00",
        );
        check(
            "You’ve hit your session limit · resets 11:40pm",
            said,
            "2026-12-15T23:40",
        );
        check(
            "Claude usage limit reached. Your limit will reset at 5pm.",
            said,
            "2026-12-15T17:00",
        );
        check("5-hour limit reached ∙ resets 12am", said, "2026-12-16T00:00");
        check("5-hour limit reached ∙ resets 15:00", said, "2026-12-15T15:00");
        // Another zone than the Mac's, and one cut by the terminal's width.
        check("You've hit your limit · resets 9am (UTC)", said, "2026-12-16T10:00");
        check(
            "You've hit your limit · resets 9am (America/New_York)",
            said,
            "2026-12-15T15:00",
        );
        check(
            "You've hit your limit · resets 3pm (Europe/Pa",
            said,
            "2026-12-15T15:00",
        );
        assert_eq!(
            resets_at("Claude AI usage limit reached|1765540800", at(said), &paris()),
            Some(1_765_540_800_000)
        );
    }

    #[test]
    fn a_time_already_past_is_tomorrows() {
        check(
            "You've hit your limit · resets 2am (Europe/Paris)",
            "2026-12-15T23:50",
            "2026-12-16T02:00",
        );
        // Read again as it resets: that reset, not tomorrow's.
        check(
            "You've hit your limit · resets 3pm",
            "2026-12-15T15:02",
            "2026-12-15T15:00",
        );
        check(
            "You've hit your limit · resets 3pm",
            "2026-12-15T15:30",
            "2026-12-16T15:00",
        );
        // The night the clocks go forward, 3am is an hour closer.
        assert_eq!(
            resets_at("You've hit your limit · resets 3am", at("2026-03-29T01:00"), &paris()),
            Some(at("2026-03-29T01:00") + 60 * MINUTE)
        );
    }

    #[test]
    fn reads_weekly_limits_dates() {
        let said = "2026-12-15T13:20";
        check(
            "You've hit your weekly limit · resets Dec 18, 9am (Europe/Paris)",
            said,
            "2026-12-18T09:00",
        );
        check(
            "You've hit your weekly limit · resets Dec 18 at 9:30am",
            said,
            "2026-12-18T09:30",
        );
        check(
            "You've hit your weekly limit · resets Jan 2, 9am",
            said,
            "2027-01-02T09:00",
        );
        check(
            "You've hit your weekly limit · resets Thu 9am",
            said,
            "2026-12-17T09:00",
        );
        // Today is a Tuesday: its 9am is past.
        check(
            "You've hit your weekly limit · resets Tuesday 9am",
            said,
            "2026-12-22T09:00",
        );
        check("Weekly limit reached ∙ resets Dec 18", said, "2026-12-18T00:00");
    }

    #[test]
    fn reads_codexs_times() {
        let said = "2026-12-15T13:20";
        check(
            "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 3:45 PM.",
            said,
            "2026-12-15T15:45",
        );
        check(
            "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Dec 18th, 2026 3:45 PM.",
            said,
            "2026-12-18T15:45",
        );
        check(
            "You've hit your usage limit. Try again in 2 hours 3 minutes.",
            said,
            "2026-12-15T15:23",
        );
        check(
            "You've hit your usage limit. Try again in 3 days 1h.",
            said,
            "2026-12-18T14:20",
        );
        check(
            "You've hit your usage limit. Try again in less than a minute.",
            said,
            "2026-12-15T13:21",
        );
    }

    #[test]
    fn says_nothing_of_a_message_without_a_time() {
        for message in [
            "You've hit your weekly limit",
            "You've hit your usage limit. Try again later.",
            "Usage limit reached · resets soon",
            "You've hit your limit · resets 25pm",
        ] {
            assert_eq!(resets_at(message, at("2026-12-15T13:20"), &paris()), None, "{message}");
        }
    }

    fn window(label: &str, used_percent: f64, resets_at: Option<u64>) -> QuotaWindow {
        QuotaWindow {
            label: label.into(),
            used_percent,
            resets_at,
        }
    }

    #[test]
    fn falls_back_on_the_accounts_windows() {
        let windows = [window("5-hour", 100.0, Some(500)), window("Weekly", 62.0, Some(9000))];
        assert_eq!(from_quota(&windows, "You've hit your limit", 100), Some(500));
        assert_eq!(from_quota(&windows, "You've hit your weekly limit", 100), Some(9000));
        assert_eq!(from_quota(&windows, "You've hit your session limit", 100), Some(500));
        assert_eq!(still_full(&windows, 100), Some(500));
        assert_eq!(still_full(&windows, 600), None);
        // Both full: nothing goes on before the last resets.
        let both = [window("5-hour", 100.0, Some(500)), window("Weekly", 100.0, Some(9000))];
        assert_eq!(from_quota(&both, "You've hit your limit", 100), Some(9000));
        // A counter a little behind, and one that says nothing of a limit.
        let behind = [window("5-hour", 97.0, Some(500)), window("Weekly", 40.0, Some(9000))];
        assert_eq!(from_quota(&behind, "You've hit your limit", 100), Some(500));
        let far = [window("5-hour", 50.0, Some(500))];
        assert_eq!(from_quota(&far, "You've hit your limit", 100), None);
    }
}
