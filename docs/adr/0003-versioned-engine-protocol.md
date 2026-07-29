# ADR-0003: Versioned Protocol Buffer engine contract

- Status: Accepted
- Date: 2026-07-29

## Context

The shell and playback engine are different executables and may temporarily have different versions
during development, upgrade, or recovery. Messages need bounded framing and explicit compatibility.

## Decision

Use length-prefixed Protocol Buffer messages over a Windows named pipe. Authenticate each Phase 0
engine with a per-launch token and negotiate a protocol version during `Hello`.

## Consequences

- Field numbers are never reused.
- Additive optional fields are the normal compatible evolution path.
- Message frames have a one-megabyte hard limit.
- A vendored `protoc` keeps builds independent of a global compiler installation.
- Unix domain sockets can use the same messages when other desktop platforms are added.
