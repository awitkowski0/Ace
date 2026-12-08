import { describe, expect, it } from "vitest";
import { parseDoc } from "../core";
import { limbOnly, limbTree, rigTree, type RigModel } from "./model";
import { EMPTY, areaSelect, clickRow, coveredCubes, ofCubes, ofGroups, pickCube, pickGroup, selValue, targets, topGroups, type RowRef, type SelValue, type Tree } from "./selection";

// root
//  ├─ body (cubes 0,1)
//  │   ├─ head (cube 0)
//  │   └─ arm_l (cubes 0,1,2)
//  └─ arm_r (cube 0)
const kids: Record<string, string[]> = { "": ["body", "arm_r"], body: ["head", "arm_l"], head: [], arm_l: [], arm_r: [] };
const nCubes: Record<string, number> = { body: 2, head: 1, arm_l: 3, arm_r: 1 };
const parent: Record<string, string | undefined> = { body: undefined, arm_r: undefined, head: "body", arm_l: "body" };
const cubesOf = (b: string) => Array.from({ length: nCubes[b] }, (_, i) => ({ bone: b, index: i }));
const tree: Tree = {
  parentOf: (b) => parent[b],
  cubesUnder: (b) => [...cubesOf(b), ...kids[b].flatMap((k) => tree.cubesUnder(k))],
};
const rows: RowRef[] = [];
const walk = (b: string, p: string) => {
  rows.push({ t: "bone", bone: b, parent: p });
  kids[b].forEach((k) => walk(k, b));
  cubesOf(b).forEach((c) => rows.push({ t: "cube", bone: b, index: c.index, parent: b }));
};
kids[""].forEach((b) => walk(b, ""));
const row = (bone: string, index?: number): RowRef => rows.find((r) => r.bone === bone && r.index === index)!;
const none = { meta: false, shift: false };
const meta = { meta: true, shift: false };
const shift = { meta: false, shift: true };
const names = (s: SelValue) => s.cubes.map((c) => `${c.bone}#${c.index}`).sort();

describe("outliner clicks", () => {
  it("plain click selects one group / one cube", () => {
    expect(clickRow(rows, EMPTY, row("body"), none, tree).bones).toEqual(["body"]);
    const c = clickRow(rows, ofGroups(["body"]), row("arm_l", 1), none, tree);
    expect(names(c)).toEqual(["arm_l#1"]);
    expect(c.cube).toEqual({ bone: "arm_l", index: 1 });
  });
  it("Cmd toggles groups", () => {
    let s = clickRow(rows, EMPTY, row("head"), none, tree);
    s = clickRow(rows, s, row("arm_r"), meta, tree);
    expect(s.bones).toEqual(["head", "arm_r"]);
    s = clickRow(rows, s, row("head"), meta, tree);
    expect(s.bones).toEqual(["arm_r"]);
  });
  it("Cmd toggles cubes, building a multi-selection with the last as primary", () => {
    let s = clickRow(rows, EMPTY, row("arm_l", 0), none, tree);
    s = clickRow(rows, s, row("arm_l", 2), meta, tree);
    s = clickRow(rows, s, row("head", 0), meta, tree);
    expect(names(s)).toEqual(["arm_l#0", "arm_l#2", "head#0"]);
    expect(s.cube).toEqual({ bone: "head", index: 0 });
    expect(s.bones.sort()).toEqual(["arm_l", "head"]);
    s = clickRow(rows, s, row("arm_l", 0), meta, tree);
    expect(names(s)).toEqual(["arm_l#2", "head#0"]);
  });
  it("Shift range-selects among the siblings of the same group (cubes)", () => {
    let s = clickRow(rows, EMPTY, row("arm_l", 0), none, tree);
    s = clickRow(rows, s, row("arm_l", 2), shift, tree);
    expect(names(s)).toEqual(["arm_l#0", "arm_l#1", "arm_l#2"]);
    // reverse direction and adds to what is selected
    s = clickRow(rows, ofCubes([{ bone: "head", index: 0 }, { bone: "arm_l", index: 2 }]), row("arm_l", 0), shift, tree);
    expect(names(s)).toEqual(["arm_l#0", "arm_l#1", "arm_l#2", "head#0"]);
  });
  it("Shift range-selects sibling groups", () => {
    let s = clickRow(rows, EMPTY, row("head"), none, tree);
    s = clickRow(rows, s, row("arm_l"), shift, tree);
    expect(s.bones).toEqual(["head", "arm_l"]);
    // arm_r is not a sibling of head: shift adds it alone
    s = clickRow(rows, s, row("arm_r"), shift, tree);
    expect(s.bones).toEqual(["head", "arm_l", "arm_r"]);
  });
  it("Shift on a cube outside the anchor's group adds just that cube", () => {
    const s = clickRow(rows, ofCubes([{ bone: "arm_l", index: 0 }]), row("head", 0), shift, tree);
    expect(names(s)).toEqual(["arm_l#0", "head#0"]);
  });
  it("Cmd-clicking a cube of a selected group dissolves the group into its other cubes", () => {
    const s = clickRow(rows, ofGroups(["arm_l"]), row("arm_l", 1), meta, tree);
    expect(names(s)).toEqual(["arm_l#0", "arm_l#2"]);
    expect(s.bones).toEqual(["arm_l"]);
  });
  it("Cmd-clicking a group while cubes are selected adds its subtree as cubes; again removes it", () => {
    let s = clickRow(rows, ofCubes([{ bone: "arm_r", index: 0 }]), row("head"), meta, tree);
    expect(names(s)).toEqual(["arm_r#0", "head#0"]);
    s = clickRow(rows, s, row("head"), meta, tree);
    expect(names(s)).toEqual(["arm_r#0"]);
  });
  it("Animate: cube rows select their group; Cmd / Shift multi-select bones", () => {
    let s = clickRow(rows, EMPTY, row("arm_l", 1), none, tree, true);
    expect(s.bones).toEqual(["arm_l"]);
    expect(s.cube).toBeNull();
    s = clickRow(rows, s, row("head"), meta, tree, true);
    expect(s.bones).toEqual(["arm_l", "head"]);
  });
});

