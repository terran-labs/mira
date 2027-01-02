"""
Class-A Cyber builder (#450, #1834).

Use --runtime for gameplay or --review for Studio with gltfpack 1.3.
The original authoring mode below keeps the modular comparison exports.

Generates watertight continuous manifold press-brake folded stainless exoskeleton shells and
modular texture-free authoring GLBs for all four Cyber builds, archived in tools/models:
  - cyber-base.glb            (shared interior, glass, lightbars, thrusters, Standard body/LODs, smooth aero wheel)
  - cyber-delta-behemoth.glb  (Behemoth wide-arch body/LODs + Rule 10 hybrid macro-shoulder off-road wheel)
  - cyber-delta-tracks.glb    (Tracks chamfered-arch body/LODs; pairs with shared cyber-wheel-track.glb)
  - cyber-delta-leviathan.glb (Leviathan 6x6 stretched body/LODs; composes affine-carried base shared parts + hybrid wheel)

The Rocketman body in standard.py includes the bumper nozzles and separate
stop and running lenses. Only Studio adds physical tread. The following
invariants describe the original comparison controls:
  - Zero third-party reference files, paths, or trade names.
  - Watertight manifold topology gate via src/vehicles/blender/audit_harness.py
    (non_manifold == 0, boundary == 0, flipped == 0, positive signed volume).
  - Razor-flat coplanar stainless panels (zero diagonal triangulation shine on flanks/wedge)
    with crisp press-brake beveled fold creases and WEIGHTED_NORMAL shading.
  - Recessed panel shutlines (front/rear doors, frunk, tailgate) stamped directly on flanks.
  - Mirrorless silhouette, deep-return trapezoidal wheel-arch flares, watertight welded cabin tub.
  - Exact coordinate alignment with Cyber.ts anchors (noseLocal, towHitchLocal, CYBER_THRUSTER_SPEC,
    CYBER_EYE_Y, ARCHES, LEVIATHAN_SHARED) and SolarTonneau (STD_COVER / LEVI_COVER).
  - Fleet Tire Standard (src/vehicles/PATTERN.md Rule 10): smooth carcass on Standard road wheel,
    smooth crown + coarse macro outer-shoulder lugs only on Behemoth/Leviathan hybrid wheel (zero
    double-stacking with procedural showroom tyre bump shader).
"""
from __future__ import annotations

import json
import math
import subprocess
import tempfile
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector
from mathutils.bvhtree import BVHTree

SCRIPT_DIR = Path(__file__).resolve().parent
TOOLKIT_DIR = SCRIPT_DIR.parent.parent / "blender"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))
if str(TOOLKIT_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLKIT_DIR))

import auto_cage
import audit_harness


# ---- CLI arguments ------------------------------------------------------------------------
argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []


def arg(name: str, default: str | None = None) -> str | None:
    if name in argv and argv.index(name) + 1 < len(argv):
        return argv[argv.index(name) + 1]
    return default


OUT_DIR = Path(arg("--out", "/private/tmp/mira450-glbs"))
AUDIT_SHEET = arg("--audit-sheet", "")
OUT_DIR.mkdir(parents=True, exist_ok=True)


# ---- Materials (mapped 1:1 by CyberSkin.ts mapGlbMaterial) --------------------------------
def init_materials() -> dict[str, bpy.types.Material]:
    def make_mat(name: str, colour: tuple[float, float, float], rough=0.5, metal=0.0, emit=None, strength=0.0, alpha=1.0):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        b = m.node_tree.nodes["Principled BSDF"]
        b.inputs["Base Color"].default_value = (*colour, 1.0)
        b.inputs["Roughness"].default_value = rough
        b.inputs["Metallic"].default_value = metal
        if emit:
            b.inputs["Emission Color"].default_value = (*emit, 1.0)
            b.inputs["Emission Strength"].default_value = strength
        if alpha < 1.0:
            b.inputs["Alpha"].default_value = alpha
            if hasattr(m, "surface_render_method"):
                m.surface_render_method = "BLENDED"
        return m

    # Keep the original authoring controls unchanged for A/B comparisons.
    review = "--review" in argv or "--runtime" in argv
    return {
        "CyberSteel": (make_mat("CyberSteel", (0.47, 0.48, 0.49), 0.32, 0.94)
                       if review else make_mat("CyberSteel", (0.58, 0.60, 0.63), 0.26, 0.96)),
        "CyberGlass": (make_mat("CyberGlass", (0.011, 0.020, 0.031), 0.12, 0.2, None, 0.0, 0.74)
                       if review else make_mat("CyberGlass", (0.010, 0.013, 0.016), 0.04, 0.0, None, 0.0, 0.60)),
        "CyberCladding": make_mat("CyberCladding", (0.012, 0.012, 0.013), 0.78, 0.05),
        "CyberLiner": make_mat("CyberLiner", (0.008, 0.008, 0.009), 0.92, 0.02),
        "CyberTonneau": make_mat("CyberTonneau", (0.035, 0.037, 0.040), 0.42, 0.55),
        "CyberAlloy": (make_mat("CyberAlloy", (0.025, 0.026, 0.028), 0.39, 0.38)
                       if review else make_mat("CyberAlloy", (0.055, 0.058, 0.064), 0.34, 0.80)),
        "CyberRotor": make_mat("CyberRotor", (0.36, 0.38, 0.40), 0.26, 0.92),
        "CyberTyre": (make_mat("CyberTyre", (0.026, 0.027, 0.030), 0.81, 0.0)
                      if review else make_mat("CyberTyre", (0.016, 0.017, 0.019), 0.93, 0.0)),
        "CyberHeadLamp": make_mat("CyberHeadLamp", (0.92, 0.96, 1.0), 0.16, 0.0, (0.92, 0.96, 1.0), 9.0),
        "CyberRunningLamp": make_mat("CyberRunningLamp", (0.35, 0.004, 0.002), 0.20, 0.0, (1.0, 0.003, 0.001), 1.4),
        "CyberTailLamp": (make_mat("CyberTailLamp", (0.40, 0.01, 0.01), 0.22, 0.0, (1.0, 0.006, 0.003), 2.8)
                          if review else make_mat("CyberTailLamp", (0.40, 0.01, 0.01), 0.22, 0.0, (1.0, 0.04, 0.02), 5.0)),
        "CyberAmberLamp": make_mat("CyberAmberLamp", (0.42, 0.102, 0.012), 0.30, 0.30),
        "CyberAccent": make_mat("CyberAccent", (0.55, 0.04, 0.04), 0.34, 0.38),
        "CyberInterior": make_mat("CyberInterior", (0.030, 0.031, 0.034), 0.80, 0.05),
        "CyberSeat": make_mat("CyberSeat", (0.032, 0.034, 0.038), 0.88, 0.0),
        "CyberDriverSeat": make_mat("CyberDriverSeat", (0.032, 0.034, 0.038), 0.88, 0.0),
        "CyberInteriorLight": make_mat("CyberInteriorLight", (0.52, 0.53, 0.54), 0.78, 0.0),
        "CyberScreen": make_mat("CyberScreen", (0.01, 0.012, 0.016), 0.14, 0.05, (0.25, 0.48, 0.72), 0.8),
    }


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def remove_objects(objs: list[bpy.types.Object]) -> None:
    for o in objs:
        if o is None:
            continue
        me = o.data if isinstance(o.data, bpy.types.Mesh) else None
        if o.name in bpy.data.objects:
            bpy.data.objects.remove(o, do_unlink=True)
        if me is not None and me.users == 0:
            bpy.data.meshes.remove(me)


# ---- Build Specifications (exact match to Cyber.ts, shape.ts, solarTonneau.ts) ------------
BUILDS: dict[str, dict] = {
    "standard": dict(
        axles=[(1.924, "front", 1.0), (-1.776, "rear", 1.0)],
        radius=0.45,
        hub=0.45,
        hub_x=0.905,
        wide=1.0,
        tall=1.0,
        bells=True,
    ),
    "behemoth": dict(
        axles=[(1.924, "front", 1.06), (-1.776, "rear", 1.06)],
        radius=0.527,
        hub=0.31,
        hub_x=0.905,
        wide=1.0,
        tall=1.0,
        bells=True,
    ),
    "tracks": dict(
        axles=[(1.924, "front", 1.06), (-1.776, "rear", 1.06)],
        radius=0.540,
        hub=0.270,
        hub_x=0.890,
        wide=1.0,
        tall=1.0,
        bells=True,
        chamfer=True,
    ),
    "leviathan": dict(
        axles=[(2.061, "front", 1.20), (-1.6325, "shared", 1.0), (-2.8325, "shared", 1.0)],
        radius=0.54,
        hub=0.54,
        hub_x=1.06,
        wide=1.23,
        tall=1.145,
        length=(3.02, -4.00),
        bells=False,
        shared=[(-3.46, 0.45), (-3.46, 0.80), (-3.18, 1.27), (-1.29, 1.27), (-0.99, 0.75), (-0.99, 0.45)],
    ),
}

# ---- Standard Cyber Dimensions (Blender frame: +X right, +Y forward, +Z up; ground z = 0) --
NOSE_Y = 2.800
PEAK_Y, PEAK_Z = 0.375, 1.791
RIDGE_HALF = 0.775
NOSE_EDGE_Z = 0.997
TAIL_Y, TAIL_Z = -2.840, 1.358
SHOULDER_HALF = 1.016
CORNER_Y = 2.490
FACE_V = 0.069
FACE_KINK_X = 0.650
FACE_RAKE = 0.040
FACE_FOOT_Z = 0.700
CHIN_Z = 0.453
CHIN = [(0.000, 2.678), (0.680, 2.642), (0.943, 2.464)]
FLOOR_FRONT = (1.297, 0.414)
FLOOR_REAR = (-1.189, 0.456)
SILL_HALF = 0.875
ROCKER_HALF, ROCKER_Z = 0.942, 0.600
REAR_ROCKER = (0.933, -2.296, 0.705)
TAIL_FOOT_Y, TAIL_FOOT_Z, TAIL_FOOT_HALF = -2.740, 0.729, 0.889

SCREEN_FOOT_Y, SCREEN_FOOT_SWEEP = 1.999, 0.121
SCREEN_HALF_FOOT, SCREEN_HALF_TOP = 0.925, 0.745
PEAK_BAR = 0.015
ROOF_END = -0.858
ROOF_HALF_BACK = 0.780
COVER_HALF = (0.800, 0.930)
CAB_BACK = -0.96
WINDOW_DROP = 0.045
WINDOW_SILL = ((1.299, 1.271), (-0.861, 1.383))
WINDOW_FRONT, WINDOW_BACK = 1.850, -0.900
B_PILLAR = (-0.120, -0.040)

ARCHES = {
    "front": [(-0.627, 0.414), (-0.627, 0.587), (-0.321, 1.053), (0.376, 0.991), (0.518, 0.701), (0.518, 0.647)],
    "rear": [(-0.520, 0.705), (-0.287, 1.021), (0.320, 0.997), (0.587, 0.616), (0.587, 0.532), (0.587, 0.456)],
}
CHAMFER_EDGES = {"front": (1, 2, 3, 4), "rear": (0, 1, 2, 3)}
CHAMFER_Z = 0.20
CHAMFER_DEEP = {"front": (True, True), "rear": (False, True)}
CHAMFER_WALL = 0.72
FLARE, BAND = 0.088, 0.068


