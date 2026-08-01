# ZhowTime UX, UI, and Quality-of-Life Plan

> The approved product contract from this plan is merged into `design.md` section 5.7. This file
> remains the detailed milestone and acceptance-scenario companion.

## Purpose

This document defines the target interaction model for ZhowTime's editor and operator surfaces. It
borrows established DAW and NLE conventions where they reduce learning time, but keeps show-control
safety as the deciding rule whenever editing and live-operation conventions conflict.

The desired result is an application that feels immediate and precise during programming, is calm
and unambiguous during a show, and remains usable on a laptop without hiding critical playback or
output state.

This plan is intentionally more specific than the general experience direction in `design.md`. It
defines the behavior that implementation and interaction tests should enforce.

## 1. Product rules

1. **Live output and editor preview are different transports.** An edit cursor or preview seek must
   never move the engine-owned live playhead.
2. **The UI follows the engine, not the reverse.** During live playback, the engine snapshot is the
   authority for position, state, readiness, and faults.
3. **Editing should use familiar workstation muscle memory.** Selection, snapping, J/K/L shuttle,
   frame stepping, trim tools, zooming, and waveform/filmstrip behavior should feel unsurprising to
   an experienced DAW or NLE user.
4. **Dangerous actions require a distinct visual and input path.** `GO`, `STOP ALL`, output arming,
   and blackout cannot share ambiguous controls with ordinary preview playback.
5. **Manipulation is direct, reversible, and inspectable.** Every drag previews its result, reports
   exact values, supports `Esc` to cancel, and becomes one undo transaction on commit.
6. **Media analysis never competes with playback.** Waveforms, thumbnails, proxies, and metadata
   are cached background work that may degrade visually but may not make playback less reliable.
7. **State is never communicated by color alone.** Text, shape, icon, border, and color reinforce
   live, staged, selected, muted, locked, missing, generating, and fault states.
8. **Density is configurable, not accidental.** Compact defaults should expose real information;
   users can expand tracks, viewers, and inspectors when precision work needs more space.

## 2. Current-state audit

The current Phase 5 slice already provides a good structural base:

- Integer project time and an engine-owned live transport.
- Smooth UI extrapolation of the engine playhead.
- Event-local audio, video, tempo, DMX, and command track types.
- Media import and placement, move, edge trim, split, source-in, playback rate, and fades.
- Markers, loop ranges, IN/OUT memory, multi-selection, and bounded undo/redo.
- J/K/L, frame step, jump-to-cut, split, and play/pause keyboard bindings.
- Muted desktop video preview and explicit output arming.

The most important gaps to resolve before adding more tools are:

- The edit cursor, preview playhead, live playhead, and staged event position are not modeled as
  clearly separate concepts in the UI.
- Clicking the ruler changes local edit state, but playback does not yet have a true seek-and-preview
  command that starts at that position.
- J/K/L changes a UI label but does not yet shuttle decoded audio/video.
- Timeline zoom enlarges the full-duration surface; there is no explicit visible time range,
  zoom anchor, follow mode, overview, or fit-selection behavior.
- Clip dragging commits only on pointer-up. It lacks a ghost, live delta, snap guide, invalid-drop
  feedback, edge auto-scroll, pointer-capture robustness, and `Esc` cancellation.
- Audio and video clips use decorative patterns rather than media-derived waveform or frame data.
- Track mute, solo, gain, routing, and meter controls are partially visual and need real state and
  keyboard behavior.
- Selection currently treats Shift as additive toggling. The target model needs separate object
  selection, range selection, and timeline time selection.
- Clip width has a very small minimum, making short clips difficult to identify or trim precisely.
- No media-analysis cache contract exists yet for waveforms, thumbnails, or proxy state.

## 3. Workspace and information architecture

### 3.1 Persistent application frame

Use one persistent custom top bar above every workspace and one compact status row below it. Controls
under the top bar are workspace-specific so the Playback workspace can devote its full width to event
groups and event blocks rather than carrying Timeline tools it does not use.

```text
App / project / save | PLAYBACK  TIMELINE  ASSETS | Edit-Rehearsal-Live | engine | window
-----------------------------------------------------------------------------------------
Workspace-specific controls and resizable content
-----------------------------------------------------------------------------------------
Hovered command help | selection/time | cache/render | devices/output | messages/faults
```

The centered `PLAYBACK`, `TIMELINE`, and `ASSETS` controls are the primary workspace switcher. They
must remain in the same location and have a strong active indicator. `EDIT`, `REHEARSAL`, and `LIVE`
are safety/output modes, not workspaces, and occupy a separate labeled control group so users do not
confuse changing the visible workspace with changing output authority.

Suggested top-bar grouping:

- **Left:** application menu, project title, unsaved indicator, save, undo, and redo.
- **Center:** `PLAYBACK`, `TIMELINE`, and `ASSETS` workspace tabs with shortcuts.
- **Right:** safety mode, output-arm summary, engine/clock/fault state, then native-style window
  minimize, maximize/restore, and close buttons.

The top bar and status bar must not change height as state changes. Fault text truncates into a
details popover rather than pushing other controls around. Secondary context toolbars appear only
inside the workspace that owns them.

### 3.2 Workspaces

The three primary top-level workspaces are:

- **Playback:** run and rehearse the show through event blocks, live/staged playback, telemetry,
  viewers, inspector, and mixer.
- **Timeline:** program event contents through tracks, clips, automation, preview, and properties.
- **Assets:** import, preview, organize, relink, inspect, and manage media-analysis/cache jobs.

Changing workspace does not stop playback, change the live event, alter selection unnecessarily, arm
outputs, or change Edit/Rehearsal/Live Mode. The application remembers the last useful view state of
each workspace independently.

Provide these additional built-in, resettable layout presets within the primary workspaces:

- **Playback:** event chain, live/staged state, preflight, and meters dominate.
- **Programming:** asset browser, timeline, viewer, and inspector are all visible.
- **Audio:** taller audio tracks, mixer/meters, routing, and automation dominate.
- **Video:** larger program/preview viewer, output targets, and video track filmstrips dominate.
- **Lighting:** fixture browser, DMX lanes, universes, and programmer controls dominate.
- **Compact laptop:** one side dock at a time, smaller meters, and a single viewer.

Panel sizes, collapsed state, track heights, visible track-header controls, last selected inspector
tab, and UI scale are per-user preferences. They do not belong in the portable show file.

### 3.3 Programming layout

```text
Assets / events | Track headers | Timeline canvas               | Viewer / inspector
search, bins    | M S L route   | ruler, markers, clips, curves | source/program tabs
metadata        | gain, meters  | playhead, range, snap guides   | context properties
-------------------------------------------------------------------------------------
Optional lower zone: mixer | automation/keyframes | routing | problems | media jobs
```

