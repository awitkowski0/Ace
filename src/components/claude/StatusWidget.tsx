import { useEffect, useState } from "react";
import { basename } from "../../lib/ipc";
import { useStoreSel } from "../../lib/store";
import { selectGroupTab } from "../shell/toolGroups";
import { activityStore, isLive, liveState, selectActivity, toolLine, type ActSummary } from "./activity";

const liveList = (map: Record<string, ActSummary>, now: number) =>
  Object.values(map).filter((a) => isLive(liveState(a, now))).sort((a, b) => (liveState(a, now) === "waiting" ? -1 : 0) - (liveState(b, now) === "waiting" ? -1 : 0) || b.updatedMs - a.updatedMs);

/** "AI: 2 working · 1 waiting" (all Claude sessions on this machine, every window). Hidden while nothing runs. Click: AI Sessions,
 *  with the session that needs input (else the newest working one) open in the activity pane. */
export function AiStatusWidget() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  // a string slice: re-render only when the counts or the tooltip text change
  const sig = useStoreSel(activityStore, (s) => liveList(s.map, now).map((a) => `${a.key}\t${liveState(a, now)}\t${basename(a.worktree ?? a.cwd)}\t${a.state === "waiting" ? a.waitingFor ?? "" : toolLine(a.tool, a.target)}`).join("\n"));
  if (!sig) return null;
  const rows = sig.split("\n").map((l) => l.split("\t"));
  const working = rows.filter((r) => r[1] === "working").length;
  const waiting = rows.length - working;
  const title = rows.map((r) => `${r[2]}: ${r[1] === "waiting" ? "needs input" : "working"}${r[3] ? ` (${r[3]})` : ""}`).join("\n") + "\n\nClick to show AI Sessions";
  const open = () => {
    selectGroupTab("claude");
    selectActivity(rows[0][0]);
  };
  return (
    <span className="sb-item ai-sb" data-testid="ai-status" title={title} onClick={open}>
      {working > 0 && <span className="ai-spin" aria-hidden />}
      <span>AI: {working} working{waiting > 0 && <> · <span className="w">{waiting} waiting</span></>}</span>
    </span>
  );
}
