"""Build the shared Omega geometry and four variant assets.

Run with Blender background and factory startup, passing the path to gltfpack
1.3 after Blender's -- separator. Use --output-dir to stage assets elsewhere.
"""

import argparse
import importlib
import json
from math import isclose, isfinite
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile

import bpy


BUILDS = ("standard", "behemoth", "tracks", "leviathan")
BASE_PARTS = {"sculptcabin": {"cabin", "dash", "steering"}, "sculptlamps": {"rear"}}
VARIANT_PARTS = {"sculptexterior": {"body", "rear"}, "sculptcabin": {"tub"}}
ROLES = set(
    "paint accent gloss matte silver glass head amber fog tail cabin seat tyre "
    "wheel trimlight bronze screen mirror ruby tailguide".split()
)
NODE = re.compile(r"(body|rear|cabin|tub|dash|steering)__([a-z]+)__(?!_)[a-zA-Z0-9_]+")
ANCHOR = re.compile(r"anchor__([a-zA-Z][a-zA-Z0-9_]*)")
SIDES = ("Left", "Right")
REAR_SHIFT_MARKERS = {
    "towHitchLocal", "cameraRearBodyBound", "rearGlassFoot", "rearGlassHeader",
    "tailLampLeft", "tailLampRight",
}
REQUIRED_ANCHORS = REAR_SHIFT_MARKERS | {
    "ridePosition", "weaponMuzzle", "noseLocal", "noseBumperSurface", "cameraFrontBodyBound",
    "cameraRoofReference", "cameraCabinFrontReference", "cameraCabinRearReference",
    "cockpitWaterCentre", "cockpitWaterMin", "cockpitWaterMax", "cockpitWaterRadius",
    "rearGlassTrack",
} | {f"{lamp}{side}" for lamp in ("headLamp", "headLens", "fogLamp") for side in SIDES}
SCREEN = "dash__screen__driver"
LIMIT = 250 * 1024
TOTAL_LIMIT = round(1.2 * 1024 * 1024)
MESHOPT = "EXT_meshopt_compression"
QUANTIZED = "KHR_mesh_quantization"


def validate_variant_anchors(build_id, anchors):
    missing = REQUIRED_ANCHORS - anchors.keys()
    axles = ("Front", "Rear", "Third") if build_id == "leviathan" else ("Front", "Rear")
    expected_hubs = {f"hub{axle}{side}" for axle in axles for side in SIDES}
    hubs = {name for name in anchors if name.startswith("hub")}
    problems = []
    if missing:
        problems.append(f"missing required markers: {', '.join(sorted(missing))}")
    if expected_hubs - hubs:
        problems.append(f"missing wheel hubs: {', '.join(sorted(expected_hubs - hubs))}")
    if hubs - expected_hubs:
        problems.append(f"unexpected wheel hubs: {', '.join(sorted(hubs - expected_hubs))}")
    if problems:
        raise ValueError(f"{build_id} anchor export: " + "; ".join(problems))


def validate_rear_anchor_shift(anchors):
    standard = anchors["standard"]
    for build_id, points in anchors.items():
        expected = 1.30 if build_id == "leviathan" else 0.0
        for name in sorted(REAR_SHIFT_MARKERS):
            actual = points[name][2] - standard[name][2]
            if not isclose(actual, expected, rel_tol=0, abs_tol=1e-5):
                raise ValueError(
                    f"{build_id} anchor export: {name} has Z shift {actual:.6f} m "
                    f"from Standard, expected {expected:.2f} m"
                )