The timeline always receives the largest flexible region. The event list and asset browser should
be tabs within the left dock rather than two permanently competing columns.

### 3.4 Playback layout

The approved rough area placement for Playback is:

```text
┌ Custom top bar: project | PLAYBACK · TIMELINE · ASSETS | mode/output | window controls ┐
├ Event group tabs / overflow / filter / event count                                      ┤
├ Event block ┬ Event block ┬ Event block ┬ Event block ┬ ... horizontal virtualizer      ┤
│ PLAY/STAGE  │ PLAY/STAGE  │ PLAY/STAGE  │ PLAY/STAGE  │      primary action region      │
│ INSPECT     │ INSPECT     │ INSPECT     │ INSPECT     │      inspection region          │
├ Playback controls · telemetry · active-event playhead/ruler · markers · loop · warnings ┤
├──────────────────────────────────────────────────────────────┬───────────────────────────┤
│ Event inspect area                                           │ CURRENT EVENT PLAYBACK    │
│ properties / notes / outputs / preflight                     │ PROGRAM / LIVE viewer     │
│                                                              ├───────────────────────────┤
│ Audio mixer / routing / meters                               │ PREVIEW / STAGED viewer   │
└──────────────────────────────────────────────────────────────┴───────────────────────────┘
```

This is a different task surface, not merely the Timeline editor with panels hidden.

#### Playback area behavior

- **Event group tab area:** sits immediately below the top bar and spans the full width. Tabs show
  group color, name, event count, warning count, and active/live indicators. Overflow, search, and
  filtering stay at the right without changing the tab row height.
- **Event block strip:** is horizontally virtualized and should show at least five to seven ordinary
  blocks at 1920 px. Mouse wheel with Shift, trackpad horizontal scroll, and previous/next group
  commands navigate the strip without changing the live event.
- **Event block PLAY/STAGE region:** occupies roughly the upper two-thirds of each block and is the
  only part of the block allowed to stage or launch that event. It shows readiness, sequence number,
  name, duration, next action, warnings, and progress when live.
- **Event block INSPECT region:** occupies the lower third with a different border and label. It opens
  the event in the lower inspector and Preview viewer without staging, launching, pausing, or moving
  the live playhead. The two hit regions must never overlap.
- **Safe launch default:** clicking PLAY/STAGE on an event that is not staged stages it; clicking the
  already-staged event or using the dedicated `GO` control launches it. An optional direct-launch
  policy may exist for trained operators, but it must be visibly enabled and never inferred from a
  double-click.
- **Active-event transport and telemetry band:** spans the full width below the event strip. It
  combines the large `GO`, pause, stop, time remaining, loop/next-action state, output health,
  pre-roll/readiness, and a compact active-event ruler with live playhead and markers. The ruler is
  readable but not editable in Live Mode.
- **Lower-left area:** takes approximately 70-78% of the width. Its upper portion is the event
  inspector for the explicitly inspected event; its lower or tabbed portion is the audio mixer,
  routing, meters, notes, outputs, and preflight. A draggable divider controls the split. The event
  mixer changes its channel strips to match the audio tracks and buses inside the inspected event,
  while the global Master strip remains pinned and visible at every event.
- **Lower-right viewer column:** takes approximately 22-30% of the width and contains two vertically
  stacked viewers. `CURRENT EVENT PLAYBACK` is the engine-owned `PROGRAM / LIVE` view. `PREVIEW
PLAYBACK` shows the inspected/staged event or editor preview. Each viewer keeps a permanent identity
  label, event name, output target, and timecode so the two can never be mistaken.
- The border between the lower-left area and viewer column, and the divider between both viewers, are
  resizable with minimum sizes. Double-click resets each divider to the approved default ratio.
- On narrow windows, the right viewers become `PROGRAM` and `PREVIEW` tabs rather than shrinking below
  a useful size. Program remains the default tab while Live Mode is active.

The Playback workspace must also retain these requirements:

- A large, consistent `GO` target with shortcut label and readiness state.
- Separate live and staged cards. Selecting or inspecting never implicitly stages.
- Remaining time is more prominent than elapsed time while running.
- The next action and the consequence of event completion are always visible.
- Live event progress, loop state, output health, and faults remain visible simultaneously.
- `STOP`, `STOP ALL`, and `BLACKOUT` have separate placement and semantics.
- Editing commands are unavailable or read-only in Live Mode.

### 3.5 Borderless desktop window shell

Use a borderless/frameless desktop window so the custom top bar replaces the operating-system title
bar and the application gains more usable vertical space. Borderless must still behave like a proper
Windows desktop application:

- Keep a 30-36 px custom top bar with generous non-interactive drag regions. Workspace tabs and other
  controls inside it are explicitly excluded from the draggable region.
- Provide familiar minimize, maximize/restore, and close buttons at the upper-right with standard
  hit-target placement and hover/pressed states. Close visually separates from workspace controls.
- Double-clicking an empty top-bar drag region toggles maximize/restore. Dragging a maximized window
  restores it under the pointer before moving.
- Preserve Windows Snap Layouts, edge snapping, taskbar behavior, Alt+Tab identity, `Alt+Space` system
  menu, and keyboard window commands wherever the platform APIs allow.
- Use invisible resize hit regions of approximately 6-8 px on every edge and corner. The visible app
  border may remain one pixel, but resizing must not require pixel-perfect pointing.
- A maximized window respects the monitor work area and never renders beneath the taskbar. Full screen
  is a separate explicit state and must not be confused with maximize.
- Restore window position, size, monitor, and maximized state per user. Clamp invalid saved geometry
  back onto an available display after monitor removal, resolution changes, or docking changes.
- Support mixed-DPI multi-monitor movement without blurry chrome, misplaced hit regions, or incorrect
  restored size.
- Show a subtle focus border or top-bar state so the active window is recognizable. High-contrast and
  accessibility themes must keep window boundaries and controls visible.
- Project title, unsaved state, engine state, and output-arm state remain visible in the custom chrome
  even when a workspace is maximally dense.
- `Esc` never closes the app. Closing with unsaved changes or active outputs follows the guarded
  project/live shutdown policy.
- Text selection, sliders, menus, tabs, viewer gestures, and timeline interactions must never start a
  window drag.
- Define a decorated-window fallback for unsupported environments or a failed custom-chrome feature;
  loss of custom chrome must not prevent opening or safely operating the application.

## 4. Transport model

### 4.1 Four position concepts

Use distinct names in code, protocol, accessibility labels, tooltips, and documentation:

