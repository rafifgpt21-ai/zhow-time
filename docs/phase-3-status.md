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

WASAPI through CPAL is the default Windows path. ASIO is available only through the
`zhow-audio/asio` Cargo feature because it requires the external ASIO SDK and LLVM/Clang. ASIO is
not claimed as validated until the production driver matrix has run.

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
