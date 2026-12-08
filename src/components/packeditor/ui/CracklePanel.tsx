/**
 * The ability view's Crackle inspector: the options of one `component.visual("thematic:crackle", {...})` as fields (an empty
 * field removes the key and shows the default).
 */
import { CRACKLE_FIELDS, CRACKLE_FOCUS_FIELDS, crackleLook, crackleTarget, type CrackleVisual } from "../core/crackle";
import { OptionFields } from "./OptionFields";
import { Section } from "./widgets";

export function CrackleInspector({ cv, rigBones, setOpt, setFocus }: {
  cv: CrackleVisual;
  /** the preview model's bone names: suggestions, and the check that the named bones exist */
  rigBones: string[];
  setOpt: (key: string, value: unknown, live?: boolean) => void;
  /** one key of the visual's nested `focus` object */
  setFocus: (key: string, value: unknown, live?: boolean) => void;
}) {
  const t = crackleTarget(cv.opts);
  const look = crackleLook(cv.opts);
  const have = new Set(rigBones.map((b) => b.toLowerCase()));
  const missing = t.bones.filter((b) => !have.has(b.toLowerCase()));
  const focus = cv.opts.focus && typeof cv.opts.focus === "object" && !Array.isArray(cv.opts.focus) ? (cv.opts.focus as Record<string, unknown>) : {};
  const focusRaw = Object.fromEntries(Object.entries(cv.raw).filter(([k]) => k.startsWith("focus.")).map(([k, v]) => [k.slice(6), v]));
  const group = (g: string) => (
    <OptionFields fields={CRACKLE_FIELDS.filter((f) => f.group === g)} opts={cv.opts} raw={cv.raw} set={setOpt} tid="pe-crackle-opt" suggest={rigBones} />
  );
  return (
    <>
      <Section title={`Crackle · line ${cv.line}`}>
        <div className="pe-note">
          Dark dots that flicker on the suit's bones. An empty box removes the key and shows the default. The preview is one still frame of dots on the cubes of the named bones.
        </div>
        {!cv.editable && <div className="pe-note warn" data-testid="pe-crackle-readonly">This visual's options are not an object literal, so they can't be edited here.</div>}
        <div className="pe-kv" data-testid="pe-crackle-eff">
          <span>Draws</span><b>{t.bones.length ? `${look.count} dots on each of ${t.bones.length} bone${t.bones.length === 1 ? "" : "s"}, ${look.satellites} small beside each` : "nothing: no bones named"}</b>
        </div>
        {missing.length > 0 && <div className="pe-note warn" data-testid="pe-crackle-missing">Not on the preview model: {missing.join(", ")}.</div>}
      </Section>
      {cv.editable && (
        <>
          <Section title="Where">{group("where")}</Section>
          <Section title="Texture mask" open={cv.opts.within !== undefined || cv.raw.within !== undefined}>
            <div className="pe-note">Dots only where the suit's texture is one of these colours, wholly inside it. Not shown in the preview.</div>
            {group("mask")}
          </Section>
          <Section title="Dots">{group("look")}</Section>
          <Section title="Focus" open={cv.opts.focus !== undefined || cv.raw.focus !== undefined}>
            <div className="pe-note">Dots swell near a point of the model (<b>grow</b>: how much, <b>reach</b>: how far, in pixels). The preview draws the reach as a wire sphere and swells its dots the way the game does (smoothly, from <b>grow</b> at the point to normal at <b>reach</b>).</div>
            {cv.raw.focus !== undefined
              ? <div className="pe-row" data-testid="pe-crackle-opt-focus"><div className="pe-row-l">focus</div><div className="pe-row-r pe-ro" title="An expression in the script: edit it in the code pane">{cv.raw.focus}</div></div>
              : <OptionFields fields={CRACKLE_FOCUS_FIELDS} opts={focus} raw={focusRaw} set={setFocus} tid="pe-crackle-focus" />}
          </Section>
        </>
      )}
    </>
  );
}