| Position             | Owner           | Meaning                                                     | Visual                                |
| -------------------- | --------------- | ----------------------------------------------------------- | ------------------------------------- |
| **Edit cursor**      | UI draft        | Where edits, splits, paste, and imports occur while stopped | Cyan line and handle                  |
| **Preview playhead** | Preview engine  | Current position of local Edit/Rehearsal preview            | Cyan moving line with `PREVIEW` badge |
| **Live playhead**    | Playback engine | Authoritative on-stage position                             | Amber moving line with `LIVE` badge   |
| **Staged start**     | Playback engine | Start position that the next `GO` will launch               | Hollow green flag/line                |

Only show positions relevant to the current event. If the editor is inspecting the live event, show
both the edit cursor and live playhead. If they overlap, use a split handle and a `LIVE + EDIT`
tooltip rather than hiding one.

### 4.2 Mode-specific shortcut policy

The same physical key may have a different role only when the active workspace and mode are
unmistakable. Show the active shortcut profile beside the transport.

| Context              | `Space`                         | `Enter` / mapped GO  | Ruler seek                                    | Output effect                  |
| -------------------- | ------------------------------- | -------------------- | --------------------------------------------- | ------------------------------ |
| Timeline + Edit      | Toggle preview from edit cursor | Stage selected event | Moves edit cursor                             | Monitor bus only               |
| Timeline + Rehearsal | Toggle rehearsal preview        | Execute rehearsed GO | Seek rehearsal transport when allowed         | Simulated or rehearsal outputs |
| Playback + Rehearsal | Pause/resume current rehearsal  | GO                   | Selects inspection time unless armed for seek | Rehearsal outputs              |
| Playback + Live      | Configurable; default no action | GO                   | Read-only inspection                          | Live outputs                   |

Do not silently preserve today's timeline behavior where `Space` can stage an event and issue `GO`.
That is fast, but it makes a routine editor preview action capable of changing show state.

### 4.3 Transport controls

The Programming transport should contain, left to right:

1. Previous marker/edit.
2. Step backward.
3. Reverse shuttle indicator.
4. Stop.
5. Play/pause preview.
6. Forward shuttle indicator.
7. Step forward.
8. Next marker/edit.
9. Loop preview.
10. Follow mode.
11. Playback rate and clock-source badge.

The Playback transport should instead prioritize:

1. Previous event.
2. Large `GO` with staged event name.
3. Pause/resume when supported by the event policy.
4. Stop current event.
5. Guarded `STOP ALL`.
6. Output arm and blackout in a physically separate group.

Buttons expose text in compact tooltips with the active shortcut. Disabled buttons state why they
are disabled. A click should never be ignored without feedback.

### 4.4 Play, pause, and stop

- Preview Play starts at the edit cursor, selection start, or loop start according to a visible
  `Start playback from` preference. Default: edit cursor, except an enabled preview loop starts at
  its left edge when the cursor is outside it.
- Pause preserves position. Resume continues from the paused position.
- Preview Stop stops and leaves the edit cursor at the stopped position.
- Pressing Preview Stop a second time returns to the last preview start. A third press returns to
  event start. This cycling behavior must be optional and shown in the tooltip.
- Reaching event end stops and leaves the cursor at the end. A preference may make the next play
  return to the start, but it may not affect Live Mode.
- `GO` follows the event's compiled next-action policy; it does not inherit editor preview settings.
- `STOP ALL` is never bound to `Esc`, Space, or a double-click.

### 4.5 J/K/L shuttle

Implement real engine-backed shuttle behavior:

- `L`: play forward at 1x; repeated presses select 2x, 4x, and 8x.
- `J`: play reverse at 1x; repeated presses select 2x, 4x, and 8x.
- `K`: pause and reset the next J/L press to 1x.
- Hold `K+L` or `K+J`: slow forward/reverse at 0.25x.
- Tap `K+L` or `K+J`: one frame step when stopped.
- Shuttle direction and rate remain visible next to the time display.
- At rates above 2x, audio defaults to muted. At 0.25x-2x, use a preference for pitch-corrected,
  pitched, or muted scrub audio.
- Shuttle is enabled only for Preview/Rehearsal transport. Live shuttle requires a separately
  enabled operator mapping and should be off by default.
- Reverse playback may use bounded decode windows and can display `BUFFERING REVERSE` without
  blocking the main live engine.

### 4.6 Frame, sample, grid, and edit stepping

Default navigation:

| Shortcut                | Action                                        |
| ----------------------- | --------------------------------------------- |
| Left / Right            | One display frame                             |
| Shift+Left / Right      | Previous / next edit point on targeted tracks |
| Ctrl+Left / Right       | Previous / next marker                        |
| Alt+Left / Right        | One snap-grid division                        |
| Ctrl+Shift+Left / Right | One second                                    |
| Home / End              | Event start / event end                       |
| Page Up / Page Down     | Previous / next event                         |
| Up / Down               | Previous / next track                         |

When the primary ruler is samples or bars/beats, Left/Right can follow that display only through a
user preference. Frame stepping is the safer default for mixed audio/video work.

### 4.7 Seeking and scrubbing

- Click the ruler to place the edit cursor.
- Drag in the ruler to scrub. Video frames update continuously with cancellation of obsolete frame
  requests; audio scrubbing is optional and off by default.
- Clicking empty lane space selects time only when the Range tool is active. With the Selection tool,
  it clears object selection and places the cursor.
- Shift-click extends a time selection. Ctrl-click toggles object membership.
- Dragging the playhead handle has a 12-16 px invisible hit target while retaining a 1 px visual line.
- Seeking while Preview/Rehearsal is playing takes effect immediately after a short decoder pre-roll.
- Clicking a live ruler never moves live output. In Live Mode it creates a separate inspection cursor
  and labels the viewer `INSPECT`, not `PROGRAM`.
- A preview seek uses the same media-chase rules as playback: active audio/video clips are started at
  the correct source offset, fades and automation are evaluated, and stale command cues are not fired.

### 4.8 Follow and auto-scroll

Offer three visible modes:

- **Off:** playhead may leave the viewport.
- **Page:** when the playhead reaches 85% of the viewport, jump one viewport with 10% context.
- **Continuous:** keep the playhead at about 35% while content scrolls smoothly.

Manual horizontal scroll, zoom, ruler click, or edit temporarily suspends Follow and changes the icon
to `FOLLOW PAUSED`. Resume on explicit click, playback restart, or an optional two-second inactivity
delay. Never fight the user's attempt to inspect an earlier point while playback continues.

### 4.9 Time display

The primary time display is editable and can show:

- Timecode, including correct drop-frame notation.
- Hours:minutes:seconds.milliseconds.
- Frames.
- Samples.
- Bars.beats.sixteenths.ticks inside a Tempo Clip.

Right-click or click the format badge to change format. Typing accepts absolute values and safe
relative expressions such as `+12f`, `-250ms`, or `2:03.500`. Invalid expressions remain visible
with inline explanation; they do not coerce to zero.

Show two readouts when useful: current position as the primary value, and selection duration or time
remaining as the secondary value.

