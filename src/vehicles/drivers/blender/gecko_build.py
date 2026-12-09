# The Space Gecko, sculpted in Blender and exported as jointed meshes with no textures (issues 451, 459).
#
#   blender -b --python src/vehicles/drivers/blender/gecko_build.py -- --out <dir> [--render] [--pose stand|seat]
#
# From the owner's reference art, 8 December 2026: a golden-orange gecko with a wide, rounded head, a
# brow over each large cobalt eye, a long neck rising through a ring of cyan light, cream armour in
# plates with a glowing amber hexagon on the chest and lit amber and cyan strips, and a cream cape
# pinned at the shoulders. "He's serious but friendly, highly competent, and technologically advanced."
#
# He is built standing, as rigid parts that turn about joints (the armour is rigid, so nothing needs to
# bend): hips and chest, head and neck, two upper arms, forearms and hands, two thighs, shins and feet,
# and a cape. The same parts sit in the Omega and walk on their own. Each part's origin is its joint.
#
# Frame in Blender: +X his left... no: +X is the viewer's left when he faces the viewer; he faces +Y, +Z up,
# metres. The origin is his hips, which is the seat when he drives. The exporter turns this into the
# game's frame (+Y up, -Z forward).
#
# Material slots are names only; the game shades each procedurally. suit is the player's colour 1 and
# skin their colour 2 (the owner, 8 December 2026).
import bpy, bmesh, math, sys, os
from mathutils import Vector, Matrix, Quaternion
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default
OUT = arg('--out', '/tmp/mira451-gecko')
POSE = arg('--pose', 'stand')
RENDER = '--render' in argv
os.makedirs(OUT, exist_ok=True)

