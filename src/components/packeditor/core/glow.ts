/**
 * The glow: suit bones drawn again, glowing (`component.visual("thematic:glow", { ... })`, alias `thematic:eye_glow`, which
 * differs only in its defaults). Pure: the field table, the tint conversions, and what an options object resolves to for the
 * preview. The docs are Thematic's docs/script-api.json; `blend: "emissive"` is the suit's own texture at full brightness.
 */
import { readVisuals, setVisualOption, type OptionField, type VisualCall } from "./visuals";

export const GLOW_IDS = ["thematic:glow", "thematic:eye_glow"] as const;
export const GLOW_BLENDS = ["beacon", "translucent", "emissive"] as const;
export const GLOW_WHEN = ["active", "toggle"] as const;
/** What `thematic:eye_glow` changes: the options it sets itself. */
export const EYE_GLOW_DEFAULTS: Record<string, string | number> = { when: "toggle", alpha: 0.8 };

export const GLOW_FIELDS: OptionField[] = [
  { key: "bones", kind: "strings", group: "bones", dflt: ["armorHead"], doc: "the suit bones that glow ([\"armorHead\"]), each redrawn from the effect model's bone of the same name; \"all\" for every bone of the suit" },
  { key: "parent_bones", kind: "bool", group: "bones", dflt: false, doc: "true: each named bone is also drawn on the worn bone its parent in the effect model is named for, so a bone the suit lacks (a tiara under armorHead) still shows (false)" },
  { key: "shell", kind: "bool", group: "bones", dflt: false, doc: "true: lay the cubes over the worn bones as they stand rather than posing the effect bone again -- for an effect model that is the suit's own model" },
  { key: "model", kind: "text", group: "bones", dflt: "geo/armor/<ability id>.geo.json", doc: "the effect model, e.g. \"geo/armor/hand_glow.geo.json\" (geo/armor/<ability id>.geo.json)" },
  { key: "texture", kind: "text", group: "bones", dflt: "textures/armor/beam.png", doc: "the beacon-beam texture it is drawn in (\"textures/armor/beam.png\"); with blend translucent, the texture of the translucent layer (none: the suit's own texture)" },
  { key: "blend", kind: "enum", group: "look", options: GLOW_BLENDS, dflt: "beacon", doc: "how it is laid over the suit: beacon (default), a full-bright beacon-beam glow; translucent, drawn like the suit itself at its light -- in a translucent layer of the texture when the suit's assets or texture name one, else in the suit's own texture -- for a prop the move puts on the suit (Wrecking Ball's ball); emissive, the suit's own texture at full brightness, ordinary blending, darkened by the tint, never washing out to white" },
  { key: "tint", kind: "tint", group: "look", doc: "[r, g, b] it is tinted with, each 0 to 1 ([1, 1, 1], untinted)" },
  { key: "alpha", kind: "num", group: "look", dflt: 1, step: 0.05, min: 0, max: 1, doc: "how opaque it is while lit, 0 to 1 (1)" },
  { key: "scale", kind: "num", group: "look", dflt: 1, step: 0.05, min: 0, doc: "how much larger than the bone it is drawn (1)" },
  { key: "scroll", kind: "num", group: "look", dflt: 0, step: 0.01, doc: "how much of the texture it scrolls through per tick, e.g. 0.03 (0, still)" },
  { key: "when", kind: "enum", group: "when", options: GLOW_WHEN, dflt: "active", doc: "what lights it at alpha: \"active\" (default), while the ability is active; \"toggle\", while its wheel switch is on; {flag: key}, while that set_flag flag is set (shown read-only here)" },
  { key: "toggle", kind: "text", group: "when", doc: "with when \"toggle\": the switch that lights it (the one named after the ability)" },
  { key: "bright_while_active", kind: "json", group: "more", doc: "ability ids whose running lights it fully, whatever when says, e.g. [\"solar_fury\"]" },
  { key: "fade_with_gauge", kind: "json", group: "more", doc: "{of: ability id, over: seconds}: lit by that ability's gauge, fully at over seconds and fading out as it empties (when's alpha wins while when holds)" },
  { key: "ramp", kind: "json", group: "more", doc: "for a glow an effect visual draws (effect_visuals' suit_visual): {ticks: [from, to], alpha: [a, b], scale: [a, b]} over the effect's remaining ticks" },
  { key: "bones_by_flag", kind: "json", group: "more", doc: "{flag: [bones]}: which bones glow follows the wearer's flags (set_flag) -- each set flag's list, instead of bones; none set, none glow" },
];

/** The table for one visual id: `thematic:eye_glow` shows its own defaults for when and alpha. */
export const glowFields = (id: string): OptionField[] => (id === "thematic:eye_glow" ? GLOW_FIELDS.map((f) => (f.key in EYE_GLOW_DEFAULTS ? { ...f, dflt: EYE_GLOW_DEFAULTS[f.key] } : f)) : GLOW_FIELDS);

export type GlowVisual = VisualCall;
export const readGlowVisuals = (src: string): GlowVisual[] => readVisuals(src, GLOW_IDS);
/** Set (or with `undefined`, remove) one option of the n-th glow visual (see setVisualOption). */
export const setGlowOption = (src: string, index: number, key: string, value: unknown): string => setVisualOption(src, GLOW_IDS, index, key, value);

// ---------------------------------------------------------------- tint

export type Tint = [number, number, number];
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
/** An [r, g, b] of three numbers, each clamped to 0..1; null for anything else. */
export const readTint = (v: unknown): Tint | null => (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? (v.map(clamp01) as Tint) : null);
/** The `#RRGGBB` of a 0..1 triple. */
export const tintToHex = (t: Tint): string => "#" + t.map((c) => Math.round(clamp01(c) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
/** The 0..1 triple of a `#RRGGBB` (`#AARRGGBB` loses the alpha), to three decimals. */
export function hexToTint(hex: string): Tint {
  const h = hex.replace(/^#/, "").slice(-6).padStart(6, "0");
  return [0, 2, 4].map((i) => Math.round((parseInt(h.slice(i, i + 2), 16) / 255) * 1000) / 1000) as Tint;
}

// ---------------------------------------------------------------- what is drawn

export interface GlowLook {
  /** the glowing bones, or "all" */
  bones: string[] | "all";
  blend: string;
  tint: Tint;
  alpha: number;
}

/** What the preview draws: each option as written, else the default (bones: armorHead; tint: white). */
export function glowLook(opts: Record<string, unknown>): GlowLook {
  const names = Array.isArray(opts.bones) ? opts.bones.filter((b): b is string => typeof b === "string" && b !== "") : typeof opts.bones === "string" && opts.bones !== "all" && opts.bones !== "" ? [opts.bones] : [];
  return {
    bones: opts.bones === "all" ? "all" : names.length ? names : ["armorHead"],
    blend: typeof opts.blend === "string" && opts.blend ? opts.blend : "beacon",
    tint: readTint(opts.tint) ?? [1, 1, 1],
    alpha: typeof opts.alpha === "number" && Number.isFinite(opts.alpha) ? clamp01(opts.alpha) : 1,
  };
}
