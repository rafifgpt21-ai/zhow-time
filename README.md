# ZhowTime

ZhowTime is a Windows-first show-control application for synchronized audio, video, DMX, and
external control cues. The project is currently in Phase 0: architecture and deterministic engine
foundations.

The full product and architecture specification is in [design.md](./design.md).

## Phase 0 capabilities

- React 19 and strict TypeScript frontend running in Tauri v2.
- Separate `zhow-engine` Rust process on Windows.
- Authenticated, versioned Protocol Buffer messages over a local named pipe.
- Exact 70,560,000 ticks-per-second project timebase.
- Deterministic fixed-step clock and simulated audio, video, and DMX devices.
- Ordered Tauri channels for engine state.
- Browser-only simulation for frontend development without native hardware.
- Project v1 JSON Schema and Rust domain validation foundation.
- Structured JSON logging foundation.
- Unit, integration, formatting, linting, and CI configuration.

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

## Verification

```powershell
pnpm check
pnpm rust:check
```

## Workspace map

```text
apps/zhow-engine/          isolated native playback process
crates/zhow-domain/        project entities and domain validation
crates/zhow-observability/ structured logging initialization
crates/zhow-project/       project parsing/serialization foundation
crates/zhow-protocol/      generated protobuf messages and bounded framing
crates/zhow-scheduler/     clock abstractions
crates/zhow-test-support/  fake devices and deterministic test helpers
crates/zhow-timebase/      exact integer timeline primitives
schemas/                   canonical project and engine contracts
src/                       React frontend
src-tauri/                 Tauri shell and engine bridge
```

## Current limitations

- Native engine transport is Windows-only in Phase 0.
- The clock and devices are simulated; no stage hardware is opened.
- Installer bundling is intentionally disabled until the engine sidecar packaging/signing path is
  finalized.
- Phase 0 orphan handling stops the simulated engine after ten seconds without a shell heartbeat.
  Live Mode gets a separate configurable policy in Phase 6.
