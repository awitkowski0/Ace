/**
 * Activity pane of the AI Sessions view: what one Claude session is doing (status, current tool, worktree, live timeline, files it
 * changed) and how to get to it (its terminal in whichever window runs it, its worktree, resume). Data: activity.ts (global, Rust).
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { basename, fs, joinPath, locKey, type Location } from "../../lib/ipc";
import { useStoreSel } from "../../lib/store";
import { openProjectFlow } from "../../lib/project";
import { editorStore, openFile, reloadIfChanged } from "../../editor/store";
import { showContextMenu } from "../shell/contextMenu";
import { BranchIcon, CloseIcon, FolderIcon } from "../shell/icons";
import { git } from "../git/api";
import { openDiff } from "../git/diff";
import { launch, relTime, type SessionInfo } from "./api";
import { paneForSession, skey } from "./ai";
import { focusSessionTerminal } from "./flip";
import { activityApi, liveState, paneOwners, toolLine, useActivity, type ActDetail, type ActEvent, type ActState, type ActSummary } from "./activity";

export function StatusPill({ state, title }: { state: ActState; title?: string }) {
  const label = state === "working" ? "Working" : state === "waiting" ? "Needs input" : state === "done" ? "Done" : "Idle";
  return (
    <span className={"ai-pill " + state} data-state={state} title={title}>
      {state === "working" && <span className="ai-spin" aria-hidden />}
      {label}
    </span>
  );
}

/** Focus the Ace terminal running the session, in this window or another one. False = no Ace terminal runs it. */
export async function goToTerminal(host: string, sessionId: string): Promise<boolean> {
  if (focusSessionTerminal(host, sessionId)) return true;
  return !!(await activityApi.goto(skey(host, sessionId)).catch(() => null));
}

/** Minimal SessionInfo for launch.* when the session is not in the (possibly stale) listing yet. */
export const sessionFromActivity = (a: ActSummary): SessionInfo => ({
  id: a.sessionId, host: a.host, file: a.file, cwd: a.cwd, title: a.title ?? "(new session)", messages: 0, approx: false,
  modified: a.updatedMs, size: 0, branch: a.gitBranch,
});

/** HEAD vs working tree of `file` in its worktree; outside a worktree the file itself opens. */
export function openChangedFile(host: string, file: string, worktree: string | null, diff = true) {
  const loc: Location = { host, path: file };
  if (!diff || !worktree || !file.startsWith(worktree.replace(/\/$/, "") + "/")) return void openFile(loc);
  const rel = file.slice(worktree.replace(/\/$/, "").length + 1);
  const root: Location = { host, path: worktree };
  openDiff({
    title: `${rel} (${basename(worktree)})`,
    name: basename(file),
    leftLabel: "HEAD",
    rightLabel: "Working tree",
    left: async () => (await git.show(root, "HEAD", rel).catch(() => null)) ?? "",
    right: () => fs.readFile(loc).catch(() => ""),
    openLoc: loc,
  });
}

/** Tools whose target is a file path (relative to the session cwd, or absolute). */
const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "Read", "NotebookEdit", "NotebookRead"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const trimSlash = (p: string) => p.replace(/\/$/, "");
/** Absolute path of a file tool's target, null for other tools. */
export function toolFile(tool: string | null | undefined, target: string | null | undefined, cwd: string): string | null {
  if (!tool || !target || !FILE_TOOLS.has(tool)) return null;
  return target.startsWith("/") || !cwd ? target : joinPath(trimSlash(cwd), target);
}

/** Open the file the AI is working on, caret on its first changed line vs HEAD when it is in a git worktree. */
export async function goToAiFile(host: string, file: string, worktree: string | null) {
  const loc: Location = { host, path: file };
  let line: number | null = null;
  const wt = worktree && trimSlash(worktree);
  if (wt && file.startsWith(wt + "/")) {
    const ch = await git.lineChanges({ host, path: wt }, file.slice(wt.length + 1)).catch(() => []);
    if (ch.length) line = Math.max(1, ch[0].start);
  }
  await openFile(loc, line ? { line, col: 1 } : undefined);
}

