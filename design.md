# ZhowTime Design Specification

> Unified show control, synchronized media playback, and lighting automation

| Field | Value |
| --- | --- |
| Status | Active implementation specification; live playout refactor in progress |
| Document version | 1.2 |
| Product target | Professional live performance and event playback |
| Initial platform | Windows 10/11 x64 |
| Application shell | Tauri v2, React, TypeScript |
| Real-time engine | Rust, separate native process |
| Project format | Versioned `.zhow` manifest with external assets |
| Portable package | `.zhowpkg` archive |

## 1. Purpose

ZhowTime is a desktop show-control system that synchronizes video, multichannel audio, DMX lighting, and external control messages. It is intended for live environments where the operator must be able to prepare detailed cues and execute them safely under time pressure.

The product combines two working models:

1. **Playback Workspace** — a horizontal chain of large, low-risk event controls for live operation.
2. **Timeline Workspace** — a multi-track editor for frame-, sample-, and cue-accurate authoring.

This document is the canonical product and technical design. It refines the original blueprint where necessary, defines safety and performance requirements, and provides implementation boundaries that can be tested.

## 2. Product Principles

1. **The stage output is more important than the editor.** Playback must not depend on React rendering, WebView responsiveness, autosave, waveform generation, or other non-real-time tasks.
2. **Every live action is explicit and observable.** The operator must always be able to distinguish what is playing, what is selected for inspection, and what will happen next.
3. **Editing must not mutate the active show plan in place.** Changes are validated, compiled, and atomically applied at a defined safe boundary.
4. **Time is represented with integers.** Floating-point seconds are not used as the canonical timeline representation.
5. **Failures degrade safely and visibly.** Device loss, decode failure, IPC loss, and UI failure each have a documented policy.
6. **The system is local-first.** A show can be opened, validated, edited, and performed without internet access.
7. **Project files remain portable and recoverable.** Saves are atomic, schema migrations are explicit, and packages include checksums.
8. **Defaults favor live safety.** Potentially destructive operations are guarded, while normal `GO`, pause, and navigation remain fast.

## 3. Goals and Non-Goals

### 3.0 Live playout refactor directive

ZhowTime is a live event playout and DAW-style audio control system, not a general-purpose NLE.
The authoring model deliberately moves creative compositing and screen mapping to dedicated video
servers or switchers. Within one event, a physical `OutputTarget` owns at most one `VideoTrack`:

```text
Video Track: Main LED      -> HDMI 1 / display-1
Video Track: Stage Backdrop -> HDMI 2 / display-2
Audio Tracks: Click, FOH, Dialog -> independent output buses
```

Video clips are destructive-free cue edits only: trim in/out, split at the playhead, and linear
fade-in/fade-out envelopes. Blend modes, multi-layer compositing, spatial transforms, corner pins,
keyframed video properties, and picture-in-picture are intentionally absent from the project model.
Audio remains independently routable, sample-accurate, and DAW-like with per-track gain, pan,
solo/mute, meters, and output-bus routing.

The live UI uses a Resolve-inspired charcoal workstation palette: `#121212` application background,
`#1E1E1E` panels, cyan `#00D2FF` for playhead/output selection, amber `#E08B26` for active
transport, red `#E53935` for mute/fault, and yellow `#FBC02D` for solo. Controls are flat and
borderless; status is still conveyed with text, icons, and state labels rather than color alone.

### 3.1 Goals

- Run synchronized video, audio, DMX, OSC, MIDI, and allowlisted UDP cues.
- Support a cue-chain workflow optimized for a single live operator.
- Provide granular timeline editing with snapping, keyframes, markers, loops, and tempo-aware quantization.
- Route up to 64 logical audio channels to physical outputs.
- Stream DMX through OpenDMX, Enttec DMX USB Pro, Art-Net 4, and sACN.
- Recover from frontend/WebView reload without interrupting an already-running native show engine.
- Preflight an entire show before arming live output.
- Package a project and all referenced assets for transfer to a backup computer.
- Make every stage-affecting state transition auditable in a timestamped session log.

### 3.2 Version 1 non-goals

- Cloud collaboration or mandatory user accounts.
- Mobile authoring.
- A general-purpose scripting runtime in command cues.
- Full video compositing parity with professional NLE applications.
- Audio recording, nonlinear audio restoration, or plugin hosting.
- Distributed render nodes or genlock across multiple computers.
- Safety-critical control of pyrotechnics, motion systems, lasers, or life-safety equipment.
- Guaranteed hard real-time behavior. Desktop operating systems are not hard real-time systems.

External command cues can request actions from other systems, but ZhowTime must clearly state that it is not a certified safety controller. Dangerous devices require their own interlocks and operator authorization.

## 4. Users and Core Workflows

### 4.1 Primary personas

- **Show programmer:** imports media, defines fixtures and patches, creates events, edits timelines, and validates the show.
- **Playback operator:** opens a prepared project, performs preflight, arms outputs, and executes the event chain.
- **Technical director:** reviews device status, routing, logs, redundancy readiness, and failure policies.

One person may hold all three roles.

### 4.2 Critical workflow

1. Launch ZhowTime.
2. Create, open, or import a project.
3. Resolve assets and migrate the project if required.
4. Run preflight.
5. Confirm audio, video, and DMX targets.
6. Enter Live Mode and arm stage outputs.
7. Trigger events with `GO`.
8. Inspect or stage a future event without affecting the current event.
9. Exit Live Mode, save, and export the session log if needed.

### 4.3 Operator modes

| Mode | Purpose | Stage-affecting behavior |
| --- | --- | --- |
| Edit | Author and organize the project | Outputs disarmed by default |
| Rehearsal | Test cues with warnings relaxed | Explicit output patch and arm state |
| Live | Perform the show | Guarded editing; output policy locked |
| Offline Preview | Preview without real devices | Virtual audio/video/DMX sinks |

The active mode must always be visible in the window chrome and encoded by both text and color.

## 5. Experience Design

### 5.1 Workstation UX direction

ZhowTime uses the information density and task discipline associated with DaVinci Resolve, Cubase,
and Ableton Live. The goal is not to copy their visual identity. The relevant patterns are:

- **DaVinci Resolve:** task-oriented workspaces, persistent viewers, dense inspectors, and clear
  separation between media organization and timeline work.
- **Cubase:** precise track controls, scalable automation lanes, deep keyboard access, and
  information-rich status bars.
- **Ableton Live:** immediate state visibility, compact controls, restrained decoration, and
  fast switching between performance and arrangement contexts.

The resulting interface is a production workstation, not a marketing dashboard.

#### Density rules

1. Functional content should occupy at least 85% of the usable application interior at 1920×1080.
2. Empty space exists only to separate control groups or improve target acquisition. Large hero
   areas, decorative cards, oversized headings, blurred glass panels, and ornamental gradients are
   prohibited in production workspaces.
3. Use a 4 px base spacing unit. Normal control gaps are 4–8 px; section gaps are 8–12 px.
4. The standard control height is 24 px, primary transport controls are 32–40 px, tabs are 26–28 px,
   and the status bar is 20–22 px.
5. Information is progressively disclosed through docked inspectors, tabs, and expandable rows,
   not by navigating through modal screens.
6. Text labels remain visible for high-risk and infrequent actions. Icons alone are reserved for
   established transport and editing conventions and always have tooltips.
7. Every dock can be resized, collapsed, moved to a supported edge, or restored through a saved
   workspace preset.
8. Dividers are one physical pixel where possible. Shadows, transparency, and animation are
   minimized to reduce GPU composition cost and visual noise.

#### Persistent application frame

Every main workspace shares a compact frame:

```text
┌ Menu / project / undo / workspace switcher / engine and save state ──────────────┐ 28 px
├ Transport / time / active Tempo Clip / global output controls / warnings ────────┤ 40 px
├ Context toolbar: tools, snap, quantize, zoom, filters, view toggles ──────────────┤ 28 px
├──────────────────────────── resizable workspace content ──────────────────────────┤
├ Status: selection summary / clock / render load / devices / messages ─────────────┤ 22 px
└────────────────────────────────────────────────────────────────────────────────────┘
```

The application frame does not change height when switching workspaces. Mode, armed state, unsaved
state, engine connection, clock source, and blocking faults remain visible at all times.

#### Workspace presets

Built-in presets are:

- **Playback:** event chain dominant, compact live inspector, meters visible.
- **Programming:** timeline dominant, browser and inspector visible.
- **Lighting:** fixture browser, patch, automation, and universe monitor emphasized.
- **Audio:** arrangement, mixer, routing, and meters emphasized.
- **Video Outputs:** stage preview, physical targets, and output-health inspector emphasized.
- **Compact Laptop:** one side dock at a time with keyboard toggles.

Panel geometry and visibility are stored per user, not in the show file. `Reset Workspace` always
restores a usable layout.

### 5.2 Project Launcher

The launcher uses the full content area rather than a centered welcome card:

```text
┌ Actions 160 px ┬ Recent projects table (fluid) ┬ Details / recovery 300 px ┐
│ New Project    │ Name | modified | location     │ selected project summary  │
│ Open Project   │ pinned and searchable          │ schema / assets / backup   │
│ Import Package │ keyboard-navigable rows        │ Open / Recover / Reveal    │
└────────────────┴─────────────────────────────────┴───────────────────────────┘
```

The left action rail remains narrow. The recent-project table receives most of the width and supports
pinning, text search, keyboard navigation, sortable modified time, and path display. The right detail
pane reports project metadata, autosave availability, missing location, and last-open errors without
opening a modal.

New Project is a compact sheet or docked form with sensible defaults. Advanced hardware settings are
collapsed initially because they can be configured later. Required fields are:

- Project name and location.
- Display frame rate: 24, 25, 29.97 drop/non-drop, 30, 50, 59.94 drop/non-drop, or 60.
- Audio sample rate: 44.1, 48, or 96 kHz.
- Canvas resolution and refresh target.

Tempo is deliberately absent from project creation. Musical timing is authored only by adding a
Tempo Track and one or more Tempo Clips inside an event.

Optional initial DMX universes and output profiles are in an expandable `Hardware defaults` section.
Validation is inline and does not erase entered values. `Enter` creates when the form is valid;
`Escape` closes the sheet.

The launcher provides:

- New Project.
- Open `.zhow`.
- Import `.zhowpkg`.
- Recent-project pinning, search, removal, and missing-location repair.
- Recovery of autosaved projects.
- Clear reporting for missing files, incompatible schemas, and failed migrations.

No hardware device is permanently identified only by its display name. Stable device identifiers are
stored where the operating system or driver provides them, with a user-editable fallback match rule.

### 5.3 Playback Workspace

Playback is optimized for rapid scanning rather than oversized cue cards. The event chain occupies
the center and the live inspector uses a resizable bottom dock:

```text
┌ Group tabs / filter / event count ────────────────────────────────────────────────┐
├ Event 01 ┬ Event 02 PLAYING ┬ Event 03 NEXT ┬ Event 04 ┬ … horizontal virtualizer ┤ 55–70%
│ compact  │ progress + time  │ warning/state │ compact  │                         │
├ Now Playing / Inspect tabs ───────────────────────────────────────┬ meters/status ┤ 30–45%
│ ruler, markers, loop, notes, outputs, next action                  │ A/V/DMX meters│
└───────────────────────────────────────────────────────────────────┴───────────────┘
```

