import { Fragment, lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import Editor from "@monaco-editor/react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { keymapReady, monaco } from "./monacoSetup";
import "./editor.css";
import {
  activateTab, closeAllTabs, closeOthers, closeTab, closeTabsToRight, consumeReveal, editorStore, installModelBridge,
  reloadIfChanged, setActiveGroup, setCursor, setDirtyFromText, splitActive, togglePin, type LayoutNode,
} from "./store";
import { FindBar } from "./FindBar";
import { findStore } from "./find";
import { toggleHideAllWindows } from "./hideAll";
import { getEditor, registerEditor, setActiveEditorGroup, setViewerInFront, unregisterEditor } from "./editorRegistry";
import { useStore, useStoreSel } from "../lib/store";
import { softSwap } from "../lib/motion";
import { fs, locKey } from "../lib/ipc";
import { showContextMenu } from "../components/shell/contextMenu";
import { CloseIcon, DiffIcon, FileIcon, PinIcon } from "../components/shell/icons";
import { keysFor } from "../actions/keymap";
import { formatKeystroke } from "../actions/keystroke";
import { ViewerHost, DualPreview } from "./viewers/ViewerHost";
import { emitText, installTextGetter } from "./viewers/textBus";
import { useDocText } from "./viewers/textBus";
import { setPrefs, usePrefs } from "./viewers/io";
import { controllerFor } from "./viewers/controllers";
import { PROVIDERS, type DualMode } from "./viewers/registry";
import "./viewers/viewers.css";
import "./viewers/actions";
import { useProfile } from "../components/profiles/profile";

const DiffView = lazy(() => import("../components/git/DiffPopup").then((m) => ({ default: m.DiffView })));

const modelUri = (key: string) => {
  const i = key.indexOf(":");
  const host = key.slice(0, i);
  const path = key.slice(i + 1);
  return host === "local" ? monaco.Uri.file(path) : monaco.Uri.from({ scheme: "ssh", authority: host, path });
};
const uriString = (key: string) => modelUri(key).toString();

installModelBridge({
  getText: (key) => monaco.editor.getModel(modelUri(key))?.getValue(),
  setText: (key, text) => monaco.editor.getModel(modelUri(key))?.setValue(text),
  dispose: (key) => monaco.editor.getModel(modelUri(key))?.dispose(),
});

setViewerInFront(() => { const s = editorStore.get(); return !!s.docs[s.groups[s.activeGroup]?.active ?? ""]?.viewer; });

// rendered views (Markdown preview, CSV table, SVG) follow the live Monaco text
const keyOfUri = (u: { scheme: string; authority: string; path: string }) => (u.scheme === "file" ? `local:${u.path}` : `${u.authority}:${u.path}`);
installTextGetter((key) => monaco.editor.getModel(modelUri(key))?.getValue());
monaco.editor.onDidCreateModel((m) => { const key = keyOfUri(m.uri); m.onDidChangeContent(() => emitText(key)); });

// ---- background model eviction ----
/** Models kept alive besides the visible ones: this many most-recently-used tabs. */
const LIVE_MRU = 3;
/**
 * Dispose the Monaco model (piece tree, token cache, worker mirror, LSP document) of clean background tabs beyond the
 * `LIVE_MRU` most recent. The tab, its text (`Doc.initial`/`saved`) and its view state (kept per path by
 * @monaco-editor/react) survive; activating the tab recreates the model from the text. Models that were ever edited
 * (`getVersionId() > 1`, i.e. they carry undo history) or are dirty are kept, so undo is never lost.
 */
export function evictBackgroundModels() {
  const { docs, groups, recent } = editorStore.get();
  const live = new Set(recent.slice(0, LIVE_MRU));
  for (const g of Object.values(groups)) if (g.active) live.add(g.active);
  let n = 0;
  for (const d of Object.values(docs)) {
    if (d.kind === "diff" || d.error || d.dirty || live.has(d.key)) continue;
    const m = monaco.editor.getModel(modelUri(d.key));
    if (!m || m.isAttachedToEditor() || m.getVersionId() > 1) continue;
    m.dispose();
    n++;
  }
  return n;
}
let evictTimer: number | undefined;
let lastRecent: string[] | undefined;
editorStore.subscribe(() => {
  const r = editorStore.get().recent;
  if (r === lastRecent) return;
  lastRecent = r;
  clearTimeout(evictTimer);
  evictTimer = window.setTimeout(evictBackgroundModels, 1500);
});

/** IntelliJ default editor settings (JetBrains Mono 13, ligatures off, no wrapping/whitespace, blinking 2px caret). */
const EDITOR_OPTIONS: editor.IStandaloneEditorConstructionOptions = {
  fontFamily: '"JetBrains Mono", Menlo, monospace',
  fontSize: 13,
  lineHeight: 20,
  fontLigatures: false,
  letterSpacing: 0,
  minimap: { enabled: false },
  automaticLayout: true,
  scrollBeyondLastLine: true,
  renderLineHighlight: "line",
  renderWhitespace: "none",
  renderControlCharacters: false,
  wordWrap: "off",
  smoothScrolling: false,
  cursorSmoothCaretAnimation: "off",
  cursorBlinking: "blink",
  cursorStyle: "line",
  cursorWidth: 2,
  multiCursorModifier: "alt",
  padding: { top: 4 },
  guides: { indentation: true, highlightActiveIndentation: true, bracketPairs: false },
  bracketPairColorization: { enabled: false },
  occurrencesHighlight: "singleFile",
  matchBrackets: "always",
  folding: true,
  showFoldingControls: "mouseover",
  stickyScroll: { enabled: true },
  hover: { delay: 500 },
  contextmenu: true,
  accessibilitySupport: "off",
  "semanticHighlighting.enabled": true,
};

/** Put the caret where `reveal` asks once the right model is mounted in this group's editor. */
function applyReveal(groupId: string, ed: editor.IStandaloneCodeEditor | undefined) {
  const st = editorStore.get();
  const r = st.reveal;
  if (!r || !ed || st.activeGroup !== groupId) return;
  const model = ed.getModel();
  if (!model || model.uri.toString() !== uriString(r.key)) return;
  const line = Math.min(Math.max(1, r.line), model.getLineCount());
  const col = Math.min(Math.max(1, r.col), model.getLineMaxColumn(line));
  const start = { lineNumber: line, column: col };
  if (r.select) {
    const end = typeof r.select === "number"
      ? model.getPositionAt(model.getOffsetAt(start) + r.select)
      : { lineNumber: Math.min(r.select.endLine, model.getLineCount()), column: r.select.endCol };
    ed.setSelection({ startLineNumber: line, startColumn: col, endLineNumber: end.lineNumber, endColumn: end.column });
  } else ed.setPosition(start);
  ed.revealPositionInCenterIfOutsideViewport(start);
  ed.focus();
  consumeReveal(r.nonce);
}

function EditorGroupView({ id }: { id: string }) {
  // not useStore(editorStore): that would re-render every group (tabs + editor host) on each caret move
  const { groups, docs, activeGroup, reveal } = useStoreSel(editorStore, (s) => ({ groups: s.groups, docs: s.docs, activeGroup: s.activeGroup, reveal: s.reveal }));
  const { open: findOpen } = useStore(findStore);
  const g = groups[id];
  const edRef = useRef<editor.IStandaloneCodeEditor>();
  const tabsRef = useRef<HTMLDivElement>(null);
  const lastText = useRef<string | null>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const prevKey = useRef<string | null>(null);
  const [keysReady, setKeysReady] = useState(false);
  useEffect(() => { keymapReady.then(() => setKeysReady(true)); }, []);
  useEffect(() => () => { unregisterEditor(id); }, [id]);
  const doApply = useCallback(() => applyReveal(id, edRef.current), [id]);
  const activeKey = g?.active ?? null;
  // a reveal request can arrive before or after the model is mounted: try on every relevant change + on model switch
  useEffect(doApply, [doApply, reveal?.nonce, activeKey, keysReady]);
  // a short cross-fade when the group switches files (not on first mount / first file)
  useEffect(() => {
    if (prevKey.current && activeKey && prevKey.current !== activeKey) softSwap(bodyRef.current);
    prevKey.current = activeKey;
  }, [activeKey]);
  useEffect(() => {
    tabsRef.current?.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeKey, g?.tabs.length]);
  const doc = g?.active ? docs[g.active] : undefined;
  const dualPrefs = usePrefs(doc?.key ?? "");
  // == animstudio hook (docs/PROFILES.md): Asset Dev opens geo/animation/bbmodel straight in the Studio and hides the Editor|Studio toggle
  const assetStudio = useProfile() === "asset" && (doc?.dual === "animstudio" || doc?.dual === "pack");
  useEffect(() => { if (doc?.viewer && activeGroup === id) viewerRef.current?.focus({ preventScroll: true }); }, [doc?.key, doc?.viewer]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!g) return null;
  const isActiveGroup = activeGroup === id;
  const isViewer = !!doc?.viewer;
  const prefsMode = assetStudio ? "preview" : dualPrefs.mode;
  if (doc && !doc.viewer && doc.kind !== "diff" && !doc.error) lastText.current = doc.key;
  // Monaco keeps showing the last text doc (hidden) while a viewer tab is in front, so caret/scroll state survives
  const edDoc = isViewer ? (lastText.current && docs[lastText.current] && !docs[lastText.current].viewer ? docs[lastText.current] : undefined) : doc;
  const diffTabs = g.tabs.filter((k) => docs[k]?.kind === "diff");

  const tabMenu = (e: React.MouseEvent, key: string) => {
    const d = docs[key];
    const only = g.tabs.length < 2;
    const idx = g.tabs.indexOf(key);
    showContextMenu(e.clientX, e.clientY, [
      { label: "Close", shortcut: "⌘W", run: () => closeTab(id, key, { force: true }) },
      { label: "Close Others", disabled: only, run: () => closeOthers(id, key) },
      { label: "Close All", run: () => closeAllTabs(id) },
      { label: "Close Tabs to the Right", disabled: idx === g.tabs.length - 1, run: () => closeTabsToRight(id, key) },
      { separator: true, label: "" },
      { label: d?.pinned ? "Unpin Tab" : "Pin Tab", run: () => togglePin(key) },
      { separator: true, label: "" },
      { label: "Split Right", run: () => { activateTab(id, key); splitActive("right"); } },
      { label: "Split Down", run: () => { activateTab(id, key); splitActive("down"); } },
      { separator: true, label: "" },
      { label: "Copy Path", disabled: d?.kind === "diff", run: () => void navigator.clipboard?.writeText(d?.loc.path ?? "") },
    ]);
  };

  return (
    <div className={"editor-group" + (isActiveGroup ? " active" : "")} onMouseDown={() => { setActiveGroup(id); setActiveEditorGroup(id); }}>
      {g.tabs.length > 0 && (
        <div className="tabs" ref={tabsRef}>
          {g.tabs.map((key) => {
            const d = docs[key];
            if (!d) return null;
            return (
              <div
                key={key}
                className={"tab" + (g.active === key ? " active" : "") + (d.pinned ? " pinned" : "") + (d.kind === "diff" ? " diff" : "")}
                title={d.kind === "diff" ? d.diff?.title : d.loc.path}
                onMouseDown={(e) => {
                  if (e.button === 1) { e.preventDefault(); closeTab(id, key); }
                  else if (e.button === 0) activateTab(id, key);
                }}
                onDoubleClick={toggleHideAllWindows}
                onContextMenu={(e) => tabMenu(e, key)}
              >
                <span className="tab-icon">{d.kind === "diff" ? <DiffIcon /> : <FileIcon />}</span>
                <span className="tab-name">{d.name}</span>
                {d.pinned ? (
                  <span className="pin-ico" title="Pinned (click to unpin)" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); togglePin(key); }}><PinIcon /></span>
                ) : (
                  <span
                    className={"tab-close" + (d.dirty ? " dirty" : "")}
                    onMouseDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (e.altKey) closeOthers(id, key); // ⌥-click close = Close Others
                      else closeTab(id, key);
                    }}
                  >
                    {d.dirty ? <span className="dirty-dot" /> : null}
                    <span className="x"><CloseIcon /></span>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {isActiveGroup && findOpen && doc?.kind !== "diff" && <FindBar groupId={id} />}
      <div className="editor-body" ref={bodyRef}>
        {diffTabs.map((key) => (
          <div key={key} style={{ position: "absolute", inset: 0, display: g.active === key ? "block" : "none" }}>
            <Suspense fallback={null}><DiffView spec={docs[key].diff!} tabKey={key} groupId={id} /></Suspense>
          </div>
        ))}
        {doc?.kind === "diff" ? null : doc?.error ? (
          <div className="editor-empty">{doc.error}</div>
        ) : edDoc && keysReady ? (
          <div className="ed-wrap" style={isViewer ? { display: "none" } : undefined}>
            {!isViewer && doc?.dual && !assetStudio && <DualBar doc={doc} />}
            <div className="ed-split">
              <div className={"ed-pane ed-code" + (!isViewer && doc?.dual && dualMode(doc, prefsMode) === "preview" ? " hidden" : "")}>
                <Editor
                  key={id}
                  path={uriString(edDoc.key)}
                  defaultValue={edDoc.initial}
                  language={edDoc.language}
                  theme="nord"
                  keepCurrentModel
                  loading={null}
                  onChange={(v) => setDirtyFromText(edDoc.key, v ?? "")}
                  onMount={(ed) => {
                    edRef.current = ed;
                    registerEditor(id, ed);
                    ed.onDidFocusEditorText(() => { setActiveGroup(id); setActiveEditorGroup(id); const p = ed.getPosition(); if (p) setCursor(p.lineNumber, p.column); });
                    ed.onDidChangeCursorPosition((e) => editorStore.get().activeGroup === id && setCursor(e.position.lineNumber, e.position.column));
                    ed.onDidChangeModel(() => applyReveal(id, ed));
                    ed.onDidDispose(() => { if (getEditor(id) === ed) unregisterEditor(id); });
                    setActiveEditorGroup(editorStore.get().activeGroup);
                    if (editorStore.get().activeGroup === id && !editorStore.get().reveal && !editorStore.get().docs[editorStore.get().groups[id]?.active ?? ""]?.viewer) ed.focus();
                    applyReveal(id, ed);
                  }}
                  options={EDITOR_OPTIONS}
                />
              </div>
              {!isViewer && doc?.dual && dualMode(doc, prefsMode) !== "editor" && (
                <div className="ed-pane ed-prev"><DualPreviewHost doc={doc} groupId={id} mode={dualMode(doc, prefsMode)} /></div>
              )}
            </div>
          </div>
        ) : !doc ? (
          <EmptyState />
        ) : null}
        {isViewer && doc && (
          <div
            className="viewer-host" ref={viewerRef} tabIndex={-1}
            onKeyDown={(e) => {
              if ((e.target as HTMLElement).closest("button,input,select,textarea")) return;
              const c = controllerFor(id);
              if (e.key === " " && c?.playPause) { e.preventDefault(); c.playPause(); }
              else if (e.key.toLowerCase() === "f" && !e.metaKey && !e.ctrlKey && c?.frameAll) { e.preventDefault(); c.frameAll(); }
            }}
          >
            <ViewerHost doc={doc} groupId={id} />
          </div>
        )}
      </div>
    </div>
  );
}

function dualMode(doc: { dual?: string; name: string }, m: DualMode | undefined): DualMode {
  return m ?? PROVIDERS.find((p) => p.id === doc.dual)?.defaultMode ?? "split";
}

/** IntelliJ-style Editor | Editor and Preview | Preview switch for text docs with a rendered view. */
function DualBar({ doc }: { doc: { key: string; dual?: string; name: string } }) {
  const prefs = usePrefs(doc.key);
  const mode = dualMode(doc, prefs.mode);
  const label = PROVIDERS.find((p) => p.id === doc.dual)?.previewLabel ?? "Preview";
  const B = (m: DualMode, text: string, tip: string) => (
    <button className={mode === m ? "on" : ""} title={tip} onClick={() => setPrefs(doc.key, { mode: m })} data-mode={m}>{text}</button>
  );
  return (
    <div className="dual-bar" data-testid="dual-bar">
      <span className="grow" />
      <div className="seg">{B("editor", "Editor", "Show editor only")}{B("split", "Editor and " + label, "Show editor and preview")}{B("preview", label, "Show preview only")}</div>
    </div>
  );
}

function DualPreviewHost({ doc, groupId, mode }: { doc: import("./store").Doc; groupId: string; mode: DualMode }) {
  const text = useDocText(doc.key);
  return <DualPreview doc={doc} groupId={groupId} text={text} sync={mode === "split" && doc.dual === "markdown"} />;
}

function EmptyState() {
  const rows: [string, string][] = [
    ["Search Everywhere", "SearchEverywhere"],
    ["Go to File", "GotoFile"],
    ["Recent Files", "RecentFiles"],
    ["Find in Files", "FindInPath"],
    ["Find Action", "GotoAction"],
  ];
  return (
    <div className="editor-empty">
      <table>
        <tbody>
          {rows.map(([t, id]) => (
            <tr key={id}>
              <td className="lbl">{t}</td>
              <td className="key">{keysFor(id)[0] ? formatKeystroke(keysFor(id)[0]) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Node({ n }: { n: LayoutNode }) {
  if (n.type === "group") return <EditorGroupView id={n.id} />;
  return (
    <PanelGroup direction={n.dir === "row" ? "horizontal" : "vertical"}>
      {n.children.map((c, i) => {
        const id = c.type === "group" ? c.id : `s${i}`;
        return (
          <Fragment key={id}>
            {i > 0 && <PanelResizeHandle className={"resize " + (n.dir === "row" ? "v" : "h")} />}
            <Panel id={id} order={i} minSize={10}>
              <Node n={c} />
            </Panel>
          </Fragment>
        );
      })}
    </PanelGroup>
  );
}

export default function EditorArea() {
  const layout = useStoreSel(editorStore, (s) => s.layout);

  // Reload clean open docs on external change.
  useEffect(() => {
    let un: (() => void) | undefined;
    fs.onChanged((e) => {
      const docs = editorStore.get().docs;
      for (const p of e.paths) {
        const key = locKey({ host: "local", path: p });
        if (docs[key]) reloadIfChanged(key);
      }
    }).then((u) => (un = u));
    return () => un?.();
  }, []);

  return <Node n={layout} />;
}
