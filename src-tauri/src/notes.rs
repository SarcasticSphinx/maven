// The notes library: ~/Maven/notes, a plain folder of folders and pages.
//
// * A lesson is saved by itself, as it ends, as a revision page: a `.maven`
//   file (JSON) holding the title, the steps exactly as they were taught (what
//   was said, the drawings, formulas and code), any source links, and the
//   learner's own notes and ink. No model is called: the lesson is already
//   structured, so saving it costs nothing.
// * The learner's own pages are Markdown (`.md`), Obsidian style: [[links]]
//   between pages, #tags, $maths$.
// * Folders are real folders, so the library is also browsable in Finder.
//   Hidden files keep the rest: `.thumbs/` (a picture of each lesson's
//   board), `.trash/` (deleted pages, never removed outright) and
//   `.library.json` (stars, folder colours).
//
// Every path that comes from the window is relative to the library and is
// checked: nothing outside it can be read, written or moved.

use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const LESSON_EXT: &str = "maven";

/// A path inside the library, from one the window gave (relative, no `..`).
pub fn inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim().trim_start_matches('/');
    let p = Path::new(rel);
    for c in p.components() {
        match c {
            Component::Normal(_) => {}
            Component::CurDir => {}
            _ => return Err(format!("not inside the notes folder: {rel}")),
        }
    }
    Ok(root.join(p))
}

fn rel_of(root: &Path, p: &Path) -> String {
    p.strip_prefix(root).unwrap_or(p).to_string_lossy().replace('\\', "/")
}

fn ms(t: std::io::Result<std::time::SystemTime>) -> u64 {
    t.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn hidden(name: &str) -> bool {
    name.starts_with('.')
}

/// The page kinds the library shows.
fn page_kind(name: &str) -> Option<&'static str> {
    let lower = name.to_lowercase();
    if lower.ends_with(&format!(".{LESSON_EXT}")) {
        Some("lesson")
    } else if lower.ends_with(".md") || lower.ends_with(".markdown") {
        Some("md")
    } else {
        None
    }
}

fn stem(name: &str) -> String {
    match name.rfind('.') {
        Some(i) if i > 0 => name[..i].to_string(),
        _ => name.to_string(),
    }
}

/// `[[Target]]`, `[[Target|shown]]` and `[[Target#part]]` -> "Target".
pub fn wikilinks(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut rest = text;
    while let Some(i) = rest.find("[[") {
        rest = &rest[i + 2..];
        let Some(j) = rest.find("]]") else { break };
        let inner = &rest[..j];
        rest = &rest[j + 2..];
        if inner.contains('\n') {
            continue;
        }
        let target = inner.split(['|', '#']).next().unwrap_or("").trim();
        if !target.is_empty() && !out.iter().any(|t| t.eq_ignore_ascii_case(target)) {
            out.push(target.to_string());
        }
    }
    out
}

/// `#tag` words (not headings, not inside words or links).
pub fn hashtags(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '#' && (i == 0 || chars[i - 1].is_whitespace()) {
            let mut j = i + 1;
            while j < chars.len() && (chars[j].is_alphanumeric() || chars[j] == '-' || chars[j] == '_' || chars[j] == '/') {
                j += 1;
            }
            if j > i + 1 && chars[i + 1..j].iter().any(|c| c.is_alphabetic()) {
                let tag: String = chars[i + 1..j].iter().collect::<String>().to_lowercase();
                if !out.contains(&tag) {
                    out.push(tag);
                }
            }
            i = j;
        } else {
            i += 1;
        }
    }
    out
}

