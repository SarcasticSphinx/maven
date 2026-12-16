//! Real pictures for the board: a lesson writes {"type":"image","query":"Voyager 1
//! spacecraft"} and this finds a fitting photo or diagram on Wikipedia /
//! Wikimedia Commons. Free, no key, freely licensed, and every picture links
//! back to the page it came from (shown in the lesson's sources).

use crate::llm::CLIENT;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::time::Duration;

/// Wikimedia asks API clients to name themselves.
const UA: &str = "Maven/1.0 (macOS tutor app; https://github.com/SarcasticSphinx/maven)";

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Picture {
    /// The image itself, about 800 px wide.
    pub url: String,
    pub width: u64,
    pub height: u64,
    /// The page it came from (an article or the file's page), opened on click.
    pub page: String,
    /// That page's title, for the sources list.
    pub title: String,
    /// Who made it, when the file says ("Wikimedia Commons" otherwise).
    pub credit: String,
}

static CACHE: Lazy<Mutex<HashMap<String, Option<Picture>>>> = Lazy::new(Default::default);

/// The best picture for a query, or None. Answers are remembered for the session,
/// so a board drawn again (or a saved page) costs no second lookup.
pub async fn find(query: &str) -> Option<Picture> {
    let q = query.split_whitespace().collect::<Vec<_>>().join(" ");
    if q.is_empty() || q.len() > 200 {
        return None;
    }
    let key = q.to_lowercase();
    if let Some(hit) = CACHE.lock().get(&key) {
        return hit.clone();
    }
    // An article's lead picture fits named things (a spacecraft, a person, a
    // place, an organ); Commons files fit everything else.
    let found = match wikipedia(&q).await {
        Some(p) => Some(p),
        None => commons(&q).await,
    };
    CACHE.lock().insert(key, found.clone());
    found
}

async fn get(url: &str, params: &[(&str, &str)]) -> Option<Value> {
    let req = CLIENT.get(url).header("User-Agent", UA).query(params).timeout(Duration::from_secs(8));
    let r = req.send().await.ok()?;
    if !r.status().is_success() {
        return None;
    }
    r.json().await.ok()
}

async fn wikipedia(q: &str) -> Option<Picture> {
    let v = get(
        "https://en.wikipedia.org/w/api.php",
        &[
            ("action", "query"),
            ("format", "json"),
            ("generator", "search"),
            ("gsrsearch", q),
            ("gsrlimit", "3"),
            ("prop", "pageimages|info"),
            ("piprop", "thumbnail|name"),
            ("pithumbsize", "800"),
            ("pilicense", "free"),
            ("inprop", "url"),
        ],
    )
    .await?;
    pick_article(&v)
}

/// The best-ranked search hit (lowest "index") whose article has a usable picture.
pub fn pick_article(v: &Value) -> Option<Picture> {
    let pages = v.pointer("/query/pages")?.as_object()?;
    let mut hits: Vec<&Value> = pages.values().collect();
    hits.sort_by_key(|p| p["index"].as_u64().unwrap_or(99));
    hits.into_iter().find_map(|p| {
        let t = &p["thumbnail"];
        let url = t["source"].as_str()?;
        let (w, h) = (t["width"].as_u64()?, t["height"].as_u64()?);
        if !usable(w, h, p["pageimage"].as_str().unwrap_or("")) {
            return None;
        }
        Some(Picture {
            url: url.to_string(),
            width: w,
            height: h,
            page: p["fullurl"].as_str()?.to_string(),
            title: format!("{} – Wikipedia", p["title"].as_str()?),
            credit: "Wikipedia".into(),
        })
    })
}

async fn commons(q: &str) -> Option<Picture> {
    let search = format!("{q} filetype:bitmap|drawing");
    let v = get(
        "https://commons.wikimedia.org/w/api.php",
        &[
            ("action", "query"),
            ("format", "json"),
            ("generator", "search"),
            ("gsrsearch", &search),
            ("gsrnamespace", "6"),
            ("gsrlimit", "4"),
            ("prop", "imageinfo"),
            ("iiprop", "url|size|extmetadata"),
            ("iiurlwidth", "800"),
            ("iiextmetadatafilter", "Artist|LicenseShortName"),
        ],
    )
    .await?;
    pick_file(&v)
}

