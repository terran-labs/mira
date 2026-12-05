# Mira for Windows

On Windows x64, install Rust stable with the MSVC toolchain, Visual Studio C++ Build Tools, the Windows SDK, Node 24 and Python 3.10 or newer. Run these commands in this directory.

```sh
python -m pip install Pillow
python ../prepare.py windows prod v26.12.425
npx --yes --package @tauri-apps/cli@2.13.0 tauri build
```

Use `beta` to build the separate Mira Beta installation. Find NSIS and MSI installers under `target/release/bundle`. The system WebView2 runtime manages graphics acceleration and adapter selection. Installer size and WebGPU availability require measurement on Windows.

Packages are unsigned. Future Authenticode signing can use protected CI secrets such as WINDOWS_CERTIFICATE and WINDOWS_CERTIFICATE_PASSWORD. For updates, add the Tauri updater plugin, channel-specific HTTPS feeds and a pinned public verification key before enabling signed update artifacts. Keep the updater private key separate from Authenticode credentials.
