/**
 * The ability view's Energy loop inspector: the options of one `component.visual("thematic:energy_loop", {...})` as fields (an
 * empty field removes the key and shows the default). The preview draws the tube on the curve; flow and sway only move in game.
 */
import { ENERGY_LOOP_DEFAULTS, ENERGY_LOOP_FIELDS, type EnergyLoopVisual } from "../core/energyLoop";
import { OptionFields } from "./OptionFields";
import { Section } from "./widgets";

export function EnergyLoopInspector({ lv, rigBones, setOpt }: {
  lv: EnergyLoopVisual;
  /** the preview model's bone names: the check that the named bone exists */
  rigBones: string[];
  setOpt: (key: string, value: unknown, live?: boolean) => void;
}) {
  const bone = typeof lv.opts.bone === "string" ? lv.opts.bone : ENERGY_LOOP_DEFAULTS.bone;
  const missing = !rigBones.some((b) => b.toLowerCase() === bone.toLowerCase());
  const group = (g: string) => <OptionFields fields={ENERGY_LOOP_FIELDS.filter((f) => f.group === g)} opts={lv.opts} raw={lv.raw} set={setOpt} tid="pe-loop-opt" />;
  return (
    <>
      <Section title={`Energy loop · line ${lv.line}`}>
        <div className="pe-note">
          A glowing, lumpy tube on a cubic curve from <b>from</b> to <b>to</b>, mirrored to the other side. <b>out</b> and <b>back</b> bend it: they are offsets from the two ends. Points are .geo.json pixels, x as written in the file.
          An empty box removes the key and shows the default. The preview draws the tube and the curve's control points (flow and sway only move in game).
        </div>
        {!lv.editable && <div className="pe-note warn" data-testid="pe-loop-readonly">This visual's options are not an object literal, so they can't be edited here.</div>}
        {missing && <div className="pe-note warn" data-testid="pe-loop-missing">Not on the preview model: {bone}.</div>}
      </Section>
      {lv.editable && (
        <>
          <Section title="Where">{group("where")}</Section>
          <Section title="Curve">{group("curve")}</Section>
          <Section title="Look">{group("look")}</Section>
        </>
      )}
    </>
  );
}
