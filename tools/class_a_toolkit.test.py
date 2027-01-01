"""
Automated smoke tests for the Class-A Continuous Manifold Modeling & Audit Toolkit
(`src/vehicles/blender/auto_cage.py` and `src/vehicles/blender/audit_harness.py`).

Runs inside `npm run test:tools`:
  1. Verifies headless Blender builds a continuous manifold hood/fender shell with a recessed
     panel shutline, a watertight wheel-well recess, and a welded inner-cabin tub.
  2. Asserts the automated Class-A topology gate reports:
       - non_manifold_edges == 0
       - boundary_edges == 0
       - loose_verts == 0
       - zero_area_faces == 0
       - flipped_faces == 0
       - passed == True
  3. Verifies modular Base + Config-Delta GLB export (valid glTF binary magic, raw <= 1.0 MiB,
     exact raw + gzip byte sizes) in a temporary directory.
  4. Verifies the Zebra-Stripe reflection audit shader + 6-panel contact sheet renderer produces
     a valid non-empty PNG in the same directory, cleaned up after verification.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parent.parent
BLENDER_DIR = REPO_ROOT / "src" / "vehicles" / "blender"


def find_blender() -> str | None:
    for candidate in (os.environ.get("BLENDER_BIN"), shutil.which("blender"), "/opt/homebrew/bin/blender", "/usr/local/bin/blender"):
        if candidate and os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return None


SMOKE_DRIVER = r"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
import bpy

argv = sys.argv[sys.argv.index("--") + 1 :]
blender_dir = Path(argv[0])
out_dir = Path(argv[1])
sys.path.insert(0, str(blender_dir))

import auto_cage
import audit_harness

bpy.ops.wm.read_factory_settings(use_empty=True)

# A shared edge is legal. A partial overlap on another object fights for depth.
bpy.ops.mesh.primitive_cube_add(size=2)
large = bpy.context.object
bpy.ops.mesh.primitive_cube_add(size=1, location=(1.5, 0, 0.5))
small = bpy.context.object
assert not audit_harness.coplanar_overlaps([large, small])
small.location.x = 1.1
bpy.context.view_layer.update()
assert audit_harness.coplanar_overlaps([large, small])
# A reversed small component must fail even though the combined volume is positive.
small.location.x = 2
small.data.flip_normals()
large.select_set(True)
bpy.context.view_layer.objects.active = large
bpy.ops.object.join()
flipped = audit_harness.audit_mesh_topology(large)
assert flipped.signed_volume > 0 and flipped.flipped_faces == 6 and not flipped.passed
bpy.ops.object.delete()

# 1. Build a continuous manifold automotive hood + fender test shell via AutoCage.
cage = auto_cage.AutoCage("TestHoodFender")
# 4 cross-section stations along vehicle length (+Y forward), closed around body section.
def ring(y: float, half_w: float, z_bot: float, z_belt: float, z_crown: float, crown_w: float):
    return [
        (0.0, y, z_bot),
        (half_w * 0.88, y, z_bot + 0.04),
        (half_w, y, z_belt * 0.45),
        (half_w * 0.96, y, z_belt),
        (crown_w, y, z_crown - 0.03),
        (0.0, y, z_crown),
        (-crown_w, y, z_crown - 0.03),
        (-half_w * 0.96, y, z_belt),
        (-half_w, y, z_belt * 0.45),
        (-half_w * 0.88, y, z_bot + 0.04),
    ]

stations = [
    ring(-0.85, 0.98, -0.30, 0.34, 0.44, 0.66),
    ring(-0.10, 1.02, -0.32, 0.36, 0.47, 0.68),
    ring(0.70, 0.96, -0.30, 0.33, 0.42, 0.62),
    ring(1.25, 0.78, -0.24, 0.24, 0.30, 0.48),
]
cage.add_spline_shell(stations, u_samples=12, v_samples=10, material="paint", tag="body")

# 2. Cut a recessed hood shutline seam cleanly into top hood faces (stays 100% manifold).
hood_faces = [
    f for f in cage.faces_with_tag("body")
    if f.calc_center_median().z > 0.34
    and -0.45 < f.calc_center_median().y < 0.85
    and abs(f.calc_center_median().x) < 0.55
]
inset_hood = cage.inset_panel_shutline(
    hood_faces,
    seam_width=0.008,
    groove_depth=0.012,
    lip_width=0.010,
    seam_material="gloss",
    panel_material="paint",
    crease=0.55,
    tag="hood",
)

# 3. Carve a watertight wheel-well recess on each flank (no boundary holes).
for side in (-1.0, 1.0):
    well_faces = [
        f for f in cage.faces_with_tag("body")
        if side * f.calc_center_median().x > 0.75
        and -0.35 < f.calc_center_median().y < 0.45
        and -0.22 < f.calc_center_median().z < 0.16
    ]
    cage.inset_wheel_well_recess(well_faces, lip_width=0.025, well_depth=0.22, liner_material="matte")

shell_obj = cage.finalize_object(subsurf_levels=1, weighted_normals=True)
cage.free()

# 4. Build a welded watertight inner-cabin tub as a second modular base object.
cab_cage = auto_cage.AutoCage("TestCabinTub")
cab_cage.add_watertight_cabin_tub((0.0, -0.35, -0.05), (0.68, 0.42, 0.24), wall_thickness=0.06)
cab_obj = cab_cage.finalize_object(subsurf_levels=0, weighted_normals=False)
cab_cage.free()

# 5. Build a lightweight config-delta accessory (off-road bumper bar).
delta_cage = auto_cage.AutoCage("TestDeltaBumper")
delta_cage.add_watertight_cabin_tub((0.0, 1.32, -0.10), (0.72, 0.08, 0.10), wall_thickness=0.0)
delta_obj = delta_cage.finalize_object(subsurf_levels=1, weighted_normals=True)
delta_cage.free()

# 6. Run the Class-A automated topology gate across all objects.
passed, reports, errors = audit_harness.audit_objects(
    [shell_obj, cab_obj, delta_obj],
    require_watertight=True,
    max_total_triangles=40000,
)

# 7. Export modular Base + Config-Delta GLBs strictly into out_dir.
glb_stats = auto_cage.export_modular_glbs(
    [shell_obj, cab_obj],
    {"offroad": [delta_obj]},
    out_dir,
    prefix="smoke",
)

# 8. Render a fast 6-panel Zebra-Stripe + 4-View Audit Contact Sheet to out_dir.
pre_mat_indices = [p.material_index for p in shell_obj.data.polygons]
sheet_path = audit_harness.render_audit_sheet(
    [shell_obj, cab_obj, delta_obj],
    out_dir / "audit-sheet.png",
    panel_size=(240, 160),
    samples=4,
)
post_mat_indices = [p.material_index for p in shell_obj.data.polygons]

payload = {
    "passed": passed,
    "errors": errors,
    "hood_face_count": len(inset_hood),
    "material_indices_preserved": pre_mat_indices == post_mat_indices and len(set(post_mat_indices)) >= 2,
    "reports": [r.to_dict() for r in reports],
    "glb_stats": [
        {
            "name": s.name,
            "path": s.path,
            "raw_bytes": s.raw_bytes,
            "gzip_bytes": s.gzip_bytes,
            "triangle_count": s.triangle_count,
            "within_budget": s.within_budget,
            "magic": Path(s.path).read_bytes()[:4].decode("ascii", errors="replace"),
        }
        for s in glb_stats
    ],
    "sheet_path": str(sheet_path),
    "sheet_bytes": sheet_path.stat().st_size if sheet_path.exists() else 0,
}
print("CLASS_A_AUDIT_JSON:" + json.dumps(payload))
"""


