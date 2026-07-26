# GNOME Workspaces — Research & Implementation Roadmap

Research notes on how GNOME/Mutter handle workspaces, plus a step-by-step plan to implement workspace switching pills/dots in orbit-notch (Dynamic Bar). **No application code in this document** — implementation comes later.

---

## 1. GNOME workspace model

### What a workspace is

In Mutter, a **workspace** (`Meta.Workspace`) is a set of windows that share one virtual desktop. Only one workspace is active at a time; windows on inactive workspaces are unmapped. EWMH historically called the same concept a “desktop.”

Key `Meta.Workspace` capabilities (used by Shell / extensions):

- `activate(timestamp)` / `activate_with_focus(window, timestamp)` — switch to this workspace
- `index()` / workspace index property — 0-based position
- `list_windows()` — windows on this workspace (plus sticky); no override-redirect
- `get_neighbor(direction)` — adjacent workspace in layout (`Meta.MotionDirection`)
- `get_work_area_for_monitor` / `get_work_area_all_monitors` — usable area after panels/struts
- Signals: `window-added`, `window-removed`
- Property: `active` — bindable for UI ornaments

### Who owns the list

`Meta.WorkspaceManager` (exposed in Shell as `global.workspace_manager`) owns the ordered list of workspaces:

| Operation | API |
|---|---|
| List / count | `get_workspaces()`, `n_workspaces` / `get_n_workspaces()` |
| Active | `get_active_workspace()`, `get_active_workspace_index()` |
| By index | `get_workspace_by_index(i)` — returns `null` if out of range |
| Add / remove | `append_new_workspace(activate, timestamp)`, `remove_workspace(ws, timestamp)` |
| Reorder | `reorder_workspace(ws, new_index)` |
| Grid layout | `override_workspace_layout(...)`, `layout-rows` / `layout-columns` |

GNOME Shell UI (Overview, workspace switcher popup, extensions) talks to this manager **in-process**. Wayland clients do not get a general workspace protocol from Mutter for security/model reasons.

### Dynamic vs static workspaces

**Dynamic (default):** Mutter keeps at least one empty trailing workspace. Opening or moving windows can create more; emptying can remove unused ones. Controlled by:

```text
org.gnome.mutter dynamic-workspaces  →  true
```

**Static:** Fixed count. Disable dynamic mode and set the count:

```text
gsettings set org.gnome.mutter dynamic-workspaces false
gsettings set org.gnome.desktop.wm.preferences num-workspaces 4
```

A pills/dots UI **must** rebuild when `n-workspaces` changes; hard-coding a fixed number of indicators breaks dynamic mode.

### Workspace names

Human-readable labels come from WM preferences, not from Mutter objects themselves:

- Read: `Meta.prefs_get_workspace_name(index)`
- Store: `org.gnome.desktop.wm.preferences` key `workspace-names` (`as` / string array)

Useful for tooltips; not required for a minimal dots strip.

### Multi-monitor behavior

Workspaces are **global**: the same workspace index applies across all monitors. Switching workspaces switches the whole session, not one monitor’s stack.

`org.gnome.mutter workspaces-only-on-primary`:

- When `true`, windows on non-primary monitors behave as if on all workspaces (they stay visible while you switch).
- This is **not** per-monitor independent workspaces. True per-monitor workspaces would require deep Mutter/Shell model changes and are out of scope.

### Wayland vs X11

- Prefer in-process Shell APIs (`global.workspace_manager`, `Meta.*`).
- Do **not** rely on X11 root-window EWMH (`_NET_CURRENT_DESKTOP`, etc.) for switching or listening — fragile or unavailable under pure Wayland.
- Session D-Bus does **not** expose a stable “switch workspace” API on modern GNOME (Shell Eval is locked down). Third-party extensions (e.g. ws-dbus) exist for scripting from outside Shell; Dynamic Bar runs **inside** Shell and should use Meta directly.

---

## 2. API cheat sheet for Shell extensions

### Access

```text
const workspaceManager = global.workspace_manager;  // Meta.WorkspaceManager
```

(`global.workspaceManager` may also appear in newer GJS bindings; upstream workspace-indicator uses both `global.workspace_manager` and destructuring `{workspaceManager} = global`. Prefer `global.workspace_manager` for consistency with Dock-era Shell 49/50 code.)

**Deprecated:** `global.screen` workspace APIs (pre ~GNOME 3.28).

### Switching

