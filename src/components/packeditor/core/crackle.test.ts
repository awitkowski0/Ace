import { describe, expect, it } from "vitest";
import { CRACKLE_FIELDS, CRACKLE_FOCUS_FIELDS, CRACKLE_LOOK_FIELDS, beamCrackleOpts, crackleColors, crackleFocus, crackleLook, focusScale, crackleRange, crackleStrings, crackleTarget, readCrackleVisuals, setCrackleFocus, setCrackleOption } from "./crackle";
import { readBeamVisuals, setBeamCrackle } from "./beam";

// The shape of Kirby's crackle ability, reproduced here, never read from the repo.
const KIRBY = `component(component => {
    component.visual("thematic:beam", { from: "chest" });
    component.visual("thematic:crackle", { bones: ["LeftEye", "RightEye"], when: "held", size: [0.03, 0.08] });
});
`;

describe("readCrackleVisuals", () => {
  it("finds only thematic:crackle visuals, with their literal options", () => {
    const v = readCrackleVisuals(KIRBY);
    expect(v).toHaveLength(1);
    expect(v[0].line).toBe(3);
    expect(v[0].opts).toEqual({ bones: ["LeftEye", "RightEye"], when: "held", size: [0.03, 0.08] });
    expect(v[0].editable).toBe(true);
  });
  it("keeps expressions, and lists holding one, as read-only source", () => {
    const v = readCrackleVisuals(`c.visual("thematic:crackle", { bones: BONES, colors: ["#000000", DARK], within: "#FFAA00", count: tuned("x") });`);
    expect(v[0].raw).toEqual({ bones: "BONES", colors: '["#000000", DARK]', count: 'tuned("x")' });
    expect(v[0].opts.within).toBe("#FFAA00");
  });
  it("a visual with an options variable is not editable", () => {
    expect(readCrackleVisuals(`c.visual("thematic:crackle", OPTS);`)[0].editable).toBe(false);
  });
});

describe("setCrackleOption", () => {
  it("adds a key, nothing else changes; lists use the file's quotes", () => {
    expect(setCrackleOption(KIRBY, 0, "tolerance", 0.25)).toBe(KIRBY.replace(`size: [0.03, 0.08] }`, `size: [0.03, 0.08], tolerance: 0.25 }`));
    expect(setCrackleOption(`c.visual('thematic:crackle', { when: 'held' });`, 0, "faces", ["up", "north"])).toBe(`c.visual('thematic:crackle', { when: 'held', faces: ['up', 'north'] });`);
  });
  it("replaces a list or a range in place", () => {
    expect(setCrackleOption(KIRBY, 0, "bones", ["mouth"])).toBe(KIRBY.replace(`["LeftEye", "RightEye"]`, `["mouth"]`));
    expect(setCrackleOption(KIRBY, 0, "size", 0.05)).toBe(KIRBY.replace(`[0.03, 0.08]`, `0.05`));
  });
  it("empty removes the key; the last key takes the object with it", () => {
    const out = setCrackleOption(KIRBY, 0, "when", undefined);
    expect(out).toBe(KIRBY.replace(`when: "held", `, ""));
    expect(setCrackleOption(`c.visual("thematic:crackle", { count: 6 });`, 0, "count", undefined)).toBe(`c.visual("thematic:crackle");`);
  });
  it("a visual without options gets an object", () => {
    expect(setCrackleOption(`c.visual("thematic:crackle");`, 0, "colors", ["#101010", "#202020"])).toBe(`c.visual("thematic:crackle", { colors: ["#101010", "#202020"] });`);
  });
  it("leaves a non-literal options argument alone", () => {
    const t = `c.visual("thematic:crackle", OPTS);`;
    expect(setCrackleOption(t, 0, "count", 2)).toBe(t);
  });
});

