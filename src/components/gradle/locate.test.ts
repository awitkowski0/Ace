import { describe, expect, it } from "vitest";
import { firstSegment, locateIn, settingsIncludes } from "./locate";
import type { GModel } from "./tree";

// trimmed copy of Thematic-Collections multiversion/settings.gradle (the build split that broke `:1.20.1:fabricRunClient` pins)
const MULTI = `rootProject.name = 'thematic-multiversion'
['1.20.1', '1.21.1', '26.1.2', '26.2', '26.3'].each { mc ->
    include mc
    project(":\${mc}").projectDir = new File(settingsDir, "../versions/\${mc}")
}
include '1.21.1:fabric', '1.21.1:neoforge', '26.2:fabric'`;
const rootModel: GModel = {
  name: "thematic", dir: "/p", gradleVersion: "8.14.3", daemonPid: null, includedBuilds: [],
  projects: [{ name: "thematic", path: ":", dir: "/p", description: null, tasks: [{ name: "runClient", path: ":runClient", group: null, description: null }] }],
};

describe("gradle task location", () => {
  it("first project segment", () => {
    expect(firstSegment(":1.20.1:fabricRunClient")).toBe("1.20.1");
    expect(firstSegment(":runClient")).toBeNull();
    expect(firstSegment("runClient")).toBeNull();
    expect(firstSegment(":app:sub:run")).toBe("app");
  });
  it("settings include detection", () => {
    expect(settingsIncludes(MULTI, "1.20.1")).toBe(true);
    expect(settingsIncludes(MULTI, "26.2")).toBe(true);
    expect(settingsIncludes(MULTI, "1.20")).toBe(false);
    expect(settingsIncludes(`include(":app")`, "app")).toBe(true);
    expect(settingsIncludes(`include 'app:core'`, "app")).toBe(true);
    expect(settingsIncludes(`include 'application'`, "app")).toBe(false);
  });
  it("root tasks stay in the root build", () => {
    expect(locateIn("runClient", rootModel, [{ dir: "multiversion", settings: MULTI }])).toEqual({ dir: "", found: true });
  });
  it("a project only the nested build has runs from that build", () => {
    expect(locateIn(":1.20.1:fabricRunClient", rootModel, [{ dir: "multiversion", settings: MULTI }])).toEqual({ dir: "multiversion", found: true });
  });
  it("unknown everywhere -> not found; unloaded root model -> assume root", () => {
    expect(locateIn(":9.9:fabricRunClient", rootModel, [{ dir: "multiversion", settings: MULTI }])).toEqual({ dir: "", found: false });
    expect(locateIn(":1.20.1:fabricRunClient", null, [{ dir: "multiversion", settings: MULTI }])).toEqual({ dir: "", found: true });
  });
  it("a root model that has the project wins over a nested build", () => {
    const m = { ...rootModel, projects: [...rootModel.projects, { name: "1.20.1", path: ":1.20.1", dir: "/p/v", description: null, tasks: [] }] };
    expect(locateIn(":1.20.1:fabricRunClient", m, [{ dir: "multiversion", settings: MULTI }])).toEqual({ dir: "", found: true });
  });
});
