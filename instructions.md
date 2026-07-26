# Goal
Refactor this forked dynamic island extension into a complete "Dynamic Bar" that replaces the default GNOME top bar.

# Architecture (GNOME 45+ ESM)
- Ensure all files use standard ECMAScript modules (`import` / `export`), not legacy `imports.gi`.
- Split functionality into separate modules inside a `/modules` folder.

# Target Modules
1. `topbarItems.js`: Reparents clock (and optionally tray) into our bar.
2. `dock.js`: Handles favorite apps and running window states.
3. `workspaces.js`: Manages workspace switching pills/dots.
4. `notifications.js`: Retains the original island's media/notification features.
5. `quickSettings.js`: **Full custom Quick Settings UI inside the island** (facade over `modules/qs/*`).
   - Target parity with GNOME QS (privacy, sliders, pill toggles, contextual network, background apps, media, system footer), built phased.
   - Uses session backends (`Gvc`, `NM`, `Main.brightnessManager`, D-Bus, etc.).
   - Does **not** reparent or embed `Main.panel.statusArea.quickSettings`.
   - Phases done: sliders; simple toggles + power; Wi‑Fi/BT (`qs/wifi.js`, `qs/bluetooth.js`); contextual Ethernet/VPN/WWAN (`qs/network.js`); privacy indicators (`qs/privacy.js`).

# Lifecycle
The main `extension.js` must safely instantiate these modules in `enable()` and destroy them cleanly in `disable()`, while also hiding `Main.panel`.
