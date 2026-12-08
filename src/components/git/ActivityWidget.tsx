import { useStoreSel } from "../../lib/store";
import { git, gitStore, showGitConsole } from "./api";

/** Status bar: what git is doing right now (push/pull/fetch progress, commit, checkout). Click opens the Git console. */
export function GitActivityWidget() {
  const acts = useStoreSel(gitStore, (s) => s.activities);
  const a = acts[acts.length - 1];
  if (!a) return null;
  return (
    <span className="sb-item git-activity" data-testid="git-activity" title={`${a.title}${a.detail ? "\n" + a.detail : ""}\nClick to show the Git console`} onClick={showGitConsole}>
      <span className="git-spinner" aria-hidden />
      <span className="git-activity-title">{a.title}</span>
      {a.detail && <span className="git-activity-detail">{a.detail}</span>}
      {acts.length > 1 && <span className="git-activity-more">+{acts.length - 1}</span>}
      {a.job !== null && (
        <span className="git-activity-cancel" title="Cancel" onClick={(e) => { e.stopPropagation(); void git.cancel(a.job!); }}>✕</span>
      )}
    </span>
  );
}
