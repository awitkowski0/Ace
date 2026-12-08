/**
 * Finding and editing the option literal of `component.visual("<id>", { ... })` calls in an ability script, for any visual id
 * (beam.ts and crackle.ts are the per-visual field tables on top). Pure; every edit is a minimal change of the literal.
 */
import { applyEdits, entry, jsSource, objArg, plain, preferredQuote, scanCalls, setProp, strArg, type JsCall, type JsObj, type JsValue, type TextEdit } from "./jsdsl";
import { parseAnchor, type AnchorSpec } from "./anchors";

export interface VisualCall {
  /** the visual id as written (one of several when a panel serves aliases) */
  id: string;
  /** index among the file's `visual("<id>", ...)` calls */
  index: number;
  /** 1-based line */
  line: number;
  /** the options that are plain literals */
  opts: Record<string, unknown>;
  /** the options that are expressions (a constant, a call), or lists / objects holding one: key -> source, read-only here. A nested object's expressions are `parent.key`. */
  raw: Record<string, string>;
  from: AnchorSpec[];
  /** an object literal (or no options at all) we can edit; false when the options are a variable */
  editable: boolean;
}

/** `tint`: an [r, g, b] of 0 to 1 shown as a colour and as numbers. `json`: any plain data, shown read-only (and only when the script sets it). */
export type OptionKind = "num" | "range" | "color" | "colors" | "text" | "strings" | "enum" | "enums" | "bool" | "vec3" | "tint" | "json";
/** One option of a visual as the inspector shows it (crackle.ts and energyLoop.ts hold the tables). */
export interface OptionField {
  /** the option's name */
  key: string;
  kind: OptionKind;
  /** the docs' text, shown as the tooltip */
  doc: string;
  /** the default when the script leaves it out */
  dflt?: number | boolean | string | [number, number] | [number, number, number] | string[];
  options?: readonly string[];
  step?: number;
  min?: number;
  max?: number;
  /** the inspector section it sits in */
  group: string;
  /** only a beam's nested crackle uses it */
  beamOnly?: boolean;
}

/** A point written in .geo.json pixels (x as in the file) in the rig's scene space, where x is negated (rigView `sceneVec`). */
export const fileToScene = (p: readonly [number, number, number]): [number, number, number] => [-p[0], p[1], p[2]];

/** The `visual(...)` calls with this id, or with any of these ids (aliases of one visual), in source order. */
export function visualCalls(src: string, id: string | readonly string[]): Array<{ call: JsCall; obj?: JsObj }> {
  const ids = typeof id === "string" ? [id] : id;
  return scanCalls(src).filter((c) => c.method === "visual" && ids.includes(strArg(c) ?? "")).map((call) => ({ call, obj: objArg(call) }));
}

/** An expression, or a list holding one: not plain data. */
const opaque = (v: JsValue): boolean => v.t === "other" || v.t === "fn" || (v.t === "arr" && v.items.some(opaque));

export function readVisuals(src: string, id: string | readonly string[]): VisualCall[] {
  return visualCalls(src, id).map(({ call, obj }, index) => {
    const raw: Record<string, string> = {};
    const span = (v: { s: number; e: number }) => src.slice(v.s, v.e);
    for (const e of obj?.entries ?? []) {
      if (opaque(e.value)) raw[e.key] = span(e.value);
      else if (e.value.t === "obj") for (const s of e.value.entries) if (opaque(s.value)) raw[`${e.key}.${s.key}`] = span(s.value);
    }
    const fromRaw = plain(entry(obj, "from")?.value);
    const list = Array.isArray(fromRaw) ? fromRaw : fromRaw === undefined ? [] : [fromRaw];
    return {
      id: strArg(call) ?? "",
      index,
      line: src.slice(0, call.s).split("\n").length,
      opts: (plain(obj) ?? {}) as Record<string, unknown>,
      raw,
      from: list.map(parseAnchor).filter((a): a is AnchorSpec => !!a),
      editable: !!obj || call.args.length <= 1,
    };
  });
}

/**
 * Set (or with `undefined`, remove) one option of the n-th `visual(id)`: a minimal edit of its object literal. A visual with
 * no options gets `, { key: value }`; removing the last option removes the whole object. Unchanged when the options are not a
 * literal.
 */
export function setVisualOption(src: string, id: string | readonly string[], index: number, key: string, value: unknown): string {
  const x = visualCalls(src, id)[index];
  if (!x) return src;
  if (!x.obj) {
    if (value === undefined || x.call.args.length > 1) return src;
    const first = x.call.args[0];
    return applyEdits(src, [{ s: first.e, e: first.e, text: `, { ${key}: ${jsSource(value, preferredQuote(src))} }` }]);
  }
  const only = x.obj.entries.length === 1 && x.obj.entries[0].key === key;
  if (value === undefined && only) {
    const prev = x.call.args[x.call.args.indexOf(x.obj) - 1];
    const e: TextEdit = { s: prev ? prev.e : x.obj.s, e: x.obj.e, text: "" };
    return applyEdits(src, [e]);
  }
  return applyEdits(src, [setProp(src, x.obj, key, value)]);
}

/**
 * Set (or remove) `key` inside the object option `parent` (`crackle: { count: 6 }`) of the n-th `visual(id)`. A missing
 * `parent`, or a literal one (`true`), becomes an object when a key is set. Removing the last key leaves `parent: <whenEmpty>`
 * (`true` for `crackle`), or removes `parent` when `whenEmpty` is undefined. Unchanged when `parent` is an expression.
 */
export function setVisualSubOption(src: string, id: string | readonly string[], index: number, parent: string, key: string, value: unknown, whenEmpty?: unknown): string {
  const x = visualCalls(src, id)[index];
  if (!x) return src;
  const e = entry(x.obj, parent);
  if (!e) return value === undefined ? src : setVisualOption(src, id, index, parent, { [key]: value });
  const v = e.value;
  if (v.t === "obj") {
    if (value === undefined && v.entries.length === 1 && v.entries[0].key === key) {
      return whenEmpty === undefined ? setVisualOption(src, id, index, parent, undefined) : applyEdits(src, [{ s: v.s, e: v.e, text: jsSource(whenEmpty, preferredQuote(src)) }]);
    }
    return applyEdits(src, [setProp(src, v, key, value)]);
  }
  if (v.t === "lit") return value === undefined ? src : applyEdits(src, [{ s: v.s, e: v.e, text: jsSource({ [key]: value }, preferredQuote(src)) }]);
  return src;
}