def sculpt(build_id, parts, raw_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    anchors, names, previous, selected = {}, set(), set(), []
    for module, wanted in parts.items():
        importlib.import_module(module).build(build_id)
        bpy.context.view_layer.update()
        objects = set(bpy.context.scene.objects)
        groups = set()
        for obj in sorted(objects - previous, key=lambda item: item.name):
            if obj.type == "EMPTY":
                marker = ANCHOR.fullmatch(obj.name)
                if marker:
                    x, y, z = obj.matrix_world.translation
                    if not all(isfinite(value) for value in (x, y, z)):
                        raise ValueError(f"{build_id}: non-finite anchor {obj.name}")
                    anchors[marker[1]] = [x, z, -y]
                elif obj.name.startswith("anchor__"):
                    raise ValueError(f"{build_id}: invalid or duplicated anchor {obj.name}")
                continue
            if obj.type != "MESH":
                raise ValueError(f"{build_id}: unexpected {obj.type} object {obj.name}")
            tag = NODE.fullmatch(obj.name)
            if not tag or tag[2] not in ROLES:
                raise ValueError(f"{build_id}: invalid or duplicated mesh name {obj.name}")
            if tag[1] in wanted:
                selected.append(obj)
                names.add(obj.name)
                groups.add(tag[1])
        if groups != wanted:
            raise ValueError(f"{build_id}: {module} is missing groups {sorted(wanted - groups)}")
        previous = objects
    if "sculptlamps" in parts and SCREEN not in names:
        raise ValueError(f"{build_id}: missing driver screen")
    if "sculptexterior" in parts:
        # Every variant provides its own full, final-frame markers.
        validate_variant_anchors(build_id, anchors)

    bpy.ops.object.select_all(action="DESELECT")
    for obj in selected:
        obj.select_set(True)

    result = bpy.ops.export_scene.gltf(
        filepath=str(raw_path),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_normals=True,
        export_texcoords=True,
        export_materials="NONE",
        export_animations=False,
    )
    if "FINISHED" not in result:
        raise RuntimeError(f"{build_id}: Blender glTF export failed")
    return anchors, names


def glb_document(path):
    data = path.read_bytes()
    if len(data) < 20:
        raise ValueError(f"{path.name}: truncated GLB")
    magic, version, length, json_length, chunk = struct.unpack_from("<4sIII4s", data)
    if (magic, version, length, chunk) != (b"glTF", 2, len(data), b"JSON"):
        raise ValueError(f"{path.name}: invalid GLB header")
    return json.loads(data[20:20 + json_length])


def validate(path, expected_names):
    document = glb_document(path)
    required = set(document.get("extensionsRequired", []))
    if not {MESHOPT, QUANTIZED} <= required:
        raise ValueError(f"{path.name}: asset must require meshopt and quantized attributes")
    if any(document.get(key) for key in ("images", "textures", "animations", "skins")):
        raise ValueError(f"{path.name}: asset must contain only static geometry")
    if any(buffer.get("uri") for buffer in document["buffers"]):
        raise ValueError(f"{path.name}: asset has an external buffer")

    nodes = document["nodes"]
    seen, triangles = set(), 0

    def visit(index, named=None):
        nonlocal triangles
        node = nodes[index]
        name = node.get("name")
        if name in expected_names:
            named = name
        if "mesh" in node:
            if named is None:
                raise ValueError(f"{path.name}: unnamed mesh at node {name or index}")
            seen.add(named)
            for primitive in document["meshes"][node["mesh"]]["primitives"]:
                attrs = primitive["attributes"]
                if named == SCREEN and "TEXCOORD_0" not in attrs:
                    raise ValueError(f"{path.name}: driver screen is missing UV0")
                if primitive.get("mode", 4) != 4 or "NORMAL" not in attrs:
                    raise ValueError(f"{path.name}: {named} must have triangle geometry and normals")
                accessors = document["accessors"]
                position = accessors[attrs["POSITION"]]
                if position["componentType"] == 5126:
                    raise ValueError(f"{path.name}: {named} has unquantized positions")
                for accessor in [*attrs.values(), primitive["indices"]]:
                    view = document["bufferViews"][accessors[accessor]["bufferView"]]
                    if MESHOPT not in view.get("extensions", {}):
                        raise ValueError(f"{path.name}: {named} has an uncompressed buffer view")
                triangles += accessors[primitive["indices"]]["count"] // 3
        for child in node.get("children", []):
            visit(child, named)

    for root in document["scenes"][document.get("scene", 0)]["nodes"]:
        visit(root)
    if seen != expected_names:
        raise ValueError(f"{path.name}: lost named meshes {sorted(expected_names - seen)}")
    size = path.stat().st_size
    if size > LIMIT:
        raise ValueError(f"{path.name}: {size} B exceeds the {LIMIT} B limit")
    print(f"{path.name}: {triangles} exported triangles, {size} B", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gltfpack", default="gltfpack")
    parser.add_argument("--output-dir", type=Path, default=Path(__file__).resolve().parent.parent / "meshes")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    packer = shutil.which(args.gltfpack)
    if not packer:
        parser.error("provide an installed gltfpack via --gltfpack")
    sys.path.insert(0, str(Path(__file__).resolve().parent))

    with tempfile.TemporaryDirectory(prefix="omega-export-") as tmp:
        staging = Path(tmp)
        raw = staging / "unpacked.glb"
        anchors, assets = {}, []
        exports = [("base", "standard", BASE_PARTS)]
        exports.extend((build, build, VARIANT_PARTS) for build in BUILDS)
        base_anchors = {}
        for asset_id, build_id, parts in exports:
            markers, names = sculpt(build_id, parts, raw)
            if asset_id == "base":
                base_anchors = markers
            else:
                anchors[build_id] = {**base_anchors, **markers}
            packed = staging / f"omega-{asset_id}.glb"
            # Preserve the UVs on the driver screen without introducing a material or texture.
            subprocess.run([packer, "-i", str(raw), "-o", str(packed),
                            "-ce", "ext", "-kn", "-kv", "-vtf"], check=True, timeout=60)
            validate(packed, names)
            assets.append(packed)

        total = sum(asset.stat().st_size for asset in assets)
        if total > TOTAL_LIMIT:
            raise ValueError(f"Omega assets total {total} B, over the {TOTAL_LIMIT} B fleet limit")
        validate_rear_anchor_shift(anchors)
        anchor_file = staging / "anchors.json"
        anchor_file.write_text(json.dumps({
            "schemaVersion": 1,
            "axes": "x right, y up, z back",
            "builds": anchors,
        }, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        args.output_dir.mkdir(parents=True, exist_ok=True)
        for asset in [*assets, anchor_file]:
            shutil.copyfile(asset, args.output_dir / asset.name)


if __name__ == "__main__":
    main()
