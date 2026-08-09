# Phase 3 Status — Audio-First Real-Time Engine

## Result

The Phase 3 software foundation is implemented. ZhowTime can discover a Windows output device,
open it only after explicit operator arming, drive transport from rendered sample position, and
publish dense real-time health telemetry. Video, DMX, and command output remain deterministic
simulations.

Production sign-off is intentionally pending the two-hour wall-clock hardware matrix. The
deterministic two-hour reference harness passes with zero underflows, but it does not replace a
physical-device soak.

## Implemented

- `zhow-audio` crate with CPAL device enumeration and default-device output.
- Wait-free SPSC device queue; the callback performs no allocation, locking, decode, resampling, or
  logging.
- Symphonia audio probing and bounded background decode/read-ahead.
- Planar `f32` media blocks and out-of-callback linear sample-rate conversion.
- Validated matrix routing for up to 64 logical and physical channels.
- Per-channel atomic peaks, sample position, queue depth, callback load, underflows, stream errors,
  and device state.
- Audio sample position as the master transport delta while armed and playing.
- Output-fault policy that pauses playback and preserves the event playhead.
- Project v2 audio-track binding with gain, pan, output channel map, optional audio asset, and
  optional event-local Grid Policy.
- Engine protocol and Tauri DTOs for audio telemetry and project-path-aware media probing.
- Dense audio monitor with up to eight live meters, format, buffer, callback load, queue, XRUN,
  stream-error, and media-probe readouts.
- Deterministic browser telemetry for UI development without physical hardware.

## Backend policy

ASIO through CPAL is the default native Windows development and local release path. WASAPI remains
available through the explicit `pnpm tauri:dev:wasapi` compatibility build. ASIO uses the `asio`
feature on `zhow-engine` (which forwards to `zhow-audio/asio`) and requires the external ASIO SDK
and LLVM/Clang. Use `pnpm tauri:dev` for an end-to-end local build. The engine uses stable
backend-specific device IDs, falls back to an enumerated ASIO sample rate when a driver reports
zero before opening, reports the actual preferred buffer after stream creation, exposes the vendor
control panel, and rescans exclusive drivers only while stopped and disarmed. ASIO remains unclaimed
as production-validated until the driver matrix has run.

The release command `pnpm tauri:build:asio` compiles both the engine and shell in release mode with
ASIO enabled. Installer bundling remains disabled until the sidecar packaging and ASIO licensing review
is complete.

The audio UI now carries engine-owned per-track peaks into event mixer and timeline channel strips,
supports editable mono/stereo physical-output routing, and applies the project Master level in the
native render path. Profile application probes the stream, persists the successful machine-local
profile, and releases the device again until output arming or a bounded channel test requires it.

## Safety and performance boundaries

- Loading or probing a project never opens an audio device.
- The device opens only after `ARM OUTPUTS`.
- Playback pre-fills 750 ms of bounded audio queue before consumption begins.
- Disarming closes the physical stream.
- A stream failure stops audio-clock advancement, pauses transport, and raises a blocking
  diagnostic.
- Physical DMX remains excluded until Phase 6.

## Verification

- TypeScript lint, Vitest, production build, and formatting.
- Rust formatting, Clippy with warnings denied, and full workspace tests.
- Unit coverage for routing bounds, planar/interleaved integrity, resampling, sample/tick mapping,
  underflow detection, and project audio binding.
- Fast deterministic reference: 7,200 one-second renders at 48 kHz, exact two-hour project tick,
  zero underflows.

## Remaining production gate

Run a two-hour wall-clock multichannel reference on each supported production interface and buffer
profile. Record zero underflows, zero stream errors, stable device identity, callback headroom, and
successful unplug/recovery behavior. Phase 4 video work may proceed while this hardware evidence is
collected, but Phase 3 is not production-qualified until that report is attached.
