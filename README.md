# ZhowTime

ZhowTime is a Windows-first show-control application for synchronized audio, video, DMX, and
external control cues. Phase 0 foundations, Phase 1 project data, Phase 2 playback, the Phase 3
audio engine, the Phase 4 media-timeline/video foundation, and the first Phase 5 timeline-editor
slice are implemented.

Phase 4 currently includes multi-file audio/video import, editable event media clips, audio clip
timing/rate/fades, bounded FFmpeg video decode, frame scheduling/drop telemetry, direct pass-through
output streams, output identity safety, and a muted desktop preview. Native video decoding requires
`ffmpeg.exe` beside `zhow-engine.exe` or available on `PATH`; absence is reported explicitly and only
blocks projects that actually contain video.

For a development build, run `pnpm video:setup` once to download only the FFmpeg sidecar into the
Cargo target directory. This is an explicit setup action; ZhowTime never downloads executables while
starting or running a show.

The full product and architecture specification is in [design.md](./design.md).

## Current capabilities

- React 19 and strict TypeScript frontend running in Tauri v2.
- Separate `zhow-engine` Rust process on Windows.
- Authenticated, versioned Protocol Buffer messages over a local named pipe.
- Exact 70,560,000 ticks-per-second project timebase.
- Audio-device sample position as the master clock during armed playback, with deterministic
  fallback when audio is inactive.
- Ordered Tauri channels for engine state.
- Browser-only simulation for frontend development without native hardware.
- Project schema v2 with optional event-local Tempo Tracks/Clips, per-track Grid Policies, and
  automatic v1 migration.
- Structured JSON logging foundation.
- Unit, integration, formatting, linting, and CI configuration.
- Dense, function-first project launcher inspired by professional editing and playback workstations.
- Project creation, validation, recent-project management, pinning, search, and reopening.
- Atomic native saves with backup files plus independent autosave/recovery data.
- Asset status indexing and manual relinking.
- Checksum-verified `.zhowpkg` import/export with bounded, traversal-safe extraction.
- Shared v1 migration and v2 validation golden corpus exercised by TypeScript and Rust tests.
- Deterministic engine-owned playback state machine with auto-advance, wait-for-GO, loop, and stop.
- Idempotent operator commands with stable IDs and monotonic sequence telemetry.
- Compact horizontal event chain with independent live and staged selections.
- Phase 5 timeline slice with event-local markers, authored loop ranges, Shift multi-selection, and
  bounded undo/redo history.
- Edit, Rehearsal, and guarded Live modes with explicit simulated-output arming.
- CPAL/WASAPI output with explicit arming, plus an opt-in CPAL/ASIO low-latency build for
  multichannel interfaces. Both paths use a wait-free callback queue, matrix routing, atomic
  metering, underflow telemetry, and device-fault pause behavior.
- Symphonia media probing plus bounded decode/read-ahead and out-of-callback resampling.
- Compact audio health/meter panel; video, DMX, and command meters remain simulated.
- Physical DMX integration is intentionally scheduled after the audio and video engines.

## Prerequisites

- Node.js 22.12 or newer.
- pnpm 10.33.
- Rust 1.85 or newer using the MSVC toolchain.
- Microsoft C++ Build Tools and WebView2 for Tauri development on Windows.

`protoc` does not need to be installed globally. The Rust protocol crate uses a vendored compiler.

## Setup

```powershell
pnpm install
rustup toolchain install stable-msvc
rustup default stable-msvc
rustup component add rustfmt clippy
```

## Development

Run the browser simulation:

```powershell
pnpm dev
```

Run the desktop application and native engine:

```powershell
pnpm tauri:dev
```

The desktop command first builds `zhow-engine`, then starts Tauri. The shell launches the sibling
engine executable with a per-session authentication token.

For a local ASIO build on Windows, install the external ASIO SDK and LLVM/Clang, set
`LIBCLANG_PATH` to the LLVM `bin` directory, and run:

```powershell
pnpm rust:check:asio
pnpm tauri:dev:asio
```

`tauri:dev:asio` rebuilds the native engine with the `asio` feature before starting Tauri. The
Audio Setup panel will then enumerate ASIO drivers alongside WASAPI. ASIO drivers are exclusive;
stop transport and disarm outputs before switching profiles.

To create a local release build with ASIO enabled:

```powershell
pnpm tauri:build:asio
```

This builds both executables in release mode before running the Tauri build. Installer bundling is
still disabled; the runnable release binaries are placed under `target\release`.

## Verification

```powershell
pnpm check
pnpm rust:check
```

## Workspace map

```text
apps/zhow-engine/          isolated native playback process
crates/zhow-audio/         device output, media decode, routing, metering, soak harness
crates/zhow-domain/        project entities and domain validation
crates/zhow-observability/ structured logging initialization
crates/zhow-project/       persistence, recovery, asset scanning, packages
crates/zhow-protocol/      generated protobuf messages and bounded framing
crates/zhow-scheduler/     clocks and deterministic playback state machine
crates/zhow-test-support/  fake devices and deterministic test helpers
crates/zhow-timebase/      exact integer timeline primitives
schemas/                   canonical project and engine contracts
src/                       React frontend
src-tauri/                 Tauri shell and engine bridge
```

## Current limitations

- Native engine transport is Windows-only.
- Video, DMX, and command devices remain simulated. Physical audio opens only after explicit
  operator arming.
- The deterministic Phase 3 two-hour soak passes, but the two-hour wall-clock hardware/interface
  matrix is still required for production qualification.
- ASIO is opt-in and requires its external SDK plus LLVM/Clang; WASAPI is the default backend.
- Installer bundling is intentionally disabled until the engine sidecar packaging/signing path is
  finalized.
- Phase 0 orphan handling stops the simulated engine after ten seconds without a shell heartbeat.
  Live Mode gets a separate configurable policy in Phase 7.
- The browser development build emulates project persistence with local storage. Atomic filesystem
  saves, native file dialogs, complete asset packaging, and folder import are desktop-only.
- Advanced Phase 5 authoring remains in progress: very-large-show virtualization, ripple/slip editing,
  automation/keyframe curves, Musical Anchors, quantized beat/bar loop exits, simulated command cues,
  and compiled-plan atomic apply are not yet complete.

See [docs/phase-5-status.md](./docs/phase-5-status.md) for the current implementation and
verification record.