def front_z(y: float) -> float:
    return PEAK_Z + (NOSE_EDGE_Z - PEAK_Z) * (y - PEAK_Y) / (NOSE_Y - PEAK_Y)


def deck_z(y: float) -> float:
    return TAIL_Z + (PEAK_Z - TAIL_Z) * (y - TAIL_Y) / (PEAK_Y - TAIL_Y)


FRONT_N = Vector((0.0, (PEAK_Z - NOSE_EDGE_Z) / (NOSE_Y - PEAK_Y), 1.0)).normalized()
DECK_N = Vector((0.0, -(PEAK_Z - TAIL_Z) / (PEAK_Y - TAIL_Y), 1.0)).normalized()


def roof_edge_z(y: float) -> float:
    return front_z(y) if y > PEAK_Y else deck_z(y)


def sill_z(y: float) -> float:
    (ya, za), (yb, zb) = WINDOW_SILL
    return za + (zb - za) * (y - ya) / (yb - ya)


def on_lower_side(p: tuple[float, float, float]) -> tuple[float, float, float]:
    """Project `p` in X onto the mathematically coplanar lower side flank (zero diagonal crease!)."""
    a = Vector((SHOULDER_HALF, CORNER_Y, front_z(CORNER_Y)))
    b = Vector((SHOULDER_HALF, TAIL_Y, TAIL_Z))
    c = Vector((ROCKER_HALF, FLOOR_FRONT[0], ROCKER_Z))
    n = (b - a).cross(c - a).normalized()
    q = Vector(p)
    return (q.x - (q - a).dot(n) / n.x, q.y, q.z)


def carry_matrix(spec: dict) -> tuple[Matrix, float, float]:
    if "length" in spec:
        nose, tail = spec["length"]
        ka = (nose - tail) / (NOSE_Y - TAIL_Y)
        kb = nose - NOSE_Y * ka
    else:
        ka, kb = 1.0, 0.0
    m = Matrix.Translation((0.0, kb, 0.0)) @ Matrix.Diagonal((spec["wide"], ka, spec["tall"], 1.0))
    return m, ka, kb


# ---- Mesh Primitives & Manifold Helpers ---------------------------------------------------
def to_object(name: str, bm: bmesh.types.BMesh, mat_names: list[str], mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for mn in mat_names:
        mesh.materials.append(mat_lib[mn])
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def solid(name: str, bm: bmesh.types.BMesh, mat: str, mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bm.calc_volume(signed=True) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    return to_object(name, bm, [mat], mat_lib)


def prism(name: str, outline: list[tuple[float, float]], axis: str, a: float, b: float, mat: str, mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    bm = bmesh.new()
    place = (lambda u, v, w: Vector((w, u, v))) if axis == "x" else (lambda u, v, w: Vector((u, v, w)))
    lo = [bm.verts.new(place(u, v, a)) for u, v in outline]
    hi = [bm.verts.new(place(u, v, b)) for u, v in outline]
    n = len(outline)
    bm.faces.new(lo)
    bm.faces.new(list(reversed(hi)))
    for i in range(n):
        bm.faces.new((lo[i], hi[i], hi[(i + 1) % n], lo[(i + 1) % n]))
    return solid(name, bm, mat, mat_lib)


def box(name: str, size: tuple[float, float, float], at: tuple[float, float, float], mat: str, mat_lib: dict[str, bpy.types.Material], turn=(0.0, 0.0, 0.0)) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    o = solid(name, bm, mat, mat_lib)
    o.data.transform(Matrix.LocRotScale(Vector(at), Euler(turn), None))
    return o


def hull_of(name: str, points: list[Vector], mat: str, mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    bm = bmesh.new()
    for p in points:
        bm.verts.new(p)
    result = bmesh.ops.convex_hull(bm, input=bm.verts[:])
    interior = {v for v in result["geom_interior"] + result["geom_unused"] if isinstance(v, bmesh.types.BMVert)}
    bmesh.ops.delete(bm, geom=list(interior), context="VERTS")
    bmesh.ops.dissolve_limit(bm, angle_limit=0.0001, verts=bm.verts[:], edges=bm.edges[:])
    return solid(name, bm, mat, mat_lib)


def copy_obj(o: bpy.types.Object, name: str) -> bpy.types.Object:
    c = o.copy()
    c.data = o.data.copy()
    c.name = name
    bpy.context.scene.collection.objects.link(c)
    return c


def recolour(o: bpy.types.Object, mat: str, mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    o.data.materials.clear()
    o.data.materials.append(mat_lib[mat])
    for p in o.data.polygons:
        p.material_index = 0
    return o


def apply_mods(o: bpy.types.Object) -> bpy.types.Object:
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    old = o.data
    o.modifiers.clear()
    o.data = mesh
    bpy.data.meshes.remove(old)
    return o


def combine(o: bpy.types.Object, other: bpy.types.Object, how: str, keep: bool = False, folded: bool = False) -> bpy.types.Object:
    m = o.modifiers.new("bool", "BOOLEAN")
    m.operation = how
    m.object = other
    m.solver = "EXACT"
    if folded:
        m.use_self = True
    if hasattr(m, "material_mode"):
        m.material_mode = "TRANSFER"
    apply_mods(o)
    if not keep:
        remove_objects([other])
    return o


def join_objs(name: str, parts: list[bpy.types.Object]) -> bpy.types.Object:
    bpy.ops.object.select_all(action="DESELECT")
    valid = [p for p in parts if p is not None and len(p.data.polygons) > 0]
    for p in valid:
        p.select_set(True)
    bpy.context.view_layer.objects.active = valid[0]
    if len(valid) > 1:
        bpy.ops.object.join()
    valid[0].name = name
    return valid[0]


def offset_solid(o: bpy.types.Object, d: float) -> bpy.types.Object:
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.normal_update()
    moves = [(v, v.normal.copy()) for v in bm.verts]
    for v, n in moves:
        v.co += n * d
    bm.to_mesh(o.data)
    bm.free()
    o.data.update()
    return o


def seal_and_orient(o: bpy.types.Object) -> bpy.types.Object:
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-5, edges=bm.edges)
    open_edges = [e for e in bm.edges if len(e.link_faces) == 1]
    if open_edges:
        bmesh.ops.holes_fill(bm, edges=open_edges, sides=12)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.dissolve_degenerate(bm, dist=5e-5, edges=bm.edges)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bm.calc_volume(signed=True) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(o.data)
    bm.free()
    o.data.update()
    return o


def symmetrize(o: bpy.types.Object) -> bpy.types.Object:
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, 0), plane_no=(1, 0, 0), clear_inner=True)
    for v in bm.verts:
        if abs(v.co.x) < 1e-5:
            v.co.x = 0.0
    dup = bmesh.ops.duplicate(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:])["geom"]
    for e in dup:
        if isinstance(e, bmesh.types.BMVert):
            e.co.x = -e.co.x
    bmesh.ops.reverse_faces(bm, faces=[e for e in dup if isinstance(e, bmesh.types.BMFace)])
    bmesh.ops.remove_doubles(bm, verts=[v for v in bm.verts if abs(v.co.x) < 2e-5], dist=2e-5)
    bmesh.ops.dissolve_degenerate(bm, dist=1.5e-4, edges=bm.edges)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.dissolve_degenerate(bm, dist=1.5e-4, edges=bm.edges)
    bmesh.ops.delete(bm, geom=[e for e in bm.edges if e.is_wire], context="EDGES")
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bm.calc_volume(signed=True) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(o.data)
    bm.free()
    o.data.update()
    return o


def shade_beveled_fold(o: bpy.types.Object, smooth: bool = False) -> bpy.types.Object:
    mesh = o.data
    for p in mesh.polygons:
        p.use_smooth = smooth
    if smooth:
        # Split the sharp returns, but let the two bevel segments carry the
        # reflection between flats. Weight the large stamped faces most heavily.
        mesh.set_sharp_from_angle(angle=math.radians(52))
        modifier = o.modifiers.new("Panel normals", "WEIGHTED_NORMAL")
        modifier.keep_sharp = True
        modifier.mode = "FACE_AREA_WITH_ANGLE"
        modifier.weight = 80
        apply_mods(o)
    return o


# ---- 1. Continuous Manifold Press-Brake Hull & Shutline Architecture ----------------------
def hull_corners() -> list[tuple[float, float, float]]:
    face_top = lambda x: (x, NOSE_Y - FACE_V * x, front_z(NOSE_Y - FACE_V * x))

    def foot(p):
        return (p[0], p[1] - FACE_RAKE, p[2] - (NOSE_EDGE_Z - FACE_FOOT_Z))

    top = [face_top(0.0), face_top(FACE_KINK_X), (SHOULDER_HALF, CORNER_Y, front_z(CORNER_Y))]
    pts = [
        (0.0, PEAK_Y, PEAK_Z),
        (RIDGE_HALF, PEAK_Y, PEAK_Z),
        (0.0, TAIL_Y, TAIL_Z),
        (SHOULDER_HALF, TAIL_Y, TAIL_Z),
    ]
    pts += top + [foot(p) for p in top]
    pts += [(x, y, CHIN_Z) for x, y in CHIN]
    pts += [(x, y, z) for y, z in (FLOOR_FRONT, FLOOR_REAR) for x in (0.0, SILL_HALF)]
    pts += [
        (ROCKER_HALF, FLOOR_FRONT[0], ROCKER_Z),
        on_lower_side((ROCKER_HALF, FLOOR_REAR[0], ROCKER_Z)),
        on_lower_side(REAR_ROCKER),
    ]
    pts += [(0.0, TAIL_FOOT_Y, TAIL_FOOT_Z), (TAIL_FOOT_HALF, TAIL_FOOT_Y, TAIL_FOOT_Z)]
    return pts


def build_base_hull(mat_lib: dict[str, bpy.types.Material], proxy=False) -> bpy.types.Object:
    """
    Build the exact coplanar press-brake faceted base hull with crisp 3.8 mm press-brake bevels
    along primary exterior fold creases (shoulder, roof peak, frunk brow, tailgate crown) so
    sunlight catches metallic crease highlights while every flat sheet stays dead coplanar!
    """
    bm = bmesh.new()
    seen = set()
    for x, y, z in hull_corners():
        for sx in ((1, -1) if x > 1e-9 else (1,)):
            key = (round(sx * x, 6), round(y, 6), round(z, 6))
            if key not in seen:
                seen.add(key)
                bm.verts.new(key)
    res = bmesh.ops.convex_hull(bm, input=bm.verts[:])
    bmesh.ops.delete(
        bm,
        geom=list({g for g in res["geom_interior"] + res["geom_unused"] if isinstance(g, bmesh.types.BMVert)}),
        context="VERTS",
    )
    # Dissolve coplanar internal diagonals first so every panel stays mathematically 100% coplanar!
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(0.6), verts=bm.verts[:], edges=bm.edges[:])

    if proxy:
        return solid("silhouette", bm, "CyberSteel", mat_lib)

    # Two-segment folds leave the broad panels planar.
    fold_edges = [
        e
        for e in bm.edges
        if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > math.radians(14.0)
    ]
    if fold_edges:
        bmesh.ops.bevel(
            bm,
            geom=fold_edges,
            offset=0.0038,
            offset_type="OFFSET",
            segments=2,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )

    # Cut exact vault tonneau cover boundaries along deck plane (matches solarTonneau.ts!).
    a, b = COVER_HALF
    for sx in (1, -1):
        d = Vector((sx * (b - a), TAIL_Y - ROOF_END, 0.0))
        n = d.cross(Vector((0.0, 0.0, 1.0))).normalized()
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(sx * a, ROOF_END, 0.0), plane_no=n)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0.0, ROOF_END, 0.0), plane_no=(0.0, 1.0, 0.0))
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bm.calc_volume(signed=True) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)

    for f in bm.faces:
        c = f.calc_center_median()
        rail = a + (b - a) * (ROOF_END - c.y) / (ROOF_END - TAIL_Y)
        if f.normal.angle(DECK_N, 0.0) < math.radians(1.2) and c.y < ROOF_END and abs(c.x) < rail:
            f.material_index = 2  # CyberTonneau
        else:
            f.material_index = 0  # CyberSteel

    return to_object("cyber-hull-base", bm, ["CyberSteel", "CyberGlass", "CyberTonneau"], mat_lib)


