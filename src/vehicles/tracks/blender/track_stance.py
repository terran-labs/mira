# How a tracked truck stands on its pods (issues 450 and 451). The owner, 8 December 2026, chose stance A: 1.65 m
# pods, the truck riding 0.15 m higher on its tracks, all four steering 15 degrees each way (the fronts one way, the
# rears the other), and the arches' sloping upper edges carried down through the bottom of the body so the pods can
# tuck in where the wheels were. Each truck's own build script makes that cut; this finds where the pods' hubs must
# stand so no part of a pod touches the body, through the whole of the steering's swing and the suspension's travel.
#
#   blender -b --python track_stance.py -- --body <truck-tracks.glb> --pod <track-pod-a-preview.glb> --length 1.65
#           --steer 15 --axles 1.924,-1.776 --ground -0.27 [--travel 0.15] [--lifts 0,0.05,0.10] [--rocks 5,10] [--hub 0.93] [--numbers]
#           [--why <hub x>] --out <dir> --tag <tag>
#
#   --body    one of the game's body files (glTF, nose toward -Z). Parts whose names contain any of --skip (default
#             LOD, lod, pod, wheel) are left out: the distant builds and any wheel or pod the file carries.
#   --ground  the ground's height in the body file's frame, with the truck at rest on its pods.
#   --lifts   also solve with the truck that much higher (the ground that much lower), each in turn, and print the
#             hub x each needs: how much lift a body needs before the pods tuck in.
#   --rocks   also solve with the pods free to pitch about their axles by each of these angles (degrees) either way.
#   --hub     measure and draw the pods at this hub x rather than the least that clears (checked to clear).
#   --why     print, part by part, what a pod with its hub at that x runs into.
#   --numbers print the numbers and stop; otherwise draw four views of the truck with its pods at full counter-steer.
#
# The pod is drawn longer and taller, not wider, as the game's loader draws it: its belt (the part named Belt) is
# stretched to --length. The belt's foot stands on the ground. Nothing is exported: this prints the numbers the
# mounting code needs and draws pictures.
import bpy, bmesh, math, os, sys
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:]
def arg(name, default=None): return argv[argv.index(name) + 1] if name in argv else default
BODY, POD, OUT, TAG = arg('--body'), arg('--pod'), arg('--out', '/tmp/mira-track-stance'), arg('--tag', 'a')
LENGTH, STEER = float(arg('--length', '1.65')), float(arg('--steer', '15'))
AXLES = [float(v) for v in arg('--axles', '1.924,-1.776').split(',')]
GROUND, TRAVEL, MARGIN = float(arg('--ground', '-0.27')), float(arg('--travel', '0.15')), float(arg('--margin', '0.05'))
SKIP = arg('--skip', 'LOD,lod,pod,wheel').split(',')
os.makedirs(OUT, exist_ok=True)
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)
SCENE = bpy.context.scene.collection

def load(path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.data.objects if o not in before]
loaded = load(BODY)
body = [o for o in loaded if o.type == 'MESH' and not any(s in o.name for s in SKIP)]
for o in loaded:
    if o.type == 'MESH' and o not in body: bpy.data.objects.remove(o, do_unlink=True)
pod_src = [o for o in load(POD) if o.type == 'MESH']
bpy.context.view_layer.update()

def world_tris(objs):
    verts, tris = [], []
    for o in objs:
        base = len(verts); me = o.data; me.calc_loop_triangles()
        verts += [o.matrix_world @ v.co for v in me.vertices]
        tris += [tuple(base + i for i in t.vertices) for t in me.loop_triangles]
    return verts, tris
bv, bt = world_tris(body)
body_bvh = BVHTree.FromPolygons(bv, bt)
half_body = max(abs(v.x) for v in bv)

PV, PT = world_tris(pod_src)
lo = Vector([min(v[k] for v in PV) for k in range(3)]); hi = Vector([max(v[k] for v in PV) for k in range(3)])
belt = [o for o in pod_src if 'Belt' in o.name] or pod_src
BV = world_tris(belt)[0]
belt_lo = Vector([min(v[k] for v in BV) for k in range(3)]); belt_hi = Vector([max(v[k] for v in BV) for k in range(3)])
S = LENGTH / (belt_hi.y - belt_lo.y)
def hub_z(ground): return ground - belt_lo.z * S
REAR = lambda y: min(range(len(AXLES)), key=lambda k: abs(AXLES[k] - y)) > 0

