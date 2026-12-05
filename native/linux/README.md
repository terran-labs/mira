# Mira for Linux

Use x64 Ubuntu, Node 24 and Python 3.10 or newer. Run these commands in this directory.

```sh
python3 -m pip install Pillow
python3 ../prepare.py linux prod v26.12.425
npm ci
npx electron-builder --linux --x64 --publish never
```

Use `beta` for Mira Beta. Packages appear in `dist/`. Each channel has its own executable, application data and desktop entry. F11 toggles fullscreen. WebGPU depends on the installed Vulkan driver. The disconnected page offers a retry link.

Updates currently require downloading a new package. Before enabling AppImage updates, configure a separate release feed per channel and integrity verification. Distribute Debian updates through a signed package repository if one becomes available.