def stamp_recessed_shutlines(body: bpy.types.Object, spec: dict, ka: float, kb: float, mat_lib: dict[str, bpy.types.Material]) -> None:
    """Cut 3 mm slots. Follow the actual inclined flank from rocker to shoulder."""
    W, H = spec["wide"], spec["tall"]
    cy = lambda y: y * ka + kb
    seam_w = 0.003
    cutters = []
    # Only the right flank is needed. The final body mirrors it after booleans.
    surface = BVHTree.FromObject(body, bpy.context.evaluated_depsgraph_get())
    for y in (1.06, -0.08, -1.04):
        top = front_z(CORNER_Y) + (TAIL_Z - front_z(CORNER_Y)) * (y - CORNER_Y) / (TAIL_Y - CORNER_Y)
        # Sample the pressed steel itself. A straight cutter loses contact halfway
        # up the door where the rocker and shoulder meet different planes.
        profile = []
        for i in range(13):
            z = (0.610 + (top - 0.610) * i / 12) * H
            point, _, _, _ = surface.ray_cast(Vector((2 * W, cy(y), z)), Vector((-1, 0, 0)))
            profile.append((point.x - 0.003, z))
        outline = profile + [(1.1 * W, profile[-1][1]), (1.1 * W, profile[0][1])]
        cutter = prism("door groove", outline, "z", -seam_w / 2, seam_w / 2, "CyberLiner", mat_lib)
        cutter.data.transform(Matrix.Translation((0, cy(y), 0)) @ Matrix.Rotation(math.pi / 2, 4, "X"))
        cutters.append(cutter)
    # The rocker also changes plane along its length. Keep this slot 0.5 mm
    # deeper than the vertical cuts so the boolean returns intersect cleanly.
    profile = []
    for i in range(17):
        y = cy(-1.04 + 2.10 * i / 16) + 0.0025 * (i / 8 - 1)
        point, _, _, _ = surface.ray_cast(Vector((2 * W, y, 0.610 * H)), Vector((-1, 0, 0)))
        profile.append((point.x - 0.0035, y))
    outline = profile + [(1.1 * W, profile[-1][1]), (1.1 * W, profile[0][1])]
    sill = prism("lower groove", outline, "z", 0.610 * H - seam_w / 2, 0.610 * H + seam_w / 2, "CyberLiner", mat_lib)
    combine(body, sill, "DIFFERENCE")

    # 2. Tailgate vertical left/right perimeter shutlines across the rear vertical fascia
    tail_y = cy(TAIL_Y)
    for side in (-1, 1):
        groove = box("tail groove", (seam_w, 0.018, 0.54 * H),
                     (side * 0.87 * W, tail_y - 0.006, 1.01 * H), "CyberLiner", mat_lib)
        for v in groove.data.vertices:
            v.co.y += (TAIL_Z - v.co.z / H) * (TAIL_FOOT_Y - TAIL_Y) * ka / (TAIL_Z - TAIL_FOOT_Z)
        cutters.append(groove)

    # 3. Frunk hood side shutlines along the upper hood shoulder edge
    for side in (-1, 1):
        y_a, y_b = cy(2.58), cy(1.88)
        z_a, z_b = front_z(2.58) * H, front_z(1.88) * H
        pitch = math.atan2(z_b - z_a, y_b - y_a)
        seg_len = math.hypot(y_b - y_a, z_b - z_a)
        cutters.append(
            box(
                f"seam_frunk_{side}",
                (seam_w, seg_len, 0.024),
                (side * 0.905 * W, 0.5 * (y_a + y_b), 0.5 * (z_a + z_b) + 0.004),
                "CyberLiner",
                mat_lib,
                (pitch, 0.0, 0.0),
            )
        )

    for cutter in cutters:
        combine(body, cutter, "DIFFERENCE")


# ---- 2. Wheel Wells & Deep-Return Trapezoidal Arches -------------------------------------
def chamfered(pts: list[tuple[float, float]], which: str, tall: float, inner: bool = False) -> list[tuple[float, float]]:
    ir, itr, itf, ifr = CHAMFER_EDGES[which]
    kr, tr, tf, kf = pts[ir], pts[itr], pts[itf], pts[ifr]

    def on(a, b):
        t = (CHAMFER_Z * tall - a[1]) / (b[1] - a[1])
        return (a[0] + (b[0] - a[0]) * t, CHAMFER_Z * tall)

    deep_r, deep_f = CHAMFER_DEEP[which] if inner else (True, True)
    return ([on(tr, kr)] if deep_r else pts[:itr]) + [tr, tf] + ([on(tf, kf)] if deep_f else pts[itf + 1 :])


def well_outline(spec: dict, axle_y: float, which: str, ky: float, grow: float = 0.0, chamfer: str | None = None) -> list[tuple[float, float]]:
    tall, hub_z = spec["tall"], spec["hub"]
    if chamfer:
        pts = chamfered([(axle_y + dy * ky, z * tall) for dy, z in ARCHES[which]], which, tall, chamfer == "inner")
        if grow:
            def shift(a, b):
                d = Vector((b[0] - a[0], b[1] - a[1])).normalized()
                n = Vector((-d.y, d.x)) * grow
                return (a[0] + n.x, a[1] + n.y), (b[0] + n.x, b[1] + n.y)

            lines = [shift(pts[k], pts[k + 1]) for k in range(len(pts) - 1)]

            def meet(l0, l1):
                (p, q), (r, s) = l0, l1
                d1 = Vector((q[0] - p[0], q[1] - p[1]))
                d2 = Vector((s[0] - r[0], s[1] - r[1]))
                den = d1.x * d2.y - d1.y * d2.x
                if abs(den) < 1e-9:
                    return q
                t = ((r[0] - p[0]) * d2.y - (r[1] - p[1]) * d2.x) / den
                return (p[0] + d1.x * t, p[1] + d1.y * t)

            pts = [lines[0][0]] + [meet(lines[k], lines[k + 1]) for k in range(len(lines) - 1)] + [lines[-1][1]]
        return pts
    if which == "shared":
        pts = list(spec["shared"])
        if grow:
            cy_m = sum(p[0] for p in pts) / len(pts)
            pts = [(y + math.copysign(grow, y - cy_m), z + grow if z > hub_z else z) for y, z in pts]
        return pts
    pts = [(axle_y + dy * ky, z * tall) for dy, z in ARCHES[which]]
    if grow:
        cy_m = sum(p[0] for p in pts) / len(pts)
        pts = [(y + math.copysign(grow, y - cy_m), z + grow if z > hub_z else z) for y, z in pts]
    return pts


def well_cutters(spec: dict, mat_lib: dict[str, bpy.types.Material], grow: float = 0.0, name: str = "well") -> list[bpy.types.Object]:
    out = []
    W = spec["wide"]
    for i, (y, which, ky) in enumerate(spec["axles"]):
        for side in (-1, 1):
            if which == "shared" and i > 0 and spec["axles"][i - 1][1] == "shared":
                continue
            pts = well_outline(spec, y, which, ky, grow, "inner" if spec.get("chamfer") else None)
            outline = [(pts[0][0], -1.0)] + pts + [(pts[-1][0], -1.0)]
            inner = 0.54 * W - grow
            c = prism(f"{name}{i}{side}", outline, "x", side * inner, side * 2.0 * W, "CyberLiner", mat_lib)
            if spec.get("chamfer") and not all(CHAMFER_DEEP[which]):
                pts_f = well_outline(spec, y, which, ky, grow - 0.002, "full")
                outline_f = [(pts_f[0][0], -1.0)] + pts_f + [(pts_f[-1][0], -1.0)]
                combine(c, prism(f"{name}{i}{side}c", outline_f, "x", side * (CHAMFER_WALL * W - grow), side * 2.0 * W, "CyberLiner", mat_lib), "UNION")
            out.append(c)
    return out


def build_arch_band(
    name: str,
    pts: list[tuple[float, float]],
    side: int,
    hub: tuple[float, float],
    spec: dict,
    bvh: BVHTree,
    y_nose: float,
    y_tail: float,
    mat_lib: dict[str, bpy.types.Material],
) -> bpy.types.Object:
    """
    Crisp trapezoidal wheel-arch cladding with a deep `-0.22 m` inner fender return skirt sealing
    into the manifold wheel well (zero floating edge, zero see-through daylight in close-up!).
    Uses lean corner + tapered-foot stations (no wasteful 4 cm sub-densification along flat edges).
    """
    W = spec["wide"]

    def surface_x(y: float, z: float) -> float:
        for dz in (0.0, 0.01, 0.03, -0.01, 0.06):
            hit = bvh.ray_cast(Vector((side * 4.0, y, z + dz)), Vector((-side, 0.0, 0.0)))
            if hit[0] is not None:
                return abs(hit[0].x)
        return 0.98 * W

    # Insert only 2 taper stations near each foot (keeps straight trapezoid facets razor-clean & lean!)
    clean_pts = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        seg = math.dist(a, b)
        steps = max(1, min(3, int(seg / 0.22)))
        for j in range(1, steps + 1):
            clean_pts.append((a[0] + (b[0] - a[0]) * j / steps, a[1] + (b[1] - a[1]) * j / steps))

    n = len(clean_pts)
    run = [0.0]
    for a, b in zip(clean_pts, clean_pts[1:]):
        run.append(run[-1] + math.dist(a, b))

    def normal(i: int) -> Vector:
        acc = Vector((0.0, 0.0))
        for j in (i - 1, i + 1):
            if 0 <= j < n:
                d = Vector((clean_pts[j][0] - clean_pts[i][0], clean_pts[j][1] - clean_pts[i][1])).normalized()
                acc += Vector((-d.y, d.x)) if j > i else Vector((d.y, -d.x))
        acc.normalize()
        if acc.dot(Vector((clean_pts[i][0] - hub[0], clean_pts[i][1] - hub[1]))) < 0:
            acc = -acc
        return acc

    bm = bmesh.new()
    rings = []
    for i, (y, z) in enumerate(clean_pts):
        t = min(1.0, min(run[i], run[-1] - run[i]) / 0.22)
        t = t * t * (3.0 - 2.0 * t)
        flare = 0.005 + (FLARE - 0.005) * t
        band = 0.020 + (BAND - 0.020) * t
        nrm = normal(i)
        xs = surface_x(y, z)
        oy = min(max(y + nrm.x * band, y_tail + 0.004), y_nose - 0.004)
        oz = z + nrm.y * band
        xo = surface_x(oy, oz)
        # The liner stands 4 mm proud of the wheel-well cut. Offset its whole
        # return, including the inner lip, so the two surfaces never coincide.
        y -= 0.004 * nrm.x
        z -= 0.004 * nrm.y
        # Deep inner return lip (-0.22 m inside the arch opening!) seals completely into the wheel well!
        in_x = max(0.56 * W, xs - 0.22)
        rings.append([
            bm.verts.new((side * in_x, y, z)),
            bm.verts.new((side * (xs + flare), y, z)),
            bm.verts.new((side * (xo + flare), oy, oz)),
            bm.verts.new((side * (xo - 0.045), oy, oz)),
        ])

    for r0, r1 in zip(rings, rings[1:]):
        for k in range(4):
            bm.faces.new((r0[k], r1[k], r1[(k + 1) % 4], r0[(k + 1) % 4]))
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[-1])))
    return solid(name, bm, "CyberCladding", mat_lib)


