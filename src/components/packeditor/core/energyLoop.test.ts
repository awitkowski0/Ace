import { describe, expect, it } from "vitest";
import { fileToScene } from "./visuals";
import { ENERGY_LOOP_DEFAULTS, ENERGY_LOOP_FIELDS, bezierPoint, energyLoopLook, loopControls, loopCurves, lumpFactor, readEnergyLoopVisuals, setEnergyLoopOption } from "./energyLoop";

// Ultron's usage, as the game has it, reproduced here, never read from the repo.
const ULTRON = `component.visual("thematic:energy_loop", { bone: "armorHead", when: "always", from: [4.2, 24.8, -4.2], out: [9, -1, 1], to: [5.6, 27.7, -4.2], back: [8, 8, 1], width: 1.2, glow: 2.2, bloom: 3, lumps: 7, lumpiness: 0.6, flow: 1.5, coreColor: "#FF6A5A", color: "#E0162B" });`;

describe("readEnergyLoopVisuals", () => {
  it("finds only thematic:energy_loop visuals, with their literal options", () => {
    const v = readEnergyLoopVisuals(`c.visual("thematic:crackle", { bones: ["a"] });\n${ULTRON}`);
    expect(v).toHaveLength(1);
    expect(v[0].line).toBe(2);
    expect(v[0].opts).toMatchObject({ bone: "armorHead", when: "always", from: [4.2, 24.8, -4.2], lumps: 7, coreColor: "#FF6A5A" });
    expect(v[0].raw).toEqual({});
    expect(v[0].editable).toBe(true);
  });
  it("keeps an expression, or a point holding one, as read-only source", () => {
    const v = readEnergyLoopVisuals(`c.visual("thematic:energy_loop", { from: [X, 24, -4], to: TO, width: 1.5 });`);
    expect(v[0].raw).toEqual({ from: "[X, 24, -4]", to: "TO" });
  });
});

describe("setEnergyLoopOption", () => {
  it("replaces a point in place, nothing else changes", () => {
    expect(setEnergyLoopOption(ULTRON, 0, "to", [5.6, 28, -4.2])).toBe(ULTRON.replace("[5.6, 27.7, -4.2]", "[5.6, 28, -4.2]"));
  });
  it("adds a key; removes one", () => {
    expect(setEnergyLoopOption(ULTRON, 0, "mirror", false)).toBe(ULTRON.replace(`color: "#E0162B" }`, `color: "#E0162B", mirror: false }`));
    expect(setEnergyLoopOption(ULTRON, 0, "when", undefined)).toBe(ULTRON.replace(`when: "always", `, ""));
  });
  it("a visual without options gets an object", () => {
    expect(setEnergyLoopOption(`c.visual("thematic:energy_loop");`, 0, "from", [1, 2, 3])).toBe(`c.visual("thematic:energy_loop", { from: [1, 2, 3] });`);
  });
});

describe("Ultron's current loop", () => {
  it("reads glowAlpha and lit; editing them touches only that key", () => {
    const src = `c.visual("thematic:energy_loop", { glow: 1.5, bloom: 1, glowAlpha: 0.3, lit: true, coreColor: "#FF4D3E", color: "#B3141F" });`;
    const o = readEnergyLoopVisuals(src)[0].opts;
    expect(energyLoopLook(o)).toMatchObject({ glow: 1.5, bloom: 1, glowAlpha: 0.3, lit: true, coreColor: "#FF4D3E", color: "#B3141F" });
    expect(setEnergyLoopOption(src, 0, "glowAlpha", 0.5)).toBe(src.replace("glowAlpha: 0.3", "glowAlpha: 0.5"));
    expect(setEnergyLoopOption(src, 0, "lit", undefined)).toBe(src.replace("lit: true, ", ""));
  });
});

describe("field table", () => {
  it("has every option of the visual, in sections", () => {
    expect(ENERGY_LOOP_FIELDS.map((f) => f.key)).toEqual(["bone", "when", "mirror", "from", "out", "to", "back", "width", "glow", "bloom", "glowAlpha", "lumps", "lumpiness", "flow", "sway", "coreColor", "color", "lit", "alpha"]);
    const f = Object.fromEntries(ENERGY_LOOP_FIELDS.map((x) => [x.key, x]));
    for (const k of ["from", "out", "to", "back"]) expect(f[k].kind).toBe("vec3");
    expect(f.coreColor).toMatchObject({ kind: "color", dflt: "#FF6A5A" });
    expect(f.color).toMatchObject({ kind: "color", dflt: "#E0162B" });
    expect(f.when).toMatchObject({ options: ["active", "held", "always"], dflt: "active" });
    expect([f.from.dflt, f.out.dflt, f.to.dflt, f.back.dflt]).toEqual([[2.2, 24.6, -4.2], [9, -1, 1], [3.6, 28, -4.2], [8, 8, 1]]);
    expect(f.mirror).toMatchObject({ kind: "bool", dflt: true });
    expect(f.glowAlpha).toMatchObject({ kind: "num", dflt: 0.8, min: 0, max: 1 });
    expect(f.lit).toMatchObject({ kind: "bool", dflt: false });
    expect([f.width.dflt, f.glow.dflt, f.bloom.dflt, f.lumps.dflt, f.lumpiness.dflt, f.flow.dflt, f.sway.dflt, f.alpha.dflt]).toEqual([1.2, 2.2, 3, 7, 0.6, 1.5, 0.3, 1]);
    expect(f.bone.dflt).toBe("armorHead");
  });
});

