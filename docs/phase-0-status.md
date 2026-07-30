# Phase 0 implementation status

Last updated: 2026-07-29

## Delivered

- [x] pnpm, Vite, React 19, strict TypeScript, Tailwind CSS, and Tauri v2 workspace.
- [x] Cargo workspace with isolated domain, timebase, protocol, scheduler, observability, project,
      and test-support crates.
- [x] Exact 70,560,000 ticks-per-second timebase with supported frame/sample-rate tests.
- [x] Initial project v1 JSON Schema and matching Rust domain foundation (now retained as the
      migration source for project v2).
- [x] Versioned Protocol Buffer engine contract with bounded framing.
- [x] Vendored `protoc` build configuration.
- [x] Separate Windows `zhow-engine` process.
- [x] Per-launch authentication token and local named-pipe transport.
- [x] Shell heartbeat and ten-second Phase 0 orphan shutdown.
- [x] Fixed-step simulated engine clock and simulated audio/video/DMX devices.
- [x] Ordered Tauri channel bridge and frontend reconnect subscription.
- [x] Browser simulation for frontend-only development.
- [x] Structured JSON logging initialization.
- [x] Frontend lint, tests, production build, and formatting gate.
- [x] Windows Rust and cross-platform frontend CI jobs.
- [x] Architecture decision records and developer setup documentation.

## Verified locally

| Check                           | Result                          |
| ------------------------------- | ------------------------------- |
| ESLint with typed rules         | Pass                            |
| Vitest                          | Pass, 2 tests                   |
| Strict TypeScript build         | Pass                            |
| Vite production build           | Pass                            |
| Prettier                        | Pass                            |
| Browser visual smoke test       | Pass                            |
| Browser console errors/warnings | None                            |
| Rust format, Clippy, and tests  | Pending local Rust installation |

## Remaining Phase 0 gate

Rust is not installed on the current development machine. Complete native verification with:

```powershell
rustup toolchain install 1.85-x86_64-pc-windows-msvc
rustup default 1.85-x86_64-pc-windows-msvc
rustup component add rustfmt clippy
pnpm rust:check
pnpm tauri:dev
```

The native exit criterion is met when:

1. The Cargo workspace formats, lints, compiles, and tests successfully.
2. The Tauri dashboard displays snapshots from `zhow-engine`, not the browser fallback.
3. Reloading the WebView preserves the engine session ID and advances the clock.
4. Closing the shell causes the Phase 0 engine to exit after the configured orphan timeout.
5. `Cargo.lock` is generated and committed.