# ---- 3. Lean Thruster Bells (exact CYBER_THRUSTER_SPEC coordinates) -----------------------
def bell_solid(name: str, throat: Vector, d: Vector, mat_lib: dict[str, bpy.types.Material], n=14, k=1.0, kl=None) -> bpy.types.Object:
    u = Vector((1.0, 0.0, 0.0))
    v = d.cross(u).normalized()
    kl = k if kl is None else kl
    outer = [(a * kl, b * k) for a, b in ((0.000, 0.030), (0.055, 0.038), (0.095, 0.052), (0.114, 0.064))]
    lip = [(0.119 * kl, 0.062 * k)]
    inner = [(a * kl, b * k) for a, b in ((0.112, 0.054), (0.075, 0.036), (0.020, 0.020))]
    bm = bmesh.new()

    def ring(sv, r):
        return [bm.verts.new(throat + d * sv + (u * math.cos(math.tau * j / n) + v * math.sin(math.tau * j / n)) * r) for j in range(n)]

    rings = [(ring(sv, r), 0) for sv, r in outer] + [(ring(sv, r), 0) for sv, r in lip] + [(ring(sv, r), 1) for sv, r in inner]
    for (a, _), (b, mat_idx) in zip(rings, rings[1:]):
        for j in range(n):
            f = bm.faces.new((a[j], a[(j + 1) % n], b[(j + 1) % n], b[j]))
            f.material_index = mat_idx
    for (r, _), sv, is_in in ((rings[0], 0.0, False), (rings[-1], inner[-1][0], True)):
        c = bm.verts.new(throat + d * sv)
        for j in range(n):
            f = bm.faces.new((c, r[(j + 1) % n], r[j]))
            f.material_index = 1 if is_in else 0
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bm.calc_volume(signed=True) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    return to_object(name, bm, ["CyberAlloy", "CyberLiner"], mat_lib)


# ---- 4. Shared Watertight Welded Cabin Tub, Interior, Glass & Lightbars -------------------
def build_shared_cabin_and_glass(base_hull: bpy.types.Object, mat_lib: dict[str, bpy.types.Material]) -> tuple[bpy.types.Object, dict[str, bpy.types.Object]]:
    """
    Build all shared Standard-frame interior, glass, lightbars, and thruster hardware ONCE for
    cyber-base.glb (Leviathan composes these via exact affine CARRY at runtime!).
    """
    # Watertight cabin air cavity (for booleaning into body & intersecting with glass openings)
    cavity = copy_obj(base_hull, "shared_cavity")
    cavity.data.transform(Matrix.Translation((0.0, 0.30, 1.0)) @ Matrix.Diagonal((0.965, 0.985, 0.96, 1.0)) @ Matrix.Translation((0.0, -0.30, -1.0)))
    combine(cavity, prism("cabbox", [(1.40, 0.47), (1.40, 0.96), (2.06, 1.10), (2.06, 2.0), (CAB_BACK, 2.0), (CAB_BACK, 0.47)], "x", -1.2, 1.2, "CyberInterior", mat_lib), "INTERSECT")
    recolour(cavity, "CyberInterior", mat_lib)
    for t in well_cutters(BUILDS["standard"], mat_lib, 0.03, "cabtub"):
        combine(cavity, t, "DIFFERENCE")
    seal_and_orient(cavity)

    # Glass openings
    def plane_slab(name, plan, zf, n):
        bm = bmesh.new()
        top = [bm.verts.new(Vector((x, y, zf(y))) + n * 0.03) for x, y in plan]
        bot = [bm.verts.new(Vector((x, y, zf(y))) - n * 0.12) for x, y in plan]
        bm.faces.new(top)
        bm.faces.new(list(reversed(bot)))
        for i in range(len(plan)):
            bm.faces.new((top[i], bot[i], bot[(i + 1) % len(plan)], top[(i + 1) % len(plan)]))
        return solid(name, bm, "CyberCladding", mat_lib)

    def side_glass(name, y0, y1):
        top = lambda y: roof_edge_z(y) - WINDOW_DROP
        ys = [y0, y1] if not (y1 < PEAK_Y < y0) else [y0, PEAK_Y, y1]
        outline = [(y, top(y)) for y in ys] + [(y1, sill_z(y1)), (y0, sill_z(y0))]
        if abs(top(y0) - sill_z(y0)) < 0.02:
            outline = outline[:-1]
        return prism(name, outline, "x", -1.4, 1.4, "CyberCladding", mat_lib)

    tip = WINDOW_FRONT
    while roof_edge_z(tip) - WINDOW_DROP - sill_z(tip) < 0.004 and tip > 1.0:
        tip -= 0.005

    slabs = [
        plane_slab("screen", [(-SCREEN_HALF_FOOT, SCREEN_FOOT_Y - SCREEN_FOOT_SWEEP * SCREEN_HALF_FOOT), (0.0, SCREEN_FOOT_Y), (SCREEN_HALF_FOOT, SCREEN_FOOT_Y - SCREEN_FOOT_SWEEP * SCREEN_HALF_FOOT), (SCREEN_HALF_TOP, PEAK_Y + PEAK_BAR), (-SCREEN_HALF_TOP, PEAK_Y + PEAK_BAR)], front_z, FRONT_N),
        plane_slab("roof", [(-SCREEN_HALF_TOP, PEAK_Y - PEAK_BAR), (SCREEN_HALF_TOP, PEAK_Y - PEAK_BAR), (ROOF_HALF_BACK, ROOF_END - 0.004), (-ROOF_HALF_BACK, ROOF_END - 0.004)], deck_z, DECK_N),
        side_glass("frontdoor", tip, B_PILLAR[1]),
        side_glass("reardoor", B_PILLAR[0], WINDOW_BACK),
    ]

    glass_panes: list[bpy.types.Object] = []
    for s_ in slabs:
        pane = copy_obj(base_hull, "pane-" + s_.name)
        combine(pane, s_, "INTERSECT", keep=True)
        combine(pane, cavity, "DIFFERENCE", keep=True)
        if len(pane.data.polygons):
            recolour(pane, "CyberGlass", mat_lib)
            seal_and_orient(pane)
            symmetrize(pane)
            if len(pane.data.polygons):
                glass_panes.append(pane)
            else:
                remove_objects([pane])
        else:
            remove_objects([pane])

    # Keep slabs for body cutouts, attach to return dictionary? Better: rebuild slabs per build, remove here.
    remove_objects(slabs)

    # Full-width front DRL lightbar + recessed bumper headlamps + full-width rear ruby tail lightbar
    def slice_of_hull(name: str, grow: float, lo, hi, mat: str) -> bpy.types.Object:
        s = copy_obj(base_hull, name)
        combine(s, box(name + "box", (hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), [(a + b) / 2 for a, b in zip(lo, hi)], mat, mat_lib), "INTERSECT")
        return recolour(offset_solid(s, grow), mat, mat_lib)

    front_lamps = [slice_of_hull("lampbar", 0.0045, (-0.97, NOSE_Y - 0.40, 0.968), (0.97, NOSE_Y + 0.1, 0.992), "CyberHeadLamp")]
    # Lower bumper headlamps at exact V-angle
    front_ref = slice_of_hull("frontref", 0.014, (-1.3, NOSE_Y - 0.55, 0.36), (1.3, NOSE_Y + 0.2, 0.665), "CyberCladding")
    f_bvh = BVHTree.FromObject(front_ref, bpy.context.evaluated_depsgraph_get())

    def nose_y(x: float, z: float) -> float:
        hit = f_bvh.ray_cast(Vector((x, NOSE_Y + 1.0, z)), Vector((0.0, -1.0, 0.0)))
        return hit[0].y if hit[0] is not None else NOSE_Y

    for side in (-1, 1):
        x = side * 0.40
        zc = 0.575
        ya, yb = nose_y(x - 0.12, zc), nose_y(x + 0.12, zc)
        turn = math.atan2(yb - ya, 0.24)
        yc = nose_y(x, zc)
        front_lamps.append(box(f"headlamp{side}", (0.27, 0.03, 0.036), (x, yc - 0.035, zc), "CyberHeadLamp", mat_lib, (0.0, 0.0, turn)))
    remove_objects([front_ref])

    rear_lamps = [slice_of_hull("tailbar", 0.0045, (-0.99, TAIL_Y - 0.1, 1.286), (0.99, TAIL_Y + 0.08, 1.343), "CyberTailLamp")]

    # Shared cold-gas thruster bells (4 rear diffuser + 4 flush belly lift nozzles, exact CYBER_THRUSTER_SPEC!)
    thrusters: list[bpy.types.Object] = []
    rear_face = TAIL_FOOT_Y - 0.005
    up_from, up_to = rear_face + 0.425, rear_face
    diffuser_z = lambda y: 0.355 + (up_from - y) / (up_from - up_to) * 0.145
    d_rear = Vector((0.0, -math.cos(math.radians(20)), -math.sin(math.radians(20)))).normalized()
    for k, x in enumerate((-0.60, -0.20, 0.20, 0.60)):
        my = rear_face + 0.105
        mouth = Vector((x, my, diffuser_z(my) - 0.010))
        thrusters.append(bell_solid(f"bell{k}", mouth - d_rear * 0.114, d_rear, mat_lib, n=14))

    down = Vector((0.0, 0.0, -1.0))
    plate_lo = 0.395
    for k, (x, yy) in enumerate(((-0.60, 0.997), (0.60, 0.997), (-0.60, -0.889), (0.60, -0.889))):
        mouth = Vector((x, yy, plate_lo + 0.005))
        thrusters.append(bell_solid(f"lift{k}", mouth - down * (0.119 * 0.80), down, mat_lib, n=16, k=1.35, kl=0.80))

    shared = {
        "Shared_Window": shade_beveled_fold(join_objs("Shared_Window", glass_panes), smooth=False),
        "Shared_FrontLight": shade_beveled_fold(join_objs("Shared_FrontLight", front_lamps), smooth=False),
        "Shared_RearLight": shade_beveled_fold(join_objs("Shared_RearLight", rear_lamps), smooth=False),
        **cabin_furniture(mat_lib),
        "Shared_Thruster": shade_beveled_fold(join_objs("Shared_Thruster", thrusters), smooth=False),
    }
    return cavity, shared


