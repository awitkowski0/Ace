/**
 * The energy loop: a glowing, lumpy tube swept along a cubic curve from `from` to `to` on a bone, mirrored to both sides
 * (`component.visual("thematic:energy_loop", { ... })`). Pure: the field table, and the curve and look an options object
 * resolves to for the preview. Points are in .geo.json pixels with x as written in the file (the head pivots at [0, 24, 0],
 * the face front is at z of about -4.2); the preview converts them with `fileToScene`.
 */
import { hexColor } from "./beam";
import { CRACKLE_WHEN } from "./crackle";
import { readVisuals, setVisualOption, type OptionField, type VisualCall } from "./visuals";

export type V3 = [number, number, number];

export const ENERGY_LOOP_DEFAULTS = {
  bone: "armorHead", mirror: true, from: [2.2, 24.6, -4.2] as V3, out: [9, -1, 1] as V3, to: [3.6, 28, -4.2] as V3, back: [8, 8, 1] as V3, width: 1.2, glow: 2.2, bloom: 3, glowAlpha: 0.8, lit: false, lumps: 7, lumpiness: 0.6, flow: 1.5, sway: 0.3,
  coreColor: "#FF6A5A", color: "#E0162B", alpha: 1,
};
const D = ENERGY_LOOP_DEFAULTS;

export const ENERGY_LOOP_FIELDS: OptionField[] = [
  { key: "bone", kind: "text", group: "where", dflt: D.bone, doc: "the suit bone the loop is drawn on, by name (armorHead)" },
  { key: "when", kind: "enum", group: "where", options: CRACKLE_WHEN, dflt: "active", doc: "when it shows: while the move is active, while its key is held, or always (active)" },
  { key: "mirror", kind: "bool", group: "where", dflt: D.mirror, doc: "also draw it on the other side, with X mirrored (true)" },
  { key: "from", kind: "vec3", group: "curve", dflt: D.from, step: 0.1, doc: "where the loop starts, in .geo.json pixels (the curve's first point; 2.2, 24.6, -4.2)" },
  { key: "out", kind: "vec3", group: "curve", dflt: D.out, step: 0.1, doc: "the first control point, as an offset from `from` (9, -1, 1)" },
  { key: "to", kind: "vec3", group: "curve", dflt: D.to, step: 0.1, doc: "where the loop ends (the curve's last point; 3.6, 28, -4.2)" },
  { key: "back", kind: "vec3", group: "curve", dflt: D.back, step: 0.1, doc: "the second control point, as an offset from `to` (8, 8, 1)" },
  { key: "width", kind: "num", group: "look", dflt: D.width, step: 0.1, min: 0, doc: "the tube's width in pixels (1.2)" },
  { key: "glow", kind: "num", group: "look", dflt: D.glow, step: 0.1, min: 0, doc: "the glow's width, as a multiple of width (2.2)" },
  { key: "bloom", kind: "num", group: "look", dflt: D.bloom, step: 1, min: 0, doc: "soft glow shells round the glow (3)" },
  { key: "glowAlpha", kind: "num", group: "look", dflt: D.glowAlpha, step: 0.05, min: 0, max: 1, doc: "how strong the glow and bloom are, 0 to 1 (0.8)" },
  { key: "lumps", kind: "num", group: "look", dflt: D.lumps, step: 1, min: 0, doc: "how many lumps the tube has along its length (7)" },
  { key: "lumpiness", kind: "num", group: "look", dflt: D.lumpiness, step: 0.05, min: 0, max: 1, doc: "how much the lumps swell and pinch the tube, 0 to 1 (0.6)" },
  { key: "flow", kind: "num", group: "look", dflt: D.flow, step: 0.1, doc: "lumps per second travelling along the tube (1.5)" },
  { key: "sway", kind: "num", group: "look", dflt: D.sway, step: 0.1, min: 0, doc: "how far the tube wobbles, in pixels (0.3)" },
  { key: "coreColor", kind: "color", group: "look", dflt: D.coreColor, doc: "the tube's colour (#FF6A5A)" },
  { key: "color", kind: "color", group: "look", dflt: D.color, doc: "the glow's colour (#E0162B)" },
  { key: "lit", kind: "bool", group: "look", dflt: D.lit, doc: "the tube is drawn as a flat lit colour, like the suit's texture, instead of full-bright like a beam; the glow is dimmed by the light (false)" },
  { key: "alpha", kind: "num", group: "look", dflt: D.alpha, step: 0.05, min: 0, max: 1, doc: "opacity, 0 to 1 (1)" },
];

