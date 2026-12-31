# Postman-style Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rearrange the app into a rail, a side column, a top bar and a request-above-response working area.

**Architecture:** `App.tsx` holds two pieces of layout state (which side list, which working-area view) and draws the
shell; existing panels move into it unchanged where possible. The only new logic, the divider position, lives in a pure
module with tests.

**Tech Stack:** React 19, TypeScript, plain CSS (`src/App.css`), `node --test`, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-31-postman-layout-design.md`

## Global Constraints

- One shared code for web and desktop; every feature reachable today stays reachable on both.
- No new colors or fonts (only the variables in `:root`), no new dependencies, icons are our own inline SVGs.
- pnpm only. No two files may differ only by letter case.
- Work on branch `postman-layout`; no push and no merge until the owner asks. `mvp-check/` is never committed.
- Empty response text, exact: `Send a request to see the response here.`
- Only Send uses the accent fill. Narrow means 640px and less. No sideways page scrolling at any width.
- Smoke-test the desktop app only under identifier `dev.playrequest.smoke`, with the default `frontendDist`.

## Review Focus

1. Unsaved edits, a running collection or a connected local agent must survive switching between rail items: views and
   panels are hidden, not unmounted (Task 1).
2. A password link opened on the web must show the set-password form even when the side column is folded (Task 1).
3. Teams chosen while signed out must end at the sign-in form, not a blank area (Task 1).
4. A saved divider position that is junk or out of range must not hide either pane (Task 2).
5. A short window (600px high) must leave both panes usable and scrollable (Task 2).

---

### Task 1: The shell

**Files:**
- Create: `src/Rail.tsx`, `src/SettingsPanel.tsx`
- Modify: `src/App.tsx`, `src/Collections.tsx`, `src/HistoryPanel.tsx`, `src/AccountPanel.tsx`, `src/App.css`

**Interfaces:**
- Produces: `export type Side = "collections" | "history"`;
  `export type Page = "live" | "teams" | "settings"`;
  `Rail({ side, page, onSide, onPage }: { side: Side; page: Page | null; onSide: (s: Side) => void; onPage: (p: Page) => void })`;
  `SettingsPanel({ onClose, children }: { onClose: () => void; children: ReactNode })`.

- [ ] **Step 1: Create the branch** with `git switch -c postman-layout`.
- [ ] **Step 2: `Rail.tsx`.** A `<nav className="rail" aria-label="Sections">` of buttons: Collections, History, Live,
      Teams, and Settings pushed to the bottom. Each is an inline 20px SVG (`aria-hidden`) over its text label, with
      `aria-current="true"` on the chosen one.
- [ ] **Step 3: Grid shell in `App.tsx` and `App.css`.** `.app` is a grid: columns `64px 260px minmax(0, 1fr)`, with
      `.work` (top bar, then the views) in the third and `.foot` (ConsolePanel, RunBar) across the bottom row.
      ConsolePanel and RunBar leave the editor view, so they show on every page.
- [ ] **Step 4: Side column.** `<aside>` keeps the collections and history, both mounted, the other one `hidden`.
      Above the tree: add/open collection, Import file, Import folder. `HistoryPanel` drops its `<details>` wrapper for a
      `<section className="history">` with the heading `History`. `Collections` loses the `top` and `footer` props and the
      theme select.
- [ ] **Step 5: Top bar.** Search and commands (`Ctrl+K`), then `EnvironmentBar`, then `AccountPanel` at the right end,
      its `<details>` styled as a drop-down that overlays the page and stays inside the window.
- [ ] **Step 6: Settings page.** `SettingsPanel` holds the theme select, `NetworkPanel`, `AgentPanel` or
      `DesktopAgentPanel`, and the shortcut list from `SHORTCUTS`. It stays mounted and `hidden` when not shown.
- [ ] **Step 7: `LinkPanel`** (web only) moves to the top of `.work`, outside every page.
- [ ] **Step 8: Run `pnpm test` and `pnpm build`.** Expected: all pass, no type errors.
- [ ] **Step 9: Check in the web app.** Type in a request, visit each rail item and come back: the text is still there.
      Signed out, press Teams: the sign-in form opens. Open `/set-password?token=x` at 600px wide: the form shows. Start
      a collection run, leave the page: the run bar still follows it.
- [ ] **Step 10: Commit** `Arrange the app as a rail, a side column and a top bar`.

### Task 2: Request above response

**Files:**
- Create: `src/split.ts`, `src/split.test.ts`, `src/Divider.tsx`
- Modify: `src/Editor.tsx`, `src/App.css`

**Interfaces:**
- Produces: `readSplit(raw: string | null): number`, `clampSplit(percent: number): number`,
  `keySplit(percent: number, key: string): number | null` (the request pane's height in percent);
  `Divider({ value, onChange }: { value: number; onChange: (v: number) => void })`.

- [ ] **Step 1: Write the failing test** `src/split.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { clampSplit, keySplit, readSplit } from "./split.ts";