## 5. Timeline navigation and viewport

### 5.1 True viewport model

Replace percentage-of-whole-event layout as the canonical rendering model with:

```text
visibleStartTick
visibleEndTick
pixelsPerTick
horizontalScrollTick
verticalTrackWindow
```

All hit testing and rendering should convert between ticks and pixels using this viewport. This makes
long events, deep zoom, stable snapping, and virtualization practical.

### 5.2 Zoom behavior

- Ctrl+mouse wheel or trackpad pinch zooms horizontally around the pointer.
- Alt+wheel changes selected track height.
- `+` and `-` zoom around the playhead or selection.
- `Z` fits the time/object selection; repeated `Z` may zoom deeper.
- `X` returns through zoom history.
- `F` fits the full event.
- Double-clicking the ruler overview fits the event.
- Zoom never changes the canonical playhead tick or selection.
- Minimum zoom shows the full event. Maximum zoom provides at least sample-level audio placement when
  the active ruler supports it.

### 5.3 Pan and overview

- Middle-button drag or Space+drag pans without changing tools.
- Shift+wheel scrolls horizontally; ordinary wheel scrolls tracks vertically.
- Show an overview/minimap only when the event is materially longer than the viewport or has many
  clips. It includes the visible window, markers, loop, and missing/fault regions.
- Scrollbars remain available; workstation users often use them for coarse navigation.

### 5.4 Ruler and grid

- Major and minor ticks adapt to zoom and never overlap labels.
- Ruler format follows the selected display, with a secondary subtle frame or beat grid if useful.
- Tempo regions project bar/beat subdivisions only inside their range.
- Grid lines are layered below clips; marker, playhead, and selection lines are layered above.
- `S` toggles snapping only in the editor. A magnet button and temporary modifier make state visible.
- Grid visibility and snapping are independent controls.

## 6. Selection and editing model

### 6.1 Selection types

Maintain three related but distinct selections:

- **Object selection:** clips, markers, keyframes, cues, or tracks.
- **Time selection:** a start/end range, optionally spanning targeted tracks.
- **Context selection:** the single primary object shown in the inspector.

Selection rules:

- Click selects one object and makes it primary.
- Ctrl-click toggles an object's membership.
- Shift-click extends a contiguous object or time range.
- Drag empty space with the Range tool to select time.
- Drag empty space with Selection tool from outside a clip to lasso objects.
- Clicking a selected multi-selection does not collapse it until pointer-up, allowing the group to drag.
- `Esc` first cancels an active gesture, then clears time selection, then object selection.
- Selected items receive a strong outline; the primary selection gets an additional handle treatment.

### 6.2 Tool set

Keep the permanent tool set small:

| Tool      | Default key | Purpose                                          |
| --------- | ----------- | ------------------------------------------------ |
| Selection | V           | Select, move, and edge trim                      |
| Range     | R           | Time and cross-track range selection             |
| Razor     | C           | Split targeted clips at pointer or playhead      |
| Slip      | Y           | Move source content inside fixed timeline bounds |
| Hand      | H           | Pan; Space temporarily invokes it                |
| Zoom      | Z           | Drag a zoom region; Alt reverses                 |

Roll, ripple trim, slide, and stretch are edge/context variants rather than permanent tools. The
pointer shape and status bar must announce the operation before pointer-down.

### 6.3 Drag lifecycle

Every move, trim, marker, loop, keyframe, or fade drag follows this contract:

1. Pointer-down captures the pointer and records an immutable transaction baseline.
2. Crossing a small movement threshold starts the gesture; ordinary clicks remain clicks.
3. A translucent ghost and live inspector values show the proposed result.
4. A snap guide identifies the chosen source and target, such as `Clip Out -> Marker 3`.
5. The status bar shows absolute time, signed delta, source offset, and any affected clip count.
6. Invalid placement shows a blocked cursor and reason while preserving the last valid preview.
7. Edge proximity auto-scrolls at a speed proportional to distance from the viewport.
8. `Esc`, lost capture, or secondary click restores the baseline.
9. Pointer-up commits exactly one undoable command.

Do not mutate the project and create history entries on every pointer move.

### 6.4 Snapping

Snap candidates should include:

- Playhead and edit cursor.
- Clip start/end and fade boundaries.
- Markers, loop boundaries, IN/OUT, and time-selection edges.
- Frame, sample, or time grid.
- Tempo bar, beat, and selected subdivision.
- Automation/keyframe times.
- Event start/end.

Use a pixel-distance threshold so snapping remains predictable at every zoom. When several candidates
are close, prefer explicit markers and selection boundaries, then clip edges, then the grid. Show the
winning candidate. Hold Alt during a drag to temporarily bypass snap; Shift may constrain the gesture
to its current track or axis.

### 6.5 Edit modes

Expose edit consequences visibly in the toolbar:

- **Overwrite** (default): moving a clip does not move unrelated clips; overlaps follow track policy.
- **Insert:** placement opens space on targeted tracks.
- **Ripple:** trims and deletes shift later material on targeted or linked tracks.
- **Replace:** substitutes media while keeping destination timing and configurable effects.

Ripple is off by default and uses an amber toolbar state plus a persistent status-bar label. Users
must be able to choose which tracks participate. Locked tracks are never moved.

### 6.6 Clip operations

Support, in priority order:

1. Move, edge trim, split, duplicate, delete, disable, and rename.
2. Copy/paste at edit cursor, paste insert, and paste attributes.
3. Nudge by frame/grid and coarse nudge by one second.
4. Slip source content inside fixed timeline bounds.
5. Roll a shared edit without changing combined duration.
6. Slide a clip while adjusting neighboring edits.
7. Ripple trim/delete on targeted tracks.
8. Group/ungroup and linked selection for synchronized A/V.
9. Replace media while preserving duration, fades, automation, and routing.
10. Rate stretch with an explicit modifier and displayed final rate.

When linked A/V components are moved separately, display an out-of-sync badge and signed offset.

### 6.7 Right-click and context menus

Right-click must always be contextual. It is not a second version of left-click and must never perform
an edit, seek, playback, stage, or output action merely by opening a menu.

Use this target contract:

| Target under pointer       | Context menu purpose                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------- |
| Selected clip              | Commands for the full selection when the command is valid for every selected item      |
| Unselected clip            | Select that clip as context, then show clip commands                                   |
| Clip edge/fade/keyframe    | Commands for that specific edit point or automation value                              |
| Track header               | Track state, routing, height, color, rename, duplicate, and remove commands            |
| Marker or loop boundary    | Edit, move-to-cursor, rename, color, loop, and delete commands                         |
| Asset                      | Preview, place, replace, relink, reveal, properties, and cache commands                |
| Ruler at a valid tick      | Add marker, set IN/OUT, set playhead, loop/range, and time-display commands            |
| Empty timeline lane        | Paste/place/create commands at that track and tick, but only when at least one applies |
| Viewer                     | Fit/zoom, overlays, frame capture, full screen, and viewer identity commands           |
| Non-actionable empty space | No custom menu and no state change                                                     |

