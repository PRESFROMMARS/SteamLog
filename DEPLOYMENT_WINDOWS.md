# SteamLog · Windows 10/11 x64 portable deployment

Current menu: **47 products, 8 categories, RMB / CNY prices**. All displayed times, business dates, hourly groups, closeout summaries and CSV timestamps use Asia/Taipei (UTC+08:00). No exchange-rate conversion is performed.

## Develop on this Mac

From the project root:

```sh
./scripts/npm-local.sh run dev
```

This is `npm run dev` with the project-local Node runtime and cache/home/temp redirects. Main-process edits require a restart. Use `./scripts/npm-local.sh run typecheck`, `./scripts/npm-local.sh test`, and `./scripts/npm-local.sh run test:runtime` to verify. The runtime test intentionally crashes an isolated renderer and uses only `.cache/phase4-runtime/` data.

## Build the Windows folder and ZIP on Mac or Windows

```sh
./scripts/npm-local.sh run pack:win-dir
```

Equivalent npm script: `npm run pack:win-dir`. On Windows use `./scripts/npm-local.ps1 run pack:win-dir`. All npm scripts route through `scripts/local.cjs`, which sets project-local Electron, builder, npm, node-gyp, HOME and temporary directories before running tools. Use the platform wrapper for dependency installation as well.

The pipeline builds React/Vite and Electron TypeScript in the workspace, then stages production dependencies in a temporary `.cache/win-package-*` folder. It installs the Windows x64 Node-API binary bundled with better-sqlite3 and uses the Electron ZIP from the project cache when available. A cold cache requires access to the pinned npm packages and Windows Electron download. The checked dependency versions are Electron 45.4.1, better-sqlite3 13.2.0 and electron-builder 26.0.12.

SteamLog 0.1.16 generates these files in `release/`:

- `SteamLog-0.1.16-win-x64/` is the portable app folder.
- `SteamLog-0.1.16-win-x64.zip` is the complete folder for transfer, with Chinese instructions and no shop ledger.
- `SteamLog-0.1.16-win-x64.zip.sha256` contains the ZIP checksum.

The package step checks the Windows AMD64 executable and SQLite addon, compares the packaged application version, ledger schema and build files, tests the ZIP, and verifies that it contains the same `app.asar` as the portable folder. A rebuild replaces the current version's build output only after verification. It refuses to overwrite a folder that contains runtime `data/`.

### One-step clean build directly on Windows

Copy source and lockfile, excluding `node_modules`, `.cache`, `.dev-data`, `dist`, `dist-electron`, and `release`. Extract an official Windows x64 **Node 22** ZIP into project-local `.cache/node/` so it contains `node.exe` and `npm.cmd`. No Node installer, admin rights or global tools are needed. Then run at the project root:

```powershell
.\scripts\build-windows.ps1
```

This runs contained `npm ci --ignore-scripts`, downloads the local Electron development binary, then packages the Windows folder with the same staged native prebuilt. For Windows development after this setup, run `npm-local.ps1 run rebuild` to verify that Electron can load the bundled SQLite module, then `npm-local.ps1 run dev`. Install dependencies on the target platform.

## Copy to the shop PC

Transfer `SteamLog-0.1.16-win-x64.zip` with its `.sha256` file. On Windows, compare the hash printed by `Get-FileHash .\SteamLog-0.1.16-win-x64.zip -Algorithm SHA256` with the value in the `.sha256` file. On Mac, run `shasum -a 256 -c SteamLog-0.1.16-win-x64.zip.sha256` from the folder that contains both files.

Extract the entire ZIP to a writable local folder on 64-bit Windows 10 or 11, then double-click `SteamLog.exe` inside the extracted folder. Node and npm are only needed to build from source. If upgrading, close the old app, save a separate copy of its entire `data/` folder, and copy `data/` beside the new `SteamLog.exe` before opening it. On a new installation, first launch creates:

```text
SteamLog-0.1.16-win-x64/
  SteamLog.exe
  resources/                         # required application files
    win-raw-scanner/RawScannerListener.cs
  data/
    db/ledger.db                     # WAL and SHM companions while running
    backups/                         # internal online snapshots
    exports/                         # CSV and counter-sheet PDFs
    bin/RawScannerListener.exe        # compiled locally on first launch
    logs/error.log                   # bounded local error log + .1 rotation
    userData/, sessionData/, temp/, crashDumps/
```

Keep all portable app files together. Use a completed `.db` snapshot when copying a ledger while the app is running. With the app closed, move or back up the complete `data/` folder. Development uses `.dev-data/db/ledger.db`. Legacy `steamlog.sqlite3` files are moved to `db/ledger.db` on startup with interrupted-migration recovery.