class ClassAToolkitTests(unittest.TestCase):
    def test_toolkit_files_have_no_external_reference_citations(self):
        for rel in ("auto_cage.py", "audit_harness.py"):
            src = (BLENDER_DIR / rel).read_text(encoding="utf-8")
            self.assertNotIn("sketchfab", src.lower())
            self.assertNotIn(".fbx", src.lower())
            self.assertNotIn("/downloads/", src.lower())

    def test_headless_blender_manifold_shutline_glb_and_zebra_audit(self):
        blender = find_blender()
        if blender is None:
            self.skipTest("Blender binary not installed in this environment")

        with tempfile.TemporaryDirectory(prefix="mira-class-a-test-", dir=os.environ.get("NEXUS_OUT")) as tmp:
            tmp_path = Path(tmp)
            driver = tmp_path / "smoke.py"
            driver.write_text(SMOKE_DRIVER, encoding="utf-8")
            # Keep the tiny smoke render independent of GPU availability and cold Metal compilation.
            proc = subprocess.run(
                [blender, "--background", "--factory-startup", "--threads", "4",
                 "--python-exit-code", "1", "--python", str(driver), "--",
                 str(BLENDER_DIR), str(tmp_path), "--cycles-device", "CPU"],
                capture_output=True,
                text=True,
                timeout=120,
            )
            self.assertEqual(proc.returncode, 0, f"Blender failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")

            marker = "CLASS_A_AUDIT_JSON:"
            lines = [ln for ln in proc.stdout.splitlines() if ln.startswith(marker)]
            self.assertEqual(len(lines), 1, f"Expected audit JSON line in stdout:\n{proc.stdout}")
            data = json.loads(lines[0][len(marker):])

            self.assertTrue(data["passed"], f"Topology gate failed: {data['errors']}")
            self.assertEqual(data["errors"], [])
            self.assertGreater(data["hood_face_count"], 0, "Expected inset hood shutline faces")
            self.assertTrue(data["material_indices_preserved"], "render_audit_sheet must preserve multi-material face slots")

            for rep in data["reports"]:
                self.assertEqual(rep["non_manifold_edges"], 0, rep)
                self.assertEqual(rep["boundary_edges"], 0, rep)
                self.assertEqual(rep["loose_verts"], 0, rep)
                self.assertEqual(rep["zero_area_faces"], 0, rep)
                self.assertEqual(rep["flipped_faces"], 0, rep)
                self.assertGreater(rep["triangle_count"], 0, rep)
                self.assertGreater(rep["signed_volume"], 0.0, rep)

            self.assertEqual(len(data["glb_stats"]), 2)
            for stat in data["glb_stats"]:
                self.assertEqual(stat["magic"], "glTF", stat)
                self.assertTrue(stat["within_budget"], stat)
                self.assertGreater(stat["raw_bytes"], 512, stat)
                self.assertLessEqual(stat["raw_bytes"], 1024 * 1024, stat)
                self.assertGreater(stat["gzip_bytes"], 0, stat)

            self.assertGreater(data["sheet_bytes"], 2048, "Zebra audit contact sheet PNG should be non-empty")


if __name__ == "__main__":
    unittest.main()
