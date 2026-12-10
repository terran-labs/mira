"""
Class-A Continuous Manifold Omega Builder & Modular Base/Delta GLB Exporter (#451).

Replaces the legacy disconnected multi-sheet Omega build with:
  1. ONE continuous watertight manifold quad-SubD exterior body shell (`AutoCage`) with
     recessed `inset_panel_shutline` door/hood/tailgate seams, wider sculpted outer hood flares,
     crisp styling creases, closed front bumper corners, closed watertight wheel wells, refined
     mudflaps, sculpted overhanging rear roof ridge, and rimless front convertible opening with
     intact overhead transverse crossmember + center longitudinal crossmember.
  2. ONE continuous watertight welded inner cabin tub (floorpan, firewall, under-hood bulkhead,
     inner wheel houses, belt sills, cargo bulkhead) with zero missing faces or daylight seams.
  3. Zero hanging front skid flap (flush upward-sweeping contoured under-bumper skid) and zero
     floating vertical door-seam bars.
  4. Modular Base + Config-Delta GLB architecture (`omega-base.glb` + lightweight
     `omega-delta-offroad.glb`, `omega-delta-tracks.glb`, `omega-delta-6x6.glb`) cutting raw
     Omega GLB footprint by ~1.8-2.1 MiB while keeping every file well below 1.0 MiB.
  5. Blocking `audit_harness.py` Class-A topology gate (`non_manifold == 0`, `boundary == 0`,
     `flipped == 0`, positive signed volume) + 6-panel Zebra-Stripe & 4-View Ortho audit sheet.

Usage:
  blender -b --python src/vehicles/omega/blender/omega_class_a.py -- \\
      --out public/models/vehicles [--audit-sheet /private/tmp/mira451-omega-zebra-audit.png] \\
      [--option-c-wheel /private/tmp/mira451-wheel-option-c.glb]
"""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import sys

import bpy
import bmesh
from mathutils import Euler, Matrix, Vector
import numpy as np

# Import our shared Class-A toolkit from src/vehicles/blender/
SCRIPT_DIR = Path(__file__).resolve().parent
TOOLKIT_DIR = SCRIPT_DIR.parent.parent / "blender"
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


OUT_DIR = Path(arg("--out", "/private/tmp/mira451-glbs"))
AUDIT_SHEET = arg("--audit-sheet", "")
OPTION_C_WHEEL_OUT = arg("--option-c-wheel", "")
OUT_DIR.mkdir(parents=True, exist_ok=True)


# ---- Vehicle dimensions (Blender space: +X right, +Y forward, +Z up; origin 0.95 m above ground) ----
GROUND = -0.95
W = 1.02
FRONT = 2.49
BUMPER_Y = 2.46
FACE_Y = 2.41
XF = 0.57
NOSE_PLAN = [
    (2.05, W),
    (2.15, 1.00),
    (2.20, 0.925),
    (2.25, 0.825),
    (2.30, 0.73),
    (2.35, 0.64),
    (FACE_Y, XF),
]
CHAMFER_Y = NOSE_PLAN[0][0]
RC = 0.06
SILL = -0.55
Z_BC = -0.38
ROCKER_LO = -0.60
BELT = 0.465
KICK = 0.53
BUMPER_TOP = 0.0
REAR_BUMPER_TOP = 0.008
BAR_LO = 0.05
BAR_HI = 0.236
BAR_Z = 0.5 * (BAR_LO + BAR_HI)
HOOD_Y0 = 1.12
SCREEN = ((1.12, 0.50), (0.715, 0.915))
ROOF_Y0 = 0.72
GATE_TOP = 0.52
BOW = (-0.217, -0.317)
BAYS = [(BOW[0] + 0.837, BOW[0]), (BOW[1], BOW[1] - 0.837)]
CREASE = 0.40
SPARE_Z = 0.285
FRONT_DOOR = (0.972, -0.18)
REAR_DOOR = (-0.19, -1.11)
A_FOOT, A_HEAD = 0.80, 0.64

CROWN_PTS = [
    (0.0, 0.945),
    (0.094, 0.960),
    (0.164, 0.970),
    (0.251, 0.982),
    (0.425, 0.993),
    (0.53, 0.995),
    (0.634, 0.990),
    (0.739, 0.982),
    (0.843, 0.972),
    (0.948, 0.958),
    (1.0, 0.948),
]
STOCK_SPAN = 2.87

LOWER_D = [
    (-0.62, 0.175),
    (-0.50, 0.132),
    (-0.40, 0.088),
    (-0.30, 0.054),
    (-0.20, 0.030),
    (-0.10, 0.008),
    (0.03, 0.0),
    (0.20, 0.006),
    (0.30, 0.016),
    (0.35, 0.026),
    (CREASE, 0.042),
]
UPPER_D = [
    (CREASE, 0.042),
    (0.43, 0.072),
    (0.45, 0.093),
    (BELT, 0.118),
    (KICK, 0.140),
    (0.60, 0.160),
]

HOOD_TOP_PTS = [
    (1.12, 0.495),
    (1.30, 0.488),
    (1.55, 0.470),
    (1.75, 0.448),
    (1.95, 0.422),
    (2.10, 0.390),
    (2.25, 0.344),
    (2.35, 0.312),
    (FACE_Y, 0.292),
]

FRONT_OPEN = [
    (-0.55, -0.378),
    (-0.511, -0.271),
    (-0.461, -0.169),
    (-0.411, -0.080),
    (-0.361, 0.001),
    (-0.311, 0.067),
    (-0.261, 0.083),
    (0.0, 0.080),
    (0.24, 0.072),
    (0.289, 0.039),
    (0.339, -0.003),
    (0.41, -0.006),
]
REAR_OPEN = [
    (-0.459, -0.012),
    (-0.359, -0.012),
    (-0.309, 0.028),
    (-0.259, 0.088),
    (-0.209, 0.123),
    (-0.159, 0.125),
    (0.0, 0.122),
    (0.241, 0.118),
    (0.291, 0.095),
    (0.341, 0.024),
    (0.391, -0.059),
    (0.441, -0.15),
    (0.491, -0.242),
    (0.541, -0.37),
    (0.564, -0.378),
]

SEAT = Vector((-0.45, -0.27, -0.05))
WHEEL_AT = Vector((-0.45, 0.16, 0.36))
WHEEL_RAKE = 0.42
WHEEL_RIM = 0.17
EYE = Vector((-0.45, -0.16, 0.72))

ALL_MATS = {
    "paint": ((0.062, 0.108, 0.142), 0.45, 0.50, 1.0, None, 0.0),
    "gloss": ((0.006, 0.006, 0.007), 0.12, 0.0, 1.0, None, 0.0),
    "accent": ((0.006, 0.006, 0.007), 0.14, 0.0, 1.0, None, 0.0),
    "matte": ((0.014, 0.014, 0.015), 0.85, 0.0, 1.0, None, 0.0),
    "silver": ((0.52, 0.54, 0.55), 0.40, 1.0, 1.0, None, 0.0),
    "glass": ((0.010, 0.014, 0.018), 0.04, 0.0, 0.45, None, 0.0),
    "head": ((0.90, 0.95, 1.0), 0.20, 0.0, 1.0, (0.85, 0.93, 1.0), 9.0),
    "amber": ((1.0, 0.45, 0.05), 0.30, 0.0, 1.0, (1.0, 0.42, 0.04), 7.0),
    "fog": ((0.90, 0.95, 1.0), 0.20, 0.0, 1.0, (0.90, 0.95, 1.0), 5.0),
    "tail": ((0.35, 0.01, 0.01), 0.25, 0.0, 1.0, (1.0, 0.04, 0.02), 2.5),
    "tyre": ((0.016, 0.016, 0.016), 0.88, 0.0, 1.0, None, 0.0),
    "wheel": ((0.022, 0.022, 0.024), 0.42, 0.70, 1.0, None, 0.0),
    "cabin": ((0.022, 0.023, 0.026), 0.76, 0.0, 1.0, None, 0.0),
    "seat": ((0.036, 0.037, 0.041), 0.80, 0.0, 1.0, None, 0.0),
    "trimlight": ((0.115, 0.120, 0.130), 0.80, 0.0, 1.0, None, 0.0),
    "bronze": ((0.30, 0.19, 0.11), 0.40, 0.80, 1.0, None, 0.0),
    "screen": ((0.01, 0.03, 0.05), 0.20, 0.0, 1.0, (0.16, 0.52, 0.85), 1.6),
    "mirror": ((0.78, 0.80, 0.84), 0.05, 1.0, 1.0, None, 0.0),
}


def init_materials() -> dict[str, bpy.types.Material]:
    mats: dict[str, bpy.types.Material] = {}
    for name, (col, rough, metal, alpha, emit, strength) in ALL_MATS.items():
        m = auto_cage.ensure_material(
            name,
            base_color=col,
            roughness=rough,
            metallic=metal,
            alpha=alpha,
            emission=emit,
            emission_strength=strength,
        )
        mats[name] = m
    return mats


# ---- Math helpers -------------------------------------------------------------------------
def smooth(x: float, a: float, b: float) -> float:
    t = min(1.0, max(0.0, (x - a) / (b - a))) if abs(b - a) > 1e-9 else (1.0 if x >= b else 0.0)
    return t * t * (3.0 - 2.0 * t)


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def hermite(points: list[tuple[float, float]], x: float) -> float:
    if x <= points[0][0]:
        return points[0][1]
    if x >= points[-1][0]:
        return points[-1][1]
    k = 0
    for idx in range(len(points) - 1):
        if x <= points[idx + 1][0]:
            k = idx
            break
    (x0, y0), (x1, y1) = points[k], points[k + 1]

    def slope(i: int) -> float:
        a = points[max(0, i - 1)]
        b = points[min(len(points) - 1, i + 1)]
        return (b[1] - a[1]) / max(1e-9, b[0] - a[0])

    h = x1 - x0
    t = (x - x0) / h
    m0, m1 = slope(k) * h, slope(k + 1) * h
    return (
        (2.0 * t**3 - 3.0 * t**2 + 1.0) * y0
        + (t**3 - 2.0 * t**2 + t) * m0
        + (-2.0 * t**3 + 3.0 * t**2) * y1
        + (t**3 - t**2) * m1
    )


def d_in(z: float) -> float:
    return hermite(LOWER_D, z) if z <= CREASE else hermite(UPPER_D, z)


def glass_x(z: float) -> float:
    return 0.895 - 0.100 * (z - BELT) / 0.41


def fender_bulge(y: float) -> float:
    return 0.056 * smooth(y, 0.98, 1.24) * (1.0 - smooth(y, 1.98, 2.16))


def quarter_bulge(y: float) -> float:
    return 0.054 * smooth(y, -1.10, -1.34)


def quarter_top(y: float) -> float:
    return lerp(BELT, KICK, smooth(y, -1.00, -1.32))


def hood_ridge_height(y: float) -> float:
    # Wider, bolder sculpted outer hood shoulder flares tapering cleanly into the brow.
    return 0.044 * (1.0 - 0.68 * smooth(y, 2.24, FACE_Y))


def hood_base_z(y: float) -> float:
    return hermite(HOOD_TOP_PTS, min(y, FACE_Y)) - hood_ridge_height(min(y, FACE_Y))


# ---- Build configuration descriptor -------------------------------------------------------
class BuildSpec:
    def __init__(self, config: str) -> None:
        self.config = config
        self.pods = config == "tracks"
        self.body_gear = "offroad" if self.pods else config
        self.is_6x6 = config == "6x6"
        self.stretch = 1.30 if self.is_6x6 else 0.0
        self.rear = -2.495 - self.stretch
        self.y_gate = self.rear + 0.105
        self.y_spoil = self.rear + 0.345
        self.q_rear = self.rear + 0.395
        self.q_end = self.y_gate + RC + 0.025
        self.axles = [1.60, -1.694] if not self.is_6x6 else [1.60, -1.694, -2.784]
        self.hub_x = 0.93 + {"stock": 0.0, "offroad": 0.14, "6x6": 0.02}[self.body_gear]
        self.lift = {"stock": 0.0, "offroad": 0.18, "6x6": 0.04}[self.body_gear]
        self.travel = {"stock": 0.36, "offroad": 0.50, "6x6": 0.40}[self.body_gear]
        self.rest_hub = -0.48 - self.lift
        self.wheel_r = 0.47 * {"stock": 1.0, "offroad": 1.45, "6x6": 1.08}[self.body_gear]
        self.wheel_hw = {"stock": 0.20, "offroad": 0.25, "6x6": 0.20}[self.body_gear]
        self.arch_travel = {"stock": 0.0, "offroad": 0.10, "6x6": 0.0}[self.body_gear]
        self.tyre_r = {"stock": 0.445, "offroad": 0.645, "tracks": 0.445, "6x6": 0.48}[config]
        self.tyre_w = {"stock": 0.36, "offroad": 0.46, "tracks": 0.36, "6x6": 0.37}[config]
        self.front_yaw = math.radians(32 + 22)
        self.rear_yaw = math.radians(9 + 22)
        self.rear_plan = [
            (self.q_end, 0.948),
            (self.rear + 0.245, 0.975),
            (self.rear + 0.295, 1.008),
            (self.rear + 0.345, 1.035),
            (self.rear + 0.445, 1.070),
        ]
        self.arches = [self._arch_for([self.axles[0]], True), self._arch_for(self.axles[1:], False)]
        self.chamfer = self.pods
        if self.chamfer:
            for a in self.arches:
                a["lines"] = (self._chamfer_line(a["curve"], False), self._chamfer_line(a["curve"], True))
            self.door_front = self.arches[0]["lines"][0]
            self.door_rear = self.arches[1]["lines"][1]
            self.nose_line = self.arches[0]["lines"][1]
            self.tail_line = self.arches[1]["lines"][0]
        else:
            self.door_front = self.door_rear = self.nose_line = self.tail_line = None

    def x_plan(self, y: float) -> float:
        if y > CHAMFER_Y:
            return hermite(NOSE_PLAN, min(y, FACE_Y))
        if y < self.rear + 0.445:
            return hermite(self.rear_plan, max(y, self.q_end)) - quarter_bulge(y)
        return W

    def x_quarter(self, y: float) -> float:
        return self.x_plan(y) + quarter_bulge(y)

    def crown(self, y: float) -> float:
        d_ = ROOF_Y0 - y
        span = ROOF_Y0 - self.y_spoil
        peak = 0.53 * STOCK_SPAN
        u = d_ / STOCK_SPAN if d_ <= peak else 0.53 + 0.47 * (d_ - peak) / max(1e-6, span - peak)
        return hermite(CROWN_PTS, min(1.0, max(0.0, u)))

    def gt(self, y: float) -> float:
        return self.crown(y) - 0.115

    def _grow(self, points: list[tuple[float, float]], hub_y: float, hub_z: float, travel: float) -> list[tuple[float, float]]:
        out = []
        for y, z in points:
            v = Vector((0.0, y - hub_y, z - hub_z))
            d_ = v.length
            need = self.wheel_r + 0.032 + travel * max(0.0, v.z / max(1e-6, d_))
            if d_ < need:
                v = v * (need / max(1e-6, d_))
            out.append((hub_y + v.y, hub_z + v.z))
        out.sort()
        return out

    def _arch_for(self, axles: list[float], front: bool) -> dict:
        if front:
            pts = [(self.axles[0] + dy, z) for dy, z in FRONT_OPEN]
        else:
            lead, trail = max(axles), min(axles)
            pts = [(trail + dy, z) for dy, z in REAR_OPEN if dy < 0] + [
                (lead + dy, z) for dy, z in REAR_OPEN if dy >= 0
            ]
        curve = []
        for a_ in axles:
            part = [
                (y, z)
                for y, z in pts
                if (len(axles) == 1 or (y < (max(axles) + min(axles)) / 2.0) == (a_ == min(axles)))
            ]
            curve += self._grow(part, a_, self.rest_hub, self.arch_travel)
        curve.sort()
        curve = [(y, z) for y, z in curve if self.q_end < y < FACE_Y - 0.03]
        return {"axle": sum(axles) / len(axles), "curve": curve, "top": max(z for _, z in curve), "front": front}

    def _chamfer_line(self, curve: list[tuple[float, float]], front_end: bool) -> tuple[float, float, float, int]:
        pts = curve[::-1] if front_end else curve
        end = pts[0]
        run = 0.0
        up = pts[-1]
        for a, b in zip(pts, pts[1:]):
            step = math.dist(a, b)
            if run + step >= 0.20:
                t = (0.20 - run) / max(1e-6, step)
                up = (lerp(a[0], b[0], t), lerp(a[1], b[1], t))
                break
            run += step
        return (end[0], end[1], abs(end[0] - up[0]) / max(1e-6, up[1] - end[1]), 1 if front_end else -1)

    def arch_z(self, y: float) -> float:
        best = -1e9
        for a in self.arches:
            c = a["curve"]
            if not (c[0][0] <= y <= c[-1][0]):
                continue
            for (y0, z0), (y1, z1) in zip(c, c[1:]):
                if y0 <= y <= y1 and y1 > y0:
                    best = max(best, z0 + (z1 - z0) * (y - y0) / (y1 - y0))
        return best

    def base_z(self, y: float) -> float:
        if y > max(a["curve"][-1][0] for a in self.arches):
            return BUMPER_TOP - 0.006
        if y < min(a["curve"][0][0] for a in self.arches):
            return REAR_BUMPER_TOP
        return Z_BC

    def lower_edge(self, y: float) -> float:
        return max(self.base_z(y), self.arch_z(y))

    def well_depth(self, a: dict) -> float:
        if a["front"]:
            return self.hub_x - math.hypot(self.wheel_r, self.wheel_hw) - 0.03
        return self.hub_x - (self.wheel_hw * math.cos(self.rear_yaw) + self.wheel_r * math.sin(self.rear_yaw)) - 0.03


