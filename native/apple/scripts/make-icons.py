"""Build platform icon catalogs from Mira's vector mark using macOS sips."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

source, destination, channel, platform = sys.argv[1:]
root = Path(destination)
info = {"version": 1, "author": "xcode"}


def catalog(path, **contents):
    path.mkdir(parents=True, exist_ok=True)
    (path / "Contents.json").write_text(json.dumps({"info": info, **contents}, indent=2))


def raster(path, size, layer="all"):
    art = ET.parse(source).getroot()
    art.set("width", str(size))
    art.set("height", str(size))
    if channel == "beta":
        for element in art.iter():
            if element.get("fill") == "#7fb0ff":
                element.set("fill", "#c799ff")
            if element.get("stop-color") == "#0d2148":
                element.set("stop-color", "#362149")
    for element in list(art):
        is_mark = element.tag.endswith("path")
        if layer == "front" and element.tag.endswith("rect") or layer == "back" and is_mark:
            art.remove(element)
    ET.register_namespace("", "http://www.w3.org/2000/svg")
    with tempfile.TemporaryDirectory() as work:
        svg = Path(work) / "mark.svg"
        ET.ElementTree(art).write(svg, encoding="utf-8")
        def convert(input_file, output_file, image_format):
            subprocess.run(["sips", "-s", "format", image_format, str(input_file),
                            "--out", str(output_file)], check=True, stdout=subprocess.DEVNULL)

        if layer == "front":
            convert(svg, path, "png")
        else:
            # The opaque App Store icon must also omit the alpha channel.
            opaque = Path(work) / "opaque.jpg"
            subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "best",
                            str(svg), "--out", str(opaque)], check=True, stdout=subprocess.DEVNULL)
            convert(opaque, path, "png")


catalog(root)
if platform.startswith("xr"):
    stack = root / "AppIcon.solidimagestack"
    layers = ["Front", "Back"]
    catalog(stack, layers=[{"filename": name + ".solidimagestacklayer"} for name in layers])
    for name in layers:
        directory = stack / (name + ".solidimagestacklayer")
        catalog(directory)
        image = directory / "Content.imageset"
        catalog(image, images=[{"filename": "Mark.png", "idiom": "vision", "scale": "2x"}])
        raster(image / "Mark.png", 1024, name.lower())
else:
    icons = root / "AppIcon.appiconset"
    icons.mkdir(parents=True, exist_ok=True)
    images = []
    if platform == "macosx":
        for size in [16, 32, 128, 256, 512]:
            for scale in [1, 2]:
                filename = f"Mark-{size * scale}.png"
                images.append({"idiom": "mac", "size": f"{size}x{size}", "scale": f"{scale}x",
                               "filename": filename})
                if not any(entry["filename"] == filename for entry in images[:-1]):
                    raster(icons / filename, size * scale)
    else:
        images.append({"idiom": "universal", "size": "1024x1024", "filename": "Mark.png"})
        raster(icons / "Mark.png", 1024)
    catalog(icons, images=images)
