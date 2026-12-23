# Volna Native — Rust prototype

The Rust branch is an isolated migration track. The production Electron client
is unchanged and remains the reference implementation until feature parity and
real Windows 7 tests are complete.

## Architecture in this stage

- Native window: Win32 API, no Chromium or WebView2 dependency.
- settings: validated settings model and backup-aware JSON persistence.
- port: TCP + UDP port selection with loopback/LAN binding support.
- helper: line-based IPC compatible with the existing volna-helper.exe
  (proxy save/restore, process tracking, graceful process interruption).
- xray: starts Xray with JSON sent over stdin, waits for its readiness and
  stops it through the helper before falling back to forced termination.
- engine: coordinates Xray and system proxy activation/deactivation.

The modules are not yet wired into the window's controls. The current native
window is still a UI smoke-test; this branch is not a usable replacement VPN.

## Build and tests

From this directory in a Visual Studio developer environment:

    cargo test --lib
    cargo build --release --target x86_64-pc-windows-msvc
    cargo build --release --target i686-pc-windows-msvc

GitHub Actions runs unit tests, builds both architectures, and runs the
repository PE import/subsystem compatibility check. That check is necessary
but not sufficient: Windows 7 SP1 x86/x64 manual testing is still required.

## Migration order

1. Validate both Rust builds and Windows 7 binary compatibility.
2. Port the Xray config builder and profile parsing, preserving existing
   subscription formats and settings.
3. Wire the native UI to the Rust engine and helper.
4. Port tray, startup, elevation, TUN, and updater behavior.
5. Compare behavior and resource use against Electron before considering
   replacement. Keep the existing client available until acceptance tests pass.