Behavior rules:

- If the pointer is over an item already contained in a multi-selection, preserve the whole selection.
  Do not collapse it before showing the menu.
- If the pointer is over an unselected object, it may become the context selection, but right-click
  must not move the edit cursor or alter playback position.
- Build the menu from the exact target type, current mode, permissions, lock state, clipboard content,
  and selection. Do not show irrelevant generic commands.
- Hide commands that have no meaning for the current target. Keep an unavailable command disabled
  only when seeing it teaches useful state, and provide the reason in help text.
- If filtering leaves no executable or meaningfully explanatory commands, do not open a menu. The
  right-click is a true no-op: no empty popup, selection change, playhead movement, toast, or history
  entry.
- An empty lane is actionable only when the app can paste compatible content, add a valid cue/clip,
  set a range boundary, or perform another operation at that track and tick. Otherwise it is treated
  as non-actionable space.
- Production builds suppress the WebView/browser default context menu. Text fields may retain the
  standard Cut/Copy/Paste/Select All menu when appropriate.
- Menu opening is never itself an undoable action. A chosen editing command creates one named undo
  transaction using the same command path as its keyboard or toolbar equivalent.
- Live Mode removes editing and stage-affecting commands from incidental context menus. `GO`, output
  arming, blackout, and `STOP ALL` never appear in clip, lane, ruler, asset, or viewer menus.
- Destructive commands appear in the final separated group, name their target and count, and require
  confirmation only when the operation is not safely undoable.
- Menus stay within the window, support arrow-key navigation and type-to-search, close with `Esc`,
  outside click, focus loss, or command execution, and return focus to the originating target.
- The keyboard Menu key or `Shift+F10` opens the same menu for the focused object. If focus has no
  actionable context, it also does nothing.

Recommended ordering is: primary action, edit actions, timing/placement, enable/mute/link/group,
appearance, reveal/properties, then destructive actions. Keep labels and ordering stable across
similar target types so frequent commands become predictable.

## 7. Clip visual design

### 7.1 Shared clip anatomy

Every media clip has four visual layers:

1. **Header:** display name, optional user color, status badges, and drag region.
2. **Content:** waveform, filmstrip, image, or cue visualization.
3. **Edit overlays:** fades, gain/opacity envelope, source slip offset, selection, and handles.
4. **State overlays:** muted/disabled, missing, offline, proxy, analyzing, or fault.

The header remains draggable even when content has specialized interactions. At small widths, hide
metadata in priority order but preserve a tooltip with full name, source path, start, duration,
source IN/OUT, rate, and status.

Minimum visible width and edge handles are screen-space sizes; they must not distort time mapping.
Very short clips render as a narrow diamond/pill with an expanded hit target.

### 7.2 Audio waveform

Render real media-derived peaks rather than a decorative background:

- Generate multi-resolution min/max peak pyramids for each source channel.
- Select a peak level close to one peak pair per horizontal pixel.
- Map the displayed source interval using `sourceInTick`, clip duration, and playback rate.
- Trim and slip updates should reveal existing cached data immediately; they should not regenerate the
  entire asset waveform.
- Draw a zero line, filled positive/negative peaks, and optional channel separators.
- Default stereo display is stacked L/R. Allow summed, stacked, and individual-channel views.
- Respect clip gain and fades visually. Track gain affects meter state, not the source waveform,
  unless `Show post-gain waveform` is explicitly enabled.
- Show samples exceeding the chosen display threshold with a subtle clip-color warning.
- Muted clips reduce saturation and add a `MUTED` hatch; missing media uses a high-contrast missing
  pattern and filename rather than a fake waveform.
- At low track height, render an RMS-like silhouette. At tall height, render detailed peaks and fade
  curves. Do not spend pixels on detail the user cannot see.

Suggested cache data per resolution level:

```text
asset identity + stream index + decoder version + channel layout
sample window size
per-channel [minimum, maximum] peak pairs
duration, sample rate, completion state, checksum
```

Use the asset checksum when available; otherwise use a bounded fingerprint of canonical path, file
size, modified time, and selected stream. Cache files live in application cache, not in `.zhow`, and
can be recreated. A packaged-project option may include them as disposable acceleration data.

### 7.3 Video filmstrip

Video clips should show a source-accurate thumbnail filmstrip:

- Place thumbnails at a stable screen-space density, initially one every 120-160 px.
- Always request the first visible source frame, then fill the visible interval from left to right.
- Map every requested frame through `sourceInTick` and playback rate.
- Trim, slip, and rate changes should update which cached thumbnails are displayed.
- Crop frames to fill their cells while preserving aspect ratio; a preference can choose fit instead.
- A shaded clip header remains readable above frames.
- Show source timecode or frame number only on hover or on tall tracks.
- Crossfades or opacity fades display as overlay curves rather than baking into thumbnails.
- Missing, unsupported, or still-generating frames use deterministic placeholders with a progress
  badge. A decode fault names the affected file and offers retry/relink from the context menu.

Thumbnail cache keys include asset identity, stream index, source timestamp, decoder version, color
pipeline version, and output size class. Generate a few resolution classes instead of a unique image
for every zoom value. Prefer keyframe-near thumbnails for fast background indexing, but request an
exact frame for the viewer and trim feedback.

### 7.4 Images, DMX, and commands

- Image clips show one repeated or stretched preview with filename and duration.
- DMX clips use compact attribute envelopes, fixture/group label, and output-universe badge.
- Command cues use a distinct cue shape rather than pretending to have media duration when they are
  instantaneous. The label includes protocol and safe destination alias, never secrets.
- Tempo Clips show BPM, meter, bar numbers, and continuity state, with projected grid lines beneath.

### 7.5 Handles and overlays

- Clip edge handles become visible on hover/selection and keep at least an 8 px hit target.
- Fade handles sit in the top corners; dragging shows duration and curve type.
- The body drags the clip only from its header by default. This prevents waveform interactions from
  accidentally moving the clip. A preference may allow full-body dragging.
- Slip mode shows source start/end ghost frames or waveform edges beyond the clip boundary.
- A selected clip shows timeline IN/OUT and source IN/OUT in the inspector simultaneously.
- Overlaps must be visually explicit. Audio crossfades show the overlap and both fade curves; invalid
  video overlaps are striped and linked to a Problems entry.

## 8. Viewer behavior

### 8.1 Viewer identities

The viewer must clearly identify what it represents:

- **PROGRAM / LIVE:** engine-owned output; read-only in Live Mode.
- **PREVIEW:** editor or rehearsal transport.
- **SOURCE:** selected asset before placement.
- **INSPECT:** a non-output frame chosen while live playback continues elsewhere.