The operator can collapse the bottom inspector to a 28 px summary strip. The event chain then uses
the released space. The meter dock is 160–240 px wide and may be hidden when another hardware meter
is used.

#### Group, filter, and global controls

- Event group tabs and overflow menu.
- Search, event-state filter, and jump-to-event.
- Master audio, video opacity, and DMX grand master with numeric readouts.
- Selected Tempo Clip BPM, meter, grid division, and tap-tempo controls when the live or inspected
  event contains a Tempo Track; no project-global tempo control is shown.
- Output-arm state and compact device summary.
- Separate `STOP ALL` and `BLACKOUT` controls with guarded placement.

`STOP ALL` stops playback and applies the configured end behavior. `BLACKOUT` immediately forces the
DMX dimmer mask and video opacity to zero without destroying the current playhead state. Audio
behavior for blackout is configurable and defaults to unchanged.

#### Horizontal event chain

Event blocks use a compact minimum width of approximately 180 px and expand only when the workspace
has spare width. A 1920 px screen should show at least seven ordinary events without zooming. The
chain is virtualized so only visible and overscan blocks exist in the DOM.

Each event block contains:

- Sequence number, name, duration, and optional short label.
- Ready, loading, playing, paused, completed, skipped, or fault state.
- Playback progress and remaining time when active.
- Next-action icon and short label.
- Consolidated warning badge with severity count.
- Optional one-line operator note, hidden in the most compact density.

Block hit targets are intentionally separated:

- **GO strip:** a consistent 32–40 px top or left strip triggers the event.
- **Body:** selects for inspection without changing playback.
- **Edit command:** opens the Timeline Workspace.
- **Context menu:** exposes duplicate, move, color, preflight, and edit actions.

During Live Mode, double-click is not used as the only way to perform a stage-affecting action.
Keyboard `Space` maps to `GO` only when focus is not inside a text input and the shortcut policy
permits it.

#### Live monitor and staging inspector

The two tabs are independent:

- **NOW PLAYING** is read-only in Live Mode and follows the engine.
- **INSPECT / STAGING** follows operator selection and never steals the live playhead.

The dock fits the time ruler, loop range, markers, next action, runtime warnings, and selected output
status into one view. Secondary properties use a two-column property grid instead of vertically
stacked form cards.

#### Visual state requirements

State must not rely on color alone. Every status combines text, iconography, border treatment, and
color. The current event, inspected event, next event, and last completed event remain distinct.
Playing state has the strongest visual hierarchy; selected-but-not-playing state must never resemble
it.

### 5.4 Timeline Workspace

The Timeline Workspace uses a traditional DAW/NLE arrangement:

```text
┌ Browser 220 px ┬ Track headers 180–240 px ┬ Timeline canvas (fluid) ┬ Inspector 280 px ┐
│ assets/fixture │ arm mute solo route       │ ruler, clips, curves   │ selected values   │
│ search/filter  │ meters and disclosure     │ playhead and markers   │ tabs by context    │
├────────────────┴────────────────────────────┴────────────────────────┴────────────────────┤
│ Optional lower zone: mixer / keyframe editor / routing / media metadata                │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

The timeline canvas always receives the largest flexible area. Side docks have strict minimum and
maximum widths and collapse with single shortcuts. The lower zone opens only when requested and
remembers its last useful height.

The workspace contains:

- Time ruler with timecode, bars/beats, samples, or seconds display.
- Virtualized track list with stable ordering and fixed track headers.
- A video-output region above the audio region. Each row is labeled with its physical
  `OutputTarget`; a target may appear exactly once per event.
- A DAW audio region with per-track gain, pan, solo/mute, dB meters, and output-bus routing.
- An optional structural Tempo Track pinned above the content regions.
- Playhead, selection range, loop range, markers, and punch/preview range.
- Persistent snap, grid-visibility, per-track quantize, ripple, and zoom controls.
- Contextual inspector for event, track, clip, keyframe, fixture, and command properties.
- Undo/redo scoped to the draft document.
- Overview/minimap only for large timelines, hidden otherwise.

Editing operations include:

- Move, trim, split, duplicate, delete, mute, solo, lock, group, and range selection.
- Video cue edits are limited to trim in/out, split/cut, and linear fade envelopes. Screen mapping
  and compositing are delegated to the assigned output hardware.
- Ripple behavior as an explicit visible toggle, off by default.
- Keyframe interpolation: step, linear, and cubic Bezier.
- Audio gain, pan, fades, routing, and optional EQ.
- DMX values by fixture attribute rather than only raw channel.
- OSC, MIDI, and allowlisted UDP commands.

#### Tempo Track timeline behavior

The Tempo Track is a normal compact timeline row with specialized semantics:

- It occupies the first row and remains pinned while lower tracks scroll vertically.
- Its clips use the same selection, handles, context menu, clipboard, keyboard nudging, and trim
  feedback as media clips, avoiding a separate tempo-editing workflow.
- A Tempo Clip header shows BPM and meter; narrow clips abbreviate intelligently rather than
  increasing row height.
- Musical grid lines are rendered only beneath each Tempo Clip's horizontal range. Free-time gaps
  show the ordinary time-based grid with a subtle boundary marker so the mode change is obvious.
- Grid lines use major bar, beat, and selected-division emphasis without painting opaque bands over
  content. At low zoom, subdivisions are culled before labels to protect render performance.
- Lower track headers show `MAG`, `Q`, and `MLOCK` indicators for edit snap, runtime quantization,
  and the musical-lock default. Disabled or unavailable controls remain visible with an explanatory
  tooltip instead of shifting the layout.
- Hovering a tempo boundary highlights the lower clips/cues affected by a trim or BPM change.
- The Problems panel links invalid musical anchors or quantized gaps directly to both the dependent
  object and its Tempo Clip.

The editor may preview a draft, but `SAVE & APPLY` means:

1. Validate the draft.
2. Compile it into an immutable runtime plan.
3. Report errors in a docked Problems panel without changing live playback.
4. Apply immediately only if stopped, or at a supported safe boundary if running.

### 5.5 Interaction and input efficiency

#### Selection and editing

- Single click selects; `Ctrl` toggles; `Shift` extends ranges.
- Inline numeric fields support direct typing, arrow-key increments, coarse/fine modifiers, and
  expression input where safe.
- Dragging shows exact delta and snap target in the status bar.
- Context-sensitive commands appear near the pointer only when requested. The Timeline Workspace
  has no secondary action toolbar: import, event/track creation, markers, loop, preview, edit
  history, Fit, and Audio Setup are reachable from contextual menus or documented shortcuts.
- Focus never jumps to another dock because engine telemetry updates.
- Modals are reserved for destructive confirmation, file-system selection, and blocking migration
  decisions.

#### Keyboard and control surface behavior

Default shortcuts:

| Shortcut | Action |
| --- | --- |
| `Space` | GO when permitted |
| `Esc` | Cancel selection/drag; never doubles as Stop All |
| `L` | Toggle event loop |
| `Shift+L` | Set loop region to selection |
| `Ctrl+S` | Atomic save |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo/redo draft edits |
| `F2` | Rename selected event |
| `Ctrl+F` | Search events |
| `F5` | Playback Workspace |
| `F6` | Timeline Workspace |
| `Ctrl+1` / `Ctrl+2` | Toggle left/right docks |
| `Ctrl+J` | Toggle lower zone |

Shortcuts are remappable. MIDI and OSC inputs can be mapped to commands through a learn screen. Live mappings require conflict detection and an input activity monitor.

### 5.6 Rendering and responsiveness requirements

- React renders application chrome and small control groups. The event chain is horizontally
  virtualized; the track list is vertically virtualized; dense timeline content is canvas/WebGPU.
- Engine telemetry is coalesced to at most 30 UI updates per second. Hidden meters and collapsed
  panes do not subscribe to high-rate detail.
- Stores use selectors so a playhead update does not rerender unrelated panels or every event block.
- Canvas drawing is invalidation-based. Static grid, waveform, clip, and automation layers are
  cached independently.
- Use CSS containment on independent panes. Avoid `backdrop-filter`, large animated shadows, and
  continuous layout-affecting animation in production workspaces.
- Pane resizing updates lightweight preview geometry during drag and commits the full layout at the
  end of the interaction.
- Long lists remain responsive at 10,000 events/assets and 100 timeline tracks.
- The minimum supported workspace is 1280×720. At smaller sizes, docks collapse rather than forcing
  the timeline or event chain below usable dimensions.
- A 1920×1080 Playback Workspace should show global status, at least seven normal events, the active
  timeline/loop, next action, warnings, and output meters simultaneously.
- Initial workspace switching target is below 100 ms with no engine interruption.

### 5.7 Approved DAW/NLE interaction contract

This section is the authoritative merge of the detailed UX/UI/QOL plan into the product design. It
applies to Playback, Timeline, and Assets and resolves the rough area-placement sketch into concrete
behavior. The interface must remain dense and production-oriented without allowing inspection or
ordinary editing gestures to change live output accidentally.

#### Persistent borderless frame and workspace ownership

- The desktop app uses a 34 px borderless custom title bar with native minimize, maximize/restore,
  close, drag, double-click maximize, resize, Snap, taskbar, and multi-monitor behavior where the
  platform permits it. Project title, dirty state, safety mode, output-arm state, engine health, and
  window controls remain visible in the chrome.
- `PLAYBACK`, `TIMELINE`, and `ASSETS` are persistent primary workspace tabs. `F5`/`Ctrl+1`,
  `F6`/`Ctrl+2`, and `F7`/`Ctrl+3` switch them without stopping transport or changing the live,
  staged, or inspected event. The last workspace and user layout preferences are local preferences,
  not portable project data.
- Workspace controls are truthful: a visible enabled control performs its labeled action, a disabled
  control explains why, and a control with no implemented deterministic behavior is not presented as
  functional.
- State color is carried by tonal surface fills, text, icons, or horizontal indicators. Do not use
  colored vertical side stripes, `border-left` accents, or left-edge inset shadows on cards, buttons,
  tabs, rows, badges, or panels; state styling must not change the control's hit region.

#### Playback workspace placement and separation

The Playback workspace follows this fixed vertical hierarchy:

1. Full-width event-group tabs.
2. A horizontally scrolling event-block strip. Every block has separate, non-overlapping
   `PLAY/STAGE` and `INSPECT` hit regions.
3. A full-width playback-control, telemetry, active-event ruler, marker, loop, and playhead band.
4. A lower work area with the event inspector and mixer on the left and permanently identified
   `PROGRAM / LIVE` and `PREVIEW / INSPECT` viewers stacked on the right.

Inspecting an event changes only inspection state. It never stages, launches, seeks Program, changes
the live event, or recalls that event's draft mix. Activating `PLAY/STAGE` on an unstaged event stages
it; activating the already-staged event or the dedicated `GO` command launches it. `Enter` is the
explicit GO shortcut. Space defaults to no output action in Live Mode and may pause/resume only in a
clearly identified rehearsal context.

Program position is engine-owned and amber. Preview/edit position is UI-owned and cyan. When both
refer to the same event they remain independently visible and labeled. Program is read-only; the
Preview viewer is muted and may inspect media without claiming to be the engine's composited output.

#### Event-scoped mixer and pinned global Master

- The event-channel section is rebuilt from the inspected event's audio tracks in stable track order.
  Gain, pan, mute, lock, routing labels, meters, and faults belong to those event tracks and update
  only that event draft.
- Event channels use slim Cubase-style vertical strips: fixed header and routing label, adjacent
  vertical peak meter and level fader, numeric gain readout, compact horizontal pan, then M/S/L
  buttons. Ordinary strips target 68-76 px; Master is slightly wider for stereo meters and output
  health. Only event strips scroll horizontally.
- Switching inspection between events must not stage an event, recall its mix onto Program, or move
  either live transport or preview unless the user explicitly seeks Preview.
- When inspection differs from Live, the mixer identifies both and provides `FOLLOW LIVE` as an
  inspection action only.
- The global Master is project state, is outside the event-channel scroller, stays pinned on the
  right, and remains visible even for events with zero audio tracks. Its width, identity, master
  level, output device, stereo meters, health, and fault state do not reset or reorder between events.
- Locked tracks make event gain, pan, and mute read-only while keeping Unlock available. Solo remains
  disabled until deterministic solo-bus routing exists.

#### Timeline preview, viewport, and direct manipulation

- Timeline Preview is a local, muted transport isolated from live output. Space toggles Preview;
  J/K/L provide reverse, pause, and forward shuttle with visible rate; Left/Right step a frame;
  Shift+Left/Right navigate edit points; I/O set the temporary preview range. Stage, GO Live, Stop
  Live, Preview, Pause Preview, and Stop Preview remain separate commands.
- The timeline provides pointer-anchored Ctrl+wheel zoom, Shift+Ctrl+wheel track-height zoom,
  context-menu Fit, horizontal scroll, and Off/Page/Continuous follow modes. Manual scroll or edit
  suspends Follow instead of fighting the operator.
  The ruler, markers, authored loop range, preview range, cyan edit/preview cursor, and amber live
  playhead retain distinct semantics.
- The Events sidebar, Preview/Inspector dock, and video-preview height expose drag splitters. A
  splitter double-click collapses its sidebar, and the same handle restores it without changing the
  underlying workspace ownership or command routing.
- Each timeline track exposes an independent vertical resize handle. Shift+Ctrl+wheel over the
  timeline changes vertical track density while Ctrl+wheel changes horizontal time zoom.
- The shared track-control column has a horizontal drag boundary so labels, mute/solo controls, and
  routing controls can be widened without changing the timeline lane geometry.
- Primary-button press on an editable ruler seeks immediately; holding and dragging enters Scrub,
  captures the pointer outside the ruler, continuously updates the playhead, time display, waveform/
  filmstrip context, and Preview viewer, then commits the exact release position. The active ruler
  and cursor visibly identify `SCRUB`. Starting a Timeline scrub pauses Preview and never resumes or
  changes live output implicitly. Scrubbing a live-event ruler creates an isolated inspection cursor
  while the amber engine-owned live playhead continues independently.
- Clip dragging uses a movement threshold, pointer capture, a live ghost, signed delta readout,
  snapping through the shared timeline command path, Escape cancellation, and one atomic commit on
  pointer release. Move and both trim edges enforce event bounds, source bounds, lock state, and
  overlap validation.
- Selection supports single selection and Ctrl-toggle multi-selection. Right-clicking a member of an
  existing multi-selection preserves it. Split, duplicate, and delete use the same validated domain
  operations as toolbar or keyboard commands, and Undo/Redo stores complete draft transactions.
- Track header mute and gain are controlled draft values. Lock is enforced in the domain, output bus
  configuration points to Audio Setup, and nonfunctional Solo is visibly disabled with an explanation.

#### Clip and asset visualization

- Audio clips display real decoded, source-accurate min/max waveform peaks with multiple resolution
  levels and channel separation. The visible interval accounts for source IN, duration, and playback
  rate; trim changes reuse peaks instead of regenerating the entire source.
- Video clips display decoded source-frame filmstrips at bounded screen-space density. The visible
  thumbnails are mapped through source IN and playback rate, preserve aspect ratio, and fall back to
  explicit analyzing, paused, missing, or decoder-fault states rather than fake imagery.
- Waveform and thumbnail jobs use bounded caches keyed by stable asset identity and version data.
  Analysis yields to armed/live output, reports faults without blocking editing, and can be cleared
  or rebuilt from an Asset context menu. Persistent native cache storage and prioritized worker jobs
  remain the scaling path for large shows.
- Asset rows expose inspection, relink, path copy, and cache rebuild actions. Missing media remains
  identifiable and relinkable from both Assets and clip context.

#### Context-menu and right-click contract

Right-click is purposeful and never performs a command merely by opening a menu. Clip, track, ruler,
marker, event, and asset targets build menus from their exact type, selection, lock state, safety
mode, and available command paths. Live-incidental menus never contain GO, output arm, blackout, or
STOP ALL. Destructive actions are separated and name their scope.

Non-actionable empty space is a true no-op: no custom menu, browser menu, selection change, seek,
toast, or undo entry. Empty timeline track lanes are the intentional exception and open the compact
Add Track flow. Text-entry controls may retain ordinary editing behavior. A menu with no executable
action renders nothing. Menus remain inside the window, focus the first valid command, support Arrow
keys, Home, End, Enter, Escape, and outside-click dismissal, and close after execution.

#### QOL, accessibility, and performance baseline

- Workspace state persists locally and failures to save a convenience preference never block show
  operation. Reduced-motion preferences disable nonessential transitions.
- Every state uses text plus shape/border/icon treatment rather than color alone. All icon-only and
  window controls have accessible names; compact labels expose full meaning through tooltips.
- Keyboard handlers ignore text inputs, text areas, selects, and editable content. Escape cancels
  transient editing/menu/drag state and is never an alias for Stop All or application close.
- Dense surfaces use containment and bounded visual caches. High-rate engine playhead telemetry is
  visually smoothed without making React the clock owner. Event virtualization, track
  virtualization, native background media analysis, persistent caches, and layered canvas rendering
  are required before the documented 10,000-event/100-track scale gate.
- The minimum desktop window is 960x640 for the current implementation. Below the full production
  layout size, secondary telemetry and preflight detail collapse before event actions, transport,
  viewer identity, or the pinned Master become unusable.

## 6. System Architecture

### 6.1 Process model

ZhowTime uses three logical layers and two operating-system processes.

```mermaid
flowchart TB
    UI["React + TypeScript UI<br/>Playback and Timeline Workspaces"]
    SHELL["Tauri Core<br/>permissions, files, lifecycle, IPC adapter"]
    ENGINE["zhow-engine process<br/>scheduler and live state owner"]
    AUDIO["Audio engine<br/>decode, mix, route"]
    VIDEO["Video engine<br/>decode, direct output streams"]
    DMX["DMX engine<br/>merge and transmit"]
    CONTROL["Control engine<br/>OSC, MIDI, allowlisted UDP"]
    STORE["Project files, cache, logs"]

    UI <-->|"Tauri commands + ordered channels"| SHELL
    SHELL <-->|"authenticated local named pipe"| ENGINE
    SHELL --> STORE
    ENGINE --> AUDIO
    ENGINE --> VIDEO
    ENGINE --> DMX
    ENGINE --> CONTROL
    ENGINE --> STORE
