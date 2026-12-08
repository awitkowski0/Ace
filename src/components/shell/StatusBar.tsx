import { formatShortcut } from "../../lib/platform";
import { useStore, useStoreSel, useRegistry } from "../../lib/store";
import { editorStore } from "../../editor/store";
import { projectStore } from "../../lib/project";
import { shellStore } from "../../lib/shell";
import { statusWidgets } from "../../toolwindows/registry";
import { BranchIcon, ChevronRight } from "./icons";
import { openPopup } from "./popups";

/** Caret position: the only status bar piece that re-renders on every caret move. */
function CursorPos() {
  const line = useStoreSel(editorStore, (s) => s.cursor.line);
  const col = useStoreSel(editorStore, (s) => s.cursor.col);
  return <span className="sb-item" title={`Go to Line/Column (${formatShortcut("⌘L")})`} onClick={() => openPopup("GotoLine")}>{line}:{col}</span>;
}

export function StatusBar() {
  const doc = useStoreSel(editorStore, (s) => s.docs[s.groups[s.activeGroup]?.active ?? ""]);
  const { root } = useStore(projectStore);
  const { branch } = useStore(shellStore);
  const widgets = useRegistry(statusWidgets);
  const rel = doc && root && doc.loc.path.startsWith(root.path) ? doc.loc.path.slice(root.path.length + 1) : doc?.loc.path;
  const crumbs = rel && doc?.kind !== "diff" ? rel.split("/") : [];
  const by = (side: "left" | "right") => widgets.filter((w) => w.side === side).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  return (
    <div className="statusbar">
      <div className="crumbs">
        {crumbs.map((c, i) => (
          <span key={i} className="crumb">{i > 0 && <ChevronRight />}{c}</span>
        ))}
      </div>
      {by("left").map((w) => <w.component key={w.id} />)}
      <div className="grow" />
      {by("right").map((w) => <w.component key={w.id} />)}
      {doc && (
        <>
          {doc.kind !== "diff" && <CursorPos />}
          <span className="sb-item">LF</span>
          <span className="sb-item">UTF-8</span>
          <span className="sb-item">4 spaces</span>
        </>
      )}
      <span className="sb-item"><BranchIcon />{branch ?? "—"}</span>
    </div>
  );
}