Never label an editor `<video>` element as Program if it is not the engine's actual composited output.

### 8.2 Viewer controls

- Fit, 100%, and custom zoom; pan when zoomed.
- Safe-area, center, and output-bound overlays.
- Source/program timecode and clip name overlays.
- Frame step, marker navigation, loop, and full-screen preview.
- Optional audio meters beside the viewer.
- A dropped/late-frame badge appears only when nonzero and opens detailed telemetry.
- Hover controls fade only in distraction-free full-screen; workstation mode keeps them stable.

### 8.3 Scrub performance

- Coalesce pointer movement and keep only the newest outstanding frame request.
- Show the last valid frame until the requested frame arrives; do not flash black.
- Use lower-resolution frames while dragging, then request the exact full-quality frame on release.
- Preload adjacent frames near the edit cursor and trim points.
- Media-job priority is: live pre-roll/playback, rehearsal preview, direct user scrub, visible
  thumbnails/waveforms, off-screen cache generation.

## 9. Tracks, mixer, and routing

### 9.1 Track headers

Track headers should be resizable and configurable. Preserve stable positions for:

- Track name and type.
- Mute, solo, enable/visibility, and lock.
- Output target or audio bus.
- Gain/pan or relevant compact parameter.
- Meter and fault/ready badge.
- Disclosure for automation/sub-lanes.

Controls must be wired to draft state, use controlled values, and participate in undo where they are
project settings. Momentary monitor/solo state may be session state according to the final audio policy.

### 9.2 Track targeting

Separate these concepts visually:

- Selected track: inspector context.
- Targeted track: receives paste, edit-point navigation, and ripple operations.
- Armed track: future record/capture destination.
- Enabled track: included in compiled playback.

Do not overload selection to mean all four.

### 9.3 Audio feedback

- Meters use peak hold plus a short release and label the clipping state.
- Meter updates do not rerender clip DOM/scene data.
- Distinguish clip gain, track gain, bus gain, and master gain in labels and tooltips.
- Solo state shows whether it is exclusive, additive, or solo-safe.
- The routing picker displays channel labels and target health, not only `Bus 1`.

### 9.4 Event-scoped mixer and persistent Master

The mixer is event-scoped because different events can contain different audio tracks, buses,
routing, and channel counts:

- Switching the inspected event rebuilds the event-channel area from that event's enabled audio
  tracks and buses. Do not leave empty placeholder strips for tracks that exist only in another event.
- Channel strips show the event and track identity, and retain a stable order matching the event's
  audio track order unless the user has saved an event-specific mixer order.
- Event-specific gain, pan, mute, solo, routing, automation-read state, and labels belong to that
  event/track. Editing them updates only the inspected event draft through the normal undo path.
- Merely inspecting or switching to another event never changes live audio state, stages the event,
  recalls its mix onto Program, or moves the live playhead.
- When the inspected event differs from the live event, the mixer header states `INSPECTING: <event>`
  and shows a persistent `LIVE: <event>` reference. A one-click `FOLLOW LIVE` action returns the mixer
  to the live event without changing playback.
- In Live Mode, the engine-owned live-event channels are read-only unless the operator explicitly
  enters an authorized live-mix state. Draft controls and live controls must never look identical.
- The global **Master** channel is outside the horizontally scrolling event-channel region and stays
  pinned at the right edge. It remains visible even when an event has no audio tracks.
- The Master strip keeps a consistent width and position across every event and shows global master
  gain, mute/dim state, output bus/device, peak meters, clipping, arm/output state, and faults.
- The Master strip is project/global state rather than event state. Changing event selection does not
  recreate, reset, animate, or reorder it.
- If the event has more channels than fit, only the event strips scroll horizontally; the Master and
  its meter remain fixed. Keyboard focus traversal reaches the Master before wrapping to the first
  event strip.
- A compact mixer may collapse event strips to meters and names, but it may not hide the Master. If
  the entire mixer pane is collapsed, a persistent master meter/gain summary remains in the Playback
  transport or status area.

## 10. Markers, ranges, loops, and cues

- Markers are draggable, renamable inline, colorable, searchable, and navigable by keyboard.
- Marker flags avoid overlapping labels by stacking or collapsing into a count at low zoom.
- IN and OUT are persistent per event draft or explicitly labeled temporary session values; avoid
  silently losing them when switching events.
- A time selection can set IN/OUT, loop selection, delete range, or insert space.
- Loop brace has draggable body and edges. Dragging the body moves it without changing length.
- Loop status distinguishes editor preview loop from authored event runtime loop.
- Quantized loop exit state shows `EXIT PENDING: NEXT BEAT/BAR` at runtime.
- Cue points have name, note, color, operator relevance, and optional mapping. Live-triggerable cues
  require explicit eligibility and preflight state.

## 11. Inspector and numeric editing

- Use a compact two-column property grid with sections: Timing, Source, Fades, Routing, Status, and
  Notes. Remember section disclosure per object type.
- Show mixed values for multi-selection and apply only edited fields.
- Numeric inputs accept direct typing, scrub-dragging on the label, arrow increments, and relative
  expressions. Shift is coarse and Alt is fine.
- Commit on Enter or blur; Escape restores the pre-edit value.
- Changes that can fail validation remain as a visible draft error rather than snapping back silently.
- Timing fields display both canonical/project time and the selected friendly format when space allows.
- `Reset` actions name their scope. Avoid a generic reset button beside destructive actions.

## 12. Quality-of-life features

### 12.1 Daily editing

- Command palette with fuzzy search, shortcut display, and recent commands.
- Target-aware context menus for clips, tracks, markers, ruler, actionable empty lanes, assets, and
  viewers; right-clicking non-actionable space is a true no-op.
- Duplicate with repeatable delta; repeated duplicate continues the last spacing.
- Match event/clip duration to source, selection, or content end.
- Find gaps, select clips to the right/left, select same asset, and select same track type.
- Replace/relink asset across one clip, selected clips, one event, or the project.
- Reveal asset in browser and in the filesystem.
- Drag import with placement preview, compatible-track highlighting, and explicit insert/overwrite
  consequence.
- Autosave and save status remain visible without modal interruptions.
- Undo history panel names transactions such as `Trim Video 2 by -12f`, not just `Edit`.
- Copy/paste and drag operations preserve link/group relationships.

### 12.2 Navigation and organization

- Search events, markers, assets, tracks, notes, and faults from one command.
- Asset bins, favorites, recent media, and type/status filters.
- Track folders for organization only; collapsing a folder does not change playback.
- Track height presets: Minimal, Compact, Normal, Large, and Fit All.
- Show/hide waveforms, filmstrips, automation, clip names, badges, and grid independently.
- Focus shortcuts for left dock, timeline, inspector, lower zone, viewer, and transport.
- Save named workspace layouts and keymap presets.

