//! Live "AI activity" per Claude Code session (docs/AI-SESSIONS.md, "AI activity").
//!
//! An incremental transcript follower: every top-level `~/.claude/projects/<cwd>/<id>.jsonl` that changes (events from the shared
//! notify watcher in claude.rs) or that was written in the last ACTIVE_SECS when a window starts the feature is tailed from its last
//! byte offset. Nothing is ever re-read: a file seen for the first time is primed from its last PRIME_BYTES only. Per session we keep
//! a small summary (state, current tool + target, last assistant text, cwd, git worktree + branch, files changed) and a ring buffer
//! of the newest MAX_EVENTS events. The state is global (one per app), so every project window sees every session; updates go out
//! as a compact `ai://activity` event (throttled to <= 4/s per session) to every window that started the feature, and
//! `ai_activity_get` returns the full snapshot of one session.
//!
//! Also here: which window owns the terminal pane of a session (`ai_panes_set`), so "Go to Terminal" can jump across windows
//! (`ai_goto` focuses the owning window and sends it `ai://goto`).
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, WebviewWindow};

/// Sessions written within this window are followed when the feature starts.
const ACTIVE_SECS: u64 = 10 * 60;
/// Followers without a write for this long are dropped (memory cap over a long-running app).
const EVICT_SECS: u64 = 60 * 60;
const MAX_FOLLOWERS: usize = 64;
const MAX_EVENTS: usize = 50;
const MAX_FILES: usize = 200;
/// How much of a file is read when it is first seen (enough for the last few turns).
const PRIME_BYTES: u64 = 256 * 1024;
/// Largest single read per change; a bigger jump re-primes from the tail.
const MAX_STEP: u64 = 16 * 1024 * 1024;
/// A single JSONL record bigger than this is skipped (Claude's API request dumps can be many MB).
const MAX_LINE: usize = 8 * 1024 * 1024;
const MIN_EMIT_GAP: Duration = Duration::from_millis(250);

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub seq: u64,
    pub ts_ms: u64,
    /// prompt | text | tool | result | interrupt | state
    pub kind: String,
    pub tool: Option<String>,
    pub text: String,
    /// tool results: false = error
    pub ok: Option<bool>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub key: String,
    pub host: String,
    pub session_id: String,
    pub file: String,
    pub cwd: String,
    pub title: Option<String>,
    /// working | waiting | done | idle
    pub state: String,
    /// why it waits (question text / permission message)
    pub waiting_for: Option<String>,
    pub tool: Option<String>,
    pub target: Option<String>,
    pub last_text: Option<String>,
    pub started_ms: u64,
    pub updated_ms: u64,
    pub git_branch: Option<String>,
    pub worktree: Option<String>,
    pub worktree_branch: Option<String>,
    pub files_count: usize,
    /// last event seq: changes whenever the event list does
    pub seq: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    pub summary: Summary,
    pub events: Vec<Event>,
    pub files: Vec<String>,
}

/// Pure incremental parser state for one transcript (no IO; unit tested).
#[derive(Default, Debug)]
pub struct Tracker {
    pub s: Summary,
    pub events: VecDeque<Event>,
    pub files: Vec<String>,
    /// tool_use id -> (name, short target), for matching results and clearing the current tool
    open_tools: HashMap<String, (String, String)>,
    partial: Vec<u8>,
    /// inside an over-long line: drop bytes until the next newline
    skipping: bool,
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

fn one_line(t: &str, max: usize) -> String {
    let l = t.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let mut out: String = l.chars().take(max).collect();
    if l.chars().count() > max {
        out.push('…');
    }
    out
}

fn rel(path: &str, cwd: &str) -> String {
    if !cwd.is_empty() {
        if let Some(r) = path.strip_prefix(cwd).and_then(|r| r.strip_prefix('/')) {
            return r.to_string();
        }
    }
    path.to_string()
}

/// Short target of a tool call: `src/foo.ts`, `pnpm test`, a pattern, a url...
pub fn tool_target(name: &str, input: Option<&Value>, cwd: &str) -> String {
    let Some(i) = input else { return String::new() };
    let g = |k: &str| i.get(k).and_then(Value::as_str).unwrap_or("");
    let t = match name {
        "Bash" | "PowerShell" => {
            let c = g("command");
            if c.is_empty() { g("description").to_string() } else { one_line(c, 80) }
        }
        "Edit" | "Write" | "MultiEdit" | "Read" => rel(g("file_path"), cwd),
        "NotebookEdit" | "NotebookRead" => rel(if g("notebook_path").is_empty() { g("file_path") } else { g("notebook_path") }, cwd),
        "Grep" | "Glob" => one_line(g("pattern"), 60),
        "WebFetch" => g("url").to_string(),
        "WebSearch" => one_line(g("query"), 80),
        "Task" | "Agent" => one_line(if g("description").is_empty() { g("prompt") } else { g("description") }, 80),
        "TodoWrite" => "update todo list".into(),
        "AskUserQuestion" => i
            .get("questions")
            .and_then(Value::as_array)
            .and_then(|a| a.first())
            .and_then(|q| q.get("question"))
            .and_then(Value::as_str)
            .map(|q| one_line(q, 120))
            .unwrap_or_default(),
        _ => i.as_object().and_then(|o| o.values().find_map(|v| v.as_str().map(|x| one_line(x, 80)))).unwrap_or_default(),
    };
    t
}

/// Absolute path a file-changing tool call touches.
fn changed_file(name: &str, input: Option<&Value>, cwd: &str) -> Option<String> {
    let i = input?;
    let p = match name {
        "Edit" | "Write" | "MultiEdit" => i.get("file_path")?.as_str()?,
        "NotebookEdit" => i.get("notebook_path").or_else(|| i.get("file_path"))?.as_str()?,
        _ => return None,
    };
    if p.is_empty() {
        return None;
    }
    Some(if p.starts_with('/') || cwd.is_empty() { p.to_string() } else { format!("{}/{}", cwd.trim_end_matches('/'), p) })
}

fn is_real_prompt(t: &str) -> bool {
    let t = t.trim();
    !(t.is_empty() || t.starts_with('<') || t.starts_with("Caveat:") || t.starts_with("[Request interrupted"))
}

/// Record types that never matter here; recognised from the first bytes so their (often huge) bodies are never parsed.
fn skip_by_prefix(line: &[u8]) -> bool {
    const SKIP: &[&[u8]] = &[
        b"{\"type\":\"api-request",
        b"{\"type\":\"queue-operation",
        b"{\"type\":\"file-history",
        b"{\"type\":\"attachment",
        b"{\"type\":\"tools-used",
        b"{\"type\":\"cost-state",
        b"{\"type\":\"mode",
        b"{\"type\":\"permission-mode",
        b"{\"type\":\"session-owner",
        b"{\"type\":\"atis-latch",
        b"{\"type\":\"last-prompt",
    ];
    SKIP.iter().any(|p| line.starts_with(p))
}

impl Tracker {
    pub fn new(host: &str, session_id: &str, file: &str) -> Self {
        let mut t = Tracker::default();
        t.s.key = format!("{host}:{session_id}");
        t.s.host = host.into();
        t.s.session_id = session_id.into();
        t.s.file = file.into();
        t.s.state = "idle".into();
        t
    }

