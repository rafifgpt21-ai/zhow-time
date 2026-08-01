# Phase 5 Status — Timeline Editor and Loop Logic

## Result

The first Phase 5 vertical slice is implemented. An operator can author event-local markers and a
bounded loop range, select multiple clips with Shift, and undo or redo the recent editing history.
The native scheduler loads enabled loop ranges and wraps deterministically at the authored boundary.

This is not the complete Phase 5 exit slice yet. Musical quantization is modeled and validated, but
only immediate loop exits are currently executed by the scheduler.

## Implemented

- Event-local markers with stable IDs, names, colors, and event-bounded ticks.
- Event-local loop ranges with enabled-by-default state and immediate/beat/bar exit policy data.
- Shared TypeScript, JSON Schema, and Rust-domain validation for marker and loop bounds.
- Timeline controls to add a marker at the playhead and set/clear a loop from cue IN/OUT or the
  event bounds.
- Ruler overlays for markers and the active loop range.
- Shift-click additive clip selection across timeline tracks.
- Bounded 50-step undo/redo history for timeline project edits, including keyboard shortcuts.
- Deterministic scheduler loop wrapping at the authored loop end, with a regression test.

## Remaining

- Virtualized or canvas rendering for very large shows.
- Ripple and slip editing, multi-clip batch operations, and richer selection tooling.
- Audio automation/keyframe curves and simulated command-cue lanes.
- Musical Anchor rebasing and execution of beat/bar-quantized loop exits.
- Compiled plan validation with atomic safe apply.

## Verification

- `pnpm check` — lint, 30 Vitest tests, TypeScript/Vite production build, and Prettier check.
- `cargo test --workspace` — all workspace tests passed, including the authored-loop scheduler test.
- `cargo check --workspace` — passed.
- `cargo fmt --all -- --check` — passed.
- `git diff --check` — passed.
