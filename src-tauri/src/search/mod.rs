//! Search & navigation: file index + fuzzy matching, symbols, Find in Files (streamed), replace.
mod fuzzy;
mod index;
mod symbols;
mod text;
#[cfg(test)]
mod bench;

use crate::Location;
use index::{FileResult, Index};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, WebviewWindow};
use text::{Batch, CancelMap, ReplaceResult, TextOpts};

fn cancels() -> &'static CancelMap {
    static C: OnceLock<CancelMap> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Local indexes are shared by every window showing the root; the fs watcher feeds them directly.
pub fn notify_changed(root: &str, paths: &[String]) {
    if let Some(ix) = index::existing_for_root(root) {
        for p in paths {
            ix.apply_change(p);
        }
    }
}

/// Windows (by label) that use each index; an index nobody uses any more is dropped.
fn users() -> &'static Mutex<HashMap<String, BTreeSet<String>>> {
    static U: OnceLock<Mutex<HashMap<String, BTreeSet<String>>>> = OnceLock::new();
    U.get_or_init(Default::default)
}
fn track(window: &str, root: &Location) {
    users().lock().unwrap().entry(index::key(root)).or_default().insert(window.to_string());
}
/// A window stopped showing `root`.
pub fn release_root(window: &str, root: &Location) {
    let k = index::key(root);
    let mut u = users().lock().unwrap();
    if let Some(set) = u.get_mut(&k) {
        set.remove(window);
        if set.is_empty() {
            u.remove(&k);
            index::drop_index(root);
        }
    }
}
/// A window closed: leave all indexes it used and cancel the searches it started.
pub fn release_window(window: &str) {
    let ids: Vec<u64> = owners().lock().unwrap().iter().filter(|(_, w)| *w == window).map(|(i, _)| *i).collect();
    for id in ids {
        search_cancel(id as f64);
    }
    let mut u = users().lock().unwrap();
    let mut dead = vec![];
    for (k, set) in u.iter_mut() {
        if set.remove(window) && set.is_empty() {
            dead.push(k.clone());
        }
    }
    for k in dead {
        u.remove(&k);
        index::drop_key(&k);
    }
}
fn owners() -> &'static Mutex<HashMap<u64, String>> {
    static O: OnceLock<Mutex<HashMap<u64, String>>> = OnceLock::new();
    O.get_or_init(Default::default)
}

fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> impl std::future::Future<Output = Result<T, String>> {
    async move { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string()) }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexInfo {
    pub count: usize,
    pub elapsed_ms: f64,
}

/// Build (or fetch) the file index for a project root. Cheap when already built.
#[tauri::command]
pub async fn search_index(window: WebviewWindow, root: Location, rebuild: Option<bool>) -> Result<IndexInfo, String> {
    track(window.label(), &root);
    blocking(move || {
        let t = std::time::Instant::now();
        if rebuild.unwrap_or(false) {
            index::drop_index(&root);
        }
        let ix = index::get(&root)?;
        // warm the symbol cache off the request path so the first Classes/Symbols query doesn't read every file
        if !ix.sym_warming.swap(true, Ordering::SeqCst) {
            let w = ix.clone();
            std::thread::spawn(move || symbols::warm(&w));
        }
        Ok::<_, String>(IndexInfo { count: ix.count(), elapsed_ms: t.elapsed().as_secs_f64() * 1000.0 })
    })
    .await?
}

/// Fuzzy file search. `recent` = absolute paths of recently opened files (most recent first).
#[tauri::command]
pub async fn search_files(window: WebviewWindow, root: Location, query: String, limit: Option<usize>, recent: Option<Vec<String>>) -> Result<FileResult, String> {
    track(window.label(), &root);
    blocking(move || {
        let ix = index::get(&root)?;
        Ok::<_, String>(index::query_files(&ix, &query, limit.unwrap_or(60), &recent.unwrap_or_default()))
    })
    .await?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolResult {
    pub hits: Vec<symbols::SymHit>,
    pub elapsed_ms: f64,
}

/// kind: "all" | "classes"
#[tauri::command]
pub async fn search_symbols(window: WebviewWindow, root: Location, query: String, kind: Option<String>, limit: Option<usize>) -> Result<SymbolResult, String> {
    track(window.label(), &root);
    blocking(move || {
        let ix: Arc<Index> = index::get(&root)?;
        let (hits, elapsed_ms) = symbols::query(&ix, &query, kind.as_deref() == Some("classes"), limit.unwrap_or(60))?;
        Ok::<_, String>(SymbolResult { hits, elapsed_ms })
    })
    .await?
}

/// Start a streamed text search. Results arrive on `search://results/<id>` as `Batch` payloads;
/// the last one has `done: true`. Cancel with `search_cancel(id)`.
#[tauri::command]
pub fn search_text(app: AppHandle, window: WebviewWindow, id: f64, root: Location, opts: TextOpts) {
    let label = window.label().to_string();
    owners().lock().unwrap().insert(id as u64, label.clone());
    let cancel = Arc::new(AtomicBool::new(false));
    let slot = Arc::new(Mutex::new(None));
    cancels().lock().unwrap().insert(id as u64, (cancel.clone(), slot.clone()));
    tauri::async_runtime::spawn_blocking(move || {
        let ev = format!("search://results/{}", id as u64);
        let emit = |b: Batch| {
            crate::windows::emit_window(&app, &label, &ev, b);
        };
        if root.is_local() {
            text::search_local(&root.path, &opts, id, &cancel, &emit);
        } else {
            text::search_remote(&root, &opts, id, &cancel, &slot, &emit);
        }
        cancels().lock().unwrap().remove(&(id as u64));
        owners().lock().unwrap().remove(&(id as u64));
    });
}

#[tauri::command]
pub fn search_cancel(id: f64) {
    if let Some((flag, slot)) = cancels().lock().unwrap().remove(&(id as u64)) {
        flag.store(true, Ordering::SeqCst);
        if let Some(pid) = slot.lock().unwrap().take() {
            crate::procs::kill(pid);
        }
    }
}

/// Replace in the given absolute files (local roots only).
#[tauri::command]
pub async fn search_replace(root: Location, opts: TextOpts, replacement: String, files: Vec<String>) -> Result<ReplaceResult, String> {
    if !root.is_local() {
        return Err("Replace in Files is only supported for local roots".into());
    }
    blocking(move || text::replace_local(&opts, &replacement, &files)).await?
}