    fn push(&mut self, ts_ms: u64, kind: &str, tool: Option<String>, text: String, ok: Option<bool>) {
        self.s.seq += 1;
        self.events.push_back(Event { seq: self.s.seq, ts_ms, kind: kind.into(), tool, text, ok });
        while self.events.len() > MAX_EVENTS {
            self.events.pop_front();
        }
    }

    fn set_state(&mut self, st: &str) {
        if st != "waiting" {
            self.s.waiting_for = None;
        }
        self.s.state = st.into();
        if st != "working" && st != "waiting" {
            self.s.tool = None;
            self.s.target = None;
        }
    }

    /// Feed raw bytes appended to the file (any split; partial lines are kept). `drop_first` = the chunk starts mid-file and its
    /// first (partial) line must be discarded. Returns true when the summary or the event list changed.
    pub fn feed(&mut self, chunk: &[u8], drop_first: bool) -> bool {
        let before = (self.s.clone(), self.files.len());
        let mut buf = chunk;
        if drop_first {
            match buf.iter().position(|&b| b == b'\n') {
                Some(i) => buf = &buf[i + 1..],
                None => {
                    self.skipping = true;
                    return false;
                }
            }
        }
        while let Some(i) = buf.iter().position(|&b| b == b'\n') {
            let piece = &buf[..i];
            buf = &buf[i + 1..];
            if self.skipping {
                self.skipping = false;
                self.partial.clear();
                continue;
            }
            if self.partial.is_empty() {
                self.line(piece);
            } else {
                let mut l = std::mem::take(&mut self.partial);
                l.extend_from_slice(piece);
                self.line(&l);
            }
        }
        if !buf.is_empty() && !self.skipping {
            if self.partial.len() + buf.len() > MAX_LINE {
                self.partial.clear();
                self.skipping = true;
            } else {
                self.partial.extend_from_slice(buf);
            }
        }
        (self.s.clone(), self.files.len()) != before
    }

    fn line(&mut self, l: &[u8]) {
        if l.first() != Some(&b'{') || l.len() > MAX_LINE || skip_by_prefix(l) {
            return;
        }
        let Ok(v) = serde_json::from_slice::<Value>(l) else { return };
        self.record(&v);
    }

