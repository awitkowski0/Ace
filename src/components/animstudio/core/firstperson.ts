/**
 * What the wearer sees in first person while an armor clip plays. Ported from Thematic-Collections 1.20.1
 * (paths below src/common/java/bond/thematic/api/; line numbers checked 2026-12):
 *  - the suit arm ........... compat/PalladiumCompat.java:240-254 (rest pose, flip, shoulder pull-back), :298-301 (conversion)
 *  - clip -> arm pose ....... client/appearance/FirstPersonArmPose.java:31-60, FirstPersonArmConversion.java:87-125
 *  - the numbers ............ client/appearance/FirstPersonArmTuning.java
 *  - which clips convert .... client/appearance/FirstPersonClipModes.java:64-85, FirstPersonClipArms.java:51 (`_fp` = hand frame)
 *  - the item ............... mixin/core/client/HeldItemFollowMixin.java:62-71, HeldItemFollow.java:54-68, HeldItemTurn.java:42,65-73
 *  - which arms are drawn ... mixin/core/client/HeldItemRendererMixin.java:63-92 (and vanilla: no arm behind a held item)
 * Vanilla: ItemInHandRenderer.renderPlayerArm / applyItemArmTransform at full equip and no swing, ItemTransform.apply.
 *
 * Camera space: blocks, x right, y up, the viewer looks down -z. Suit space is Ace's scene space / 16, so a RigView hangs
 * under these matrices scaled by 1/16. Clips play on the suit's own controllers here (continuous time, GeckoLib easing), so
 * callers sample with "geo" semantics whatever the file's folder. Not modelled: the few ticks a clip blends in and out, view
 * bobbing, flight lean, hand-beam stances and procedural (web-swing) arms.
 */
import type { NumVec3 } from "./format/animation";
import { isObj, getKey, type JNode } from "./format/json";
import type { Animation } from "./format/animation";
import type { BonePose } from "./sample";

/** Column-major 4x4 (three.js `Matrix4.elements`). */
export type Mat4 = number[];
type Q = [number, number, number, number];
const D2R = Math.PI / 180;

/** Vanilla draws hands with a fixed vertical field of view (GameRenderer.renderItemInHand -> getFov(.., false) = 70). */
export const FP_FOV = 70;
export const FP_TUNING = {
  restFadeFromDeg: 15, restFadeToDeg: 60,
  towardViewerFrom: -0.1, towardViewerTo: 0.5,
  viewPushY: 0.1, levelPushY: 0.3, viewPushZ: -0.25,
  shoulderPullBack: 2, maxTowardCamera: 0.12,
  bodyDrivenDeg: 30, bodyDrivenKeep: 0.35,
} as const;

// ---------------------------------------------------------------- matrices

export const mat4 = (): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function mul4(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
export const translate4 = (x: number, y: number, z: number): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
export const scale4 = (x: number, y: number, z: number): Mat4 => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
export function rotate4(axis: "x" | "y" | "z", rad: number): Mat4 {
  const c = Math.cos(rad), s = Math.sin(rad);
  if (axis === "x") return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  if (axis === "y") return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
export const chain4 = (...ms: Mat4[]): Mat4 => ms.reduce(mul4, mat4());
export const apply4 = (m: Mat4, p: NumVec3): NumVec3 => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]) as NumVec3;
/** Inverse of an affine matrix. */
export function invert4(m: Mat4): Mat4 {
  const [a, b, c, , d, e, f, , g, h, i] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const n = [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det);
  const t = [m[12], m[13], m[14]];
  const inv: Mat4 = [n[0], n[1], n[2], 0, n[3], n[4], n[5], 0, n[6], n[7], n[8], 0, 0, 0, 0, 1];
  for (let r = 0; r < 3; r++) inv[12 + r] = -(inv[r] * t[0] + inv[4 + r] * t[1] + inv[8 + r] * t[2]);
  return inv;
}

// ---------------------------------------------------------------- quaternions (radians, JOML conventions)