```text
const ws = workspaceManager.get_workspace_by_index(index);
if (ws)
    ws.activate(global.get_current_time());
// or, from a Clutter event:
ws.activate(event.get_time());
```

Neighbor-based (no dedicated “next/previous” method — layout may be a grid):

```text
active.get_neighbor(Meta.MotionDirection.DOWN).activate(global.get_current_time());
```

`get_neighbor` returns the same workspace if there is no neighbor in that direction (safe at edges).

Scroll: prefer the Shell helper so behavior matches system settings / Overview:

```text
Main.wm.handleWorkspaceScroll(event);
```

### Signals to connect

| Signal | When to use |
|---|---|
| `notify::n-workspaces` | Rebuild the pills/dots list (dynamic add/remove) |
| `workspace-switched` | Update which pill looks active (often `connect_after`) |
| `active-workspace-changed` | Alternative / complement for active index updates |
| `workspaces-reordered` | Optional; re-sync order/ornaments if reorder can happen |

Per-workspace:

| Signal / property | When to use |
|---|---|
| `Meta.Workspace:active` | Bind or watch for active styling on a single pill |
| `window-added` / `window-removed` | Only if showing occupancy (badges); not needed for plain dots |

Disconnect every handler in `destroy()` (same discipline as `Dock`).

### Official reference

The GNOME Shell Extensions **workspace-indicator** module is the canonical in-tree pattern:

- Rebuild thumbnails/items on `notify::n-workspaces`
- Activate with `get_workspace_by_index(i).activate(time)`
- Bind `workspace.active` → UI `active` style
- Labels via `Meta.prefs_get_workspace_name`
- Scroll via `Main.wm.handleWorkspaceScroll`

Source (upstream): `extensions/workspace-indicator/workspaceIndicator.js` in gnome-shell-extensions.

---

## 3. Constraints for orbit-notch

| Constraint | Implication |
|---|---|
| ESM only (`import` / `export`) | Match `modules/dock.js`, not legacy `imports.gi` |
| Shell 49 / 50 | Use `Meta.WorkspaceManager` via `global.workspace_manager` |
| Wayland-first | No X11/`Meta.Display` legacy workspace hacks |
| Module split | Logic lives in `modules/workspaces.js` |
| Lifecycle | Construct in `extension.js` `enable()`, tear down in `disable()` (reverse order) |
| UI v1 | Compact **pills/dots** strip for the future main Dynamic Bar (`instructions.md`) |
| Pattern | Mirror `Dock`: `St.BoxLayout`, `_redisplay()`, `getActor()`, clean `destroy()` |

---

## 4. Current repo fit

| Piece | State |
|---|---|
| [`instructions.md`](../../instructions.md) | Lists `workspaces.js` as “workspace switching pills/dots” |
| [`modules/workspaces.js`](../../modules/workspaces.js) | Empty stub (`constructor` / `destroy` only) |
| [`extension.js`](../../extension.js) | Does **not** import or construct `Workspaces` |
| GSettings schema | No workspace-related keys |
| Stylesheet | No workspace pill classes |
| Main bar host | Not built yet — `Dock.getActor()` also unused; island chrome exists via Notifications/notch |

**UI decision (fixed for v1):** compact pills/dots strip with injectible actor (`getActor()`), same shape as Dock. Not an island tab, not Overview thumbnails.

---

## 5. Step-by-step implementation (code later)

Execute these steps in order when implementing. Do not skip lifecycle/teardown.

### Step 1 — Flesh out the `Workspaces` module shell

In `modules/workspaces.js`:

- Keep the exported `Workspaces` class.
- In the constructor, create an `St.BoxLayout` (e.g. style class `dynamic-bar-workspaces`) with `reactive: true`, centered vertically like Dock.
- Implement `getActor()` returning that box for future bar injection.
- Import only what you need: `Clutter`, `St`, `Meta`, and `Main` from `resource:///org/gnome/shell/ui/main.js`.

### Step 2 — Connect to `global.workspace_manager`

- Store `this._wm = global.workspace_manager`.
- Connect:
  - `notify::n-workspaces` → full `_redisplay()` (rebuild children)
  - `workspace-switched` (and/or `active-workspace-changed`) → update active ornament without necessarily destroying all children, **or** simply call `_redisplay()` for simplicity in v1
- Prefer `connectObject` / tracked handler ids so `destroy()` can disconnect cleanly (match Dock’s explicit id fields if that style is clearer in this codebase).

### Step 3 — `_redisplay()` builds one pill/dot per workspace