describe("viewport picks", () => {
  it("plain / Cmd / Shift", () => {
    const hit = { bone: "arm_l", index: 1 };
    expect(names(pickCube(EMPTY, hit, none, tree))).toEqual(["arm_l#1"]);
    const two = pickCube(ofCubes([{ bone: "head", index: 0 }]), hit, meta, tree);
    expect(names(two)).toEqual(["arm_l#1", "head#0"]);
    expect(names(pickCube(two, hit, meta, tree))).toEqual(["head#0"]);
    // shift adds the cube's group (as cubes, because a cube selection is active)
    expect(names(pickCube(ofCubes([{ bone: "head", index: 0 }]), hit, shift, tree))).toEqual(["arm_l#0", "arm_l#1", "arm_l#2", "head#0"]);
    // from nothing / group selection: adds the group
    expect(pickCube(EMPTY, hit, shift, tree).bones).toEqual(["arm_l"]);
    expect(pickCube(ofGroups(["head"]), hit, shift, tree).bones).toEqual(["head", "arm_l"]);
  });
  it("Shift on an already selected group climbs to the parent group", () => {
    expect(pickGroup(ofGroups(["arm_l"]), "arm_l", tree).bones).toEqual(["arm_l", "body"]);
    expect(pickGroup(ofGroups(["arm_l", "body"]), "arm_l", tree).bones).toEqual(["arm_l", "body"]);
  });
  it("Animate: a pick selects the group; Cmd toggles groups", () => {
    const hit = { bone: "head", index: 0 };
    expect(pickCube(EMPTY, hit, none, tree, false).bones).toEqual(["head"]);
    expect(pickCube(ofGroups(["head"]), { bone: "arm_r", index: 0 }, meta, tree, false).bones).toEqual(["head", "arm_r"]);
    expect(pickCube(ofGroups(["head", "arm_r"]), { bone: "arm_r", index: 0 }, meta, tree, false).bones).toEqual(["head"]);
  });
  it("area select replaces unless Shift adds", () => {
    const a = areaSelect(ofCubes([{ bone: "arm_r", index: 0 }]), [{ bone: "head", index: 0 }], false, tree);
    expect(names(a)).toEqual(["head#0"]);
    const b = areaSelect(ofCubes([{ bone: "arm_r", index: 0 }]), [{ bone: "head", index: 0 }], true, tree);
    expect(names(b)).toEqual(["arm_r#0", "head#0"]);
    expect(areaSelect(ofGroups(["x"]), [], false, tree).cube).toBeNull();
    const c = areaSelect(ofGroups(["arm_r"]), [{ bone: "head", index: 0 }], true, tree, false);
    expect(c.bones).toEqual(["arm_r", "head"]);
  });
});

describe("helpers", () => {
  it("selValue treats a bare cube as a single cube and ignores a stale cubes list", () => {
    expect(selValue({ bones: ["head"], cube: { bone: "head", index: 0 } }).cubes).toEqual([{ bone: "head", index: 0 }]);
    expect(selValue({ bones: [], cube: { bone: "head", index: 0 }, cubes: [{ bone: "arm_l", index: 0 }] }).cubes).toEqual([{ bone: "head", index: 0 }]);
    expect(selValue({ bones: ["a"], cube: null, cubes: [{ bone: "x", index: 0 }] }).cubes).toEqual([]);
  });
  it("coveredCubes expands groups; targets keeps only top-most unlocked groups", () => {
    expect(coveredCubes(ofGroups(["body"]), tree)).toHaveLength(2 + 1 + 3);
    expect(topGroups(["arm_l", "body", "arm_r"], tree)).toEqual(["body", "arm_r"]);
    expect(targets(ofGroups(["arm_l", "body", "arm_r"]), tree, new Set(["arm_r"])).bones).toEqual(["body"]);
    expect(targets(ofCubes([{ bone: "head", index: 0 }, { bone: "arm_r", index: 0 }]), tree, new Set(["arm_r"])).cubes).toEqual([{ bone: "head", index: 0 }]);
  });
});

