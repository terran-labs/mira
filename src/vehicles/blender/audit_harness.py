"""
Class-A Automotive Topology Audit & Zebra-Stripe Reflection Harness for Blender 5.x (#450, #451).

Gives vehicle sculptors a fast (< 10 s), repeatable gate before exporting GLBs:
  1. Automated Topology Gate (`audit_mesh_topology`, `audit_objects`):
       - non-manifold edges == 0
       - boundary holes == 0 (for watertight shells)
       - loose vertices == 0
       - zero-area degenerate faces == 0
       - inverted/flipped faces == 0 (positive signed volume on closed shells)
       - evaluated triangle budget check
  2. Zebra-Stripe Reflection Audit Shader (`create_zebra_material`):
       - Pure procedural high-contrast reflection bands mapped from world reflection vector
         so surface kinks, curvature breaks, and shutline artifacts stand out immediately.
  3. 4-View Orthographic + Hero 3/4 + Zebra Contact Sheet Renderer (`render_audit_sheet`):
       - Renders Hero 3/4 Beauty, Hero 3/4 Zebra-Stripe Audit, Ortho Side, Ortho Front, and
         Ortho Top views via Blender Cycles Metal GPU (with automatic CPU fallback) and packs
         them onto one crisp PNG contact sheet using Blender's built-in image pixel API (zero
         third-party Python image packages required).
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
import math
import os
from pathlib import Path
from typing import Sequence

import bpy
import bmesh
import numpy as np
from mathutils import Vector


@dataclass(frozen=True)
class TopologyReport:
    object_name: str
    vertex_count: int
    face_count: int
    triangle_count: int
    non_manifold_edges: int
    boundary_edges: int
    loose_verts: int
    zero_area_faces: int
    flipped_faces: int
    signed_volume: float
    passed: bool
    violations: tuple[str, ...] = field(default_factory=tuple)

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


def _overlap_candidates(triangles, tolerance):
    """Sweep bounds along the longest axis. Blender's BVH can omit exactly coplanar pairs."""
    coords = np.asarray(triangles, dtype=np.float64)
    low, high = coords.min(axis=1), coords.max(axis=1) + tolerance
    axis = np.argmax(high.max(axis=0) - low.min(axis=0))
    order = low[:, axis].argsort()
    low, high = low[order], high[order]
    stops = np.searchsorted(low[:, axis], high[:, axis], side="right")
    for i, stop in enumerate(stops):
        # Only visit later triangles whose lower bound hasn't passed this one.
        ahead = slice(i + 1, stop)
        touches = (low[ahead] <= high[i]) & (high[ahead] >= low[i])
        for j in np.flatnonzero(touches.all(axis=1)):
            yield order[i], order[i + 1 + j]


def coplanar_overlaps(objects, tolerance=1e-6):
    """Find co-facing triangles sharing area, even with different tessellations.

    Compare one assembled LOD at a time. A shared edge, point contact or back-to-back
    interface between solids cannot fight for depth with backface culling.
    """
    vertices, faces, names = [], [], []
    graph = bpy.context.evaluated_depsgraph_get()
    for obj in objects:
        evaluated = obj.evaluated_get(graph)
        mesh = evaluated.to_mesh()
        try:
            start = len(vertices)
            vertices.extend(evaluated.matrix_world @ v.co for v in mesh.vertices)
            mesh.calc_loop_triangles()
            for tri in mesh.loop_triangles:
                faces.append(tuple(start + i for i in tri.vertices))
                names.append((obj.name, tri.polygon_index))
        finally:
            evaluated.to_mesh_clear()
    if not faces:
        return []
    triangles = [tuple(vertices[k] for k in face) for face in faces]
    normals = [(b - a).cross(c - a).normalized() for a, b, c in triangles]
    hits = []
    for i, j in _overlap_candidates(triangles, tolerance):
        if normals[i].dot(normals[j]) < 0.999999:
            continue
        a, b, normal = triangles[i], triangles[j], normals[i]
        if any(abs((v - a[0]).dot(normal)) > tolerance for v in b):
            continue
        # Separating axis test on the common plane. Ignore boundary contact.
        for tri in (a, b):
            if any(max((v - p).dot(normal.cross(q - p).normalized()) for v in (b if tri is a else a))
                   <= tolerance for p, q in zip(tri, tri[1:] + tri[:1])):
                break
        else:
            hits.append((names[i], names[j], tuple(round(x, 4) for x in sum(a, Vector()) / 3)))
    return hits