# ---- Mesh utility helpers -----------------------------------------------------------------
def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_obj(name: str, bm: bmesh.types.BMesh, mats: list[str] | str, mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    names = [mats] if isinstance(mats, str) else list(mats)
    for mn in names:
        mesh.materials.append(mat_lib[mn])
    return obj


def make_box(name: str, size: tuple[float, float, float], at: tuple[float, float, float], mat: str, mat_lib: dict, turn=(0.0, 0.0, 0.0)) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    obj = make_obj(name, bm, mat, mat_lib)
    obj.matrix_world = Matrix.LocRotScale(Vector(at), Euler(turn), None)
    return obj


def add_bevel(obj: bpy.types.Object, width: float, segments: int = 2, angle: float = 0.6) -> bpy.types.Object:
    m = obj.modifiers.new("bevel", "BEVEL")
    m.width = width
    m.segments = min(segments, 2)
    m.limit_method = "ANGLE"
    m.angle_limit = angle
    m.harden_normals = False
    return obj


def apply_and_shade(obj: bpy.types.Object, weighted: bool = True, flat: bool = False, sharp: float | None = None) -> bpy.types.Object:
    if weighted:
        wn = obj.modifiers.new("weighted", "WEIGHTED_NORMAL")
        wn.keep_sharp = True
        wn.weight = 60
    for p in obj.data.polygons:
        p.use_smooth = not flat
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(deps), preserve_all_data_layers=True, depsgraph=deps)
    mesh.transform(obj.matrix_world)
    old = obj.data
    obj.modifiers.clear()
    obj.data = mesh
    obj.matrix_world = Matrix.Identity(4)
    bpy.data.meshes.remove(old)
    if sharp is not None:
        obj.data.set_sharp_from_angle(angle=sharp)
    return obj


def join_objects(name: str, objs: list[bpy.types.Object]) -> bpy.types.Object:
    valid = [o for o in objs if o is not None and o.type == "MESH"]
    bpy.ops.object.select_all(action="DESELECT")
    for o in valid:
        o.select_set(True)
    bpy.context.view_layer.objects.active = valid[0]
    bpy.ops.object.join()
    valid[0].name = name
    return valid[0]


def sweep_solid(name: str, frames: list[tuple[Vector, Vector, Vector]], profile: list[tuple[float, float]], mat: str, mat_lib: dict) -> bpy.types.Object:
    bm = bmesh.new()
    rings = [[bm.verts.new(o + u_ax * u + v_ax * v) for u, v in profile] for o, u_ax, v_ax in frames]
    n = len(profile)
    for r0, r1 in zip(rings, rings[1:]):
        for i in range(n):
            bm.faces.new((r0[i], r0[(i + 1) % n], r1[(i + 1) % n], r1[i]))
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return make_obj(name, bm, mat, mat_lib)


def plan_frames(path: list[tuple[float, float, float]]) -> list[tuple[Vector, Vector, Vector]]:
    out = []
    for k, p_raw in enumerate(path):
        p = Vector(p_raw)
        t0 = (p - Vector(path[k - 1])) if k > 0 else (Vector(path[1]) - p)
        t1 = (Vector(path[k + 1]) - p) if k < len(path) - 1 else t0
        t0.z = t1.z = 0.0
        t0.normalize()
        t1.normalize()
        n0, n1 = Vector((t0.y, -t0.x, 0.0)), Vector((t1.y, -t1.x, 0.0))
        n = n0 + n1
        n.normalize()
        n = n / max(0.35, n.dot(n0))
        out.append((p, n, Vector((0.0, 0.0, 1.0))))
    return out


def inward_frames(frames: list[tuple[Vector, Vector, Vector]], ref_y: float = 1.6) -> list[tuple[Vector, Vector, Vector]]:
    out = []
    for o, n, up in frames:
        if n.dot(Vector((-o.x, ref_y - o.y, 0.0))) < 0.0:
            n = -n
        out.append((o, n, up))
    return out


def spin_profile(name: str, profile: list[tuple[float, float]], segments: int, mat: str, mat_lib: dict) -> bpy.types.Object:
    bm = bmesh.new()
    verts = [bm.verts.new((x, 0.0, r)) for r, x in profile]
    for a, b in zip(verts, verts[1:]):
        bm.edges.new((a, b))
    bmesh.ops.spin(bm, geom=bm.verts[:] + bm.edges[:], cent=(0, 0, 0), axis=(1, 0, 0), angle=math.tau, steps=segments, use_merge=True)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return make_obj(name, bm, mat, mat_lib)