const hhmmss = (ms: number) => (ms ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");

function EventRow({ e, cwd, onOpen }: { e: ActEvent; cwd: string; onOpen: (file: string) => void }) {
  let cls = e.kind as string, body: string, tag: string;
  switch (e.kind) {
    case "prompt": tag = "You"; body = e.text; break;
    case "text": tag = "Claude"; body = e.text; break;
    case "tool": tag = e.tool ?? "Tool"; body = e.text; break;
    case "result":
      tag = e.ok === false ? "✗" : "✓";
      body = e.ok === false ? `${e.tool ?? "Tool"} failed${e.text ? `: ${e.text}` : ""}` : toolLine(e.tool, e.text) || "done";
      cls += e.ok === false ? " err" : " ok";
      break;
    case "interrupt": tag = "■"; body = e.text; break;
    default: tag = "!"; body = e.text;
  }
  // tool rows and their results carry the file target: clickable
  const file = e.kind === "tool" || (e.kind === "result" && e.ok !== false) ? toolFile(e.tool, e.text, cwd) : null;
  if (file) cls += " file";
  return (
    <div className={"ai-ev " + cls} data-kind={e.kind} title={`${hhmmss(e.tsMs)}  ${body}${file ? "\nClick to open" : ""}`}
      onClick={file ? () => onOpen(file) : undefined}>
      <span className="ts">{hhmmss(e.tsMs)}</span>
      <span className="tag">{tag}</span>
      <span className="body">{body}</span>
    </div>
  );
}

export function ActivityView({ sessionKey, session, onClose }: { sessionKey: string; session?: SessionInfo; onClose: () => void }) {
  const a = useActivity(sessionKey);
  const owner = useStoreSel(paneOwners, (s) => s.map[sessionKey]);
  const [d, setD] = useState<ActDetail | null>(null);
  const [loaded, setLoaded] = useState(false);
  const tl = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [, tick] = useState(0);

  // full snapshot on open and whenever the session's event list moves (Rust throttles updates to <= 4/s)
  useEffect(() => {
    let dead = false;
    activityApi.get(sessionKey, session?.file).then((x) => { if (!dead) { setD(x); setLoaded(true); } }).catch(() => !dead && setLoaded(true));
    return () => { dead = true; };
  }, [sessionKey, a?.seq, a?.state, a?.updatedMs]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { stick.current = true; setD(null); setLoaded(false); }, [sessionKey]);
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  // auto-scroll the timeline unless the user scrolled up
  useLayoutEffect(() => { const el = tl.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [d?.events.length, d?.summary.seq]);

  const s = a ?? d?.summary;
  const host = s?.host ?? session?.host ?? "local";
  const sessionId = s?.sessionId ?? session?.id ?? sessionKey.slice(sessionKey.indexOf(":") + 1);
  const state = liveState(s);
  const title = s?.title ?? session?.title ?? sessionId;
  const hasTerm = !!owner || !!paneForSession(host, sessionId);
  const worktree = s?.worktree ?? null;
  const branch = s?.worktreeBranch ?? s?.gitBranch ?? session?.branch ?? null;
  const now = toolLine(s?.tool, s?.target);
  const info = sessionFromActivity(s ?? { key: sessionKey, host, sessionId, file: session?.file ?? "", cwd: session?.cwd ?? "", title, state: "idle", waitingFor: null, tool: null, target: null, lastText: null, startedMs: 0, updatedMs: session?.modified ?? 0, gitBranch: session?.branch ?? null, worktree: null, worktreeBranch: null, filesCount: 0, seq: 0 });
  const cwd = s?.cwd ?? session?.cwd ?? "";
  const nowFile = state === "working" ? toolFile(s?.tool, s?.target, cwd) : null;
  const [follow, setFollow] = useState(false);
  const [gitFiles, setGitFiles] = useState<string[]>([]);
  // what the session touched (transcript) + what is changed in its worktree right now (git), so the list is never empty
  // just because Ace started watching mid-session
  const files = [...new Set([...(d?.files ?? []), ...gitFiles])];
  const open = (f: string) => void goToAiFile(host, f, worktree);

  // worktree changes vs HEAD, refreshed (debounced) as the session moves
  useEffect(() => {
    if (!worktree || host !== "local") { setGitFiles([]); return; }
    let dead = false;
    const t = window.setTimeout(() => {
      git.status({ host, path: worktree }).then((st) => {
        if (!dead) setGitFiles(st.changes.filter((c) => c.kind !== "deleted").map((c) => joinPath(trimSlash(worktree), c.path)));
      }).catch(() => {});
    }, 600);
    return () => { dead = true; clearTimeout(t); };
  }, [worktree, host, a?.seq]);

  // files outside this window's project are not fs-watched: refresh open tabs of the session's files as it edits them
  useEffect(() => {
    const docs = editorStore.get().docs;
    for (const f of files) { const k = locKey({ host, path: f }); if (docs[k]) void reloadIfChanged(k); }
  }, [a?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow: open each file as the session starts editing it
  const lastFollowed = useRef<string | null>(null);
  useEffect(() => {
    if (!follow || !nowFile || !EDIT_TOOLS.has(s?.tool ?? "") || lastFollowed.current === nowFile) return;
    lastFollowed.current = nowFile;
    open(nowFile);
  }, [follow, nowFile, s?.tool]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { lastFollowed.current = null; setFollow(false); setGitFiles([]); }, [sessionKey]);

  const fileMenu = (e: React.MouseEvent, f: string) => {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      { label: "Show Diff (HEAD vs Working Tree)", disabled: !worktree, run: () => openChangedFile(host, f, worktree) },
      { label: "Open File", run: () => open(f) },
      { label: "Copy Path", run: () => void navigator.clipboard?.writeText(f).catch(() => {}) },
    ]);
  };

  return (
    <div className="ai-act" data-testid="ai-activity" data-session={sessionId} data-state={state}>
      <div className="ai-act-head">
        <StatusPill state={state} title={s?.waitingFor ?? undefined} />
        <span className="title" title={`${title}\n${sessionId}`}>{title}</span>
        <button className="icon-btn sm" title="Close activity (Esc)" onClick={onClose}><CloseIcon /></button>
      </div>
      <div className={"ai-act-now " + state + (nowFile ? " file" : "")} data-testid="ai-now"
        title={nowFile ? `${nowFile}\nClick to open` : undefined} onClick={nowFile ? () => open(nowFile) : undefined}>
        {state === "working" ? (now || "Thinking…") : state === "waiting" ? (s?.waitingFor || "Waiting for your input") : (s?.lastText || (loaded && !s ? "No recent activity recorded" : ""))}
      </div>
      <div className="ai-act-meta">
        {branch && <span className="chip" title="Branch"><BranchIcon /><span>{branch}</span></span>}
        {worktree && <span className="chip" title={`Worktree: ${worktree}`}><FolderIcon /><span>{basename(worktree)}</span></span>}
        {s?.updatedMs ? <span title={new Date(s.updatedMs).toLocaleString()}>updated {relTime(s.updatedMs)}</span> : null}
        {s?.startedMs ? <span title={new Date(s.startedMs).toLocaleString()}>started {relTime(s.startedMs)}</span> : null}
      </div>
      <div className="ai-act-btns">
        <button data-act="terminal" disabled={!hasTerm} title={hasTerm ? (owner ? "Focus the terminal running this session (in whichever Ace window has it)" : "Focus its terminal") : "No Ace terminal runs this session"}
          onClick={() => void goToTerminal(host, sessionId)}>Go to Terminal</button>
        <button data-act="worktree" disabled={!worktree} title={worktree ? `Open ${worktree} in a new window` : "Not in a git worktree"}
          onClick={() => worktree && void openProjectFlow({ host, path: worktree }, "new")}>Open Worktree</button>
        <button data-act="follow" className={follow ? "on" : ""} aria-pressed={follow}
          title="Open each file in the editor as this session starts editing it" onClick={() => {
            const on = !follow;
            setFollow(on);
            lastFollowed.current = null;
          }}>{follow ? "Following" : "Follow Edits"}</button>
        <button data-act="resume" disabled={hasTerm} title={hasTerm ? "Already running in an Ace terminal" : "claude --resume in a new terminal tab"} onClick={() => launch.resume(info)}>Resume</button>
      </div>
      {files.length > 0 && (
        <>
          <div className="ai-act-sec">Files changed <span className="n">{files.length}</span></div>
          <div className="ai-act-files" data-testid="ai-files">
            {files.map((f) => {
              const rel = worktree && f.startsWith(worktree + "/") ? f.slice(worktree.length + 1) : f;
              const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
              return (
                <div key={f} className={"ai-file" + (f === nowFile ? " now" : "")} title={`${f}\nClick: open at first change · double-click: diff vs HEAD · right-click: more`} data-file={f}
                  onClick={() => open(f)} onDoubleClick={() => openChangedFile(host, f, worktree)} onContextMenu={(e) => fileMenu(e, f)}>
                  <span className="name">{basename(f)}</span><span className="dir">{dir}</span>
                </div>
              );
            })}
          </div>
        </>
      )}
      <div className="ai-act-sec">Timeline</div>
      <div className="ai-act-tl" ref={tl} data-testid="ai-timeline"
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12; }}>
        {(d?.events ?? []).map((e) => <EventRow key={e.seq} e={e} cwd={cwd} onOpen={open} />)}
        {loaded && !d?.events.length && <div className="claude-empty">{session?.host && session.host !== "local" ? "Live activity is available for local sessions." : "No events in the recent transcript."}</div>}
      </div>
    </div>
  );
}