describe("field tables", () => {
  it("the visual's fields are where / mask / the look, without the beam-only spread", () => {
    const keys = CRACKLE_FIELDS.map((f) => f.key);
    expect(keys).toEqual(["bones", "when", "faces", "within", "tolerance", "colors", "count", "size", "life", "satellites", "alpha", "emissive", "float"]);
    expect(CRACKLE_LOOK_FIELDS.map((f) => f.key)).toEqual(["colors", "count", "size", "life", "satellites", "spread", "drift", "alpha", "emissive"]);
    expect(CRACKLE_LOOK_FIELDS.filter((f) => f.beamOnly).map((f) => f.key)).toEqual(["spread", "drift"]);
    expect(CRACKLE_LOOK_FIELDS.find((f) => f.key === "drift")).toMatchObject({ kind: "num", dflt: 0 });
  });
  it("range, colour-list and enum fields carry what their widgets need", () => {
    const f = Object.fromEntries(CRACKLE_FIELDS.map((x) => [x.key, x]));
    expect(f.size).toMatchObject({ kind: "range", dflt: [0.03, 0.08] });
    expect(f.life).toMatchObject({ kind: "range", dflt: [0.25, 0.6] });
    expect(f.colors).toMatchObject({ kind: "colors", dflt: ["#0A0204"] });
    expect(f.faces).toMatchObject({ kind: "enums", options: ["north", "south", "east", "west", "up", "down"] });
    expect(f.when).toMatchObject({ kind: "enum", options: ["active", "held", "always"], dflt: "active" });
    expect(f.alpha).toMatchObject({ min: 0, max: 1 });
    expect(f.float).toMatchObject({ kind: "num", dflt: 0, min: 0 });
    expect(CRACKLE_LOOK_FIELDS.some((x) => x.key === "float")).toBe(false);
  });
});

describe("focus", () => {
  it("is three fields: a point and two numbers with the game's defaults", () => {
    expect(CRACKLE_FOCUS_FIELDS.map((f) => [f.key, f.kind, f.dflt])).toEqual([["at", "vec3", undefined], ["grow", "num", 1.6], ["reach", "num", 3]]);
    expect(CRACKLE_FIELDS.some((f) => f.key === "focus")).toBe(false);
  });
  it("edits one key of the nested object; the object goes with its last key", () => {
    const t = `c.visual("thematic:crackle", { bones: ["mouth"] });`;
    const a = setCrackleFocus(t, 0, "at", [0, 28, -4.2]);
    expect(a).toBe(`c.visual("thematic:crackle", { bones: ["mouth"], focus: { at: [0, 28, -4.2] } });`);
    const b = setCrackleFocus(a, 0, "grow", 1.7);
    expect(b).toBe(`c.visual("thematic:crackle", { bones: ["mouth"], focus: { at: [0, 28, -4.2], grow: 1.7 } });`);
    expect(setCrackleFocus(b, 0, "grow", 2)).toBe(b.replace("1.7", "2"));
    expect(setCrackleFocus(b, 0, "grow", undefined)).toBe(a);
    expect(setCrackleFocus(a, 0, "at", undefined)).toBe(t);
    expect(setCrackleFocus(t, 0, "reach", undefined)).toBe(t);
    expect(readCrackleVisuals(b)[0].opts.focus).toEqual({ at: [0, 28, -4.2], grow: 1.7 });
  });
  it("reads as the preview needs it: a point is required, grow and reach default", () => {
    expect(crackleFocus({ at: [0, 28, -4.2], grow: 1.7 })).toEqual({ at: [0, 28, -4.2], grow: 1.7, reach: 3 });
    expect(crackleFocus({ grow: 2 })).toBeNull();
    expect(crackleFocus({ at: [0, 28] })).toBeNull();
    expect(crackleFocus(undefined)).toBeNull();
  });
});

describe("focusScale", () => {
  it("grow at the point, smoothstep down to 1 at reach, 1 beyond", () => {
    const f = { grow: 1.7, reach: 3 };
    expect(focusScale(f, 0)).toBeCloseTo(1.7);
    expect(focusScale(f, 1.5)).toBeCloseTo(1 + 0.7 * 0.5);
    expect(focusScale(f, 0.75)).toBeCloseTo(1 + 0.7 * (0.75 * 0.75 * (3 - 1.5)));
    expect(focusScale(f, 3)).toBe(1);
    expect(focusScale(f, 9)).toBe(1);
    expect(focusScale({ grow: 2, reach: 0 }, 0)).toBe(1);
  });
});

