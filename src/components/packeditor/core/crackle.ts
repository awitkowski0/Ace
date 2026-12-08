/**
 * The crackle look: dark Kirby-style dots on a suit's bones (`component.visual("thematic:crackle", { ... })`) and along a
 * beam (`component.visual("thematic:beam", { crackle: true | { ... } })`). The look options are the same in both; the bone
 * ones (`bones`, `when`, `faces`, `within`, `tolerance`, `focus`, `float`) belong to the visual alone, `spread` and `drift` to the beam alone.
 * Pure: the field tables, and what an options object resolves to for the preview.
 */
import { hexColor } from "./beam";
import { readVisuals, setVisualOption, setVisualSubOption, type OptionField, type VisualCall } from "./visuals";

export type CrackleField = OptionField;

export const CRACKLE_WHEN = ["active", "held", "always"] as const;
export const CRACKLE_FACES = ["north", "south", "east", "west", "up", "down"] as const;
export const CRACKLE_DEFAULTS = {
  colors: ["#0A0204"], count: 4, size: [0.03, 0.08] as [number, number], life: [0.25, 0.6] as [number, number],
  satellites: 2, spread: 0.12, drift: 0, float: 0, alpha: 1, emissive: true, tolerance: 0.18, focusGrow: 1.6, focusReach: 3,
};

/** The options both crackles share (a visual's, and a beam's nested `crackle`). */
export const CRACKLE_LOOK_FIELDS: CrackleField[] = [
  { key: "colors", kind: "colors", group: "look", dflt: CRACKLE_DEFAULTS.colors, doc: "the dot colours, one picked per dot (#0A0204)" },
  { key: "count", kind: "num", group: "look", dflt: CRACKLE_DEFAULTS.count, step: 1, min: 0, doc: "dots per bone; on a beam, per block of its length (4)" },
  { key: "size", kind: "range", group: "look", dflt: CRACKLE_DEFAULTS.size, step: 0.005, min: 0, doc: "a dot's width in blocks: one number, or [min, max] (0.03 to 0.08)" },
  { key: "life", kind: "range", group: "look", dflt: CRACKLE_DEFAULTS.life, step: 0.05, min: 0, doc: "how long a dot lasts in seconds: one number, or [min, max] (0.25 to 0.6)" },
  { key: "satellites", kind: "num", group: "look", dflt: CRACKLE_DEFAULTS.satellites, step: 1, min: 0, doc: "small dots round each dot (2)" },
  { key: "spread", kind: "num", group: "look", dflt: CRACKLE_DEFAULTS.spread, step: 0.01, min: 0, beamOnly: true, doc: "beam only: how far from the beam's axis the dots scatter, in blocks (0.12)" },
  { key: "drift", kind: "num", group: "look", dflt: CRACKLE_DEFAULTS.drift, step: 0.5, beamOnly: true, doc: "beam only: blocks per second the dots travel out along the beam while they live (0)" },
  { key: "alpha", kind: "num", group: "look", dflt: CRACKLE_DEFAULTS.alpha, step: 0.05, min: 0, max: 1, doc: "the dots' opacity, 0 to 1 (1)" },
  { key: "emissive", kind: "bool", group: "look", dflt: CRACKLE_DEFAULTS.emissive, doc: "drawn at full brightness, not shaded by the light (true)" },
];

export const CRACKLE_FIELDS: CrackleField[] = [
  { key: "bones", kind: "strings", group: "where", doc: "the suit bones the dots sit on, by name, e.g. LeftEye, RightEye, mouth" },
  { key: "when", kind: "enum", group: "where", options: CRACKLE_WHEN, dflt: "active", doc: "when they show: while the move is active, while its key is held, or always (active)" },
  { key: "faces", kind: "enums", group: "where", options: CRACKLE_FACES, doc: "which faces of the bones' cubes get dots (all six)" },
  { key: "within", kind: "colors", group: "mask", doc: "a colour, or a list of them: dots only where the suit's texture is that colour, wholly inside it" },
  { key: "tolerance", kind: "num", group: "mask", dflt: CRACKLE_DEFAULTS.tolerance, step: 0.01, min: 0, max: 1, doc: "how far a texel may be from a within colour and still match, 0 to 1 (0.18)" },
  ...CRACKLE_LOOK_FIELDS.filter((f) => !f.beamOnly),
  { key: "float", kind: "num", group: "look", dflt: CRACKLE_DEFAULTS.float, step: 0.1, min: 0, doc: "suit only: Blockbench pixels the dots hang off the bone's faces, as tiny balls (0)" },
];

/** The visual's nested `focus` object: dots swell near a point of the model. */
export const CRACKLE_FOCUS_FIELDS: CrackleField[] = [
  { key: "at", kind: "vec3", group: "focus", step: 0.1, doc: "the point the dots swell near, in .geo.json pixels (x as written in the file)" },
  { key: "grow", kind: "num", group: "focus", dflt: CRACKLE_DEFAULTS.focusGrow, step: 0.1, min: 0, doc: "how much bigger the dots get at the point (1.6)" },
  { key: "reach", kind: "num", group: "focus", dflt: CRACKLE_DEFAULTS.focusReach, step: 0.5, min: 0, doc: "how far from the point the swelling reaches, in pixels (3)" },
];

