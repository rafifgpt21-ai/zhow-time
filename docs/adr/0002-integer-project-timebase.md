# ADR-0002: Integer project timebase

- Status: Accepted
- Date: 2026-07-29

## Context

Floating-point seconds accumulate rounding errors and cannot exactly identify both audio sample and
fractional video frame boundaries.

## Decision

Use signed 64-bit ticks at 70,560,000 ticks per second. Persist tick values as decimal strings so
JavaScript does not lose integer precision.

This rate exactly represents the initial audio sample rates of 44.1, 48, and 96 kHz and video rates
of 24, 25, 29.97, 30, 50, 59.94, and 60 fps.

## Consequences

- Conversion and range operations use checked integer arithmetic.
- Display timecode is derived data.
- TypeScript converts boundary strings to `bigint`.
- Runtime adapters map the project timebase to the selected audio sample clock.
