# Volna Native — Rust prototype

This is an isolated proof of concept for a native Win32 UI. It is intentionally
separate from the production Electron application and does not start, stop, or
configure Xray yet.

## Why Win32 first

Windows 7 is a hard compatibility requirement. This prototype avoids Electron,
WebView2, and newer UI frameworks; it creates its window and controls using the
Windows API directly. Rust 1.77.2 is pinned as the initial toolchain baseline
for testing the Windows 7 target.

## Build

Run from this directory in a Visual Studio 2022 developer environment:

```powershell
cargo build --release --target x86_64-pc-windows-msvc
cargo build --release --target i686-pc-windows-msvc
```

The executable is only a UI smoke-test. It is not a replacement VPN client.
Before porting production features, verify both binaries with the repository's
PE/Windows 7 compatibility checker and on a real Windows 7 SP1 machine.

## Next stages

1. Confirm x86 and x64 binaries build and pass the PE import/subsystem check.
2. Add Rust modules for configuration, process lifecycle, proxy helper IPC,
   and update verification while keeping the existing C helper unchanged.
3. Port the UI and only then replace the Electron shell after feature parity
   and Windows 7 testing.
