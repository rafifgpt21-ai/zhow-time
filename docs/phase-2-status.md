# Phase 2 Status — Playback Workspace with Simulated Outputs

## Result

Phase 2 is implemented. An operator can create a deterministic demo show and perform it from the
compact Playback Workspace without using the future timeline editor. Audio, video, DMX, and command
tracks terminate in virtual sinks; this phase never opens physical stage hardware.

## Implemented

- Engine-owned playback state machine with Stopped, Playing, Paused, and Waiting states.
- Edit, Rehearsal, and Live modes plus explicit output arm state.
- Stable command IDs, monotonic command sequences, duplicate suppression, and command results.
- Deterministic auto-advance, wait-for-GO, loop-event, and stop next actions.
- Versioned Protocol Buffer plan loading, playback commands, results, and complete snapshots.
- Tauri named-pipe forwarding for show plans and operator commands.
- Stateful browser engine with the same transport and safety behavior.
- Dense horizontal event chain, group tabs, transport controls, progress, and keyboard `Space` GO.
- Separate read-only Now Playing and operator-controlled Inspect/Staging views.
- Preflight Info, Warning, and Blocking diagnostics; Live mode and arming respect blocking results.
- Virtual A/V, DMX, and command meters with an explicit physical-DMX safety boundary.
- One-click eight-event demo show covering all event transition policies.

## Safety boundary

Physical DMX and fixture integration has moved to Phase 6, after the Phase 3 audio engine and Phase
4 video engine. Phase 2 and Phase 5 may evaluate and display simulated DMX state, but cannot open an
Enttec, OpenDMX, Art-Net, or sACN output.

## Verification

- TypeScript lint, production build, formatting check, and Vitest suite.
- Browser flow: create project, generate demo show, preflight, stage, and GO.
- Rust formatting, Clippy with warnings denied, and the full workspace test suite.
- Scheduler tests cover duplicate GO, staging/live independence, all next actions, and Live-mode arm
  enforcement.

## Exit criterion

Met in deterministic browser and engine tests: a complete simulated show can be performed without
timeline editing. A final manual desktop rehearsal remains part of the normal release smoke
procedure, not a Phase 2 architecture blocker.