def linear(hexa):
    n = int(hexa.lstrip('#'), 16)
    return tuple((c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4) for c in ((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255))
def material(name, hexa, rough=0.5, metal=0.0, emit=None, strength=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*linear(hexa), 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    if emit:
        b.inputs['Emission Color'].default_value = (*linear(emit), 1); b.inputs['Emission Strength'].default_value = strength
    return m
MAT = {
    'skin': material('skin', arg('--skin', '#ee7a10'), 0.5),
    'suit': material('suit', arg('--suit', '#e2dbcf'), 0.42, 0.85),    # titanium with a little warmth: metal, not cloth
    'under': material('under', '#77767a', 0.5, 0.8),          # gunmetal: what shows in the joints, between the plates and under the boots
    'seam': material('seam', '#c99a3c', 0.3, 0.85),             # gold
    'core': material('core', '#f07a10', 0.35, 0.0, '#ff5a00', 1.7),
    'corehot': material('corehot', '#ffb040', 0.35, 0.0, '#ff9010', 2.6),
    'halo': material('halo', '#6fe6ff', 0.3, 0.0, '#40d4ff', 7.0),
    'eyewhite': material('eyewhite', '#e8eef6', 0.15),
    'eyedeep': material('eyedeep', '#0a1a5c', 0.1),
    'eye': material('eye', '#1646d0', 0.08),
    'eyelight': material('eyelight', '#3f84ee', 0.08),
    'dark': material('dark', '#0b0c10', 0.25),
    'catchlight': material('catchlight', '#ffffff', 0.2, 0.0, '#ffffff', 2.5),
    'cape': material('cape', '#e9dcc6', 0.9),
    'prop': material('prop', '#1a1b1e', 0.5),
    'mouth': material('mouth', '#5a2408', 0.5),               # the line of the mouth and the nostrils: dark skin, not black
    'pad': material('pad', '#f7c08a', 0.35),                  # the suction pads under his fingers
    'field': material('field', '#52dcff', 0.3, 0.0, '#52dcff', 2.0),   # the force field rising off the collar's rim
}
# The preview's looks are built from procedural nodes only: no image anywhere. They show what the game's own
# procedural shading has to reach: skin with fine scales, lighter underneath, light passing a little into it;
# pearl armour with a clear coat; woven cloth; and a field that fades as it rises.
def look():
    def tree(name): nt = MAT[name].node_tree; return nt, nt.nodes['Principled BSDF']
    def setv(b, key, value):
        if key in b.inputs: b.inputs[key].default_value = value
    # Skin (and the pads, which share its scales).
    for name, pale, scale in (('skin', '#f6a650', 230.0), ('pad', '#fbd9b0', 300.0)):
        nt, b = tree(name); base = tuple(b.inputs['Base Color'].default_value)
        geo = nt.nodes.new('ShaderNodeNewGeometry'); sep = nt.nodes.new('ShaderNodeSeparateXYZ'); nt.links.new(geo.outputs['Normal'], sep.inputs[0])
        under = nt.nodes.new('ShaderNodeMapRange'); under.inputs['From Min'].default_value = 0.05; under.inputs['From Max'].default_value = -0.85
        nt.links.new(sep.outputs['Z'], under.inputs['Value'])
        tc = nt.nodes.new('ShaderNodeTexCoord')
        cells = nt.nodes.new('ShaderNodeTexVoronoi'); cells.feature = 'DISTANCE_TO_EDGE'; cells.inputs['Scale'].default_value = scale
        nt.links.new(tc.outputs['Object'], cells.inputs['Vector'])
        seam = nt.nodes.new('ShaderNodeMapRange'); seam.inputs['From Min'].default_value = 0.0; seam.inputs['From Max'].default_value = 0.06
        nt.links.new(cells.outputs['Distance'], seam.inputs['Value'])
        tone = nt.nodes.new('ShaderNodeMix'); tone.data_type = 'RGBA'; tone.inputs[6].default_value = base; tone.inputs[7].default_value = (*linear(pale), 1)
        nt.links.new(under.outputs['Result'], tone.inputs[0])
        shade = nt.nodes.new('ShaderNodeMix'); shade.data_type = 'RGBA'; shade.blend_type = 'MULTIPLY'; shade.inputs[0].default_value = 1.0
        dark = nt.nodes.new('ShaderNodeMapRange'); dark.inputs['To Min'].default_value = 0.80; dark.inputs['To Max'].default_value = 1.0
        nt.links.new(seam.outputs['Result'], dark.inputs['Value'])
        grey = nt.nodes.new('ShaderNodeCombineColor'); [nt.links.new(dark.outputs['Result'], grey.inputs[i]) for i in range(3)]
        nt.links.new(tone.outputs[2], shade.inputs[6]); nt.links.new(grey.outputs[0], shade.inputs[7]); nt.links.new(shade.outputs[2], b.inputs['Base Color'])
        bump = nt.nodes.new('ShaderNodeBump'); bump.inputs['Strength'].default_value = 0.22; bump.inputs['Distance'].default_value = 0.0006
        nt.links.new(seam.outputs['Result'], bump.inputs['Height']); nt.links.new(bump.outputs['Normal'], b.inputs['Normal'])
        setv(b, 'Subsurface Weight', 0.14); setv(b, 'Subsurface Radius', (1.0, 0.30, 0.08)); setv(b, 'Subsurface Scale', 0.008)
        setv(b, 'Roughness', 0.42); setv(b, 'Coat Weight', 0.12); setv(b, 'Coat Roughness', 0.25)
    # Armour: pearl, with a clear coat.
    nt, b = tree('suit'); setv(b, 'Roughness', 0.42); setv(b, 'Metallic', 0.85); setv(b, 'Coat Weight', 0.15); setv(b, 'Coat Roughness', 0.15)
    # Eyes: wet.
    for name, rough, coat in (('eyewhite', 0.06, 1.0), ('eyedeep', 0.35, 0.0), ('eye', 0.35, 0.0), ('eyelight', 0.35, 0.0), ('dark', 0.5, 0.0)):
        nt, b = tree(name); setv(b, 'Roughness', rough); setv(b, 'Coat Weight', coat); setv(b, 'Coat Roughness', 0.03)
    # Cloth: a fine weave, soft.
    nt, b = tree('cape'); tc = nt.nodes.new('ShaderNodeTexCoord')
    weave = nt.nodes.new('ShaderNodeTexWave'); weave.inputs['Scale'].default_value = 420.0; weave.inputs['Distortion'].default_value = 0.6
    weft = nt.nodes.new('ShaderNodeTexWave'); weft.bands_direction = 'Z'; weft.inputs['Scale'].default_value = 420.0; weft.inputs['Distortion'].default_value = 0.6
    nt.links.new(tc.outputs['Object'], weave.inputs['Vector']); nt.links.new(tc.outputs['Object'], weft.inputs['Vector'])
    add = nt.nodes.new('ShaderNodeMath'); add.operation = 'ADD'; nt.links.new(weave.outputs['Fac'], add.inputs[0]); nt.links.new(weft.outputs['Fac'], add.inputs[1])
    bump = nt.nodes.new('ShaderNodeBump'); bump.inputs['Strength'].default_value = 0.18; bump.inputs['Distance'].default_value = 0.0004
    nt.links.new(add.outputs[0], bump.inputs['Height']); nt.links.new(bump.outputs['Normal'], b.inputs['Normal'])
    setv(b, 'Roughness', 0.86); setv(b, 'Sheen Weight', 0.6); setv(b, 'Sheen Roughness', 0.4); setv(b, 'Subsurface Weight', 0.05)
    # The field: light that is strongest at the collar's rim and gone a hand's width above it.
    m = MAT['field']; nt = m.node_tree; b = nt.nodes['Principled BSDF']; out = [n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL'][0]
    tc = nt.nodes.new('ShaderNodeTexCoord'); sep = nt.nodes.new('ShaderNodeSeparateXYZ'); nt.links.new(tc.outputs['Object'], sep.inputs[0])
    rise = nt.nodes.new('ShaderNodeMapRange'); rise.inputs['From Min'].default_value = COLLAR + 0.008; rise.inputs['From Max'].default_value = COLLAR + 0.105; rise.inputs['To Min'].default_value = 1.0; rise.inputs['To Max'].default_value = 0.0
    nt.links.new(sep.outputs['Z'], rise.inputs['Value'])
    power = nt.nodes.new('ShaderNodeMath'); power.operation = 'POWER'; power.inputs[1].default_value = 2.2; nt.links.new(rise.outputs['Result'], power.inputs[0])
    amount = nt.nodes.new('ShaderNodeMath'); amount.operation = 'MULTIPLY'; amount.inputs[1].default_value = 0.6; nt.links.new(power.outputs[0], amount.inputs[0])
    glow = nt.nodes.new('ShaderNodeEmission'); glow.inputs['Color'].default_value = (*linear('#6fe4ff'), 1); glow.inputs['Strength'].default_value = 3.2
    clear = nt.nodes.new('ShaderNodeBsdfTransparent'); mix = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(amount.outputs[0], mix.inputs[0]); nt.links.new(clear.outputs[0], mix.inputs[1]); nt.links.new(glow.outputs[0], mix.inputs[2]); nt.links.new(mix.outputs[0], out.inputs['Surface'])
    if hasattr(m, 'surface_render_method'): m.surface_render_method = 'BLENDED'

COLLECTION = bpy.context.scene.collection
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)

# ---- builders ---------------------------------------------------------------------------
def to_object(name, bm, mats):
    mesh = bpy.data.meshes.new(name); bm.normal_update(); bm.to_mesh(mesh); bm.free()
    o = bpy.data.objects.new(name, mesh); COLLECTION.objects.link(o)
    for m in (mats if isinstance(mats, (list, tuple)) else [mats]): mesh.materials.append(MAT[m])
    return o

def bake(o, mats=None):
    """Apply the object's modifiers."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    old = o.data; o.modifiers.clear(); o.data = mesh; bpy.data.meshes.remove(old)
    if mats:
        mesh.materials.clear()
        for m in (mats if isinstance(mats, (list, tuple)) else [mats]): mesh.materials.append(MAT[m])
        for p in mesh.polygons: p.material_index = 0
    return o

tris = lambda o: sum(len(p.vertices) - 2 for p in o.data.polygons)

def ball(bm, c, r, turn=None, seg=20, rings=12):
    """An ellipsoid at `c` with radii `r` (one number or three)."""
    r = (r, r, r) if isinstance(r, (int, float)) else r
    m = Matrix.Translation(Vector(c)) @ (turn.to_matrix().to_4x4() if turn else Matrix.Identity(4)) @ Matrix.Diagonal((*r, 1))
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=1.0, matrix=m)

def limb(bm, a, b, ra, rb, seg=16):
    """A tapered, round-ended limb from `a` to `b`."""
    a, b = Vector(a), Vector(b); d = b - a
    m = Matrix.Translation((a + b) / 2) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=ra, radius2=rb, depth=d.length, matrix=m)
    ball(bm, a, ra, None, seg, 8); ball(bm, b, rb, None, seg, 8)

def organic(name, bm, mat, voxel, smooth, target, carve=None):
    """Overlapping shapes melted into one smooth skin: remeshed as a volume, relaxed, then thinned to `target` triangles.
    `carve` is a mesh cut out of it once it is smooth (an eye's socket), its edge then softened."""
    o = to_object(name, bm, mat)
    r = o.modifiers.new('remesh', 'REMESH'); r.mode = 'VOXEL'; r.voxel_size = voxel; r.use_smooth_shade = True
    s = o.modifiers.new('smooth', 'SMOOTH'); s.factor = 0.6; s.iterations = smooth
    bake(o, mat)
    if carve:
        c = o.modifiers.new('carve', 'BOOLEAN'); c.operation = 'DIFFERENCE'; c.object = carve; c.solver = 'EXACT'
        e = o.modifiers.new('soften', 'SMOOTH'); e.factor = 0.5; e.iterations = 3
        bake(o, mat); bpy.data.objects.remove(carve, do_unlink=True)
    d = o.modifiers.new('thin', 'DECIMATE'); d.ratio = min(1.0, target / max(1, tris(o)))
    bake(o, mat)
    for p in o.data.polygons: p.use_smooth = True
    return o

def cap(name, centre, radius, toward, angle, mat, seg=14, rings=3):
    """The part of a sphere within `angle` of the direction `toward`: an iris, a pupil, a lid."""
    bm = bmesh.new(); q = Vector(toward).normalized().to_track_quat('Z', 'Y'); c = Vector(centre)
    top = bm.verts.new(c + q @ Vector((0, 0, radius))); prev = None
    for k in range(1, rings + 1):
        a = angle * k / rings
        ring = [bm.verts.new(c + q @ Vector((radius * math.sin(a) * math.cos(f), radius * math.sin(a) * math.sin(f), radius * math.cos(a)))) for f in (i / seg * math.tau for i in range(seg))]
        for i in range(seg):
            if prev is None: bm.faces.new((top, ring[i], ring[(i + 1) % seg]))
            else: bm.faces.new((prev[i], ring[i], ring[(i + 1) % seg], prev[(i + 1) % seg]))
        prev = ring
    o = to_object(name, bm, mat)
    for p in o.data.polygons: p.use_smooth = True
    return o

def tube(name, points, radius, mat, normals=None, sides=5, taper=True, closed=False):
    """A thin round line through `points`: a smile, a lash line, a ring."""
    bm = bmesh.new(); n = len(points); rings = []
    for i, p in enumerate(points):
        p = Vector(p)
        t = (Vector(points[(i + 1) % n if closed else min(n - 1, i + 1)]) - Vector(points[(i - 1) % n if closed else max(0, i - 1)])).normalized()
        up = Vector(normals[i]) if normals else (Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((0, 1, 0)))
        side = t.cross(up).normalized(); up = side.cross(t).normalized()
        r = radius(i / max(1, n - 1)) if callable(radius) else radius * (math.sin(math.pi * (0.08 + 0.84 * i / max(1, n - 1))) ** 0.5 if taper and not closed else 1.0)
        rings.append([bm.verts.new(p + (side * math.cos(a) + up * math.sin(a)) * r) for a in (k / sides * math.tau for k in range(sides))])
    pairs = list(zip(rings, rings[1:])) + ([(rings[-1], rings[0])] if closed else [])
    for a, b in pairs:
        for k in range(sides): bm.faces.new((a[k], a[(k + 1) % sides], b[(k + 1) % sides], b[k]))
    if not closed: bm.faces.new(rings[0]); bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    o = to_object(name, bm, mat)
    for p in o.data.polygons: p.use_smooth = True
    return o

def ring(name, centre, radius, thick, mat, axis=(0, 0, 1), seg=28, sides=6):
    q = Vector(axis).normalized().to_track_quat('Z', 'Y'); c = Vector(centre)
    return tube(name, [c + q @ Vector((radius * math.cos(a), radius * math.sin(a), 0)) for a in (i / seg * math.tau for i in range(seg))], thick, mat, None, sides, False, True)

def join(name, parts):
    parts = [p for p in parts if p]
    bpy.ops.object.select_all(action='DESELECT')
    for p in parts: p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    if len(parts) > 1: bpy.ops.object.join()
    parts[0].name = name
    return parts[0]

def lathe(name, profile, at, mats, seg=36):
    """A profile of (radius, height) points turned about the upright axis through `at`; `mats` names each band's material."""
    bm = bmesh.new(); names = list(dict.fromkeys(mats))
    rings = [[bm.verts.new((at[0] + r * math.cos(a), at[1] + r * math.sin(a), z)) for a in (i / seg * math.tau for i in range(seg))] for r, z in profile]
    for k, (a, b) in enumerate(zip(rings, rings[1:])):
        for i in range(seg): bm.faces.new((a[i], a[(i + 1) % seg], b[(i + 1) % seg], b[i])).material_index = names.index(mats[k])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    o = to_object(name, bm, names)
    for p in o.data.polygons: p.use_smooth = True
    o.data.set_sharp_from_angle(angle=0.7)
    return o

def drape(sheet, pinned, bodies, frames, target):
    """Let a sheet of cloth fall under its own weight onto `bodies`, held by its `pinned` points, and keep where it comes to rest."""
    scene = bpy.context.scene
    group = sheet.vertex_groups.new(name='pin'); group.add(pinned, 1.0, 'REPLACE')
    for o in bodies:
        if 'collide' not in o.modifiers: o.modifiers.new('collide', 'COLLISION')
        o.collision.thickness_outer = 0.006; o.collision.cloth_friction = 12
    cloth = sheet.modifiers.new('cloth', 'CLOTH'); c = cloth.settings
    c.quality = 10; c.mass = 0.25; c.tension_stiffness = 14; c.compression_stiffness = 14; c.shear_stiffness = 4; c.bending_stiffness = 0.25
    c.air_damping = 3; c.vertex_group_mass = 'pin'
    cloth.collision_settings.use_collision = True; cloth.collision_settings.distance_min = 0.006; cloth.collision_settings.use_self_collision = False
    cloth.point_cache.frame_start = 1; cloth.point_cache.frame_end = frames
    scene.frame_start = 1; scene.frame_end = frames
    for f in range(1, frames + 1): scene.frame_set(f)
    mats = [m.name for m in sheet.data.materials]
    bake(sheet, mats)
    for o in bodies:
        if 'collide' in o.modifiers: o.modifiers.remove(o.modifiers['collide'])
    d = sheet.modifiers.new('thin', 'DECIMATE'); d.ratio = min(1.0, target / max(1, tris(sheet)))
    bake(sheet, mats)
    for p in sheet.data.polygons: p.use_smooth = True
    scene.frame_set(1)
    return sheet

def cap_on(shape, name, toward, angle, mat, seg=18, rings=3):
    """A cap of the unit sphere, then carried onto a flattened, turned one by `shape`: a painted eye's layers."""
    o = cap(name, (0, 0, 0), 1.0, toward, angle, mat, seg, rings); o.data.transform(shape)
    return o

def surface(o):
    bpy.context.view_layer.update()
    return BVHTree.FromObject(o, bpy.context.evaluated_depsgraph_get())

def onto(bvh, x, z, lift=0.0, front=True):
    """The point of a skin straight in front of (or behind) (x, z), stood off it by `lift`."""
    hit, normal, _, _ = bvh.ray_cast(Vector((x, 1.0 if front else -1.0, z)), Vector((0, -1.0 if front else 1.0, 0)))
    return (hit + normal * lift, normal) if hit else (None, None)

def plate(name, outline, bvh, mat, lift=0.0055, thick=0.008, front=True):
    """An armour plate: an outline drawn in the front view, laid on the skin, given thickness and a soft edge."""
    bm = bmesh.new()
    face = bm.faces.new([bm.verts.new((x, 0, z)) for x, z in outline])
    bmesh.ops.poke(bm, faces=[face])
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=2, use_grid_fill=True)
    for v in bm.verts:
        p, _ = onto(bvh, v.co.x, v.co.z, lift, front)
        if p: v.co = p
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    if sum((f.normal.y for f in bm.faces)) * (1 if front else -1) < 0: bmesh.ops.reverse_faces(bm, faces=bm.faces)
    o = to_object(name, bm, mat)
    s = o.modifiers.new('thick', 'SOLIDIFY'); s.thickness = thick; s.offset = -1; s.use_rim_only = True
    b = o.modifiers.new('edge', 'BEVEL'); b.width = 0.0022; b.segments = 1; b.limit_method = 'ANGLE'; b.angle_limit = 0.9
    bake(o)
    o.data.set_sharp_from_angle(angle=0.7)
    return o

def strip(name, path, width, bvh, mat, lift=0.0060, front=True):
    """A lit strip: a line drawn in the front view, laid on the armour as a narrow raised band."""
    pts = []
    for a, b in zip(path, path[1:]):
        steps = max(1, int(math.hypot(b[0] - a[0], b[1] - a[1]) / 0.012))
        pts += [(a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps) for k in range(steps)]
    pts.append(path[-1])
    bm = bmesh.new(); rows = []
    for i, (x, z) in enumerate(pts):
        ax, az = pts[max(0, i - 1)]; bx, bz = pts[min(len(pts) - 1, i + 1)]
        dx, dz = bx - ax, bz - az; n = math.hypot(dx, dz) or 1
        row = []
        for s in (-1, 1):
            p, _ = onto(bvh, x - dz / n * width / 2 * s, z + dx / n * width / 2 * s, lift, front)
            row.append(bm.verts.new(p if p else (x, 0, z)))
        rows.append(row)
    for a, b in zip(rows, rows[1:]): bm.faces.new((a[0], a[1], b[1], b[0]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces); bm.normal_update()
    if sum((f.normal.y for f in bm.faces)) * (1 if front else -1) < 0: bmesh.ops.reverse_faces(bm, faces=bm.faces)
    o = to_object(name, bm, mat)
    s = o.modifiers.new('thick', 'SOLIDIFY'); s.thickness = 0.003; s.offset = -1; s.use_rim_only = True
    return bake(o)

mirror = lambda outline: [(-x, z) for x, z in reversed(outline)]

# ---- measurements (metres, from the hips) ---------------------------------------------------
COLLAR, HEAD = 0.49, 0.742                # the collar's ring, and the middle of the head: a short, thick neck between them
SHOULDER = Vector((0.192, 0.0, 0.372)); ELBOW_DOWN = 0.235; WRIST_DOWN = 0.225
HIP = Vector((0.095, 0.0, -0.02)); KNEE_DOWN = 0.31; ANKLE_DOWN = 0.31
PARTS = {}                                # name -> (object, joint in the standing pose)
look()

# ---- head and neck -------------------------------------------------------------------------------------------
# From the reference art, face on: a broad, rounded head, half again as wide as it is tall. A soft bump at each
# top corner with a shallow saddle between them; a large eye in the front of each bump; cheeks that are the widest
# part, level with the mouth's corners; a full, rounded muzzle standing forward with the nostrils on it; a chin
# tucked under. What made the earlier heads a frog's was round eyeballs standing out of the skull and a flat jaw.
#
# The eyes are stylised, as the art's are: not balls, but broad shallow lenses set into the face and tilted up at
# their outer corners, each nearly filled by its iris (the owner, 8 December 2026: "The reference image's eyeballs
# are substantially more stylized").
EYE_RAD = Vector((0.0445, 0.020, 0.0405))            # half the eye's width, its depth, half its height
def eye_frame(side, grow=0.0):
    c = Vector((side * 0.093, 0.086, HEAD + 0.032))
    turn = Quaternion((0, 0, 1), math.radians(-16 * side)) @ Quaternion((0, 1, 0), math.radians(-6 * side))
    return c, Matrix.Translation(c) @ turn.to_matrix().to_4x4() @ Matrix.Diagonal((*(EYE_RAD * (1 + grow)), 1))
unit = lambda a, az: Vector((math.sin(a) * math.cos(az), math.cos(a), math.sin(a) * math.sin(az)))   # out of the eye is +Y
bm = bmesh.new()
ball(bm, (0, 0.0, HEAD + 0.006), (0.156, 0.122, 0.098))                 # the skull: broad
ball(bm, (0, 0.062, HEAD - 0.030), (0.139, 0.116, 0.074))               # the whole lower face, one full form, forward of the skull
for side in (-1, 1): ball(bm, (side * 0.094, 0.040, HEAD + 0.056), (0.058, 0.058, 0.042))   # a low swell over each eye
limb(bm, (0, -0.012, HEAD - 0.06), (0, -0.02, COLLAR - 0.07), 0.084, 0.096)   # the neck: short and thick
sockets = bmesh.new()
for side in (-1, 1): bmesh.ops.create_uvsphere(sockets, u_segments=24, v_segments=14, radius=1.0, matrix=eye_frame(side, 0.045)[1])
head_skin = organic('head-skin', bm, 'skin', 0.005, 34, 3400, to_object('sockets', sockets, 'skin'))
skin_bvh = surface(head_skin)
head_parts = [head_skin]

for side in (-1, 1):
    c, frame = eye_frame(side)
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=10, radius=1.0, matrix=frame)
    lens = to_object(f'eye{side}', bm, 'eyewhite')
    for q in lens.data.polygons: q.use_smooth = True
    layer = lambda name, angle, mat, lift, toward=(0, 1, 0), seg=20, rings=3: cap_on(eye_frame(side, lift)[1], f'{name}{side}', toward, math.radians(angle), mat, seg, rings)
    head_parts += [lens, layer('irisrim', 58, 'eyedeep', 0.010), layer('iris', 53, 'eye', 0.018), layer('irisring', 43, 'eyelight', 0.026), layer('irisinner', 38, 'eye', 0.034)]
    # Rays in the iris, from the pupil out.
    rays = bmesh.new()
    for k in range(20):
        az = k / 20 * math.tau + 0.11; w = math.radians(3.6 if k % 2 else 2.2); a0, a1 = math.radians(25), math.radians(47 if k % 2 else 41)
        rays.faces.new([rays.verts.new(unit(a0, az - w * 0.5)), rays.verts.new(unit(a1, az - w)), rays.verts.new(unit(a1, az + w)), rays.verts.new(unit(a0, az + w * 0.5))])
    spokes = to_object(f'rays{side}', rays, 'eyelight'); spokes.data.transform(eye_frame(side, 0.040)[1]); head_parts.append(spokes)
    head_parts += [layer('pupil', 23, 'dark', 0.046, (0, 1, 0), 16, 3),
        # The light in the eye sits up and to the same side in both, as one lamp would put it; a smaller one answers it below.
        layer('catch', 11, 'catchlight', 0.054, (0.42, 1, 0.46), 12, 2), layer('catchsmall', 5, 'catchlight', 0.054, (-0.30, 1, -0.34), 8, 2)]
    # The lids' edges, found where the skin stops covering the eye: a heavy dark line above, a fine one below.
    def lid(first, last, count):
        out = []
        for k in range(count):
            beta = math.radians(first + (last - first) * k / (count - 1)); edge = math.radians(88)
            for step in range(46):
                alpha = math.radians(20 + step * 1.5); q = eye_frame(side, 0.03)[1] @ unit(alpha, beta); n = (q - c).normalized()
                hit, _, _, dist = skin_bvh.ray_cast(q + n * 0.05, -n)
                if hit and dist < 0.0488: edge = alpha; break
            out.append([beta, edge])
        for _ in range(4):
            out = [[b, (out[max(0, i - 1)][1] + e * 2 + out[min(len(out) - 1, i + 1)][1]) / 4] for i, (b, e) in enumerate(out)]
        line = []
        for beta, edge in out:
            q = eye_frame(side, 0.05)[1] @ unit(edge, beta); line.append((q, (q - c).normalized()))
        return line
    upper, lower = lid(10, 170, 19), lid(205, 335, 11)
    head_parts.append(tube(f'lash{side}', [q for q, _ in upper], lambda t: 0.0009 + 0.0024 * math.sin(math.pi * t) ** 0.6, 'dark', [n for _, n in upper], 5))
    head_parts.append(tube(f'lowerlid{side}', [q for q, _ in lower], 0.0009, 'mouth', [n for _, n in lower], 4))

# The mouth: a long, shallow curve under the muzzle, reaching up into the cheeks at its ends. Friendly, not a grin.
smile, smile_n = [], []
for i in range(25):
    t = i / 12 - 1
    q, n = onto(skin_bvh, 0.102 * t, HEAD - 0.064 + 0.036 * abs(t) ** 2.4, -0.0006)
    if q: smile.append(q); smile_n.append(n)
head_parts.append(tube('smile', smile, 0.0021, 'mouth', smile_n, 5))
for side in (-1, 1):
    q, n = onto(skin_bvh, side * 0.018, HEAD - 0.012, -0.0016)
    bm = bmesh.new(); ball(bm, q, (0.0062, 0.0042, 0.0036), None, 8, 6); head_parts.append(to_object(f'nostril{side}', bm, 'mouth'))
head = join('gecko-head', head_parts)
PARTS['head'] = (head, Vector((0, -0.02, COLLAR - 0.03)))

# ---- chest and hips: a smooth shell, then plates laid on it --------------------------------------
bm = bmesh.new()
ball(bm, (0, 0.0, 0.30), (0.198, 0.132, 0.165))      # chest
ball(bm, (0, 0.004, 0.13), (0.160, 0.120, 0.14))     # belly
ball(bm, (0, 0.0, 0.0), (0.180, 0.132, 0.085))       # hips
ball(bm, (0, -0.008, 0.402), (0.178, 0.128, 0.070))  # the yoke the collar stands on
shell = organic('shell', bm, 'under', 0.008, 8, 900)
shell_bvh = surface(shell)
body_parts = [shell]
R3 = math.sqrt(3) / 2
hexagon = lambda cx, cz, r: [(cx + r * math.sin(k * math.tau / 6), cz + r * math.cos(k * math.tau / 6)) for k in range(6)]
# The plates, in the front view (x across, z up). Right-hand ones are mirrored to the left.
centre_plates = [
    [(-0.036, 0.292), (0.036, 0.292), (0.030, 0.222), (-0.030, 0.222)],                       # sternum
    [(-0.058, 0.206), (0.058, 0.206), (0.082, 0.130), (0.048, 0.062), (-0.048, 0.062), (-0.082, 0.130)],   # belly
    [(-0.07, 0.046), (0.07, 0.046), (0.05, -0.03), (-0.05, -0.03)],                           # belt
]
side_plates = [
    [(0.072, 0.418), (0.168, 0.430), (0.190, 0.335), (0.118, 0.292), (0.072, 0.335)],          # breast
    [(0.048, 0.282), (0.112, 0.272), (0.186, 0.315), (0.180, 0.215), (0.098, 0.172), (0.046, 0.214)],   # ribs
    [(0.096, 0.154), (0.172, 0.196), (0.166, 0.100), (0.100, 0.052), (0.066, 0.064), (0.094, 0.128)],   # flank
    [(0.084, 0.040), (0.158, 0.082), (0.170, 0.0), (0.066, -0.03)],                            # hip
]
for i, outline in enumerate(centre_plates): body_parts.append(plate(f'plate{i}', outline, shell_bvh, 'suit'))
for i, outline in enumerate(side_plates):
    body_parts += [plate(f'plateR{i}', outline, shell_bvh, 'suit'), plate(f'plateL{i}', mirror(outline), shell_bvh, 'suit')]
# The back: three broad plates, so the cape lifting never shows bare shell.
for i, outline in enumerate([[(-0.15, 0.45), (0.15, 0.45), (0.17, 0.30), (-0.17, 0.30)], [(-0.165, 0.285), (0.165, 0.285), (0.14, 0.13), (-0.14, 0.13)], [(-0.135, 0.115), (0.135, 0.115), (0.15, -0.02), (-0.15, -0.02)]]):
    body_parts.append(plate(f'back{i}', outline, shell_bvh, 'suit', 0.0055, 0.008, False))
# The chest core: a gold hexagonal bezel, the amber hexagon in it, and a hotter one at its heart.
body_parts += [plate('bezel', hexagon(0, 0.352, 0.064), shell_bvh, 'seam', 0.0075, 0.009), plate('corering', hexagon(0, 0.352, 0.052), shell_bvh, 'corehot', 0.0095, 0.004), plate('coreglow', hexagon(0, 0.352, 0.042), shell_bvh, 'core', 0.0105, 0.003)]
# The honeycomb in its heart: seven small bright cells.
for k in range(7):
    a = k * math.tau / 6
    body_parts.append(plate(f'cell{k}', hexagon(0.0215 * math.sin(a) * (k > 0), 0.352 + 0.0215 * math.cos(a) * (k > 0), 0.0098), shell_bvh, 'corehot', 0.0122, 0.002))
# Lit strips: amber along the plates' edges, with short cyan ends, as the reference has them.
amber = [[(0.092, 0.452), (0.128, 0.458), (0.150, 0.440)], [(0.108, 0.392), (0.150, 0.402), (0.166, 0.372)], [(0.090, 0.262), (0.132, 0.262), (0.160, 0.286)], [(0.110, 0.140), (0.146, 0.162)], [(0.018, 0.275), (0.018, 0.245)]]
cyan = [[(0.166, 0.372), (0.170, 0.352)], [(0.160, 0.300), (0.168, 0.306)], [(0.062, 0.176), (0.074, 0.170)], [(0.150, 0.226), (0.160, 0.232)]]
for i, path in enumerate(amber):
    body_parts += [strip(f'amberR{i}', path, 0.0050, shell_bvh, 'core'), strip(f'amberL{i}', [(-x, z) for x, z in path], 0.0050, shell_bvh, 'core')]
for i, path in enumerate(cyan):
    body_parts += [strip(f'cyanR{i}', path, 0.0046, shell_bvh, 'halo'), strip(f'cyanL{i}', [(-x, z) for x, z in path], 0.0046, shell_bvh, 'halo')]
# The collar: a broad cream ring the neck rises through. Its top edge is the lit rim of his suit's force field,
# which keeps his own air round his head: the light rises off the rim and fades (the owner, 8 December 2026:
# "a glowing rim coming up from the collar rather than its own actual structure").
NECK_AT = (0, -0.015)
body_parts.append(lathe('collar', [(0.168, 0.414), (0.166, 0.436), (0.153, 0.490), (0.1475, 0.4975), (0.1395, 0.4965), (0.132, 0.468), (0.094, 0.452)], NECK_AT, ['suit', 'suit', 'suit', 'halo', 'under', 'under']))
body_parts.append(lathe('field', [(0.1435, 0.497), (0.1445, 0.53), (0.146, 0.60)], NECK_AT, ['field', 'field'], 36))
body_parts.append(ring('collarlip', (NECK_AT[0], NECK_AT[1], 0.418), 0.168, 0.0042, 'seam', (0, 0, 1), 36))
body_parts.append(ring('collarline', (NECK_AT[0], NECK_AT[1], 0.478), 0.1565, 0.0022, 'seam', (0, 0, 1), 36, 4))
# The cape's two gold rings, at the front of the shoulders.
for side in (-1, 1): body_parts.append(ring(f'pin{side}', (side * 0.150, 0.090, 0.404), 0.016, 0.0046, 'seam', (side * 0.5, 1, 0.3), 12, 5))
body = join('gecko-body', body_parts)
PARTS['body'] = (body, Vector((0, 0, 0)))

# ---- arms: each part hangs straight down from its joint -----------------------------------------
def armour_band(parts, name, z, radius, mat='seam', thick=0.0042):
    parts.append(ring(name, (0, 0, z), radius, thick, mat, (0, 0, 1), 14, 5))
for side, tag in ((1, 'R'), (-1, 'L')):
    bm = bmesh.new()
    ball(bm, (0, 0, 0.0), (0.068, 0.076, 0.064))                      # the shoulder's cap
    limb(bm, (0, 0, -0.03), (0, 0, -ELBOW_DOWN), 0.056, 0.047)
    upper = [organic(f'upper{tag}', bm, 'suit', 0.008, 6, 360)]
    armour_band(upper, f'upperband{tag}', -0.10, 0.0565, 'under', 0.0026); armour_band(upper, f'upperband2{tag}', -0.165, 0.0515, 'under', 0.0026); armour_band(upper, f'elbow{tag}', -ELBOW_DOWN + 0.012, 0.049, 'under', 0.007)
    upper.append(tube(f'upperlight{tag}', [(side * 0.0535, 0.0, -0.13), (side * 0.0515, 0.0, -0.18)], 0.0026, 'core', None, 4, False))
    PARTS[f'upperArm{tag}'] = (join(f'gecko-upper-arm-{tag}', upper), Vector((side * SHOULDER.x, SHOULDER.y, SHOULDER.z)))
    bm = bmesh.new()
    limb(bm, (0, 0, 0), (0, 0, -WRIST_DOWN), 0.047, 0.039)
    ball(bm, (0, 0, -WRIST_DOWN + 0.045), (0.047, 0.047, 0.05))       # the gauntlet's flare
    fore = [organic(f'fore{tag}', bm, 'suit', 0.007, 5, 300)]
    armour_band(fore, f'cuff{tag}', -WRIST_DOWN + 0.004, 0.041); armour_band(fore, f'foreline{tag}', -0.095, 0.0445, 'under', 0.0024)
    fore.append(tube(f'forelight{tag}', [(side * 0.0445, 0.0, -0.07), (side * 0.043, 0.0, -0.12)], 0.0024, 'halo', None, 4, False))
    PARTS[f'foreArm{tag}'] = (join(f'gecko-fore-arm-{tag}', fore), Vector((side * SHOULDER.x, SHOULDER.y, SHOULDER.z - ELBOW_DOWN)))
    # The hand: a gecko's, bare. A broad flat palm and three large, flat, gentle lobes, with a suction pad under
    # each and no nails (the owner, 8 December 2026: "Fingers are much flatter and larger, gentle lobes. No nails").
    bm = bmesh.new(); pads = []
    ball(bm, (0, 0.002, -0.048), (0.041, 0.0155, 0.045))
    for k in (-1, 0, 1):
        along = Vector((k * 0.46, 0.20, -1)).normalized(); root = Vector((k * 0.021, 0.003, -0.074)); turn = along.to_track_quat('Z', 'Y')
        ball(bm, root + along * 0.020, (0.0205, 0.0115, 0.028), turn, 14, 8)
        ball(bm, root + along * 0.050, (0.0245, 0.0108, 0.027), turn, 14, 8)
        pad = bmesh.new(); ball(pad, root + along * 0.052 + Vector((0, 0.0092, 0)), (0.0175, 0.0026, 0.0195), turn, 12, 4)
        pads.append(to_object(f'pad{tag}{k}', pad, 'pad'))
    for o in pads:
        for q in o.data.polygons: q.use_smooth = True
    PARTS[f'hand{tag}'] = (join(f'gecko-hand-{tag}', [organic(f'handskin{tag}', bm, 'skin', 0.0032, 5, 420)] + pads), Vector((side * SHOULDER.x, SHOULDER.y, SHOULDER.z - ELBOW_DOWN - WRIST_DOWN)))

# ---- legs -------------------------------------------------------------------------------------
for side, tag in ((1, 'R'), (-1, 'L')):
    bm = bmesh.new(); limb(bm, (0, 0, 0), (0, 0, -KNEE_DOWN), 0.078, 0.060)
    thigh = [organic(f'thigh{tag}', bm, 'suit', 0.009, 5, 260)]
    armour_band(thigh, f'thighband{tag}', -0.12, 0.0735, 'under', 0.0028); armour_band(thigh, f'thighband2{tag}', -0.235, 0.0655, 'under', 0.0028)
    thigh.append(tube(f'thighlight{tag}', [(side * 0.071, 0.0, -0.15), (side * 0.0665, 0.0, -0.22)], 0.0028, 'core', None, 4, False))
    PARTS[f'thigh{tag}'] = (join(f'gecko-thigh-{tag}', thigh), Vector((side * HIP.x, HIP.y, HIP.z)))
    bm = bmesh.new(); limb(bm, (0, 0, 0), (0, 0, -ANKLE_DOWN), 0.060, 0.046)
    ball(bm, (0, 0.03, -0.02), (0.05, 0.04, 0.055))                   # the knee's cap
    shin = [organic(f'shin{tag}', bm, 'suit', 0.008, 5, 280)]
    armour_band(shin, f'ankle{tag}', -ANKLE_DOWN + 0.02, 0.049, 'under', 0.006); armour_band(shin, f'shinline{tag}', -0.15, 0.0545, 'under', 0.0026)
    shin.append(tube(f'shinlight{tag}', [(side * 0.0555, 0.0, -0.18), (side * 0.0515, 0.0, -0.25)], 0.0026, 'halo', None, 4, False))
    PARTS[f'shin{tag}'] = (join(f'gecko-shin-{tag}', shin), Vector((side * HIP.x, HIP.y, HIP.z - KNEE_DOWN)))
    # The boot: a space boot, not a foot (the owner, 8 December 2026: "high-tech space boots with little glowing
    # accents"). A rounded shell with a toe cap and a heel on a dark sole, a line of light round the sole's edge,
    # an amber chevron over the instep and a small light at the heel.
    bm = bmesh.new()
    ball(bm, (0, 0.030, -0.042), (0.060, 0.092, 0.044))
    ball(bm, (0, 0.094, -0.050), (0.056, 0.050, 0.036))
    ball(bm, (0, -0.030, -0.040), (0.050, 0.040, 0.046))
    limb(bm, (0, 0, 0.012), (0, 0, -0.03), 0.053, 0.056)
    shell_ = organic(f'boot{tag}', bm, 'suit', 0.007, 4, 340); boot_bvh = surface(shell_)
    bm = bmesh.new(); ball(bm, (0, 0.034, -0.083), (0.0635, 0.105, 0.0165), None, 20, 8)
    sole = to_object(f'sole{tag}', bm, 'under')
    for q in sole.data.polygons: q.use_smooth = True
    boot = [shell_, sole, tube(f'solelight{tag}', [(0.0625 * math.cos(a), 0.034 + 0.1035 * math.sin(a), -0.0765) for a in (i / 24 * math.tau for i in range(24))], 0.0030, 'halo', None, 5, False, True)]
    chevron = []
    for x, y in ((-0.030, 0.062), (-0.015, 0.080), (0.0, 0.092), (0.015, 0.080), (0.030, 0.062)):
        hit, normal, _, _ = boot_bvh.ray_cast(Vector((x, y, 0.3)), Vector((0, 0, -1)))
        if hit: chevron.append(hit + normal * 0.0008)
    if len(chevron) > 1: boot.append(tube(f'chevron{tag}', chevron, 0.0028, 'core', None, 5, False))
    bm = bmesh.new(); ball(bm, (0, -0.069, -0.040), (0.008, 0.005, 0.014), None, 8, 6); boot.append(to_object(f'heellight{tag}', bm, 'core'))
    armour_band(boot, f'bootcuff{tag}', 0.004, 0.0555, 'seam', 0.0036)
    PARTS[f'foot{tag}'] = (join(f'gecko-foot-{tag}', boot), Vector((side * HIP.x, HIP.y, HIP.z - KNEE_DOWN - ANKLE_DOWN)))
FLOOR = HIP.z - KNEE_DOWN - ANKLE_DOWN - 0.0995

# ---- the tail: a gecko's, thick at the root, in five parts so it can swish ---------------------------------
TAIL = [Vector(q) for q in ((0, -0.080, -0.035), (0, -0.138, -0.180), (0, -0.160, -0.330), (0, -0.182, -0.470), (0, -0.232, -0.590), (0, -0.335, -0.668))]
TAIL_R = (0.064, 0.056, 0.046, 0.034, 0.022, 0.008)
for i in range(5):
    bm = bmesh.new(); limb(bm, (0, 0, 0), (0, 0, -(TAIL[i + 1] - TAIL[i]).length), TAIL_R[i], TAIL_R[i + 1], 14)
    PARTS[f'tail{i + 1}'] = (organic(f'gecko-tail-{i + 1}', bm, 'skin', 0.006 if i < 3 else 0.004, 4, 200 - i * 22), TAIL[i])

# Every part built so far is set at its joint, as he stands.
for name, (o, joint) in PARTS.items():
    if name in ('head', 'body'): o.data.transform(Matrix.Translation(-joint))
    o.matrix_world = Matrix.Translation(joint)
def aim(part, at, toward, roll_hint=(0, 1, 0)):
    """Stand a part at `at` with its length (its own -Z) along `toward`, its front (+Y) as near `roll_hint` as it can be."""
    down = Vector(toward).normalized(); front = Vector(roll_hint)
    front = (front - down * front.dot(down)).normalized()
    side = front.cross(-down).normalized()
    m = Matrix((side, front, -down)).transposed().to_4x4(); m.translation = Vector(at)
    PARTS[part][0].matrix_world = m
    return Vector(at)
def set_tail(points):
    for i in range(5): aim(f'tail{i + 1}', points[i], points[i + 1] - points[i], (0, 0, 1))
set_tail(TAIL)

# ---- the cape: cloth, let fall over his shoulders, arms and tail; long on foot, short in a seat ---------------
def build_cape(name, hem, wrap, target, nu=76, nv=46):
    """A sheet hung round the collar's foot from pin to pin and dropped: the folds are where the cloth came to rest."""
    bm = bmesh.new(); rows = []
    ease = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(min(1.0, max(0.0, (x - a) / (b - a))))
    reach = (0.432 - hem) / 0.9
    for j in range(nv + 1):
        v = j / nv; row = []
        for i in range(nu + 1):
            u = i / nu * 2 - 1; th = u * math.radians(wrap)
            over = ease(v, 0.0, 0.16)                                   # out over the shoulders first, then down
            rx = 0.166 + 0.128 * over + 0.30 * reach * v
            ry = (0.150 + 0.045 * over + 0.36 * reach * v) if math.cos(th) > 0 else (0.150 + 0.070 * over + 0.16 * reach * v)
            z = 0.438 + 0.016 * math.sin(math.pi * min(1.0, v / 0.16)) - 0.030 * over + (hem - 0.408) * ease(v, 0.12, 1.0)
            ripple = 1 + 0.05 * math.sin(th * 9.0 + 0.4) * v                # a little unevenness for the folds to start from
            row.append(bm.verts.new((math.sin(th) * rx * ripple + NECK_AT[0], -math.cos(th) * ry * ripple + NECK_AT[1], z)))
        rows.append(row)
    for a, b in zip(rows, rows[1:]):
        for i in range(nu): bm.faces.new((a[i], a[i + 1], b[i + 1], b[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    o = to_object(name, bm, 'cape')
    for q in o.data.polygons: q.use_smooth = True
    bodies = [PARTS[n][0] for n in PARTS if n not in ('head', 'cape', 'capeShort') and not n.startswith('hand') and not n.startswith('foot')]
    return drape(o, list(range((int(nv * 0.15) + 1) * (nu + 1))), bodies, 46, target)
CAPE_AT = Vector((0, -0.05, 0.44))
for name, hem, wrap, target in (('cape', -0.215, 146, 1700), ('capeShort', 0.02, 116, 900)):
    o = build_cape('gecko-' + ('cape' if name == 'cape' else 'cape-short'), hem, wrap, target, 76 if name == 'cape' else 60, 34 if name == 'cape' else 22)
    o.data.transform(Matrix.Translation(-CAPE_AT)); o.matrix_world = Matrix.Translation(CAPE_AT)
    PARTS[name] = (o, CAPE_AT)
total = sum(tris(o) for n, (o, _) in PARTS.items() if n != 'capeShort')
print('GECKO parts: ' + ', '.join(f'{n} {tris(o)}' for n, (o, _) in PARTS.items()))
print(f'GECKO: {total} triangles standing (long cape), {total - tris(PARTS["cape"][0]) + tris(PARTS["capeShort"][0])} seated (short cape), images {len(bpy.data.images)}')

# ---- export: the standing pose, every part at its joint ----------------------------------------
bpy.ops.object.select_all(action='DESELECT')
for o, _ in PARTS.values(): o.select_set(True)
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, 'gecko.glb'), export_format='GLB', use_selection=True, export_materials='EXPORT',
    export_image_format='NONE', export_texcoords=False, export_normals=True, export_apply=True, export_yup=True, export_cameras=False, export_lights=False)

# ---- poses, for the renders -----------------------------------------------------------------------
def two_bone(root, target, l1, l2, bend):
    """Where the middle joint goes for a two-part limb from `root` to `target`, bending toward `bend`."""
    root, target = Vector(root), Vector(target); d = target - root; dist = min(d.length, (l1 + l2) * 0.999)
    a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist); h = math.sqrt(max(0.0, l1 * l1 - a * a))
    along = d.normalized(); out = Vector(bend); out = (out - along * out.dot(along)).normalized()
    return root + along * a + out * h

WHEEL, RAKE, RIM = Vector((0, 0.42, 0.30)), 0.42, 0.17     # the Omega's wheel from the seat, its lean, its radius
def pose(kind):
    seated = kind == 'seat'
    # Seated, the tail lies round to his right along the seat; on foot it hangs behind him.
    set_tail([Vector(q) for q in ((0, -0.085, 0.0), (0.105, -0.125, -0.035), (0.235, -0.085, -0.055), (0.305, 0.060, -0.062), (0.290, 0.235, -0.064), (0.235, 0.370, -0.066))] if seated else TAIL)
    PARTS['cape'][0].hide_render = seated; PARTS['capeShort'][0].hide_render = not seated
    for side, tag in ((1, 'R'), (-1, 'L')):
        sh = Vector((side * SHOULDER.x, SHOULDER.y, SHOULDER.z)); hip = Vector((side * HIP.x, HIP.y, HIP.z))
        if seated:
            up = Vector((0, math.sin(RAKE), math.cos(RAKE)))
            grip = WHEEL + Vector((side * RIM * math.cos(0.42), 0, 0)) + up * RIM * math.sin(0.42)
            wrist = grip + Vector((side * 0.012, -0.075, 0.045))
            elbow = two_bone(sh, wrist, ELBOW_DOWN, WRIST_DOWN, (side * 0.75, -0.2, -1))
            aim(f'upperArm{tag}', sh, elbow - sh, (0, 1, 0.3)); aim(f'foreArm{tag}', elbow, wrist - elbow, (0, 0.2, -1))
            aim(f'hand{tag}', wrist, (grip - wrist) + Vector((0, 0.05, 0.0)), (0, 0.25, -1))
            knee = hip + Vector((side * 0.035, KNEE_DOWN * 0.985, 0.045)); ankle = knee + Vector((0, ANKLE_DOWN * 0.42, -ANKLE_DOWN * 0.905))
            aim(f'thigh{tag}', hip, knee - hip, (0, 0.1, 1)); aim(f'shin{tag}', knee, ankle - knee, (0, 1, 0.3)); aim(f'foot{tag}', ankle, (0, 0.25, -1), (0, 1, 0.3))
        else:
            elbow = sh + Vector((side * 0.045, -0.012, -ELBOW_DOWN)).normalized() * ELBOW_DOWN
            wrist = elbow + Vector((side * 0.02, 0.06, -WRIST_DOWN)).normalized() * WRIST_DOWN
            aim(f'upperArm{tag}', sh, elbow - sh); aim(f'foreArm{tag}', elbow, wrist - elbow); aim(f'hand{tag}', wrist, (side * 0.02, 0.03, -1), (side * -0.9, 0.45, 0))
            knee = hip + Vector((side * 0.012, 0.012, -KNEE_DOWN)).normalized() * KNEE_DOWN; ankle = knee + Vector((0, -0.012, -ANKLE_DOWN)).normalized() * ANKLE_DOWN
            aim(f'thigh{tag}', hip, knee - hip); aim(f'shin{tag}', knee, ankle - knee); aim(f'foot{tag}', ankle, (0, 0, -1), (side * 0.16, 1, 0))
pose(POSE)
# The posed parts as a Blender file, for a vehicle's own preview to seat him in (--blend <file>).
if arg('--blend'): bpy.ops.wm.save_as_mainfile(filepath=arg('--blend'), copy=True, check_existing=False)

if RENDER:
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.render.resolution_x, scene.render.resolution_y = 1100, 1100
    scene.cycles.samples = int(arg('--samples', '140')); scene.cycles.use_denoising = True
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences; prefs.compute_device_type = 'METAL'; prefs.get_devices()
        for d in prefs.devices: d.use = True
        scene.cycles.device = 'GPU'
    except Exception as e: print('GECKO: rendering on the processor:', e)
    scene.view_settings.view_transform = 'AgX'
    try: scene.view_settings.look = 'AgX - Punchy'
    except Exception: pass
    world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True
    nt = world.node_tree; sky = nt.nodes['Background']; sky.inputs['Color'].default_value = (*linear('#f4dccb'), 1); sky.inputs['Strength'].default_value = 0.5
    seen = nt.nodes.new('ShaderNodeBackground'); seen.inputs['Color'].default_value = (*linear('#f7e6da'), 1); seen.inputs['Strength'].default_value = 1.15
    path = nt.nodes.new('ShaderNodeLightPath'); both = nt.nodes.new('ShaderNodeMixShader'); out = [n for n in nt.nodes if n.type == 'OUTPUT_WORLD'][0]
    nt.links.new(path.outputs['Is Camera Ray'], both.inputs[0]); nt.links.new(sky.outputs[0], both.inputs[1]); nt.links.new(seen.outputs[0], both.inputs[2]); nt.links.new(both.outputs[0], out.inputs['Surface'])
    def lamp(name, kind, energy, at, size=3.0, colour=(1, 1, 1)):
        l = bpy.data.lights.new(name, kind); l.energy = energy; l.color = colour
        if kind == 'AREA': l.size = size
        o = bpy.data.objects.new(name, l); COLLECTION.objects.link(o); o.location = at
        o.rotation_euler = (Vector((0, 0, 0.45)) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
        return o
    lamp('key', 'AREA', 210, (1.5, 2.6, 2.3), 2.6, (1.0, 0.96, 0.91)); lamp('fill', 'AREA', 55, (-2.6, 1.8, 0.9), 3.8, (0.92, 0.95, 1.0)); lamp('rim', 'AREA', 120, (-1.3, -2.4, 2.1), 2.0, (1.0, 0.95, 0.9))
    if POSE == 'seat':
        # The wheel he holds, and a seat, so the pose can be judged.
        up = Vector((0, math.sin(RAKE), math.cos(RAKE))); axis = Vector((0, -math.cos(RAKE), math.sin(RAKE)))
        ring('wheelprop', WHEEL, RIM, 0.016, 'prop', axis, 32, 8)
        tube('columnprop', [WHEEL, WHEEL - axis * 0.3], 0.022, 'prop', None, 8, False)
    else:
        bm = bmesh.new(); bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=6, matrix=Matrix.Translation((0, 0, FLOOR)))
        floor = to_object('floor', bm, 'cape'); floor.data.materials.clear(); floor.data.materials.append(material('floor', '#f3e2d6', 0.95))
    cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); COLLECTION.objects.link(co); scene.camera = co
    SHOTS = arg('--shots', 'a,b,c,d,e').split(',')
    def shoot(name, at, look, lens=60):
        if name[0] not in SHOTS: return
        co.location = at; cam.lens = lens
        co.rotation_euler = (Vector(look) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(OUT, f'{POSE}-{name}.png'); bpy.ops.render.render(write_still=True)
    mid = (0.92 + FLOOR) / 2 if POSE == 'stand' else 0.35
    shoot('a-portrait', (0, 2.3, 0.63), (0, 0, 0.57), 85)                    # the reference art's framing
    shoot('b-face', (0.42, 1.25, HEAD + 0.09), (0, 0.05, HEAD - 0.005), 100)
    shoot('c-three', (1.9, 2.9, 0.75), (0, 0.05, mid), 62 if POSE == 'stand' else 85)
    shoot('d-side', (3.6, 0.1, mid + 0.1), (0, 0.1, mid), 62 if POSE == 'stand' else 85)
    shoot('e-back', (-1.7, -3.0, 0.8), (0, 0, mid), 62 if POSE == 'stand' else 85)
print('GECKO done')
