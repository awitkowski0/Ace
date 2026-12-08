import { describe, expect, it } from "vitest";
import { GLOW_FIELDS, glowFields, glowLook, hexToTint, readGlowVisuals, readTint, setGlowOption, tintToHex } from "./glow";

// Ultron's glow call, reproduced here, never read from the repo.
const ULTRON = `component.visual("thematic:glow", { bones: ["LeftEye", "RightEye", "mouth"], model: "geo/armor/ultron.geo.json", shell: true, blend: "emissive", tint: [0.8, 0.45, 0.6] });`;

describe("readGlowVisuals", () => {
  it("reads thematic:glow and its alias thematic:eye_glow, in source order, with the id as written", () => {
    const v = readGlowVisuals(`c.visual("thematic:beam");\n${ULTRON}\nc.visual("thematic:eye_glow", { bones: ["armorHead"] });`);
    expect(v.map((x) => [x.index, x.id, x.line])).toEqual([[0, "thematic:glow", 2], [1, "thematic:eye_glow", 3]]);
    expect(v[0].opts).toEqual({ bones: ["LeftEye", "RightEye", "mouth"], model: "geo/armor/ultron.geo.json", shell: true, blend: "emissive", tint: [0.8, 0.45, 0.6] });
    expect(v[0].editable).toBe(true);
  });
  it("keeps data it can't edit, and expressions, in the options / raw", () => {
    const v = readGlowVisuals(`c.visual("thematic:glow", { when: { flag: "rage" }, fade_with_gauge: { of: "heat_vision", over: 15 }, tint: [R, 0.5, 0.5], alpha: A });`)[0];
    expect(v.opts.when).toEqual({ flag: "rage" });
    expect(v.opts.fade_with_gauge).toEqual({ of: "heat_vision", over: 15 });
    expect(v.raw).toEqual({ tint: "[R, 0.5, 0.5]", alpha: "A" });
  });
});

describe("setGlowOption", () => {
  it("edits one key, nothing else changes", () => {
    expect(setGlowOption(ULTRON, 0, "blend", "beacon")).toBe(ULTRON.replace('"emissive"', '"beacon"'));
    expect(setGlowOption(ULTRON, 0, "tint", [1, 0.5, 0])).toBe(ULTRON.replace("[0.8, 0.45, 0.6]", "[1, 0.5, 0]"));
    expect(setGlowOption(ULTRON, 0, "alpha", 0.5)).toBe(ULTRON.replace("0.6] }", "0.6], alpha: 0.5 }"));
    expect(setGlowOption(ULTRON, 0, "shell", undefined)).toBe(ULTRON.replace("shell: true, ", ""));
  });
  it("the n-th glow counts both ids", () => {
    const two = `c.visual("thematic:glow", { shell: true });\nc.visual("thematic:eye_glow", { shell: true });`;
    expect(setGlowOption(two, 1, "alpha", 0.5)).toBe(`c.visual("thematic:glow", { shell: true });\nc.visual("thematic:eye_glow", { shell: true, alpha: 0.5 });`);
  });
  it("a visual without options gets an object", () => {
    expect(setGlowOption(`c.visual("thematic:glow");`, 0, "bones", ["armorHead"])).toBe(`c.visual("thematic:glow", { bones: ["armorHead"] });`);
  });
});

describe("field table", () => {
  it("has the docs' options: widgets for the editable ones, read-only json for the rest", () => {
    const f = Object.fromEntries(GLOW_FIELDS.map((x) => [x.key, x]));
    expect(Object.keys(f)).toEqual(["bones", "parent_bones", "shell", "model", "texture", "blend", "tint", "alpha", "scale", "scroll", "when", "toggle", "bright_while_active", "fade_with_gauge", "ramp", "bones_by_flag"]);
    expect(f.bones.kind).toBe("strings");
    expect([f.model.kind, f.texture.kind, f.toggle.kind]).toEqual(["text", "text", "text"]);
    expect([f.shell.kind, f.parent_bones.kind]).toEqual(["bool", "bool"]);
    expect(f.blend).toMatchObject({ kind: "enum", options: ["beacon", "translucent", "emissive"], dflt: "beacon" });
    expect(f.when).toMatchObject({ kind: "enum", options: ["active", "toggle"], dflt: "active" });
    expect(f.tint.kind).toBe("tint");
    expect(f.alpha).toMatchObject({ kind: "num", min: 0, max: 1, dflt: 1 });
    expect(["bright_while_active", "fade_with_gauge", "ramp", "bones_by_flag"].map((k) => f[k].kind)).toEqual(["json", "json", "json", "json"]);
    expect(f.blend.doc).toContain("emissive");
  });
  it("thematic:eye_glow shows its own defaults for when and alpha", () => {
    const f = Object.fromEntries(glowFields("thematic:eye_glow").map((x) => [x.key, x]));
    expect([f.when.dflt, f.alpha.dflt]).toEqual(["toggle", 0.8]);
    expect(glowFields("thematic:glow")).toBe(GLOW_FIELDS);
  });
});

describe("tint", () => {
  it("converts between a 0-1 triple and a colour", () => {
    expect(tintToHex([0.8, 0.45, 0.6])).toBe("#CC7399");
    expect(tintToHex([1, 1, 1])).toBe("#FFFFFF");
    expect(tintToHex([0, 0, 0])).toBe("#000000");
    expect(hexToTint("#CC7399")).toEqual([0.8, 0.451, 0.6]);
    expect(hexToTint("#FFFFFF")).toEqual([1, 1, 1]);
    expect(hexToTint("#80FF4D3E")).toEqual([1, 0.302, 0.243]);
    expect(hexToTint(tintToHex([0.2, 0.4, 0.8]))).toEqual([0.2, 0.4, 0.8]);
  });
  it("reads three numbers, clamped to 0..1; anything else is null", () => {
    expect(readTint([0.5, 2, -1])).toEqual([0.5, 1, 0]);
    expect(readTint([1, 1])).toBeNull();
    expect(readTint([1, 1, "x"])).toBeNull();
    expect(readTint(undefined)).toBeNull();
  });
});

describe("glowLook", () => {
  it("defaults: armorHead, beacon, untinted, opaque", () => {
    expect(glowLook({})).toEqual({ bones: ["armorHead"], blend: "beacon", tint: [1, 1, 1], alpha: 1 });
  });
  it("Ultron's call", () => {
    expect(glowLook(readGlowVisuals(ULTRON)[0].opts)).toEqual({ bones: ["LeftEye", "RightEye", "mouth"], blend: "emissive", tint: [0.8, 0.45, 0.6], alpha: 1 });
  });
  it('"all", a single name as a string, and a bad tint', () => {
    expect(glowLook({ bones: "all" }).bones).toBe("all");
    expect(glowLook({ bones: "armorRightArm" }).bones).toEqual(["armorRightArm"]);
    expect(glowLook({ tint: [1, 2], alpha: 7 })).toMatchObject({ tint: [1, 1, 1], alpha: 1 });
  });
});
