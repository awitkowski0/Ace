/** "AI" badges for worktree rows (Switch Worktree popup): a session works / waits in that worktree. Click = its activity. */
import { useStoreSel } from "../../lib/store";
import { selectGroupTab } from "../shell/toolGroups";
import { activityStore, liveInWorktree, liveState, selectActivity, toolLine } from "./activity";
import "./claude.css";

export function openActivity(key: string) {
  selectGroupTab("claude");
  selectActivity(key);
}

/** Badge for one worktree path; renders nothing when no session is live there. `before` runs first (e.g. close the popup). */
export function AiWorktreeBadge({ paths, before, group }: { paths: string[]; before?: () => void; group?: boolean }) {
  // a string slice keeps the popup from re-rendering on unrelated activity
  const sig = useStoreSel(activityStore, (s) => {
    const now = Date.now();
    return paths.flatMap((p) => liveInWorktree(s.map, p, now)).map((a) => `${a.key}\t${liveState(a, now)}\t${a.state === "waiting" ? a.waitingFor ?? "Needs input" : toolLine(a.tool, a.target) || "Thinking…"}`).join("\n");
  });
  if (!sig) return null;
  const rows = sig.split("\n").map((l) => l.split("\t"));
  const waiting = rows.some((r) => r[1] === "waiting");
  const title = rows.map((r) => `${r[1] === "waiting" ? "Needs input" : "Working"}: ${r[2]}`).join("\n") + "\n\nClick to watch its progress";
  return (
    <span className={"wt-badge ai" + (waiting ? " waiting" : "")} data-badge="ai" data-session={rows[0][0]} title={title}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); before?.(); openActivity(rows[0][0]); }}>
      {!waiting && <span className="ai-spin" aria-hidden />}
      AI{group || rows.length > 1 ? ` ${rows.length}` : ""}{waiting ? " ?" : ""}
    </span>
  );
}
