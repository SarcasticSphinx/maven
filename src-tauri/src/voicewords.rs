//! Your vocabulary for Maven's ears.
//!
//! Apple's speech recogniser knows nothing about "IDOR" or "SameSite", so it
//! hears "i doors". Every time Maven listens it is given a list of terms to
//! expect (contextual strings) and a list of corrections for what it still
//! gets wrong. Terms come from ~/Maven/voice-words.txt (yours to edit), the
//! pronunciation dictionary, your profile, recent topics, and the page you're on.

use crate::store;
use crate::AppState;
use serde_json::json;
use std::collections::HashMap;

/// Technical-looking words in a text: acronyms (IDOR, TLS), CamelCase
/// (SameSite, JavaScript) and words mixing letters and digits (OAuth2, SHA256).
fn terms_in(text: &str, out: &mut HashMap<String, usize>) {
    for raw in text.split(|c: char| !(c.is_alphanumeric() || c == '-')) {
        let w = raw.trim_matches('-');
        let n = w.chars().count();
        if !(2..=24).contains(&n) {
            continue;
        }
        let letters = w.chars().filter(|c| c.is_alphabetic()).count();
        let upper = w.chars().filter(|c| c.is_uppercase()).count();
        let digits = w.chars().any(|c| c.is_ascii_digit());
        let acronym = letters >= 2 && upper == letters && n <= 8;
        let camel = upper >= 2 && w.chars().any(|c| c.is_lowercase()) && w.chars().next().is_some_and(|c| c.is_alphabetic());
        let mixed = digits && letters >= 2;
        if acronym || camel || mixed {
            *out.entry(w.to_string()).or_default() += 1;
        }
    }
}

/// (hints, corrections) for the recogniser. `page` is the text you're reading.
pub fn collect(state: &AppState, page: &str) -> (Vec<String>, Vec<[String; 2]>) {
    let mut hints: Vec<String> = vec![];
    let mut fixes: Vec<[String; 2]> = vec![];
    for line in store::read("voice-words.txt").lines() {
        let l = line.trim();
        if l.is_empty() || l.starts_with('#') {
            continue;
        }
        if let Some((heard, meant)) = l.split_once("=>") {
            let (h, m) = (heard.trim(), meant.trim());
            if !h.is_empty() && !m.is_empty() {
                fixes.push([h.to_string(), m.to_string()]);
            }
        } else {
            hints.push(l.to_string());
        }
    }
    // Your pronunciation dictionary's words are exactly the jargon you use.
    hints.extend(state.settings.read().pronunciations.keys().cloned());

    // What you're reading counts most, then your profile and recent topics.
    let mut seen: HashMap<String, usize> = HashMap::new();
    terms_in(page, &mut seen);
    let mut page_terms: Vec<(String, usize)> = seen.into_iter().collect();
    page_terms.sort_by(|a, b| b.1.cmp(&a.1));
    let mut extra: HashMap<String, usize> = HashMap::new();
    terms_in(&store::read("me.md"), &mut extra);
    terms_in(&store::read("recent.jsonl"), &mut extra);
    let mut lists: Vec<String> = page_terms.into_iter().take(40).map(|(w, _)| w).collect();
    lists.extend(extra.into_keys().take(30));

    let mut out: Vec<String> = vec![];
    for h in lists.into_iter().chain(hints) {
        if !out.iter().any(|o: &String| o.eq_ignore_ascii_case(&h)) {
            out.push(h);
        }
    }
    // The recogniser takes about a hundred phrases; page terms come first.
    out.truncate(100);
    (out, fixes)
}

/// Send the current vocabulary to the helper (it applies to every listen).
pub fn push(state: &AppState, page: &str) {
    let Some(native) = state.native.get().cloned() else { return };
    let (hints, fixes) = collect(state, page);
    tauri::async_runtime::spawn(async move {
        let _ = native.call("setVoiceWords", json!({"hints": hints, "fixes": fixes}), 1000).await;
    });
}

#[cfg(test)]
mod tests {
    use super::terms_in;
    use std::collections::HashMap;

    #[test]
    fn finds_jargon_not_plain_words() {
        let mut m = HashMap::new();
        terms_in("The IDOR lets you read OAuth2 tokens; SameSite cookies stop CSRF. A normal sentence.", &mut m);
        for t in ["IDOR", "OAuth2", "SameSite", "CSRF"] {
            assert!(m.contains_key(t), "{t} missing");
        }
        for t in ["The", "normal", "A", "sentence"] {
            assert!(!m.contains_key(t), "{t} should not be a term");
        }
    }
}