- Clear the box (`destroy_all_children`).
- Loop `i` from `0` to `n_workspaces - 1`.
- For each index, create a small `St.Button` (or `St.Bin` + button) with a style class such as `dynamic-bar-workspace-dot`.
- On click: `get_workspace_by_index(i)?.activate(event.get_time() \|\| global.get_current_time())`.
- Optional tooltip: `Meta.prefs_get_workspace_name(i)`.

### Step 4 — Active styling

- After building (or on switch), mark the active index with a style class (e.g. `active`), remove it from others.
- Alternatively bind each workspace’s `active` property to the pill (as workspace-indicator does) so Mutter drives the ornament.

### Step 5 — Scroll to switch

- On the box, connect `scroll-event` and forward to `Main.wm.handleWorkspaceScroll(event)`.
- Return the helper’s result (or `Clutter.EVENT_STOP` when handled) so scrolling the strip matches system workspace scroll behavior.

### Step 6 — `destroy()`

- Disconnect all workspace_manager (and any settings) handlers.
- Destroy the box actor; null out references (`_box`, `_wm`, handler ids).
- Must be safe if called twice / after partial construction.

### Step 7 — Wire lifecycle in `extension.js`

- `import { Workspaces } from './modules/workspaces.js';`
- In `enable()`: `this._workspaces = new Workspaces();` (after settings if needed).
- In `disable()`: destroy `_workspaces` **before** or consistently reverse to construction order; null the field.
- Same pattern as `TopbarItems` / `Notifications`.

### Step 8 — Mounting the actor (bar host)

Until a main Dynamic Bar host exists:

- Keep the module **constructed and listening** so enable/disable and signal paths are real.
- **Do not** permanently parent `getActor()` into ad-hoc chrome unless a temporary host is explicitly chosen in a follow-up.
- When the bar host lands (alongside Dock / TopbarItems strips), add `workspaces.getActor()` into the bar layout (position TBD: typically left of center or adjacent to app icons).

Document any temporary chrome mount in a short follow-up note if needed for live testing before the bar exists.

### Step 9 — CSS

In `stylesheet.css`, add minimal rules:

- Strip container spacing/alignment
- Dot size, shape, idle vs `:hover` vs `.active`
- Match existing Dynamic Bar visual language (no generic purple glow / overbuilt cards)

No GSettings keys required for v1.

### Step 10 — Manual test checklist

- [ ] Dynamic workspaces on: open windows until a new workspace appears → new dot appears
- [ ] Empty workspaces collapse → dots shrink in count
- [ ] Static mode (`dynamic-workspaces false`, fixed `num-workspaces`) → fixed dots
- [ ] Click dot → switches workspace; Overview / existing shortcuts still work
- [ ] Scroll over strip → switches like system scroll-on-panel behavior
- [ ] Active ornament tracks keyboard / Overview switches
- [ ] Extension disable → no leftover actors or signal handlers; enable again works
- [ ] Multi-monitor: dots still reflect global index; `workspaces-only-on-primary` does not break the strip

---

## 6. Non-goals / later

Defer until after v1 pills/dots work:

- Overview-style thumbnails or window previews
- Drag-and-drop windows onto workspace pills
- Editable workspace names UI
- Island expanded-section / tab for workspaces
- Extension GSettings toggles (show/hide strip, numbered vs dots)
- Hiding `Main.panel` (separate Dynamic Bar milestone)
- Per-monitor workspace models
- External D-Bus scripting bridges

---

## 7. Sources

- Mutter docs: [Meta.Workspace](https://gnome.pages.gitlab.gnome.org/mutter/meta/class.Workspace.html), [Meta.WorkspaceManager](https://gnome.pages.gitlab.gnome.org/mutter/meta/class.WorkspaceManager.html)
- Mutter headers: `meta-workspace-manager.h` (GNOME/mutter)
- Upstream extension: gnome-shell-extensions `workspace-indicator` (`workspaceIndicator.js`)
- GSettings:
  - `org.gnome.mutter` → `dynamic-workspaces`, `workspaces-only-on-primary`
  - `org.gnome.desktop.wm.preferences` → `num-workspaces`, `workspace-names`
- GNOME Discourse: neighbor + `activate` pattern for next/previous (Florian Müllner)
- Repo: [`instructions.md`](../../instructions.md), [`modules/dock.js`](../../modules/dock.js), stub [`modules/workspaces.js`](../../modules/workspaces.js)
