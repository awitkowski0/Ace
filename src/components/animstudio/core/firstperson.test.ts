import { describe, expect, it } from "vitest";
import { parseDoc, getAnimation } from "./doc";
import type { NumVec3 } from "./format/animation";
import { apply4, armStack, armsOf, boneMatrix, convertArm, firstPersonArm, fpMode, heldItemMatrix, invert4, itemIdOfBone, mul4, NO_DISPLAY, readItemDisplay, restArm } from "./firstperson";

const D2R = Math.PI / 180;
const near = (a: readonly number[], b: readonly number[], dp = 3) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], dp));
const anim = (body: object, name = "clip") => getAnimation(parseDoc(JSON.stringify({ animations: { [name]: body } }), "animation"), name)!;

/** Printed by the game's own FirstPersonArmPose.convert (compiled against JOML 1.10.5): right, rotation deg, position, keep -> rotation rad, position, weight */
const GOLDEN: Array<[boolean, NumVec3, NumVec3, number, NumVec3, NumVec3, number]> = [
  [true, [-90, 0, 0], [0, 0, 0], 1, [0.14497, -1.05105, -0.73648], [-2.4061, -6.27616, -3.43227], 1],
  [true, [-45, 20, 10], [-3, -2, 4], 1, [-0.89759, -0.71039, -0.19143], [-1.94752, -3.59853, 0.73997], 0.8531],
  [false, [-80, -35, 15], [2, 1, -5], 1, [-1.27759, 0.98288, -0.58105], [0.83861, -11.38563, -2.42731], 1],
  [true, [-110, 40, -30], [0, 3, 2], 0.35, [-0.26226, -0.4097, 0.20697], [-1.99629, -2.14077, -1.66909], 0.35],
  [true, [-10, 0, 0], [1, 1, 1], 1, [0, 0, 0.1], [0, 0, 0], 0],
  [false, [-60, 0, 0], [0, 0, 0], 0, [0, 0, -0.1], [0, 0, 0], 0],
  [true, [30, 0, 60], [0, 0, 0], 1, [0, 0, 0.1], [0, 0, 0], 0],
];

describe("first-person arm", () => {
  it("matches the game's FirstPersonArmPose", () => {
    for (const [right, r, p, keep, rot, pos, weight] of GOLDEN) {
      const c = convertArm(armStack(right), restArm(right).rot, [-r[0] * D2R, -r[1] * D2R, r[2] * D2R], p, keep);
      near(c.rot, rot); near(c.pos, pos); expect(c.weight).toBeCloseTo(weight, 4);
    }
  });
  it("puts the hand stack where JOML does", () => {
    near(apply4(armStack(true), [5 / 16, 22 / 16, 0]), [0.4623, -0.8773, -0.5611]);
    near(apply4(armStack(true), [6 / 16, 12 / 16, 0]), [0.6938, -0.5378, -1.036]);
  });
  it("uses a hand-frame clip as written, over the model's rest rotation, and keeps unkeyed channels at rest", () => {
    near(firstPersonArm(true, { rotation: [8, 0, -18], position: [-3, -2, 0] }, "raw", [0, 10, 0]).rot, [-8 * D2R, -10 * D2R, -18 * D2R]);
    expect(firstPersonArm(true, { position: [-3, -2, 0] }, "raw")).toEqual({ rot: [0, 0, 0.1], pos: [-3, -2, 0], scale: [1, 1, 1] });
    expect(firstPersonArm(true, undefined, "convert")).toEqual(restArm(true));
  });
  it("picks the mode the game picks", () => {
    const body = (v: number) => ({ bones: { armorBody: { rotation: { "0.0": [0, v, 0] } } } });
    expect(fpMode(anim({ bones: {} }))).toBe("convert");
    expect(fpMode(anim(body(-30)))).toBe("body-driven");
    expect(fpMode(anim(body(29)))).toBe("convert");
    expect(fpMode(anim({ ...body(90), first_person: "convert" }))).toBe("convert");
    expect(fpMode(anim({ first_person: "rest", bones: {} }))).toBe("rest");
    expect(fpMode(anim({ bones: {} }, "guard_fp"))).toBe("raw");
    expect(armsOf(anim({ bones: { armorRightArm: {}, armorBody: {} } }))).toEqual({ left: false, right: true });
  });
});

describe("first-person held item", () => {
  const pivot: NumVec3 = [-4, 22, 0];
  it("stays at vanilla's hand when the clip leaves the arm alone", () => {
    near(apply4(heldItemMatrix({ pivot, display: NO_DISPLAY }), [0, 0, 0]), [0.56, -0.51, -0.72]);
    near(apply4(heldItemMatrix({ arm: restArm(true), pivot, display: NO_DISPLAY }), [0, 0, 0]), [0.56, -0.51, -0.72]);
  });
  it("rides the arm: the item keeps its place relative to the arm bone", () => {
    const arm = firstPersonArm(true, { rotation: [8, 0, -18], position: [-3, -2, 0] }, "raw");
    const inBone = (a: typeof arm, m: number[]) => apply4(mul4(invert4(mul4(armStack(true), boneMatrix(a, pivot))), m), [0.1, 0.2, 0.3]);
    near(inBone(arm, heldItemMatrix({ arm, pivot, display: NO_DISPLAY })), inBone(restArm(true), heldItemMatrix({ pivot, display: NO_DISPLAY })), 5);
  });
  it("turns about the grip by the heldItem track, then applies the item model's display", () => {
    const display = readItemDisplay({ display: { firstperson_righthand: { rotation: [-90, 0, 0], translation: [0, 0, 16], scale: [2, 2, 2] } } })!;
    const m = heldItemMatrix({ pivot, display, turn: [0, 0, 90] });
    // model +y (0.49 + the 0.01 lift) doubled -> display -90 about x points it to -z -> roll leaves z alone
    near(apply4(m, [0, 0.49, 0]), [0.56, -0.52, -0.72 + 1 - 1]);
    near(apply4(m, [0.5, -0.01, 0]), [0.56, -0.52 + 1, -0.72 + 1]);
    expect(readItemDisplay({})).toBeUndefined();
    expect(itemIdOfBone("capShield")).toBe("cap_shield");
  });
});
