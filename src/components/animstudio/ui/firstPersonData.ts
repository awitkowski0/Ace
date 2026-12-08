/** What the first-person inset needs from disk: the clip the game plays there and the real held item. */
import { monaco } from "../../../editor/monacoSetup";
import { fs } from "../../../lib/ipc";
import { fpClipName, itemIdOfBone, NO_DISPLAY, parseDoc, readAnimationFile, readItemDisplay, type Animation, type Doc, type ItemDisplay } from "../core";
import { modelUri } from "./api";
import { assetPath, projectRootOf } from "./resolve";
import { rigFromGeo, type RigModel } from "./model";

/** Clips read for the suit's own controllers: GeckoLib rules, whatever the folder (the open Doc is stamped "player"). */
export const geoClips = (doc: Doc): Animation[] => readAnimationFile(doc.root).animations;

const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
/** Files that can hold `clip`'s first-person version, next to the open one. */
export function pairedFiles(path: string, clip: string): string[] {
  const stem = path.slice(path.lastIndexOf("/") + 1).replace(/\.animation\.json$/i, "");
  return [...new Set([stem, clip].map((n) => `${dirOf(path)}/${fpClipName(n)}.animation.json`))].filter((p) => p !== path);
}

const openModel = (host: string, path: string) => monaco.editor.getModels().find((m) => m.uri.toString() === modelUri(`${host}:${path}`).toString()) ?? null;

/**
 * Follow `<clip>_fp` in the files next to `path`: unsaved edits in another tab first, else the disk. `cb(null)` = there is none.
 */
export function followPairedClip(host: string, path: string, clip: string, cb: (r: { anim: Animation; file: string } | null) => void): () => void {
  const files = pairedFiles(path, clip);
  const want = fpClipName(clip);
  let dead = false, run = 0, timer = 0;
  let subs: Array<{ dispose(): void }> = [];
  const load = async () => {
    const id = ++run;
    subs.forEach((x) => x.dispose());
    subs = [];
    for (const file of files) {
      const m = openModel(host, file);
      if (m) subs.push(m.onDidChangeContent(() => schedule(0)), m.onWillDispose(() => schedule(50)));
      let text: string | null = m ? m.getValue() : null;
      if (text === null) try { text = await fs.readFile({ host, path: file }); } catch { continue; }
      if (dead || id !== run) return;
      try {
        const anim = geoClips(parseDoc(text, "animation")).find((a) => a.name === want);
        if (anim) return cb({ anim, file });
      } catch { return; /* half-typed JSON: keep showing the last good version */ }
    }
    if (!dead && id === run) cb(null);
  };
  const schedule = (ms: number) => { clearTimeout(timer); timer = window.setTimeout(() => { if (!dead) void load(); }, ms); };
  void load();
  const opened = monaco.editor.onDidCreateModel((m) => { if (files.some((f) => modelUri(`${host}:${f}`).toString() === m.uri.toString())) schedule(0); });
  const disk = fs.onChanged((e) => { if (e.paths.some((p) => files.includes(p))) schedule(50); });
  return () => { dead = true; clearTimeout(timer); subs.forEach((x) => x.dispose()); opened.dispose(); void disk.then((un) => un(), () => {}); };
}

/** The item a suit model carries under `heldItem`: `exact` = its real item model was found, so it can be drawn where the game draws it. */
export type HeldItem =
  | { kind: "exact"; id: string; rig: RigModel; texture: string; display: ItemDisplay }
  | { kind: "approx"; name: string };

export function heldItemBones(rig: RigModel): string[] {
  const at = rig.bones.find((b) => b.name === "heldItem");
  if (!at) return [];
  const under = (n: string): boolean => rig.bones.some((b) => (b.name === n && b.cubes.length > 0) || (b.parent === n && b.name !== n && under(b.name)));
  return rig.bones.filter((b) => b.parent === "heldItem" && under(b.name)).map((b) => b.name).concat(at.cubes.length ? ["heldItem"] : []);
}

export async function findHeldItem(host: string, rig: RigModel, near: string): Promise<HeldItem | null> {
  const bones = heldItemBones(rig);
  if (!bones.length) return null;
  const a = assetPath(near), root = projectRootOf(near);
  if (a) {
    const roots = [a.assetsRoot];
    if (root) {
      roots.push(`${root}/src/common/resources/assets/${a.namespace}`);
      try { for (const e of await fs.listDir({ host, path: `${root}/src/packs` })) if (e.isDir) roots.push(`${e.path}/resources/assets/${a.namespace}`); } catch { /* no packs */ }
    }
    const read = async (rel: string) => { for (const r of new Set(roots)) try { return await fs.readFile({ host, path: `${r}/${rel}` }); } catch { /* not in this pack */ } return null; };
    const find = async (rel: string) => { for (const r of new Set(roots)) if (await fs.stat({ host, path: `${r}/${rel}` }).then((s) => s.exists && s.isFile, () => false)) return `${r}/${rel}`; return null; };
    for (const id of bones.map(itemIdOfBone)) {
      const [geo, model, texture] = await Promise.all([read(`geo/item/${id}.geo.json`), read(`models/item/${id}.json`), find(`textures/item/${id}.png`)]);
      if (!geo || !model || !texture) continue;
      try {
        const r = rigFromGeo(parseDoc(geo, "geo"));
        let json = JSON.parse(model) as { parent?: string };
        let display = readItemDisplay(json);
        // a model without its own first-person transform takes its parent's
        for (let n = 0; !display && json.parent && n < 5; n++) {
          const up = await read(`models/${json.parent.replace(/^[^:]+:/, "")}.json`);
          if (!up) break;
          json = JSON.parse(up) as { parent?: string };
          display = readItemDisplay(json);
        }
        if (r) return { kind: "exact", id, rig: r, texture, display: display ?? NO_DISPLAY };
      } catch { /* unreadable item files: approximate below */ }
    }
  }
  return { kind: "approx", name: bones[0] };
}