const qmul = (a: Q, b: Q): Q => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qrot = (q: Q, v: NumVec3): NumVec3 => { const r = qmul(qmul(q, [v[0], v[1], v[2], 0]), [-q[0], -q[1], -q[2], q[3]]); return [r[0], r[1], r[2]]; };
function quatZYX(x: number, y: number, z: number): Q {
  const ax = (k: 0 | 1 | 2, r: number): Q => { const q: Q = [0, 0, 0, Math.cos(r / 2)]; q[k] = Math.sin(r / 2); return q; };
  return qmul(qmul(ax(2, z), ax(1, y)), ax(0, x));
}
/** Rotation part of a matrix whose columns are orthogonal (scale divided out). */
function quatOf(m: Mat4): Q {
  const col = (k: number) => { const v = [m[k * 4], m[k * 4 + 1], m[k * 4 + 2]]; const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
  const [a, b, c] = [col(0), col(1), col(2)];
  const tr = a[0] + b[1] + c[2];
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; return [(b[2] - c[1]) / s, (c[0] - a[2]) / s, (a[1] - b[0]) / s, s / 4]; }
  if (a[0] > b[1] && a[0] > c[2]) { const s = Math.sqrt(1 + a[0] - b[1] - c[2]) * 2; return [s / 4, (b[0] + a[1]) / s, (c[0] + a[2]) / s, (b[2] - c[1]) / s]; }
  if (b[1] > c[2]) { const s = Math.sqrt(1 + b[1] - a[0] - c[2]) * 2; return [(b[0] + a[1]) / s, s / 4, (c[1] + b[2]) / s, (c[0] - a[2]) / s]; }
  const s = Math.sqrt(1 + c[2] - a[0] - b[1]) * 2;
  return [(c[0] + a[2]) / s, (c[1] + b[2]) / s, s / 4, (a[1] - b[0]) / s];
}
function qslerp(a: Q, b: Q, t: number): Q {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const c = Math.min(1, Math.abs(d)), th = Math.acos(c), s = Math.sin(th);
  const w0 = s < 1e-6 ? 1 - t : Math.sin((1 - t) * th) / s;
  const w1 = (s < 1e-6 ? t : Math.sin(t * th) / s) * (d < 0 ? -1 : 1);
  return [0, 1, 2, 3].map((i) => a[i] * w0 + b[i] * w1) as Q;
}
/** FirstPersonArmPose.eulerZYX (:63-71). */
function eulerZYX(q: Q): NumVec3 {
  const [x, y, z, w] = q;
  const m00 = 1 - 2 * (y * y + z * z), m01 = 2 * (x * y + w * z), m02 = 2 * (x * z - w * y);
  const ry = Math.asin(Math.max(-1, Math.min(1, -m02)));
  if (Math.abs(m02) > 0.99999) return [0, ry, Math.atan2(-2 * (x * y - w * z), 1 - 2 * (x * x + z * z))];
  return [Math.atan2(2 * (y * z + w * x), 1 - 2 * (x * x + y * y)), ry, Math.atan2(m01, m00)];
}
const smooth = (from: number, to: number, x: number) => { const t = Math.max(0, Math.min(1, (x - from) / (to - from))); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------- the arm

/** A bone as the suit renderer holds it: rotation in suit radians (x, y, z), offset in the bone's own px (x is negated when drawn). */
export interface SuitPose { rot: NumVec3; pos: NumVec3; scale: NumVec3 }

/** The pose stack the suit arm is drawn under: vanilla's empty-hand transform, then PalladiumCompat.java:251-254. */
export function armStack(right: boolean): Mat4 {
  const f = right ? 1 : -1;
  return chain4(
    translate4(f * 0.64000005, -0.6, -0.71999997), rotate4("y", f * 45 * D2R),
    translate4(-f, 3.6, 3.5), rotate4("z", f * 120 * D2R), rotate4("x", 200 * D2R), rotate4("y", f * -135 * D2R), translate4(f * 5.6, 0, 0),
    translate4(0, 24 / 16, 0), scale4(-1, -1, 1), translate4(0, FP_TUNING.shoulderPullBack / 16, 0),
  );
}
/** The arm with no clip: vanilla's hand model at age 0 (arm.xRot = 0, the idle bob's 0.1 rad roll), written to the bone by PalladiumCompat.java:240. */
export const restArm = (right: boolean): SuitPose => ({ rot: [0, 0, right ? 0.1 : -0.1], pos: [0, 0, 0], scale: [1, 1, 1] });

export type FpMode = "convert" | "rest" | "raw" | "body-driven";

/** FirstPersonClipModes.classify (:64-85); a `_fp` clip is in the hand's own frame (FirstPersonClipArms.java:51). */
export function fpMode(anim: Animation): FpMode {
  if (anim.name.endsWith("_fp")) return "raw";
  const word = anim.node && getKey(anim.node, "first_person");
  if (word && word.t === "s") {
    const w = word.value.toLowerCase();
    return w === "rest" || w === "raw" ? w : "convert";
  }
  const bones = anim.node && getKey(anim.node, "bones");
  const body = isObj(bones) ? getKey(bones, "armorBody") : undefined;
  const rot = isObj(body) ? getKey(body, "rotation") : undefined;
  return largest(rot) >= FP_TUNING.bodyDrivenDeg ? "body-driven" : "convert";
}
/** FirstPersonClipModes.largest (:87-112). */
function largest(n: JNode | undefined): number {
  if (!n) return 0;
  if (n.t === "n") return Math.abs(n.value);
  if (n.t === "a") return Math.max(0, ...n.items.map(largest));
  if (isObj(n)) return Math.max(0, ...n.entries.filter((e) => e.key !== "easing" && e.key !== "lerp_mode").map((e) => largest(e.value)));
  return 0;
}

/** FirstPersonArmPose.convert (:31-60): the arm's body pose turned to point the same way from the camera. `q` = the arm's pose stack. */
export function convertArm(q: Mat4, rest: NumVec3, rot: NumVec3, pos: NumVec3, keep: number): SuitPose & { weight: number } {
  const T = FP_TUNING;
  const body = quatZYX(rot[0], rot[1], rot[2]);
  const dir = qrot(body, [0, -1, 0]);
  const angle = Math.acos(Math.max(-1, Math.min(1, -dir[1]))) / D2R;
  const weight = smooth(T.restFadeFromDeg, T.restFadeToDeg, angle) * (1 - smooth(T.towardViewerFrom, T.towardViewerTo, dir[2])) * Math.max(0, Math.min(1, keep));
  const frame = quatOf(q);
  const inverse: Q = [-frame[0], -frame[1], -frame[2], frame[3]];
  const out = eulerZYX(qslerp(quatZYX(rest[0], rest[1], rest[2]), qmul(inverse, body), weight));
  if (weight <= 0) return { rot: out, pos: [0, 0, 0], scale: [1, 1, 1], weight };
  const level = Math.sqrt(Math.max(0, 1 - dir[1] * dir[1]));
  const cam: NumVec3 = [
    (-pos[0] / 16) * weight,
    (pos[1] / 16) * weight + (T.viewPushY + T.levelPushY * level) * weight,
    Math.min(pos[2] / 16, T.maxTowardCamera) * weight + T.viewPushZ * weight,
  ];
  const b = qrot(inverse, cam);
  return { rot: out, pos: [-b[0] * 16, b[1] * 16, b[2] * 16], scale: [1, 1, 1], weight };
}

/**
 * The arm bone as it is drawn. `clip` = the clip's own values for the bone (file degrees / px; undefined channel = not keyed),
 * `geoRest` = the bone's rest rotation in the model (file degrees), which the controller adds to every rotation (model/anim/Animator.java:404-408).
 */
export function firstPersonArm(right: boolean, clip: BonePose | undefined, mode: FpMode, geoRest: NumVec3 = [0, 0, 0]): SuitPose {
  const rest = restArm(right);
  const suit = (v: NumVec3): NumVec3 => [-v[0] * D2R, -v[1] * D2R, v[2] * D2R];
  const turn = clip?.rotation ? suit(clip.rotation) : undefined;
  const base = suit(geoRest);
  const scale = clip?.scale ?? rest.scale;
  if (!turn && !clip?.position) return { ...rest, scale };
  const raw: SuitPose = { rot: turn ? [turn[0] + base[0], turn[1] + base[1], turn[2] + base[2]] : rest.rot, pos: clip?.position ?? rest.pos, scale };
  // FirstPersonArmConversion.java:62-86: a pose the clip leaves exactly at rest is not converted
  const driven = (a: NumVec3, b: NumVec3) => a.some((v, i) => Math.abs(v - b[i]) > 1e-5);
  const rd = driven(raw.rot, rest.rot), pd = driven(raw.pos, rest.pos);
  if (mode === "raw" || (!rd && !pd)) return raw;
  const keep = mode === "rest" ? 0 : mode === "body-driven" ? FP_TUNING.bodyDrivenKeep : 1;
  const c = convertArm(armStack(right), rest.rot, rd ? turn ?? [0, 0, rest.rot[2]] : [0, 0, 0], pd ? raw.pos : [0, 0, 0], keep);
  return { rot: c.rot, pos: c.pos, scale };
}

/** model/client/BoneTransforms.prepMatrixForBone (:70-76), px to blocks; `pivot` = file px. */
export function boneMatrix(p: SuitPose, pivot: NumVec3): Mat4 {
  const v: NumVec3 = [-pivot[0] / 16, pivot[1] / 16, pivot[2] / 16];
  return chain4(
    translate4(-p.pos[0] / 16, p.pos[1] / 16, p.pos[2] / 16), translate4(v[0], v[1], v[2]),
    rotate4("z", p.rot[2]), rotate4("y", p.rot[1]), rotate4("x", p.rot[0]), scale4(p.scale[0], p.scale[1], p.scale[2]), translate4(-v[0], -v[1], -v[2]),
  );
}

// ---------------------------------------------------------------- the held item

/** `display.firstperson_righthand` of an item model (translation px, rotation degrees). */
export interface ItemDisplay { rotation: NumVec3; translation: NumVec3; scale: NumVec3 }
export const NO_DISPLAY: ItemDisplay = { rotation: [0, 0, 0], translation: [0, 0, 0], scale: [1, 1, 1] };

export function readItemDisplay(model: unknown, slot = "firstperson_righthand"): ItemDisplay | undefined {
  const d = (model as { display?: Record<string, Partial<ItemDisplay>> } | null)?.display?.[slot];
  if (!d) return undefined;
  const v = (x: unknown, def: NumVec3): NumVec3 => (Array.isArray(x) && x.length >= 3 && x.every((n) => typeof n === "number") ? [x[0], x[1], x[2]] : def);
  // vanilla clamps: translation +-80 px, scale +-4 (ItemTransform.Deserializer)
  const clamp = (a: NumVec3, m: number) => a.map((n) => Math.max(-m, Math.min(m, n))) as NumVec3;
  return { rotation: v(d.rotation, [0, 0, 0]), translation: clamp(v(d.translation, [0, 0, 0]), 80), scale: clamp(v(d.scale, [1, 1, 1]), 4) };
}

/** Main-hand item with its model space in blocks: the arm's move from rest (only when the clip has that arm), `heldItem` turn, then the model's own display. */
export function heldItemMatrix(o: { arm?: SuitPose; pivot: NumVec3; turn?: NumVec3; display: ItemDisplay }): Mat4 {
  const move = o.arm
    ? chain4(armStack(true), boneMatrix(o.arm, o.pivot), invert4(boneMatrix(restArm(true), o.pivot)), invert4(armStack(true)))
    : mat4();
  const t = o.turn ?? [0, 0, 0], d = o.display;
  return chain4(
    move, translate4(0.56, -0.52, -0.71999997),
    rotate4("z", t[2] * D2R), rotate4("y", -t[1] * D2R), rotate4("x", -t[0] * D2R),
    translate4(d.translation[0] / 16, d.translation[1] / 16, d.translation[2] / 16),
    rotate4("x", d.rotation[0] * D2R), rotate4("y", d.rotation[1] * D2R), rotate4("z", d.rotation[2] * D2R),
    scale4(d.scale[0], d.scale[1], d.scale[2]),
    // ItemRenderer's -0.5 and ModelItemRenderer.java:65's +0.5 / 0.51 / +0.5
    translate4(0, 0.01, 0),
  );
}

/** FirstPersonClipArms.note (:42-50): which arms a clip moves. */
export function armsOf(anim: Animation): { left: boolean; right: boolean } {
  const n = [...anim.bones.keys()].map((b) => b.toLowerCase());
  return { left: n.some((b) => b.includes("leftarm")), right: n.some((b) => b.includes("rightarm")) };
}

/** The separate first-person clip of `name`: every move in the game names it `<clip>_fp` (animation(clip, { firstPerson: clip + "_fp" })). */
export const fpClipName = (name: string) => name + "_fp";
/** `capShield` -> `cap_shield`: the item a suit model's bone under `heldItem` stands for. */
export const itemIdOfBone = (bone: string) => bone.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