fn first_chars(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// What a lesson page says, as plain text (for search, links and excerpts).
pub fn lesson_text(page: &Value) -> String {
    let mut out = String::new();
    for part in page["parts"].as_array().into_iter().flatten() {
        if let Some(a) = part["ask"].as_str() {
            out.push_str(a);
            out.push('\n');
        }
        for step in part["steps"].as_array().into_iter().flatten() {
            if let Some(s) = step["say"].as_str() {
                out.push_str(s.trim());
                out.push('\n');
            }
        }
    }
    if let Some(n) = page["notes"].as_str() {
        out.push_str(n);
    }
    out
}

/// One page's card in the library: what the window needs to list, search and link it.
fn page_entry(root: &Path, path: &Path) -> Option<Value> {
    let name = path.file_name()?.to_string_lossy().to_string();
    let kind = page_kind(&name)?;
    let meta = std::fs::metadata(path).ok()?;
    let modified = ms(meta.modified());
    let created = ms(meta.created()).min(modified.max(1));
    let raw = std::fs::read_to_string(path).unwrap_or_default();
    let rel = rel_of(root, path);
    if kind == "lesson" {
        let page: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        let text = lesson_text(&page);
        let id = page["id"].as_str().unwrap_or("").to_string();
        let thumb = if id.is_empty() { None } else { Some(format!(".thumbs/{id}.png")) }.filter(|t| root.join(t).exists());
        let steps: usize = page["parts"].as_array().map(|ps| ps.iter().map(|p| p["steps"].as_array().map_or(0, Vec::len)).sum()).unwrap_or(0);
        let mut tags: Vec<String> = page["tags"].as_array().into_iter().flatten().filter_map(|t| t.as_str().map(str::to_lowercase)).collect();
        for t in hashtags(page["notes"].as_str().unwrap_or("")) {
            if !tags.contains(&t) {
                tags.push(t);
            }
        }
        Some(json!({
            "path": rel, "name": stem(&name), "kind": kind,
            "title": page["title"].as_str().filter(|t| !t.trim().is_empty()).map(String::from).unwrap_or_else(|| stem(&name)),
            "created": page["created"].as_u64().unwrap_or(created), "modified": modified,
            "domain": page["domain"], "level": page["level"], "steps": steps,
            "thumb": thumb, "tags": tags,
            "links": wikilinks(page["notes"].as_str().unwrap_or("")),
            "sources": page["sources"].as_array().map_or(0, Vec::len),
            "excerpt": first_chars(text.trim(), 220), "text": first_chars(&text, 20_000),
        }))
    } else {
        // A Markdown page: its first "# heading" (or its file name) is its title.
        let title = raw.lines().find_map(|l| l.strip_prefix("# ").map(|t| t.trim().to_string())).filter(|t| !t.is_empty()).unwrap_or_else(|| stem(&name));
        let body: String = raw.lines().filter(|l| !l.starts_with("# ")).collect::<Vec<_>>().join("\n");
        // An image it shows first (a board picture kept beside it) is its thumbnail.
        let thumb = raw.split("](").skip(1).find_map(|s| {
            let target = s.split(')').next()?.trim();
            let lower = target.to_lowercase();
            (!target.contains("://") && (lower.ends_with(".png") || lower.ends_with(".jpg") || lower.ends_with(".jpeg"))).then(|| {
                let dir = Path::new(&rel).parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
                if dir.is_empty() { target.to_string() } else { format!("{dir}/{target}") }
            })
        }).filter(|t| root.join(t).exists());
        Some(json!({
            "path": rel, "name": stem(&name), "kind": kind, "title": title,
            "created": created, "modified": modified, "domain": null, "level": null, "steps": 0,
            "thumb": thumb, "tags": hashtags(&raw), "links": wikilinks(&raw), "sources": 0,
            "excerpt": first_chars(&md_plain(&body), 220),
            "text": first_chars(&raw, 20_000),
        }))
    }
}

/// A Markdown page's text without its markup (for its card and the search list).
fn md_plain(md: &str) -> String {
    let body: Vec<&str> = md
        .lines()
        .filter(|l| {
            let t = l.trim();
            // Table rules, fences and pictures say nothing.
            !(t.starts_with("```") || t.starts_with("![") || (!t.is_empty() && t.chars().all(|c| matches!(c, '|' | '-' | ':' | ' '))))
        })
        .collect();
    let text = body.join(" ").replace("[[", "").replace("]]", "").replace(['#', '*', '>', '`', '|', '$', '\\'], " ");
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn walk(root: &Path, dir: &Path, folders: &mut Vec<Value>, pages: &mut Vec<Value>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());
    for e in entries {
        let name = e.file_name().to_string_lossy().to_string();
        if hidden(&name) {
            continue;
        }
        let p = e.path();
        if p.is_dir() {
            let meta = std::fs::metadata(&p).ok();
            folders.push(json!({"path": rel_of(root, &p), "name": name, "modified": meta.map(|m| ms(m.modified())).unwrap_or(0)}));
            walk(root, &p, folders, pages);
        } else if let Some(entry) = page_entry(root, &p) {
            pages.push(entry);
        }
    }
}

/// Everything in the library: every folder and every page (flat; paths say where).
pub fn list(root: &Path) -> Value {
    let _ = std::fs::create_dir_all(root);
    let mut folders = Vec::new();
    let mut pages = Vec::new();
    walk(root, root, &mut folders, &mut pages);
    let library = std::fs::read_to_string(root.join(".library.json")).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()).unwrap_or_else(|| json!({}));
    json!({"root": root.to_string_lossy(), "folders": folders, "pages": pages, "library": library})
}

