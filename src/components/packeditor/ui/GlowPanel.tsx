/**
 * The ability view's Glow inspector: the options of one `component.visual("thematic:glow", {...})` (or its alias
 * `thematic:eye_glow`) as fields (an empty field removes the key and shows the default). The preview lights the named bones of
 * the preview suit's own model; the effect model itself is not loaded.
 */
import { GLOW_FIELDS, glowFields, glowLook, type GlowVisual } from "../core/glow";
import { OptionFields } from "./OptionFields";
import { Section } from "./widgets";

export function GlowInspector({ gv, rigBones, setOpt }: {
  gv: GlowVisual;
  /** the preview model's bone names: suggestions, and the check that the named bones exist */
  rigBones: string[];
  setOpt: (key: string, value: unknown, live?: boolean) => void;
}) {
  const look = glowLook(gv.opts);
  const have = new Set(rigBones.map((b) => b.toLowerCase()));
  const missing = look.bones === "all" ? [] : look.bones.filter((b) => !have.has(b.toLowerCase()));
  const table = glowFields(gv.id);
  const group = (g: string) => <OptionFields fields={table.filter((f) => f.group === g)} opts={gv.opts} raw={gv.raw} set={setOpt} tid="pe-glow-opt" suggest={rigBones} />;
  const more = GLOW_FIELDS.some((f) => f.group === "more" && (gv.opts[f.key] !== undefined || gv.raw[f.key] !== undefined));
  return (
    <>
      <Section title={`${gv.id === "thematic:eye_glow" ? "Eye glow" : "Glow"} · line ${gv.line}`}>
        <div className="pe-note">
          Suit bones drawn again, glowing. An empty box removes the key and shows the default.
          {" "}The preview lights the named bones on the preview suit's own model: <b>emissive</b> shows its texture at full brightness, darkened by the tint; the other blends just highlight the bones.
        </div>
        {!gv.editable && <div className="pe-note warn" data-testid="pe-glow-readonly">This visual's options are not an object literal, so they can't be edited here.</div>}
        {missing.length > 0 && <div className="pe-note warn" data-testid="pe-glow-missing">Not on the preview model: {missing.join(", ")}.</div>}
      </Section>
      {gv.editable && (
        <>
          <Section title="Bones">{group("bones")}</Section>
          <Section title="Look">{group("look")}</Section>
          <Section title="When">{group("when")}</Section>
          {more && <Section title="More (edit in the script)">{group("more")}</Section>}
        </>
      )}
    </>
  );
}