```

#### Tauri application process

The Tauri process owns:

- Application windows and WebViews.
- Capability enforcement.
- Project file dialogs and non-real-time file operations.
- Conversion between frontend messages and the engine protocol.
- Engine discovery, launch, reconnect, and deliberate shutdown.

#### Native engine process

`zhow-engine` owns:

- The authoritative transport state.
- The compiled show plan.
- The master clock and scheduler.
- Audio streams and audio rendering.
- Stage video windows and GPU resources.
- DMX streams.
- OSC, MIDI, and UDP endpoints.
- Runtime logs and health metrics.

The separate process is required for meaningful UI crash isolation. A normal WebView reload reconnects to the current engine session and requests a full state snapshot before processing deltas.

The engine has an explicit orphan policy:

- In Edit and Rehearsal Mode, loss of the controller heartbeat stops outputs after the configured grace period.
- In Live Mode, the default is to continue the current event and next-action policy while accepting input from already-authorized hardware controls.
- On deliberate application exit, the user chooses Stop Outputs or Leave Engine Running if Live Mode is active.
- A stale orphan engine exposes a local recovery handshake and cannot silently start a second engine for the same project/session.

#### Why direct UI shared memory is not the default

The WebView does not receive Rust pointers. UI telemetry uses ordered, rate-limited snapshots and deltas. Large preview data uses binary responses or GPU/native presentation paths. Shared memory may be introduced between native processes only after profiling demonstrates a need and its synchronization contract is defined.

### 6.2 Dependency rule

Dependencies point inward:

```text
UI -> application protocol -> engine application services -> domain model
                                                |
                                                +-> device adapters
                                                +-> persistence adapters
```

The domain and scheduler crates do not depend on Tauri, React, filesystem dialogs, or concrete device drivers.

### 6.3 Proposed repository layout

```text
zhow-time/
├── design.md
├── README.md
├── package.json
├── pnpm-lock.yaml
├── vite.config.ts
├── src/                            # React frontend
│   ├── app/
│   ├── components/
│   │   ├── launcher/
│   │   ├── playback/
│   │   ├── timeline/
│   │   └── inspector/
│   ├── features/
│   ├── store/
│   ├── protocol/                   # Generated DTO types
│   ├── render/                     # Timeline canvas renderer
│   └── test/
├── src-tauri/                      # Tauri shell only
│   ├── Cargo.toml
│   ├── capabilities/
│   ├── src/
│   │   ├── commands/
│   │   ├── engine_bridge/
│   │   ├── project_io/
│   │   └── lib.rs
│   └── tauri.conf.json
├── crates/
│   ├── zhow-domain/                # Project entities and validation
│   ├── zhow-timebase/              # Rational FPS, ticks, event-local musical grids
│   ├── zhow-protocol/              # Versioned engine messages
│   ├── zhow-project/               # Schema, migrations, packages
│   ├── zhow-scheduler/             # Show-plan compiler and scheduler
│   ├── zhow-audio/
│   ├── zhow-video/
│   ├── zhow-dmx/
│   ├── zhow-control/
│   ├── zhow-fixtures/
│   ├── zhow-observability/
│   └── zhow-test-support/
├── apps/
│   └── zhow-engine/                # Separate native engine executable
├── schemas/
│   ├── project-v1.schema.json
│   ├── project-v2.schema.json       # Event-local Tempo Track model
│   ├── engine-protocol-v1.proto
│   └── fixtures/
├── docs/
│   ├── adr/
│   ├── operator-guide/
│   └── test-plans/
└── fixtures/                       # Test fixture profiles, not user data
```

Use a Cargo workspace for all Rust packages. Commit lockfiles for deterministic application builds.

### 6.4 Technology choices

| Concern | Choice | Notes |
| --- | --- | --- |
| UI | React 19 + strict TypeScript | Components remain presentation-oriented; engine state is external |
| Build | Vite + pnpm | Lock the package manager through `packageManager` |
| Styling | Tailwind CSS plus a small token layer | Live-state colors and dimensions come from semantic tokens |
| Accessible primitives | Headless, audited component primitives | Do not hand-roll focus traps, menus, or dialogs |
| UI state | Zustand-style small stores | Separate engine mirror, project draft, and ephemeral UI |
| Draft updates | Command pattern with immutable patches | Enables bounded undo/redo and precise dirty tracking |
| Timeline | Virtualized retained scene rendered through WebGPU | Provide a Canvas 2D compatibility renderer for unsupported environments |
| Project validation | JSON Schema plus Rust domain validation | Browser validation is advisory; Rust validation is authoritative |
| Engine protocol | Length-prefixed Protocol Buffers | Generated Rust types and explicit compatibility rules |
| Async control plane | Tokio | Never place audio callback work on the async executor |
| Serialization | Serde for projects and settings | Project JSON remains human-inspectable |
| Frontend tests | Vitest + Testing Library | Test behavior and accessibility, not implementation details |
| Desktop E2E | Tauri-supported WebDriver tooling | Pair with direct engine integration tests |

WebGPU is used for the dense timeline and native `wgpu` direct pass-through output, but the two renderers do not share a device or assume cross-process texture pointers. The timeline renderer receives a compact visible-scene description; React renders surrounding controls rather than thousands of clip DOM nodes.

The frontend must run with TypeScript `strict`, exhaustive discriminated-union checks, lint rules for floating promises, and no unchecked `any` at IPC boundaries.

## 7. Time Model and Synchronization

### 7.1 Canonical timeline time

The canonical project rate is:

```text
PROJECT_TICKS_PER_SECOND = 70,560,000
```

This rate represents exact boundaries for 44.1, 48, and 96 kHz samples and for 24, 25, 29.97, 30, 50, 59.94, and 60 fps frames. Timeline locations and durations are signed 64-bit integer ticks.

Rules:

- Durations are non-negative.
- Event-local time begins at tick zero.
- End ranges are exclusive: `[start, end)`.
- Conversion uses checked integer arithmetic with defined rounding.
- Display timecode is a view, never the source of truth.
- Frame rate is stored as a rational numerator and denominator plus drop-frame display mode.
- Tempo is never project-global or an event property. It exists only in Tempo Clips on the optional
  event-local Tempo Track.

```ts
interface FrameRate {
  numerator: 24000 | 25000 | 30000 | 50000 | 60000;
  denominator: 1000 | 1001;
  dropFrame: boolean;
}

