# AI sessions: Files <-> AI flip and "done / needs input" notifications

Code: `src/components/claude/` (`ai.ts` state + notification pipeline, `flip.ts`, `ClaudePanel.tsx`, `register.tsx`, `qa.ts`),
`src-tauri/src/claude_hooks.rs` (hook channel, transcript fallback), `src-tauri/src/claude.rs` (sessions list + shared watcher),
`src-tauri/src/pty.rs` (`hookFile` spawn option) and the `claude` wrapper in `src-tauri/src/shell_integration/`.
Tests: `node scripts/qa/ai.mjs` (needs the automation harness; uses `scripts/qa/ai/fake-claude.py`, never a real Claude), `cargo test claude_hooks`.

## Flip (⌃⌥A, action `Claude.FlipFilesAI`, "Flip Between Files and AI Sessions")

- "AI Sessions" is the **second view of the left Project tool window** (IntelliJ's Project view switcher): one stripe button, header tabs
  `Project | AI Sessions` (`TOOL_GROUPS` in `shell/toolGroups.ts`). The old right-hand Claude window is gone (same component, same id `claude`,
  `⌃⌥C` still opens it; asking for the other member switches the tab, `⌘1` goes back to Project). Why merged: sessions are something you
  work *with* the files, not a second sidebar on the other side of the editor, and the flip needs one place to flip from/to.
- Files -> AI: left view becomes AI Sessions and the bottom Terminal shows and focuses the **most recently focused Claude session**
  (a pane Ace launched or saw reporting hooks); with no session the sessions list gets focus.
- AI -> files (from the AI list or from a Claude terminal pane): Project view again, focus back to where the flip started (the editor with its
  caret untouched, or the Project tree); a Terminal that the flip opened is hidden again. Repeated presses toggle.
- Also: `Claude: Back to Files`, `Claude: Show AI Sessions and Last Session`, `Claude: Go to Session Needing Attention`, and a
  `Claude: Toggle "<setting>"` action per setting (Find Action). Header gear in the AI view = the same toggles.
- Why ⌃⌥A: not bound in `intellij-macos.json` (⌃⌥C/⌃⌥F/... are, ⌃⌥A is free), no Ghostty terminal key uses ⌃⌥ (they are ⌘/⌥⌘), and the action
  is global so it works from the editor, the tree, the list and the terminal. Terminal keys are not affected (the pty receives nothing).
- Enter / double-click on a session row: focuses the Ace terminal that already runs it (never starts `--resume` twice), otherwise resumes it.
  Rows show `terminal` (open in Ace), `finished` / `needs input`, `notify` (opted in). Single click only selects, so arrow keys keep working.
- State is per project window (one webview each); the left/bottom layout is persisted per project like every tool window.

## Where signals come from

1. **Hooks** (sessions Ace starts: New / Resume / Continue / Fork in the AI view, and plain `claude` typed in an Ace shell).
   `claude --settings '<json>'` (flag verified in `claude --help`: "Path to a settings JSON file or a JSON string"; it is additive to the
   user's own settings, nothing under `~/.claude` or any dotfile is touched) registers `Stop`, `Notification` (permission request, question,
   idle) and `UserPromptSubmit` hooks. The hook command appends one line `"<pane id> <hook json>"` to the window's hook file.
   - Hooks cannot write to the session's tty (they run with captured stdio and no controlling terminal; stdout is parsed as hook output), so an
     OSC 9/777 sequence from a hook is not available. A FIFO would block Claude when Ace is not reading; a socket needs `nc` and a wakeable
     listener. An O_APPEND file never blocks, survives a restarted reader and is the same on `mc`.
   - Reader: `sh -c 'create file; echo READY; tail -n +1 -F file & cat >/dev/null'`, run locally or through the multiplexed ssh connection
     (`/tmp/ace-claude-hooks-<nonce>.log` on the host, `$TMPDIR/ace-claude-hooks-<uid>/<window>-<nonce>.log` locally, mode 0600/0700). One per
     window and host, created when the first terminal for that host spawns, registered with `procs::register_for(window, "claude-hooks", ..)`,
     killed with the window. stdin EOF (window closed, Ace crashed) also ends it and the script's trap removes the file. No polling anywhere:
     `tail -F` is inotify/kqueue driven. Rust parses lines and emits `claude://hook` to that window only.
   - Plain `claude` in an Ace shell: the pty gets `ACE_HOOK_FILE`, `ACE_PANE`, `ACE_CLAUDE_SETTINGS`; the zsh/bash integration (private
     ZDOTDIR / rcfile, loaded after the user's rc files) defines a `claude` function that adds `--settings` (not for subcommands such as `mcp`,
     `update`, nor for `-p/--print/-h/-v`; not defined when the user has their own `claude` alias/function). Remote bash gets the same
     function through the existing pipe-fed rcfile and an `export` prefix; nothing is written on the remote host except the /tmp hook file.
   - `ACE_CLAUDE_BIN` (local) / `ACE_CLAUDE_BIN_<HOST>` (e.g. `_MC`) replace the `claude` binary in hook-wrapped launches (tests).
2. **Transcript fallback** (sessions Ace did not launch, e.g. your own Ghostty): the shared notify watcher on `~/.claude/projects` (already used by
   the sessions list) feeds changed `*.jsonl` files to `claude_hooks::on_paths`; the last 256 KB are analysed: assistant `stop_reason: end_turn`
   = finished; trailing `AskUserQuestion`/`ExitPlanMode` tool_use = question; any other trailing `tool_use` = "pending", which becomes
   "May be waiting for permission (Tool)" only after N seconds (setting, default 30) without another record, because a long Bash looks the same.
   Scope (noise control): only sessions whose project folder is the **current project's** local cwd, plus sessions you opt in to
   (session context menu "Notify When Done / Needs Input"; for `mc` sessions that is a `tail -F` over ssh, since mc has no inotify tools).
   A state that is already old when first seen (> 20 s) is not announced; sessions that report through hooks are ignored here.
   `ACE_CLAUDE_PROJECTS` overrides the projects dir (tests; it also disables the on-disk session cache so synthetic data never lands in it).

## Delivery rules

- One notification per turn: a `Stop` is announced once until the next `UserPromptSubmit` (or "working" in the transcript); the same kind for the
  same session within 3 s is dropped; Claude's idle reminder after a Stop is dropped; hook events beat the transcript (1.5 s grace).
- A session is *viewed* when the window is focused and its pane is on screen. Never notify for the focused visible terminal. Default
  ("only when Ace is in the background or the session's terminal is not on screen"): notify iff not viewed. Setting off: also notify when the
  terminal is visible but something else has focus.
- Title `Claude finished` / `Claude needs input`, body `<project>: <first line of the last message | the question | permission message>`,
  optional sound, through `desktopNotify` (the tauri notification plugin; tests intercept it with `qaHooks.notify`).
- Badges (set when not viewed, cleared when viewed: window focus, tab/tool-window changes, flipping to it, clicking its row): count on the
  Project/AI stripe button and on the AI Sessions header tab, `✓` / `?` on the terminal tab, `finished` / `needs input` on the session row.
- **Click on the notification**: the plugin has no click callback on macOS desktop. The window that showed the last notification records it
  (`claude_note_shown`); when Ace is activated within 25 s the activated window claims it (`claude_note_claim`) and the owning window is focused
  and flipped to that session. Alt-tabbing to Ace within 25 s does the same (setting "Jump to the session when Ace is activated by its
  notification"); `Claude: Go to Session Needing Attention` does it on demand.
- Terminal tab titles: `Claude: <session title>` (from the transcript once it has one); a title you set yourself is never overwritten.

## AI activity (what each session is doing / changing right now)

Code: `src-tauri/src/claude_activity.rs` (follower, worktree mapping, pane owners), `src/components/claude/activity.ts` (store, IPC),
`ActivityView.tsx` (activity pane), `StatusWidget.tsx`, `AiBadge.tsx` (worktree badge). Tests: `cargo test claude_activity`
(incremental parser on fixture strings, chunk splits, mid-file priming, over-long lines, worktree/branch lookup); `cargo test --release --lib
claude_activity::tests::live_transcripts -- --ignored --nocapture` parses the real transcripts on this machine.

- **Follower (Rust, global, one per app)**: every top-level `~/.claude/projects/<cwd>/<id>.jsonl` that changes (the shared notify watcher above,
  already debounced 700 ms) or that was written in the last 10 min when a window starts the feature is tailed from its last byte offset. A file
  seen for the first time is primed from its last 256 KB only; nothing is re-read. Records it ignores without parsing (prefix check):
  `api-request*`, `queue-operation`, `file-history-*`, `attachment`, `tools-used`, `cost-state`, mode/permission/owner records. Lines > 8 MB are
  skipped; sidechain (sub-agent) records are ignored.
- **Per session**: `state` working / waiting / done / idle; current tool + short target (`Edit src/foo.ts`, `Bash: pnpm test`, Grep pattern,
  URL, agent description...); last assistant text line; `waitingFor` (AskUserQuestion text, ExitPlanMode, or the hook's permission message);
  ring buffer of the last 50 events (prompt, assistant text, tool_use, tool_result ok / error with its first line, interrupt); files changed
  (absolute paths from Edit / Write / MultiEdit / NotebookEdit inputs, max 200); started (transcript birth time) / updated (last record);
  cwd, `gitBranch`, and the **git worktree root** of the cwd (nearest ancestor with a `.git` dir or `gitdir:` file) with its checked-out branch,
  read from HEAD without spawning git (cached 30 s). Transitions: real user prompt -> working; tool_use -> working (AskUserQuestion /
  ExitPlanMode -> waiting); its tool_result clears the current tool; assistant `end_turn` without tool_use or `system/turn_duration` -> done;
  `[Request interrupted` -> idle. Hook events of Ace-launched sessions also feed it: `UserPromptSubmit` -> working, `Stop` -> done,
  `Notification` (not the idle reminder) -> waiting with the permission message, which the transcript cannot see.
- **Memory cap**: 64 followers, dropped after 1 h without writes; 50 events and 200 files per session.
- **Delivery**: `ai://activity` with the compact summary to every window that called `ai_activity_start` (all project windows: `installAi`
  starts it), at most 4 per second per session (a later one is scheduled). `ai_activity_get(key, file?)` returns summary + events + files; for a
  session nobody follows yet (picked from the list long after its last write) it primes from the tail once and follows it from then on.
- **Display decay** (frontend, `liveState`): Rust state only changes when the transcript does, so a `working` session without a write for 10 min
  shows as idle (crashed, or a very long tool) and a `waiting` one after 60 min.
- Why no PreToolUse/PostToolUse hooks: the transcript records a tool_use the moment Claude emits it and its tool_result when it ends, so they
  would add a hook process per tool call without new information. The one thing the transcript misses (a permission prompt) comes from the
  existing `Notification` hook.

UI:
- **AI Sessions view**: an "Active now" section on top lists working / waiting sessions of every project (spinner pill, current tool line or the
  question, worktree folder); inside each project group live sessions sort first. Each row subscribes to its own activity entry
  (`useStoreSel`), so a busy session re-renders one row. **Single click** opens the **activity pane** under the list (↑/↓ move it along, Esc closes
  it); double-click / Enter still resume or focus the terminal. Context menu: `Show Activity`.
- **Activity pane**: status pill, current tool / question / last message, branch + worktree chips, updated / started, buttons **Go to Terminal**
  (the pane in this window, or **in another Ace window**: each window reports its Claude panes with `ai_panes_set`; `ai_goto` focuses the
  owning window and sends it `ai://goto`, which shows and focuses the pane there), **Open Worktree** (new window; an already open one is
  focused), **Resume** (disabled while an Ace terminal runs it). **Follow Edits** opens each file in this window's editor as the session starts
  editing it. **Files changed** = files the transcript shows it editing + the worktree's current `git status` changes (so the list is filled
  even when Ace started watching mid-session); the file being edited right now is highlighted. Click = open the file with the caret on its first
  changed line vs HEAD (`git_line_changes`), double-click = diff HEAD vs working tree (editor diff tab, `git show HEAD:<rel>`), context menu =
  diff / open / copy path. The "now" line and timeline rows of file tools (Edit, Write, Read, ...) are clickable the same way. Open tabs of the
  session's files are re-read as it moves (files in another worktree are not fs-watched by this window). **Timeline**: the last 50 events, live,
  auto-scrolls unless you scrolled up.
- **Switch Worktree popup** (⌃⌥W): an `AI` badge (spinner = working, orange `AI ?` = needs input) on worktrees where a session is live, tooltip =
  current tool; the "Agent worktrees" header sums its group. Clicking the badge closes the popup and opens that session's activity.
- **Status bar**: `AI: N working · M waiting` (all sessions on this machine, hidden when none); tooltip lists them; click = AI Sessions with the
  session that needs input (else the newest working one) open.

## Cost

Per window and host with a terminal: one `sh` + one `tail` (about 1-2 MB RSS together, 0 CPU while idle), plus one `ssh` client per remote host
(it shares the ControlMaster connection). The JS side is a few Maps and two listeners. The shared watcher only runs while the Claude list is
open or the fallback is enabled for some window; it was already used by the list. AI activity keeps it running while any window is open
(every window starts the feature for its status bar widget); per change it reads only the appended bytes of the changed transcripts.

## Limits

- Claude's real `--settings` hook delivery was not exercised against a real Claude session (tests use a fake that executes the configured
  hook commands with realistic payloads); the hook JSON shape (`hooks.<Event>[].hooks[] = {type: "command", command, timeout}`) is Claude Code's.
- Transcript heuristics can misjudge a long-running tool as a permission prompt (hence the delay) and miss a prompt that is answered quickly.
- No click callback for OS notifications (see above).
- Remote (mc) non-Ace sessions are only watched after an explicit opt-in.
- AI activity is local only (remote transcripts have no watcher); remote sessions show no activity pane content.
- The activity state of an external session is transcript based: a permission prompt in a terminal Ace did not start looks like `working`.
