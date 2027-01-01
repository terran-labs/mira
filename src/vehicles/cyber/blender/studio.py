"""Standard Cyber turntable and seam inspection. Render only evaluated export geometry."""
import math
from pathlib import Path
import tempfile

import bpy
from mathutils import Matrix, Vector

import audit_harness


def assembled(body, wheels, spec):
    result = list(body)
    for y, _, _ in spec["axles"]:
        for side in (-1, 1):
            for template in wheels:
                obj = template.copy()
                bpy.context.scene.collection.objects.link(obj)
                obj.matrix_world = Matrix.Translation((side * spec["hub_x"], y, spec["hub"])) @ Matrix.Rotation(
                    0 if side == 1 else math.pi, 4, "Z")
                result.append(obj)
    bpy.context.view_layer.update()
    return result


def render(objects, folder, draft=False):
    scene = bpy.context.scene
    for obj in list(scene.objects):
        obj.hide_render = obj not in objects
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 6 if draft else 32
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.cycles.transparent_max_bounces = 8
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.film_transparent = False
    scene.view_settings.exposure = -1.30
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (0.22, 0.255, 0.31)

    # Modulate the original material with the same linear vertex AO stored in COLOR_0.
    for material in {slot.material for obj in objects for slot in obj.material_slots}:
        if not material or not material.node_tree:
            continue
        tree = material.node_tree
        bsdf = tree.nodes.get("Principled BSDF")
        if bsdf is None:
            continue
        attr = tree.nodes.new("ShaderNodeVertexColor")
        attr.layer_name = "MicroAO"
        tint = tree.nodes.new("ShaderNodeMixRGB")
        tint.blend_type = "MULTIPLY"
        tint.inputs[0].default_value = 1
        tint.inputs[1].default_value = bsdf.inputs["Base Color"].default_value
        tree.links.new(attr.outputs["Color"], tint.inputs[2])
        tree.links.new(tint.outputs[0], bsdf.inputs["Base Color"])
        if material.name == "CyberSteel":
            # Horizontal brushing on the sides, across the nose and on the gate.
            # Vary only Studio roughness. The game uses the showroom steel shader.
            coords = tree.nodes.new("ShaderNodeTexCoord")
            grain = tree.nodes.new("ShaderNodeVectorMath")
            grain.operation = "MULTIPLY"
            grain.inputs[1].default_value = (5.0, 5.0, 580.0)
            noise = tree.nodes.new("ShaderNodeTexNoise")
            noise.inputs["Scale"].default_value = 1.0
            noise.inputs["Detail"].default_value = 2.0
            roughness = tree.nodes.new("ShaderNodeMapRange")
            roughness.inputs["To Min"].default_value = 0.28
            roughness.inputs["To Max"].default_value = 0.36
            tree.links.new(coords.outputs["Object"], grain.inputs[0])
            tree.links.new(grain.outputs["Vector"], noise.inputs["Vector"])
            tree.links.new(noise.outputs["Fac"], roughness.inputs["Value"])
            tree.links.new(roughness.outputs["Result"], bsdf.inputs["Roughness"])

    bpy.ops.mesh.primitive_plane_add(size=400, location=(0, 0, -0.001))
    ground = bpy.context.object
    floor = bpy.data.materials.new("Graphite stage")
    floor.use_nodes = True
    stage = floor.node_tree.nodes.get("Principled BSDF")
    stage.inputs["Base Color"].default_value = (0.065, 0.079, 0.096, 1)
    stage.inputs["Roughness"].default_value = 0.52
    ground.data.materials.append(floor)

    def aim(obj, eye, center):
        obj.location = eye
        obj.rotation_euler = (Vector(center) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()

    def softbox(eye, width, height, power, rgb):
        light = bpy.data.lights.new("Softbox", "AREA")
        light.shape = "RECTANGLE"
        light.size, light.size_y, light.energy, light.color = width, height, power, rgb
        obj = bpy.data.objects.new("Softbox", light)
        scene.collection.objects.link(obj)
        aim(obj, eye, (0, 0, 0.8))

    softbox((2.8, 3.5, 6.8), 6, 3, 740, (1.0, 0.95, 0.85))
    softbox((-3, -3.5, 4), 6, 1, 1150, (0.61, 0.79, 1.0))
    softbox((4.4, -4.6, 2.2), 1.8, 4, 480, (0.84, 0.91, 1.0))
    softbox((-4, 4, 2.8), 1, 5, 650, (0.97, 0.91, 0.87))
    softbox((0, -0.6, 7), 3, 8, 550, (1.0, 1.0, 1.0))
    # A low strip rakes across the shoulder and the turned rim edge.
    softbox((4.3, 2.6, 0.96), 1.4, 0.45, 195, (0.82, 0.90, 1.0))
    softbox((-0.6, 5.4, 1.4), 2.4, 0.6, 115, (0.98, 0.90, 0.82))
    softbox((2.25, 4.35, 0.7), 0.25, 1.45, 72, (0.79, 0.88, 1.0))
    softbox((2.9, -1.1, 3.6), 0.48, 5, 185, (0.88, 0.93, 1.0))
    camera = bpy.data.cameras.new("Inspection")
    scene.camera = bpy.data.objects.new(camera.name, camera)
    scene.collection.objects.link(scene.camera)
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)

    def shot(path, eye, center, lens, size, ortho=False):
        camera.type = "ORTHO" if ortho else "PERSP"
        if ortho:
            camera.ortho_scale = lens
        else:
            camera.lens = lens
        aim(scene.camera, eye, center)
        scene.render.resolution_x, scene.render.resolution_y = size
        scene.render.filepath = str(path)
        # The softbox highlights on two layers of tinted glass need more samples.
        samples = scene.cycles.samples
        if not draft and path.stem in ("front", "shutline"):
            scene.cycles.samples = 96
        bpy.ops.render.render(write_still=True)
        scene.cycles.samples = samples
        return path

    # +Y is forward in Blender. All four tires stand on the floor at z = 0.
    center = (0, -0.02, 0.85)
    size = (880, 550) if draft else (1600, 1000)
    shot(folder / "front.png", (7.1, 8.4, 3.45), center, 59, size)
    shot(folder / "rear.png", (7.5, -8.6, 3.6), center, 60, size)
    shot(folder / "shutline.png", (4.97, 0.94, 1.44), (0.93, 0.43, 1.084), 42, size)
    scene.view_settings.exposure += 1.12
    shot(folder / "arch.png", (2.59, 3.335, 0.875), (0.96, 1.965, 0.555), 39, size)
    scene.view_settings.exposure -= 1.12
    if draft:
        return
    scene.cycles.samples = 12
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        panels = []
        for i in range(8):
            angle = i * math.pi / 4
            eye = (11 * math.sin(angle), 11 * math.cos(angle), 3.0)
            panels.append(shot(Path(tmp) / f"turn{i}.png", eye, center, 54, (640, 400)))
        for i, (eye, scale) in enumerate([((0, 10, 1), 4.1), ((10, 0, 0.85), 6.5),
                                         ((0, -10, 1), 4.1), ((0, 0, 12), 10.0)]):
            panels.append(shot(Path(tmp) / f"ortho{i}.png", eye, center, scale, (640, 400), True))
        audit_harness._pack_contact_sheet(panels, folder / "angles.png", cols=4)
        details = [
            ((2, 4.3, 1.46), (0.57, 2.6, 0.91)), ((2.1, -4.5, 1.80), (0.54, -2.77, 1.28)),
            ((2.9, -2.0, 2.54), (0.83, -0.8, 1.47)), ((2.4, 0.9, 2.75), (0.74, 0.37, 1.73)),
        ]
        seams = [shot(Path(tmp) / f"joint{i}.png", eye, target, 59, (800, 500))
                 for i, (eye, target) in enumerate(details)]
        audit_harness._pack_contact_sheet(seams, folder / "details.png", cols=2)