pub fn pick_file(v: &Value) -> Option<Picture> {
    let pages = v.pointer("/query/pages")?.as_object()?;
    let mut hits: Vec<&Value> = pages.values().collect();
    hits.sort_by_key(|p| p["index"].as_u64().unwrap_or(99));
    hits.into_iter().find_map(|p| {
        let i = p.pointer("/imageinfo/0")?;
        let url = i["thumburl"].as_str().or_else(|| i["url"].as_str())?;
        let w = i["thumbwidth"].as_u64().or_else(|| i["width"].as_u64())?;
        let h = i["thumbheight"].as_u64().or_else(|| i["height"].as_u64())?;
        let name = p["title"].as_str()?;
        if !usable(w, h, name) {
            return None;
        }
        let artist = i.pointer("/extmetadata/Artist/value").and_then(Value::as_str).map(plain).filter(|a| !a.is_empty() && a.len() < 80);
        let license = i.pointer("/extmetadata/LicenseShortName/value").and_then(Value::as_str).map(plain).filter(|l| !l.is_empty());
        let credit = match (artist, license) {
            (Some(a), Some(l)) => format!("{a} · {l}"),
            (Some(a), None) => a,
            (None, Some(l)) => format!("Wikimedia Commons · {l}"),
            (None, None) => "Wikimedia Commons".into(),
        };
        let title = name.trim_start_matches("File:");
        let title = title.rsplit_once('.').map(|(t, _)| t).unwrap_or(title);
        Some(Picture {
            url: url.to_string(),
            width: w,
            height: h,
            page: i["descriptionurl"].as_str()?.to_string(),
            title: format!("{title} – Wikimedia Commons"),
            credit,
        })
    })
}

/// Not a sliver, an icon or a flag/logo: those rarely teach anything.
fn usable(w: u64, h: u64, name: &str) -> bool {
    let n = name.to_lowercase();
    let ratio = w as f64 / h.max(1) as f64;
    w >= 160 && h >= 120 && (0.4..=3.2).contains(&ratio) && !["logo", "icon", "flag_of", "flag of", "coat_of_arms", "coat of arms", "signature"].iter().any(|b| n.contains(b))
}

/// Commons metadata is HTML ("<a href=…>Jane Doe</a>"): keep the words.
fn plain(html: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for c in html.chars() {
        match c {
            '<' => tag = true,
            '>' => tag = false,
            _ if !tag => out.push(c),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn article_pick_takes_the_best_ranked_hit_with_a_real_picture() {
        let v = json!({"query": {"pages": {
            "2": {"index": 2, "title": "Voyager program", "fullurl": "https://en.wikipedia.org/wiki/Voyager_program", "pageimage": "Voyager.jpg",
                  "thumbnail": {"source": "https://upload.wikimedia.org/b.jpg", "width": 800, "height": 600}},
            "1": {"index": 1, "title": "Voyager 1", "fullurl": "https://en.wikipedia.org/wiki/Voyager_1", "pageimage": "Voyager_logo.png",
                  "thumbnail": {"source": "https://upload.wikimedia.org/logo.png", "width": 800, "height": 600}},
            "3": {"index": 3, "title": "No picture", "fullurl": "https://en.wikipedia.org/wiki/X"}
        }}});
        let p = pick_article(&v).unwrap();
        assert_eq!(p.url, "https://upload.wikimedia.org/b.jpg");
        assert_eq!(p.title, "Voyager program – Wikipedia");
        assert_eq!(p.page, "https://en.wikipedia.org/wiki/Voyager_program");
    }

    #[test]
    fn commons_pick_reads_credit_and_skips_slivers() {
        let v = json!({"query": {"pages": {
            "-1": {"index": 1, "title": "File:Strip.jpg", "imageinfo": [{"thumburl": "https://u/strip.jpg", "thumbwidth": 800, "thumbheight": 40, "descriptionurl": "https://c/strip"}]},
            "-2": {"index": 2, "title": "File:Mitochondrion structure.svg", "imageinfo": [{"thumburl": "https://u/m.png", "thumbwidth": 800, "thumbheight": 560, "descriptionurl": "https://commons.wikimedia.org/wiki/File:M.svg",
                    "extmetadata": {"Artist": {"value": "<a href=\"//x\">Mariana Ruiz</a>"}, "LicenseShortName": {"value": "Public domain"}}}]}
        }}});
        let p = pick_file(&v).unwrap();
        assert_eq!(p.url, "https://u/m.png");
        assert_eq!(p.credit, "Mariana Ruiz · Public domain");
        assert_eq!(p.title, "Mitochondrion structure – Wikimedia Commons");
    }
}
