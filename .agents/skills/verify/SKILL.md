---
name: verify
description: >-
  End-to-end verification workflow for OwnLine, NoonPing (Duplex), and Platform-Main changes.
  Use before declaring a product/API/UI change done to run deterministic build/typecheck checks,
  boot the local Mock runtime, exercise one happy path and one failure/boundary path, and collect
  concrete command/HTTP/screenshot proof.
---

# Verify Changes End-to-End

Prove the change actually works with real outputs instead of trusting code inspection alone.

## Step 1 — Deterministic Gate (Mandatory)

Run the unified repo check script from the active worktree root:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/check.ps1 -RunChecks
```

If any static red-line blocker or typecheck/build/analyze error fails, fix the root cause and re-run until green (do not bypass or edit `scripts/check.ps1`).

## Step 2 — Runtime Verification (Mock Mode Only)

Always use Mock providers locally; never point verification at live PinClode, SIP, Stripe, or remote databases.

- **OwnLine (`SITE_ID=ownline`)**:
  - Backend: `npm run ownline:api:dev` (port `3030`)
  - Frontend: `npm run ownline:web:dev` (port `5198`)
- **NoonPing (`SITE_ID=duplex`)**:
  - Backend: `npm run duplex:api:dev` (port `3060`)
  - Frontend (shared): `$env:VITE_SITE='duplex'; $env:OWNLINE_API_TARGET='http://127.0.0.1:3060'; npm run ownline:web:dev`
  - Standalone `duplex-web` (when touched): `npm run duplex:web:dev`
- **Flutter Android (`apps/ownline_app`)**:
  - Run `flutter analyze` in `apps/ownline_app`; if an emulator/device is attached and UI changed, verify the affected screen via `android` CLI / Device Hub.

## Step 3 — Exercise Happy Path + Failure Path

For every behavioral change:
1. Run through the changed user flow or API route on the live local runtime.
2. Intentionally test **at least one invalid/boundary case** (e.g., unauthorized call, wrong `site_id`, missing/invalid input, or empty state) and verify it fails safely without clearing valid sessions or leaking cross-site capabilities.
3. Capture concrete proof: exact HTTP status/JSON summary, terminal output, or browser screenshot via `browser` / `chrome-devtools`.

## Step 4 — Honest Delivery Report

Report final status using the four explicit states:
- **已验证完成**: deterministic checks green + runtime proof attached.
- **部分完成**: list verified vs unverified parts explicitly.
- **建议但未执行**: optional follow-ups not run.
- **无法完成**: exact blocker, attempted steps, and required user input.