type TimelineTick = string; // serialized i64 decimal; avoids JS precision loss

interface TimeRange {
  startTick: TimelineTick;
  durationTick: TimelineTick;
}
```

Rust uses a newtype around `i64`. TypeScript receives ticks as decimal strings and converts them to `bigint` at the boundary.

### 7.2 Runtime master clock

When audio is active, the selected audio output stream is the master clock. The engine maps audio sample position to project ticks and schedules video, DMX, and command events from that monotonic position.

When no audio stream is active, the engine uses the operating system monotonic high-resolution clock. Wall-clock time is used only for logs.

The scheduler must never use the UI clock, animation frames, or network time as its transport source.

### 7.3 Synchronization policy

- **Audio:** never corrected by dropping or repeating output samples during ordinary playback. Decode and resample ahead of the callback.
- **Video:** present the newest frame whose presentation timestamp is due. Drop late frames rather than blocking audio.
- **DMX:** sample the automation state at the scheduled DMX frame time. Coalesce intermediate UI edits.
- **Commands:** enqueue ahead of their due time, emit once using stable cue IDs, and record actual dispatch time.

Optional external MIDI clock, MTC, LTC, or network timecode synchronization is post-v1. The time model must allow these adapters later.

### 7.4 Event-local Tempo Track and musical grid

Tempo is an optional structural track, not project metadata and not a field on the event. An event
may contain zero or one Tempo Track. When present, it is always rendered and serialized first,
pinned above every content track, and cannot be reordered below them. It has no device route,
mute, solo, gain, or output state.

An event without a Tempo Track is valid and runs entirely in absolute time. It has no implicit
120 BPM fallback: bar/beat ruler labels, musical snapping, quantized launch, and beat/bar loop exits
are unavailable until a Tempo Track and applicable Tempo Clip exist.

#### Tempo Clips as grid islands

A Tempo Clip behaves like other timeline clips: it owns a bounded event-local range and projects its
musical grid vertically through all tracks below it. One Tempo Track may contain many Tempo Clips,
which is how an event expresses tempo changes and separate musical regions. The projection is
visible even on tracks that do not use quantization, so timing relationships remain easy to
inspect. Tempo Clips:

- Must be positive-duration, inside the event, sorted, and non-overlapping.
- Use event-local ticks for their range; the canonical timeline remains integer ticks.
- Define tempo as integer microseconds per quarter note plus a time-signature numerator and
  denominator. BPM is a UI representation, not the serialized authority.
- Define their grid phase at the clip start, an optional pickup offset, and the displayed first bar
  number.
- Support the standard move, trim, extend, shorten, split, duplicate, delete, copy/paste, and
  ripple-aware operations used by audio and video clips.
- May be adjacent to express an instantaneous tempo or meter change. The boundary is owned by the
  later clip because timeline ranges are end-exclusive.
- May leave gaps. Every uncovered range immediately returns to the ordinary time-based grid
  selected for the timeline ruler: timecode, frames, samples, or seconds. It has no inherited
  musical grid and musical quantization is unavailable there.
- Start a new grid island by default. An explicit `continueGridFromPrevious` option is allowed only
  when the preceding clip touches it exactly and the boundary is a valid resolved musical boundary.
  The new clip may still change BPM or meter while preserving phase and bar count.
- Use step tempo in the initial release. Tempo ramps are deferred until their beat-integration, editing, and
  round-trip behavior have deterministic tests.

This model supports separate songs, underscoring sections, free-time dialogue, and click-driven
segments inside one event without leaking tempo into unrelated events. Extending a Tempo Clip
extends only its grid coverage. Shortening it exposes a free-time range; it never deletes, moves, or
retimes content below unless that content explicitly uses Musical Lock.

Tempo Clip collision behavior is explicit. Ordinary trimming stops at the neighboring Tempo Clip.
Overwrite, ripple, or swap behavior occurs only when the corresponding editor mode is visibly
active; the application never resolves an overlap by silently changing BPM or deleting a region.

#### Grid projection and track opt-in

Each content track has an independent Grid Policy. The track header provides a compact magnet
toggle plus a division selector. Multi-selection can change the policy for several tracks at once.
Its capabilities are independent so an operator can use only what the track needs:

- `Edit Snap`: move, trim, draw, split, and keyframe operations snap to the chosen division.
- `Runtime Quantize`: externally triggered cues or supported launches wait for the next chosen
  boundary; ordinary pre-authored playback remains at its compiled tick.
- `Musical Lock Default`: newly created clips/cues receive a persisted musical anchor and are
  re-resolved when the owning Tempo Clip changes. Existing objects are not converted automatically,
  and the setting may be overridden per clip/cue.

With every capability off, grid lines remain visible but editing and runtime timing ignore them.
Inside a free-time gap the policy is temporarily unavailable: editing uses the selected time-based
grid, runtime triggers are immediate unless given another explicit absolute-time policy, and no new
Musical Anchor can be created.

Grid visibility and quantization are separate. Hiding the grid never disables a persisted Grid
Policy, and enabling grid visibility never silently activates quantization.

Supported initial divisions are bar, beat, half, quarter, eighth, sixteenth, thirty-second, eighth
triplet, and sixteenth triplet. The division is relative to the Tempo Clip meter, not a hard-coded
4/4 assumption. Swing and groove templates may be added later as explicit clip data; they must
never be inferred from display settings.

#### Absolute and musical timing

Absolute timing remains the default. Existing media does not move when BPM, meter, clip range, or
grid phase changes. This is essential for video frames, fixed-time narration, and programmed
automation.

An object using Musical Lock stores a musical coordinate anchored to a specific Tempo Clip:
`barOffset`, `beatOffset`, and rational `subdivisionOffset`, plus its resolved tick for diagnostics.
The compiler recomputes the tick after a tempo edit and reports every moved object before
`SAVE & APPLY`. If the anchor is deleted or shortened past the object, the draft becomes invalid
until the operator converts the object to absolute timing, selects another anchor, or restores the
Tempo Clip.

Changing tempo never rewrites objects merely using `EditSnap`; snapping affects authoring
operations, while musical lock expresses durable intent.

#### Runtime boundaries

When loop exit is requested:

- `Immediate`: exit at the next traversal of loop out without repeating.
- `1Beat`: arm exit for the next valid beat boundary in the Tempo Clip covering the loop range.
- `1Bar`: arm exit for the next valid bar boundary in the Tempo Clip covering the loop range.

A beat/bar-quantized loop must be fully covered by a continuous, deterministic grid. A loop that
crosses a free-time gap or ambiguous grid reset is rejected. The UI previews the exact resolved exit
tick before arming it.

Tempo never flows implicitly across event boundaries. The outgoing event owns any quantized
transition boundary; the incoming event starts at tick zero and uses only its own Tempo Track.
Cross-event phase locking is a future explicit synchronization feature, not hidden behavior.

#### Compilation and live-edit safety

The show-plan compiler converts each Tempo Clip into a sorted event-local `CompiledTempoRegion`
containing its tick range and exact rational tick-to-musical conversion. It builds a small interval
index for region lookup; it does not materialize every subdivision across a long event. The timeline
renderer generates only visible grid lines, and the scheduler computes the next requested boundary
on demand with checked integer/rational arithmetic. No tempo or quantization calculation runs in
the audio callback.

Compilation produces both tick-to-musical and musical-to-tick diagnostics at every Tempo Clip edge.
Adjacent continued regions must agree on the boundary phase even when BPM or meter changes. A
round-trip mismatch, overflow, or non-forward runtime boundary is a blocking error.

Editing the Tempo Track of the currently playing event creates a draft only. `SAVE & APPLY` may
apply it while stopped, before that event starts, or at a compiler-proven safe boundary. It never
changes the active event's musical clock mid-performance without an explicit operator-approved
policy and a visible affected-object report.

#### Authoring workflow

- `Add Tempo Track` is available only when the event has none and inserts it at the top.
- `Add Tempo Clip` creates a local 120 BPM, 4/4 starting suggestion only for that new clip. This is
  an editor convenience, not a project default.
- Multiple Tempo Clips may be added to the same Tempo Track. Adding one never changes, fills, or
  extends another Tempo Clip automatically.
- Tap tempo, optional audio beat analysis, and transient detection may propose BPM, phase, or
  markers, but the operator must accept the proposal before it becomes authoritative.
- Moving, extending, shortening, splitting, or trimming a Tempo Clip previews affected grid lines,
  newly exposed free-time areas, and all musically locked objects before commit.
- Shortening an event past a Tempo Clip or its dependents leaves a visible invalid draft for the
  operator to resolve; it never silently truncates tempo or content.
- Deleting a Tempo Track or Tempo Clip opens an impact summary when Grid Policies, quantized loops,
  or musical anchors depend on it. The operator can cancel or convert eligible objects to absolute
  timing.
- The Tempo Track can collapse to a compact header to maximize vertical space; its projected grid
  and runtime authority remain active while collapsed.

## 8. Runtime State and Scheduling

### 8.1 Transport state machine

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Loading: engine connected
    Loading --> Ready: plan compiled and preflight passed
    Loading --> Faulted: load or preflight failure
    Ready --> Playing: GO
    Playing --> Paused: pause
    Paused --> Playing: resume
    Playing --> Transitioning: event end
    Transitioning --> Playing: auto-advance
    Transitioning --> Waiting: wait for GO
    Transitioning --> Playing: loop
    Waiting --> Playing: GO
    Playing --> Stopping: stop
    Paused --> Stopping: stop
    Waiting --> Stopping: stop
    Stopping --> Ready: outputs settled
    Faulted --> Loading: retry
```