def audit_mesh_topology(
    obj: bpy.types.Object,
    *,
    require_watertight: bool = True,
    max_triangles: int | None = None,
) -> TopologyReport:
    """
    Evaluate `obj` with its full modifier stack (Subsurf, WeightedNormal, etc.) and verify
    Class-A manifold topology invariants.
    """
    if obj.type != "MESH":
        return TopologyReport(
            object_name=obj.name,
            vertex_count=0,
            face_count=0,
            triangle_count=0,
            non_manifold_edges=0,
            boundary_edges=0,
            loose_verts=0,
            zero_area_faces=0,
            flipped_faces=0,
            signed_volume=0.0,
            passed=False,
            violations=(f"{obj.name} is not a MESH object",),
        )

    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(depsgraph)
    me = eval_obj.to_mesh()
    bm = bmesh.new()
    try:
        bm.from_mesh(me)
        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        bm.faces.ensure_lookup_table()
        bm.normal_update()

        me.calc_loop_triangles()
        tri_count = len(me.loop_triangles)
        vert_count = len(bm.verts)
        face_count = len(bm.faces)

        boundary_edges = sum(1 for e in bm.edges if len(e.link_faces) == 1)
        # Edges with > 2 faces or 0 faces are always non-manifold; boundary edges count when watertight is required.
        non_manifold_edges = sum(
            1 for e in bm.edges
            if (not e.is_manifold) and (require_watertight or len(e.link_faces) != 1)
        )
        loose_verts = sum(1 for v in bm.verts if len(v.link_edges) == 0)
        zero_area_faces = sum(1 for f in bm.faces if f.calc_area() < 1e-8)

        # Signed volume of a closed manifold shell is strictly positive when outward-facing.
        signed_volume = float(bm.calc_volume(signed=True)) if boundary_edges == 0 else 0.0
        # Check local winding consistency: neighboring faces across a manifold edge must oppose loop direction.
        inconsistent_edges = 0
        for e in bm.edges:
            if len(e.link_faces) == 2:
                l0, l1 = e.link_loops[0], e.link_loops[1]
                if l0.vert == l1.vert:
                    inconsistent_edges += 1
        flipped_faces = inconsistent_edges
        # A large positive shell can hide a smaller inside-out one in a joined mesh.
        if not non_manifold_edges and not boundary_edges and not inconsistent_edges:
            remaining = set(bm.faces)
            while remaining:
                stack = [remaining.pop()]
                component = []
                while stack:
                    face = stack.pop()
                    component.append(face)
                    for edge in face.edges:
                        other = next(f for f in edge.link_faces if f != face)
                        if other in remaining:
                            remaining.remove(other)
                            stack.append(other)
                origin = component[0].verts[0].co
                volume3 = sum((f.verts[0].co - origin).dot(f.normal) * f.calc_area() for f in component)
                if volume3 <= 0:
                    flipped_faces += len(component)

        violations: list[str] = []
        if non_manifold_edges > 0:
            violations.append(f"non_manifold_edges={non_manifold_edges}")
        if require_watertight and boundary_edges > 0:
            violations.append(f"boundary_edges={boundary_edges}")
        if loose_verts > 0:
            violations.append(f"loose_verts={loose_verts}")
        if zero_area_faces > 0:
            violations.append(f"zero_area_faces={zero_area_faces}")
        if flipped_faces > 0:
            violations.append(f"flipped_faces={flipped_faces} (signed_volume={signed_volume:.4f})")
        if max_triangles is not None and tri_count > max_triangles:
            violations.append(f"triangle_count={tri_count} exceeds max_triangles={max_triangles}")

        return TopologyReport(
            object_name=obj.name,
            vertex_count=vert_count,
            face_count=face_count,
            triangle_count=tri_count,
            non_manifold_edges=non_manifold_edges,
            boundary_edges=boundary_edges,
            loose_verts=loose_verts,
            zero_area_faces=zero_area_faces,
            flipped_faces=flipped_faces,
            signed_volume=signed_volume,
            passed=len(violations) == 0,
            violations=tuple(violations),
        )
    finally:
        bm.free()
        eval_obj.to_mesh_clear()


def audit_objects(
    objects: Sequence[bpy.types.Object],
    *,
    require_watertight: bool = True,
    max_total_triangles: int | None = None,
) -> tuple[bool, list[TopologyReport], list[str]]:
    """Run the Class-A topology gate across a sequence of mesh objects."""
    reports = [audit_mesh_topology(o, require_watertight=require_watertight) for o in objects if o.type == "MESH"]
    errors: list[str] = []
    total_tris = 0
    for r in reports:
        total_tris += r.triangle_count
        if not r.passed:
            errors.append(f"{r.object_name}: {', '.join(r.violations)}")
    if max_total_triangles is not None and total_tris > max_total_triangles:
        errors.append(f"total triangles {total_tris} exceeds budget {max_total_triangles}")
    return len(errors) == 0, reports, errors


