import { describe, expect, it } from "vitest";
import { counts, liveInWorktree, liveState, STALE_WORKING_MS, toolLine, type ActSummary } from "./activity";

const NOW = 1_800_000_000_000;
const mk = (key: string, p: Partial<ActSummary>): ActSummary => ({
  key, host: "local", sessionId: key, file: "", cwd: "/r", title: null, state: "working", waitingFor: null, tool: null, target: null,
  lastText: null, startedMs: 0, updatedMs: NOW, gitBranch: null, worktree: null, worktreeBranch: null, filesCount: 0, seq: 0, ...p,
});

describe("activity helpers", () => {
  it("decays stale working / waiting states", () => {
    expect(liveState(mk("a", {}), NOW)).toBe("working");
    expect(liveState(mk("a", { updatedMs: NOW - STALE_WORKING_MS - 1 }), NOW)).toBe("idle");
    expect(liveState(mk("a", { state: "waiting", updatedMs: NOW - STALE_WORKING_MS - 1 }), NOW)).toBe("waiting");
    expect(liveState(mk("a", { state: "done", updatedMs: 0 }), NOW)).toBe("done");
    expect(liveState(undefined, NOW)).toBe("idle");
  });

  it("counts and formats", () => {
    const map = { a: mk("a", {}), b: mk("b", { state: "waiting" }), c: mk("c", { state: "done" }), d: mk("d", { updatedMs: 0 }) };
    expect(counts(map, NOW)).toEqual({ working: 1, waiting: 1 });
    expect(toolLine("Bash", "pnpm test")).toBe("Bash: pnpm test");
    expect(toolLine("Edit", "src/a.ts")).toBe("Edit src/a.ts");
    expect(toolLine("TodoWrite", null)).toBe("TodoWrite");
    expect(toolLine(null, "x")).toBe("");
  });

  it("finds live sessions of a worktree, waiting first", () => {
    const map = {
      a: mk("a", { worktree: "/r/.claude/worktrees/x", updatedMs: NOW - 5 }),
      b: mk("b", { worktree: "/r/.claude/worktrees/x/", state: "waiting", updatedMs: NOW - 10 }),
      c: mk("c", { worktree: "/r/.claude/worktrees/x", state: "done" }),
      d: mk("d", { worktree: "/r" }),
    };
    expect(liveInWorktree(map, "/r/.claude/worktrees/x", NOW).map((s) => s.key)).toEqual(["b", "a"]);
    expect(liveInWorktree(map, "/r", NOW).map((s) => s.key)).toEqual(["d"]);
  });
});