Only the explicitly configured, existing USB mirror folder may receive writes outside this project, per the approved Phase 3 exception. Missing/unmounted/changed-identity mirrors show a warning and leave internal snapshots intact. No external fallback folders are created. OS-managed security/process records are outside application control.

A pending mirror attempt is recorded locally before the copy starts. After a failed copy, reconnect the configured drive and choose **立即备份**. A same-day restart checks the configured directory and retains unconfirmed-copy warnings. New mirror copies are flushed and read back. The copy is published only if its SHA-256 matches the local snapshot and the configured folder is still accessible on the same device.

## Connect and calibrate the two scanners

1. Configure both scanners as **USB HID US-English keyboard**, Enter or Tab suffix, inter-character delay **≤35 ms**. Printable US-English barcode characters such as `/`, `.`, and `+` are supported. A partial scan idle for over 300 ms expires. Do not use an unusually slow scanner configuration.
2. Open **备份与设置 → 扫码枪设置**. Windows compiles the bundled C# source with Framework 4.x `csc.exe` into `data/bin/`. Look for the Windows Raw Input ready indicator before binding the guns.
3. Click **绑定 1 号枪**, scan any code with gun 1; repeat for gun 2. Each calibration scan is consumed without recording a sale. Bindings use full device paths, including interface/serial identity, rather than transient handles or VID/PID alone. Recalibrate after a port/device change if needed. **Swap Channels** exchanges both bindings atomically.
4. Bind each scanner once before service. An unbound device cannot write to the ledger. Changing a binding clears that channel’s pending quantity/mode and starts a fresh 60-second undo history for the newly assigned device.
5. With focus on the dashboard, scan B001 once and verify **one** row. Repeat with the app unfocused. Arm gun 1 with MUL-05, then fire B001 on gun 1 and S001 on gun 2 together: verify **5 × B001 / SCANNER_1** and **1 × S001 / SCANNER_2** with no mixed token or duplicate row. Test Enter and Tab suffixes, unplug/replug, swap, restart, and unknown SKU handling. Undo these acceptance rows afterward.

Raw Input owns physical scanner input while connected; the renderer treats a recognized foreground keyboard copy as a check on delivery and suppresses trailing characters and Enter/Tab activation. Check the ledger before rescanning any unconfirmed or possible duplicate code. HID scanners still type into the OS's focused text field/other application: background capture does not suppress system-wide keyboard input. Avoid placing an editable business form in focus while clerks scan. Slow manual typing in form inputs is excluded from global capture.

The helper has independent buffers/Shift state per hDevice, a heartbeat every 250–300 ms, a watchdog for about one second of silence after startup, and bounded reconnect backoff, and exits if its parent dies. A disconnected helper switches to visible standard keyboard fallback; **background capture and physical dual-device isolation are unavailable in fallback**. Mac always uses standard HID keyboard mode. Unplugging a device resets its unconsumed quantity and mode. A listener disconnect resets both guns. Confirm or dismiss any outstanding refund separately. Detected-device diagnostics and saved bindings persist in local SQLite settings.

## Recovery and shop acceptance

On first opening an older ledger, SteamLog 0.1.16 saves and verifies a `pre-upgrade-safety` snapshot in `data/backups/` before upgrading to ledger schema v12. For a rollback trial, close SteamLog, copy that snapshot as `data/db/ledger.db` into a fresh copy of the previous portable version, and open that copy. Keep the current deployment's entire `data/` folder to preserve transactions and inventory entered after the upgrade.

To recover from a USB snapshot on a replacement PC, place the chosen complete `.db` snapshot with its original filename under `data/backups/` inside the freshly extracted app folder. Launch SteamLog and confirm the startup recovery prompt for the verified snapshot. An unreadable live ledger and its sidecars are preserved under `data/recovery-quarantine/` if you approve recovery.

F11 or the telemetry fullscreen button toggles edge-to-edge operation. A second launch restores/focuses the existing window. Renderer crashes/unresponsiveness trigger a reload with capped backoff while Main retains SQLite and scanner FSM state. Main JS exception/rejection handlers append to local `data/logs/error.log`; a main-process/native/OS failure still requires relaunch and SQLite/startup-backup recovery. Shutdown stops the helper, drains accepted scans and completes the online backup before closing SQLite.

Windows PE/AMD64 headers, application version, ledger schema and ZIP contents are checked by the packaging script. The remaining shop-PC checks are Windows launch, C# helper compilation, two physical scanners, print quality, USB mirror removal and sustained scan volume on the target i5-4590T / 4 GB machine.

References: [Microsoft Raw Input](https://learn.microsoft.com/en-us/windows/win32/inputdev/using-raw-input), [electron-builder cross-platform native dependencies](https://www.electron.build/v26/docs/features/multi-platform-build/), [official Node releases](https://nodejs.org/dist/latest-v22.x/).
