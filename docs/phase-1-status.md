# Phase 1 Status — Project Data and Launcher

Status: implementation and automated verification complete; desktop smoke test pending.

## Delivered

- Full-width, dense three-pane project launcher with compact workstation chrome.
- New-project form with frame rate, sample rate, canvas, tempo, and time-signature settings.
- Recent-project search, pinning, availability state, details, and list removal.
- Shared project v1 schema plus TypeScript and Rust domain validation.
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
