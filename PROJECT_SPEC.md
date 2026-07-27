# Dynamic Pill — Master Specification & Architectural Blueprint

## 1. Project Vision
Dynamic Pill is a contextual, shape-shifting floating widget for GNOME Shell 50. It replaces traditional static panels and dashboard menus with a free-floating chameleon pill that morphs its size, contents, and behavior based on system events, desktop state, and user interaction.

---

## 2. Core Architectural Pillars

### A. Free-Floating Geometry Engine
- Ripped from GNOME's top panel; rendered as an unconstrained `Clutter.Actor` directly on the root UI layer.
- `Clutter.DragAction` enabled for manual dragging anywhere on screen.
- Edge-snapping math: Snaps flush against screen edges upon mouse release.
- Directional expansion: Expands inward from whichever screen edge it is snapped against.
- Autohide physics: Shrinks or slides slightly off-screen when idle.

### B. Central State Engine (Priority Queue)
The pill is governed by a state machine where higher-priority states override lower ones:
1. **Interruption Level (Highest):** Notifications, incoming calls, screen recording indicators, privacy alerts (Mic/Cam active).
2. **Contextual Level:** Active MPRIS media playback, Desktop Dock state (active when workspace has zero windows).
3. **Idle Level (Default):** Compact pill displaying Clock, Workspace indicator, and unread notification green dot.
4. **Expanded Level (User Action):** Triggered on click; overrides state queue to show the multi-tab Command Center.

---

## 3. Comprehensive Feature Map

### 1. Collapsed Pill (Idle / Contextual States)
- **Time & Workspaces:** Minimalist digital clock and current workspace index.
- **Media Card:** Compact track title, scrolling marquee, play/pause toggle, and live cover art thumbnail.
- **Notification Banner:** Expands temporarily on incoming alert with smooth auto-dismiss back to idle.
- **Status Badges:** Green dot (unread notifications), glowing orange/green dots (microphone/camera active), pulsing red dot (screen recording elapsed time).
- **Live Progress Rings:** Circular indicator for active background downloads or renders.
- **Desktop Dock:** Automatically morphs into a horizontal launcher strip when the active workspace has zero open windows.

### 2. Expanded Dashboard (The Home Section)
- **Header:** Clock, battery status, and navigation icons for deep-dive tabs.
- **Contextual Quick Tiles:** Wi-Fi, Bluetooth, Power Profiles, and Dark Mode toggles (icon-only, automatic VPN injection).
- **Radial Sliders:** Circular ring sliders wrapping around Volume and Brightness icons to conserve space.
- **App Status & Tray:** Native status icons (Discord, Telegram, Karere, etc.).
- **Unread Alerts:** Truncated list of unread notifications with inline quick-reply capability.
- **Clipboard Card:** Last copied text snippet or thumbnail preview with one-tap re-copy.
- **Audio Routing Quick-Toggle:** One-tap audio output switcher (Speakers vs. Bluetooth).
- **Compact Media Player:** Interactive transport controls, album art, and volume slider.

### 3. Dedicated Expanded Tabs
- **Home:** The primary command dashboard.
- **App Drawer & GNOME Search:** Full grid of installed apps paired with native GNOME Search (Files, Calculator, Settings, Launchers, Terminal runner).
- **Shelves (Drop Zone):** Interactive drag-and-drop stash for holding files between workspace switches or beaming via LocalSend/GSConnect.
- **Clipboard History:** 30-item persistent cache (Text, Images, Files/Videos) with a clear option.
- **Quick Settings & Audio:** Full menu for network, display, sound device routing, and power profiles.
- **Media Hub:** Multi-player manager, scrolling lyrics, and queue view.
- **System Vitals:** Live CPU, RAM, and Network graphs powered by `libgtop`.
- **Window & Workspace Manager:** Visual overview of opened windows sorted by workspace.

---

## 4. Key UX & Design Standards
- **Adwaita Integration:** Translucent dark background using `Shell.BlurEffect`.
- **Spring Physics:** Fluid Clutter animations with slight bounciness on state transitions.
- **Chameleon Accent Glow:** Extract dominant colors from active album art or wallpaper to cast subtle border gradients.
- **Global Hotkey:** `Super + P` to instantly expand the pill and focus search from anywhere.

---

## 5. Development Roadmap (Phased Execution)
- **Phase 1: Geometry & Floating Engine** (Free-floating actor, draggability, edge-snapping math, autohide physics).
- **Phase 2: Central State Manager** (Priority queue and state transition logic).
- **Phase 3: Vertical Slices** (Iterative feature + UI development for Idle, Home Dashboard, Search, Clipboard, and Vitals).
