/**
 * Live AI activity (docs/AI-SESSIONS.md "AI activity"): what every Claude session on this machine is doing right now. The state is
 * global in Rust (claude_activity.rs, an incremental transcript follower); every window gets the same compact `ai://activity`
 * summaries. This module keeps them in `activityStore` (one entry per session key, replaced by reference on update, so
 * `useStoreSel(activityStore, (s) => s.map[key])` re-renders one row only) and owns the cross-window "Go to Terminal".
 */
import { invoke, listen } from "../../lib/ipc";
import { createStore, useStoreSel } from "../../lib/store";
import { normalizePath } from "../../lib/recentProjects";

export type ActState = "working" | "waiting" | "done" | "idle";
export interface ActSummary {
  key: string;
  host: string;
  sessionId: string;
  file: string;
  cwd: string;
  title: string | null;
  state: ActState;
  waitingFor: string | null;
  tool: string | null;
  target: string | null;
  lastText: string | null;
  startedMs: number;
  updatedMs: number;
  gitBranch: string | null;
  worktree: string | null;
  worktreeBranch: string | null;
  filesCount: number;
  seq: number;
}
export interface ActEvent { seq: number; tsMs: number; kind: "prompt" | "text" | "tool" | "result" | "interrupt" | "state"; tool: string | null; text: string; ok: boolean | null }
export interface ActDetail { summary: ActSummary; events: ActEvent[]; files: string[] }

export const activityApi = {
  start: () => invoke<ActSummary[]>("ai_activity_start"),
  stop: () => invoke<void>("ai_activity_stop"),
  get: (key: string, file?: string) => invoke<ActDetail | null>("ai_activity_get", { key, file: file ?? null }),
  setPanes: (keys: string[]) => invoke<void>("ai_panes_set", { keys }),
  paneOwners: () => invoke<Record<string, string>>("ai_pane_owners"),
  /** focus the window whose terminal runs `key` and make it show the pane; null = no Ace terminal runs it */
  goto: (key: string) => invoke<string | null>("ai_goto", { key }),
  onActivity: (cb: (s: ActSummary) => void) => listen<ActSummary>("ai://activity", (e) => cb(e.payload)),
  onGoto: (cb: (key: string) => void) => listen<string>("ai://goto", (e) => cb(e.payload)),
};

export const activityStore = createStore<{ map: Record<string, ActSummary>; ready: boolean }>({ map: {}, ready: false });

/** Which session the AI Sessions view shows in its activity pane (set from anywhere: worktree badges, status bar). */
export const activitySel = createStore<{ key: string | null; nonce: number }>({ key: null, nonce: 0 });
export const selectActivity = (key: string | null) => activitySel.set((s) => ({ key, nonce: s.nonce + 1 }));

/** A working session with no transcript write for this long is shown as idle (crashed, or a very long tool). */
export const STALE_WORKING_MS = 10 * 60_000;
/** An unanswered question older than this no longer counts as "waiting". */
export const STALE_WAITING_MS = 60 * 60_000;

/** State to display now (the Rust state never decays by itself: it only changes when the transcript does). */
export function liveState(a: Pick<ActSummary, "state" | "updatedMs"> | undefined, now = Date.now()): ActState {
  if (!a) return "idle";
  const age = now - a.updatedMs;
  if (a.state === "working" && age > STALE_WORKING_MS) return "idle";
  if (a.state === "waiting" && age > STALE_WAITING_MS) return "idle";
  return a.state;
}
export const isLive = (s: ActState) => s === "working" || s === "waiting";

export function counts(map: Record<string, ActSummary>, now = Date.now()): { working: number; waiting: number } {
  let working = 0, waiting = 0;
  for (const a of Object.values(map)) {
    const s = liveState(a, now);
    if (s === "working") working++;
    else if (s === "waiting") waiting++;
  }
  return { working, waiting };
}

/** "Edit src/foo.ts", "Bash: pnpm test", "Grep fn main". */
export function toolLine(tool: string | null | undefined, target: string | null | undefined): string {
  if (!tool) return "";
  if (!target) return tool;
  return tool === "Bash" || tool === "PowerShell" ? `${tool}: ${target}` : `${tool} ${target}`;
}

/** Live sessions (working / waiting) whose git worktree is `path`, newest first. */
export function liveInWorktree(map: Record<string, ActSummary>, path: string, now = Date.now()): ActSummary[] {
  const k = normalizePath(path);
  return Object.values(map)
    .filter((a) => a.worktree && normalizePath(a.worktree) === k && isLive(liveState(a, now)))
    .sort((a, b) => (liveState(a, now) === "waiting" ? -1 : 0) - (liveState(b, now) === "waiting" ? -1 : 0) || b.updatedMs - a.updatedMs);
}

export const useActivity = (key: string) => useStoreSel(activityStore, (s) => s.map[key]);

function put(a: ActSummary) {
  activityStore.set((s) => ({ map: { ...s.map, [a.key]: a } }));
}

// ------------------------------------------------------------------------------------------------ pane owners (all windows)
/** session key -> label of the window whose terminal runs it (refreshed when any window reports its panes). */
export const paneOwners = createStore<{ map: Record<string, string> }>({ map: {} });
let lastPanes = "";
/** Report this window's Claude panes (called by ai.ts whenever they change). */
export function reportPanes(keys: string[]) {
  const k = [...keys].sort().join("\n");
  if (k === lastPanes) return;
  lastPanes = k;
  void activityApi.setPanes(keys).then(refreshOwners).catch(() => {});
}
export const refreshOwners = () => activityApi.paneOwners().then((map) => paneOwners.set({ map })).catch(() => {});

let installed = false;
let onGotoImpl: (key: string) => void = () => {};
/** ai.ts provides how this window shows a pane for a session key. */
export const setActivityGoto = (f: (key: string) => void) => { onGotoImpl = f; };

export function installActivity() {
  if (installed) return;
  installed = true;
  void activityApi.onActivity(put);
  void activityApi.onGoto((key) => onGotoImpl(key));
  activityApi.start()
    .then((list) => activityStore.set((s) => ({ ready: true, map: { ...Object.fromEntries(list.map((a) => [a.key, a])), ...s.map } })))
    .catch(() => activityStore.set({ ready: true }));
  void refreshOwners();
  window.addEventListener("focus", () => void refreshOwners());
}