export type EnergyLoopVisual = VisualCall;
export const readEnergyLoopVisuals = (src: string): EnergyLoopVisual[] => readVisuals(src, "thematic:energy_loop");
/** Set (or with `undefined`, remove) one option of the n-th energy loop visual (see setVisualOption). */
export const setEnergyLoopOption = (src: string, index: number, key: string, value: unknown): string => setVisualOption(src, "thematic:energy_loop", index, key, value);

// ---------------------------------------------------------------- what is drawn

const vec3 = (v: unknown): V3 | null => (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? (v as V3) : null);
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** The curve's four control points in file pixels, P0 = from, P1 = from + out, P2 = to + back, P3 = to; each option as written, else its default. */
export function loopControls(opts: Record<string, unknown>): [V3, V3, V3, V3] {
  const from = vec3(opts.from) ?? D.from, to = vec3(opts.to) ?? D.to;
  return [from, add(from, vec3(opts.out) ?? D.out), add(to, vec3(opts.back) ?? D.back), to];
}

/** The curves to draw, in file pixels: the loop, and with `mirror` (on unless false) its copy with X negated. */
export function loopCurves(opts: Record<string, unknown>): Array<[V3, V3, V3, V3]> {
  const c = loopControls(opts);
  const mirror = typeof opts.mirror === "boolean" ? opts.mirror : D.mirror;
  return mirror ? [c, c.map((p): V3 => [-p[0], p[1], p[2]]) as [V3, V3, V3, V3]] : [c];
}

/** A point of the cubic Bézier through `c` at `t` (0 to 1). */
export function bezierPoint(c: readonly [V3, V3, V3, V3], t: number): V3 {
  const u = 1 - t;
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [0, 1, 2].map((i) => c[0][i] * w[0] + c[1][i] * w[1] + c[2][i] * w[2] + c[3][i] * w[3]) as V3;
}

export interface EnergyLoopLook { width: number; glow: number; bloom: number; glowAlpha: number; lit: boolean; lumps: number; lumpiness: number; coreColor: string; color: string; alpha: number }
const num = (v: unknown, d: number, lo = 0, hi = Infinity) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** The look an options object resolves to: each option as written, else the default. */
export function energyLoopLook(opts: Record<string, unknown>): EnergyLoopLook {
  return {
    width: num(opts.width, D.width), glow: num(opts.glow, D.glow), bloom: Math.round(num(opts.bloom, D.bloom)), glowAlpha: num(opts.glowAlpha, D.glowAlpha, 0, 1), lit: typeof opts.lit === "boolean" ? opts.lit : D.lit,
    lumps: Math.round(num(opts.lumps, D.lumps)), lumpiness: num(opts.lumpiness, D.lumpiness, 0, 1),
    coreColor: hexColor(opts.coreColor) ?? D.coreColor, color: hexColor(opts.color) ?? D.color, alpha: num(opts.alpha, D.alpha, 0, 1),
  };
}

/**
 * The tube's radius at `t` (0 to 1) as a multiple of `width / 2`, as the game draws it: lumps swelling along it, `lumpiness`
 * deep, drifting with `phase` (flow x seconds; 0 for a still frame), and closing to a point at both ends.
 */
export const lumpFactor = (look: Pick<EnergyLoopLook, "lumps" | "lumpiness">, t: number, phase = 0): number =>
  (1 + look.lumpiness * Math.abs(Math.sin(Math.PI * (look.lumps * t - phase))) ** 0.6) * Math.max(0, Math.sin(Math.PI * t)) ** 0.35;