/// Write a file whole, never half: to a temporary file first, then moved into place.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("{}.tmp", path.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default()));
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// A name that is safe as a file or folder name on every system.
pub fn clean_name(s: &str) -> String {
    let t: String = s
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() { ' ' } else { c })
        .collect();
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    let t = t.trim_matches(|c: char| c == '.' || c.is_whitespace());
    let t: String = t.chars().take(80).collect();
    if t.is_empty() { "Untitled".into() } else { t }
}

/// "data-structures" -> "Data Structures": the folder a subject's lessons go in.
pub fn subject_folder(domain: &str) -> String {
    let words: Vec<String> = domain
        .split(|c: char| c == '-' || c == '_' || c.is_whitespace())
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut cs = w.chars();
            match cs.next() {
                Some(f) => f.to_uppercase().collect::<String>() + cs.as_str(),
                None => String::new(),
            }
        })
        .collect();
    let s = clean_name(&words.join(" "));
    if words.is_empty() || s == "Untitled" || domain.eq_ignore_ascii_case("unknown") { "Lessons".into() } else { s }
}

/// A free path for a new file or folder: "Name.ext", else "Name 2.ext", "Name 3.ext"…
pub fn free_path(dir: &Path, name: &str, ext: &str) -> PathBuf {
    let dot = if ext.is_empty() { String::new() } else { format!(".{ext}") };
    let mut p = dir.join(format!("{name}{dot}"));
    let mut n = 2;
    while p.exists() {
        p = dir.join(format!("{name} {n}{dot}"));
        n += 1;
    }
    p
}

/// Save (or update) a lesson's revision page. `at`: where it was saved before.
/// Returns where it is now. The board's picture, if given, becomes its thumbnail.
pub fn save_lesson(root: &Path, page: &Value, at: Option<&str>, png: Option<&[u8]>) -> Result<String, String> {
    let existing = at.map(|a| inside(root, a)).transpose()?.filter(|p| p.exists());
    let path = match existing {
        Some(p) => p,
        None => {
            let dir = root.join(subject_folder(page["domain"].as_str().unwrap_or("")));
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            free_path(&dir, &clean_name(page["title"].as_str().unwrap_or("Lesson")), LESSON_EXT)
        }
    };
    // Keep what the learner added to the page since it was first saved (their notes, ink, tags).
    let mut page = page.clone();
    if let Ok(old) = std::fs::read_to_string(&path).map(|s| serde_json::from_str::<Value>(&s).unwrap_or(Value::Null)) {
        for k in ["notes", "ink", "tags", "created"] {
            if !old[k].is_null() && page[k].is_null() {
                page[k] = old[k].clone();
            }
        }
    }
    let text = serde_json::to_string_pretty(&page).map_err(|e| e.to_string())?;
    write_atomic(&path, text.as_bytes())?;
    if let (Some(png), Some(id)) = (png, page["id"].as_str().filter(|i| !i.is_empty())) {
        let _ = write_atomic(&root.join(".thumbs").join(format!("{}.png", clean_name(id))), png);
    }
    Ok(rel_of(root, &path))
}