export type CrackleVisual = VisualCall;
export const readCrackleVisuals = (src: string): CrackleVisual[] => readVisuals(src, "thematic:crackle");
/** Set (or remove) one key of the n-th crackle visual's `focus` object; the object goes when its last key does (see setVisualSubOption). */
export const setCrackleFocus = (src: string, index: number, key: string, value: unknown): string => setVisualSubOption(src, "thematic:crackle", index, "focus", key, value);
/** Set (or with `undefined`, remove) one option of the n-th crackle visual (see setVisualOption). */
export const setCrackleOption = (src: string, index: number, key: string, value: unknown): string => setVisualOption(src, "thematic:crackle", index, key, value);

// ---------------------------------------------------------------- what is drawn

export interface CrackleLook {
  colors: string[];
  count: number;
  /** blocks */
  size: [number, number];
  /** seconds */
  life: [number, number];
  satellites: number;
  /** blocks (a beam's crackle) */
  spread: number;
  /** blocks per second along the beam (a beam's crackle) */
  drift: number;
  /** Blockbench pixels off the bone's faces (a suit's crackle) */
  float: number;
  alpha: number;
  emissive: boolean;
}

const list = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
/** The `#RRGGBB` colours of a colour or a list of them; anything else is dropped. */
export const crackleColors = (v: unknown): string[] => list(v).map(hexColor).filter((c): c is string => c !== null);
/** The strings of a string or a list of them; anything else is dropped. */
export const crackleStrings = (v: unknown): string[] => list(v).filter((s): s is string => typeof s === "string" && s !== "");

const finite = (v: unknown, d: number, lo = 0, hi = Infinity) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
/** A number, or a [min, max] pair (sorted); the default for anything else. */
export function crackleRange(v: unknown, d: [number, number]): [number, number] {
  if (typeof v === "number" && Number.isFinite(v)) return [Math.max(0, v), Math.max(0, v)];
  if (Array.isArray(v) && v.length >= 2 && typeof v[0] === "number" && typeof v[1] === "number") return [Math.max(0, Math.min(v[0], v[1])), Math.max(0, v[0], v[1])];
  return d;
}

/** The look an options object resolves to: each option as written, else the default. */
export function crackleLook(opts: Record<string, unknown>): CrackleLook {
  const colors = crackleColors(opts.colors);
  return {
    colors: colors.length ? colors : CRACKLE_DEFAULTS.colors,
    count: Math.round(finite(opts.count, CRACKLE_DEFAULTS.count)),
    size: crackleRange(opts.size, CRACKLE_DEFAULTS.size),
    life: crackleRange(opts.life, CRACKLE_DEFAULTS.life),
    satellites: Math.round(finite(opts.satellites, CRACKLE_DEFAULTS.satellites)),
    spread: finite(opts.spread, CRACKLE_DEFAULTS.spread),
    drift: finite(opts.drift, CRACKLE_DEFAULTS.drift, -Infinity),
    float: finite(opts.float, CRACKLE_DEFAULTS.float),
    alpha: finite(opts.alpha, CRACKLE_DEFAULTS.alpha, 0, 1),
    emissive: typeof opts.emissive === "boolean" ? opts.emissive : CRACKLE_DEFAULTS.emissive,
  };
}

/** A beam's `crackle` option as an options object: `true` is all defaults, an object is itself, anything else (absent, false) is off. */
export const beamCrackleOpts = (v: unknown): Record<string, unknown> | null => (v === true ? {} : v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Where a crackle visual puts its dots: the bones it names and the cube faces it allows (all six by default). */
export function crackleTarget(opts: Record<string, unknown>): { bones: string[]; faces: string[] } {
  const faces = crackleStrings(opts.faces).filter((f) => (CRACKLE_FACES as readonly string[]).includes(f));
  return { bones: crackleStrings(opts.bones), faces: faces.length ? faces : [...CRACKLE_FACES] };
}

/** How much a dot `dist` px from the focus point swells: `grow` at the point, easing (smoothstep) to 1 at `reach`. */
export function focusScale(f: { grow: number; reach: number }, dist: number): number {
  if (!(f.reach > 0)) return 1;
  const t = Math.max(0, 1 - dist / f.reach);
  return 1 + (f.grow - 1) * t * t * (3 - 2 * t);
}

export interface CrackleFocus { at: [number, number, number]; grow: number; reach: number }
/** A visual's `focus` option as the preview draws it; null when it has no usable `at`. */
export function crackleFocus(v: unknown): CrackleFocus | null {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const at = o?.at;
  if (!o || !Array.isArray(at) || at.length !== 3 || !at.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return { at: at as [number, number, number], grow: finite(o.grow, CRACKLE_DEFAULTS.focusGrow), reach: finite(o.reach, CRACKLE_DEFAULTS.focusReach) };
}