def create_zebra_material(
    name: str = "ClassA_ZebraAudit",
    *,
    stripe_frequency: float = 18.0,
    axis: str = "Z",
) -> bpy.types.Material:
    """
    Create a pure procedural Zebra-Stripe reflection shader for Class-A surface continuity
    inspection. Uses world-space Reflection coordinates into crisp monochrome sine bands so
    any G1/G2 crease, pinch, or wavy highlight breaks visibly across the stripe flow.
    """
    existing = bpy.data.materials.get(name)
    if existing is not None:
        bpy.data.materials.remove(existing)

    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    emit.inputs["Strength"].default_value = 1.0

    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    mul = nt.nodes.new("ShaderNodeMath")
    mul.operation = "MULTIPLY"
    mul.inputs[1].default_value = stripe_frequency * math.pi

    sine = nt.nodes.new("ShaderNodeMath")
    sine.operation = "SINE"

    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "LINEAR"
    ramp.color_ramp.elements[0].position = 0.46
    ramp.color_ramp.elements[0].color = (0.015, 0.018, 0.024, 1.0)
    ramp.color_ramp.elements[1].position = 0.54
    ramp.color_ramp.elements[1].color = (0.98, 0.99, 1.0, 1.0)

    # Shift [-1, 1] sine into [0, 1] via multiply-add
    madd = nt.nodes.new("ShaderNodeMath")
    madd.operation = "MULTIPLY_ADD"
    madd.inputs[1].default_value = 0.5
    madd.inputs[2].default_value = 0.5

    channel = axis.upper() if axis.upper() in ("X", "Y", "Z") else "Z"
    nt.links.new(tc.outputs["Reflection"], sep.inputs["Vector"])
    nt.links.new(sep.outputs[channel], mul.inputs[0])
    nt.links.new(mul.outputs["Value"], sine.inputs[0])
    nt.links.new(sine.outputs["Value"], madd.inputs[0])
    nt.links.new(madd.outputs["Value"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])
    return mat


def _configure_cycles_fast(scene: bpy.types.Scene, samples: int = 16) -> str:
    """Configure Cycles for fast headless Metal GPU rendering with clean CPU fallback."""
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        has_metal = False
        for dev in prefs.devices:
            if dev.type == "METAL":
                dev.use = True
                has_metal = True
        if has_metal:
            scene.cycles.device = "GPU"
            return "METAL"
    except Exception:
        pass
    scene.cycles.device = "CPU"
    return "CPU"


def _world_bounds(objects: Sequence[bpy.types.Object]) -> tuple[Vector, Vector]:
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    bpy.context.view_layer.update()
    for obj in objects:
        if obj.type != "MESH":
            continue
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            lo.x = min(lo.x, wc.x)
            lo.y = min(lo.y, wc.y)
            lo.z = min(lo.z, wc.z)
            hi.x = max(hi.x, wc.x)
            hi.y = max(hi.y, wc.y)
            hi.z = max(hi.z, wc.z)
    if lo.x > hi.x:
        return Vector((-1.0, -1.0, -1.0)), Vector((1.0, 1.0, 1.0))
    return lo, hi


def _pack_contact_sheet(panel_paths: Sequence[Path], out_path: Path, cols: int = 3) -> None:
    """Composite rendered panel PNGs into one clean grid PNG using Blender's built-in image buffer."""
    images: list[np.ndarray] = []
    w, h = 0, 0
    for p in panel_paths:
        img = bpy.data.images.load(str(p), check_existing=False)
        try:
            iw, ih = img.size[0], img.size[1]
            arr = np.array(img.pixels[:], dtype=np.float32).reshape((ih, iw, 4))
            images.append(arr)
            w, h = iw, ih
        finally:
            bpy.data.images.remove(img)

    if not images:
        return
    rows = math.ceil(len(images) / cols)
    sheet = np.full((rows * h, cols * w, 4), (0.08, 0.09, 0.11, 1.0), dtype=np.float32)
    for idx, arr in enumerate(images):
        r = idx // cols
        c = idx % cols
        # Blender image pixels are bottom-to-top; put row 0 at the top of the sheet.
        y0 = (rows - 1 - r) * h
        x0 = c * w
        sheet[y0 : y0 + h, x0 : x0 + w, :] = arr

    out_img = bpy.data.images.new("ClassA_AuditSheet", width=cols * w, height=rows * h, alpha=True)
    try:
        out_img.pixels.foreach_set(sheet.ravel())
        out_img.filepath_raw = str(out_path)
        out_img.file_format = "PNG"
        out_img.save()
    finally:
        bpy.data.images.remove(out_img)