    pub fn record(&mut self, r: &Value) {
        let ty = r.get("type").and_then(Value::as_str).unwrap_or("");
        match ty {
            "ai-title" => {
                if let Some(t) = r.get("aiTitle").and_then(Value::as_str) {
                    self.s.title = Some(t.into());
                }
                return;
            }
            "summary" => {
                if let Some(t) = r.get("summary").and_then(Value::as_str) {
                    self.s.title = Some(t.into());
                }
                return;
            }
            "user" | "assistant" | "system" => {}
            _ => return,
        }
        if r.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            return;
        }
        if let Some(c) = r.get("cwd").and_then(Value::as_str).filter(|c| !c.is_empty()) {
            if c != self.s.cwd {
                self.s.cwd = c.into();
            }
        }
        if let Some(b) = r.get("gitBranch").and_then(Value::as_str).filter(|b| !b.is_empty() && *b != "HEAD") {
            self.s.git_branch = Some(b.into());
        }
        let ts = crate::claude_hooks::parse_ts(&s(r, "timestamp"));
        if ts > 0 {
            if self.s.started_ms == 0 || ts < self.s.started_ms {
                self.s.started_ms = ts;
            }
            self.s.updated_ms = self.s.updated_ms.max(ts);
        }
        match ty {
            "system" => {
                // end of a turn ("turn_duration") without a final end_turn record (e.g. after an interrupt)
                if s(r, "subtype") == "turn_duration" && self.s.state == "working" {
                    self.set_state("done");
                }
            }
            "user" => self.user(r, ts),
            "assistant" => self.assistant(r, ts),
            _ => {}
        }
    }