### 12.3 Feedback and recovery

- Nonblocking status messages for routine success; persistent Problems entries for unresolved faults.
- Toasts never cover transport, timecode, output state, or the playhead.
- Background media jobs show queued/running/failed counts and can be paused or retried.
- Missing media is visible on every affected clip and can be relinked in bulk.
- A crashed/reloaded UI reconnects to live playback and restores the last saved local workspace state.
- A canceled drag, invalid expression, or rejected engine command always explains what happened.

### 12.4 Shortcut and control-surface customization

- Ship a ZhowTime default keymap plus optional Premiere/Resolve-like and DAW-like presets.
- Detect conflicts before saving a shortcut or MIDI/OSC mapping.
- Allow press, release, hold, toggle, and value mappings where appropriate.
- Show recent controller input and the command it resolved to.
- Require a separate Live-enabled flag for any mapping that can issue GO, stop outputs, arm, blackout,
  or send external commands.
- Provide printable/exportable shortcut and controller maps.

## 13. Accessibility and comfort

- Support 100%-200% UI scaling without making the timeline unusably small.
- Keyboard access covers every transport, track, clip, marker, and inspector command.
- Provide a semantic list/table alternative for precise clip navigation; canvas visuals alone are not
  sufficient for assistive technology.
- Focus rings are always visible for keyboard input and distinct from clip selection.
- Do not encode track type, live state, or faults only by hue.
- Provide high-contrast and color-vision-safe themes.
- Respect reduced-motion preferences; playhead motion remains functional but decorative transitions stop.
- Tooltips have enough dwell time and can be disabled by experts without removing accessible names.
- Minimum pointer target is 24 px for routine controls and 32-40 px for critical transport controls;
  thin visual handles use larger invisible hit areas.
- Audio scrubbing, alert sounds, meter animation, and flashing warnings each have comfort settings.

## 14. Performance and rendering architecture

### 14.1 Rendering layers

Use React for application chrome, track headers, inspectors, and a small number of controls. Move the
dense timeline scene to a canvas/WebGPU renderer once the viewport model is in place.

Suggested invalidation layers:

1. Static background and grid.
2. Waveform and thumbnail tiles.
3. Clip bodies, labels, and state overlays.
4. Automation, fades, markers, ranges, and snap guides.
5. Playheads, selections, drag ghosts, and hover state.

The live playhead layer may repaint at display rate without invalidating static media tiles.

### 14.2 Virtualization

- Render only visible tracks plus overscan.
- Request media-analysis tiles only for visible clips and near-future scroll direction.
- Cull labels, minor grid lines, keyframes, and thumbnails before they become subpixel noise.
- Keep hit-test data in compact visible-scene structures rather than DOM queries.
- Preserve scroll position and selection when tracks above the viewport change height.

### 14.3 Media-analysis service

Create a bounded native background service shared by waveform, thumbnail, metadata, and optional
proxy jobs. It should support:

- Deduplication by cache key.
- Priority queues and cancellation.
- Progress/error events at a rate suitable for UI display.
- Atomic cache writes and corruption detection.
- Size limit, least-recently-used cleanup, and manual clear/rebuild.
- Versioned cache formats that can be discarded safely after upgrades.
- A hard resource budget while the live engine is armed.

The project schema stores source identity and authored clip properties, not derived pixels or peak
arrays. Cache availability must not affect project validity.

### 14.4 Protocol separation

Prefer separate command families:

```text
Draft/editor: setEditCursor, selectRange, edit transaction commands
Preview: seekPreview, playPreview, pausePreview, stopPreview, shuttlePreview, setPreviewLoop
Live: stage, go, pauseLive if permitted, stopEvent, stopAll, blackout, setArmed
```

The preview and live transports may share decoding infrastructure, but their identities and authority
must remain separate through the protocol boundary.

## 15. Recommended delivery plan

### Milestone 0 - Interaction safety and vocabulary

**Goal:** eliminate ambiguity before making the editor faster.

- Add explicit edit cursor, preview playhead, live playhead, and staged-start types/state.
- Split editor preview commands from live `stage`/`go` commands.
- Make timeline `Space` preview-only in Edit Mode; keep `GO` explicit.
- Define stop, seek, end-of-event, loop, and focus/shortcut policies.
- Add stable `PREVIEW`, `LIVE`, `STAGED`, and `INSPECT` labels.
- Establish the borderless window shell, persistent `PLAYBACK`/`TIMELINE`/`ASSETS` switcher, and
  approved Playback area layout before individual panels accumulate incompatible geometry.
- Establish event-scoped mixer channels with a persistent global Master strip.
- Make current visual-only track and shuttle controls truthful: wire them or mark them unavailable.
- Add interaction telemetry for command accepted/rejected and reason.

**Exit criteria:** no edit gesture or ordinary preview shortcut can change live output; automated tests
cover focus, workspace, and mode combinations.

### Milestone 1 - Playhead, transport, and viewport foundation

**Goal:** make navigation feel like a real NLE/DAW.

- Implement visible time range and tick/pixel transforms.
- Add pointer-anchored zoom, pan, fit event, fit selection, and zoom history.
- Implement engine-backed seek, preview play/pause/stop, frame step, and J/K/L shuttle.
- Add Follow Off/Page/Continuous with manual-navigation suspension.
- Add editable multi-format time display and reliable drop-frame formatting.
- Add marker/edit navigation and persistent per-event IN/OUT policy.
- Rework playhead hit targets and dual live/edit display.

**Exit criteria:** a user can navigate and preview a one-hour event precisely without percentage-based
layout limitations, unwanted jumps, or moving live output.

### Milestone 2 - Direct manipulation and selection

**Goal:** make existing clip editing fast, predictable, and reversible.

- Add object, time, and context selection models.
- Add pointer capture, drag threshold, live ghosts, snap guides, auto-scroll, and Escape cancel.
- Implement zoom-aware snap candidates and temporary bypass.
- Add lasso, range selection, targeted tracks, keyboard nudge, copy/paste, duplicate, and disable.
- Make multi-clip operations commit as one named undo transaction.
- Add linked A/V selection and sync-offset reporting.
- Add the target-aware right-click contract, shared command routing, and keyboard context menus.

**Exit criteria:** every supported gesture gives continuous feedback, cancels cleanly, and creates one
undo step with correct integer-tick results.

### Milestone 3 - Waveforms, filmstrips, and media jobs

**Goal:** make clips readable before opening the inspector.

- Build versioned waveform peak-pyramid cache and native analysis jobs.
- Render zoom-adaptive per-channel audio waveforms with fades and gain overlay.
- Build video thumbnail cache with source/rate-aware visible filmstrips.
- Add exact-frame viewer requests and low-quality-during-drag behavior.
- Add media job status, cancellation, retry, cache budget, and rebuild controls.
- Add clear missing, unsupported, analyzing, proxy, and fault clip states.

