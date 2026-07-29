# ADR-0001: Separate native playback engine

- Status: Accepted
- Date: 2026-07-29

## Context

Stage output must continue when the React interface or WebView reloads. Keeping playback callbacks
inside the UI lifecycle would make interface failures stage failures.

## Decision

Run the authoritative clock, scheduler, and future device adapters in a separate `zhow-engine`
process. The Tauri shell supervises and authenticates a local connection. The React frontend only
receives ordered snapshots through Tauri channels.

## Consequences

- WebView reload and React remount do not reset the engine clock.
- Engine deployment, process lifecycle, protocol compatibility, and recovery need explicit tests.
- Stage video windows will eventually belong to the engine process.
- Phase 0 uses an edit-safe orphan timeout; Live Mode requires a separate continuation policy.