describe("Ultron's crackle, as the game uses it", () => {
  const SUIT = `component.visual("thematic:crackle", { bones: ["LeftEye", "RightEye", "mouth"], faces: ["north"], within: "#FF4D3E", when: "always", count: 3, size: [0.012, 0.03], satellites: 1, colors: ["#0A0204", "#2A0408"], focus: { at: [0, 28, -4.2], grow: 1.7, reach: 3 } });`;
  const BEAM = `component.visual("thematic:beam", { style: "cylinder", bloom: 4, crackle: { count: 7, size: [0.012, 0.03], life: [0.1, 0.25], drift: 4, satellites: 2, spread: 0.12, colors: ["#0A0204", "#2A0408"] } });`;
  it("the suit crackle reads whole", () => {
    const v = readCrackleVisuals(SUIT)[0];
    expect(v.raw).toEqual({});
    expect(crackleTarget(v.opts)).toEqual({ bones: ["LeftEye", "RightEye", "mouth"], faces: ["north"] });
    expect(crackleLook(v.opts)).toMatchObject({ count: 3, size: [0.012, 0.03], satellites: 1, colors: ["#0A0204", "#2A0408"] });
    expect(crackleFocus(v.opts.focus)).toEqual({ at: [0, 28, -4.2], grow: 1.7, reach: 3 });
    expect(crackleColors(v.opts.within)).toEqual(["#FF4D3E"]);
    expect(crackleLook({ ...v.opts, float: 0.5 }).float).toBe(0.5);
    expect(setCrackleOption(SUIT, 0, "float", 0.5)).toBe(SUIT.replace("reach: 3 } }", "reach: 3 }, float: 0.5 }"));
  });
  it("the beam's crackle carries drift; editing it touches only that key", () => {
    const bv = readBeamVisuals(BEAM)[0];
    expect(bv.opts.bloom).toBe(4);
    expect(crackleLook(beamCrackleOpts(bv.opts.crackle)!)).toMatchObject({ count: 7, life: [0.1, 0.25], drift: 4, spread: 0.12 });
    expect(setBeamCrackle(BEAM, 0, "drift", 6)).toBe(BEAM.replace("drift: 4", "drift: 6"));
    expect(setBeamCrackle(BEAM, 0, "drift", undefined)).toBe(BEAM.replace("drift: 4, ", ""));
  });
});

describe("what is drawn", () => {
  it("every option falls back to its default", () => {
    expect(crackleLook({})).toEqual({ colors: ["#0A0204"], count: 4, size: [0.03, 0.08], life: [0.25, 0.6], satellites: 2, spread: 0.12, drift: 0, float: 0, alpha: 1, emissive: true });
  });
  it("options as written: scalars widen to ranges, pairs sort, colours may be ints or hex, alpha is clamped", () => {
    const l = crackleLook({ colors: [255, "#80ff8800", "red"], count: 6.4, size: 0.05, life: [0.9, 0.2], satellites: 0, spread: 0.3, alpha: 3, emissive: false });
    expect(l).toEqual({ colors: ["#0000FF", "#FF8800"], count: 6, size: [0.05, 0.05], life: [0.2, 0.9], satellites: 0, spread: 0.3, drift: 0, float: 0, alpha: 1, emissive: false });
    expect(crackleRange("x", [1, 2])).toEqual([1, 2]);
  });
  it("a colour or a list of them, a string or a list of them", () => {
    expect(crackleColors("#112233")).toEqual(["#112233"]);
    expect(crackleColors(["#112233", 7])).toEqual(["#112233", "#000007"]);
    expect(crackleColors(undefined)).toEqual([]);
    expect(crackleStrings(["a", "", 3, "b"])).toEqual(["a", "b"]);
    expect(crackleStrings("mouth")).toEqual(["mouth"]);
  });
  it("target: the named bones, all six faces unless some valid ones are given", () => {
    expect(crackleTarget({ bones: ["LeftEye"] })).toEqual({ bones: ["LeftEye"], faces: ["north", "south", "east", "west", "up", "down"] });
    expect(crackleTarget({ faces: ["up", "sideways"] }).faces).toEqual(["up"]);
    expect(crackleTarget({ faces: ["sideways"] }).faces).toHaveLength(6);
    expect(crackleTarget({}).bones).toEqual([]);
  });
  it("a beam's crackle: true is the defaults, an object is itself, absent or false is off", () => {
    expect(beamCrackleOpts(true)).toEqual({});
    expect(beamCrackleOpts({ count: 2 })).toEqual({ count: 2 });
    expect(beamCrackleOpts(false)).toBeNull();
    expect(beamCrackleOpts(undefined)).toBeNull();
    expect(beamCrackleOpts([1])).toBeNull();
  });
});