def pod_matrix(hub_x, y, side, yaw, lift=0.0, ground=GROUND, rock=0.0):
    # `rock`: the pod pitched about its axle, nose up for positive degrees (the game rocks each pod to the ground).
    return Matrix.Translation((side * hub_x, y, hub_z(ground) + lift)) @ Matrix.Rotation(math.radians(yaw), 4, 'Z') \
        @ Matrix.Rotation(math.radians(rock), 4, 'X') @ Matrix.Diagonal((side, S, S, 1))
# The pod's own shape is what must clear the body: a pod is a low triangle, and its long ends pass under the sill.
# The margin is kept by trying the pod shifted in, fore, aft and up by that much.
def touches(hub_x, y, yaw, lift, ground, rock=0.0):
    for _, (dx, dy, dz) in SHIFTS[:4]:
        m = pod_matrix(hub_x + dx, y + dy, 1, yaw, lift + dz, ground, rock)
        if BVHTree.FromPolygons([m @ v for v in PV], PT).overlap(body_bvh): return True
    return False
YAWS = sorted(set([float(a) for a in range(-int(STEER), int(STEER) + 1, 3)] + [STEER, -STEER]))
def hub_needed(y, ground=GROUND, start=0.6, rock=0.0):
    """The least hub x, to the centimetre, at which a pod on the axle at `y` touches nothing at any yaw or travel
    (and pitched either way by up to `rock` degrees)."""
    x = start
    rocks = (0.0, -rock, rock) if rock else (0.0,)
    while x < 3.5:
        if not any(touches(x, y, yaw, lift, ground, r) for yaw in YAWS for lift in (0.0, TRAVEL) for r in rocks): return round(x, 3)
        x += 0.01
    return x
def solve(ground, rock=0.0):
    hubs = [hub_needed(y, ground, rock=rock) for y in AXLES]
    return hubs, max(hubs)                       # one stance for every axle, so the truck stands square

SHIFTS = (('in', (-MARGIN, 0.0, 0.0)), ('ahead', (0.0, MARGIN, 0.0)), ('behind', (0.0, -MARGIN, 0.0)), ('up', (0.0, 0.0, MARGIN)), ('none', (0.0, 0.0, 0.0)))
if '--why' in argv:
    # What a pod with its hub at the given x runs into, part by part, for each way the margin is tried: the pod moved
    # in, ahead, behind or up by the margin, or not moved at all. Each line: the part, how many of its triangles are
    # touched, and the box round them.
    trees = [(o.name, BVHTree.FromPolygons(*world_tris([o])), world_tris([o])) for o in body]
    for y in AXLES:
        for label, (dx, dy, dz) in SHIFTS:
            found = {}
            for yaw in YAWS:
                for lift in (0.0, TRAVEL):
                    m = pod_matrix(float(arg('--why')) + dx, y + dy, 1, yaw, lift + dz)
                    pod_bvh = BVHTree.FromPolygons([m @ v for v in PV], PT)
                    for name, tree, (ov, ot) in trees:
                        for _, b in pod_bvh.overlap(tree):
                            c = sum((ov[i] for i in ot[b]), Vector()) / 3
                            f = found.setdefault(name, [set(), [9.0] * 3, [-9.0] * 3, set()])
                            f[0].add(b); f[3].add((yaw, lift))
                            for k in range(3): f[1][k] = min(f[1][k], c[k]); f[2][k] = max(f[2][k], c[k])
            for name, (tri, lo_, hi_, when) in found.items():
                print(f'STANCE why axle {y:+.2f} margin {label}: {name} {len(tri)} triangles, x {lo_[0]:.2f} to {hi_[0]:.2f}, y {lo_[1]:.2f} to {hi_[1]:.2f}, z {lo_[2]:.2f} to {hi_[2]:.2f}; '
                      f'yaws {sorted(set(w[0] for w in when))}, lifts {sorted(set(w[1] for w in when))}')
            if not found: print(f'STANCE why axle {y:+.2f} margin {label}: nothing')
for r in [float(v) for v in arg('--rocks', '').split(',') if v]:
    hubs, h = solve(GROUND, r)
    print(f'STANCE {TAG} rock search: pods free to rock {r:g} degrees either way: hub x needed per axle {hubs}, one for all four {h:.3f}')
