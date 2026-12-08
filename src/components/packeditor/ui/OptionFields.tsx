/**
 * Fields for a visual's options, one per entry of an `OptionField` table (the crackle, beam-crackle, energy-loop and glow panels):
 * the widget follows the field's kind, an empty box removes the key and shows the default, a × resets a value the script sets.
 */
import type { ReactNode } from "react";
import { hexColor } from "../core/beam";
import { crackleColors, crackleStrings } from "../core/crackle";
import { hexToTint, readTint, tintToHex } from "../core/glow";
import type { OptionField } from "../core/visuals";
import { BoolField, ColorField, ColorListField, EnumField, NumberField, RangeField, StringListField, TextField, Vec3Field, type Range } from "./widgets";

/** One field per entry of `fields`, editing the options object `opts` (its expressions, read-only, in `raw`) through `set`. */
export function OptionFields({ fields, opts, raw, set, tid, suggest }: {
  fields: OptionField[];
  opts: Record<string, unknown>;
  raw: Record<string, string>;
  set: (key: string, value: unknown, live?: boolean) => void;
  /** test id prefix; a field's is `<tid>-<key>` */
  tid: string;
  /** names offered by the bones field */
  suggest?: readonly string[];
}) {
  const row = (f: OptionField): ReactNode => {
    const own = opts[f.key];
    const testId = `${tid}-${f.key}`;
    const clear = () => set(f.key, undefined);
    // a read-only row: an expression in the script, or data this panel doesn't edit (a `json` field, or an object where a choice goes)
    const ro = (text: string, why: string, removable: boolean) => (
      <div className="pe-bf" key={f.key} data-testid={testId}>
        <div className="pe-bf-w"><div className="pe-row"><div className="pe-row-l" title={f.doc}>{f.key}</div><div className="pe-row-r pe-ro" title={why}>{text}</div></div></div>
        {removable ? <button className="pe-link pe-bf-x" title="Remove it from the script" onClick={clear}>×</button> : <span className="pe-bf-x" />}
      </div>
    );
    if (raw[f.key] !== undefined) return ro(raw[f.key], "An expression in the script: edit it in the code pane", false);
    if (f.kind === "json") return own === undefined ? null : ro(JSON.stringify(own), "Edit it in the code pane", true);
    if (f.kind === "enum" && own !== null && typeof own === "object") return ro(JSON.stringify(own), "Edit it in the code pane", true);
    let w: ReactNode;
    if (f.kind === "num") {
      w = <NumberField label={f.key} value={typeof own === "number" ? own : undefined} placeholder={f.dflt as number} step={f.step} min={f.min} max={f.max} doc={f.doc} testId={testId} onChange={(v, l) => set(f.key, v, l)} onClear={clear} />;
    } else if (f.kind === "range") {
      const cur: Range | undefined = typeof own === "number" ? own : Array.isArray(own) && own.length === 2 && own.every((n) => typeof n === "number") ? (own as [number, number]) : undefined;
      w = <RangeField label={f.key} value={cur} placeholder={f.dflt as [number, number]} step={f.step} min={f.min} max={f.max} doc={f.doc} testId={testId} onChange={(v, l) => set(f.key, v, l)} onClear={clear} />;
    } else if (f.kind === "colors") {
      const cur = own === undefined ? [] : crackleColors(own);
      // a single colour written as a plain string stays one
      w = <ColorListField label={f.key} value={cur.length ? cur : undefined} dflt={f.dflt as string[] | undefined} doc={f.doc} testId={testId} onChange={(v, l) => set(f.key, v && typeof own === "string" && v.length === 1 ? v[0] : v, l)} />;
    } else if (f.kind === "strings" || f.kind === "enums") {
      const cur = crackleStrings(own);
      // one name written as a plain string (`bones: "all"`) stays one
      w = <StringListField label={f.key} value={cur.length ? cur : undefined} options={f.kind === "enums" ? f.options : undefined} suggest={f.key === "bones" ? suggest : undefined} placeholder={f.key === "bones" ? (Array.isArray(f.dflt) ? (f.dflt as string[]).join(", ") : "LeftEye, RightEye") : undefined} doc={f.doc} testId={testId} onChange={(v, l) => set(f.key, v && typeof own === "string" && v.length === 1 ? v[0] : v, l)} />;
    } else if (f.kind === "vec3") {
      const cur = Array.isArray(own) && own.length === 3 && own.every((n) => typeof n === "number") ? (own as [number, number, number]) : undefined;
      w = <Vec3Field label={f.key} value={cur ?? (f.dflt as [number, number, number] | undefined) ?? [0, 0, 0]} dim={cur === undefined && f.dflt !== undefined} step={f.step} doc={f.doc} testId={testId} onChange={(v, l) => set(f.key, v, l)} />;
    } else if (f.kind === "tint") {
      // an [r, g, b] of 0 to 1: a colour picker converting to and from it, and the raw numbers
      const cur = readTint(own) ?? undefined;
      w = (
        <>
          <ColorField label={f.key} value={cur && tintToHex(cur)} dflt="#FFFFFF" doc={f.doc} testId={testId} onChange={(v, l) => set(f.key, hexToTint(v), l)} />
          <Vec3Field label="rgb" value={cur ?? [1, 1, 1]} dim={cur === undefined} axes={["r", "g", "b"]} step={0.01} doc="the same tint as numbers, each 0 to 1" testId={testId + "-rgb"}
            onChange={(v, l) => set(f.key, v.map((n) => Math.min(1, Math.max(0, n))), l)} />
        </>
      );
    } else if (f.kind === "color") {
      w = <ColorField label={f.key} value={own === undefined ? undefined : hexColor(own) ?? undefined} dflt={f.dflt as string | undefined} doc={f.doc} testId={testId} onChange={(v, l) => set(f.key, v, l)} />;
    } else if (f.kind === "text") {
      w = <TextField label={f.key} value={typeof own === "string" ? own : undefined} mono placeholder={f.dflt as string | undefined} doc={f.doc} testId={testId} onChange={(v) => set(f.key, v === "" ? undefined : v)} />;
    } else if (f.kind === "enum") {
      w = <EnumField label={f.key} value={typeof own === "string" ? own : undefined} options={f.options!} allowEmpty={f.dflt === undefined ? "(default)" : `(${f.dflt})`} doc={f.doc} testId={testId} onChange={(v) => set(f.key, v)} />;
    } else {
      w = <BoolField label={f.key} value={typeof own === "boolean" ? own : undefined} dflt={f.dflt as boolean | undefined} doc={f.doc} testId={testId} onChange={(v) => set(f.key, v)} />;
    }
    return (
      <div className="pe-bf" key={f.key}>
        <div className="pe-bf-w">{w}</div>
        {own !== undefined ? <button className="pe-link pe-bf-x" title="Remove it from the script" onClick={clear}>×</button> : <span className="pe-bf-x" />}
      </div>
    );
  };
  return <>{fields.map(row)}</>;
}