    fn user(&mut self, r: &Value, ts: u64) {
        if r.get("isMeta").and_then(Value::as_bool) == Some(true) {
            return;
        }
        let content = r.get("message").and_then(|m| m.get("content"));
        let mut texts: Vec<String> = vec![];
        match content {
            Some(Value::String(t)) => texts.push(t.clone()),
            Some(Value::Array(a)) => {
                for b in a {
                    match b.get("type").and_then(Value::as_str) {
                        Some("tool_result") => {
                            let id = s(b, "tool_use_id");
                            let err = b.get("is_error").and_then(Value::as_bool) == Some(true);
                            let (name, target) = self.open_tools.remove(&id).unwrap_or_default();
                            let body = match b.get("content") {
                                Some(Value::String(t)) => t.clone(),
                                Some(Value::Array(x)) => x.iter().filter_map(|y| y.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"),
                                _ => String::new(),
                            };
                            let text = if err { one_line(&body, 160) } else { target.clone() };
                            self.push(ts, "result", (!name.is_empty()).then(|| name.clone()), text, Some(!err));
                            if self.s.tool.as_deref() == Some(name.as_str()) && self.s.target.as_deref().unwrap_or("") == target {
                                // the current tool finished; the next assistant record names the next one
                                self.s.tool = None;
                                self.s.target = None;
                            }
                            if self.s.state == "waiting" {
                                self.set_state("working");
                            }
                        }
                        Some("text") => texts.push(s(b, "text")),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        for t in texts {
            if t.trim_start().starts_with("[Request interrupted") {
                self.open_tools.clear();
                self.set_state("idle");
                self.push(ts, "interrupt", None, "Interrupted by user".into(), None);
            } else if is_real_prompt(&t) {
                self.open_tools.clear();
                self.set_state("working");
                self.push(ts, "prompt", None, one_line(&t, 200), None);
            }
        }
    }

    fn assistant(&mut self, r: &Value, ts: u64) {
        let msg = r.get("message");
        let blocks: Vec<&Value> = match msg.and_then(|m| m.get("content")) {
            Some(Value::Array(a)) => a.iter().collect(),
            _ => vec![],
        };
        let mut had_tool = false;
        for b in blocks {
            match b.get("type").and_then(Value::as_str) {
                Some("text") => {
                    let t = s(b, "text");
                    if !t.trim().is_empty() {
                        let line = one_line(&t, 200);
                        self.s.last_text = Some(line.clone());
                        self.push(ts, "text", None, line, None);
                    }
                }
                Some("tool_use") => {
                    had_tool = true;
                    let name = s(b, "name");
                    let input = b.get("input");
                    let target = tool_target(&name, input, &self.s.cwd);
                    if let Some(f) = changed_file(&name, input, &self.s.cwd) {
                        if !self.files.contains(&f) {
                            if self.files.len() >= MAX_FILES {
                                self.files.remove(0);
                            }
                            self.files.push(f);
                            self.s.files_count = self.files.len();
                        }
                    }
                    self.open_tools.insert(s(b, "id"), (name.clone(), target.clone()));
                    if self.open_tools.len() > 64 {
                        // results that never came (crash, interrupt): forget the oldest-looking ones
                        let k: Vec<String> = self.open_tools.keys().take(16).cloned().collect();
                        k.iter().for_each(|x| {
                            self.open_tools.remove(x);
                        });
                    }
                    self.push(ts, "tool", Some(name.clone()), target.clone(), None);
                    if name == "AskUserQuestion" || name == "ExitPlanMode" {
                        self.set_state("waiting");
                        self.s.waiting_for = Some(if name == "ExitPlanMode" { "Plan ready for approval".into() } else { target.clone() });
                    } else {
                        self.set_state("working");
                    }
                    self.s.tool = Some(name);
                    self.s.target = (!target.is_empty()).then_some(target);
                }
                _ => {}
            }
        }
        let sr = msg.and_then(|m| m.get("stop_reason")).and_then(Value::as_str).unwrap_or("");
        if !had_tool && (sr == "end_turn" || sr == "stop_sequence") {
            self.open_tools.clear();
            self.set_state("done");
        } else if !had_tool && self.s.state != "waiting" {
            self.set_state("working");
        }
    }

    pub fn detail(&self) -> Detail {
        Detail { summary: self.s.clone(), events: self.events.iter().cloned().collect(), files: self.files.clone() }
    }
}

// ------------------------------------------------------------------------------------------------ worktree mapping

/// Git worktree root of `cwd` (nearest ancestor holding a `.git` file or dir) and its checked-out branch. No processes:
/// `.git` (dir) / `gitdir:` (file) -> HEAD is read directly. Cached for 30 s per cwd.
pub fn worktree_of(cwd: &str) -> Option<(String, Option<String>)> {
    static C: OnceLock<Mutex<HashMap<String, (Instant, Option<(String, Option<String>)>)>>> = OnceLock::new();
    let c = C.get_or_init(Default::default);
    if let Some((at, v)) = c.lock().unwrap().get(cwd) {
        if at.elapsed() < Duration::from_secs(30) {
            return v.clone();
        }
    }
    let v = find_worktree(Path::new(cwd));
    let mut g = c.lock().unwrap();
    if g.len() > 512 {
        g.clear();
    }
    g.insert(cwd.to_string(), (Instant::now(), v.clone()));
    v
}

fn find_worktree(start: &Path) -> Option<(String, Option<String>)> {
    let mut d = Some(start);
    while let Some(p) = d {
        let git = p.join(".git");
        if let Ok(md) = std::fs::metadata(&git) {
            let gitdir = if md.is_dir() {
                git
            } else {
                let t = std::fs::read_to_string(&git).ok()?;
                let r = t.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim().to_string();
                let rp = PathBuf::from(&r);
                if rp.is_absolute() { rp } else { p.join(rp) }
            };
            let head = std::fs::read_to_string(gitdir.join("HEAD")).unwrap_or_default();
            let branch = head.trim().strip_prefix("ref: ").map(|r| r.trim_start_matches("refs/heads/").to_string());
            return Some((p.to_string_lossy().into_owned(), branch));
        }
        d = p.parent();
    }
    None
}

// ------------------------------------------------------------------------------------------------ global follower state

struct Follower {
    path: PathBuf,
    offset: u64,
    t: Tracker,
    touched: Instant,
    last_emit: Option<Instant>,
    emit_scheduled: bool,
}

fn followers() -> &'static Mutex<HashMap<String, Follower>> {
    static F: OnceLock<Mutex<HashMap<String, Follower>>> = OnceLock::new();
    F.get_or_init(Default::default)
}
fn subscribers() -> &'static Mutex<BTreeSet<String>> {
    static S: OnceLock<Mutex<BTreeSet<String>>> = OnceLock::new();
    S.get_or_init(Default::default)
}
pub fn active() -> bool {
    !subscribers().lock().unwrap().is_empty()
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Read what was appended since the last offset. Returns true when something changed.
fn advance(f: &mut Follower) -> bool {
    let Ok(mut file) = std::fs::File::open(&f.path) else { return false };
    let Ok(len) = file.metadata().map(|m| m.len()) else { return false };
    if len == f.offset {
        return false;
    }
    let mut drop_first = false;
    if len < f.offset || len - f.offset > MAX_STEP {
        // rewritten or a huge jump: start again from the tail (events of the skipped part are lost on purpose)
        let (host, id, path) = (f.t.s.host.clone(), f.t.s.session_id.clone(), f.t.s.file.clone());
        let keep = (f.t.s.title.clone(), f.t.s.started_ms, std::mem::take(&mut f.t.files));
        f.t = Tracker::new(&host, &id, &path);
        f.t.s.title = keep.0;
        f.t.s.started_ms = keep.1;
        f.t.files = keep.2;
        f.offset = len.saturating_sub(PRIME_BYTES);
        drop_first = f.offset > 0;
    }
    if file.seek(SeekFrom::Start(f.offset)).is_err() {
        return false;
    }
    let mut buf = Vec::with_capacity((len - f.offset) as usize);
    if (&mut file).take(len - f.offset).read_to_end(&mut buf).is_err() {
        return false;
    }
    f.offset += buf.len() as u64;
    f.touched = Instant::now();
    let changed = f.t.feed(&buf, drop_first);
    if changed {
        refresh_worktree(&mut f.t.s);
    }
    changed
}

fn refresh_worktree(s: &mut Summary) {
    if s.cwd.is_empty() {
        return;
    }
    match worktree_of(&s.cwd) {
        Some((root, br)) => {
            s.worktree = Some(root);
            s.worktree_branch = br;
        }
        None => {
            s.worktree = None;
            s.worktree_branch = None;
        }
    }
}

fn new_follower(path: &Path, id: &str) -> Follower {
    let file = path.to_string_lossy().into_owned();
    let mut t = Tracker::new("local", id, &file);
    // first sight: the transcript's birth time is the session start (the primed tail may begin mid-session)
    if let Ok(md) = std::fs::metadata(path) {
        if let Ok(c) = md.created().or_else(|_| md.modified()) {
            t.s.started_ms = c.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        }
    }
    Follower { path: path.to_path_buf(), offset: 0, t, touched: Instant::now(), last_emit: None, emit_scheduled: false }
}

/// Prime a follower from the file tail (offset = len - PRIME_BYTES).
fn prime(f: &mut Follower) -> bool {
    let len = std::fs::metadata(&f.path).map(|m| m.len()).unwrap_or(0);
    f.offset = len.saturating_sub(PRIME_BYTES);
    let drop_first = f.offset > 0;
    let Ok(mut file) = std::fs::File::open(&f.path) else { return false };
    if file.seek(SeekFrom::Start(f.offset)).is_err() {
        return false;
    }
    let mut buf = Vec::new();
    if (&mut file).take(len - f.offset).read_to_end(&mut buf).is_err() {
        return false;
    }
    f.offset += buf.len() as u64;
    f.t.feed(&buf, drop_first);
    refresh_worktree(&mut f.t.s);
    true
}

fn session_of(path: &Path) -> Option<String> {
    let root = crate::claude::projects_dir()?;
    if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
        return None;
    }
    let dir = path.parent()?;
    if dir.parent() != Some(root.as_path()) {
        return None; // sub-agent transcripts etc.
    }
    path.file_stem().and_then(|s| s.to_str()).map(String::from)
}

fn evict(map: &mut HashMap<String, Follower>) {
    map.retain(|_, f| f.touched.elapsed() < Duration::from_secs(EVICT_SECS));
    while map.len() > MAX_FOLLOWERS {
        let Some(k) = map.iter().min_by_key(|(_, f)| f.t.s.updated_ms).map(|(k, _)| k.clone()) else { break };
        map.remove(&k);
    }
}

/// Changed paths from the shared watcher (already debounced). Runs on the watcher's thread.
pub fn on_paths(app: &AppHandle, paths: &std::collections::HashSet<PathBuf>) {
    if !active() {
        return;
    }
    let mut out: Vec<String> = vec![];
    {
        let mut map = followers().lock().unwrap();
        for p in paths {
            let Some(id) = session_of(p) else { continue };
            let key = format!("local:{id}");
            let changed = match map.get_mut(&key) {
                Some(f) => advance(f),
                None => {
                    let mut f = new_follower(p, &id);
                    let ok = prime(&mut f);
                    map.insert(key.clone(), f);
                    ok
                }
            };
            if changed {
                out.push(key);
            }
        }
        evict(&mut map);
    }
    for k in out {
        emit(app, &k);
    }
}

/// Emit the compact summary of `key` to every subscribed window, at most once per MIN_EMIT_GAP (a later one is scheduled).
fn emit(app: &AppHandle, key: &str) {
    let payload = {
        let mut map = followers().lock().unwrap();
        let Some(f) = map.get_mut(key) else { return };
        if let Some(t) = f.last_emit {
            let gap = t.elapsed();
            if gap < MIN_EMIT_GAP {
                if !f.emit_scheduled {
                    f.emit_scheduled = true;
                    let (app, key, wait) = (app.clone(), key.to_string(), MIN_EMIT_GAP - gap);
                    std::thread::spawn(move || {
                        std::thread::sleep(wait);
                        if let Some(f) = followers().lock().unwrap().get_mut(&key) {
                            f.emit_scheduled = false;
                            f.last_emit = None;
                        }
                        emit(&app, &key);
                    });
                }
                return;
            }
        }
        f.last_emit = Some(Instant::now());
        f.t.s.clone()
    };
    let labels = subscribers().lock().unwrap().clone();
    crate::windows::emit_windows(app, labels.iter(), "ai://activity", payload);
}

/// Start following every top-level transcript written in the last ACTIVE_SECS (primed from the tail).
fn scan_recent() {
    let Some(root) = crate::claude::projects_dir() else { return };
    let Ok(dirs) = std::fs::read_dir(&root) else { return };
    let mut found: Vec<(PathBuf, String, SystemTime)> = vec![];
    for d in dirs.flatten() {
        let Ok(files) = std::fs::read_dir(d.path()) else { continue };
        for f in files.flatten() {
            let p = f.path();
            if p.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(m) = f.metadata().and_then(|m| m.modified()) else { continue };
            if m.elapsed().map(|e| e.as_secs() <= ACTIVE_SECS).unwrap_or(false) {
                let id = p.file_stem().unwrap().to_string_lossy().into_owned();
                found.push((p, id, m));
            }
        }
    }
    found.sort_by(|a, b| b.2.cmp(&a.2));
    found.truncate(MAX_FOLLOWERS);
    for (p, id, _) in found {
        let key = format!("local:{id}");
        if followers().lock().unwrap().contains_key(&key) {
            continue;
        }
        let mut f = new_follower(&p, &id);
        prime(&mut f);
        followers().lock().unwrap().insert(key, f);
    }
}

/// Hook events of Ace-launched local sessions: faster and more precise than the transcript for "needs input".
pub fn on_hook(app: &AppHandle, host: &str, event: &str, session_id: &str, transcript: &str, ntype: &str, message: &str) {
    if host != "local" || session_id.is_empty() || !active() {
        return;
    }
    let key = format!("local:{session_id}");
    let changed = {
        let mut map = followers().lock().unwrap();
        if !map.contains_key(&key) {
            let p = Path::new(transcript);
            if transcript.is_empty() || !p.is_file() {
                return;
            }
            let mut f = new_follower(p, session_id);
            prime(&mut f);
            map.insert(key.clone(), f);
        }
        let f = map.get_mut(&key).unwrap();
        advance(f);
        let before = f.t.s.clone();
        let ts = now_ms();
        match event {
            "UserPromptSubmit" => f.t.set_state("working"),
            "Stop" => f.t.set_state("done"),
            "Notification" if ntype != "idle_prompt" => {
                f.t.set_state("waiting");
                f.t.s.waiting_for = Some(if message.is_empty() { "Waiting for your input".into() } else { one_line(message, 160) });
                f.t.push(ts, "state", None, f.t.s.waiting_for.clone().unwrap_or_default(), None);
            }
            _ => {}
        }
        if f.t.s != before {
            f.t.s.updated_ms = f.t.s.updated_ms.max(ts);
            true
        } else {
            false
        }
    };
    if changed {
        emit(app, &key);
    }
}

// ------------------------------------------------------------------------------------------------ commands

/// A window wants live activity: subscribe it, make sure the shared watcher runs, and return every followed session.
#[tauri::command]
pub async fn ai_activity_start(app: AppHandle, window: WebviewWindow) -> Result<Vec<Summary>, String> {
    subscribers().lock().unwrap().insert(window.label().to_string());
    crate::claude::ensure_watcher(&app)?;
    tauri::async_runtime::spawn_blocking(|| {
        scan_recent();
        let mut v: Vec<Summary> = followers().lock().unwrap().values().map(|f| f.t.s.clone()).collect();
        v.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms));
        v
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ai_activity_stop(window: WebviewWindow) {
    subscribers().lock().unwrap().remove(window.label());
    crate::claude::maybe_drop_watcher();
}

/// Full snapshot (summary + newest events + files changed) of one session. For a session that is not followed yet (opened from
/// the list long after its last write) the transcript tail is read once and the session is followed from then on.
#[tauri::command]
pub async fn ai_activity_get(key: String, file: Option<String>) -> Result<Option<Detail>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut map = followers().lock().unwrap();
        if let Some(f) = map.get_mut(&key) {
            advance(f);
            return Ok(Some(f.t.detail()));
        }
        let Some(file) = file.filter(|f| !f.is_empty()) else { return Ok(None) };
        let (host, id) = key.split_once(':').unwrap_or(("local", key.as_str()));
        if host != "local" {
            return Ok(None);
        }
        let p = PathBuf::from(&file);
        if !p.is_file() {
            return Ok(None);
        }
        let mut f = new_follower(&p, id);
        prime(&mut f);
        let d = f.t.detail();
        map.insert(key, f);
        evict(&mut map);
        Ok(Some(d))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---- which window owns the terminal pane of a session (cross-window "Go to Terminal") ----
fn panes() -> &'static Mutex<HashMap<String, BTreeSet<String>>> {
    static P: OnceLock<Mutex<HashMap<String, BTreeSet<String>>>> = OnceLock::new();
    P.get_or_init(Default::default)
}

/// This window's Claude panes, as session keys (`host:sessionId`).
#[tauri::command]
pub fn ai_panes_set(window: WebviewWindow, keys: Vec<String>) {
    panes().lock().unwrap().insert(window.label().to_string(), keys.into_iter().collect());
}

/// Label of the window whose terminal runs `key`, if any.
pub fn owner_of(key: &str) -> Option<String> {
    panes().lock().unwrap().iter().find(|(_, k)| k.contains(key)).map(|(l, _)| l.clone())
}

/// Every session key that has a pane in some window (the UI shows "terminal" for them in every window).
#[tauri::command]
pub fn ai_pane_owners() -> HashMap<String, String> {
    let mut out = HashMap::new();
    for (l, ks) in panes().lock().unwrap().iter() {
        for k in ks {
            out.insert(k.clone(), l.clone());
        }
    }
    out
}

/// "Go to Terminal" for a session whose pane lives in ANOTHER window: focus that window and ask it (`ai://goto`) to show the pane.
/// Returns the owning label (None = no Ace terminal runs it).
#[tauri::command]
pub fn ai_goto(app: AppHandle, window: WebviewWindow, key: String) -> Option<String> {
    let owner = owner_of(&key)?;
    if owner != window.label() {
        crate::windows::win_focus(app.clone(), owner.clone());
    }
    crate::windows::emit_window(&app, &owner, "ai://goto", key);
    Some(owner)
}

pub fn release_window(label: &str) {
    subscribers().lock().unwrap().remove(label);
    panes().lock().unwrap().remove(label);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed_all(t: &mut Tracker, lines: &[&str]) {
        let mut s = String::new();
        for l in lines {
            s.push_str(l);
            s.push('\n');
        }
        t.feed(s.as_bytes(), false);
    }

    const PROMPT: &str = r#"{"type":"user","isSidechain":false,"message":{"role":"user","content":"Fix the failing test"},"uuid":"u1","timestamp":"2026-11-05T20:25:13.492Z","cwd":"/r/wt","gitBranch":"feat"}"#;
    const EDIT: &str = r#"{"type":"assistant","isSidechain":false,"message":{"role":"assistant","content":[{"type":"text","text":"Looking at it.\nmore"},{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"/r/wt/src/foo.ts","old_string":"a","new_string":"b"}}],"stop_reason":"tool_use"},"timestamp":"2026-11-05T20:25:15.000Z","cwd":"/r/wt"}"#;
    const EDIT_OK: &str = r#"{"type":"user","isSidechain":false,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]},"timestamp":"2026-11-05T20:25:16.000Z","cwd":"/r/wt"}"#;
    const BASH: &str = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"pnpm test\n--watch=false","description":"run"}}],"stop_reason":"tool_use"},"timestamp":"2026-11-05T20:25:17.000Z"}"#;
    const BASH_ERR: &str = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t2","is_error":true,"content":[{"type":"text","text":"Exit code 1\nFAIL foo"}]}]},"timestamp":"2026-11-05T20:25:20.000Z"}"#;
    const DONE: &str = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"All green now."}],"stop_reason":"end_turn"},"timestamp":"2026-11-05T20:25:30.000Z"}"#;

    #[test]
    fn full_turn() {
        let mut t = Tracker::new("local", "s1", "/x.jsonl");
        feed_all(&mut t, &[PROMPT]);
        assert_eq!(t.s.state, "working");
        assert_eq!(t.s.cwd, "/r/wt");
        assert_eq!(t.s.git_branch.as_deref(), Some("feat"));
        feed_all(&mut t, &[EDIT]);
        assert_eq!(t.s.tool.as_deref(), Some("Edit"));
        assert_eq!(t.s.target.as_deref(), Some("src/foo.ts"));
        assert_eq!(t.s.last_text.as_deref(), Some("Looking at it."));
        assert_eq!(t.files, vec!["/r/wt/src/foo.ts".to_string()]);
        feed_all(&mut t, &[EDIT_OK]);
        assert_eq!(t.s.tool, None, "finished tool cleared");
        feed_all(&mut t, &[BASH]);
        assert_eq!(t.s.target.as_deref(), Some("pnpm test"));
        feed_all(&mut t, &[BASH_ERR]);
        let last = t.events.back().unwrap();
        assert_eq!((last.kind.as_str(), last.ok, last.text.as_str(), last.tool.as_deref()), ("result", Some(false), "Exit code 1", Some("Bash")));
        feed_all(&mut t, &[DONE]);
        assert_eq!(t.s.state, "done");
        assert_eq!(t.s.tool, None);
        assert_eq!(t.s.last_text.as_deref(), Some("All green now."));
        let kinds: Vec<&str> = t.events.iter().map(|e| e.kind.as_str()).collect();
        assert_eq!(kinds, ["prompt", "text", "tool", "result", "tool", "result", "text"]);
        assert_eq!(t.s.updated_ms, parse("2026-11-05T20:25:30.000Z"));
    }

    fn parse(s: &str) -> u64 {
        crate::claude_hooks::parse_ts(s)
    }

    #[test]
    fn split_chunks_and_partial_lines() {
        let all = format!("{PROMPT}\n{EDIT}\n{EDIT_OK}\n{DONE}\n");
        // every split point gives the same result as one chunk
        let mut whole = Tracker::new("local", "s", "f");
        whole.feed(all.as_bytes(), false);
        for cut in [1, 17, PROMPT.len(), PROMPT.len() + 1, all.len() - 3] {
            let mut t = Tracker::new("local", "s", "f");
            t.feed(&all.as_bytes()[..cut], false);
            t.feed(&all.as_bytes()[cut..], false);
            assert_eq!(t.s, whole.s, "cut at {cut}");
            assert_eq!(t.events.len(), whole.events.len());
        }
        // an unfinished trailing line is not parsed yet
        let mut t = Tracker::new("local", "s", "f");
        t.feed(&all.as_bytes()[..PROMPT.len()], false);
        assert_eq!(t.s.state, "idle");
        t.feed(b"\n", false);
        assert_eq!(t.s.state, "working");
    }

    #[test]
    fn drop_first_partial_line_when_primed_mid_file() {
        let all = format!("{EDIT}\n{DONE}\n");
        let mut t = Tracker::new("local", "s", "f");
        t.feed(&all.as_bytes()[10..], true); // starts inside EDIT
        assert_eq!(t.s.state, "done");
        assert!(t.files.is_empty(), "the cut record is ignored");
    }

    #[test]
    fn questions_interrupts_sidechains_and_noise() {
        let mut t = Tracker::new("local", "s", "f");
        let ask = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"q","name":"AskUserQuestion","input":{"questions":[{"question":"Which DB?\nmore"}]}}]},"timestamp":"2026-11-05T20:25:30.000Z"}"#;
        feed_all(&mut t, &[PROMPT, ask]);
        assert_eq!(t.s.state, "waiting");
        assert_eq!(t.s.waiting_for.as_deref(), Some("Which DB?"));
        let ans = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"q","content":"Postgres"}]}}"#;
        feed_all(&mut t, &[ans]);
        assert_eq!(t.s.state, "working");
        let side = r#"{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"sub"}],"stop_reason":"end_turn"}}"#;
        let blob = r#"{"type":"api-request-blob","message":{"role":"assistant","content":[{"type":"text","text":"x"}],"stop_reason":"end_turn"}}"#;
        let meta = r#"{"type":"user","isMeta":true,"message":{"content":"<command-name>/clear</command-name>"}}"#;
        let n = t.events.len();
        feed_all(&mut t, &[side, blob, meta, "not json", ""]);
        assert_eq!(t.s.state, "working");
        assert_eq!(t.events.len(), n);
        let intr = r#"{"type":"user","message":{"content":[{"type":"text","text":"[Request interrupted by user]"}]}}"#;
        feed_all(&mut t, &[intr]);
        assert_eq!(t.s.state, "idle");
        assert_eq!(t.events.back().unwrap().kind, "interrupt");
        let title = r#"{"type":"ai-title","aiTitle":"Fix tests","sessionId":"s"}"#;
        feed_all(&mut t, &[title]);
        assert_eq!(t.s.title.as_deref(), Some("Fix tests"));
    }

    #[test]
    fn turn_duration_ends_turn_and_caps() {
        let mut t = Tracker::new("local", "s", "f");
        feed_all(&mut t, &[PROMPT, BASH]);
        feed_all(&mut t, &[r#"{"type":"system","subtype":"turn_duration","durationMs":5}"#]);
        assert_eq!(t.s.state, "done");
        for i in 0..(MAX_EVENTS + 20) {
            let l = format!(r#"{{"type":"assistant","message":{{"content":[{{"type":"tool_use","id":"w{i}","name":"Write","input":{{"file_path":"f{i}.txt"}}}}]}}}}"#);
            feed_all(&mut t, &[&l]);
        }
        assert_eq!(t.events.len(), MAX_EVENTS);
        assert_eq!(t.events.back().unwrap().seq, t.s.seq);
        assert_eq!(t.files.len(), MAX_EVENTS + 20);
        assert!(t.files[0].starts_with("/r/wt/"), "relative paths resolved against cwd");
    }

    #[test]
    fn overlong_line_is_skipped() {
        let mut t = Tracker::new("local", "s", "f");
        let big = vec![b'x'; MAX_LINE + 10];
        t.feed(b"{\"type\":\"user\",", false);
        t.feed(&big, false);
        t.feed(b"\n", false);
        feed_all(&mut t, &[PROMPT]);
        assert_eq!(t.s.state, "working");
        assert_eq!(t.events.len(), 1);
    }

    #[test]
    fn targets() {
        let cwd = "/r";
        let v: Value = serde_json::json!({"file_path": "/r/a/b.rs"});
        assert_eq!(tool_target("Read", Some(&v), cwd), "a/b.rs");
        let v: Value = serde_json::json!({"pattern": "fn main"});
        assert_eq!(tool_target("Grep", Some(&v), cwd), "fn main");
        let v: Value = serde_json::json!({"description": "Explore code", "prompt": "..."});
        assert_eq!(tool_target("Agent", Some(&v), cwd), "Explore code");
        let v: Value = serde_json::json!({"server": "x"});
        assert_eq!(tool_target("mcp__x__y", Some(&v), cwd), "x");
        assert_eq!(changed_file("NotebookEdit", Some(&serde_json::json!({"notebook_path": "n.ipynb"})), "/r").as_deref(), Some("/r/n.ipynb"));
        assert_eq!(changed_file("Read", Some(&serde_json::json!({"file_path": "/a"})), "/r"), None);
    }

    #[test]
    fn worktree_root_and_branch() {
        let d = std::env::temp_dir().join(format!("ace-act-{}", std::process::id()));
        let main = d.join("main");
        let wt = d.join("wt");
        std::fs::create_dir_all(main.join(".git/worktrees/wt")).unwrap();
        std::fs::create_dir_all(wt.join("sub/dir")).unwrap();
        std::fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(main.join(".git/worktrees/wt/HEAD"), "ref: refs/heads/feature/x\n").unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}\n", main.join(".git/worktrees/wt").display())).unwrap();
        let (root, br) = find_worktree(&wt.join("sub/dir")).unwrap();
        assert_eq!(root, wt.to_string_lossy());
        assert_eq!(br.as_deref(), Some("feature/x"));
        let (root, br) = find_worktree(&main).unwrap();
        assert_eq!(root, main.to_string_lossy());
        assert_eq!(br.as_deref(), Some("main"));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Real transcripts on this machine parse without panics and quickly (run with --ignored).
    #[test]
    #[ignore]
    fn live_transcripts() {
        let root = crate::claude::projects_dir().unwrap();
        let mut n = 0;
        let t0 = Instant::now();
        for d in std::fs::read_dir(root).unwrap().flatten() {
            for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
                if f.path().extension().and_then(|e| e.to_str()) != Some("jsonl") || n > 40 {
                    continue;
                }
                let mut fo = new_follower(&f.path(), "x");
                prime(&mut fo);
                n += 1;
                println!("{:8} {:30} {:?} {:?} files={}", fo.t.s.state, fo.t.s.title.clone().unwrap_or_default().chars().take(30).collect::<String>(), fo.t.s.tool, fo.t.s.target, fo.t.files.len());
            }
        }
        println!("{n} files in {:?}", t0.elapsed());
    }
}
