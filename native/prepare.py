"""Prepare one release channel. Run from any directory."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def prepare(platform, channel, tag):
    channels = json.loads((ROOT / "channels.json").read_text())
    c = channels[channel]
    version = tag.removeprefix("v")
    if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version):
        raise ValueError("Expected vMAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH")
    dest = ROOT / platform
    if platform not in ("linux", "windows"):
        raise ValueError("Unknown platform")

    from PIL import Image, ImageDraw
    icon = Image.open(ROOT.parent / "tools/brand/originals/mira3-icon-512.png").convert("RGBA")
    if channel == "beta":
        ImageDraw.Draw(icon).ellipse((365, 365, 475, 475), fill="#ffaf35", outline="#05070c", width=12)
    def write(name, data):
        (dest / name).write_text(json.dumps(data, indent=2) + "\n")

    if platform == "windows":
        icon.save(dest / "icon.png")
        icon.save(dest / "icon.ico", sizes=[(i, i) for i in (16, 32, 48, 64, 128, 256)])
        write("tauri.conf.json", {"productName": c["name"], "identifier": c["id"], "version": version,
            "app": {"windows": []}, "plugins": {"mira": {"url": c["url"]}},
            "bundle": {"active": True, "targets": ["nsis", "msi"], "icon": ["icon.ico", "icon.png"]}})
    else:
        icon.save(dest / "icon.png")
        write("channel.json", c)
        write("electron-builder.json", {"appId": c["id"], "productName": c["name"],
            "extraMetadata": {"name": c["slug"], "version": version},
            "files": ["main.cjs", "channel.json"], "linux": {"icon": "icon.png",
            "category": "Game", "executableName": c["slug"], "target": ["AppImage", "deb"],
            "artifactName": c["slug"] + "-${version}-linux-x64.${ext}"}})


if __name__ == "__main__":
    prepare(*sys.argv[1:])