# ============================================================================================
# 1. CONTINUOUS WATERTIGHT CLASS-A MANIFOLD EXTERIOR BODY SHELL (AutoCage, ZERO GAPS!)
# ============================================================================================
def build_continuous_manifold_shell(spec: BuildSpec, mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    """
    Build ONE 100% watertight continuous manifold quad SubD cage for the entire lower body,
    sculpted hood with wider outer flares & sharp styling lines, front fascia, closed wheel-well
    recesses, flanks/doors/quarters, and tailgate surround — with recessed `inset_panel_shutline`
    seams and zero floating sheet gaps or vertical door bars.
    """
    cage = auto_cage.AutoCage(f"omega-manifold-{spec.config}", materials=list(ALL_MATS.keys()))

    # Longitudinal station list from tailgate (Y_GATE) to nose face (FACE_Y), hitting every
    # key shutline, arch peak, hood corner, and nose plan transition cleanly.
    ys_raw = [
        spec.y_gate,
        spec.y_gate + 0.06,
        spec.q_end,
        spec.rear + 0.28,
        spec.rear + 0.44,
    ]
    # Add rear arch & quarter stations
    a_rear = spec.arches[1]
    rc0, rc1 = a_rear["curve"][0][0], a_rear["curve"][-1][0]
    for k in range(11):
        ys_raw.append(lerp(rc0 - 0.04, rc1 + 0.04, k / 10.0))
    # Rear door & front door stations (aligned right on door shutlines for crisp recessed grooves!)
    ys_raw += [
        REAR_DOOR[1] - 0.02,
        REAR_DOOR[1],
        -0.96,
        -0.78,
        -0.58,
        -0.38,
        REAR_DOOR[0],
        FRONT_DOOR[1],
        0.02,
        0.24,
        0.48,
        0.72,
        FRONT_DOOR[0],
        HOOD_Y0,
    ]
    # Front arch & hood stations
    a_front = spec.arches[0]
    fc0, fc1 = a_front["curve"][0][0], a_front["curve"][-1][0]
    for k in range(11):
        ys_raw.append(lerp(fc0 - 0.04, fc1 + 0.04, k / 10.0))
    ys_raw += [2.05, 2.15, 2.24, 2.32, 2.38, FACE_Y]

    ys_sorted = sorted(y for y in ys_raw if spec.y_gate <= y <= FACE_Y)
    ys: list[float] = [ys_sorted[0]]
    for y in ys_sorted[1:]:
        if y - ys[-1] > 0.032:
            ys.append(y)
    if abs(ys[-1] - FACE_Y) > 1e-4:
        ys[-1] = FACE_Y

    # Each cross-section ring has 24 points running continuously around the closed perimeter:
    # Bottom center -> right belly -> right wheel-well tuck / rocker -> right lower flank ->
    # right shoulder crease -> right belt/fender top -> right hood flare / greenhouse ledge ->
    # top center -> symmetric left side back to bottom center.
    # Every station shares the EXACT same ring topology (24 verts) so the entire hull is ONE
    # clean quad-flow manifold shell!
    def ring_at(y: float) -> list[tuple[float, float, float]]:
        in_front = y >= HOOD_Y0 - 0.01
        az = spec.arch_z(y)
        in_arch = az > -1e8
        x_base = spec.x_plan(y)
        bulge = fender_bulge(y) + quarter_bulge(y)
        x_full = x_base + bulge

        # Lower edge follows the wheel arch smoothly; inside an arch, the bottom tuck pulls
        # deep inward to form a real closed watertight wheelhouse wall!
        if in_arch:
            # Pick the arch matching this y
            arch = spec.arches[0] if y > 0.0 else spec.arches[1]
            well_x = max(0.46, spec.well_depth(arch) - 0.02)
            z_arch = max(spec.base_z(y), az)
            z_bot = SILL - 0.02
        else:
            well_x = max(0.54, x_full - 0.22)
            z_arch = spec.base_z(y)
            z_bot = SILL - 0.02 if y < CHAMFER_Y + 0.1 else -0.44

        # Top edge height along the body: sculpted hood + wider outer flares in front,
        # clean belt/quarter shoulder ledge in the cabin zone.
        if in_front:
            hb = hood_base_z(y)
            hr = hood_ridge_height(y)
            z_belt = max(z_arch + 0.055, min(hb - 0.018, 0.415 - 0.145 * smooth(y, HOOD_Y0, FACE_Y)))
            z_crease = lerp(z_arch, z_belt, 0.72)
            # Wider outer sculpted hood flare profile!
            xr = W + fender_bulge(y) - (W - XF) * smooth(y, 2.02, FACE_Y)
            flare_out_x = min(x_full - d_in(z_belt) - 0.012, xr - 0.03)
            flare_peak_x = max(0.14, xr - 0.13)
            flare_in_x = max(0.08, xr - 0.34)
            z_flare_out = hb + hr * 0.62
            z_flare_peak = hb + hr * 1.05
            z_flare_in = hb + hr * 0.28
            z_center = hb + 0.018
            # Taper front brow neatly down toward the nose face
            if y > 2.34:
                brow = smooth(y, 2.34, FACE_Y)
                z_flare_out -= 0.018 * brow
                z_flare_peak -= 0.020 * brow
                z_flare_in -= 0.016 * brow
                z_center -= 0.014 * brow
        else:
            z_belt = quarter_top(y) if y < -1.00 else BELT
            z_crease = max(z_arch + 0.04, min(CREASE, z_belt - 0.045))
            # Cabin interior shelf drops down inside the window plane (sealed by welded cabin tub)
            x_belt = x_full - d_in(z_belt)
            flare_out_x = max(0.20, x_belt - 0.055)
            flare_peak_x = max(0.16, glass_x(z_belt) - 0.055)
            flare_in_x = 0.56
            z_flare_out = z_belt - 0.008
            z_flare_peak = z_belt - 0.018
            z_flare_in = SILL + 0.045
            z_center = SILL + 0.045
            # Rear tailgate top deck seals cleanly behind the rear window
            if y < spec.y_gate + 0.14:
                t_rear = 1.0 - smooth(y, spec.y_gate, spec.y_gate + 0.14)
                z_flare_in = lerp(z_flare_in, GATE_TOP - 0.015, t_rear)
                z_center = lerp(z_center, GATE_TOP - 0.010, t_rear)
                flare_peak_x = lerp(flare_peak_x, 0.72, t_rear)
                z_flare_peak = lerp(z_flare_peak, GATE_TOP - 0.008, t_rear)

        z_mid_lo = lerp(z_arch, z_crease, 0.42)
        z_mid_hi = lerp(z_arch, z_crease, 0.78)
        x_arch = x_full - d_in(z_arch)
        x_mid_lo = x_full - d_in(z_mid_lo)
        x_mid_hi = x_full - d_in(z_mid_hi)
        x_crease = x_full - d_in(z_crease)
        x_belt = x_full - d_in(z_belt)

        # Recess the front nose lightbar channel cleanly back by 5.5 cm at FACE_Y so the
        # gloss barhousing, crystal cells, lit OMEGA letters, and corner headlamp blades
        # sit 100% unobstructed inside a real sculpted pocket (zero SubD cap occlusion!).
        def nose_y(z: float, x_abs: float) -> float:
            if y < 2.26:
                return y
            t_nose = smooth(y, 2.26, FACE_Y)
            if z <= BAR_HI + 0.012:
                return y - 0.068 * t_nose
            return y

        # Right half (14 points from bottom center up to top center), then mirrored left half
        y_low = nose_y(z_bot, 0.0)
        right = [
            (0.0, y_low, z_bot),
            (well_x * 0.78, y_low, z_bot),
            (well_x, y_low, z_bot + 0.03),
            (well_x, y_low, max(z_bot + 0.06, z_arch - 0.015)),
            (x_arch - 0.025, y_low, z_arch - 0.010),
            (x_arch, nose_y(z_arch, x_arch), z_arch),
            (x_mid_lo, nose_y(z_mid_lo, x_mid_lo), z_mid_lo),
            (x_mid_hi, nose_y(z_mid_hi, x_mid_hi), z_mid_hi),
            (x_crease, nose_y(z_crease, x_crease), z_crease),
            (x_belt, nose_y(z_belt, x_belt), z_belt),
            (flare_out_x, y, z_flare_out),
            (flare_peak_x, y, z_flare_peak),
            (flare_in_x, y, z_flare_in),
            (0.0, y, z_center),
        ]
        left = [(-px, py, pz) for (px, py, pz) in reversed(right[1:-1])]
        return right + left

    sections = [ring_at(y) for y in ys]
    rings = cage.add_closed_loft(sections, material="paint", tag="body", cap_start=True, cap_end=True, closed_ring=True)
    # Orient outward BEFORE cutting recessed shutline grooves so insets push inward cleanly!
    bmesh.ops.recalc_face_normals(cage.bm, faces=list(cage.bm.faces))
    if cage.bm.calc_volume(signed=True) < 0.0:
        bmesh.ops.reverse_faces(cage.bm, faces=list(cage.bm.faces))

    # Assign underbody & wheel-well recess materials cleanly (matte liners & cabin interior floor)
    idx_matte = cage.material_index("matte")
    idx_cabin = cage.material_index("cabin")
    idx_gloss = cage.material_index("gloss")
    for f in cage.bm.faces:
        if not f.is_valid:
            continue
        c = f.calc_center_median()
        f.normal_update()
        # Bottom belly & deep wheel-well pockets -> matte
        if c.z < SILL + 0.02 or (abs(c.x) < 0.74 and c.y < HOOD_Y0 - 0.04 and c.y > spec.y_gate + 0.14):
            f.material_index = idx_cabin if (c.z > SILL + 0.01 and abs(c.x) < 0.74 and c.y < HOOD_Y0 - 0.04) else idx_matte
        elif c.z < spec.arch_z(c.y) - 0.004 and abs(c.x) < spec.x_plan(c.y) + fender_bulge(c.y) + quarter_bulge(c.y) - 0.04:
            f.material_index = idx_matte
        # Front nose flat lamp-bar channel area -> gloss black backing behind lightbar
        elif c.y > FACE_Y - 0.03 and BAR_LO - 0.01 <= c.z <= BAR_HI + 0.01:
            f.material_index = idx_gloss

    # Crisp Class-A styling creases along shoulder line, hood flare ridges, and wheel-arch rims
    cage.crease_edges_where(
        lambda e: (
            abs(e.verts[0].co.z - CREASE) < 0.025
            and abs(e.verts[1].co.z - CREASE) < 0.025
            and abs(e.verts[0].co.x) > 0.85
            and e.verts[0].co.y < HOOD_Y0 + 0.05
        ),
        crease=0.80,
    )
    # Sharp outer hood flare character lines
    cage.crease_edges_where(
        lambda e: (
            e.verts[0].co.y > HOOD_Y0 - 0.02
            and e.verts[1].co.y > HOOD_Y0 - 0.02
            and e.verts[0].co.z > 0.28
            and e.verts[1].co.z > 0.28
            and abs(e.verts[0].co.x) > 0.50
            and abs(e.verts[0].co.x - e.verts[1].co.x) < 0.12
        ),
        crease=0.72,
    )
    # Crisp wheel arch opening rim
    cage.crease_edges_where(
        lambda e: (
            spec.arch_z(0.5 * (e.verts[0].co.y + e.verts[1].co.y)) > -1e8
            and abs(e.verts[0].co.z - spec.arch_z(e.verts[0].co.y)) < 0.025
            and abs(e.verts[1].co.z - spec.arch_z(e.verts[1].co.y)) < 0.025
        ),
        crease=0.85,
    )

    # Cut REAL recessed automotive panel shutlines directly on the continuous manifold shell
    # (zero floating sheets, zero door gaps, zero vertical black shutback bars!).
    for side in (-1, 1):
        # Front door panel shutline
        fd_faces = [
            f
            for f in cage.bm.faces
            if f.is_valid
            and f.material_index == cage.material_index("paint")
            and f.calc_center_median().x * side > 0.84
            and FRONT_DOOR[1] + 0.01 < f.calc_center_median().y < FRONT_DOOR[0] - 0.01
            and Z_BC + 0.02 < f.calc_center_median().z < BELT - 0.01
        ]
        if fd_faces:
            cage.inset_panel_shutline(
                fd_faces,
                seam_width=0.006,
                groove_depth=0.009,
                lip_width=0.008,
                seam_material="gloss",
                panel_material="paint",
                crease=0.65,
                tag=f"fdoor_{side}",
            )
        # Rear door panel shutline
        rd_faces = [
            f
            for f in cage.bm.faces
            if f.is_valid
            and f.material_index == cage.material_index("paint")
            and f.calc_center_median().x * side > 0.84
            and REAR_DOOR[1] + 0.01 < f.calc_center_median().y < REAR_DOOR[0] - 0.01
            and Z_BC + 0.02 < f.calc_center_median().z < BELT - 0.01
        ]
        if rd_faces:
            cage.inset_panel_shutline(
                rd_faces,
                seam_width=0.006,
                groove_depth=0.009,
                lip_width=0.008,
                seam_material="gloss",
                panel_material="paint",
                crease=0.65,
                tag=f"rdoor_{side}",
            )

    # Clamshell hood perimeter shutline (eliminates rear hood corner gaps permanently!)
    hood_faces = [
        f
        for f in cage.bm.faces
        if f.is_valid
        and f.material_index == cage.material_index("paint")
        and f.calc_center_median().y > HOOD_Y0 + 0.02
        and f.calc_center_median().y < FACE_Y - 0.06
        and f.calc_center_median().z > 0.28
        and abs(f.calc_center_median().x) < 0.88
    ]
    if hood_faces:
        cage.inset_panel_shutline(
            hood_faces,
            seam_width=0.006,
            groove_depth=0.009,
            lip_width=0.009,
            seam_material="gloss",
            panel_material="paint",
            crease=0.60,
            tag="hood",
        )

    # Tailgate recessed shutline
    gate_faces = [
        f
        for f in cage.bm.faces
        if f.is_valid
        and f.material_index == cage.material_index("paint")
        and f.calc_center_median().y < spec.y_gate + 0.04
        and abs(f.calc_center_median().x) < 0.68
        and -0.04 < f.calc_center_median().z < GATE_TOP - 0.04
    ]
    if gate_faces:
        cage.inset_panel_shutline(
            gate_faces,
            seam_width=0.006,
            groove_depth=0.009,
            lip_width=0.008,
            seam_material="gloss",
            panel_material="paint",
            crease=0.60,
            tag="tailgate",
        )

    # Ensure outward-facing normals (strictly positive signed volume on watertight shell)
    bmesh.ops.recalc_face_normals(cage.bm, faces=list(cage.bm.faces))
    if cage.bm.calc_volume(signed=True) < 0.0:
        bmesh.ops.reverse_faces(cage.bm, faces=list(cage.bm.faces))

    obj = cage.finalize_object(subsurf_levels=1, weighted_normals=True, weld_dist=1e-5)
    cage.free()
    # Replace placeholder material slots with our canonical palette instances
    for i, slot in enumerate(obj.data.materials):
        if slot and slot.name in mat_lib:
            obj.data.materials[i] = mat_lib[slot.name]
    return obj


# ============================================================================================
# 2. RIMLESS CONVERTIBLE ROOF FRAME + SCULPTED OVERHANGING REAR ROOF RIDGE (Watertight!)
# ============================================================================================
def build_roof_frame(spec: BuildSpec, mat_lib: dict[str, bpy.types.Material]) -> list[bpy.types.Object]:
    """
    Build the fixed roof structure with:
      - Sleek rimless front side header rails above the frameless front windows
      - Intact overhead transverse crossmember (bow) over driver/passenger
      - Intact center longitudinal I-bar crossmember from windshield header to rear roof
      - Sculpted overhanging rear roof spoiler ridge behind the rear window (with stepped crown,
        side cheek fairings into D-pillars, and clean solid underside)
    """
    parts: list[bpy.types.Object] = []
    xr = glass_x(0.88) + 0.014

    def r_z(x: float, y: float) -> float:
        curl = -0.028 * (1.0 - smooth(ROOF_Y0 - y, 0.0, 0.055)) - 0.018 * smooth(y, spec.y_spoil + 0.04, spec.y_spoil)
        return spec.crown(y) - 0.020 * (min(abs(x), 0.74) / 0.9) ** 2 + curl

    # 1. Front windshield header bar (watertight swept beam)
    hdr_pts = [(x, ROOF_Y0 - 0.032, r_z(x, ROOF_Y0 - 0.032)) for x in (-0.77, -0.55, -0.28, 0.0, 0.28, 0.55, 0.77)]
    hdr_frames = [(Vector(p), Vector((0, 1, 0)), Vector((0, 0, 1))) for p in hdr_pts]
    parts.append(apply_and_shade(sweep_solid("roof-header", hdr_frames, [(-0.065, -0.045), (0.048, -0.025), (0.045, 0.008), (-0.065, 0.006)], "gloss", mat_lib), False, sharp=math.radians(38)))

    # 2. Sleek rimless side roof cant rails (thin and refined over the convertible front half,
    #    widening smoothly over the solid rear roof deck)
    for side in (-1, 1):
        rail_ys = [ROOF_Y0 - 0.01, 0.55, 0.20, BOW[0], BOW[1], -0.75, BAYS[1][1], spec.q_rear + 0.10, spec.y_spoil + 0.03]
        frames = []
        for y in rail_ys:
            hw = xr if y >= spec.q_rear + 0.08 else lerp(xr, 0.74, smooth(spec.q_rear + 0.08 - y, 0.0, spec.q_rear + 0.08 - spec.y_spoil))
            z_top = r_z(hw * 0.94, y)
            # Rimless slim profile over front convertible bay (only 4.2 cm wide!), fuller over rear deck
            w_in = 0.048 if y > BOW[1] else 0.062
            h_dn = 0.042 if y > BOW[1] else 0.052
            frames.append((Vector((side * hw, y, z_top)), Vector((-side, 0, 0)), Vector((0, 0, 1)), w_in, h_dn))
        bm = bmesh.new()
        rings = []
        for o, u_ax, v_ax, w_in, h_dn in frames:
            prof = [(0.0, -h_dn), (0.012, -0.006), (w_in, 0.002), (w_in, -0.030), (0.018, -h_dn)]
            rings.append([bm.verts.new(o + u_ax * u + v_ax * v) for u, v in prof])
        for r0, r1 in zip(rings, rings[1:]):
            for i in range(5):
                bm.faces.new((r0[i], r0[(i + 1) % 5], r1[(i + 1) % 5], r1[i]))
        bm.faces.new(rings[0])
        bm.faces.new(list(reversed(rings[-1])))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        parts.append(apply_and_shade(make_obj(f"roof-rail-{side}", bm, "gloss", mat_lib), False, sharp=math.radians(38)))

    # 3. Intact Transverse Crossmember (structural bow over driver/passenger between front & rear Sky Bays!)
    bow_y = 0.5 * (BOW[0] + BOW[1])
    bow_pts = [(x, bow_y, r_z(x, bow_y)) for x in (-0.78, -0.52, -0.26, 0.0, 0.26, 0.52, 0.78)]
    bow_frames = [(Vector(p), Vector((0, 1, 0)), Vector((0, 0, 1))) for p in bow_pts]
    parts.append(apply_and_shade(sweep_solid("roof-crossmember-transverse", bow_frames, [(-0.055, -0.036), (0.055, -0.036), (0.052, 0.004), (-0.052, 0.004)], "gloss", mat_lib), False, sharp=math.radians(38)))

    # 4. Intact Center Longitudinal Crossmember (structural I-bar from windshield header cleanly back to rear roof!)
    spine_ys = [ROOF_Y0 - 0.04, 0.40, 0.05, BOW[0], BOW[1], -0.68, BAYS[1][1] - 0.04]
    spine_frames = [(Vector((0.0, y, r_z(0.0, y))), Vector((1, 0, 0)), Vector((0, 0, 1))) for y in spine_ys]
    parts.append(apply_and_shade(sweep_solid("roof-crossmember-center", spine_frames, [(-0.040, -0.032), (0.040, -0.032), (0.034, 0.004), (-0.034, 0.004)], "gloss", mat_lib), False, sharp=math.radians(38)))

    # 5. Solid Rear Roof Deck + Sculpted Overhanging Rear Roof Spoiler Ridge (behind rear Sky Bay to Y_SPOIL!)
    rear_y0 = BAYS[1][1] + 0.02
    rear_ys = [lerp(rear_y0, spec.y_spoil + 0.08, k / 7.0) for k in range(8)] + [
        spec.y_spoil + 0.02,
        spec.y_spoil - 0.055,  # Sculpted overhanging rear roof spoiler wing lip!
        spec.y_spoil - 0.075,
    ]
    bm = bmesh.new()
    rings = []
    for idx, y in enumerate(rear_ys):
        overhang = max(0.0, (spec.y_spoil + 0.04 - y) / 0.115)
        hw = xr if y >= spec.q_rear + 0.08 else lerp(xr, 0.755, smooth(spec.q_rear + 0.08 - y, 0.0, spec.q_rear + 0.08 - (spec.y_spoil - 0.075)))
        z_c = r_z(0.0, max(y, spec.y_spoil)) - 0.010 * overhang
        z_edge = r_z(hw * 0.92, max(y, spec.y_spoil)) - 0.012 * overhang
        # Sculpted aerodynamic wing profile with subtle central channel & thicker sculpted trailing brow
        thick = 0.036 + 0.026 * overhang
        if idx == len(rear_ys) - 1:
            thick = 0.022
        xs = [-hw, -hw * 0.72, -hw * 0.34, 0.0, hw * 0.34, hw * 0.72, hw]
        top_row = []
        bot_row = []
        for x in xs:
            u = abs(x) / max(1e-6, hw)
            # Subtle twin outer aerodynamic ribs & crisp central recess on the overhanging roof ridge
            rib = 0.014 * overhang * smooth(u, 0.28, 0.78) * (1.0 - 0.35 * smooth(u, 0.85, 1.0))
            zt = lerp(z_c, z_edge, u * u) + rib
            zb = zt - thick * (1.0 - 0.25 * u * u)
            top_row.append(bm.verts.new((x, y, zt)))
            bot_row.append(bm.verts.new((x, y, zb)))
        rings.append(top_row + list(reversed(bot_row)))

    rn = len(rings[0])
    for r0, r1 in zip(rings, rings[1:]):
        for i in range(rn):
            bm.faces.new((r0[i], r0[(i + 1) % rn], r1[(i + 1) % rn], r1[i]))
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    rear_roof = make_obj("roof-rear-sculpted-spoiler", bm, "gloss", mat_lib)
    parts.append(apply_and_shade(rear_roof, True, sharp=math.radians(34)))

    # Sculpted rear spoiler side cheek fairings tying the overhanging roof ridge cleanly into the D-pillars
    for side in (-1, 1):
        cheek = add_bevel(
            make_box(
                f"spoiler-cheek-{side}",
                (0.065, 0.14, 0.095),
                (side * 0.735, spec.y_spoil - 0.015, r_z(0.735, spec.y_spoil) - 0.055),
                "gloss",
                mat_lib,
                turn=(0.24, 0.0, side * -0.08),
            ),
            0.014,
            1,
        )
        parts.append(apply_and_shade(cheek, False, sharp=math.radians(36)))

    return parts


# ============================================================================================
# 3. WELDED WATERTIGHT INTERIOR CABIN TUB (ZERO MISSING FACES OR SEE-THROUGH SEAMS!)
# ============================================================================================
def build_welded_cabin_tub(mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    """
    Build ONE 100% watertight welded interior cabin shell via `AutoCage` (floorpan, continuous
    firewall & under-hood bulkhead closing everything beneath the hood, left/right inner rocker
    sills and belt walls, rear cargo bulkhead behind the back seats, and inner wheel-house humps)
    so driver/cabin views NEVER show missing faces or ground daylight.
    """
    cage = auto_cage.AutoCage("omega-cabin-tub", materials=list(ALL_MATS.keys()))
    # Build continuous closed cabin tub shell from rear cargo bulkhead (-2.28) to front firewall (1.06)
    wall = 0.785
    z_floor = SILL + 0.025
    z_top = BELT - 0.008
    cage.add_watertight_cabin_tub(
        center=(0.0, (1.06 + (-2.28)) * 0.5, (z_floor + z_top) * 0.5),
        half_extents=(wall, (1.06 - (-2.28)) * 0.5, (z_top - z_floor) * 0.5),
        wall_thickness=0.055,
        material="cabin",
        tag="cabin",
    )
    # Also add a closed watertight under-hood floor/firewall enclosure box (1.02 .. 2.34)
    # so you can NEVER see ground underneath the hood or through front wheel-well seams!
    res = bmesh.ops.create_cube(cage.bm, size=2.0)
    uf_mat = cage.material_index("matte")
    for v in res["verts"]:
        v.co.x = v.co.x * 0.52
        v.co.y = 1.68 + v.co.y * 0.66
        v.co.z = -0.14 + v.co.z * 0.34
    for v in res["verts"]:
        for f in v.link_faces:
            f.material_index = uf_mat

    obj = cage.finalize_object(subsurf_levels=0, weighted_normals=True, weld_dist=1e-5)
    cage.free()
    for i, slot in enumerate(obj.data.materials):
        if slot and slot.name in mat_lib:
            obj.data.materials[i] = mat_lib[slot.name]
    return obj


# ============================================================================================
# 4. SHARED FRONT/CABIN/INTERIOR & SHARED REAR HARDWARE (STORED ONCE IN omega-base.glb!)
# ============================================================================================
def build_shared_front_and_interior(mat_lib: dict[str, bpy.types.Material]) -> list[bpy.types.Object]:
    """Parts 100% identical across all 4 Omega builds: lightbar, grille, skid, cowl, mirrors, cabin."""
    parts: list[bpy.types.Object] = []
    stock = BuildSpec("stock")

    # Watertight welded cabin tub + under-hood firewall enclosure (audited separately!)
    cabin_tub = build_welded_cabin_tub(mat_lib)
    parts.append(cabin_tub)

    # --- Front Lightbar Housing + Crystal Cells + Lit OMEGA Letters + Corner Headlamps + Amber Markers ---
    bar_back = 0.045
    housing_y = 2.15
    corner = [(stock.x_plan(y), y, 0.0) for y in (2.15, 2.20, 2.25, 2.30, 2.35)] + [(XF, FACE_Y, 0.0)]
    nose_path = corner + [(-x, y, 0.0) for x, y, _ in reversed(corner)]

    def flush(p, z):
        x, y, _ = p
        return (x - math.copysign(d_in(z), x) if abs(x) > XF + 0.001 else x, y, 0.0)

    hframes = inward_frames(plan_frames([flush(p, BAR_Z) for p in nose_path]))
    parts.append(
        apply_and_shade(
            sweep_solid(
                "barhousing",
                hframes,
                [
                    (0.0, BAR_LO),
                    (0.0, BAR_LO + 0.026),
                    (bar_back, BAR_LO + 0.026),
                    (bar_back, BAR_HI - 0.026),
                    (0.0, BAR_HI - 0.026),
                    (0.0, BAR_HI),
                    (bar_back + 0.04, BAR_HI),
                    (bar_back + 0.04, BAR_LO),
                ],
                "gloss",
                mat_lib,
            ),
            False,
            sharp=math.radians(20),
        )
    )

    cell_h = (BAR_HI - BAR_LO) - 2.0 * 0.026 - 0.014
    back_y = FACE_Y - bar_back
    letter_w = 2.0 * XF / 5.0
    letters = {
        "O": ["#####", "#...#", "#...#", "#...#", "#####"],
        "M": ["#...#", "##.##", "#.#.#", "#...#", "#...#"],
        "E": ["#####", "#....", "####.", "#....", "#####"],
        "G": ["#####", "#....", "#.###", "#...#", "#####"],
        "A": ["#####", "#...#", "#####", "#...#", "#...#"],
    }
    edge = XF
    for i, ch in enumerate("OMEGA"):
        cx = edge - letter_w * 0.5
        edge -= letter_w
        parts.append(apply_and_shade(add_bevel(make_box(f"cell{i}", (letter_w - 0.012, 0.024, cell_h), (cx, back_y + 0.012, BAR_Z), "silver", mat_lib), 0.005, 1), False))
        bm = bmesh.new()
        dot = 0.013
        yf = back_y + 0.028
        for r, row in enumerate(letters[ch]):
            c = 0
            while c < 5:
                if row[c] != "#":
                    c += 1
                    continue
                c1 = c
                while c1 + 1 < 5 and row[c1 + 1] == "#":
                    c1 += 1
                x0 = cx + (2 - c1) * dot - dot * 0.5
                x1 = cx + (2 - c) * dot + dot * 0.5
                z = BAR_Z + (2 - r) * dot
                bm.faces.new(
                    [
                        bm.verts.new((x0, yf, z - dot * 0.5)),
                        bm.verts.new((x1, yf, z - dot * 0.5)),
                        bm.verts.new((x1, yf, z + dot * 0.5)),
                        bm.verts.new((x0, yf, z + dot * 0.5)),
                    ]
                )
                c = c1 + 1
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        for f in bm.faces:
            if f.normal.y < 0:
                f.normal_flip()
        parts.append(apply_and_shade(make_obj(f"letter{i}", bm, "head", mat_lib), False, flat=True))

    for side in (-1, 1):
        ys_c = [2.195, 2.25, 2.30, 2.35, 2.385, FACE_Y]
        path = [flush((side * stock.x_plan(y), y, 0.0), BAR_Z) if y < FACE_Y else (side * XF, FACE_Y, 0.0) for y in ys_c]
        fr = inward_frames(plan_frames(path))
        parts.append(apply_and_shade(sweep_solid(f"endstrip{side}", fr, [(bar_back - 0.024, BAR_Z - cell_h * 0.5), (bar_back - 0.024, BAR_Z + cell_h * 0.5), (bar_back - 0.004, BAR_Z + cell_h * 0.5), (bar_back - 0.004, BAR_Z - cell_h * 0.5)], "silver", mat_lib), False, sharp=math.radians(20)))
        parts.append(apply_and_shade(sweep_solid(f"endstriplight{side}", fr, [(bar_back - 0.031, BAR_Z - 0.026), (bar_back - 0.031, BAR_Z + 0.026), (bar_back - 0.024, BAR_Z + 0.026), (bar_back - 0.024, BAR_Z - 0.026)], "head", mat_lib), False, sharp=math.radians(20)))
        mfr = inward_frames(plan_frames([flush((side * stock.x_plan(y), y, 0.0), BAR_Z) for y in (housing_y + 0.004, housing_y + 0.020, housing_y + 0.036)]))
        parts.append(apply_and_shade(sweep_solid(f"marker{side}", mfr, [(bar_back - 0.020, BAR_Z - 0.030), (bar_back - 0.020, BAR_Z + 0.030), (bar_back - 0.004, BAR_Z + 0.030), (bar_back - 0.004, BAR_Z - 0.030)], "amber", mat_lib), False, sharp=math.radians(20)))

    # --- Fascia accent slot + lower grille + flush upward-sweeping contoured skid plate (ZERO hanging flap!) ---
    parts.append(apply_and_shade(make_box("fasciaslot", (0.92, 0.028, 0.018), (0.0, FACE_Y + 0.002, 0.015), "gloss", mat_lib), False))
    parts.append(apply_and_shade(make_box("grilleback", (0.92, 0.014, 0.16), (0.0, BUMPER_Y + 0.009, -0.13), "matte", mat_lib), False))
    for k in range(5):
        parts.append(apply_and_shade(add_bevel(make_box(f"slat{k}", (0.88, 0.016, 0.012), (0.0, BUMPER_Y + 0.016, -0.185 + k * 0.028), "gloss", mat_lib), 0.003, 1), False))

    # Front skid plate + twin recessed recovery hooks + flush upward-angled under-bumper skid belly!
    for side in (-1, 1):
        parts.append(apply_and_shade(add_bevel(make_box(f"skidpanel{side}", (0.39, 0.022, 0.20), (side * 0.395, BUMPER_Y + 0.012, -0.345), "silver", mat_lib), 0.006, 1), False))
        parts.append(apply_and_shade(make_box(f"pocket{side}", (0.10, 0.012, 0.12), (side * 0.51, BUMPER_Y + 0.022, -0.375), "matte", mat_lib), False))
        bm = bmesh.new()
        bmesh.ops.create_circle(bm, segments=8, radius=0.016)
        bmesh.ops.translate(bm, verts=bm.verts, vec=(0.040, 0, 0))
        bmesh.ops.spin(bm, geom=bm.verts[:] + bm.edges[:], cent=(0, 0, 0), axis=(0, 1, 0), angle=math.pi, steps=10)
        hook = make_obj(f"hook{side}", bm, "gloss", mat_lib)
        hook.matrix_world = Matrix.LocRotScale(Vector((side * 0.51, BUMPER_Y + 0.026, -0.375)), Euler((math.pi / 2, 0, math.pi / 2)), None)
        parts.append(apply_and_shade(hook, False))
    # Contoured upward-angled silver skid pan sloping cleanly UP from belly (-0.56 at y=2.04) to front bumper lip (-0.445 at y=2.45)
    parts.append(apply_and_shade(add_bevel(make_box("skidlip", (1.16, 0.10, 0.028), (0.0, BUMPER_Y - 0.04, -0.450), "silver", mat_lib), 0.008, 1), False))
    parts.append(apply_and_shade(add_bevel(make_box("skidbelly", (0.86, 0.44, 0.024), (0.0, 2.24, -0.515), "silver", mat_lib, turn=(+0.28, 0.0, 0.0)), 0.008, 1), False))

    # Fog lamps recessed cleanly in front bumper corner facets
    for side in (-1, 1):
        n = Vector((side * 0.52, 0.85, 0.0)).normalized()
        turn = (0.0, 0.0, -side * math.atan2(0.52, 0.85))
        c = Vector((side * 0.78, 2.355, -0.13)) + n * 0.016
        for dz in (-0.045, 0.045):
            parts.append(apply_and_shade(make_box(f"fogrim{side}{dz}", (0.21, 0.022, 0.014), tuple(c + n * 0.006 + Vector((0, 0, dz))), "gloss", mat_lib, turn), False))
        t_ = Vector((n.y, -n.x, 0.0))
        for dx in (-0.098, 0.098):
            parts.append(apply_and_shade(make_box(f"fogside{side}{dx}", (0.014, 0.022, 0.104), tuple(c + n * 0.006 + t_ * dx), "gloss", mat_lib, turn), False))
        parts.append(apply_and_shade(make_box(f"fogback{side}", (0.19, 0.008, 0.076), tuple(c - n * 0.004), "matte", mat_lib, turn), False))
        parts.append(apply_and_shade(add_bevel(make_box(f"fog{side}", (0.15, 0.010, 0.034), tuple(c + n * 0.002), "fog", mat_lib, turn), 0.003, 1), False))

    # --- Sculpted Hood Cowl + Wipers + Corner Vents ---
    cowl_y0, cowl_y1 = 1.135, 1.65
    bm = bmesh.new()
    cowl_rings = []
    for k in range(10):
        t = k / 9.0
        y = lerp(cowl_y0, cowl_y1, t)
        hw = lerp(0.50, 0.30, t)
        z0 = hood_base_z(y) + 0.016
        h = max(0.008, lerp(0.490, z0 + 0.012, t**1.15) - z0)
        pts = [
            (-hw - 0.03, y, z0 - 0.010),
            (-hw, y, z0 + h * 0.55),
            (-hw + 0.05, y, z0 + h),
            (0.0, y, z0 + h + 0.007),
            (hw - 0.05, y, z0 + h),
            (hw, y, z0 + h * 0.55),
            (hw + 0.03, y, z0 - 0.010),
        ]
        cowl_rings.append([bm.verts.new(p) for p in pts])
    for r0, r1 in zip(cowl_rings, cowl_rings[1:]):
        for i in range(len(r0) - 1):
            f = bm.faces.new((r0[i], r0[i + 1], r1[i + 1], r1[i]))
            f.material_index = 1 if (2 <= i <= 3 and r0[i].co.y < 1.38) else 0
    bm.faces.new(cowl_rings[0])
    bm.faces.new(list(reversed(cowl_rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    parts.append(apply_and_shade(make_obj("cowl", bm, ["gloss", "matte"], mat_lib), False, sharp=math.radians(32)))
    for k in range(6):
        y = 1.16 + k * 0.036
        t = (y - cowl_y0) / (cowl_y1 - cowl_y0)
        hw = lerp(0.50, 0.30, t)
        z0 = hood_base_z(y) + 0.016
        h = max(0.008, lerp(0.490, z0 + 0.012, t**1.15) - z0)
        parts.append(apply_and_shade(add_bevel(make_box(f"cowlrib{k}", (2.0 * (hw - 0.07), 0.016, 0.014), (0.0, y, z0 + h + 0.004), "gloss", mat_lib), 0.004, 1), False))
    parts.append(apply_and_shade(add_bevel(make_box("cowlstrip", (1.76, 0.075, 0.034), (0.0, SCREEN[0][0] - 0.004, SCREEN[0][1] - 0.012), "gloss", mat_lib), 0.008, 1), False))
    for x in (-0.56, 0.0, 0.56):
        parts.append(apply_and_shade(make_box(f"wiper{x}", (0.46, 0.022, 0.016), (x, SCREEN[0][0] - 0.03, SCREEN[0][1] + 0.025), "matte", mat_lib, (0.75, 0, 0.05)), False))
    for side in (-1, 1):
        for k in range(4):
            y = 1.16 + k * 0.048
            w_ = 0.28 - k * 0.035
            parts.append(apply_and_shade(add_bevel(make_box(f"cornervent{side}{k}", (w_, 0.026, 0.012), (side * (0.905 - w_ * 0.5 - 0.02), y, hermite(HOOD_TOP_PTS, y) + 0.005), "gloss", mat_lib), 0.004, 1), False))

    # --- Greenhouse Pillars (A, B, C) + Windscreen + Front Amber Roof Markers ---
    for side in (-1, 1):
        # A-pillar (solid watertight lofted pillar)
        rings = []
        for k in range(7):
            t = k / 6.0
            z = lerp(BELT - 0.010, SCREEN[1][1] + 0.018, t)
            y_scr = lerp(SCREEN[0][0], SCREEN[1][0], t)
            y_r = lerp(A_FOOT + 0.012, A_HEAD + 0.012, t)
            xs = glass_x(z) + 0.014
            hw = lerp(0.865, 0.76, t)
            rings.append([
                (side * xs, y_r, z),
                (side * xs, y_scr + 0.038 - 0.02 * t, z),
                (side * (hw + 0.022), y_scr + 0.016, z),
                (side * (hw - 0.032), y_scr + 0.008, z),
                (side * (xs - 0.055), y_r, z),
            ])
        bm = bmesh.new()
        R = [[bm.verts.new(p) for p in r] for r in rings]
        for r0, r1 in zip(R, R[1:]):
            for i in range(5):
                bm.faces.new((r0[i], r0[(i + 1) % 5], r1[(i + 1) % 5], r1[i]))
        bm.faces.new(R[0])
        bm.faces.new(list(reversed(R[-1])))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        parts.append(apply_and_shade(make_obj(f"pillarA{side}", bm, "gloss", mat_lib), False, sharp=math.radians(40)))

        # B-pillar & C-pillar (sleek watertight gloss slabs)
        def make_pillar_slab(pname: str, outline: list[tuple[float, float]]) -> bpy.types.Object:
            bm_p = bmesh.new()
            outer = [bm_p.verts.new((side * (glass_x(z) + 0.012), y, z)) for y, z in outline]
            inner = [bm_p.verts.new((side * (glass_x(z) - 0.026), y, z)) for y, z in outline]
            bm_p.faces.new(outer)
            bm_p.faces.new(list(reversed(inner)))
            n = len(outline)
            for i in range(n):
                bm_p.faces.new((outer[i], outer[(i + 1) % n], inner[(i + 1) % n], inner[i]))
            bmesh.ops.recalc_face_normals(bm_p, faces=bm_p.faces)
            return apply_and_shade(make_obj(pname, bm_p, "gloss", mat_lib), False, sharp=math.radians(40))

        parts.append(make_pillar_slab(f"pillarB{side}", [(-0.165, BELT - 0.008), (-0.165, stock.gt(-0.165) + 0.025), (-0.275, stock.gt(-0.275) + 0.025), (-0.275, BELT - 0.008)]))
        kick = [(y, quarter_top(y) - 0.008) for y in [lerp(-0.985, -1.335, k / 6.0) for k in range(7)]]
        parts.append(make_pillar_slab(f"pillarC{side}", [(-0.96, stock.gt(-0.96) + 0.025)] + kick + [(-1.335, stock.gt(-1.335) + 0.025)]))

        # Beltline window seal trim (cleanly bridges door top to glass plane)
        seal_ys = [lerp(A_FOOT + 0.02, -1.34, k / 12.0) for k in range(13)]
        s_frames = [(Vector((side * (glass_x(BELT if y > -0.99 else quarter_top(y)) + 0.004), y, BELT if y > -0.99 else quarter_top(y))), Vector((side, 0, 0)), Vector((0, 0, 1))) for y in seal_ys]
        parts.append(apply_and_shade(sweep_solid(f"seal{side}", s_frames, [(0.0, -0.008), (0.048, -0.008), (0.048, 0.008), (0.0, 0.014)], "gloss", mat_lib), False, sharp=math.radians(40)))

    # Windscreen (flat reflective automotive glass)
    (sy0, sz0), (sy1, sz1) = SCREEN
    bm_ws = bmesh.new()
    bm_ws.faces.new([bm_ws.verts.new(p) for p in ((-0.865, sy0, sz0), (0.865, sy0, sz0), (0.76, sy1, sz1), (-0.76, sy1, sz1))])
    bmesh.ops.recalc_face_normals(bm_ws, faces=bm_ws.faces)
    if bm_ws.faces[0].normal.y < 0:
        bmesh.ops.reverse_faces(bm_ws, faces=bm_ws.faces)
    parts.append(apply_and_shade(make_obj("windscreen", bm_ws, "glass", mat_lib), False, flat=True))

    # Front amber clearance markers on roof header
    for k in (-1, 0, 1):
        z_m = stock.crown(ROOF_Y0 - 0.03) - 0.015 + 0.008
        parts.append(apply_and_shade(add_bevel(make_box(f"roofmarker{k}", (0.085, 0.045, 0.024), (k * 0.20, ROOF_Y0 - 0.03, z_m), "amber", mat_lib, (0.3, 0, 0)), 0.008, 1), False))

    # --- Side Mirrors & Flush Door Handles ---
    for side in (-1, 1):
        cx, cy, cz = side * 1.07, 0.6625, 0.52
        parts.append(apply_and_shade(add_bevel(make_box(f"mirrorshell{side}", (0.22, 0.115, 0.135), (cx, cy + 0.0075, cz + 0.0325), "paint", mat_lib), 0.018, 2), False))
        parts.append(apply_and_shade(add_bevel(make_box(f"mirrorbase{side}", (0.22, 0.115, 0.07), (cx, cy + 0.0075, cz - 0.068), "gloss", mat_lib), 0.012, 2), False))
        parts.append(apply_and_shade(make_box(f"mirrorsignal{side}", (0.205, 0.006, 0.022), (cx, cy + 0.068, cz - 0.03), "glass", mat_lib), False))
        for dz in (-0.093, 0.093):
            parts.append(apply_and_shade(make_box(f"mirrorrimh{side}{dz}", (0.22, 0.025, 0.014), (cx, cy - 0.0625, cz + dz), "gloss", mat_lib), False))
        for dx in (-0.103, 0.103):
            parts.append(apply_and_shade(make_box(f"mirrorrimv{side}{dx}", (0.014, 0.025, 0.20), (cx + dx, cy - 0.0625, cz), "gloss", mat_lib), False))
        parts.append(apply_and_shade(make_box(f"mirrorglass{side}", (0.194, 0.005, 0.174), (cx, cy - 0.0525, cz), "mirror", mat_lib), False))
        foot = Vector((side * (W - d_in(0.33) - 0.01), 0.71, 0.33))
        top = Vector((side * 0.99, cy + 0.02, cz - 0.09))
        mid = (foot + top) * 0.5
        v = top - foot
        parts.append(apply_and_shade(add_bevel(make_box(f"mirrorstalk{side}", (0.05, 0.06, v.length + 0.03), tuple(mid), "gloss", mat_lib, (-math.atan2(v.y, v.z), math.atan2(v.x, v.z), 0)), 0.012, 1), False))
        for y in (0.05, -0.81):
            parts.append(apply_and_shade(add_bevel(make_box(f"handle{side}{y}", (0.014, 0.19, 0.034), (side * (W - d_in(0.145) + 0.005), y, 0.145), "paint", mat_lib), 0.004, 1), False))

    # --- Interior Dashboard, Screens, Console, Door Cards, Grab Handles, Four Two-Tone Seats ---
    wall = 0.775
    dash_top = BELT - 0.025
    dash_face = 0.54
    parts.append(apply_and_shade(add_bevel(make_box("dash", (2.0 * wall - 0.02, 0.52, 0.32), (0.0, 0.79, dash_top - 0.16), "cabin", mat_lib), 0.04, 1), False))
    parts.append(apply_and_shade(make_box("dashstrip", (0.60, 0.012, 0.026), (0.47, dash_face - 0.004, dash_top - 0.10), "bronze", mat_lib), False))
    parts.append(apply_and_shade(make_box("dashshelf", (0.64, 0.012, 0.075), (0.47, dash_face - 0.003, dash_top - 0.165), "trimlight", mat_lib), False))
    for x in (-(wall - 0.06), wall - 0.06):
        parts.append(apply_and_shade(make_box(f"vent{x}", (0.05, 0.014, 0.17), (x, dash_face - 0.005, dash_top - 0.12), "bronze", mat_lib), False))
    for nm, x, wide, tall, z in (("cluster", -0.45, 0.31, 0.135, dash_top - 0.035), ("centre", 0.0, 0.40, 0.215, dash_top - 0.045)):
        parts.append(apply_and_shade(add_bevel(make_box(f"{nm}slab", (wide, 0.03, tall), (x, dash_face - 0.03, z), "gloss", mat_lib, (-0.10, 0, 0)), 0.008, 1), False))
        parts.append(apply_and_shade(make_box(f"{nm}face", (wide - 0.035, 0.004, tall - 0.035), (x, dash_face - 0.047, z + 0.0015), "screen", mat_lib, (-0.10, 0, 0)), False))
    parts.append(apply_and_shade(make_box("toggles", (0.36, 0.06, 0.05), (0.0, dash_face - 0.02, dash_top - 0.20), "gloss", mat_lib), False))
    parts.append(apply_and_shade(make_box("togglestrip", (0.32, 0.01, 0.012), (0.0, dash_face - 0.052, dash_top - 0.195), "silver", mat_lib), False))
    parts.append(apply_and_shade(add_bevel(make_box("console", (0.30, 1.10, 0.42), (0.0, 0.0, -0.08), "cabin", mat_lib), 0.03, 1), False))
    parts.append(apply_and_shade(make_box("consoletray", (0.20, 0.42, 0.012), (0.0, 0.20, 0.134), "trimlight", mat_lib), False))
    parts.append(apply_and_shade(add_bevel(make_box("shifter", (0.065, 0.11, 0.075), (-0.03, -0.08, 0.165), "gloss", mat_lib), 0.015, 1), False))
    parts.append(apply_and_shade(make_box("rearconsole", (0.20, 0.55, 0.25), (0.0, -1.05, -0.16), "cabin", mat_lib), False))
    parts.append(apply_and_shade(make_box("intmirror", (0.25, 0.025, 0.065), (0.0, 0.60, stock.crown(0.60) - 0.10), "gloss", mat_lib), False))
    for side in (-1, 1):
        for nm, y, ln in (("front", 0.05, 0.92), ("rear", -0.72, 0.86)):
            parts.append(apply_and_shade(make_box(f"card{nm}{side}", (0.022, ln, 0.26), (side * (wall - 0.055), y, BELT - 0.19), "trimlight", mat_lib), False))
            parts.append(apply_and_shade(add_bevel(make_box(f"armrest{nm}{side}", (0.085, ln * 0.72, 0.055), (side * (wall - 0.09), y - 0.04, BELT - 0.31), "seat", mat_lib), 0.015, 1), False))
        parts.append(apply_and_shade(make_box(f"grab{side}", (0.03, 0.03, 0.20), (side * (wall - 0.09), 0.80, BELT + 0.16), "cabin", mat_lib, (0.55, 0, 0)), False))
    for x, y, wide in ((-0.45, -0.22, 0.52), (0.45, -0.22, 0.52), (-0.30, -1.17, 0.36), (0.30, -1.17, 0.36)):
        parts.append(apply_and_shade(add_bevel(make_box(f"squab{x}{y}", (wide, 0.52, 0.13), (x, y + 0.05, -0.20), "seat", mat_lib), 0.04, 1), False))
        parts.append(apply_and_shade(add_bevel(make_box(f"backrest{x}{y}", (wide - 0.02, 0.12, 0.62), (x, y - 0.26, 0.13), "seat", mat_lib, (-0.13, 0, 0)), 0.04, 1), False))
        parts.append(apply_and_shade(add_bevel(make_box(f"headrest{x}{y}", (min(0.25, wide - 0.08), 0.09, 0.17), (x, y - 0.31, 0.55), "seat", mat_lib, (-0.13, 0, 0)), 0.03, 1), False))
        parts.append(apply_and_shade(make_box(f"squabmid{x}{y}", (wide - 0.22, 0.40, 0.012), (x, y + 0.06, -0.131), "trimlight", mat_lib), False))
        parts.append(apply_and_shade(make_box(f"backmid{x}{y}", (wide - 0.24, 0.012, 0.42), (x, y - 0.198, 0.11), "trimlight", mat_lib, (-0.13, 0, 0)), False))
        parts.append(apply_and_shade(make_box(f"plaque{x}{y}", (0.07, 0.012, 0.022), (x, y - 0.232, 0.375), "bronze", mat_lib, (-0.13, 0, 0)), False))

    return parts


def build_shared_rear_hardware(mat_lib: dict[str, bpy.types.Material]) -> list[bpy.types.Object]:
    """
    Rear hardware shared across all 4 builds (placed in 4x4 coordinates; shifted -1.30 m Y /
    +1.30 m game Z at runtime for 6x6 Leviathan): tail lamps, D-pillars, spare wheel + hard cover,
    rear step bumper core, hitch, rear skid, gate handle/hinges, shark fin, rear stop lamp & markers.
    """
    stock = BuildSpec("stock")
    parts: list[bpy.types.Object] = []
    xl = 0.72
    lamp_lo, lamp_hi = 0.02, 0.49
    rear_glass = (0.70, GATE_TOP + 0.005, 0.84)

    def back_y(z: float) -> float:
        return lerp(stock.y_gate + 0.085, stock.y_spoil + 0.012, min(1.0, max(0.0, (z - rear_glass[1]) / (rear_glass[2] - rear_glass[1]))))

    # Tailgate seal, header, valance, handle, hinges
    parts.append(apply_and_shade(make_box("gateseal", (2.0 * xl, 0.10, 0.020), (0.0, stock.y_gate + 0.05, GATE_TOP + 0.002), "gloss", mat_lib), False))
    parts.append(apply_and_shade(make_box("rearheader", (2.0 * rear_glass[0] + 0.08, 0.04, 0.075), (0.0, stock.y_spoil + 0.02, rear_glass[2] + 0.03), "gloss", mat_lib), False))
    parts.append(apply_and_shade(make_box("valance", (1.14, 0.06, 0.18), (0.0, stock.y_gate + 0.02, -0.18), "accent", mat_lib), False))
    parts.append(apply_and_shade(add_bevel(make_box("gatehandle", (0.035, 0.032, 0.16), (-0.62, stock.y_gate - 0.018, 0.22), "gloss", mat_lib), 0.01, 1), False))
    for z in (0.02, 0.40):
        parts.append(apply_and_shade(add_bevel(make_box(f"hinge{z}", (0.10, 0.036, 0.05), (xl - 0.08, stock.y_gate - 0.018, z), "gloss", mat_lib), 0.012, 1), False))

    # Rear tail lamps (flush recessed housings with zero surround gap + crisp vertical ruby signature!)
    for side in (-1, 1):
        xs_c = stock.x_quarter(stock.q_end) - d_in(0.25)
        cx_c, cy_c = stock.x_quarter(stock.q_end) - RC, stock.y_gate + RC
        rx, ry = max(0.03, xs_c - cx_c), max(0.03, cy_c - stock.y_gate)
        path = [(Vector((xs_c, stock.q_end, 0.0)), Vector((1, 0, 0)))]
        for k in range(7):
            th = math.pi * 0.5 * k / 6.0
            p = Vector((cx_c + rx * math.cos(th), cy_c - ry * math.sin(th), 0.0))
            n = Vector((math.cos(th) / rx, -math.sin(th) / ry, 0.0)).normalized()
            path.append((p, n))
        for k in (1, 2):
            x_ = lerp(cx_c, xl, k / 2.0)
            path.append((Vector((x_, stock.y_gate, 0.0)), Vector((0, -1, 0))))
        frames = [(Vector((side * p.x, p.y, 0.0)), Vector((-side * n.x, -n.y, 0.0)), Vector((0, 0, 1))) for p, n in path]
        depth = 0.032
        parts.append(
            apply_and_shade(
                sweep_solid(
                    f"lamphouse{side}",
                    frames,
                    [
                        (-0.008, lamp_lo),
                        (-0.008, lamp_lo + 0.014),
                        (depth, lamp_lo + 0.014),
                        (depth, lamp_hi - 0.014),
                        (-0.008, lamp_hi - 0.014),
                        (-0.008, lamp_hi),
                        (depth + 0.035, lamp_hi),
                        (depth + 0.035, lamp_lo),
                    ],
                    "gloss",
                    mat_lib,
                ),
                False,
                sharp=math.radians(28),
            )
        )
        # Signature ruby LED frame + reverse strip + outer side marker (proud of recessed chamber!)
        parts.append(apply_and_shade(make_box(f"tailtop{side}", (0.140, 0.016, 0.026), (side * 0.805, stock.y_gate - 0.010, 0.415), "tail", mat_lib), False))
        parts.append(apply_and_shade(make_box(f"tailbot{side}", (0.140, 0.016, 0.026), (side * 0.805, stock.y_gate - 0.010, 0.090), "tail", mat_lib), False))
        parts.append(apply_and_shade(make_box(f"tailout{side}", (0.026, 0.016, 0.35), (side * 0.862, stock.y_gate - 0.010, 0.252), "tail", mat_lib), False))
        parts.append(apply_and_shade(make_box(f"tailin{side}", (0.026, 0.016, 0.35), (side * 0.748, stock.y_gate - 0.010, 0.252), "tail", mat_lib), False))
        parts.append(apply_and_shade(make_box(f"tailrev{side}", (0.014, 0.014, 0.24), (side * 0.805, stock.y_gate - 0.008, 0.252), "silver", mat_lib), False))
        parts.append(apply_and_shade(make_box(f"tailside{side}", (0.016, 0.028, 0.30), (side * (xs_c + 0.006), stock.q_end - 0.015, 0.252), "tail", mat_lib), False))
        parts.append(apply_and_shade(add_bevel(make_box(f"reflector{side}", (0.035, 0.022, 0.12), (side * 0.89, stock.rear - 0.006, -0.10), "tail", mat_lib), 0.006, 1), False))

        # D-pillar (gloss black corner pillar tying belt/quarter smoothly into sculpted rear roof ridge)
        rings = []
        for k in range(7):
            v = k / 6.0
            pts_o, pts_i = [], []
            for sidx in range(8):
                zb = lerp(KICK, GATE_TOP, min(1.0, sidx / 7.0)) - 0.006
                zt = stock.gt(stock.q_rear) + 0.024 if sidx < 4 else stock.crown(stock.y_spoil) - 0.045
                z = lerp(zb, zt, v)
                yb = back_y(z) - 0.006
                rd = max(0.03, min(0.12, stock.q_rear - 0.02 - yb))
                cx_d, cy_d = rear_glass[0] - 0.01, yb + rd
                xs_d = glass_x(z) + 0.014
                if sidx == 0:
                    p, n = Vector((xs_d, stock.q_rear + 0.015, z)), Vector((1, 0, 0))
                else:
                    th = math.pi * 0.5 * (sidx - 1) / 6.0
                    p = Vector((cx_d + (xs_d - cx_d) * math.cos(th), cy_d - rd * math.sin(th), z))
                    n = Vector((math.cos(th) / max(0.01, xs_d - cx_d), -math.sin(th) / rd, 0.0)).normalized()
                pts_o.append(p)
                pts_i.append(p - n * 0.045)
            rings.append([Vector((side * p.x, p.y, p.z)) for p in pts_o + pts_i[::-1]])
        bm_d = bmesh.new()
        R = [[bm_d.verts.new(p) for p in r] for r in rings]
        dn = len(rings[0])
        for r0, r1 in zip(R, R[1:]):
            for i in range(dn):
                bm_d.faces.new((r0[i], r0[(i + 1) % dn], r1[(i + 1) % dn], r1[i]))
        bm_d.faces.new(R[0])
        bm_d.faces.new(list(reversed(R[-1])))
        bmesh.ops.recalc_face_normals(bm_d, faces=bm_d.faces)
        parts.append(apply_and_shade(make_obj(f"pillarD{side}", bm_d, "gloss", mat_lib), False, sharp=math.radians(40)))

    # Rear bumper center step, hitch receiver, recovery hook, rear skid valance
    parts.append(apply_and_shade(add_bevel(make_box("rearstep", (1.14, 0.24, 0.30), (0.0, stock.rear + 0.12, -0.33), "accent", mat_lib), 0.015, 2), False))
    parts.append(apply_and_shade(make_box("steppad", (1.00, 0.16, 0.012), (0.0, stock.rear + 0.10, -0.174), "matte", mat_lib), False))
    parts.append(apply_and_shade(add_bevel(make_box("hitch", (0.075, 0.08, 0.075), (0.0, stock.rear + 0.02, -0.36), "gloss", mat_lib), 0.008, 1), False))
    parts.append(apply_and_shade(add_bevel(make_box("rearhook", (0.03, 0.06, 0.06), (0.32, stock.rear + 0.01, -0.36), "gloss", mat_lib), 0.008, 1), False))
    parts.append(apply_and_shade(add_bevel(make_box("rearskid", (1.02, 0.05, 0.12), (0.0, stock.rear + 0.05, -0.44), "silver", mat_lib, (0.35, 0, 0)), 0.018, 1), False))

    # Rear roof markers, dorsal shark fin, center stop lamp under overhanging rear spoiler ridge
    for k in (-1, 0, 1):
        parts.append(apply_and_shade(add_bevel(make_box(f"rearmarker{k}", (0.085, 0.035, 0.022), (k * 0.20, stock.y_spoil + 0.04, stock.crown(stock.y_spoil + 0.04) - 0.004), "tail", mat_lib), 0.006, 1), False))
    fin_y = stock.y_spoil + 0.22
    bm_f = bmesh.new()
    fin_out = [(fin_y + 0.13, stock.crown(fin_y + 0.13) - 0.02), (fin_y - 0.01, stock.crown(fin_y) + 0.072), (fin_y - 0.03, stock.crown(fin_y - 0.03) - 0.02)]
    vs = [bm_f.verts.new((-0.022, y, z)) for y, z in fin_out]
    f_f = bm_f.faces.new(vs)
    ex = bmesh.ops.extrude_face_region(bm_f, geom=[f_f])
    bmesh.ops.translate(bm_f, vec=(0.044, 0, 0), verts=[g for g in ex["geom"] if isinstance(g, bmesh.types.BMVert)])
    bmesh.ops.recalc_face_normals(bm_f, faces=bm_f.faces)
    parts.append(apply_and_shade(add_bevel(make_obj("fin", bm_f, "gloss", mat_lib), 0.008, 1), False))
    parts.append(apply_and_shade(add_bevel(make_box("stoplamp", (0.52, 0.026, 0.022), (0.0, stock.y_spoil - 0.03, stock.crown(stock.y_spoil) - 0.045), "tail", mat_lib), 0.006, 1), False))

    # Spare wheel under its painted hard cover (outer ring uses gloss -> #529 3rd Trim channel!)
    def disc(dname: str, rad: float, dep: float, y: float, mat: str, segs: int = 24) -> bpy.types.Object:
        bm_d = bmesh.new()
        bmesh.ops.create_cone(
            bm_d,
            cap_ends=True,
            cap_tris=False,
            segments=segs,
            radius1=rad,
            radius2=rad,
            depth=dep,
            matrix=Matrix.Translation((0.0, y, SPARE_Z)) @ Matrix.Rotation(math.pi * 0.5, 4, "X"),
        )
        return make_obj(dname, bm_d, mat, mat_lib)

    parts.append(apply_and_shade(add_bevel(disc("sparetyre", 0.447, 0.30, stock.y_gate - 0.14, "gloss"), 0.028, 2), False))
    parts.append(apply_and_shade(add_bevel(disc("sparecover", 0.39, 0.05, stock.y_gate - 0.305, "paint"), 0.018, 2), False))
    parts.append(apply_and_shade(add_bevel(disc("spareboss", 0.225, 0.03, stock.y_gate - 0.335, "paint", 20), 0.012, 1), False))
    parts.append(apply_and_shade(add_bevel(make_box("sparemount", (0.20, 0.05, 0.30), (0.0, stock.y_gate - 0.01, SPARE_Z), "gloss", mat_lib), 0.01, 1), False))

    return parts


# ============================================================================================
# 5. CONFIG-SPECIFIC EXTERIOR TRIM (BUMPERS, FLARES, ROCKERS, MUDFLAPS, QUARTER GLASS, BELLY)
# ============================================================================================
def build_config_trim(spec: BuildSpec, mat_lib: dict[str, bpy.types.Material]) -> list[bpy.types.Object]:
    parts: list[bpy.types.Object] = []

    # --- Full-Width Closed Front Bumper Corners (NEVER clipped open on road/offroad/6x6!) ---
    right_bp = [(1.035, 2.09, 0.0), (0.995, 2.19, 0.0), (0.93, 2.27, 0.0), (0.83, 2.33, 0.0), (0.68, 2.40, 0.0), (0.55, BUMPER_Y, 0.0)]
    if spec.chamfer:
        # Chamfered tracks build trims bumper outer cheeks neatly along front arch chamfer
        right_bp = [(0.83, 2.33, 0.0), (0.68, 2.40, 0.0), (0.55, BUMPER_Y, 0.0)]
    elif spec.config == "offroad":
        # Clear oversized Behemoth tire cleanly while keeping closed solid bumper corner caps!
        right_bp = [(0.96, 2.24, 0.0), (0.90, 2.29, 0.0), (0.82, 2.34, 0.0), (0.68, 2.40, 0.0), (0.55, BUMPER_Y, 0.0)]
    b_path = right_bp + [(-x, y, 0.0) for x, y, _ in reversed(right_bp)]
    b_prof = [
        (0.0, -0.43),
        (0.0, BUMPER_TOP - 0.048),
        (0.008, BUMPER_TOP - 0.022),
        (0.020, BUMPER_TOP + 0.012),
        (0.24, BUMPER_TOP + 0.012),
        (0.24, -0.525),
        (0.07, -0.525),
        (0.014, -0.48),
    ]
    parts.append(apply_and_shade(sweep_solid("front-bumper", inward_frames(plan_frames(b_path)), b_prof, "accent", mat_lib), False, sharp=math.radians(35)))

    # --- Rear Corner Bumpers (Closed corners wrapping smoothly to rear wheel arch!) ---
    rear_tuck = spec.arches[-1]["curve"][0][0] + 0.02
    for side in (-1, 1):
        r_pts = [(side * x_, spec.rear + dy, 0.0) for x_, dy in ((0.54, 0.0), (0.80, 0.0), (0.85, 0.045), (0.92, 0.095), (0.955, 0.155), (0.985, 0.225), (1.015, 0.305))]
        if not spec.chamfer and spec.config != "offroad":
            r_pts.append((side * (W + 0.028), rear_tuck, 0.0))
        sign = -1.0 if side > 0 else 1.0
        rf = [(o, n * sign, up) for o, n, up in plan_frames(r_pts)]
        r_prof = [(0.0, -0.46), (0.0, REAR_BUMPER_TOP - 0.015), (0.02, REAR_BUMPER_TOP), (0.24, REAR_BUMPER_TOP), (0.24, -0.50), (0.05, -0.50)]
        parts.append(apply_and_shade(sweep_solid(f"rearbumper{side}", rf, r_prof, "accent", mat_lib), False, sharp=math.radians(35)))

    # --- Squared Black Wheel-Arch Flares (Accent channel!) ---
    lip_out = max(W + 0.095, spec.hub_x + 0.185)
    for a in spec.arches:
        c = [(y, z) for y, z in a["curve"] if y < CHAMFER_Y + 0.04]
        if len(c) < 2:
            continue
        for side in (-1, 1):
            frames = []
            for k, (y, z) in enumerate(c):
                y0, z0 = c[max(0, k - 1)]
                y1, z1 = c[min(len(c) - 1, k + 1)]
                t = Vector((0.0, y1 - y0, z1 - z0)).normalized()
                out = Vector((0.0, -t.z, t.y))
                if out.dot(Vector((0.0, y - a["axle"], z - (a["top"] - 0.5)))) < 0.0:
                    out = -out
                xs = spec.x_plan(y) - d_in(z) + fender_bulge(y) + quarter_bulge(y)
                frames.append((Vector((side * xs, y, z)), out, Vector((side, 0, 0)), max(0.05, lip_out - xs)))
            bm = bmesh.new()
            rings = []
            for o, u_ax, v_ax, f_w in frames:
                # Deep inner return lip (-0.28 m into wheel well) seals the flare solidly to the manifold body shell!
                prof = [(-0.026, -0.28), (-0.024, f_w), (0.056, f_w), (0.092, f_w * 0.35), (0.096, -0.12)]
                rings.append([bm.verts.new(o + u_ax * u + v_ax * v) for u, v in prof])
            for r0, r1 in zip(rings, rings[1:]):
                for i in range(5):
                    bm.faces.new((r0[i], r0[(i + 1) % 5], r1[(i + 1) % 5], r1[i]))
            bm.faces.new(rings[0])
            bm.faces.new(list(reversed(rings[-1])))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            parts.append(apply_and_shade(make_obj(f"flare{a['axle']}{side}", bm, "accent", mat_lib), False, sharp=math.radians(35)))

    # --- Sculpted Automotive Mudflaps behind Front & Rear Wheel Arches! ---
    if not spec.chamfer:
        for is_front, a in ((True, spec.arches[0]), (False, spec.arches[1])):
            foot_y, foot_z = a["curve"][0]  # Rear foot of the wheel arch
            flap_w = 0.25 if spec.config != "offroad" else 0.30
            flap_h = 0.22 if is_front else 0.25
            flap_y = foot_y - 0.025
            flap_z = foot_z - flap_h * 0.42
            for side in (-1, 1):
                fx = side * (lip_out - flap_w * 0.52)
                bm_mf = bmesh.new()
                # Sculpted tapered contour (wider at bottom, beveled outer edge, curved subtly rearward)
                top_w, bot_w = flap_w * 0.88, flap_w * 1.02
                th = 0.016
                # 4 top verts, 4 bottom verts -> closed manifold tapered mudflap
                coords = [
                    (fx - side * top_w * 0.5, flap_y + th * 0.5, flap_z + flap_h * 0.5),
                    (fx + side * top_w * 0.5, flap_y + th * 0.5, flap_z + flap_h * 0.5),
                    (fx + side * top_w * 0.5, flap_y - th * 0.5, flap_z + flap_h * 0.5),
                    (fx - side * top_w * 0.5, flap_y - th * 0.5, flap_z + flap_h * 0.5),
                    (fx - side * bot_w * 0.5, flap_y + th * 0.5 - 0.022, flap_z - flap_h * 0.5),
                    (fx + side * bot_w * 0.5, flap_y + th * 0.5 - 0.022, flap_z - flap_h * 0.5),
                    (fx + side * bot_w * 0.5, flap_y - th * 0.5 - 0.022, flap_z - flap_h * 0.5),
                    (fx - side * bot_w * 0.5, flap_y - th * 0.5 - 0.022, flap_z - flap_h * 0.5),
                ]
                vs = [bm_mf.verts.new(c) for c in coords]
                bm_mf.faces.new((vs[0], vs[1], vs[2], vs[3]))
                bm_mf.faces.new((vs[7], vs[6], vs[5], vs[4]))
                for i in range(4):
                    j = (i + 1) % 4
                    bm_mf.faces.new((vs[i], vs[j], vs[4 + j], vs[4 + i]))
                bmesh.ops.recalc_face_normals(bm_mf, faces=bm_mf.faces)
                parts.append(apply_and_shade(add_bevel(make_obj(f"mudflap_{'f' if is_front else 'r'}_{side}", bm_mf, "matte", mat_lib), 0.005, 1), False))

    # --- Rockers, Tubular Rock Sliders & Step Pads ---
    front_foot = spec.arches[0]["curve"][0][0]
    rear_foot = spec.arches[1]["curve"][-1][0]
    y0 = front_foot - (0.24 if spec.config in ("offroad", "tracks") else 0.08)
    y1 = rear_foot + (0.24 if spec.config in ("offroad", "tracks") else 0.08)
    if y0 - y1 > 0.35:
        for side in (-1, 1):
            parts.append(apply_and_shade(add_bevel(make_box(f"rocker{side}", (0.16, y0 - y1, 0.22), (side * (W - 0.09), (y0 + y1) * 0.5, -0.49), "accent", mat_lib), 0.015, 1), False))
            bm_s = bmesh.new()
            bmesh.ops.create_cone(
                bm_s,
                cap_ends=True,
                cap_tris=False,
                segments=10,
                radius1=0.034,
                radius2=0.034,
                depth=max(0.3, y0 - y1 - 0.12),
                matrix=Matrix.Translation((side * (W + 0.015), (y0 + y1) * 0.5, -0.555)) @ Matrix.Rotation(math.pi * 0.5, 4, "X"),
            )
            parts.append(apply_and_shade(make_obj(f"slider{side}", bm_s, "accent", mat_lib), False, sharp=math.radians(40)))
            for sy in ((FRONT_DOOR[0] + FRONT_DOOR[1]) * 0.5 - 0.05, (REAR_DOOR[0] + REAR_DOOR[1]) * 0.5):
                if y1 + 0.22 < sy < y0 - 0.22:
                    parts.append(apply_and_shade(add_bevel(make_box(f"step{side}{sy:.2f}", (0.12, 0.36, 0.022), (side * (W + 0.03), sy, -0.513), "matte", mat_lib), 0.006, 1), False))

    # --- Fixed Quarter Glass (config-length dependent for 6x6 stretch!) ---
    for side in (-1, 1):
        bm_q = bmesh.new()
        q_pts = [
            (-1.32, KICK + 0.004),
            (-1.31, spec.gt(-1.31)),
            (lerp(-1.31, spec.q_rear - 0.02, 0.5), spec.gt(lerp(-1.31, spec.q_rear - 0.02, 0.5))),
            (spec.q_rear - 0.02, spec.gt(spec.q_rear - 0.02)),
            (spec.q_rear - 0.01, KICK + 0.004),
        ]
        bm_q.faces.new([bm_q.verts.new((side * glass_x(z), y, z)) for y, z in q_pts])
        bmesh.ops.recalc_face_normals(bm_q, faces=bm_q.faces)
        if bm_q.faces[0].normal.x * side < 0:
            bmesh.ops.reverse_faces(bm_q, faces=bm_q.faces)
        parts.append(apply_and_shade(make_obj(f"glass2{side}", bm_q, "glass", mat_lib), False, flat=True))

    # --- Underbody Satin Steel Battery Armor & Control Arms ---
    belly_front, belly_rear = FRONT - 0.42, spec.rear + 0.34
    belly_x = min(0.54, min(spec.well_depth(a) for a in spec.arches) - 0.05)
    parts.append(apply_and_shade(add_bevel(make_box("belly", (2.0 * belly_x, belly_front - belly_rear, 0.028), (0.0, (belly_front + belly_rear) * 0.5, SILL - 0.055), "silver", mat_lib), 0.008, 1), False))
    if not spec.pods:
        arm_end = spec.hub_x - spec.wheel_hw - 0.02
        for ay in spec.axles:
            for side in (-1, 1):
                for dy in (-0.11, 0.11):
                    parts.append(apply_and_shade(make_box(f"arm{ay}{side}{dy}", (max(0.08, arm_end - 0.50), 0.05, 0.04), (side * (0.50 + max(0.08, arm_end - 0.50) * 0.5), ay + dy, spec.rest_hub - 0.09), "silver", mat_lib), False))

    return parts


# ============================================================================================
# 6. SLIDING SKY PANELS, DROP GLASS, STEERING WHEEL & FLEET TIRE OPTIONS (A / B / C!)
# ============================================================================================
def build_sky_panels(mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    """Four tinted sliding Sky Panels ONLY (center longitudinal spine stays fixed in roof frame!)."""
    stock = BuildSpec("stock")
    panels: list[bpy.types.Object] = []
    for k, (a, b) in enumerate(BAYS):
        for side in (-1, 1):
            xs = [lerp(0.048, 0.725, t / 4.0) for t in range(5)]
            ys = [lerp(a - 0.012, b + 0.012, t / 4.0) for t in range(5)]
            bm = bmesh.new()
            grid = [[bm.verts.new((side * x, y, stock.crown(y) - 0.020 * (x / 0.9) ** 2 - 0.004)) for y in ys] for x in xs]
            for i in range(len(xs) - 1):
                for j in range(len(ys) - 1):
                    bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            if sum(f.normal.z for f in bm.faces) < 0:
                bmesh.ops.reverse_faces(bm, faces=bm.faces)
            o = make_obj(f"panel{k}{side}", bm, "glass", mat_lib)
            sol = o.modifiers.new("thick", "SOLIDIFY")
            sol.thickness = 0.016
            sol.offset = -1
            sol.use_rim = True
            panels.append(apply_and_shade(o, False, flat=False, sharp=math.radians(32)))
    return join_objects("omega-roof", panels)


def build_drop_glass(mat_lib: dict[str, bpy.types.Material]) -> tuple[bpy.types.Object, bpy.types.Object]:
    """Side door windows (shared) and tailgate window (shifted on 6x6)."""
    stock = BuildSpec("stock")
    side_panes: list[bpy.types.Object] = []
    for side in (-1, 1):
        front_pts = (
            [(A_FOOT, BELT + 0.004)]
            + [(lerp(A_FOOT, A_HEAD, k / 5.0), lerp(BELT, stock.gt(A_HEAD) + 0.028, k / 5.0)) for k in range(1, 5)]
            + [(A_HEAD - 0.04, stock.gt(A_HEAD - 0.04) + 0.028)]
            + [(y, stock.gt(y) + 0.028) for y in (0.3, 0.0, -0.18)]
            + [(-0.18, BELT + 0.004)]
        )
        rear_pts = (
            [(-0.265, BELT + 0.004), (-0.265, stock.gt(-0.265) + 0.028)]
            + [(y, stock.gt(y) + 0.028) for y in (-0.5, -0.75)]
            + [(-0.97, stock.gt(-0.97) + 0.028), (-0.995, BELT + 0.004)]
        )
        for nm, pts in ((f"glass0{side}", front_pts), (f"glass1{side}", rear_pts)):
            bm = bmesh.new()
            bm.faces.new([bm.verts.new((side * glass_x(z), y, z)) for y, z in pts])
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            if bm.faces[0].normal.x * side < 0:
                bmesh.ops.reverse_faces(bm, faces=bm.faces)
            side_panes.append(apply_and_shade(make_obj(nm, bm, "glass", mat_lib), False, flat=True))
    side_obj = join_objects("omega-drop-glass-side", side_panes)

    rear_glass = (0.70, GATE_TOP + 0.005, 0.84)

    def back_y(z: float) -> float:
        return lerp(stock.y_gate + 0.085, stock.y_spoil + 0.012, min(1.0, max(0.0, (z - rear_glass[1]) / (rear_glass[2] - rear_glass[1]))))

    bm_b = bmesh.new()
    bm_b.faces.new([bm_b.verts.new((x, back_y(z), z)) for x, z in ((-rear_glass[0], rear_glass[1]), (-rear_glass[0], rear_glass[2]), (rear_glass[0], rear_glass[2]), (rear_glass[0], rear_glass[1]))])
    bmesh.ops.recalc_face_normals(bm_b, faces=bm_b.faces)
    if bm_b.faces[0].normal.y > 0:
        bmesh.ops.reverse_faces(bm_b, faces=bm_b.faces)
    back_obj = apply_and_shade(make_obj("omega-drop-glass-back", bm_b, "glass", mat_lib), False, flat=True)
    return side_obj, back_obj


def build_steering(mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    axis = Vector((0.0, -math.cos(WHEEL_RAKE), math.sin(WHEEL_RAKE)))
    q = axis.to_track_quat("Z", "Y")
    pieces: list[bpy.types.Object] = []
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, segments=8, radius=0.016)
    bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi * 0.5, 3, "X"))
    bmesh.ops.translate(bm, verts=bm.verts, vec=(WHEEL_RIM, 0, 0))
    bmesh.ops.spin(bm, geom=bm.verts[:] + bm.edges[:], cent=(0, 0, 0), axis=(0, 0, 1), angle=math.tau, steps=24, use_merge=True)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    pieces.append(make_obj("rim", bm, "cabin", mat_lib))
    for a in (0.0, math.pi, -math.pi * 0.5):
        pieces.append(make_box("spoke", (WHEEL_RIM - 0.03, 0.03, 0.012), ((WHEEL_RIM * 0.5 + 0.015) * math.cos(a), (WHEEL_RIM * 0.5 + 0.015) * math.sin(a), -0.012), "cabin", mat_lib, (0, 0, a)))
    pieces.append(add_bevel(make_box("hub", (0.13, 0.11, 0.035), (0, 0, -0.012), "gloss", mat_lib), 0.012, 1))
    for x in (-0.085, 0.085):
        pieces.append(make_box(f"pad{x}", (0.035, 0.05, 0.014), (x, 0, -0.004), "silver", mat_lib))
    pieces.append(make_box("column", (0.055, 0.055, 0.40), (0, 0, -0.22), "cabin", mat_lib))
    for p in pieces:
        p.matrix_world = Matrix.Translation(WHEEL_AT) @ q.to_matrix().to_4x4() @ p.matrix_world
        apply_and_shade(p, False)
    w = join_objects("omega-steering", pieces)
    w.data.set_sharp_from_angle(angle=0.6)
    return w


def build_wheel(
    name: str,
    radius: float,
    width: float,
    style: str,
    mat_lib: dict[str, bpy.types.Material],
) -> bpy.types.Object:
    """
    Build the Class-A beadlock rim + tire carcass in one of three fleet tire modes:
      - 'smooth':   Option B / Option A road (clean smooth carcass; 100% procedural TSL tread & sidewall, zero double-stacking!)
      - 'hybrid':   Option A off-road Behemoth (clean smooth crown for procedural TSL tread + macro shoulder silhouette lugs on sidewall edge ONLY!)
      - 'sculpted': Option C preview only (full sculpted 3D crown + shoulder + sidewall lugs; used with bump tread disabled!)
    """
    R, W_ = radius, width * 0.5
    rim = 0.232
    tyre = spin_profile(
        "tyre",
        [
            (rim, -W_ * 0.80),
            (rim + 0.025, -W_ * 0.94),
            (R * 0.78, -W_ * 1.03),
            (R * 0.93, -W_ * 1.00),
            (R * 0.985, -W_ * 0.91),
            (R, -W_ * 0.74),
            (R, W_ * 0.74),
            (R * 0.985, W_ * 0.91),
            (R * 0.93, W_ * 1.00),
            (R * 0.78, W_ * 1.03),
            (rim + 0.025, W_ * 0.94),
            (rim, W_ * 0.80),
        ],
        32,
        "tyre",
        mat_lib,
    )
    pieces: list[bpy.types.Object] = [apply_and_shade(tyre, False)]

    if style == "hybrid":
        # Option A Behemoth: coarse macro sidewall shoulder buttresses ONLY (never over the crown,
        # so procedural TSL tread never double-stacks with 3D crown blocks!).
        count = 16
        pitch = R * math.tau / count
        for k in range(count):
            for sgn in (-1, 1):
                half = 0.0 if sgn < 0 else 0.5
                deep = R * (0.14 if k % 2 == 0 else 0.09)
                lug = add_bevel(
                    make_box(
                        f"shlug{k}{sgn}",
                        (0.036, pitch * 0.44, deep),
                        (sgn * W_ * 0.995, 0.0, R * 0.96 - deep * 0.45),
                        "tyre",
                        mat_lib,
                        (0.0, sgn * 0.14, 0.0),
                    ),
                    0.006,
                    1,
                )
                lug.matrix_world = Matrix.Rotation((k + half) / count * math.tau, 4, "X") @ lug.matrix_world
                pieces.append(apply_and_shade(lug, False))
    elif style == "sculpted":
        # Option C preview: pure sculpted 3D crown + shoulder + sidewall lugs (paired with bump disabled in shader).
        count = 16
        pitch = R * math.tau / count
        tall = 0.032
        for k in range(count):
            for sgn in (-1, 1):
                half = 0.0 if sgn < 0 else 0.5
                for b_obj, shift in (
                    (
                        make_box(f"cr{k}{sgn}", (W_ * 0.46, pitch * 0.62, tall), (sgn * W_ * 0.28, 0.0, R + tall * 0.45 - 0.004), "tyre", mat_lib, (0.0, 0.0, sgn * 0.14)),
                        half,
                    ),
                    (
                        make_box(f"sh{k}{sgn}", (W_ * 0.36, pitch * 0.60, tall + 0.004), (sgn * (W_ * 0.98 - W_ * 0.18), 0.0, R + tall * 0.42 - 0.006), "tyre", mat_lib),
                        half + 0.5,
                    ),
                    (
                        make_box(f"lg{k}{sgn}", (0.034, pitch * 0.44, R * 0.13), (sgn * W_ * 1.00, 0.0, R * 0.96 - R * 0.06), "tyre", mat_lib, (0.0, sgn * 0.12, 0.0)),
                        half + 0.5,
                    ),
                ):
                    b_obj.matrix_world = Matrix.Rotation((k + shift) / count * math.tau, 4, "X") @ b_obj.matrix_world
                    pieces.append(apply_and_shade(b_obj, False))

    # Beadlock rim (gloss black ring + 12 bolts + 6 twin spokes + lug nuts + center cap)
    face = -W_ * 0.80
    pieces.append(apply_and_shade(spin_profile("barrel", [(rim, W_ * 0.80), (rim - 0.02, W_ * 0.70), (rim - 0.03, face + 0.05), (rim - 0.012, face + 0.012), (rim, face)], 24, "wheel", mat_lib), False))
    pieces.append(apply_and_shade(spin_profile("dish", [(rim - 0.03, face + 0.05), (rim * 0.55, face + 0.115), (0.095, face + 0.10), (0.085, face + 0.055), (0.0, face + 0.055)], 24, "matte", mat_lib), False))
    ring_in, ring_out, proud = rim - 0.028, rim + 0.022, face - 0.014
    pieces.append(apply_and_shade(spin_profile("beadlock", [(ring_in - 0.004, face + 0.02), (ring_in, proud), (ring_out, proud), (ring_out + 0.005, face + 0.006), (ring_in - 0.004, face + 0.02)], 24, "gloss", mat_lib), False))
    mid = 0.5 * (ring_in + ring_out)
    for k in range(12):
        bolt = spin_profile(f"bolt{k}", [(0.0, proud - 0.007), (0.0075, proud - 0.007), (0.009, proud - 0.001), (0.0, proud - 0.001)], 5, "wheel", mat_lib)
        bolt.matrix_world = Matrix.Rotation(k / 12.0 * math.tau, 4, "X") @ Matrix.Translation((0.0, 0.0, mid))
        pieces.append(apply_and_shade(bolt, False))
    for k in range(6):
        for twin in (-1, 1):
            length = ring_in - 0.075
            spoke = make_box(f"spoke{k}{twin}", (0.045, 0.030, length), (face + 0.052, twin * 0.034, 0.070 + length * 0.5), "wheel", mat_lib, (twin * -0.10, -0.22, 0.0))
            spoke.matrix_world = Matrix.Rotation(k / 6.0 * math.tau, 4, "X") @ spoke.matrix_world
            pieces.append(apply_and_shade(spoke, False))
        nut = spin_profile(f"nut{k}", [(0.0, face + 0.030), (0.011, face + 0.030), (0.013, face + 0.055), (0.0, face + 0.055)], 6, "gloss", mat_lib)
        nut.matrix_world = Matrix.Rotation((k + 0.5) / 6.0 * math.tau, 4, "X") @ Matrix.Translation((0.0, 0.0, 0.070))
        pieces.append(apply_and_shade(nut, False))
    pieces.append(apply_and_shade(spin_profile("cap", [(0.0, face + 0.028), (0.040, face + 0.028), (0.048, face + 0.040), (0.048, face + 0.055), (0.0, face + 0.055)], 16, "gloss", mat_lib), False))
    w = join_objects(name, pieces)
    w.data.set_sharp_from_angle(angle=0.6)
    return w


# ============================================================================================
# 7. DISTANT LOW-POLY LODS (WITHIN PERFORMANCE-STANDARDS BUDGET: <= 3000 / <= 750 TRIS!)
# ============================================================================================
def build_distant_lod(name: str, spec: BuildSpec, n_y: int, sides: int, mat_lib: dict[str, bpy.types.Material]) -> bpy.types.Object:
    ys = sorted(
        set(
            [FRONT - 0.04, CHAMFER_Y, 2.28, HOOD_Y0]
            + [lerp(spec.rear + 0.08, FRONT - 0.04, k / (n_y - 1)) for k in range(n_y)]
        ),
        reverse=True,
    )
    bm = bmesh.new()
    rings = []
    for y in ys:
        in_f = y > HOOD_Y0
        xs = spec.x_plan(min(y, FACE_Y))
        az = spec.arch_z(y)
        low = max(az, Z_BC) if az > -1e8 else (BUMPER_TOP if y > spec.axles[0] + 0.5 else (REAR_BUMPER_TOP if y < min(spec.axles) - 0.5 else Z_BC))
        well = 0.60 if az > -1e8 else xs - 0.05
        if in_f:
            top = hood_base_z(min(y, FACE_Y)) + 0.03
            half = [(0.0, SILL), (0.58, SILL), (well, low), (xs, low), (xs - 0.04, lerp(low, top, 0.7)), (xs - 0.14, top), (0.0, top + 0.015)]
            mats = ["accent", "accent", "paint", "paint", "paint", "paint"]
        else:
            belt = quarter_top(y) if y < -1.05 else BELT
            cz = spec.crown(max(spec.y_spoil, min(ROOF_Y0, y)))
            half = [(0.0, SILL), (0.58, SILL), (well, low), (xs, low), (xs - 0.11, belt), (0.80, cz - 0.04), (0.0, cz)]
            mats = ["accent", "accent", "paint", "paint", "gloss", "gloss"]
        right = [bm.verts.new((px, y, pz)) for px, pz in half]
        left = [bm.verts.new((-px, y, pz)) for px, pz in half[-2:0:-1]]
        rings.append((right + left, mats))
    rn = len(rings[0][0])
    cnt = 7
    for (a, ma), (b, _mb) in zip(rings, rings[1:]):
        for k in range(rn):
            f = bm.faces.new((a[k], b[k], b[(k + 1) % rn], a[(k + 1) % rn]))
            idx = k if k < cnt - 1 else (rn - 1 - k)
            idx = max(0, min(len(ma) - 1, idx))
            f.material_index = {"paint": 0, "gloss": 1, "accent": 2}[ma[idx]]
    bm.faces.new(rings[0][0])
    bm.faces.new(list(reversed(rings[-1][0])))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    whole = apply_and_shade(make_obj(name + "-hull", bm, ["paint", "gloss", "accent"], mat_lib), False, sharp=math.radians(40))
    pieces = [whole]
    for ay in spec.axles:
        for side in (-1, 1):
            bm_w = bmesh.new()
            bmesh.ops.create_cone(
                bm_w,
                cap_ends=True,
                cap_tris=True,
                segments=sides,
                radius1=spec.wheel_r,
                radius2=spec.wheel_r,
                depth=max(0.24, 2.0 * spec.wheel_hw - 0.03),
                matrix=Matrix.Translation((side * spec.hub_x, ay, spec.rest_hub)) @ Matrix.Rotation(math.pi * 0.5, 4, "Y"),
            )
            pieces.append(make_obj("farwheel", bm_w, "tyre", mat_lib))
    bm_sp = bmesh.new()
    bmesh.ops.create_cone(
        bm_sp,
        cap_ends=True,
        cap_tris=True,
        segments=sides,
        radius1=0.445,
        radius2=0.445,
        depth=0.28,
        matrix=Matrix.Translation((0.0, spec.y_gate - 0.16, SPARE_Z)) @ Matrix.Rotation(math.pi * 0.5, 4, "X"),
    )
    pieces.append(make_obj("farspare", bm_sp, "gloss", mat_lib))
    return join_objects(name, pieces)


# ============================================================================================
# 8. BUILD ALL MODULAR ASSETS, RUN CLASS-A AUDIT GATE & RENDER ZEBRA AUDIT SHEET!
# ============================================================================================
def main() -> None:
    clear_scene()
    mat_lib = init_materials()
    audit_results: list[dict] = []

    # 1. Build shared base parts (once!)
    shared_front_parts = build_shared_front_and_interior(mat_lib)
    cabin_tub_obj = shared_front_parts[0]
    cabin_report = audit_harness.audit_mesh_topology(cabin_tub_obj, require_watertight=True)
    audit_results.append(cabin_report.to_dict())
    print(f"CLASS-A AUDIT {cabin_report.object_name}: passed={cabin_report.passed} tris={cabin_report.triangle_count} nm={cabin_report.non_manifold_edges} bnd={cabin_report.boundary_edges} flip={cabin_report.flipped_faces} vol={cabin_report.signed_volume:.3f}")
    if not cabin_report.passed:
        raise SystemExit(f"Class-A cabin tub audit failed: {cabin_report.violations}")

    shared_front = join_objects("omega-shared-front", shared_front_parts)
    shared_rear = join_objects("omega-shared-rear", build_shared_rear_hardware(mat_lib))
    steering = build_steering(mat_lib)
    sky_panels = build_sky_panels(mat_lib)
    drop_side, drop_back = build_drop_glass(mat_lib)
    road_wheel = build_wheel("omega-wheel", 0.470, 0.36, "smooth", mat_lib)

    # 2. Build & export Modular Base + Config-Delta GLBs cleanly one config at a time so every GLB
    #    carries exact canonical node names (`omega-body`, `omega-lod1`, `omega-lod2`, `omega-wheel`)
    #    with zero Blender `.001/.002/.003` auto-suffixes!
    def remove_objects(objs: list[bpy.types.Object]) -> None:
        for o in objs:
            me = o.data if isinstance(o.data, bpy.types.Mesh) else None
            bpy.data.objects.remove(o, do_unlink=True)
            if me is not None and me.users == 0:
                bpy.data.meshes.remove(me)

    stats: list[auto_cage.GlbStats] = []
    stock_audit_shell: bpy.types.Object | None = None

    for cfg in ("stock", "offroad", "tracks", "6x6"):
        spec = BuildSpec(cfg)
        ext_shell = build_continuous_manifold_shell(spec, mat_lib)
        rep = audit_harness.audit_mesh_topology(ext_shell, require_watertight=True)
        # Bounding-box sanity gate: refuse any miter spike or runaway vertex!
        deps = bpy.context.evaluated_depsgraph_get()
        eval_me = ext_shell.evaluated_get(deps).to_mesh()
        co_arr = np.array([v.co[:] for v in eval_me.vertices])
        ext_shell.evaluated_get(deps).to_mesh_clear()
        bmin, bmax = co_arr.min(axis=0), co_arr.max(axis=0)
        audit_results.append(rep.to_dict())
        print(f"CLASS-A AUDIT {rep.object_name}: passed={rep.passed} tris={rep.triangle_count} nm={rep.non_manifold_edges} bnd={rep.boundary_edges} flip={rep.flipped_faces} vol={rep.signed_volume:.3f} bounds=[{bmin[0]:.2f}..{bmax[0]:.2f}, {bmin[1]:.2f}..{bmax[1]:.2f}, {bmin[2]:.2f}..{bmax[2]:.2f}]")
        if not rep.passed or abs(bmin[0]) > 1.25 or abs(bmax[0]) > 1.25 or bmax[2] > 1.05 or bmin[2] < -0.75:
            raise SystemExit(f"Class-A exterior manifold audit failed for {cfg}: violations={rep.violations} bounds={bmin}..{bmax}")

        # Keep an unjoined copy of the stock Class-A manifold shell for the Zebra-Stripe audit sheet!
        if cfg == "stock":
            dup_mesh = ext_shell.data.copy()
            stock_audit_shell = bpy.data.objects.new("Omega_ClassA_Manifold_Shell", dup_mesh)
            for mod in ext_shell.modifiers:
                m2 = stock_audit_shell.modifiers.new(mod.name, mod.type)
                for p in mod.bl_rna.properties:
                    if not p.is_readonly and p.identifier not in ("name", "type"):
                        try:
                            setattr(m2, p.identifier, getattr(mod, p.identifier))
                        except Exception:
                            pass
            bpy.context.scene.collection.objects.link(stock_audit_shell)

        # Apply modifiers cleanly on the exterior shell before joining with config roof frame & trim
        ext_applied = apply_and_shade(ext_shell, weighted=False)
        roof_frame = build_roof_frame(spec, mat_lib)
        trim_parts = build_config_trim(spec, mat_lib)
        body_obj = join_objects("omega-body", [ext_applied] + roof_frame + trim_parts)
        lod1 = build_distant_lod("omega-lod1", spec, 20 if spec.is_6x6 else 18, 10, mat_lib)
        lod2 = build_distant_lod("omega-lod2", spec, 7, 6, mat_lib)

        if cfg == "stock":
            base_objects = [
                shared_front,
                shared_rear,
                steering,
                sky_panels,
                drop_side,
                drop_back,
                road_wheel,
                body_obj,
                lod1,
                lod2,
            ]
            stats.append(auto_cage.export_glb_bundle(base_objects, OUT_DIR / "omega-base.glb", name="omega-base"))
            # Render 6-panel Zebra-Stripe + 4-View Ortho Class-A Audit Sheet while stock + shared parts are live!
            if AUDIT_SHEET and stock_audit_shell is not None:
                wheel_copies: list[bpy.types.Object] = []
                for ay in spec.axles:
                    for side in (-1, 1):
                        wc = road_wheel.copy()
                        wc.data = road_wheel.data
                        bpy.context.scene.collection.objects.link(wc)
                        wc.matrix_world = Matrix.Translation((side * spec.hub_x, ay, spec.rest_hub)) @ Matrix.Rotation(0.0 if side < 0 else math.pi, 4, "Z")
                        wheel_copies.append(wc)
                audit_targets = [body_obj, shared_front, shared_rear, sky_panels, drop_side, drop_back] + wheel_copies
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
            # Free canonical names (`omega-body`, `omega-lod1`, `omega-lod2`, `omega-wheel`) for delta exports!
            remove_objects([body_obj, lod1, lod2, road_wheel])
        else:
            bundle = [body_obj, lod1, lod2]
            if cfg == "offroad":
                off_wheel = build_wheel("omega-wheel", 0.645, 0.46, "hybrid", mat_lib)
                bundle.append(off_wheel)
            stats.append(auto_cage.export_glb_bundle(bundle, OUT_DIR / f"omega-delta-{cfg}.glb", name=f"omega-delta-{cfg}"))
            remove_objects(bundle)

    total_raw = sum(s.raw_bytes for s in stats)
    total_gz = sum(s.gzip_bytes for s in stats)
    print("\n=== OMEGA MODULAR GLB EXPORT SUMMARY ===")
    for st in stats:
        print(f"  {st.name:24s} raw={st.raw_bytes/1024:6.1f} KiB  gz={st.gzip_bytes/1024:6.1f} KiB  tris={st.triangle_count:6d}  ok={st.within_budget}")
        if not st.within_budget:
            raise SystemExit(f"GLB {st.name} exceeds 1.0 MiB limit: {st.raw_bytes} bytes")
    print(f"  TOTAL OMEGA GLBS:        raw={total_raw/1024:6.1f} KiB ({total_raw/1024/1024:.2f} MiB)  gz={total_gz/1024:6.1f} KiB ({total_gz/1024/1024:.2f} MiB)")

    # 4. Optional Option C sculpted 3D lugs wheel export strictly for /private/tmp/ tire preview capture!
    if OPTION_C_WHEEL_OUT:
        opt_c_wheel = build_wheel("omega-wheel", 0.645, 0.46, "sculpted", mat_lib)
        st_c = auto_cage.export_glb_bundle([opt_c_wheel], OPTION_C_WHEEL_OUT, name="omega-wheel-option-c")
        print(f"  OPTION C PREVIEW WHEEL:  raw={st_c.raw_bytes/1024:6.1f} KiB  tris={st_c.triangle_count}")
        remove_objects([opt_c_wheel])

    # Write machine-readable audit report strictly to /private/tmp/ (never inside public/)
    report_path = Path("/private/tmp/mira451-omega-audit.json")
    report_path.write_text(json.dumps({"audit": audit_results, "glbs": [s.__dict__ for s in stats]}, indent=2))
    print("OMEGA CLASS-A DONE")


if __name__ == "__main__":
    main()