for extra in [float(v) for v in arg('--lifts', '').split(',') if v]:
    hubs, h = solve(GROUND - extra)
    print(f'STANCE {TAG} lift search: {extra:+.2f} m higher (ground {GROUND - extra:+.3f}): hub x needed per axle {hubs}, one for all four {h:.3f}')
hubs, HUB_X = solve(GROUND)
HUB_Z = hub_z(GROUND)
if arg('--hub'):
    # A chosen hub x, wider than the least: checked to clear, then measured and drawn there.
    HUB_X = float(arg('--hub'))
    clear = not any(touches(HUB_X, y, yaw, lift, GROUND) for y in AXLES for yaw in YAWS for lift in (0.0, TRAVEL))
    print(f'STANCE {TAG}: chosen hub x {HUB_X:.3f} (the least is {max(hubs):.3f}): {"clear of the body with the margin kept" if clear else "TOUCHES THE BODY"}')
# The truck's width: the outermost point of a pod through the swing.
def outer(yaw):
    m = pod_matrix(HUB_X, 0, 1, yaw)
    return max((m @ Vector((x, y, 0))).x for x in (lo.x, hi.x) for y in (lo.y, hi.y))
WIDTH = 2 * max(outer(a) for a in YAWS)
WIDTH_STRAIGHT = 2 * outer(0)
nose = max(v.y for v in bv)
OVERHANG = AXLES[0] + hi.y * S - nose
game = lambda x, y, z: f'({x:+.3f}, {z:+.3f}, {-y:+.3f})'
print(f'STANCE {TAG}: pod {LENGTH:.2f} m long over its belt (drawn {S:.3f} times its length and height, 1.0 times its width, {(hi.x - lo.x):.3f} m wide), '
      f'steering {STEER:g} degrees each way on all four, {TRAVEL:.2f} m of upward travel, margin {MARGIN:.2f} m')
print(f'STANCE {TAG}: body half width {half_body:.3f}; hub x needed per axle {hubs}, used {HUB_X:.3f}; hub z {HUB_Z:.3f} over a ground at {GROUND:+.3f} '
      f'({HUB_Z - GROUND:.3f} m above it)')
for y in AXLES:
    print(f'STANCE {TAG}: hub, right side (mirror x for the left): blender ({HUB_X:+.3f}, {y:+.3f}, {HUB_Z:+.3f}) game {game(HUB_X, y, HUB_Z)}')
# How far a pod at the chosen hubs may rock (pitch about its axle, either way) before any part of it comes within the
# margin of the body, at any yaw, at rest and at full travel: the cap the game must put on its pods' rocking.
def rock_allowed(y):
    for r in range(1, 31):
        if any(touches(HUB_X, y, yaw, lift, GROUND, sgn * r) for yaw in YAWS for lift in (0.0, TRAVEL) for sgn in (-1, 1)): return r - 1
    return 30
ROCKS = [rock_allowed(y) for y in AXLES]
print(f'STANCE {TAG}: at hub x {HUB_X:.3f} each pod may rock {ROCKS} degrees either way (front, rear) at any yaw and travel, with the margin kept')
print(f'STANCE {TAG}: width across the pods {WIDTH_STRAIGHT:.3f} m straight ahead, {WIDTH:.3f} m at full lock; the front pods reach {OVERHANG:+.3f} m past the nose')

# ---- the truck as drawn: pods at full counter-steer, on portal arms ----------------------------------------
def material(name, colour, rough, metal):
    m = bpy.data.materials.new(name); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*colour, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    return m
ARM = material('arm', (0.06, 0.062, 0.068), 0.4, 0.85)
def solid(name, bm):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free(); me.materials.append(ARM)
    o = bpy.data.objects.new(name, me); SCENE.objects.link(o); return o