**Exit criteria:** cached waveforms and filmstrips appear progressively, survive reopening, update
correctly after trim/slip/rate edits, and have no measurable impact on armed playback stability.

### Milestone 4 - Professional trim and timeline operations

**Goal:** reach the expected editing baseline.

- Add slip, roll, slide, insert, overwrite, replace, and targeted ripple operations.
- Add time selection operations: loop selection, delete range, insert space, and paste insert.
- Add groups, link/unlink, bulk relink/replace, and paste attributes.
- Add visible audio crossfades and video opacity fades.
- Add track folders, track-height presets, and configurable header controls.

**Exit criteria:** common audio/video arrangement changes do not require inspector arithmetic, and
ripple consequences are always previewed before commit.

### Milestone 5 - Automation and specialized lanes

**Goal:** extend the same interaction quality to show-control data.

- Add audio gain/pan automation with step, linear, and Bezier interpolation.
- Add DMX attribute curves, command cues, and Tempo Clip editing using shared gesture primitives.
- Add keyframe selection, box select, numeric edit, thinning, and copy/paste.
- Add quantized launch/loop-exit visualization and pending-state feedback.
- Add Problems links from invalid cues/anchors to the exact lane and time.

**Exit criteria:** automation and cues use the same selection, snapping, undo, viewport, and
accessibility rules as media clips.

### Milestone 6 - Scale, personalization, and production hardening

**Goal:** make the workstation comfortable for long sessions and large shows.

- Canvas/WebGPU timeline layers and vertical/horizontal virtualization.
- Workspace layouts, keymap presets, command palette, and controller learn/conflict UI.
- Semantic keyboard timeline navigation and high-contrast/scaled themes.
- Cache pressure, corrupt-cache, offline-media, reconnect, and long-show stress tests.
- Performance budgets and UI/playback isolation gates in CI and hardware qualification.

**Exit criteria:** reference workloads remain responsive, live playback remains isolated from UI and
analysis load, and all critical workflows can be completed without a pointer.

## 16. Priority summary

### Must have before advanced editing

- Separate preview and live transports.
- True viewport, reliable seeking, and engine-backed shuttle.
- Clear dual playhead behavior and Follow modes.
- Correct selection and cancellable drag transactions.
- Waveform and filmstrip cache architecture that cannot affect playback.
- Honest wired state for track controls and transport buttons.

### Should have for a strong first professional release

- Waveforms, video filmstrips, exact-frame viewer, and media-job UI.
- Slip, roll, ripple, linked A/V, bulk operations, and named undo history.
- Resizable docks, track heights, workspace presets, and command palette.
- Remappable shortcuts and guarded MIDI/OSC control mappings.
- Full keyboard navigation, scalable/high-contrast UI, and semantic timeline access.

### Can follow after the core is proven

- Proxy workflow and background transcode management.
- Video scopes and advanced source/program comparison.
- Sophisticated automation editing and curve utilities.
- User-shareable workspace/keymap packs.
- Touch-optimized layouts; desktop mouse/keyboard remains the primary input target.

## 17. Acceptance scenarios

The UX should not be considered complete until these scenarios pass end to end:

1. **Safe live inspection:** while Event A is live, the operator opens Event B, seeks and inspects a
   frame, and presses Space. Event A is unaffected and the UI unmistakably labels the preview.
2. **Precise edit:** zoom to a ten-frame region of a one-hour event, trim a clip to a marker, see the
   exact snap target, cancel once with Escape, repeat, commit, and undo in one step.
3. **Fast navigation:** use J/K/L, frame step, edit jumps, marker jumps, fit selection, zoom history,
   and Follow without touching the mouse.
4. **Readable media:** import long stereo audio and variable-frame video; waveforms and thumbnails
   appear progressively and remain source-correct after trim, slip, rate, and reopen.
5. **Background isolation:** rebuild all media caches while armed playback runs; output has no new
   underflows, dropped frames, or deadline misses attributable to analysis work.
6. **Missing media:** open a project with offline sources, identify every affected clip, bulk relink,
   and see cached views invalidate/rebuild without losing authored edits.
7. **Multi-edit:** select linked A/V and several audio clips, move with snapping and auto-scroll, then
   undo as one named command without sync drift.
8. **Large show:** navigate 100 tracks and a long event while playback continues at a visually smooth
   playhead rate and hidden tracks/media do not consume rendering work.
9. **Keyboard-only:** import, place, select, trim numerically, split, loop, save, stage, and rehearse an
   event without a pointer.
10. **Reconnect:** reload the WebView during live playback, reconnect to the engine snapshot, restore
    the correct live playhead and output state, and keep the draft edit cursor separate.
11. **Purposeful right-click:** right-click selected clips, an unselected marker, a track header, an
    actionable empty lane, and blank workspace chrome. Each valid target shows only its applicable
    commands; blank or inapplicable space opens nothing and changes no selection, cursor, playback,
    project, or undo state.
12. **Borderless workspace layout:** maximize, restore, resize, snap, move between mixed-DPI displays,
    and switch among Playback, Timeline, and Assets. The custom top bar remains usable, the app never
    covers the taskbar, changing workspace does not affect playback, and the Playback regions retain
    useful minimum sizes or adopt their documented narrow-layout tabs.
13. **Event-scoped mixer:** inspect three events with different audio track and bus layouts while a
    fourth event is live. Each inspected event shows only its own channel strips; the global Master
    stays fixed and metering, and no inspection action changes the live mix, event, or playhead.

## 18. Reference patterns

These are behavioral references, not visual designs to copy:

- [Ableton Live Arrangement View](https://www.ableton.com/en/manual/arrangement-view/) for pointer-
  anchored navigation, fit/zoom history, Follow suspension after manual navigation, insert-marker
  playback, scrubbing, locators, loop-brace manipulation, and configurable track controls.
- [Ableton accessibility and keyboard navigation](https://www.ableton.com/en/live-manual/12/accessibility-and-keyboard-navigation/)
  for grid-based keyboard time navigation and previous/next clip-edge or locator movement.
- [Adobe Premiere timeline preferences](https://helpx.adobe.com/premiere/desktop/get-started/preferences-and-settings/timeline-preferences.html)
  for explicit playback auto-scroll modes, snap-aware playhead behavior, and visible end-of-playback
  preferences.
- [Adobe Premiere timeline navigation](https://helpx.adobe.com/premiere/desktop/edit-projects/change-clip-sequence/navigate-sequences-in-the-timeline.html)
  for edit/marker navigation and deliberate playhead snapping.

ZhowTime should adopt the predictability of these patterns while retaining its stronger boundary
between editor preview and stage output.