describe("armor clips: a click means the bone the game animates", () => {
  const b = (name: string, parent?: string, cubes = 1) => ({ name, parent, pivot: [0, 0, 0] as [number, number, number], cubes: Array.from({ length: cubes }, (_, index) => ({ bone: name, index, origin: [0, 0, 0] as [number, number, number], size: [1, 1, 1] as [number, number, number], inflate: 0, mirror: false })) });
  const rig: RigModel = {
    source: "geo", editable: true, textures: [], texW: 64, texH: 64,
    bones: [
      b("armorHead"), b("bone4", "armorHead"), b("wing1", "armorBody"), b("armorBody", "bipedBody", 0), b("bipedBody", undefined, 0), b("bodyTop", "armorBody"),
      b("armorRightArm"), b("grip", "armorRightArm", 0), b("heldItem", "grip", 0), b("capShield", "heldItem"), b("rim", "capShield"),
      b("armorRightLeg"), b("armorRightBoot"), b("toe", "armorRightBoot"), b("prop"),
    ],
  };
  const t = rigTree(rig, new Set(["armorRightArm", "armorRightBoot"]));
  const click = (bone: string, cur: SelValue = EMPTY, m = none) => pickCube(cur, { bone, index: 0 }, m, t, false).bones;

  it("picks the nearest limb, the held item for the shield, the leg for a boot, nothing for a loose prop", () => {
    expect(["armorHead", "bone4", "bodyTop", "rim", "toe", "armorRightBoot"].map((x) => click(x)[0])).toEqual(["armorHead", "armorHead", "armorBody", "heldItem", "armorRightLeg", "armorRightLeg"]);
    expect(click("prop", ofGroups(["armorHead"]))).toEqual([]);
    expect(click("prop", ofGroups(["armorHead"]), meta)).toEqual(["armorHead"]);
  });
  it("leaves a bone the clip already keys selectable", () => {
    expect(click("wing1")).toEqual(["armorBody"]);
    expect(pickCube(EMPTY, { bone: "wing1", index: 0 }, none, rigTree(rig, new Set(["wing1"])), false).bones).toEqual(["wing1"]);
  });
  it("follows the same rule for Cmd, Shift, area and Outliner clicks", () => {
    expect(click("bone4", ofGroups(["armorHead"]), meta)).toEqual([]);
    expect(click("rim", ofGroups(["heldItem"]), shift)).toEqual(["heldItem", "armorRightArm"]);
    expect(areaSelect(EMPTY, [{ bone: "bone4", index: 0 }, { bone: "armorHead", index: 0 }, { bone: "prop", index: 0 }, { bone: "toe", index: 0 }], false, t, false).bones).toEqual(["armorHead", "armorRightLeg"]);
    const rr: RowRef[] = [{ t: "bone", bone: "armorHead", parent: "" }, { t: "bone", bone: "armorBody", parent: "" }];
    expect(clickRow(rr, EMPTY, { t: "cube", bone: "bone4", index: 0, parent: "bone4" }, none, t, true).bones).toEqual(["armorHead"]);
  });
  it("counts the boot's cubes as the leg's and lists only animated bones", () => {
    expect(t.cubesUnder("armorRightLeg").map((c) => c.bone)).toEqual(["armorRightLeg", "armorRightBoot", "toe"]);
    const list = limbTree(rig, t.target!);
    expect(list.map((n) => n.bone.name)).toEqual(["armorHead", "armorBody", "armorRightArm", "armorRightLeg"]);
    expect(list[2].children.map((n) => n.bone.name)).toEqual(["heldItem"]);
  });
  it("applies only to armor clips outside Edit mode, and not with All bones on", () => {
    const doc = parseDoc('{"animations":{"a":{"bones":{"wing1":{}}}}}', "animation");
    const s = { allBones: false, mode: "animate" as const, path: "/p/assets/thematic/animations/armor/a.animation.json", doc, anim: "a" };
    expect([...limbOnly(s)!]).toEqual(["wing1"]);
    expect([limbOnly({ ...s, allBones: true }), limbOnly({ ...s, mode: "edit" }), limbOnly({ ...s, path: "/p/assets/thematic/animations/entity/a.animation.json" })]).toEqual([null, null, null]);
    // without the rule every bone is its own, as before
    expect(pickCube(EMPTY, { bone: "rim", index: 0 }, none, rigTree(rig), false).bones).toEqual(["rim"]);
  });
});