def render_audit_sheet(
    objects: Sequence[bpy.types.Object],
    out_png: str | os.PathLike[str],
    *,
    panel_size: tuple[int, int] = (480, 320),
    samples: int = 12,
    zebra_frequency: float = 18.0,
) -> Path:
    """
    Render a 6-panel Class-A Audit Contact Sheet to `out_png`:
      Row 1: Hero 3/4 Beauty | Hero 3/4 Zebra-Stripe Audit | Rear 3/4 Zebra-Stripe Audit
      Row 2: Ortho Side      | Ortho Front                 | Ortho Top (Plan)

    Temporarily swaps body materials to the procedural Zebra shader for audit frames and
    restores all original materials cleanly before returning.
    """
    scene = bpy.context.scene
    _configure_cycles_fast(scene, samples=samples)
    scene.render.resolution_x, scene.render.resolution_y = panel_size
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"

    # Neutral studio environment + key/rim lighting if none exists
    if scene.world is None:
        scene.world = bpy.data.worlds.new("AuditWorld")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    if bg is not None:
        bg.inputs["Color"].default_value = (0.14, 0.16, 0.20, 1.0)
        bg.inputs["Strength"].default_value = 1.2

    temp_objs: list[bpy.types.Object] = []
    sun_data = bpy.data.lights.new("AuditSun", type="SUN")
    sun_data.energy = 3.8
    sun_obj = bpy.data.objects.new("AuditSun", sun_data)
    scene.collection.objects.link(sun_obj)
    sun_obj.rotation_euler = (math.radians(48), math.radians(15), math.radians(-35))
    temp_objs.append(sun_obj)

    cam_data = bpy.data.cameras.new("AuditCam")
    cam_obj = bpy.data.objects.new("AuditCam", cam_data)
    scene.collection.objects.link(cam_obj)
    prev_cam = scene.camera
    scene.camera = cam_obj
    temp_objs.append(cam_obj)

    lo, hi = _world_bounds(objects)
    center = (lo + hi) * 0.5
    size = hi - lo
    span = max(size.x, size.y, size.z, 1.0)

    zebra_mat = create_zebra_material(stripe_frequency=zebra_frequency)
    saved_mats: dict[bpy.types.Object, list[bpy.types.Material | None]] = {}
    mesh_objs = [o for o in objects if o.type == "MESH"]
    for o in mesh_objs:
        saved_mats[o] = list(o.data.materials)

    def _apply_materials(use_zebra: bool) -> None:
        for o in mesh_objs:
            orig = saved_mats[o]
            if use_zebra:
                if len(o.data.materials) == 0:
                    o.data.materials.append(zebra_mat)
                else:
                    # Swap slots in place so per-polygon material_index stays untouched.
                    for idx in range(len(o.data.materials)):
                        o.data.materials[idx] = zebra_mat
            else:
                if len(orig) == 0:
                    o.data.materials.clear()
                else:
                    for idx, mat in enumerate(orig):
                        if idx < len(o.data.materials):
                            o.data.materials[idx] = mat
                        else:
                            o.data.materials.append(mat)

    out_path = Path(out_png)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    panel_paths: list[Path] = []

    views = [
        ("hero", Vector((span * 1.35, span * 1.55, span * 0.85)), False, False, 0.0),
        ("zebra_front", Vector((span * 1.35, span * 1.55, span * 0.85)), True, False, 0.0),
        ("zebra_rear", Vector((-span * 1.35, -span * 1.45, span * 0.78)), True, False, 0.0),
        ("ortho_side", Vector((span * 2.5, 0.0, 0.0)), False, True, max(size.y, size.z) * 1.35),
        ("ortho_front", Vector((0.0, span * 2.5, 0.0)), False, True, max(size.x, size.z) * 1.45),
        ("ortho_top", Vector((0.0, 0.001, span * 2.5)), False, True, max(size.x, size.y) * 1.35),
    ]

    try:
        for tag, offset, use_zebra, is_ortho, ortho_scale in views:
            _apply_materials(use_zebra)

            cam_obj.location = center + offset
            cam_data.type = "ORTHO" if is_ortho else "PERSP"
            if is_ortho:
                cam_data.ortho_scale = max(ortho_scale, 0.5)
            else:
                cam_data.lens = 45.0
            cam_obj.rotation_euler = (center - cam_obj.location).to_track_quat("-Z", "Y").to_euler()

            p = out_path.parent / f".{out_path.stem}-{tag}.png"
            scene.render.filepath = str(p)
            bpy.ops.render.render(write_still=True)
            panel_paths.append(p)

        _pack_contact_sheet(panel_paths, out_path, cols=3)
    finally:
        _apply_materials(False)
        scene.camera = prev_cam
        for o in temp_objs:
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.lights.remove(sun_data)
        bpy.data.cameras.remove(cam_data)
        bpy.data.materials.remove(zebra_mat)
        for p in panel_paths:
            if p.exists():
                p.unlink()

    return out_path
