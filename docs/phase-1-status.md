# Phase 1 Status — Project Data and Launcher

Status: implementation and automated verification complete; desktop smoke test pending.

## Delivered

- Full-width, dense three-pane project launcher with compact workstation chrome.
- New-project form with frame rate, sample rate, and canvas settings. Tempo is intentionally created
  later inside an event.
- Recent-project search, pinning, availability state, details, and list removal.
- Shared project v2 schema plus TypeScript and Rust domain validation.
- Event-local Tempo Track/Tempo Clip persistence, multiple tempo regions, explicit free-time gaps,
  and per-track Grid Policies.
- Automatic project-v1 migration that removes the project tempo map, creates deterministic
  event-local tempo IDs, preserves absolute timing, and writes v2 on the next save.
- Exact tick and asset byte-length serialization as decimal strings.
- Native atomic project writes, previous-save backups, autosaves, recovery listing, recovery discard,
  and save-after-recovery.
- Browser persistence adapter for UI development and automated tests.
- Asset readiness scanning and manual relinking.
- Native `.zhowpkg` export/import with SHA-256 checksums, file-count limits, compressed and expanded
  size limits, duplicate-entry rejection, symlink rejection, and path-safe extraction.
- Browser package validation for small development fixtures.
- Shared valid and invalid schema golden corpus.

## Verification performed

On 2026-07-29:

- `pnpm lint`
- `pnpm test`
- `pnpm build`
- `pnpm format:check`
- `pnpm rust:check`
- `git diff --check`

The TypeScript suite covers project validation, golden files, browser repository create/open/recent
and recovery behavior, package checksum round-trips, and the launcher create-project flow.

A 1920×1080 browser smoke test also covered launcher selection, project opening, the two-pane asset
workspace, and browser console diagnostics. No warnings, errors, overflow, or clipped controls were
observed.

The Rust gate compiled the complete workspace and Tauri shell, passed Clippy with warnings denied,
and passed all 12 Rust unit tests plus doc tests.

## Environment note

Rust 1.97.1, rustfmt, and Clippy are installed in `%USERPROFILE%\.cargo\bin`. The user-level `PATH`
already contains this directory, but terminals launched before Rust was installed must be restarted.
For the current PowerShell session, refresh it with:

```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
pnpm rust:check
```

The remaining acceptance activity is a desktop smoke test covering native
create/save/reopen/package/import/recovery behavior.