All commands include:

- Protocol version.
- Command ID for idempotency.
- Session ID.
- Expected engine revision when relevant.
- Monotonic client sequence number.
- Payload.

The engine acknowledges accepted commands with the resulting revision. Duplicate command IDs return the original result and are not executed twice.

### 8.2 Show-plan compilation

The editable project is compiled into an immutable `ShowPlan` before playback:

1. Validate schema and domain invariants.
2. Resolve assets and fixture profiles.
3. Convert timeline objects to canonical ticks.
4. Flatten track state and automation curves into runtime evaluators.
5. Resolve audio routing.
6. Resolve DMX patch addresses and conflicts.
7. Validate command destinations against the allowlist.
8. Build event transition graph.
9. Estimate decode, memory, and device requirements.
10. Produce a content hash and diagnostics.

The active engine holds an atomic reference to one plan revision. A new revision is swapped only:

- while stopped;
- at an event boundary;
- or at another explicitly supported safe point.

In-place mutation of data read by real-time callbacks is prohibited.

### 8.3 Real-time thread rules

Audio callbacks must not:

- Allocate or free heap memory.
- Lock a contended mutex.
- Perform file, network, or device discovery I/O.
- Log synchronously.
- Decode compressed media.
- Call into JavaScript or Tauri.

Use bounded, preallocated single-producer/single-consumer queues for audio blocks and control messages. Queue overflow and underflow are counted and surfaced.

DMX and video workers are latency-sensitive but not audio-callback hard paths. They may use bounded locks where measured and justified.

### 8.4 Event transitions

Supported next actions:

- `AutoAdvance`
- `WaitForGO`
- `LoopEvent`
- `Stop`
- `JumpToEvent`

Jump targets are stable event IDs. Validation detects missing targets and optionally warns about unreachable events or unbounded cycles.

Transitions can define:

- Audio crossfade.
- Video dissolve/cut.
- DMX tracking or release behavior.
- Pre-roll duration.

## 9. Media and I/O Engines

### 9.1 Audio engine

Responsibilities:

- Device discovery and stable-device selection.
- A machine-local, versioned hardware profile containing backend, stable device ID, sample rate,
  channel count, sample format, and default/fixed buffer choice. Hardware profiles are never stored
  in portable project files.
- Decode compressed and PCM assets into an ahead-of-time buffer/cache.
- Sample-rate conversion outside the callback.
- Mix track gain, pan, fades, and optional EQ.
- Route logical buses through a matrix to physical outputs.
- Meter levels using lock-free snapshots.
- Detect underflow, device removal, and format changes.

Backends:

- Windows primary native path: ASIO behind the `zhow-audio/asio` Cargo feature. The default desktop
  development and local release scripts enable it using the external ASIO SDK and LLVM/Clang. Its
  driver matrix is validated during production hardware qualification, and distribution remains
  gated on an applicable Steinberg license; the open SDK route is GPLv3.
- Windows compatibility path: WASAPI through CPAL, using the stable device ID and default supported
  stream format exposed by the host. It remains available through explicit `:wasapi` scripts and is
  never selected silently after an ASIO failure.
- macOS phase: CoreAudio.
- Linux phase: JACK/ALSA subject to a separate support decision.

The first production milestone supports 64 logical source channels and the number of physical outputs exposed by the selected device, capped by validated resource limits.

Audio assets are normalized internally to planar `f32`. Media is decoded before it reaches the audio callback. Large assets use bounded read-ahead rather than full-file memory loading.

The callback is a strict real-time boundary: no heap allocation, locks, file access, logging, device
enumeration, decode, resampling, or routing-graph mutation is allowed inside it. A wait-free
single-producer/single-consumer ring buffer transfers already-routed interleaved `f32` frames into
the device callback. Atomic snapshots carry sample position, peaks, callback load, queue depth,
underflows, and stream errors back to the control plane.

Physical audio follows the same explicit safety lifecycle as other live output:

1. Loading a project probes referenced audio without opening hardware.
2. `ARM OUTPUTS` opens the selected device and starts a silent callback.
3. GO pre-fills the bounded queue before enabling sample consumption.
4. While audio is active, device sample position is the transport delta source.
5. Disarm closes the stream. Device or callback failure pauses transport and preserves the
   playhead.

Edit monitoring is a deliberate exception to the live-output arm gate. In Edit mode, Timeline Play
opens the selected single-device hardware profile and keeps its callback open but silent between
plays. The monitor sample position is still the master clock. Rehearsal and Live modes require
`ARM OUTPUTS`; they never auto-arm. Applying a hardware profile or emitting the bounded per-channel
test tone requires stopped transport and disarmed outputs. Failed reconfiguration retains the
previous working stream and never silently switches from ASIO to WASAPI.

Audio Setup is a dense global panel available from Timeline and Playback. It exposes backend and
device selection, supported rate/channel/format combinations, default or supported fixed buffers,
estimated latency, per-channel meters and two-second 1 kHz/-20 dBFS channel tests, callback load,
queue depth, underflows, and device faults. Successful profiles are atomically persisted in the
Tauri app configuration directory. ASIO profiles expose the vendor Hardware Setup panel. Driver
rescans are stopped/disarmed operations because only one ASIO driver may be loaded at a time;
profile probing and control-panel access release hardware ownership again when complete.

Device loss policy:

1. Emit a high-priority fault.
2. Stop advancing transport by default because audio is the master clock.
3. Preserve the event and playhead.
4. Attempt reconnect without blocking other workers.
5. Resume only by operator action unless a project explicitly enables automatic recovery.

### 9.2 Video engine

Responsibilities:

- Decode using FFmpeg-compatible demux/decode integration.
- Prefer supported hardware decode but retain a software fallback.
- Upload frames to GPU textures.
- Present one decoded stream directly to each assigned physical output target.
- Apply only linear clip fade envelopes; no video blend modes, transforms, masks, or layers exist in
  the runtime plan.
- Present to one or more borderless stage-output windows.
- Provide a reduced-rate UI preview.

The project invariant is one `VideoTrack` per `OutputTarget` within an event. Multi-screen playback
uses multiple output targets and multiple direct tracks; it never uses multiple layers on one target.
Dedicated switchers and media servers remain responsible for compositing, mapping, and graphics.

Stage output windows belong to `zhow-engine`, not the WebView. This lets output continue during a frontend reload.

Each output defines:

- Stable display match rule.
- Resolution and refresh target.
- Fullscreen/windowed mode.
- Canvas mapping.
- Color-space expectation.
- Missing-display behavior.

Missing-display behavior defaults to disabling that output and raising a blocking preflight error in Live Mode. The engine must never silently reroute stage video to the operator display.

Video decode is pre-rolled. A cue is Ready only when required first frames and audio buffers are available.

Phase 4 implementation contract:

- FFmpeg is a sidecar executable, resolved beside `zhow-engine` first and then from `PATH`. ZhowTime
  never downloads or replaces an executable during show startup.
- The decoder emits timestamped RGB frames through a bounded queue. A slow renderer creates visible
  dropped-frame telemetry; it must never create back-pressure on the audio callback.
- The frame scheduler presents the newest due frame from the audio-derived event tick, drops older
  due frames, and retains future frames for pre-roll.
- The direct pass-through frame path remains the deterministic reference path for tests. The
  production path uploads the same validated frame to the target-specific GPU output with no
  compositing pass.
- The WebView preview is muted and reduced-priority. It may be paused or degraded without affecting
  the engine-owned playback plan.
- A missing FFmpeg sidecar, unresolved media file, duplicate output binding, ambiguous display
  identity, or missing assigned stage display is explicit preflight state. None may silently select
  another output.
- Audio-only projects remain usable without FFmpeg. FFmpeg becomes a blocking Live Mode requirement
  only when the loaded project contains video media.

### 9.2.1 Phase 4 event-timeline baseline

Phase 4 pulls the practical media-editing baseline forward from Phase 5 so video and audio playback
can be exercised with real authored events:

- Import multiple audio/video files in one operation, inspect their type and duration, and add durable
  asset references without copying or transcoding the source unexpectedly.
- Place every imported item as a typed media clip on an event track at the edit playhead.
- Move, trim-start, trim-end, edit source-in, playback rate, fades, and clip duration.
- Create audio and video tracks and retain deterministic non-overlap ordering.
- Extend the event duration when an imported clip would otherwise be truncated.
- Show the pinned Tempo Track above content tracks. Musical snapping is active only inside a Tempo
  Clip when the target track opts into edit snapping.
- In every gap between Tempo Clips, the ruler remains time-based and the editor returns the requested
  tick unchanged; no stale tempo region may leak quantization into that gap.
- Keep the timeline dense: fixed track headers, horizontally zoomable lanes, no ornamental whitespace,
  compact numeric inspection, and direct transport/stage/arm actions.
- Keep a searchable Media Pool dock in the Timeline Workspace. Hierarchical bins are durable project
  data; Audio, Video, Missing, and Unused are derived Smart Bins. Dragging media to a compatible lane
  places a clip, while dropping below the track list creates a compatible track when routing permits.
- Clip move and trim gestures use an immutable baseline, movement threshold, live snapped ghost,
  compatible cross-track targeting, invalid-placement feedback, Escape cancellation, edge auto-scroll,
  and one history commit on pointer-up.

The first Phase 5 editor slice now provides event-local markers, authored loop ranges, additive
multi-selection, and bounded undo/redo history. Phase 5 still owns the advanced authoring that
remains: virtualized very-large timelines, ripple/slip editing, automation/keyframe curves, Musical
Anchor rebasing, quantized loop exits, and atomic safe-apply of a compiled plan.

### 9.3 DMX engine

Supported adapters:

- OpenDMX/FTDI at 250,000 baud, 8N2.
- Enttec DMX USB Pro packet protocol.
- Art-Net 4 unicast or broadcast.
- sACN/E1.31 multicast or unicast.

DMX architecture:

```text
fixture automation
    -> fixture attribute conversion
    -> per-track merge
    -> universe merge
    -> grand master / blackout mask
    -> protocol adapter
    -> hardware or network
```

Initial merge modes:

- HTP for intensity attributes.
- LTP for non-intensity attributes.
- Explicit override layer for blackout and grand master.

Default refresh is configurable up to protocol/device limits, targeting approximately 44 Hz for full DMX universes. Each universe has a sequence counter and health telemetry.

Device loss policy is configurable per interface:

- Hold last look.
- Fade to blackout over a defined duration.
- Send zeros when possible.

Because OpenDMX depends on host timing, its jitter and CPU behavior must be benchmarked separately. Enttec Pro or network DMX is recommended for production use.

Hot-plug recovery:

1. Detect disconnect.
2. Mark affected universes degraded.
3. Continue evaluating their state in memory.
4. Poll for the configured serial/device identity on a non-real-time thread.
5. Reinitialize and transmit a full current frame.
6. Report recovery with timestamps.