test("a kept position is used, junk is not", () => {
  assert.equal(readSplit("35"), 35);
  for (const raw of [null, "", "abc", "NaN", "Infinity"]) assert.equal(readSplit(raw), 50);
  assert.equal(readSplit("2"), 20);
  assert.equal(readSplit("99"), 80);
});

test("neither pane can be dragged away", () => {
  assert.equal(clampSplit(-10), 20);
  assert.equal(clampSplit(140), 80);
});

test("arrow keys move the divider", () => {
  assert.equal(keySplit(50, "ArrowUp"), 48);
  assert.equal(keySplit(50, "ArrowDown"), 52);
  assert.equal(keySplit(50, "Home"), 20);
  assert.equal(keySplit(50, "End"), 80);
  assert.equal(keySplit(20, "ArrowUp"), 20);
  assert.equal(keySplit(50, "a"), null);
});
```

- [ ] **Step 2: Run** `node --test src/split.test.ts`. Expected: FAIL, `split.ts` not found.
- [ ] **Step 3: Implement `src/split.ts`.** Run the test again. Expected: PASS.
- [ ] **Step 4: `Divider.tsx`.** `role="separator"`, `aria-orientation="horizontal"`, `aria-valuenow`, `tabIndex={0}`,
      label `Resize request and response`. Drag with pointer capture, measured against the parent's height; keys through
      `keySplit`.
- [ ] **Step 5: Editor.** Rows request, divider, response at every width (the two-column rule at 1100px goes). Each pane
      scrolls by itself, with a minimum of 160px. The position is kept in `localStorage` under `split`. With no response,
      error or script output the response pane shows the empty text.
- [ ] **Step 6: Button weights in `App.css`.** Default buttons: outlined, no fill. Send (`.bar button[type="submit"]`
      in the editor) keeps the accent. Small row actions stay text buttons.
- [ ] **Step 7: Run `pnpm test` and `pnpm build`.** Expected: all pass.
- [ ] **Step 8: Check** at 1200x600: drag and arrow keys both move the divider, both panes scroll, a reload keeps it.
- [ ] **Step 9: Commit** `Put the response under the request, with a divider`.

### Task 3: Other screens, dark, narrow

**Files:**
- Modify: `src/App.css`; a panel's `.tsx` only where a check below fails
- Modify: `PROGRESS.md` (not committed unless asked)

- [ ] **Step 1: Narrow rules.** At 640px and less: the rail is a row on top; the side column folds away, and pressing the
      current Collections or History item shows or hides it. Replace the `.app:has(.teams)` rules.
- [ ] **Step 2: Check each screen** (editor, Teams, People, Runner, Mock, Git, Live, Settings, command bar, export
      choices, code panel) in light and dark at 1200px and 375px. Pass means: nothing cut off, no sideways page scroll
      (`document.documentElement.scrollWidth <= innerWidth`), visible focus when tabbing the rail and divider.
- [ ] **Step 3: Desktop.** Build, run a `dev.playrequest.smoke` copy, confirm it loads `http://tauri.localhost/` and that
      each rail item opens. Stop its processes and delete its data folders.
- [ ] **Step 4: Run `pnpm test` and `pnpm build:web`.** Expected: all pass.
- [ ] **Step 5: Commit** `Fit every screen into the new layout`, then update `PROGRESS.md`.
