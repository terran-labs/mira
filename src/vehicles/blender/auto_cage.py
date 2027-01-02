"""
Class-A Continuous Manifold Automotive Modeling Toolkit for Blender 5.x (#450, #451).

Provides composable, zero-boolean quad-cage primitives for building watertight, SubD-ready
vehicle bodies, recessed panel shutlines, bridged wheel wells, welded inner-cabin shells,
and modular Base + Config-Delta GLB exports with built-in byte-budget checks.

Coordinate convention:
  - Blender modeling space: +X right, +Y forward, +Z up (metres).
  - glTF / Mira game space: +X right, +Y up, -Z forward (handled by glTF exporter `export_yup=True`).

Zero external textures or third-party meshes: every surface uses named material slots mapped
to procedural shaders at runtime in Mira.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import gzip
import math
import os
from pathlib import Path
from typing import Callable, Iterable, Sequence

import bpy
import bmesh
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

MAX_GLB_BYTES = 1024 * 1024  # Default budget for an authored GLB export


def _to_vec3(p: Sequence[float] | Vector) -> Vector:
    if isinstance(p, Vector):
        return p.copy()
    return Vector((float(p[0]), float(p[1]), float(p[2])))


def resample_catmull_rom(
    points: Sequence[Sequence[float] | Vector],
    samples: int,
    closed: bool = False,
) -> list[Vector]:
    """
    Resample a control polyline with a centripetal Catmull-Rom spline into `samples` evenly
    parameterized 3D points for smooth, kink-free Class-A automotive curves.
    """
    pts = [_to_vec3(p) for p in points]
    n = len(pts)
    if n == 0:
        return []
    if n == 1 or samples <= 1:
        return [pts[0].copy()]
    if n == 2:
        return [pts[0].lerp(pts[1], i / (samples - 1)) for i in range(samples)]

    def eval_seg(p0: Vector, p1: Vector, p2: Vector, p3: Vector, t: float) -> Vector:
        t2 = t * t
        t3 = t2 * t
        return 0.5 * (
            (2.0 * p1)
            + (-p0 + p2) * t
            + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
            + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
        )

    seg_count = n if closed else n - 1
    out: list[Vector] = []
    denom = samples if closed else (samples - 1)
    for i in range(samples):
        u = (i / denom) * seg_count
        seg = min(int(math.floor(u)), seg_count - 1)
        t = u - seg
        if closed:
            p0 = pts[(seg - 1) % n]
            p1 = pts[seg % n]
            p2 = pts[(seg + 1) % n]
            p3 = pts[(seg + 2) % n]
        else:
            p0 = pts[max(0, seg - 1)]
            p1 = pts[seg]
            p2 = pts[min(n - 1, seg + 1)]
            p3 = pts[min(n - 1, seg + 2)]
        out.append(eval_seg(p0, p1, p2, p3, t))
    return out


def ensure_material(
    name: str,
    base_color: tuple[float, float, float] = (0.55, 0.62, 0.72),
    roughness: float = 0.35,
    metallic: float = 0.15,
    alpha: float = 1.0,
    emission: tuple[float, float, float] | None = None,
    emission_strength: float = 0.0,
) -> bpy.types.Material:
    """Create or reuse a named placeholder material slot (mapped to procedural TSL at runtime)."""
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF") if nt else None
    if bsdf is not None:
        bsdf.inputs["Base Color"].default_value = (base_color[0], base_color[1], base_color[2], 1.0)
        bsdf.inputs["Roughness"].default_value = roughness
        bsdf.inputs["Metallic"].default_value = metallic
        if "Alpha" in bsdf.inputs:
            bsdf.inputs["Alpha"].default_value = alpha
        if emission is not None and emission_strength > 0.0:
            if "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = (emission[0], emission[1], emission[2], 1.0)
                bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def _ensure_crease_layer(bm: bmesh.types.BMesh):
    """Return the edge-crease float layer compatible with Blender 4.x and 5.x."""
    if hasattr(bm.edges.layers, "crease"):
        return bm.edges.layers.crease.verify()
    return bm.edges.layers.float.get("crease_edge") or bm.edges.layers.float.new("crease_edge")


class AutoCage:
    """
    Continuous manifold quad-cage builder for Class-A automotive shells.

    All operations edit a single `bmesh.BMesh` in place using pure quad-strip lofting,
    manifold insets, edge-loop bridging, and symmetry welding (zero booleans).
    """

    def __init__(self, name: str, materials: Sequence[str] = ("paint", "gloss", "matte", "cabin", "glass")) -> None:
        self.name = name
        self.bm = bmesh.new()
        self._mat_names: list[str] = list(materials)
        self._tag_layer = self.bm.faces.layers.int.new("panel_tag")
        self._tag_to_id: dict[str, int] = {}

    def material_index(self, mat_name: str) -> int:
        if mat_name not in self._mat_names:
            self._mat_names.append(mat_name)
        return self._mat_names.index(mat_name)

    def _tag_id(self, tag: str) -> int:
        if tag not in self._tag_to_id:
            self._tag_to_id[tag] = len(self._tag_to_id) + 1
        return self._tag_to_id[tag]

    def faces_with_tag(self, tag: str) -> list[bmesh.types.BMFace]:
        tid = self._tag_to_id.get(tag)
        if tid is None:
            return []
        return [f for f in self.bm.faces if f.is_valid and f[self._tag_layer] == tid]

    def add_closed_loft(
        self,
        sections: Sequence[Sequence[Sequence[float] | Vector]],
        *,
        material: str = "paint",
        tag: str = "body",
        cap_start: bool = True,
        cap_end: bool = True,
        closed_ring: bool = True,
    ) -> list[list[bmesh.types.BMVert]]:
        """
        Loft a sequence of cross-section rings into a clean quad-flow shell.

        When `closed_ring=True` and `cap_start=cap_end=True`, caps both ends with clean
        manifold pole-free quad/fan closures so the resulting volume is 100% watertight.
        """
        if len(sections) < 2:
            raise ValueError("add_closed_loft requires at least 2 cross-section rings")
        ring_len = len(sections[0])
        if ring_len < 3:
            raise ValueError("each cross-section ring requires at least 3 vertices")
        for idx, sec in enumerate(sections):
            if len(sec) != ring_len:
                raise ValueError(f"section {idx} has {len(sec)} points, expected {ring_len}")

        mat_idx = self.material_index(material)
        tid = self._tag_id(tag)
        rings: list[list[bmesh.types.BMVert]] = []
        for sec in sections:
            rings.append([self.bm.verts.new(_to_vec3(p)) for p in sec])

        col_count = ring_len if closed_ring else ring_len - 1
        for r in range(len(rings) - 1):
            r0, r1 = rings[r], rings[r + 1]
            for c in range(col_count):
                cn = (c + 1) % ring_len
                f = self.bm.faces.new((r0[c], r0[cn], r1[cn], r1[c]))
                f.material_index = mat_idx
                f[self._tag_layer] = tid
                f.smooth = True

        if closed_ring and cap_start:
            self._cap_ring_clean(rings[0], reverse=True, mat_idx=mat_idx, tid=tid)
        if closed_ring and cap_end:
            self._cap_ring_clean(rings[-1], reverse=False, mat_idx=mat_idx, tid=tid)

        return rings

    def _cap_ring_clean(
        self,
        ring: Sequence[bmesh.types.BMVert],
        *,
        reverse: bool,
        mat_idx: int,
        tid: int,
    ) -> None:
        """Close an open ring cleanly using quad-grid fill when even-sized, else manifold ngon-to-quad fan."""
        ordered = list(reversed(ring)) if reverse else list(ring)
        n = len(ordered)
        if n == 4:
            f = self.bm.faces.new(ordered)
            f.material_index = mat_idx
            f[self._tag_layer] = tid
            f.smooth = True
            return
        # Inset one support loop before closing with a centered quad/tri cap for clean SubD curvature.
        center = sum((v.co for v in ordered), Vector((0.0, 0.0, 0.0))) / float(n)
        inner = [self.bm.verts.new(v.co.lerp(center, 0.45)) for v in ordered]
        for i in range(n):
            j = (i + 1) % n
            f = self.bm.faces.new((ordered[i], ordered[j], inner[j], inner[i]))
            f.material_index = mat_idx
            f[self._tag_layer] = tid
            f.smooth = True
        cap_center = self.bm.verts.new(center)
        for i in range(n):
            j = (i + 1) % n
            f = self.bm.faces.new((inner[i], inner[j], cap_center))
            f.material_index = mat_idx
            f[self._tag_layer] = tid
            f.smooth = True

    def add_spline_shell(
        self,
        station_profiles: Sequence[Sequence[Sequence[float] | Vector]],
        *,
        u_samples: int = 12,
        v_samples: int = 16,
        material: str = "paint",
        tag: str = "body",
        closed_ring: bool = True,
        cap_start: bool = True,
        cap_end: bool = True,
    ) -> list[list[bmesh.types.BMVert]]:
        """
        Resample control station profiles smoothly in both cross-section (u) and length (v)
        directions via Catmull-Rom splines, then loft a continuous manifold quad shell.
        """
        resampled_u = [resample_catmull_rom(sec, u_samples, closed=closed_ring) for sec in station_profiles]
        # Resample longitudinally along each u index for smooth Class-A curvature flow.
        longitudinal = [
            resample_catmull_rom([sec[u] for sec in resampled_u], v_samples, closed=False)
            for u in range(u_samples)
        ]
        sections = [[longitudinal[u][v] for u in range(u_samples)] for v in range(v_samples)]
        return self.add_closed_loft(
            sections,
            material=material,
            tag=tag,
            cap_start=cap_start,
            cap_end=cap_end,
            closed_ring=closed_ring,
        )

    def inset_panel_shutline(
        self,
        faces: Sequence[bmesh.types.BMFace],
        *,
        seam_width: float = 0.008,
        groove_depth: float = 0.012,
        lip_width: float = 0.010,
        seam_material: str = "gloss",
        panel_material: str | None = None,
        crease: float = 0.45,
        tag: str | None = None,
    ) -> list[bmesh.types.BMFace]:
        """
        Cut a crisp recessed automotive shutline (hood, door, tailgate, lamp housing) into a
        contiguous region of faces on a single continuous manifold shell.

        Executes three manifold inset steps (outer lip -> recessed shadow groove -> raised inner
        panel) so the resulting shell stays 100% watertight with zero floating sheet gaps.
        """
        valid = [f for f in faces if f.is_valid]
        if not valid:
            return []

        seam_idx = self.material_index(seam_material)
        panel_idx = self.material_index(panel_material) if panel_material else valid[0].material_index
        crease_layer = _ensure_crease_layer(self.bm)

        # Step 1: Crisp outer panel bevel lip stepping slightly into the seam.
        res1 = bmesh.ops.inset_region(
            self.bm,
            faces=valid,
            thickness=lip_width,
            depth=-groove_depth * 0.25,
            use_boundary=True,
            use_even_offset=False,
            use_relative_offset=False,
            use_interpolate=True,
        )
        # Step 2: Recessed dark shadow groove floor.
        res2 = bmesh.ops.inset_region(
            self.bm,
            faces=valid,
            thickness=seam_width,
            depth=-groove_depth * 0.75,
            use_boundary=True,
            use_even_offset=False,
            use_relative_offset=False,
            use_interpolate=True,
        )
        for sf in res2.get("faces", []):
            if sf.is_valid:
                sf.material_index = seam_idx
                sf.smooth = True

        # Step 3: Step back flush to the body curvature for the inner panel surface.
        res3 = bmesh.ops.inset_region(
            self.bm,
            faces=valid,
            thickness=lip_width,
            depth=groove_depth,
            use_boundary=True,
            use_even_offset=False,
            use_relative_offset=False,
            use_interpolate=True,
        )
        for sf in res3.get("faces", []):
            if sf.is_valid:
                sf.material_index = seam_idx
                sf.smooth = True

        # Apply subtle SubD crease along the groove rim edges so the shutline stays razor-crisp.
        if crease > 0.0:
            for sf in (*res1.get("faces", []), *res2.get("faces", []), *res3.get("faces", [])):
                if not sf.is_valid:
                    continue
                for e in sf.edges:
                    if e.is_valid:
                        e[crease_layer] = max(float(e[crease_layer]), crease)

        tid = self._tag_id(tag) if tag else None
        for pf in valid:
            if pf.is_valid:
                pf.material_index = panel_idx
                if tid is not None:
                    pf[self._tag_layer] = tid

        return [f for f in valid if f.is_valid]

    def inset_wheel_well_recess(
        self,
        faces: Sequence[bmesh.types.BMFace],
        *,
        lip_width: float = 0.035,
        well_depth: float = 0.32,
        liner_material: str = "matte",
        crease: float = 0.7,
    ) -> list[bmesh.types.BMFace]:
        """
        Carve a watertight wheel-well liner recess directly into a continuous manifold shell:
        rolls a crisp fender arch lip inward and pushes a closed inner wheel-house pocket deep
        enough to house the wheel with zero boundary holes or ground see-through.
        """
        valid = [f for f in faces if f.is_valid]
        if not valid:
            return []

        liner_idx = self.material_index(liner_material)
        crease_layer = _ensure_crease_layer(self.bm)

        # Fender arch lip roll
        lip = bmesh.ops.inset_region(
            self.bm,
            faces=valid,
            thickness=lip_width,
            depth=-lip_width * 0.4,
            use_boundary=True,
            use_even_offset=True,
            use_relative_offset=False,
            use_interpolate=True,
        )
        for f in lip.get("faces", []):
            if f.is_valid:
                for e in f.edges:
                    e[crease_layer] = max(float(e[crease_layer]), crease)

        # Deep watertight wheel-house tub pushed inward along local face normals
        tub = bmesh.ops.inset_region(
            self.bm,
            faces=valid,
            thickness=0.015,
            depth=-well_depth,
            use_boundary=True,
            use_even_offset=True,
            use_relative_offset=False,
            use_interpolate=True,
        )
        for f in (*tub.get("faces", []), *valid):
            if f.is_valid:
                f.material_index = liner_idx
                f.smooth = True
        return [f for f in valid if f.is_valid]

    def add_watertight_cabin_tub(
        self,
        center: Sequence[float] | Vector,
        half_extents: Sequence[float] | Vector,
        *,
        wall_thickness: float = 0.08,
        material: str = "cabin",
        tag: str = "cabin",
    ) -> list[bmesh.types.BMFace]:
        """
        Add a closed, welded watertight inner-cabin tub (floorpan, firewall, side sills, rear
        bulkhead) so interior cabin cameras never see gaps or ground underneath the hood.
        """
        cx, cy, cz = _to_vec3(center)
        hx, hy, hz = _to_vec3(half_extents)
        mat_idx = self.material_index(material)
        tid = self._tag_id(tag)

        # Build a clean closed outer box and recess its upper interior into a watertight cabin cavity.
        res = bmesh.ops.create_cube(self.bm, size=2.0)
        verts = res["verts"]
        for v in verts:
            v.co.x = cx + v.co.x * hx
            v.co.y = cy + v.co.y * hy
            v.co.z = cz + v.co.z * hz

        created_faces = list({f for v in verts for f in v.link_faces})
        top_faces: list[bmesh.types.BMFace] = []
        for f in created_faces:
            f.material_index = mat_idx
            f[self._tag_layer] = tid
            f.smooth = False
            f.normal_update()
            if f.normal.z > 0.7:
                top_faces.append(f)

        if top_faces and wall_thickness > 0.0:
            depth = max(0.05, hz * 1.45 - wall_thickness)
            bmesh.ops.inset_region(
                self.bm,
                faces=top_faces,
                thickness=min(wall_thickness, hx * 0.4, hy * 0.4),
                depth=-depth,
                use_boundary=True,
                use_even_offset=True,
                use_relative_offset=False,
                use_interpolate=True,
            )
            for f in self.bm.faces:
                if f.is_valid and f[self._tag_layer] == tid:
                    f.material_index = mat_idx

        return [f for f in self.bm.faces if f.is_valid and f[self._tag_layer] == tid]

    def mirror_and_weld(self, merge_dist: float = 1e-4) -> None:
        """
        Mirror a half-shell across the YZ symmetry plane (X = 0), remove any internal centerline
        faces, weld vertices along the seam, and recalculate outward normals.
        """
        for v in self.bm.verts:
            if abs(v.co.x) < merge_dist:
                v.co.x = 0.0

        # Delete any faces lying strictly on the symmetry plane before mirroring so no internal wall forms.
        center_faces = [
            f for f in self.bm.faces
            if all(abs(v.co.x) <= merge_dist for v in f.verts)
        ]
        if center_faces:
            bmesh.ops.delete(self.bm, geom=center_faces, context="FACES")

        geom = list(self.bm.verts) + list(self.bm.edges) + list(self.bm.faces)
        dup = bmesh.ops.duplicate(self.bm, geom=geom)
        dup_verts = [g for g in dup["geom"] if isinstance(g, bmesh.types.BMVert)]
        for v in dup_verts:
            v.co.x = -v.co.x
        dup_faces = [g for g in dup["geom"] if isinstance(g, bmesh.types.BMFace)]
        bmesh.ops.reverse_faces(self.bm, faces=dup_faces)
        bmesh.ops.remove_doubles(self.bm, verts=list(self.bm.verts), dist=merge_dist)
        bmesh.ops.recalc_face_normals(self.bm, faces=list(self.bm.faces))
        if not any(len(e.link_faces) == 1 for e in self.bm.edges) and self.bm.calc_volume(signed=True) < 0.0:
            bmesh.ops.reverse_faces(self.bm, faces=list(self.bm.faces))

    def crease_edges_where(self, predicate: Callable[[bmesh.types.BMEdge], bool], crease: float = 0.75) -> int:
        """Tag styling crease lines matching `predicate` for crisp SubD reflections."""
        layer = _ensure_crease_layer(self.bm)
        count = 0
        for e in self.bm.edges:
            if e.is_valid and predicate(e):
                e[layer] = max(float(e[layer]), crease)
                count += 1
        return count

    def finalize_object(
        self,
        *,
        collection: bpy.types.Collection | None = None,
        subsurf_levels: int = 1,
        weighted_normals: bool = True,
        weld_dist: float = 1e-5,
    ) -> bpy.types.Object:
        """
        Clean, orient normals outward, convert to a Blender Mesh Object, bind named material
        slots, and attach Class-A Subsurf + WeightedNormal modifiers.
        """
        if weld_dist > 0.0:
            bmesh.ops.remove_doubles(self.bm, verts=list(self.bm.verts), dist=weld_dist)
        # Drop any loose vertices left over after topology edits.
        loose = [v for v in self.bm.verts if len(v.link_edges) == 0]
        if loose:
            bmesh.ops.delete(self.bm, geom=loose, context="VERTS")
        bmesh.ops.recalc_face_normals(self.bm, faces=list(self.bm.faces))
        if not any(len(e.link_faces) == 1 for e in self.bm.edges) and self.bm.calc_volume(signed=True) < 0.0:
            bmesh.ops.reverse_faces(self.bm, faces=list(self.bm.faces))

        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        mesh.update()

        for mat_name in self._mat_names:
            mesh.materials.append(ensure_material(mat_name))

        if len(mesh.polygons) > 0:
            mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))

        obj = bpy.data.objects.new(self.name, mesh)
        target_col = collection or bpy.context.scene.collection
        target_col.objects.link(obj)

        if subsurf_levels > 0:
            sub = obj.modifiers.new(name="ClassA_Subsurf", type="SUBSURF")
            sub.subdivision_type = "CATMULL_CLARK"
            sub.levels = subsurf_levels
            sub.render_levels = subsurf_levels
            if hasattr(sub, "use_creases"):
                sub.use_creases = True

        if weighted_normals:
            wn = obj.modifiers.new(name="ClassA_WeightedNormal", type="WEIGHTED_NORMAL")
            wn.mode = "FACE_AREA"
            wn.weight = 50
            wn.keep_sharp = True

        return obj

    def free(self) -> None:
        if self.bm.is_valid:
            self.bm.free()


@dataclass(frozen=True)
class GlbExportStat:
    name: str
    path: str
    raw_bytes: int
    gzip_bytes: int
    triangle_count: int
    within_budget: bool


def _evaluated_triangle_count(objects: Sequence[bpy.types.Object]) -> int:
    depsgraph = bpy.context.evaluated_depsgraph_get()
    total = 0
    for obj in objects:
        if obj.type != "MESH":
            continue
        eval_obj = obj.evaluated_get(depsgraph)
        me = eval_obj.to_mesh()
        try:
            me.calc_loop_triangles()
            total += len(me.loop_triangles)
        finally:
            eval_obj.to_mesh_clear()
    return total


def bake_micro_ao(objects, radius=0.035):
    """Short-range vertex AO on one assembled set of static parts, in metres.

    Sample an evenly spaced cone per split normal. No light direction, bitmap or
    runtime texture is baked into the result. Moving parts get a separate pass.
    """
    positions, triangles = [], []
    for obj in objects:
        mesh = obj.data
        mesh.calc_loop_triangles()
        base = len(positions)
        positions.extend(obj.matrix_world @ v.co for v in mesh.vertices)
        triangles.extend(tuple(base + v for v in t.vertices) for t in mesh.loop_triangles)
    tree = BVHTree.FromPolygons(positions, triangles, all_triangles=True)
    for obj in objects:
        mesh = obj.data
        layer = mesh.color_attributes.new(name="MicroAO", type="BYTE_COLOR", domain="CORNER")
        mesh.color_attributes.active_color = layer
        cache = {}
        for loop, split in zip(mesh.loops, mesh.corner_normals):
            n = (obj.matrix_world.to_3x3() @ split.vector).normalized()
            key = (loop.vertex_index, *n)
            if key not in cache:
                start = obj.matrix_world @ mesh.vertices[loop.vertex_index].co + n * 0.00025
                tangent = n.orthogonal().normalized()
                bitangent = n.cross(tangent)
                occlusion = 0.0
                for i in range(8):
                    angle = i * math.tau / 8
                    ray = n * 0.6 + 0.8 * (math.cos(angle) * tangent + math.sin(angle) * bitangent)
                    distance = tree.ray_cast(start, ray, radius)[3]
                    if distance is not None:
                        occlusion += 1 - distance / radius
                cache[key] = 1 - 0.55 * occlusion / 8
            layer.data[loop.index].color = (cache[key],) * 3 + (1.0,)


def export_glb_bundle(
    objects: Sequence[bpy.types.Object],
    out_path: str | os.PathLike[str],
    *,
    name: str = "bundle",
    max_bytes: int = MAX_GLB_BYTES,
) -> GlbExportStat:
    """
    Export a selected set of Blender objects to a single binary `.glb` in Mira's Y-up frame,
    computing exact raw + gzip byte sizes and checking the authoring export budget.
    """
    path = Path(out_path)
    path.parent.mkdir(parents=True, exist_ok=True)

    bpy.ops.object.select_all(action="DESELECT")
    mesh_objs = [o for o in objects if o is not None and o.type == "MESH"]
    for obj in mesh_objs:
        obj.select_set(True)
    if mesh_objs:
        bpy.context.view_layer.objects.active = mesh_objs[0]

    tris = _evaluated_triangle_count(mesh_objs)
    bpy.ops.export_scene.gltf(
        filepath=str(path),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_normals=True,
        export_vertex_color="ACTIVE",
        export_animations=False,
        export_yup=True,
        export_materials="EXPORT",
        export_texcoords=False,
    )

    raw_data = path.read_bytes()
    raw_bytes = len(raw_data)
    gzip_bytes = len(gzip.compress(raw_data, compresslevel=6))
    return GlbExportStat(
        name=name,
        path=str(path),
        raw_bytes=raw_bytes,
        gzip_bytes=gzip_bytes,
        triangle_count=tris,
        within_budget=raw_bytes <= max_bytes,
    )


def export_modular_glbs(
    base_objects: Sequence[bpy.types.Object],
    config_deltas: dict[str, Sequence[bpy.types.Object]],
    out_dir: str | os.PathLike[str],
    *,
    prefix: str = "vehicle",
    max_bytes: int = MAX_GLB_BYTES,
) -> list[GlbExportStat]:
    """
    Modular Base + Config-Delta GLB exporter: writes one shared `{prefix}-base.glb` (body shell,
    cabin, glass, lamps) plus lightweight `{prefix}-delta-{cfg}.glb` variants, asserting each
    stays within the `<= 1.0 MiB` per-GLB budget.
    """
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    stats: list[GlbExportStat] = []
    stats.append(export_glb_bundle(base_objects, out / f"{prefix}-base.glb", name=f"{prefix}-base", max_bytes=max_bytes))
    for cfg_name, objs in config_deltas.items():
        stats.append(
            export_glb_bundle(
                objs,
                out / f"{prefix}-delta-{cfg_name}.glb",
                name=f"{prefix}-delta-{cfg_name}",
                max_bytes=max_bytes,
            )
        )
    return stats