describe("the curve", () => {
  const o = readEnergyLoopVisuals(ULTRON)[0].opts;
  it("P0 = from, P1 = from + out, P2 = to + back, P3 = to", () => {
    const [p0, p1, p2, p3] = loopControls(o)!;
    expect(p0).toEqual([4.2, 24.8, -4.2]);
    expect(p1[0]).toBeCloseTo(13.2); expect(p1[1]).toBeCloseTo(23.8); expect(p1[2]).toBeCloseTo(-3.2);
    expect(p2[0]).toBeCloseTo(13.6); expect(p2[1]).toBeCloseTo(35.7); expect(p2[2]).toBeCloseTo(-3.2);
    expect(p3).toEqual([5.6, 27.7, -4.2]);
  });
  it("a missing from, out, to or back takes the game's default", () => {
    expect(loopControls({})).toEqual([[2.2, 24.6, -4.2], [11.2, 23.6, -3.2], [11.6, 36, -3.2], [3.6, 28, -4.2]]);
    expect(loopControls({ from: [1, 2, 3], to: "x" } as never)[3]).toEqual([3.6, 28, -4.2]);
    expect(loopControls({ from: [1, 2, 3], out: [0, 0, 0], to: [4, 5, 6], back: [0, 0, 0] })).toEqual([[1, 2, 3], [1, 2, 3], [4, 5, 6], [4, 5, 6]]);
  });
  it("mirrored by default with X negated, one curve when mirror is false", () => {
    const c = loopCurves(o);
    expect(c).toHaveLength(2);
    expect(c[1][0]).toEqual([-4.2, 24.8, -4.2]);
    expect(c[1][3]).toEqual([-5.6, 27.7, -4.2]);
    expect(c[1][2][0]).toBeCloseTo(-13.6);
    expect(loopCurves({ ...o, mirror: false })).toHaveLength(1);
    expect(loopCurves({})).toHaveLength(2);
  });
  it("the file's x is negated for the rig; the mirrored copy then sits at +file x", () => {
    expect(fileToScene([4.2, 24.8, -4.2])).toEqual([-4.2, 24.8, -4.2]);
    const [a, b] = loopCurves(o).map((c) => c.map(fileToScene));
    expect(a[0]).toEqual([-4.2, 24.8, -4.2]);
    expect(b[0]).toEqual([4.2, 24.8, -4.2]);
  });
  it("the Bézier starts at P0, ends at P3, and leans toward the control points between", () => {
    const c = loopControls(o)!;
    expect(bezierPoint(c, 0)).toEqual(c[0]);
    expect(bezierPoint(c, 1)).toEqual(c[3]);
    const mid = bezierPoint(c, 0.5);
    expect(mid[0]).toBeCloseTo((c[0][0] + 3 * c[1][0] + 3 * c[2][0] + c[3][0]) / 8);
    expect(mid[0]).toBeGreaterThan(c[3][0]);
  });
});

describe("the look", () => {
  it("defaults, then each option as written", () => {
    expect(energyLoopLook({})).toEqual({ width: 1.2, glow: 2.2, bloom: 3, glowAlpha: 0.8, lit: false, lumps: 7, lumpiness: 0.6, coreColor: "#FF6A5A", color: "#E0162B", alpha: 1 });
    expect(ENERGY_LOOP_DEFAULTS.bone).toBe("armorHead");
    expect(energyLoopLook({ width: 2, bloom: 0, glowAlpha: 0.3, lit: true, lumps: 3.4, lumpiness: 5, coreColor: 255, color: "red", alpha: -1 })).toEqual({ width: 2, glow: 2.2, bloom: 0, glowAlpha: 0.3, lit: true, lumps: 3, lumpiness: 1, coreColor: "#0000FF", color: "#E0162B", alpha: 0 });
  });
  it("the lump profile is the game's: lumps along the tube, closed to a point at both ends", () => {
    const l = { lumps: 7, lumpiness: 0.6 };
    expect(lumpFactor(l, 0)).toBe(0);
    expect(lumpFactor(l, 1)).toBeCloseTo(0, 4);
    expect(lumpFactor(l, 0.5)).toBeCloseTo(1.6);
    expect(lumpFactor(l, 0.5 / 7)).toBeCloseTo(1.6 * Math.sin(Math.PI * 0.5 / 7) ** 0.35);
    expect(lumpFactor(l, 1 / 7)).toBeCloseTo(Math.sin(Math.PI / 7) ** 0.35);
    expect(lumpFactor({ lumps: 7, lumpiness: 0 }, 0.3)).toBeCloseTo(Math.sin(Math.PI * 0.3) ** 0.35);
  });
  it("flow slides the lumps along: phase = flow x seconds", () => {
    const l = { lumps: 7, lumpiness: 0.6 };
    expect(lumpFactor(l, 0.5, 0.5)).toBeCloseTo(1 + 0);
    expect(lumpFactor(l, 0.5, 0)).toBeCloseTo(1.6);
  });
});