### 9.4 Fixture library

Fixture definitions use a versioned internal schema importable from Open Fixture Library data where licensing and attribution requirements are met.

Definitions include:

- Manufacturer, model, and mode.
- Channel geometry and fine channels.
- Attribute type.
- Physical ranges and units.
- Default, highlight, and blackout values.
- Intensity classification for HTP/LTP.

Projects embed a normalized snapshot of every used fixture definition. This prevents a library update from changing an existing show.

Patching rejects overlapping addresses unless the user explicitly chooses a supported merge case.

### 9.5 Control engine

Supported output cue types:

- OSC message.
- MIDI note, CC, program change, and MMC subset.
- UDP datagram to an allowlisted host and port.

Supported input:

- OSC command mapping.
- MIDI command mapping.
- Keyboard shortcuts.

There is no shell-command or arbitrary-code cue in v1. Network destinations are declared in project settings and confirmed during preflight. Incoming control binds to loopback by default; LAN binding requires explicit configuration.

Every command cue has an idempotency policy:

- `OncePerTraversal`
- `EveryPass`
- `OnEnterOnly`

Seek and loop behavior is therefore deterministic.

## 10. Project and Package Format

### 10.1 `.zhow` project

A `.zhow` file is UTF-8 JSON containing a versioned manifest. Media remains external and is referenced through asset records rather than raw paths embedded throughout clips.

Required top-level fields:

```ts
interface ZhowProjectV2 {
  schemaVersion: 2;
  projectId: string;
  meta: ProjectMeta;
  settings: ProjectSettings;
  assets: Asset[];
  fixtureDefinitions: FixtureDefinitionSnapshot[];
  fixturePatch: PatchedFixture[];
  outputs: OutputConfiguration;
  eventGroups: EventGroup[];
}
```

Identifiers are UUIDv7 strings generated once and never derived from list position.

#### Project metadata

```ts
interface ProjectMeta {
  title: string;
  description?: string;
  createdAt: string;       // RFC 3339 UTC
  modifiedAt: string;      // RFC 3339 UTC
  appVersion: string;
  frameRate: FrameRate;
  sampleRate: 44100 | 48000 | 96000;
  canvas: {
    width: number;
    height: number;
    pixelAspectNumerator: number;
    pixelAspectDenominator: number;
  };
}
```

#### Assets

```ts
interface Asset {
  id: string;
  kind: "video" | "audio" | "image" | "other";
  displayName: string;
  binId?: string;
  durationTick?: TimelineTick;
  keywords?: string[];
  relativePath?: string;
  absolutePathHint?: string;
  byteLength: string;
  modifiedAtHint?: string;
  sha256?: string;
  mediaInfo?: {
    durationTick?: TimelineTick;
    streams?: MediaStreamInfo[];
  };
}

interface AssetBin {
  id: string;
  name: string;
  parentId?: string;
}
```

Resolution order:

1. Path relative to project directory.
2. Registered project asset roots.
3. Exact checksum match in indexed folders.
4. Filename and size heuristic, requiring confirmation.
5. Manual relink.

Relinking updates asset records, not every clip.

#### Events and tracks

```ts
type NextAction =
  | { type: "autoAdvance" }
  | { type: "waitForGo" }
  | { type: "loopEvent" }
  | { type: "stop" }
  | { type: "jumpToEvent"; eventId: string };

interface PlaybackEvent {
  id: string;
  name: string;
  shortLabel?: string;
  notes?: string;
  durationTick: TimelineTick;
  nextAction: NextAction;
  loop?: {
    enabledByDefault: boolean;
    range: TimeRange;
    exitQuantization: "immediate" | "beat" | "bar";
  };
  markers: Marker[];
  tracks: Track[];
}

type Track =
  | TempoTrack
  | VideoTrack
  | AudioTrack
  | DmxTrack
  | CommandTrack;
```

Every content track includes `id`, `name`, `enabled`, `muted`, `locked`, an optional Grid Policy,
and type-specific data. The structural Tempo Track has a narrower contract because it cannot be
routed, muted, or soloed. Solo is an editor/runtime audition state and is not persisted as an
authoritative show setting unless explicitly committed.

DMX automation targets a fixture attribute. Raw universe/channel automation is supported as an advanced escape hatch and produces stronger conflict warnings.

Clip and cue timing is expressed through `TimeRange`:

```ts
interface BaseTrack {
  id: string;
  name: string;
  enabled: boolean;
  muted: boolean;
  locked: boolean;
  gridPolicy?: GridPolicy;
}

type QuantizeDivision =
  | "bar"
  | "beat"
  | "half"
  | "quarter"
  | "eighth"
  | "sixteenth"
  | "thirtySecond"
  | "eighthTriplet"
  | "sixteenthTriplet";

interface GridPolicy {
  division: QuantizeDivision;
  editSnap: boolean;
  runtimeQuantize: boolean;
  musicalLockDefault: boolean;
}

interface MusicalAnchor {
  tempoClipId: string;
  barOffset: number;
  beatOffset: number;
  subdivisionNumerator: number;
  subdivisionDenominator: number;
  resolvedTick: TimelineTick; // diagnostic/cache; recomputed authoritatively
}

interface TempoTrack {
  id: string;
  name: string;
  type: "tempo";
  locked: boolean;
  clips: TempoClip[];
}

interface TempoClip {
  id: string;
  timeline: TimeRange;
  microsecondsPerQuarter: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: 1 | 2 | 4 | 8 | 16 | 32;
  firstBarNumber: number;
  pickupOffsetTick: TimelineTick;
  continueGridFromPrevious: boolean;
}

interface VideoTrack extends BaseTrack {
  type: "video";
  outputTargetId: string;
  clips: VideoClip[];
}

interface MediaClip {
  id: string;
  assetId: string;
  startTick: TimelineTick;
  durationTick: TimelineTick;
  sourceInTick: TimelineTick;
  playbackRate: number;
  fadeInTick: TimelineTick;
  fadeOutTick: TimelineTick;
}

interface VideoClip {
  id: string;
  assetId: string;
  startTick: TimelineTick;
  durationTick: TimelineTick;
  sourceInTick: TimelineTick;
  fadeInTick: TimelineTick;
  fadeOutTick: TimelineTick;
}

interface AudioTrack extends BaseTrack {
  type: "audio";
  clips: AudioClip[];
  gainDb: AutomationCurve;
  pan: AutomationCurve;
  routes: Array<{
    sourceChannel: number;
    outputBusId: string;
    gainDb: number;
  }>;
}

interface AudioClip {
  id: string;
  assetId: string;
  timeline: TimeRange;
  musicalAnchor?: MusicalAnchor;
  sourceInTick: TimelineTick;
  gainDb: number;
  fadeInTick: TimelineTick;
  fadeOutTick: TimelineTick;
}

interface DmxTrack extends BaseTrack {
  type: "dmx";
  lanes: Array<{
    id: string;
    fixtureId: string;
    attribute: string;
    curve: AutomationCurve;
  }>;
}

interface CommandTrack extends BaseTrack {
  type: "command";
  cues: Array<{
    id: string;
    atTick: TimelineTick;
    musicalAnchor?: MusicalAnchor;
    dispatch: "oncePerTraversal" | "everyPass" | "onEnterOnly";
    command:
      | { type: "osc"; destinationId: string; address: string; arguments: OscArgument[] }
      | { type: "midi"; destinationId: string; message: MidiMessage }
      | { type: "udp"; destinationId: string; payloadBase64: string };
  }>;
}

interface AutomationCurve {
  defaultValue: number;
  keyframes: Array<{
    id: string;
    atTick: TimelineTick;
    musicalAnchor?: MusicalAnchor;
    value: number;
    interpolation: "step" | "linear" | "bezier";
    inTangent?: { deltaTick: TimelineTick; deltaValue: number };
    outTangent?: { deltaTick: TimelineTick; deltaValue: number };
  }>;
}
```

Production schemas place finite ranges and maximum lengths on every numeric, string, list, and binary field. The interfaces above communicate the domain shape; generated schema types are the implementation contract.

#### Schema rules

- Unknown fields are preserved during compatible read/write when possible.
- Unknown discriminated union variants are a load error, not silently ignored.
- JSON Schema validates shape; Rust domain validation enforces cross-reference and timing rules.
- TypeScript types are generated from the same schema/protocol source used by Rust tests.
- A golden corpus covers every supported schema version.

#### Domain invariants

- All referenced IDs exist and are unique within the project.
- Every event duration is positive and every clip/cue falls inside its event unless the type explicitly supports pre-roll.
- Loop start is earlier than loop end and both are inside the event.
- Audio source and destination channels exist.
- Stage outputs and command destinations are declared.
- DMX universes are in the supported range; slots are 1–512; values are 0–255 or normalized within a declared physical range.
- Keyframes are sorted by `(atTick, id)` to make equal-time behavior deterministic.
- Automation values are finite; `NaN` and infinity are rejected.
- Asset paths and display names have bounded lengths.
- An event contains at most one Tempo Track; when present it is the first serialized and rendered
  track.
- Tempo Clips are positive-duration, event-bounded, sorted, and non-overlapping. BPM-equivalent
  values, meter, pickup, bar number, and continuation flags are within declared finite limits.
- A `continueGridFromPrevious` Tempo Clip directly touches a compatible preceding clip; otherwise
  validation rejects it rather than guessing phase.
- An active Grid Policy requires a Tempo Track. Runtime-quantized and musically locked objects must
  resolve to exactly one Tempo Clip over the required boundary or range; the same capabilities are
  unavailable within uncovered free-time ranges.
- Every Musical Anchor references a Tempo Clip in the same event, uses a reduced positive rational
  subdivision, and resolves to the stored diagnostic tick within the defined rounding tolerance.
- Beat/bar loop exits require continuous grid coverage for the full loop range.
- Jump transitions resolve to an event and do not cross a prohibited group boundary.
- Persisted master values use normalized ranges; adapter-specific conversion happens at output.

#### Project v1 to v2 tempo migration

Project-level `tempoMap` is removed in schema v2. Migration is explicit and produces a report:

1. Each v1 event receives its own Tempo Track at index zero.
2. Relevant project tempo segments are translated into event-local, non-overlapping Tempo Clips and
   clipped to the event duration.
3. An event that never used musical timing may omit the generated track when doing so is lossless;
   otherwise migration prefers preserving musical boundaries over minimizing object count.
4. Existing beat/bar loop exits and other tempo-dependent objects are rebound to the generated
   Tempo Clip IDs.
5. Existing absolute clip/cue ticks remain unchanged. Migration never silently converts them to
   Musical Anchors.
6. Ambiguous phase, segment overlap, or uncovered quantized boundaries block automatic migration
   and open a review panel. The original v1 file remains untouched.

Saving the migrated document writes schema v2 as a new atomic revision. Downgrading to v1 is not
supported because event-local free-time gaps and independent grid islands cannot be represented
losslessly by one project tempo map.

### 10.2 Saving and recovery

Save sequence:

1. Serialize and validate in memory.
2. Write to a sibling temporary file.
3. Flush file contents.
4. Replace the destination atomically where the platform supports it.
5. Preserve the previous successful version as a bounded backup.
6. Update recent-project metadata only after success.

Autosave uses a separate recovery file and never overwrites the last user save. Autosave is debounced during editing and disabled on the audio callback or other time-sensitive threads.