def cabin_furniture(mat_lib):
    # Welded watertight interior cabin tub + crisp minimal furniture (no stray bars, clear driver eye!)
    interior: list[bpy.types.Object] = []
    trim_light: list[bpy.types.Object] = []
    seats: list[bpy.types.Object] = []
    driver_seat: list[bpy.types.Object] = []
    screen_parts: list[bpy.types.Object] = []

    # Welded lower cabin tub enclosure (watertight base pan + footwell bulkheads + rear bulkhead)
    tub = box("cyber-cabin-tub", (1.76, 2.28, 0.06), (0.0, 0.30, 0.48), "CyberInterior", mat_lib)
    interior.append(tub)
    interior.append(prism("dash", [(1.90, 1.100), (1.90, 1.128), (1.32, 1.062), (1.26, 1.050), (1.28, 1.030), (1.60, 1.045)], "x", -0.88, 0.88, "CyberInterior", mat_lib))
    trim_light.append(prism("dashlip", [(1.32, 1.062), (1.26, 1.050), (1.262, 1.064), (1.322, 1.073)], "x", -0.86, 0.86, "CyberInteriorLight", mat_lib))
    interior.append(box("dashblock", (0.80, 0.36, 0.22), (0.0, 1.42, 0.90), "CyberInterior", mat_lib))
    interior.append(box("dashstrip", (1.50, 0.010, 0.010), (0.0, 1.262, 1.040), "CyberHeadLamp", mat_lib))
    interior.append(box("console", (0.30, 1.30, 0.22), (0.0, 0.62, 0.61), "CyberInterior", mat_lib))
    seats.append(box("armrest", (0.26, 0.42, 0.05), (0.0, 0.42, 0.745), "CyberSeat", mat_lib))
    screen_parts.append(box("consolestripR", (0.008, 1.10, 0.008), (0.152, 0.66, 0.705), "CyberScreen", mat_lib))
    screen_parts.append(box("consolestripL", (0.008, 1.10, 0.008), (-0.152, 0.66, 0.705), "CyberScreen", mat_lib))
    interior.append(box("rearwindow", (1.10, 0.012, 0.30), (0.0, CAB_BACK + 0.012, 1.22), "CyberLiner", mat_lib))
    for zz, h in ((1.382, 0.024), (1.058, 0.024)):
        trim_light.append(box(f"rearframe_h_{zz}", (1.148, 0.014, h), (0.0, CAB_BACK + 0.014, zz), "CyberInteriorLight", mat_lib))
    # Butt the stiles against the rails instead of stacking their faces at the corners.
    for xx in (-0.562, 0.562):
        trim_light.append(box(f"rearframe_v_{xx}", (0.024, 0.014, 0.30), (xx, CAB_BACK + 0.014, 1.22), "CyberInteriorLight", mat_lib))
    for side in (-1, 1):
        # Follow the inward rake of the B-pillar, behind the ceramic border.
        trim_light.append(box(f"pillartrim{side}", (0.03, 0.09, 0.44), (side * 0.810, 0.12, 1.30), "CyberInteriorLight", mat_lib, (0.0, -side * 0.36, 0.0)))
        interior.append(box(f"doorcard{side}", (0.03, 1.10, 0.40), (side * 0.90, 0.26, 0.83), "CyberInterior", mat_lib))
        trim_light.append(box(f"doortop{side}", (0.03, 1.60, 0.05), (side * 0.91, 0.30, 1.055), "CyberInteriorLight", mat_lib))
        screen_parts.append(box(f"doorglow{side}", (0.008, 1.00, 0.008), (side * 0.884, 0.26, 0.99), "CyberScreen", mat_lib))
    screen_parts.append(box("screen", (0.40, 0.020, 0.24), (0.02, 1.215, 1.12), "CyberScreen", mat_lib, (-0.30, 0.0, 0.0)))
    for k, (at, sz) in enumerate((
        ((-0.42, 1.06, 1.005), (0.34, 0.03, 0.035)),
        ((-0.42, 1.06, 0.915), (0.24, 0.03, 0.03)),
        ((-0.575, 1.06, 0.96), (0.035, 0.03, 0.12)),
        ((-0.265, 1.06, 0.96), (0.035, 0.03, 0.12)),
    )):
        interior.append(box(f"yoke{k}", sz, at, "CyberInterior", mat_lib, (-0.35, 0.0, 0.0)))
    interior.append(box("column", (0.05, 0.22, 0.05), (-0.42, 1.17, 0.94), "CyberInterior", mat_lib, (0.35, 0.0, 0.0)))
    for x in (-0.42, 0.42):
        seats.append(box(f"squab{x}", (0.50, 0.50, 0.13), (x, 0.54, 0.62), "CyberSeat", mat_lib))
        is_driver = x < 0
        mat_s = "CyberDriverSeat" if is_driver else "CyberSeat"
        dst = driver_seat if is_driver else seats
        dst.append(box(f"back{x}", (0.48, 0.12, 0.62), (x, 0.25, 0.96), mat_s, mat_lib, (-0.16, 0.0, 0.0)))
        dst.append(box(f"rest{x}", (0.24, 0.09, 0.16), (x, 0.185, 1.33), mat_s, mat_lib, (-0.16, 0.0, 0.0)))
    seats.append(box("bench", (1.50, 0.48, 0.13), (0.0, -0.46, 0.62), "CyberSeat", mat_lib))
    seats.append(box("benchback", (1.50, 0.12, 0.56), (0.0, -0.74, 0.93), "CyberSeat", mat_lib, (-0.12, 0.0, 0.0)))
    for x in (-0.50, 0.0, 0.50):
        seats.append(box(f"benchrest{x}", (0.24, 0.08, 0.14), (x, -0.785, 1.25), "CyberSeat", mat_lib, (-0.12, 0.0, 0.0)))

    return {
        "Shared_Interior": shade_beveled_fold(join_objs("Shared_Interior", interior), smooth=False),
        "Shared_Trim": shade_beveled_fold(join_objs("Shared_Trim", trim_light), smooth=False),
        "Shared_Seats": shade_beveled_fold(join_objs("Shared_Seats", seats), smooth=False),
        "Shared_DriverSeat": shade_beveled_fold(join_objs("Shared_DriverSeat", driver_seat), smooth=False),
        "Shared_Screen": shade_beveled_fold(join_objs("Shared_Screen", screen_parts), smooth=False),
    }


def standard_proxy(level, materials, shared, cladding):
    """Build closed silhouettes. The skin adds four plain cylinders at distance."""
    spec = BUILDS["standard"]
    shell = build_base_hull(materials, proxy=True)
    for cutter in well_cutters(spec, materials):
        combine(shell, cutter, "DIFFERENCE")
    seal_and_orient(shell)
    parts = [shell]
    if level == 1:
        parts.extend(copy_obj(shared["Shared_" + name], "mid" + name)
                     for name in ("FrontLight", "RearLight"))
        parts.append(copy_obj(cladding, "midTrim"))
    else:
        # A single chevron keeps the lamp caps clear of each other at the nose.
        bar = [(x, 2.760 + d - FACE_V * abs(x)) for d, xs in
               ((-0.045, (-0.9, 0, 0.9)), (0.045, (0.9, 0, -0.9))) for x in xs]
        parts.append(prism("drl", bar, "z", 0.958, 0.998, "CyberHeadLamp", materials))
        parts.append(box("tail", (1.95, 0.06, 0.066), (0, -2.81, 1.31), "CyberTailLamp", materials))
    # Keep the glass outside the uncut metal proxy and mark the dark tonneau.
    for y0, y1, height, normal, material in [
        (0.40, 1.93, front_z, FRONT_N, "CyberGlass"),
        (ROOF_END, 0.35, deck_z, DECK_N, "CyberGlass"),
        (-2.81, ROOF_END - 0.012, deck_z, DECK_N, "CyberTonneau"),
    ]:
        pts = [Vector((s * (0.74 + 0.07 * abs(y)), y, height(y))) + normal * d
               for y in (y0, y1) for s in (-1, 1) for d in (-0.01, 0.006)]
        parts.append(hull_of("panel", pts, material, materials))
    for side in (-1, 1):
        pts = []
        for y in (1.43, PEAK_Y, WINDOW_BACK):
            for z in (sill_z(y), roof_edge_z(y) - WINDOW_DROP):
                hit = shell.ray_cast(Vector((side * 2, y, z)), Vector((-side, 0, 0)))[1]
                pts.extend([hit + Vector((side * d, 0, 0)) for d in (-0.014, 0.008)])
        parts.append(hull_of("glass", pts, "CyberGlass", materials))
    for part in parts:
        seal_and_orient(part)
    # Neither proxy has an interior. Opaque dark panels can share the static draw.
    for part in parts:
        for slot in part.material_slots:
            if slot.material.name in ("CyberGlass", "CyberTonneau"):
                slot.material = materials["CyberAlloy"]
    return join_objs(f"LOD{level}", parts)


