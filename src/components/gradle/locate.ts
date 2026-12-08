/**
 * Which Gradle build owns a task path. A repo can hold more than one build: Thematic-Collections has its classic build at the
 * root and a separate `multiversion/` build (own settings.gradle + gradlew) whose projects (`:1.20.1`, `:26.2`, ...) the root
 * build does not know. Running `:1.20.1:fabricRunClient` from the root then fails with "project '1.20.1' not found", so runs
 * locate the owning build first and use its directory as the working directory.
 */
import { fs, joinPath, type Location } from "../../lib/ipc";
import { gradleStore } from "./model";
import type { GModel } from "./tree";

export interface NestedBuild { dir: string; settings: string }
export interface TaskLocation {
  /** working directory relative to the project root ("" = the root build) */
  dir: string;
  /** false when the task's project exists in no build we know of (the run will fail) */
  found: boolean;
}

/** `:a:b:task` -> "a" (first project segment), `task` / `:task` -> null (a root-project task). */
export const firstSegment = (task: string): string | null => {
  const parts = task.trim().split(":").filter(Boolean);
  return parts.length > 1 ? parts[0] : null;
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Does a settings script include project `seg`? Matches `include 'seg'`, `include(":seg")`, `include 'seg:sub'`, and list
 *  loops like `['1.20.1', '26.2'].each { include it }` (a quoted literal of exactly that name). */
export const settingsIncludes = (text: string, seg: string): boolean =>
  new RegExp(`["']:?${esc(seg)}(:[^"']*)?["']`).test(text);

/** Pure resolution: root model first, then nested builds in order. `model` null = root model not loaded yet (assume root). */
export function locateIn(task: string, model: GModel | null, nested: NestedBuild[]): TaskLocation {
  const seg = firstSegment(task);
  if (!seg) return { dir: "", found: true };
  if (!model || model.projects.some((p) => p.path === `:${seg}` || p.path.startsWith(`:${seg}:`))) return { dir: "", found: true };
  const hit = nested.find((b) => settingsIncludes(b.settings, seg));
  return hit ? { dir: hit.dir, found: true } : { dir: "", found: false };
}

const cache = new Map<string, Promise<NestedBuild[]>>();
/** Immediate subdirectories that are Gradle builds of their own (settings.gradle(.kts) + a wrapper). Cached per root. */
export function nestedBuilds(root: Location, refresh = false): Promise<NestedBuild[]> {
  const k = `${root.host}:${root.path}`;
  if (!refresh && cache.has(k)) return cache.get(k)!;
  const p = (async () => {
    const out: NestedBuild[] = [];
    const entries = await fs.listDir(root).catch(() => []);
    for (const e of entries) {
      if (!e.isDir || e.name.startsWith(".") || ["build", "node_modules", "src", "run", "runs"].includes(e.name)) continue;
      const dir = { host: root.host, path: joinPath(root.path, e.name) };
      let settings = "";
      for (const f of ["settings.gradle", "settings.gradle.kts"]) {
        settings = await fs.readFile({ host: root.host, path: joinPath(dir.path, f) }).catch(() => "");
        if (settings) break;
      }
      if (!settings) continue;
      const wrapper = await fs.stat({ host: root.host, path: joinPath(dir.path, "gradlew") }).then((s) => s.exists, () => false);
      if (wrapper) out.push({ dir: e.name, settings });
    }
    return out;
  })();
  cache.set(k, p);
  return p;
}

export async function locateTask(root: Location, task: string): Promise<TaskLocation> {
  const model = gradleStore.get().model;
  const seg = firstSegment(task);
  if (!seg || (model && model.projects.some((p) => p.path === `:${seg}` || p.path.startsWith(`:${seg}:`)))) return { dir: "", found: true };
  return locateIn(task, model, await nestedBuilds(root));
}

/** Does the root build have a task with this name (any project)? Unknown model -> true. */
export function rootHasTask(name: string): boolean {
  const m = gradleStore.get().model;
  if (!m) return true;
  const bare = name.replace(/^:/, "");
  return m.projects.some((p) => p.tasks.some((t) => t.name === bare || t.path === name));
}