On startup, recovery is offered when an autosave is newer than the project. The user can inspect timestamps and choose Recover, Open Saved, or Keep Both.

### 10.3 `.zhowpkg` portable package

`.zhowpkg` is a ZIP64-compatible archive with:

```text
manifest.zhow
package-manifest.json
assets/<asset-id>/<sanitized-name>
fixtures/<fixture-id>.json
checksums.sha256
```

Package creation:

- Uses content checksums to deduplicate identical assets.
- Rejects missing required assets unless the user explicitly creates an incomplete diagnostic package.
- Writes to a temporary archive and verifies it before publishing.
- Records original relative paths only as metadata.

Package import:

- Rejects absolute paths and `..` traversal.
- Enforces configurable expanded-size and file-count limits.
- Verifies all checksums.
- Extracts into a new directory rather than overwriting an existing project.
- Rewrites asset references to portable relative paths.

### 10.4 Migrations

Each schema change provides:

- Forward migration from the immediately previous version.
- Golden before/after fixtures.
- An explanation of lossy changes.
- A backup before migration.
- A minimum application version.

Opening a newer unsupported schema is read-only where safe; ZhowTime must not rewrite it.

## 11. Engine Protocol

### 11.1 Transport

The Tauri shell communicates with the engine over a local named pipe on Windows. The endpoint uses:

- A random per-launch authentication token passed through a protected bootstrap mechanism.
- User-only access control.
- Length-prefixed frames.
- Protocol Buffer payloads generated from the checked-in `.proto` contract.
- A protocol magic value and version.
- Bounded message sizes.
- Request/response commands and server-pushed state deltas.

The protocol is transport-neutral so Unix domain sockets can be added later.

Field numbers are never reused. Additive optional fields are backward compatible; removing fields, changing meaning, or changing numeric representation requires a protocol-major change. Shell and engine negotiate a supported version range during `Hello`. An incompatible pair refuses stage control and reports both versions.

### 11.2 Message classes

- `Hello` / `Welcome`
- `LoadProject`
- `CompilePlan`
- `Preflight`
- `ArmOutputs`
- `DisarmOutputs`
- `Go`
- `Pause`
- `Resume`
- `Stop`
- `Blackout`
- `SetMaster`
- `SetLoop`
- `SeekPreview`
- `ApplyPlanRevision`
- `Snapshot`
- `StateDelta`
- `Health`
- `Diagnostic`
- `CommandResult`

Telemetry is rate-limited:

- Transport position: up to 30 updates/s to the UI.
- Meters: up to 30 updates/s with aggregation.
- Device health: on change plus a low-rate heartbeat.
- DMX channel inspection: opt-in for selected universes only.

The 30 Hz transport stream is authoritative telemetry, not the visual frame rate. The Timeline
anchors one shared ruler/track playhead to each snapshot and extrapolates it with
`requestAnimationFrame` and `performance.now()`. Its transform is updated directly on every display
animation frame, with no application FPS cap, so 60/120/144/240 Hz panels follow the WebView's
native cadence without rerendering clips. Extrapolation clamps at event bounds, stops after 250 ms
without fresh telemetry, and applies pause, stop, wait, disconnect, event changes, and large clock
corrections immediately.

The frontend requests a full snapshot after reconnect and applies only deltas whose base revision matches.

## 12. State Ownership

| State | Authority | Persistence |
| --- | --- | --- |
| Project draft | Frontend editor store | Autosave/project file |
| Saved project | Project repository | `.zhow` |
| Compiled show plan | Engine | Rebuilt from project |
| Live transport | Engine | Session log only |
| Device health | Engine adapters | Not persisted |
| Window layout | Tauri/UI | User settings |
| Recent projects | Tauri shell | User settings |
| Preview selection | Frontend | Optional user settings |
| Fixture library | Fixture repository | App data |

React state is divided into:

- Server/engine state mirrored from snapshots.
- Editable project document.
- Ephemeral UI state.

These stores must not share mutable objects. Engine state is read-only in the UI.

## 13. Live Safety and Failure Policy

### 13.1 Arming and preflight

Live output cannot be armed until preflight has checked:

- Project and schema validity.
- Required asset presence and checksums when available.
- Media decodability.
- Audio device, sample rate, channel count, and routing.
- Stage display identity and resolution.
- DMX interfaces, universes, and patch conflicts.
- Network route/interface selection.
- Fixture definition availability.
- Command destination allowlist.
- Estimated pre-roll and resource availability.
- No blocking diagnostics.

Diagnostics have severity:

- `Info`
- `Warning`
- `Blocking`
- `RuntimeFault`

Warnings can be acknowledged for the session. Blocking diagnostics cannot be bypassed in Live Mode without a deliberately configured expert override, which is logged.

### 13.2 Output controls

- `GO` is edge-triggered and idempotent.
- `STOP` affects transport.
- `STOP ALL` stops transport and settles outputs according to the project policy.
- `BLACKOUT` is a reversible output mask.
- `DISARM` closes or neutralizes live device outputs.
- `PANIC` is not used as an ambiguous label.

DMX blackout operates at the final merge stage so underlying cue values continue to evaluate and can be restored predictably.

### 13.3 Failure matrix

| Failure | Default behavior | Operator feedback |
| --- | --- | --- |
| WebView reload | Engine continues; UI reconnects | Persistent reconnect banner and recovered state |
| Tauri shell crash | Live engine follows orphan policy | Engine log; recovery on relaunch |
| Engine crash | Outputs stop according to device behavior | Full-screen critical fault |
| Audio underflow | Output silence for missing block; count fault | High-priority warning; threshold can stop transport |
| Audio device loss | Pause transport and attempt reconnect | Critical device dialog |
| Late video frame | Drop frame, keep audio clock | Dropped-frame counter |
| Video display loss | Disable affected output | Critical output warning |
| DMX USB loss | Evaluate state, reconnect, send current frame | Degraded universe badge |
| DMX network loss | Continue sending; monitor local adapter | Network health warning |
| Asset read failure | Stop affected event by policy | Asset and event identified |
| Disk full during save | Keep prior file intact | Save failure with recovery location |
| IPC sequence gap | Request full snapshot | Brief resync indicator |

### 13.4 Session log

The engine writes structured newline-delimited JSON with:

- UTC and monotonic timestamps.
- Session, project, plan, event, cue, and command IDs.
- Operator commands and their source.
- State transitions.
- Device connect/disconnect.
- Underflows, frame drops, DMX jitter, queue saturation, and decode faults.
- Preflight results and acknowledged warnings.
- Application and schema versions.

Logs never contain media contents or secrets. Rotation is size- and age-bounded. A human-readable export is available.

### 13.5 Backup and redundancy boundary

Version 1 supports operational redundancy through validated packages and a separately tested backup computer. It does not claim seamless hot failover.

The recommended workflow is:

1. Export a checksum-verified `.zhowpkg`.
2. Import and preflight it on the backup machine.
3. Match audio, display, DMX, MIDI, and network profiles through named hardware profiles.
4. Keep the backup outputs physically isolated or switched by external production hardware until takeover.
5. Run a documented takeover rehearsal.

A future redundant mode may replicate transport state and accept a shared external timecode, but it requires split-brain prevention and independent safety analysis. Simple network state mirroring is not sufficient for a production failover guarantee.

## 14. Security

### 14.1 Threat model

Primary risks:

- A malicious project/package reading or overwriting arbitrary files.
- Archive traversal or decompression bombs.
- Untrusted frontend content invoking privileged Tauri commands.
- Network cues targeting undeclared systems.
- A different local process controlling the engine.
- Dependency or media-parser vulnerabilities.

### 14.2 Controls

- Tauri capabilities follow least privilege per window.
- No remote web content is loaded in privileged application WebViews.
- Content Security Policy disallows arbitrary scripts and remote code.
- Project paths are canonicalized and access is limited to user-selected roots.
- Package extraction is path-safe and resource-limited.
- Engine IPC is authenticated and restricted to the current user.
- Protocol messages have strict schemas and size bounds.
- OSC/UDP input binds to loopback by default.
- Outbound destinations are allowlisted.
- No arbitrary shell execution or embedded scripting.
- Media and network parsing occurs outside real-time callbacks.
- Dependencies are locked, audited, and updated through reviewed changes.

## 15. Performance and Capacity Targets

Targets are measured on a documented reference machine, not treated as universal guarantees.

### 15.1 Reference workload

- 3840×2160, 60 fps stage output.
- Two simultaneous H.264/H.265 decode streams where supported.
- 32 active audio source channels routed to 16 physical outputs at 48 kHz.
- 16 DMX universes at configured full refresh.
- 2,000 DMX automation keyframes in the active event.
- One pinned Tempo Track with 64 alternating tempo/free-time regions and projected subdivisions.
- Timeline with 100 tracks and 10,000 visible/editable objects.

### 15.2 Budgets

| Metric | Target |
| --- | --- |
| Audio callback utilization | p99 below 25% of callback deadline |
| Audio underflows | 0 during a two-hour reference soak |
| GO-to-audio scheduling | Within one audio buffer after ready state |
| DMX output cadence | p99 jitter below 2 ms on supported buffered/network adapters |
| UI playback rendering | 60 fps p95 on reference workload |
| UI input response | p95 below 100 ms |
| Engine telemetry to UI | p95 below 100 ms without affecting output |
| Project open, 10k objects | Below 3 s warm-cache target |
| WebView reconnect snapshot | Below 2 s target |
| Memory | Bounded by configured media cache; no unbounded growth in soak |

OpenDMX timing is reported separately and may not meet the buffered-adapter jitter target.

### 15.3 Backpressure

Every queue is bounded and has an overflow policy:

- Audio render queue: underflow produces silence and a fault counter; stale blocks are never replayed.
- UI telemetry: newest state replaces stale intermediate state.
- Logs: critical events have reserved capacity; debug events may be sampled.
- DMX updates: intermediate states coalesce to the newest due universe frame.
- Commands: never silently drop; reject with an explicit busy result.

## 16. Observability

The Diagnostics panel shows:

- Engine process uptime and protocol version.
- Active plan revision and content hash.
- Audio callback load, buffer size, sample position, and underflows.
- Video decode/present latency and dropped frames by output.
- DMX send rate, jitter, last success, and reconnect count by interface.
- Queue depths and saturation counts.
- CPU, memory, and optional GPU utilization.
- Clock source and measured drift.
- Recent warnings and faults.

Metrics use low-overhead atomics or bounded event queues. Diagnostic collection can be increased for troubleshooting but must be visibly marked and disabled by default in Live Mode.

## 17. Accessibility and Localization

- All controls are keyboard reachable.
- Focus order follows visual order.
- Buttons have accessible names and states.
- Status is not communicated by color alone.
- Live controls meet minimum target-size and contrast guidelines.
- Reduced-motion mode disables nonessential animation.
- Time and numeric entry accept keyboard precision.
- User-facing text is centralized for later localization.
- Project data remains Unicode.

The initial UI language may be English, but layouts must tolerate text expansion.

## 18. Testing Strategy

### 18.1 Test layers

#### Unit tests

- Tick/frame/sample conversions, including 29.97 and 59.94 drop-frame display.
- Multiple event-local Tempo Clips, tempo-change boundaries, free-time gaps, projected grids, and
  quantized loop exits.