# ---- 5. Per-Config Beveled-Fold Exterior Shell + Cladding + LOD1 / LOD2 -------------------
def build_config_body(
    cfg: str,
    base_hull: bpy.types.Object,
    base_cavity: bpy.types.Object,
    shared_nodes: dict[str, bpy.types.Object],
    mat_lib: dict[str, bpy.types.Material],
) -> tuple[bpy.types.Object, list[bpy.types.Object], audit_harness.TopologyAuditReport]:
    """
    Build one watertight Class-A continuous manifold exterior shell + deep-return trapezoidal
    arches + bumpers/sills + clean LOD1/LOD2 for `cfg`.
    """
    spec = BUILDS[cfg]
    W, H = spec["wide"], spec["tall"]
    carry_m, ka, kb = carry_matrix(spec)
    cy = lambda y: y * ka + kb

    hull = copy_obj(base_hull, f"hull_{cfg}")
    hull.data.transform(carry_m)
    hull.data.update()

    cavity = copy_obj(base_cavity, f"cavity_{cfg}")
    cavity.data.transform(carry_m)
    cavity.data.update()
    for t in well_cutters(spec, mat_lib, 0.03, "cabcut"):
        combine(cavity, t, "DIFFERENCE")

    bvh = BVHTree.FromObject(hull, bpy.context.evaluated_depsgraph_get())
    y_nose = cy(NOSE_Y)
    y_tail = cy(TAIL_Y)

    # Cut cabin cavity + glass openings + wheel wells out of the continuous manifold shell
    body = copy_obj(hull, f"cyber-manifold-{cfg}")
    combine(body, cavity, "DIFFERENCE")

    def plane_slab(name, plan, zf, n):
        bm = bmesh.new()
        top = [bm.verts.new(Vector((x, y, zf(y))) + n * 0.03) for x, y in plan]
        bot = [bm.verts.new(Vector((x, y, zf(y))) - n * 0.12) for x, y in plan]
        bm.faces.new(top)
        bm.faces.new(list(reversed(bot)))
        for i in range(len(plan)):
            bm.faces.new((top[i], bot[i], bot[(i + 1) % len(plan)], top[(i + 1) % len(plan)]))
        o = solid(name, bm, "CyberCladding", mat_lib)
        o.data.transform(carry_m)
        o.data.update()
        return o

    def side_glass(name, y0, y1):
        top = lambda y: roof_edge_z(y) - WINDOW_DROP
        ys = [y0, y1] if not (y1 < PEAK_Y < y0) else [y0, PEAK_Y, y1]
        outline = [(y, top(y)) for y in ys] + [(y1, sill_z(y1)), (y0, sill_z(y0))]
        if abs(top(y0) - sill_z(y0)) < 0.02:
            outline = outline[:-1]
        o = prism(name, outline, "x", -1.4, 1.4, "CyberCladding", mat_lib)
        o.data.transform(carry_m)
        o.data.update()
        return o

    tip = WINDOW_FRONT
    while roof_edge_z(tip) - WINDOW_DROP - sill_z(tip) < 0.004 and tip > 1.0:
        tip -= 0.005

    slabs = [
        plane_slab("sc", [(-SCREEN_HALF_FOOT, SCREEN_FOOT_Y - SCREEN_FOOT_SWEEP * SCREEN_HALF_FOOT), (0.0, SCREEN_FOOT_Y), (SCREEN_HALF_FOOT, SCREEN_FOOT_Y - SCREEN_FOOT_SWEEP * SCREEN_HALF_FOOT), (SCREEN_HALF_TOP, PEAK_Y + PEAK_BAR), (-SCREEN_HALF_TOP, PEAK_Y + PEAK_BAR)], front_z, FRONT_N),
        plane_slab("rf", [(-SCREEN_HALF_TOP, PEAK_Y - PEAK_BAR), (SCREEN_HALF_TOP, PEAK_Y - PEAK_BAR), (ROOF_HALF_BACK, ROOF_END - 0.004), (-ROOF_HALF_BACK, ROOF_END - 0.004)], deck_z, DECK_N),
        side_glass("fd", tip, B_PILLAR[1]),
        side_glass("rd", B_PILLAR[0], WINDOW_BACK),
    ]
    for sl in slabs:
        combine(body, sl, "DIFFERENCE")
    for wc in well_cutters(spec, mat_lib):
        combine(body, wc, "DIFFERENCE")

    # Recessed automotive door/frunk/tailgate shutlines stamped directly into the stainless flanks!
    stamp_recessed_shutlines(body, spec, ka, kb, mat_lib)

    # Flush belly thruster pockets on thruster-equipped configs
    if spec["bells"]:
        plate_lo = 0.395 * H
        for k, (x, yy) in enumerate(((-0.60 * W, 0.997), (0.60 * W, 0.997), (-0.60 * W, -0.889), (0.60 * W, -0.889))):
            # Give the plate a 4 mm return inside the body pocket to avoid coplanar walls.
            ring = [Vector((x + 0.102 * math.cos(a), yy + 0.102 * math.sin(a), z)) for z in (plate_lo - 0.02, 0.46 * H) for a in [math.tau * j / 16 for j in range(16)]]
            combine(body, hull_of(f"lp{k}", ring, "CyberLiner", mat_lib), "DIFFERENCE")

    seal_and_orient(body)
    symmetrize(body)

    # Class-A watertight manifold audit gate on the exterior shell!
    rep = audit_harness.audit_mesh_topology(body, require_watertight=True)
    print(f"CLASS-A AUDIT {rep.object_name}: passed={rep.passed} tris={rep.triangle_count} nm={rep.non_manifold_edges} bnd={rep.boundary_edges} flip={rep.flipped_faces} vol={rep.signed_volume:.3f}")
    if not rep.passed:
        raise SystemExit(f"Class-A exterior manifold audit failed for {cfg}: {rep.violations}")

    # Apply crisp face-area weighted normals across the press-brake bevel creases!
    shade_beveled_fold(body, smooth=True)
    body.name = "Body_Steel_0"

    # Cladding: deep-return arches + front bumper + rear diffuser bumper + rockers + belly plate
    cladding: list[bpy.types.Object] = []

    def floor_z(y: float, side: int) -> float:
        hit = bvh.ray_cast(Vector((side * 0.80 * W, y, -3.0)), Vector((0.0, 0.0, 1.0)))
        return hit[0].z if hit[0] is not None else 0.0

    def clip_to_floor(pts, side):
        out = list(pts)
        for end in (0, -1):
            while len(out) > 2:
                a = out[end]
                b = out[end + 1] if end == 0 else out[end - 1]
                fa, fb = floor_z(a[0], side), floor_z(b[0], side)
                if a[1] >= fa - 1e-3:
                    break
                if b[1] < fb:
                    out.pop(end)
                    continue
                t = (fa - a[1]) / ((b[1] - a[1]) - (fb - fa) + 1e-9)
                out[end] = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
                break
        return out

    def clip_to_body(pts, side):
        def inside(p):
            hit = bvh.ray_cast(Vector((side * 0.80 * W, p[0], -3.0)), Vector((0.0, 0.0, 1.0)))
            return hit[0] is not None and p[1] >= hit[0].z

        dense = [pts[0]]
        for a, b in zip(pts, pts[1:]):
            m = max(1, int(math.dist(a, b) / 0.008))
            dense += [(a[0] + (b[0] - a[0]) * j / m, a[1] + (b[1] - a[1]) * j / m) for j in range(1, m + 1)]
        while len(dense) > 2 and not inside(dense[0]):
            dense.pop(0)
        while len(dense) > 2 and not inside(dense[-1]):
            dense.pop()
        keep = [p for p in pts if dense[0][0] < p[0] < dense[-1][0] and inside(p)]
        return [dense[0]] + keep + [dense[-1]]

    for i, (y, which, ky) in enumerate(spec["axles"]):
        for side in (-1, 1):
            if which == "shared" and i > 0 and spec["axles"][i - 1][1] == "shared":
                continue
            pts = clip_to_body(well_outline(spec, y, which, ky, chamfer="full"), side) if spec.get("chamfer") else clip_to_floor(well_outline(spec, y, which, ky), side)
            hub = (y, spec["hub"]) if which != "shared" else ((spec["shared"][0][0] + spec["shared"][-1][0]) / 2, spec["hub"])
            cladding.append(build_arch_band(f"arch{i}{side}", pts, side, hub, spec, bvh, y_nose, y_tail, mat_lib))

    # Front lower matte bumper with recessed headlamp pockets
    front_b = copy_obj(hull, "frontbumper")
    combine(front_b, box("fbox", (2.6 * W, 0.55 * ka + 0.2, 0.305 * H), (0.0, y_nose - 0.275 * ka + 0.1, 0.5125 * H), "CyberCladding", mat_lib), "INTERSECT")
    recolour(offset_solid(front_b, 0.014), "CyberCladding", mat_lib)
    fb_bvh = BVHTree.FromObject(front_b, bpy.context.evaluated_depsgraph_get())
    for side in (-1, 1):
        x = side * 0.40 * W
        zc = 0.575 * H
        def ny(xx):
            h = fb_bvh.ray_cast(Vector((xx, y_nose + 1.0, zc)), Vector((0.0, -1.0, 0.0)))
            return h[0].y if h[0] is not None else y_nose
        ya, yb = ny(x - 0.12), ny(x + 0.12)
        turn = math.atan2(yb - ya, 0.24)
        combine(front_b, box(f"fp{side}", (0.30 * W, 0.10, 0.058 * H), (x, ny(x), zc), "CyberLiner", mat_lib, (0.0, 0.0, turn)), "DIFFERENCE")
    cladding.append(front_b)

    # Rear diffuser bumper + 5 strakes (+ diffuser pockets on thruster builds)
    rear_face = cy(TAIL_FOOT_Y) - 0.005
    up_from, up_to = rear_face + 0.425, rear_face
    diffuser_z = lambda y: (0.355 + (up_from - y) / (up_from - up_to) * 0.145) * H
    rear_b = prism("rearbumper", [(rear_face + 0.585, 0.355 * H), (up_from, 0.355 * H), (up_to, 0.50 * H), (up_to, 0.735 * H), (rear_face + 0.075, 0.765 * H), (rear_face + 0.585, 0.745 * H)], "x", -0.975 * W, 0.975 * W, "CyberCladding", mat_lib)
    for k, x in enumerate((-0.80 * W, -0.40 * W, 0.0, 0.40 * W, 0.80 * W)):
        # End the outer strakes before the wheel cut, clear of its planar return.
        end = up_from - 0.006 if k in (0, 4) else up_from + 0.02
        fin = [(end, 0.36 * H), (rear_face + 0.035, 0.405 * H), (rear_face + 0.013, 0.43 * H), (rear_face + 0.013, diffuser_z(rear_face + 0.013) + 0.02), (end, diffuser_z(end) + 0.02)]
        cladding.append(prism(f"strake{k}", fin, "x", x - 0.011, x + 0.011, "CyberCladding", mat_lib))
    if spec["bells"]:
        d_r = Vector((0.0, -math.cos(math.radians(20)), -math.sin(math.radians(20)))).normalized()
        u_r, v_r = Vector((1.0, 0.0, 0.0)), d_r.cross(Vector((1.0, 0.0, 0.0))).normalized()
        for k, x in enumerate((-0.60 * W, -0.20 * W, 0.20 * W, 0.60 * W)):
            my = rear_face + 0.105
            mouth = Vector((x, my, diffuser_z(my) - 0.010))
            pts_p = [mouth + d_r * sv + (u_r * math.cos(a) + v_r * math.sin(a)) * 0.074 for sv in (-0.16, 0.06) for a in [math.tau * j / 16 for j in range(16)]]
            combine(rear_b, hull_of(f"rp{k}", pts_p, "CyberLiner", mat_lib), "DIFFERENCE")
    if not spec.get("chamfer"):
        for y, which, ky in spec["axles"]:
            if y > 0:
                continue
            edge = min(p[0] for p in well_outline(spec, y, which, ky))
            for side in (-1, 1):
                tri = [(side * 0.80 * W, edge + 0.02), (side * 1.4 * W, edge + 0.02), (side * 1.4 * W, edge - 0.28)]
                if side < 0:
                    tri.reverse()
                combine(rear_b, prism("taper", tri, "z", 0.0, 1.2 * H, "CyberCladding", mat_lib), "DIFFERENCE", folded=True)
    cladding.append(rear_b)

    # Sills & armored belly plate
    ys_sorted = sorted([a[0] for a in spec["axles"]], reverse=True)
    for side in (-1, 1):
        for a, b in zip(ys_sorted, ys_sorted[1:]):
            sill = box(f"sill{side}{a}", (0.10, a - b, 0.12), (side * 0.955 * W, 0.5 * (a + b), 0.40 * H), "CyberCladding", mat_lib)
            for c in well_cutters(spec, mat_lib, 0.01, "sc"):
                combine(sill, c, "DIFFERENCE")
            if len(sill.data.polygons):
                cladding.append(sill)

    outlines = [well_outline(spec, y, w, k) for y, w, k in spec["axles"]]
    front_back = min(p[0] for p in outlines[0])
    rear_front = max(max(p[0] for p in o) for o in outlines[1:])
    plate_lo, plate_hi = 0.395 * H, 0.428 * H
    y0, y1 = rear_front + 0.05, front_back - 0.05
    plate = hull_of("bellyplate", [Vector((sx * xw, yy, zz)) for sx in (-1, 1) for (xw, yy, zz) in ((0.90 * W, y0, plate_hi), (0.90 * W, y1, plate_hi), (0.88 * W, y0 + 0.02, plate_lo), (0.88 * W, y1 - 0.02, plate_lo))], "CyberCladding", mat_lib)
    if spec["bells"]:
        for k, (x, yy) in enumerate(((-0.60 * W, 0.997), (0.60 * W, 0.997), (-0.60 * W, -0.889), (0.60 * W, -0.889))):
            ring = [Vector((x + 0.098 * math.cos(a), yy + 0.098 * math.sin(a), z)) for z in (plate_lo - 0.02, 0.46 * H) for a in [math.tau * j / 16 for j in range(16)]]
            combine(plate, hull_of(f"bp{k}", ring, "CyberLiner", mat_lib), "DIFFERENCE")
    cladding.append(plate)

    # Clear any non-arch cladding where wheel wells reach
    clears = well_cutters(spec, mat_lib, 0.02, "cl")
    keep_clad = []
    for o in cladding:
        if o.name.startswith("arch"):
            keep_clad.append(o)
            continue
        lo = Vector([min(v.co[i] for v in o.data.vertices) for i in range(3)])
        hi = Vector([max(v.co[i] for v in o.data.vertices) for i in range(3)])
        for t in clears:
            tl = Vector([min(v.co[i] for v in t.data.vertices) for i in range(3)])
            th = Vector([max(v.co[i] for v in t.data.vertices) for i in range(3)])
            if all(lo[i] < th[i] and hi[i] > tl[i] for i in range(3)):
                combine(o, t, "DIFFERENCE", keep=True)
        if len(o.data.polygons):
            keep_clad.append(o)
        else:
            remove_objects([o])
    remove_objects(clears)

    for part in keep_clad:
        seal_and_orient(part)
    cladding_obj = shade_beveled_fold(join_objs("Body_Cladding_0", keep_clad), smooth=False)

    # Build clean authored LOD1 (<= 2,200 tris) and LOD2 (<= 460 tris) from hull + lights + cladding
    def build_lod(level: int, target_tris: int) -> bpy.types.Object:
        # Clean exterior proxy: simplified hull + lightbars + glass + cladding
        parts_l = [
            copy_obj(body, f"l{level}_steel"),
            copy_obj(cladding_obj, f"l{level}_clad"),
            copy_obj(shared_nodes["Shared_Window"], f"l{level}_win"),
            copy_obj(shared_nodes["Shared_FrontLight"], f"l{level}_fl"),
            copy_obj(shared_nodes["Shared_RearLight"], f"l{level}_rl"),
        ]
        # Carry shared glass/lights on Leviathan so LOD1/LOD2 have exact Leviathan dimensions!
        if cfg == "leviathan":
            for p in parts_l[2:]:
                p.data.transform(carry_m)
                p.data.update()
        # Decimate steel & cladding only so thin lightbars never collapse
        cur_steel = sum(len(p.vertices) - 2 for p in parts_l[0].data.polygons)
        cur_clad = sum(len(p.vertices) - 2 for p in parts_l[1].data.polygons)
        other_t = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in parts_l[2:])
        rem = max(120, target_tris - other_t)
        if cur_steel + cur_clad > rem:
            ratio = max(0.06, rem / max(1, cur_steel + cur_clad))
            for o in parts_l[:2]:
                dec = o.modifiers.new("dec", "DECIMATE")
                dec.ratio = ratio
                apply_mods(o)
        if level == 2:
            # Also lightly simplify glass on LOD2 if needed
            tot = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in parts_l)
            if tot > target_tris:
                dec = parts_l[2].modifiers.new("dec", "DECIMATE")
                dec.ratio = max(0.25, (target_tris - 180) / max(1, tot))
                apply_mods(parts_l[2])
        lod_mesh = join_objs(f"LOD{level}", parts_l)
        lod_mesh.data.validate(clean_customdata=False)
        for p in lod_mesh.data.polygons:
            p.use_smooth = False
        return lod_mesh

    if cfg == "standard":
        lod1, lod2 = [standard_proxy(level, mat_lib, shared_nodes, cladding_obj) for level in (1, 2)]
    else:
        lod1 = build_lod(1, 2100)
        lod2 = build_lod(2, 440)
    remove_objects([hull])

    # Group LOD0 parts under canonical `LOD0` parent empty? No: export flat top-level mesh nodes
    # `LOD0_Steel`, `LOD0_Cladding`, `LOD1`, `LOD2` (unrotated, unscaled) so every GLB is tiny & flat!
    body.name = "LOD0_Steel"
    cladding_obj.name = "LOD0_Cladding"
    return body, [body, cladding_obj, lod1, lod2], rep