/// Move or rename a page or folder. Fails rather than overwrite.
pub fn rename(root: &Path, from: &str, to: &str) -> Result<String, String> {
    let a = inside(root, from)?;
    let b = inside(root, to)?;
    if a == root || b == root {
        return Err("can't move the library itself".into());
    }
    if !a.exists() {
        return Err(format!("{from} is gone"));
    }
    if b.exists() && a != b {
        return Err(format!("{to} already exists"));
    }
    if b.starts_with(&a) && a != b {
        return Err("can't move a folder into itself".into());
    }
    if let Some(dir) = b.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&a, &b).map_err(|e| e.to_string())?;
    Ok(rel_of(root, &b))
}

/// Delete = move to `.trash` (restorable from Finder), never removed outright.
pub fn trash(root: &Path, rel: &str) -> Result<(), String> {
    let p = inside(root, rel)?;
    if p == root || !p.exists() {
        return Err("nothing to delete".into());
    }
    let bin = root.join(".trash");
    std::fs::create_dir_all(&bin).map_err(|e| e.to_string())?;
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let target = free_path(&bin, &format!("{} {}", chrono::Local::now().format("%Y-%m-%d %H.%M"), stem(&name)), p.extension().map(|e| e.to_string_lossy().to_string()).as_deref().unwrap_or(""));
    std::fs::rename(&p, &target).map_err(|e| e.to_string())
}

/// A new folder (a free name), returned relative to the library.
pub fn new_folder(root: &Path, parent: &str, name: &str) -> Result<String, String> {
    let dir = inside(root, parent)?;
    let p = free_path(&dir, &clean_name(name), "");
    std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
    Ok(rel_of(root, &p))
}

