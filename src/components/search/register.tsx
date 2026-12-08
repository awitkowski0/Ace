// Search & navigation module. Popups: SearchEverywhere, GotoFile, GotoSymbol, GotoAction, FindInPath,
// ReplaceInPath, RecentFiles, Switcher. Tool window: Find (pinned results).
import "./search.css";
import { registerToolWindow } from "../../toolwindows/registry";
import { registerPopup, openPopup } from "../shell/popups";
import { SearchIcon } from "../shell/icons";
import { registerAction } from "../../actions/registry";
import { makeSearchPopup } from "./SearchPopup";
import { makeFindPopup } from "./FindInPath";
import { makeRecent } from "./RecentFiles";
import { FindPanel } from "./FindToolWindow";
import { searchIndex } from "./api";
import { projectStore } from "../../lib/project";
import { locKey } from "../../lib/ipc";

registerToolWindow({
  id: "find",
  title: "Find",
  icon: <SearchIcon />,
  side: "bottom",
  shortcut: "meta 3",
  actionId: "ActivateFindToolWindow",
  order: 9,
  component: FindPanel,
});

registerPopup("SearchEverywhere", makeSearchPopup("All", "Search Everywhere"));
registerPopup("GotoFile", makeSearchPopup("Files", "Go to File"));
registerPopup("GotoSymbol", makeSearchPopup("Symbols", "Go to Symbol"));
registerPopup("GotoClass", makeSearchPopup("Classes", "Go to Class"));
registerPopup("GotoAction", makeSearchPopup("Actions", "Find Action"));
registerPopup("FindInPath", makeFindPopup(false));
registerPopup("ReplaceInPath", makeFindPopup(true));
registerPopup("RecentFiles", makeRecent(false));
registerPopup("Switcher", makeRecent(true));

const popupAction = (id: string, title: string, keys: string[]) =>
  registerAction({ id, intellijId: id, title, defaultKeys: keys, run: () => openPopup(id) });
popupAction("GotoSymbol", "Go to Symbol…", ["alt meta O"]);
popupAction("GotoClass", "Go to Class…", ["meta O"]);
popupAction("ReplaceInPath", "Replace in Files…", ["meta shift R"]);

// Warm the file index + symbol cache shortly after a local project opens, so the first ⇧⇧ answers from memory instead of
// walking the tree / reading every source file while the user waits. Delayed so it never competes with startup.
let warmed = "";
let warmTimer: ReturnType<typeof setTimeout> | undefined;
const warm = () => {
  const root = projectStore.get().root;
  const k = root ? locKey(root) : "";
  if (k === warmed) return;
  warmed = k;
  clearTimeout(warmTimer);
  if (root?.host === "local") warmTimer = setTimeout(() => void searchIndex(root).catch(() => {}), 1500);
};
projectStore.subscribe(warm);
warm();