# ---- 6. Fleet Tire Standard Wheels (Rule 10: zero double-stacking!) -----------------------
def spin_profile(name: str, prof: list[tuple[float, float]], segs: int, mat: str, mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    bm = bmesh.new()
    rings = []
    for k in range(segs):
        a = k / segs * math.tau
        ca, sa = math.cos(a), math.sin(a)
        rings.append([bm.verts.new((x, r * sa, r * ca)) for r, x in prof])
    m = len(prof)
    for k in range(segs):
        r0, r1 = rings[k], rings[(k + 1) % segs]
        for i in range(m - 1):
            bm.faces.new((r0[i], r0[i + 1], r1[i + 1], r1[i]))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    # A profile ending on the axle collapses to a single wire after welding.
    bmesh.ops.delete(bm, geom=[e for e in bm.edges if e.is_wire], context="EDGES")
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bm.calc_volume(signed=True) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    return to_object(name, bm, [mat], mat_lib)


def build_cyber_wheel(style: str, mat_lib: dict[str, bpy.types.Material]) -> list[bpy.types.Object]:
    """
    Build canonical Cyber wheel centered at origin, axle along +X, outer face toward +X (matching
    CyberSkin.ts: left side flips PI around Y so +X faces outward on both sides!).
      - 'aero':   Standard road wheel (R=0.45 m, half_w=0.152 m), 100% smooth carcass for unified
                  procedural tyre TSL shader (zero 3D tread lugs!) + 7-spoke geometric aero cover.
      - 'hybrid': Behemoth & Leviathan off-road wheel (R=0.45 m, half_w=0.175 m), smooth crown for
                  unified procedural tyre TSL shader + coarse macro outer-shoulder sidewall lugs ONLY
                  (Rule 10: zero double-stacking!) + rugged 6-spoke beadlock rim.
    Returns [Wheel_Spin, Wheel_Caliper] (canonical names consumed by CyberSkin.ts).
    """
    R = 0.45
    hw = 0.152 if style == "aero" else 0.175
    rim = 0.258 if style == "aero" else 0.228
    segs = 64

    # Smooth vulcanized tire carcass (zero crown 3D lugs -> zero double-stacking with showroom.ts!)
    tyre_prof = [
        (rim, -hw * 0.82),
        (rim + 0.022, -hw * 0.94),
        (R * 0.78, -hw * 1.02),
        (R * 0.93, -hw * 0.99),
        (R * 0.985, -hw * 0.89),
        (R, -hw * 0.74),
        (R, hw * 0.74),
        (R * 0.985, hw * 0.89),
        (R * 0.93, hw * 0.99),
        (R * 0.78, hw * 1.02),
        (rim + 0.055, hw * 1.014),
        (rim + 0.050, hw * 1.036),
        (rim + 0.045, hw * 1.014),
        (rim + 0.022, hw * 0.94),
        (rim, hw * 0.82),
        (rim, -hw * 0.82),
    ]
    tyre = spin_profile("tyre", tyre_prof, segs, "CyberTyre", mat_lib)
    for p in tyre.data.polygons:
        p.use_smooth = True
    spin_parts = [tyre]

    if style == "hybrid":
        # Rule 10 Hybrid: macro outer-shoulder sidewall buttress lugs ONLY (crown stays 100% smooth!)
        count = 16
        pitch = R * math.tau / count
        for k in range(count):
            for sgn in (-1, 1):
                half = 0.0 if sgn > 0 else 0.5
                deep = R * (0.14 if k % 2 == 0 else 0.095)
                lug = box(
                    f"shlug{k}{sgn}",
                    (0.028, pitch * 0.42, deep),
                    (sgn * hw * 0.985, 0.0, R * 0.955 - deep * 0.44),
                    "CyberTyre",
                    mat_lib,
                    (0.0, -sgn * 0.14, 0.0),
                )
                lug.data.transform(Matrix.Rotation((k + half) / count * math.tau, 4, "X"))
                spin_parts.append(lug)

    # Outer face sits at +hw * 0.82!
    face = hw * 0.82
    barrel = spin_profile("barrel", [(rim, -hw * 0.82), (rim - 0.022, -hw * 0.70), (rim - 0.026, face - 0.045), (rim - 0.010, face - 0.010), (rim, face), (rim, -hw * 0.82)], 24, "CyberAlloy", mat_lib)
    dish = spin_profile("dish", [(rim - 0.026, face - 0.045), (rim * 0.52, face - 0.095), (0.085, face - 0.075), (0.0, face - 0.065), (0.0, face - 0.090), (rim - 0.026, face - 0.065), (rim - 0.026, face - 0.045)], 24, "CyberLiner", mat_lib)
    spin_parts.extend([barrel, dish])

    # Ventilated brake rotor inside barrel
    rotor = spin_profile("rotor", [(0.065, face - 0.115), (0.195, face - 0.115), (0.195, face - 0.090), (0.065, face - 0.090), (0.065, face - 0.115)], 20, "CyberRotor", mat_lib)
    spin_parts.append(rotor)

    if style == "aero":
        # Broad folded vanes with a brushed leading facet and a recessed hub.
        lip = spin_profile("lip", [(0.235, face), (0.242, face + 0.01),
                                   (0.258, face + 0.004), (0.257, face - 0.012), (0.235, face)],
                           56, "CyberAlloy", mat_lib)
        spin_parts.append(lip)
        # Narrow turned rim edge. The tire crown itself stays smooth.
        edge = spin_profile("diamond cut", [(0.245, face + 0.008), (0.246, face + 0.012),
                                            (0.251, face + 0.010), (0.250, face + 0.006),
                                            (0.245, face + 0.008)], 64, "CyberRotor", mat_lib)
        spin_parts.append(edge)
        for k in range(7):
            angle = k * math.tau / 7
            blade = prism("blade", [(-0.021, 0.042), (-0.042, 0.214), (-0.018, 0.245),
                                    (0.069, 0.238), (0.025, 0.084), (0.018, 0.042)],
                          "x", face - 0.022, face, "CyberAlloy", mat_lib)
            for v in blade.data.vertices:
                v.co.x += 0.085 * (v.co.z - 0.1) - 0.105 * v.co.y
            bevel = blade.modifiers.new("Machined edge", "BEVEL")
            bevel.width, bevel.segments = 0.0025, 2
            apply_mods(blade)
            shade_beveled_fold(blade, smooth=True)
            blade.data.transform(Matrix.Rotation(angle, 4, "X"))
            spin_parts.append(blade)
        cap = spin_profile("cap", [(0, face + 0.010), (0.055, face + 0.010),
                                   (0.066, face + 0.005), (0.074, face - 0.02),
                                   (0, face - 0.02), (0, face + 0.010)], 7, "CyberCladding", mat_lib)
        spin_parts.append(cap)
        for k in range(6):
            bolt = spin_profile("fastener", [(0, 0.14), (0.006, 0.14), (0.009, 0.137),
                                             (0.009, 0.130), (0, 0.130), (0, 0.14)], 6, "CyberRotor", mat_lib)
            bolt.data.transform(Matrix.Rotation(k * math.tau / 6, 4, "X") @ Matrix.Translation((0, 0, 0.04)))
            spin_parts.append(bolt)
    else:
        # Rugged 6-twin-spoke beadlock rim + beadlock ring + 12 bolts
        ring = spin_profile("beadlock", [(rim - 0.026, face - 0.016), (rim - 0.024, face + 0.010), (rim + 0.016, face + 0.010), (rim + 0.018, face - 0.008), (rim - 0.026, face - 0.016)], 24, "CyberCladding", mat_lib)
        spin_parts.append(ring)
        for k in range(6):
            for tw in (-1, 1):
                sp = box(f"sp{k}{tw}", (0.036, 0.026, rim - 0.068), (face - 0.032, tw * 0.028, 0.060 + (rim - 0.068) * 0.5), "CyberAlloy", mat_lib, (tw * -0.08, 0.16, 0.0))
                sp.data.transform(Matrix.Rotation(k / 6.0 * math.tau, 4, "X"))
                spin_parts.append(sp)
        for k in range(12):
            bt = box(f"bolt{k}", (0.012, 0.012, 0.012), (face + 0.012, 0.0, rim - 0.004), "CyberRotor", mat_lib)
            bt.data.transform(Matrix.Rotation(k / 12.0 * math.tau, 4, "X"))
            spin_parts.append(bt)
        cap = spin_profile("cap", [(0.0, face + 0.006), (0.062, face + 0.002), (0.068, face - 0.024), (0.0, face - 0.024), (0.0, face + 0.006)], 6, "CyberCladding", mat_lib)
        spin_parts.append(cap)

    wheel_spin = join_objs("Wheel_Spin", spin_parts)
    # Stationary brake caliper (red CyberAccent, does not spin!)
    caliper = box("Wheel_Caliper", (0.056, 0.135, 0.082), (face - 0.102, -0.158, 0.035), "CyberAccent", mat_lib, (0.22, 0.0, 0.0))
    return [wheel_spin, caliper]


# ---- 7. Main Export Pipeline & 6-Panel Zebra-Stripe Audit Sheet ---------------------------
def export_standard(shared, parts, wheel, spec, measurements):
    """Validate and pack Standard separately from the original raw comparison exports."""
    import studio

    body = list(shared.values()) + parts[:2]
    assembled = studio.assembled(body, wheel, spec)
    bundle = body + wheel + parts[2:]
    _, reports, errors = audit_harness.audit_objects(bundle)
    counts = {r.object_name: r.triangle_count for r in reports}
    # Count four wheel instances, not just the single exported template.
    # CyberSkin adds four cylinders with 8 and 6 segments to its distant meshes.
    totals = [sum(counts[obj.name] for obj in body) + 4 * sum(counts[obj.name] for obj in wheel),
              counts["LOD1"] + 4 * 8 * 4, counts["LOD2"] + 4 * 6 * 4]
    overlaps = []
    for level, (objects, limit) in enumerate(zip((assembled, [parts[2]], [parts[3]]), (35000, 2500, 500))):
        hits = audit_harness.coplanar_overlaps(objects)
        overlaps.append(len(hits))
        if hits:
            errors.append(f"LOD{level} coplanar overlaps: {len(hits)}, examples {hits[:5]}")
        if totals[level] > limit:
            errors.append(f"LOD{level} {totals[level]} triangles exceeds {limit}")
    dimensions = measurements(body, assembled[len(body):])
    print("CYBER DIMENSIONS (mm)", dimensions, flush=True)
    report = dict(meshes=[r.to_dict() for r in reports], triangles=totals, coplanar=overlaps,
                  dimensions_mm=dimensions, errors=errors)
    audit_path = OUT_DIR / "topology.json"
    audit_path.write_text(json.dumps(report, indent=2) + "\n")
    print("CYBER TOPOLOGY", totals, "coplanar", overlaps, "errors", errors, flush=True)
    if errors:
        raise RuntimeError("Cyber review failed topology or triangle limits")

    for group in (body, wheel, [parts[2]], [parts[3]]):
        auto_cage.bake_micro_ao(group)
    gate = SCRIPT_DIR.parents[3] / "tools" / "check-shipped-assets.mjs"
    with tempfile.TemporaryDirectory(dir=OUT_DIR) as stage:
        source = Path(stage) / "source.glb"
        packed = Path(stage) / "cyber-base.glb"
        auto_cage.export_glb_bundle(bundle, source, name="cyber-base")
        subprocess.run([arg("--gltfpack", "gltfpack"), "-i", str(source), "-o", str(packed),
                        "-cc", "-ce", "ext", "-kn", "-km", "-kv", "-vp", "16", "-vn", "12"],
                       check=True, timeout=60)
        subprocess.run(["node", str(gate), "--vehicle", str(packed)], check=True)
        packed.replace(OUT_DIR / packed.name)
    if "--studio" in argv:
        studio.render(assembled, OUT_DIR, draft="--draft" in argv)


def main() -> None:
    clear_scene()
    mat_lib = init_materials()
    if "--runtime" in argv or "--review" in argv:
        import standard
        runtime = "--runtime" in argv
        if runtime and ("--review" in argv or "--studio" in argv):
            raise ValueError("Studio tread is for review only")
        standard.build(sys.modules[__name__], mat_lib, runtime)
        return
    audit_results: list[dict] = []
    stats: list[auto_cage.GlbExportStat] = []

    base_hull = build_base_hull(mat_lib)
    base_cavity, shared_nodes = build_shared_cabin_and_glass(base_hull, mat_lib)

    # Audit watertight interior cabin tub directly!
    cabin_rep = audit_harness.audit_mesh_topology(base_cavity, require_watertight=True)
    audit_results.append(cabin_rep.to_dict())
    print(f"CLASS-A AUDIT cyber-cabin-cavity: passed={cabin_rep.passed} tris={cabin_rep.triangle_count} nm={cabin_rep.non_manifold_edges} bnd={cabin_rep.boundary_edges} flip={cabin_rep.flipped_faces} vol={cabin_rep.signed_volume:.3f}")
    if not cabin_rep.passed:
        raise SystemExit(f"Class-A cabin cavity audit failed: {cabin_rep.violations}")

    # Export each build sequentially so canonical node names (`LOD0_Steel`, `LOD0_Cladding`, `LOD1`, `LOD2`, `Wheel_Spin`, `Wheel_Caliper`)
    # have ZERO Blender `.001/.002` suffixes!
    for cfg in ("standard", "behemoth", "tracks", "leviathan"):
        steel_obj, cfg_objs, rep = build_config_body(cfg, base_hull, base_cavity, shared_nodes, mat_lib)
        audit_results.append(rep.to_dict())

        if cfg == "standard":
            aero_wheel = build_cyber_wheel("aero", mat_lib)
            base_bundle = list(shared_nodes.values()) + cfg_objs + aero_wheel
            stats.append(auto_cage.export_glb_bundle(base_bundle, OUT_DIR / "cyber-base.glb", name="cyber-base"))

            # Render 6-panel Zebra-Stripe + 4-View Ortho Audit Sheet on Standard Class-A Cyber!
            if AUDIT_SHEET:
                spec_s = BUILDS["standard"]
                wheel_copies: list[bpy.types.Object] = []
                for ay, _, _ in spec_s["axles"]:
                    for side in (-1, 1):
                        for wp in aero_wheel:
                            wc = wp.copy()
                            wc.data = wp.data
                            bpy.context.scene.collection.objects.link(wc)
                            wc.matrix_world = Matrix.Translation((side * spec_s["hub_x"], ay, spec_s["hub"])) @ Matrix.Rotation(0.0 if side > 0 else math.pi, 4, "Z")
                            wheel_copies.append(wc)
                audit_targets = [
                    steel_obj,
                    cfg_objs[1],  # LOD0_Cladding
                    shared_nodes["Shared_Window"],
                    shared_nodes["Shared_FrontLight"],
                    shared_nodes["Shared_RearLight"],
                    shared_nodes["Shared_Interior"],
                    shared_nodes["Shared_Seats"],
                ] + wheel_copies
                target_set = set(audit_targets)
                for o in bpy.data.objects:
                    o.hide_render = o not in target_set
                res = audit_harness.render_audit_sheet(
                    audit_targets,
                    AUDIT_SHEET,
                    panel_size=(640, 400),
                    samples=16,
                    zebra_frequency=22.0,
                )
                print("ZEBRA AUDIT SHEET:", str(res))
                remove_objects(wheel_copies)

            remove_objects(cfg_objs + aero_wheel)
        elif cfg == "behemoth":
            hybrid_wheel = build_cyber_wheel("hybrid", mat_lib)
            delta_bundle = cfg_objs + hybrid_wheel
            stats.append(auto_cage.export_glb_bundle(delta_bundle, OUT_DIR / "cyber-delta-behemoth.glb", name="cyber-delta-behemoth"))
            remove_objects(delta_bundle)
        else:
            stats.append(auto_cage.export_glb_bundle(cfg_objs, OUT_DIR / f"cyber-delta-{cfg}.glb", name=f"cyber-delta-{cfg}"))
            remove_objects(cfg_objs)

    total_raw = sum(s.raw_bytes for s in stats)
    total_gz = sum(s.gzip_bytes for s in stats)
    print("\n=== CYBER MODULAR GLB EXPORT SUMMARY ===")
    for st in stats:
        print(f"  {st.name:26s} raw={st.raw_bytes/1024:6.1f} KiB  gz={st.gzip_bytes/1024:6.1f} KiB  tris={st.triangle_count:6d}  ok={st.within_budget}")
        if not st.within_budget:
            raise SystemExit(f"GLB {st.name} exceeds 1.0 MiB limit: {st.raw_bytes} bytes")
    print(f"  TOTAL CYBER MODULAR GLBS:  raw={total_raw/1024:6.1f} KiB ({total_raw/1024/1024:.2f} MiB)  gz={total_gz/1024:6.1f} KiB ({total_gz/1024/1024:.2f} MiB)")

    (OUT_DIR / "cyber-audit.json").write_text(json.dumps({"audit": audit_results, "glbs": [s.__dict__ for s in stats]}, indent=2))
    print("CYBER CLASS-A DONE")


if __name__ == "__main__":
    main()