/// A new Markdown page in a folder, starting with its title.
pub fn new_page(root: &Path, parent: &str, title: &str) -> Result<String, String> {
    let dir = inside(root, parent)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = clean_name(title);
    let p = free_path(&dir, &name, "md");
    write_atomic(&p, format!("# {name}\n\n").as_bytes())?;
    Ok(rel_of(root, &p))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let p = std::env::temp_dir().join(format!("maven-notes-{}-{}", std::process::id(), rand_n()));
        std::fs::create_dir_all(&p).unwrap();
        p
    }
    fn rand_n() -> u128 {
        std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
    }

    #[test]
    fn paths_stay_inside() {
        let r = Path::new("/lib");
        assert!(inside(r, "../etc/passwd").is_err());
        assert!(inside(r, "a/../../b").is_err());
        assert_eq!(inside(r, "/Algorithms/x.md").unwrap(), PathBuf::from("/lib/Algorithms/x.md"));
        assert_eq!(inside(r, "").unwrap(), PathBuf::from("/lib"));
    }

    #[test]
    fn links_and_tags() {
        assert_eq!(wikilinks("see [[Binary search]] and [[Heaps|heap]] or [[Binary Search#cost]]"), vec!["Binary search", "Heaps"]);
        assert_eq!(hashtags("# Title\n#algo and #big-o, not a#b or #1"), vec!["algo", "big-o"]);
    }

    #[test]
    fn subject_folders() {
        assert_eq!(subject_folder("data-structures"), "Data Structures");
        assert_eq!(subject_folder("linear algebra"), "Linear Algebra");
        assert_eq!(subject_folder(""), "Lessons");
        assert_eq!(subject_folder("a/b"), "A b");
        assert_eq!(clean_name("  what: is a/b? "), "what is a b");
    }

    #[test]
    fn save_update_move_trash() {
        let root = tmp();
        let page = json!({"id": "L1", "title": "How binary search halves the list", "domain": "algorithms",
            "parts": [{"kind": "lesson", "steps": [{"say": "Look at the middle."}, {"say": "Half is gone.", "board": []}]}]});
        let at = save_lesson(&root, &page, None, Some(b"png")).unwrap();
        assert_eq!(at, "Algorithms/How binary search halves the list.maven");
        assert!(root.join(".thumbs/L1.png").exists());
        // The learner writes notes; a later save of the same lesson keeps them.
        let mut edited: Value = serde_json::from_str(&std::fs::read_to_string(root.join(&at)).unwrap()).unwrap();
        edited["notes"] = json!("my note [[Heaps]] #exam");
        write_atomic(&root.join(&at), edited.to_string().as_bytes()).unwrap();
        let mut more = page.clone();
        more["parts"][0]["steps"].as_array_mut().unwrap().push(json!({"say": "Found it."}));
        assert_eq!(save_lesson(&root, &more, Some(&at), None).unwrap(), at);
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(root.join(&at)).unwrap()).unwrap();
        assert_eq!(saved["notes"], "my note [[Heaps]] #exam");
        assert_eq!(saved["parts"][0]["steps"].as_array().unwrap().len(), 3);
        // Same title again: a second page, not an overwrite.
        let second = save_lesson(&root, &json!({"id": "L2", "title": "How binary search halves the list", "domain": "algorithms"}), None, None).unwrap();
        assert_eq!(second, "Algorithms/How binary search halves the list 2.maven");

        let l = list(&root);
        let pages = l["pages"].as_array().unwrap();
        assert_eq!(pages.len(), 2);
        let p = pages.iter().find(|p| p["path"] == at).unwrap();
        assert_eq!(p["steps"], 3);
        assert_eq!(p["thumb"], ".thumbs/L1.png");
        assert_eq!(p["links"], json!(["Heaps"]));
        assert_eq!(p["tags"], json!(["exam"]));
        assert_eq!(l["folders"].as_array().unwrap().len(), 1);

        let f = new_folder(&root, "", "Exam prep").unwrap();
        let moved = rename(&root, &at, &format!("{f}/Binary search.maven")).unwrap();
        assert_eq!(moved, "Exam prep/Binary search.maven");
        assert!(rename(&root, "Exam prep", "Exam prep/inner").is_err());
        assert!(rename(&root, &second, &moved).is_err());
        let md = new_page(&root, &f, "My summary").unwrap();
        assert_eq!(md, "Exam prep/My summary.md");
        trash(&root, &md).unwrap();
        assert!(!root.join(&md).exists());
        assert_eq!(std::fs::read_dir(root.join(".trash")).unwrap().count(), 1);
        assert!(trash(&root, "").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn markdown_pages() {
        let root = tmp();
        std::fs::write(root.join("2026-12-16-tcp.md"), "# TCP handshake\n\n*Kept*\n\n![board](2026-12-16-tcp-board.png)\n\nSYN, SYN-ACK, ACK. See [[Sockets]]. #networks").unwrap();
        std::fs::write(root.join("2026-12-16-tcp-board.png"), b"x").unwrap();
        let l = list(&root);
        let p = &l["pages"][0];
        assert_eq!(p["title"], "TCP handshake");
        assert_eq!(p["kind"], "md");
        assert_eq!(p["thumb"], "2026-12-16-tcp-board.png");
        assert_eq!(p["links"], json!(["Sockets"]));
        assert_eq!(p["tags"], json!(["networks"]));
        assert_eq!(md_plain("| a | b |\n| --- | --- |\n| $O(1)$ | [[Heaps]] |"), "a b O(1) Heaps");
        let _ = std::fs::remove_dir_all(&root);
    }
}
