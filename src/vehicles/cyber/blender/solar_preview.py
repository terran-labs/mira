# Previews of the Cyber's solar tonneau designs (issue 450): the shipped body and wheels with the leaves exactly as the
# game generates them (solarTonneau.ts), exported to OBJ by a throwaway node script, folded and unfolded side by side.
#
#   blender -b --python src/vehicles/cyber/blender/solar_preview.py -- --objs <dir> --out <png> --design 1
#           [--linkages <obj>] [--config standard] [--shot front34|wheel]
#
# The OBJs are in Blender's frame (+X right, +Y forward, +Z up, the drawing's ground at z = 0), as cyber_build.py.
import bpy, math, os, sys
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..', '..', '..', '..')
OBJS = arg('--objs', '/tmp/mira450-solar')
OUT = arg('--out', '/tmp/mira450-solar.png')
DESIGN = arg('--design', '1')
CONFIG = arg('--config', 'standard')
SHOT = arg('--shot', 'front34')
LINKAGES = arg('--linkages')

scene = bpy.context.scene
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)

def mat(name, colour, rough, metal, emit=None, strength=0.0, alpha=1.0):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*colour, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    if emit: b.inputs['Emission Color'].default_value = (*emit, 1); b.inputs['Emission Strength'].default_value = strength
    if alpha < 1:
        b.inputs['Alpha'].default_value = alpha
        if hasattr(m, 'surface_render_method'): m.surface_render_method = 'BLENDED'
    return m
LOOK = {
    'CyberSteel': ((0.80, 0.81, 0.82), 0.20, 1.0), 'CyberGlass': ((0.002, 0.003, 0.004), 0.02, 0.0), 'CyberCladding': ((0.012, 0.012, 0.013), 0.8, 0.0),
    'CyberLiner': ((0.008, 0.008, 0.009), 0.9, 0.0), 'CyberTonneau': ((0.085, 0.088, 0.092), 0.55, 0.15), 'CyberAlloy': ((0.05, 0.05, 0.055), 0.34, 0.8),
    'CyberRotor': ((0.55, 0.57, 0.6), 0.26, 0.9), 'CyberTyre': ((0.015, 0.015, 0.015), 0.85, 0.0), 'CyberAccent': ((0.55, 0.05, 0.05), 0.35, 0.3),
}
SOLAR_CELL = mat('SolarCell', (0.008, 0.018, 0.05), 0.32, 0.15)
SOLAR_FRAME = mat('SolarFrame', (0.62, 0.64, 0.67), 0.28, 0.95)
LINK = {'cyber-arms': mat('LinkArm', (0.05, 0.05, 0.055), 0.34, 0.8), 'cyber-shocks': mat('LinkShock', (0.55, 0.57, 0.6), 0.26, 0.9),
        'cyber-springs': mat('LinkSpring', (0.55, 0.05, 0.05), 0.35, 0.3), 'cyber-shafts': mat('LinkShaft', (0.05, 0.05, 0.055), 0.34, 0.8)}

def import_glb(path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.data.objects if o not in before]

def restyle(objs):
    for o in objs:
        if o.type != 'MESH': continue
        for slot in o.material_slots:
            if not slot.material: continue
            key = slot.material.name.split('.')[0]
            if key in LOOK:
                c, r, m = LOOK[key]; b = slot.material.node_tree.nodes['Principled BSDF']
                b.inputs['Base Color'].default_value = (*c, 1); b.inputs['Roughness'].default_value = r; b.inputs['Metallic'].default_value = m
                if key == 'CyberGlass': b.inputs['Alpha'].default_value = 0.9

body = import_glb(os.path.join(ROOT, 'public', 'models', 'vehicles', f'cyber-{CONFIG}.glb'))
for o in body:
    p = o.parent
    while p is not None and not p.name.startswith('LOD'): p = p.parent
    if (p is not None and p.name in ('LOD1', 'LOD2')) or o.name.startswith('LOD1') or o.name.startswith('LOD2'): o.hide_render = True
restyle(body)

# Wheels at the hubs, as cyber_build.py's preview mounts them.
kind = {'standard': 'aero', 'baja': 'baja'}.get(CONFIG, 'aero')
radius = {'standard': 0.45, 'baja': 0.527}.get(CONFIG, 0.45); hub_z = {'standard': 0.45, 'baja': 0.31}.get(CONFIG, 0.45)
hub_x = {'standard': 0.905, 'baja': 1.0007}.get(CONFIG, 0.905)
half = {'aero': (0.152, 0.152), 'baja': (0.175, 0.21 * 1.085)}[kind]
wheel = [o for o in import_glb(os.path.join(ROOT, 'public', 'models', 'vehicles', f'cyber-wheel-{kind}.glb')) if o.type == 'MESH']
restyle(wheel)
bpy.context.view_layer.update()
for o in wheel: o.data.transform(o.matrix_world); o.parent = None; o.matrix_world = Matrix.Identity(4)
for y in (1.924, -1.776):
    for side in (-1, 1):
        for o in wheel:
            c = o.copy(); c.data = o.data; bpy.context.scene.collection.objects.link(c)
            c.matrix_world = Matrix.Translation((side * hub_x, y, hub_z)) @ Matrix.Rotation(0 if side > 0 else math.pi, 4, 'Z') @ Matrix.Diagonal((half[1] / half[0], radius / 0.45, radius / 0.45, 1))