for i, y in enumerate(AXLES):
    yaw = STEER if i == 0 else -STEER
    for side in (-1, 1):
        for src in pod_src:
            c = src.copy(); SCENE.objects.link(c); c.parent = None
            # Both sides turn the same way: the truck steers, it does not plough.
            c.matrix_world = pod_matrix(HUB_X, y, side, yaw) @ src.matrix_world
        # The portal arm: a forged beam from under the body out to the hub, and the knuckle the pod steers on.
        inner = half_body * 0.55
        bm = bmesh.new()
        made = bmesh.ops.create_cube(bm, size=1)
        bmesh.ops.transform(bm, verts=made['verts'], matrix=Matrix.Translation((side * (inner + HUB_X) / 2, y, HUB_Z + 0.02)) @ Matrix.Diagonal((HUB_X - inner, 0.20, 0.13, 1)))
        made = bmesh.ops.create_cube(bm, size=1)
        bmesh.ops.transform(bm, verts=made['verts'], matrix=Matrix.Translation((side * (inner + HUB_X) / 2, y, HUB_Z + 0.16)) @ Matrix.Rotation(side * -0.16, 4, 'Y') @ Matrix.Diagonal((HUB_X - inner, 0.09, 0.07, 1)))
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=16, radius1=0.11, radius2=0.11, depth=0.34, matrix=Matrix.Translation((side * (HUB_X - 0.30), y, HUB_Z + 0.06)))
        solid(f'arm{i}{side}', bm)
for src in pod_src: src.hide_render = True

if '--numbers' in argv: print(f'STANCE {TAG} done (numbers only)'); sys.exit(0)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'; scene.cycles.samples = int(arg('--samples', '48')); scene.cycles.use_denoising = True
try:
    prefs = bpy.context.preferences.addons['cycles'].preferences; prefs.compute_device_type = 'METAL'; prefs.get_devices()
    for d in prefs.devices: d.use = True
    scene.cycles.device = 'GPU'
except Exception as e: print('STANCE rendering on the processor:', e)
scene.render.resolution_x, scene.render.resolution_y = 1100, 700
scene.view_settings.view_transform = 'AgX'
world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True
nt = world.node_tree; bg = nt.nodes['Background']
tc = nt.nodes.new('ShaderNodeTexCoord'); sep = nt.nodes.new('ShaderNodeSeparateXYZ'); ramp = nt.nodes.new('ShaderNodeMapRange')
ramp.inputs['From Min'].default_value = -0.2; ramp.inputs['From Max'].default_value = 1.0; ramp.inputs['To Min'].default_value = 0.35; ramp.inputs['To Max'].default_value = 1.25
nt.links.new(tc.outputs['Generated'], sep.inputs[0]); nt.links.new(sep.outputs['Z'], ramp.inputs['Value']); nt.links.new(ramp.outputs['Result'], bg.inputs['Strength'])
bg.inputs['Color'].default_value = (0.72, 0.75, 0.8, 1)
bm = bmesh.new(); bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=40)
floor = solid('floor', bm); floor.location = (0, 0, GROUND); floor.data.materials.clear(); floor.data.materials.append(material('floor', (0.42, 0.43, 0.45), 0.9, 0.0))
cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); SCENE.objects.link(co); scene.camera = co
key = bpy.data.lights.new('key', 'AREA'); key.energy = 2600; key.size = 6; ko = bpy.data.objects.new('key', key); SCENE.objects.link(ko)
# Framed on the truck: its middle along it, and halfway from the ground to its roof.
top = max(v.z for v in bv); tail = min(v.y for v in bv)
mid = Vector((0, (nose + tail) / 2, (GROUND + top) / 2))
def shoot(name, at, lens=50, ortho=None, up='Y'):
    at = mid + Vector(at); co.location = at
    cam.type = 'ORTHO' if ortho else 'PERSP'
    if ortho: cam.ortho_scale = ortho
    else: cam.lens = lens
    co.rotation_euler = (mid - at).to_track_quat('-Z', up).to_euler()
    ko.location = at + Vector((2.5, 0, 4.0)) if abs(at.z - mid.z) < 8 else at + Vector((3, 3, 0)); ko.rotation_euler = (mid - ko.location).to_track_quat('-Z', 'Y').to_euler()
    scene.render.filepath = os.path.join(OUT, f'stance-{TAG}-{name}.png'); bpy.ops.render.render(write_still=True)
span = nose - tail
shoot('1-three-quarter', (5.6, 7.6, 1.9), 45 * 5.64 / span)
shoot('2-front', (0, 16, 0.0), ortho=5.6)
shoot('3-top', (0, -0.001, 18), ortho=span + 5.4)
shoot('4-side', (16, 0, 0.0), ortho=span + 1.8)
print(f'STANCE {TAG} done')
