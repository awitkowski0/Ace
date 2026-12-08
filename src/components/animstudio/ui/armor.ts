/** View settings of armor clips ("All bones", the first-person inset): remembered in app data and shared by every open armor clip. */
import { createStore } from "../../../lib/store";
import { getArmorPrefs, setArmorPrefs } from "./resolve";
import { limbOnly, rigTree, type RigModel } from "./model";
import type { StudioApi, StudioState } from "./state";

type Armor = Pick<StudioState, "allBones" | "firstPerson">;
const shared = createStore<Partial<Armor>>({});
let loading: Promise<void> | null = null;

/** keep a Studio's settings equal to the shared ones */
export function followArmorPrefs(api: StudioApi): () => void {
  const pull = () => { const { allBones, firstPerson } = shared.get(); api.store.set((s) => ({ allBones: allBones ?? s.allBones, firstPerson: firstPerson ?? s.firstPerson })); };
  loading ??= getArmorPrefs().then((p) => shared.set((now) => ({ ...(p.allBones === undefined ? {} : { allBones: p.allBones }), ...(p.firstPerson ? { firstPerson: p.firstPerson } : {}), ...now })));
  pull();
  return shared.subscribe(pull);
}
export function setAllBones(_api: StudioApi, on: boolean): void {
  shared.set({ allBones: on });
  void setArmorPrefs({ allBones: on });
}
/** `save` false = a resize still in progress */
export function setFirstPerson(api: StudioApi, patch: Partial<Armor["firstPerson"]>, save = true): void {
  const firstPerson = { ...api.store.get().firstPerson, ...patch };
  shared.set({ firstPerson });
  if (save) void setArmorPrefs({ firstPerson });
}

/** Whatever selects a bone (timeline rows, restored state, the Claude bridge), the selection stays on bones the game animates. */
export function keepSelectionAnimatable(api: StudioApi, rig: RigModel): () => void {
  let last: unknown[] = [];
  const fix = () => {
    const s = api.store.get();
    const key = [s.bones, s.allBones, s.mode, s.anim];
    if (key.every((k, i) => k === last[i])) return;
    last = key;
    const keyed = limbOnly(s);
    if (!keyed || !s.bones.length) return;
    const target = rigTree(rig, keyed).target!;
    const known = new Set(rig.bones.map((b) => b.name));
    // a track the preview model has no bone for stays selectable
    const next = [...new Set(s.bones.map((b) => (known.has(b) ? target(b) : b)).filter((b): b is string => !!b))];
    if (next.length !== s.bones.length || next.some((b, i) => b !== s.bones[i])) api.store.set({ bones: next, cube: null, cubes: [] });
  };
  fix();
  return api.store.subscribe(fix);
}