for o in wheel: bpy.data.objects.remove(o, do_unlink=True)
for o in [o for o in bpy.data.objects if o.type == 'EMPTY']: o.hide_render = True

def import_obj(path, mats):
    before = set(bpy.data.objects)
    bpy.ops.wm.obj_import(filepath=path, forward_axis='Y', up_axis='Z')
    made = [o for o in bpy.data.objects if o not in before]
    for o in made:
        o.data.materials.clear(); o.data.materials.append(mats(o.name))
        for p in o.data.polygons: p.use_smooth = False
    return made

if LINKAGES: import_obj(LINKAGES, lambda n: LINK.get(n.split('.')[0], LINK['cyber-arms']))

# Studio: a soft grey gradient world, a grey floor, a key and a fill from the camera's side.
scene.render.engine = 'BLENDER_EEVEE'
scene.render.resolution_x, scene.render.resolution_y = 960, 720
scene.view_settings.view_transform = 'AgX'
world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True
nt = world.node_tree; bg = nt.nodes['Background']; bg.inputs['Strength'].default_value = 1.0
tc = nt.nodes.new('ShaderNodeTexCoord'); sep = nt.nodes.new('ShaderNodeSeparateXYZ'); ramp = nt.nodes.new('ShaderNodeValToRGB')
nt.links.new(tc.outputs['Generated'], sep.inputs[0]); nt.links.new(sep.outputs['Z'], ramp.inputs['Fac'])
ramp.color_ramp.elements[0].color = (0.34, 0.36, 0.40, 1); ramp.color_ramp.elements[1].position = 0.75; ramp.color_ramp.elements[1].color = (1, 1, 1, 1)
nt.links.new(ramp.outputs['Color'], bg.inputs['Color'])
bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, hub_z - radius - 0.002))
floor = bpy.context.active_object; floor.data.materials.append(mat('Floor', (0.20, 0.19, 0.18), 0.9, 0.0))
for nm, energy, rot in (('key', 3.6, (math.radians(50), 0, math.radians(-140))), ('fill', 1.2, (math.radians(65), 0, math.radians(60)))):
    l = bpy.data.lights.new(nm, 'SUN'); l.energy = energy; l.angle = 0.3
    lo = bpy.data.objects.new(nm, l); scene.collection.objects.link(lo); lo.rotation_euler = rot
cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); scene.collection.objects.link(co); scene.camera = co

def look(at, target, lens):
    co.location = at; cam.lens = lens
    co.rotation_euler = (Vector(target) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()

def render(path):
    scene.render.filepath = path; bpy.ops.render.render(write_still=True)

frames = []
if SHOT == 'wheel':
    look((-2.6, 3.1, 0.55), (-0.85, 1.85, 0.45), 30)
    render(OUT); print('PREVIEW', OUT); sys.exit(0)
# A high rear three-quarter: the deck and both wings in view, the cab beyond.
for t in ('0', '1'):
    made = import_obj(os.path.join(OBJS, f'solar-{DESIGN}-{t}.obj'), lambda n: SOLAR_CELL if n.startswith('cells') else SOLAR_FRAME)
    look((5.8, -7.4, 5.6), (0, -0.6, 1.2), 34)
    path = OUT.replace('.png', f'-{t}.png'); render(path); frames.append(path)
    for o in made: bpy.data.objects.remove(o, do_unlink=True)

# Folded | unfolded, side by side, with a thin divider.
import numpy as np
imgs = [bpy.data.images.load(p) for p in frames]
w, h = imgs[0].size
out = np.ones((h, w * 2 + 8, 4), dtype=np.float32)
for i, im in enumerate(imgs):
    px = np.array(im.pixels[:], dtype=np.float32).reshape(h, w, 4)
    out[:, i * (w + 8): i * (w + 8) + w] = px
combo = bpy.data.images.new('combo', w * 2 + 8, h, alpha=True)
combo.pixels = out.ravel().tolist()
combo.filepath_raw = OUT; combo.file_format = 'PNG'; combo.save()
print('PREVIEW', OUT)
