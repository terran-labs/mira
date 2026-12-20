"""Build the four geometry-only Omega assets.

Run with Blender background and factory startup, passing --output-dir and the
path to gltfpack 1.3 after Blender's -- separator.
Use --manifest only when installing validated assets into the game's public tree.
"""

import argparse
import hashlib
import importlib
import json
from math import isfinite
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile

import bpy


BUILDS = ("standard", "behemoth", "tracks", "leviathan")
MODULES = ("sculptexterior", "sculptcabin", "sculptlamps")
GROUPS = {"body", "rear", "cabin", "tub", "dash", "steering"}
ROLES = set(
    "paint accent gloss matte silver glass head amber fog tail cabin seat tyre "
    "wheel trimlight bronze screen mirror ruby tailblade".split()
)
NODE = re.compile(r"(body|rear|cabin|tub|dash|steering)__([a-z]+)__(?!_)[a-zA-Z0-9_]+")
ANCHOR = re.compile(r"anchor__([a-zA-Z][a-zA-Z0-9_]*)")
SCREEN = "dash__screen__driver"
LIMIT = 250 * 1024
MESHOPT = "EXT_meshopt_compression"
QUANTIZED = "KHR_mesh_quantization"


def sculpt(build_id, raw_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for module in MODULES:
        importlib.import_module(module).build(build_id)
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action="DESELECT")

    anchors, names, groups = {}, set(), set()
    for obj in bpy.context.scene.objects:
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
        obj.select_set(True)
        names.add(obj.name)
        groups.add(tag[1])
    if groups != GROUPS or SCREEN not in names:
        raise ValueError(f"{build_id}: missing groups {sorted(GROUPS - groups)} or driver screen")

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
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--manifest", type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    packer = shutil.which(args.gltfpack)
    if not packer:
        parser.error("provide an installed gltfpack via --gltfpack")
    sys.path.insert(0, str(Path(__file__).resolve().parent))

    with tempfile.TemporaryDirectory(prefix="omega-export-") as tmp:
        staging = Path(tmp)
        raw = staging / "unpacked.glb"
        anchors, revisions, assets = {}, {}, []
        for build_index, build_id in enumerate(BUILDS):
            anchors[build_id], names = sculpt(build_id, raw)
            packed = staging / f"omega-{build_id}.glb"
            # Preserve the UVs on the driver screen without introducing a material or texture.
            subprocess.run([packer, "-i", str(raw), "-o", str(packed),
                            "-ce", "ext", "-kn", "-kv", "-vtf"], check=True, timeout=60)
            validate(packed, names)
            revisions[build_index] = hashlib.sha256(packed.read_bytes()).hexdigest()[:16]
            assets.append(packed)

        anchor_file = staging / "anchors.json"
        anchor_file.write_text(json.dumps({
            "schemaVersion": 1,
            "axes": "x right, y up, z back",
            "builds": anchors,
        }, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        args.output_dir.mkdir(parents=True, exist_ok=True)
        for asset in [*assets, anchor_file]:
            shutil.copyfile(asset, args.output_dir / asset.name)
        if args.manifest:
            args.manifest.write_text(
                "// Generated by blender/export_omega.py.\n"
                "export const OMEGA_ASSET_REVISIONS: Readonly<Partial<Record<number, string>>> = "
                + json.dumps(revisions, indent=2) + "\n", encoding="utf-8",
            )


if __name__ == "__main__":
    main()