- Automation interpolation.
- State transitions and idempotent commands.
- DMX merge rules and fixture conversion.
- Audio matrix routing.
- Path normalization and package limits.

#### Property-based tests

- Time conversions never move outside documented rounding bounds.
- Random non-overlapping Tempo Clips never project a musical boundary outside their own range.
- Trimming or deleting a Tempo Clip never moves absolute-timed objects.
- Musical Anchors either resolve deterministically inside their referenced Tempo Clip or fail
  validation without a fallback tempo.
- Serialization round-trips preserve supported project data.
- Random seek/loop sequences never dispatch `OncePerTraversal` commands twice.
- DMX values remain in valid channel ranges.
- Migration output validates against the target schema.

#### Golden tests

- Project schema versions.
- Migrations, including project-level v1 tempo maps to event-local v2 Tempo Tracks.
- Fixture profiles.
- Compiled plan snapshots.
- Protocol compatibility.
- Known audio mix outputs.
- Rendered representative video frames within tolerance.

#### Integration tests

- Tauri shell to engine handshake and reconnect.
- Load, compile, preflight, arm, GO, loop, transition, stop.
- Simulated audio, video, DMX, MIDI, OSC, and UDP devices.
- Device hot unplug/replug.
- Asset relinking.
- Atomic save failure injection.
- Package import security.

#### End-to-end tests

- Launcher and recovery.
- Playback Workspace selection versus GO behavior.
- Timeline editing and safe apply.
- Live Mode guards.
- Keyboard focus and shortcuts.
- WebView reload while playback continues.

#### Hardware-in-the-loop tests

Maintain a small certified device matrix:

- At least two ASIO interfaces with different channel counts.
- WASAPI devices.
- OpenDMX and Enttec Pro devices.
- At least two Art-Net/sACN nodes.
- Multi-monitor/GPU combinations.
- MIDI controllers.

Record exact firmware and driver versions.

#### Soak and fault tests

- Two-, eight-, and twenty-four-hour playback runs.
- Repeated event transitions and loop exits.
- CPU/GPU/disk stress.
- Network packet delay/loss/reordering.
- Device hot-plug storms.
- UI reload and shell restart.
- Disk-full and read-error injection.
- Corrupt media and packages.

### 18.2 Deterministic simulation

All device adapters implement traits with simulated versions. The scheduler accepts a controllable test clock. Tests can therefore advance time without sleeping and assert exact emitted audio block indices, video frame IDs, DMX frames, and commands.

### 18.3 Release gates

A release candidate cannot ship until:

- All schema and protocol compatibility tests pass.
- No known data-loss defect is open.
- Reference workload meets audio and DMX gates.
- The two-hour soak has zero audio underflows.
- Package import security tests pass.
- Supported hardware matrix smoke tests pass.
- Upgrade and rollback are tested.
- Operator-critical paths receive a manual rehearsal pass.

## 19. Build, Distribution, and Updates

- Windows builds use the MSVC toolchain.
- The Tauri shell and engine executable are code-signed.
- Installers include required notices and licenses.
- FFmpeg distribution and codec/patent licensing are reviewed before public release.
- ASIO SDK integration and redistribution requirements are reviewed.
- Production builds disable frontend devtools unless explicitly enabled.
- Crash dumps are opt-in and redact project paths where practical.
- Updates are never installed automatically during Live Mode.
- Update download, verification, and installation are separate steps.
- The previous application version remains recoverable when the installer technology permits.

Projects are never automatically downgraded. Application rollback must continue opening the pre-migration backup.

## 20. Implementation Roadmap

Each phase ends in a demonstrable vertical slice and automated tests.

### Phase 0 — foundations

- Create pnpm, Vite, React, Tauri v2, and Cargo workspace.
- Implement timebase crate and tests.
- Define v1 project schema and engine protocol.
- Build a separate `zhow-engine` with authenticated named-pipe handshake.
- Add structured logging, fake clock, and simulated devices.
- Establish CI for formatting, linting, tests, and Windows builds.

**Exit:** UI connects/reconnects to a persistent engine and displays a deterministic simulated clock.

### Phase 1 — project data and launcher

- Implement launcher and recent projects.
- Implement schema validation, domain validation, and atomic save.
- Add autosave/recovery.
- Add asset index, relinking, and package import/export.
- Add schema golden corpus.

**Exit:** a project can be safely created, saved, reopened, packaged, imported, and recovered after simulated save failure.

### Phase 2 — playback workspace with simulated outputs

- Implement groups, horizontal event chain, live/staging distinction, and inspector.
- Implement engine state machine and next actions.
- Add transport shortcuts and command idempotency.
- Add preflight diagnostics and mode/arm model.
- Keep every device path virtual in this phase. Audio, video, DMX, and command tracks produce
  deterministic simulated telemetry only; no physical DMX adapter or stage output is opened.

**Exit:** a complete simulated show can be performed without timeline editing.

### Phase 3 — audio-first real-time engine

- Add media probing and audio decode/read-ahead.
- Add CPAL backends, matrix routing, metering, and device recovery.
- Make audio the master clock.
- Add underflow telemetry and soak tests.
- Keep video, DMX, and command sinks deterministic and simulated. Physical DMX remains Phase 6.
- Treat the fast deterministic two-hour test as a software gate. Before Phase 3 is signed off for
  production, repeat the reference program for two wall-clock hours on each supported WASAPI/ASIO
  device profile and attach the telemetry log.

**Exit:** multichannel audio performs the reference two-hour test with zero underflows.

### Phase 4 — video engine

- Add decode, pre-roll, software fallback, GPU upload, and direct pass-through output streams.
- Add native stage windows.
- Add video track controls with mandatory one-track-per-output-target validation.
- Add output identity checks and reduced-rate UI preview.
- Add AV sync and dropped-frame tests.
- Pull forward the usable media-timeline baseline: audio/video import, typed clip placement, dense
  track lanes, move/trim/source-in/rate/fade editing, tempo-region visualization, and snap-free tempo
  gaps.
- Make the Phase 3 audio engine consume authored audio clips rather than only event-wide media.

**Exit:** an operator can import audio/video, author and perform an event, and the reference 4K
workload maintains audio integrity while reporting video degradation correctly.

### Phase 5 — timeline editor and loop logic

- Scale the Phase 4 editor to virtualized/canvas rendering for very large shows.
- Add multi-selection, ripple/slip editing, markers, audio automation/keyframes, and undo/redo.
- Add the pinned event-local Tempo Track, multiple editable Tempo Clips, projected grid islands,
  free-time fallback, per-track Grid Policies, Musical Anchors, and quantized loop exits.
- Add simulated automation curves and command cues using the same adapter-neutral plan model that
  later physical DMX output will consume.
- Add plan compilation and atomic safe apply.

**Exit:** an event can be authored, validated, applied, and executed with deterministic loop behavior.

### Phase 6 — DMX and fixtures

- Add fixture snapshot schema and patch editor.
- Add automation evaluation and HTP/LTP merge.
- Add Enttec Pro and Art-Net first.
- Add sACN and OpenDMX after adapter tests.
- Add hot-plug recovery and virtual universe monitor.
- Synchronize physical universes to the already-proven audio master clock and video presentation
  model; hardware DMX integration does not block the earlier audio/video milestones.

**Exit:** 16 simulated and supported hardware universes follow the audio clock and meet adapter-specific timing gates.

### Phase 7 — hardening and production readiness

- Complete device matrix.
- Add Live Mode failure policies and expert override logging.
- Run security review and package fuzzing.
- Complete accessibility audit and operator guide.
- Validate signing, installer, update, and rollback.
- Run full rehearsal and 24-hour soak.

**Exit:** all release gates pass.

## 21. Key Architecture Decisions

| ID | Decision | Reason |
| --- | --- | --- |
| ADR-001 | Windows-first | ASIO and target production hardware require focused validation |
| ADR-002 | Separate native engine process | Real playback isolation from WebView and UI lifecycle |
| ADR-003 | Audio device as master clock | Prevents UI/video timing from destabilizing audio |
| ADR-004 | 70,560,000 integer ticks/s | Exact supported sample and frame boundaries |
| ADR-005 | Immutable compiled show plan | Predictable real-time reads and atomic updates |
| ADR-006 | Versioned JSON project plus package archive | Inspectability, migration, and portability |
| ADR-007 | Tauri IPC for UI, named pipe for engine | Clear privilege and process boundaries |
| ADR-008 | No scripting in v1 | Reduces security and live-safety risk |
| ADR-009 | Native engine-owned stage windows | Video survives frontend reload |
| ADR-010 | Fixture-attribute DMX model | Portable editing and correct merge semantics |
| ADR-011 | Event-local Tempo Track with bounded Tempo Clips | Supports multiple tempo regions and explicit free-time gaps without leaking musical state across the project |
| ADR-012 | One direct video track per physical output target | Deterministic playout, bounded GPU work, and explicit multi-screen routing; compositing belongs to dedicated stage hardware |

Each decision should receive a short record in `docs/adr/` when implementation begins, including rejected alternatives and consequences.

## 22. Open Questions

These must be resolved before the named phase begins:

1. Which FFmpeg integration and distribution model satisfies licensing and hardware-decode requirements?
2. Is ASIO shipped in the default build or a separately licensed build feature?
3. Which GPU abstraction and windowing combination best supports engine-owned stage windows on Windows?
4. Is waveform generation stored in a cache database or deterministic sidecar files?
5. Which Open Fixture Library fields and attribution must be embedded in packages?
6. What is the exact Live Mode orphan timeout and default completion behavior?
7. Which physical devices form the officially supported v1 matrix?
8. Does v1 require simultaneous audio devices? The recommended answer is no because independent hardware clocks require drift compensation.
9. Are 29.97/59.94 drop-frame rates required in the first public milestone or only supported by the timebase?
10. Should project packages optionally use encryption? The default recommendation is checksum/signature support first, not bespoke encryption.

## 23. Definition of Done for Version 1

Version 1 is done when an operator can:

1. Create or import a project.
2. Relink, validate, and package its assets.
3. Patch supported audio, video, and DMX outputs.
4. Author events and automation in the timeline.
5. Pass preflight and enter Live Mode.
6. Execute a full show using the horizontal event chain.
7. Loop and exit on immediate, beat, or bar boundaries.
8. Recover the UI after a WebView reload without interrupting engine playback.
9. Detect and clearly handle supported device loss.
10. Save and recover without corrupting the previous project.
11. Export a complete session diagnostic log.
12. Meet the release gates on the documented hardware matrix.

## 24. Technical References

- [Tauri v2 process model](https://v2.tauri.app/concept/process-model/)
- [Tauri v2 inter-process communication](https://v2.tauri.app/concept/inter-process-communication/)
- [Tauri v2 calling Rust from the frontend](https://v2.tauri.app/develop/calling-rust/)
- [Tauri v2 calling the frontend from Rust](https://v2.tauri.app/develop/calling-frontend/)
- [CPAL Rust audio I/O documentation](https://docs.rs/cpal/latest/cpal/)
- [Art-Net 4 specification](https://art-net.org.uk/art-net-specification/)
- [ANSI E1.31 (sACN) specification](https://tsp.esta.org/tsp/documents/docs/ANSI_E1-31-2018.pdf)

These references support implementation research. Exact dependency versions belong in lockfiles and architecture decision records, not in this design document.
