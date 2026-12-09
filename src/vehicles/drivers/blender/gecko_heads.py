# Head studies for the Space Gecko (issues 451, 459): many heads from one parametric builder, for the owner to steer by.
#
#   blender -b --python src/vehicles/drivers/blender/gecko_heads.py -- --out <dir> [--only a,b,c]
#
# The owner, 8 December 2026: "Look at actual gecko heads, real and cartoon. Your proportions aren't even close to
# being correct yet. He doesn't need a giant visible cartoon smile either." And: "create many variations for his
# head styling ... so I can steer you more effectively."
#
# What a gecko's head is: a wedge. Seen from above it is widest behind the eyes, at the hinge of the jaw, and
# narrows to a rounded snout; it is longer than it is wide and wider than it is tall. The eyes are large and sit on
# its sides, turned part way forward. The mouth is a fine line along the edge of the jaw from the snout back to
# under the eye, turning up a little at its end. The neck is narrower than the head.
#
# So each head here is lofted from two outlines, its plan and its profile, not piled up from balls. A study is a
# set of numbers (STUDIES below); the builder is the same for all of them and will become the game head's builder.
import bpy, os, sys, math
HERE = os.path.dirname(os.path.abspath(__file__))
_source = open(os.path.join(HERE, 'gecko_build.py')).read()
exec(_source[:_source.index('# ---- measurements')])      # the shared materials and builders
COLLAR, HEAD = 0.49, 0.742
look()
ONLY = arg('--only')
unit = lambda a, az: Vector((math.sin(a) * math.cos(az), math.cos(a), math.sin(a) * math.sin(az)))   # out of the eye is +Y
ease = lambda x: (lambda t: t * t * (3 - 2 * t))(min(1.0, max(0.0, x)))

BASE = dict(L=0.37, W=0.145, Ht=0.092, Hb=0.066, back=0.30, snout_w=0.45, snout_h=0.62, taper=1.0, box=2.3, droop=0.012,
            eye_t=0.52, eye_elev=28, eye_yaw=55, eye_tilt=6, eye_w=0.040, eye_h=0.035, pupil='round', iris=53, brow=0.0,
            mouth='line', neck=0.070)
STUDIES = [
    ('a', 'Leopard gecko', 'Nearest to the real animal: a clear wedge, eyes on the sides, slit pupils.', dict(pupil='slit', eye_yaw=62)),
    ('b', 'Day gecko', 'Sleek and long in the snout, smaller eyes with round pupils. The lizard the best-known cartoon geckos are drawn from.', dict(L=0.42, W=0.125, Ht=0.080, Hb=0.060, snout_w=0.40, taper=0.9, eye_w=0.034, eye_h=0.032, eye_yaw=60, neck=0.064)),
    ('c', 'Crested gecko', 'A sharper triangle with a ridge over each eye.', dict(W=0.150, snout_w=0.38, taper=1.25, brow=0.030, eye_w=0.042, eye_h=0.036, pupil='slit', eye_yaw=58)),
    ('d', 'Tokay', 'A big, blocky, powerful head with large eyes.', dict(W=0.160, Ht=0.102, Hb=0.076, snout_w=0.52, box=2.7, eye_w=0.044, eye_h=0.040, pupil='slit', neck=0.078)),
    ('e', 'True to the art', 'The reference painting taken literally: broad and short, big round eyes turned to the front.', dict(L=0.31, W=0.156, Ht=0.098, Hb=0.074, back=0.40, snout_w=0.72, snout_h=0.70, taper=1.4, box=2.4, eye_t=0.50, eye_elev=30, eye_yaw=22, eye_w=0.045, eye_h=0.041, brow=0.022, mouth='upturn', neck=0.080)),
    ('f', 'Art and day gecko', 'Half way between the painting and a real head: the painting\'s eyes on a gecko\'s wedge.', dict(L=0.35, W=0.148, Ht=0.094, Hb=0.068, snout_w=0.55, eye_t=0.50, eye_yaw=38, eye_w=0.044, eye_h=0.040, brow=0.016, neck=0.074)),
    ('g', 'Hero', 'Serious first, friendly second: narrower eyes under a firm brow, a longer jaw.', dict(L=0.39, Ht=0.090, Hb=0.066, snout_w=0.48, eye_yaw=45, eye_w=0.040, eye_h=0.029, eye_tilt=12, brow=0.030)),
    ('h', 'Young', 'Shorter snout, very large eyes. The friendliest and the least serious.', dict(L=0.32, W=0.150, Ht=0.100, Hb=0.070, back=0.38, snout_w=0.60, snout_h=0.68, eye_t=0.50, eye_yaw=35, eye_w=0.050, eye_h=0.048, neck=0.072)),
    ('i', 'Elder', 'Long in the snout with heavy lids: calm, old, wise.', dict(L=0.43, W=0.140, eye_yaw=55, eye_w=0.036, eye_h=0.027, brow=0.034, eye_tilt=3)),
    ('j', 'Anime', 'A gecko\'s wedge with the largest, roundest eyes it will carry.', dict(L=0.35, W=0.150, Ht=0.098, Hb=0.068, snout_w=0.50, eye_t=0.50, eye_yaw=38, eye_w=0.052, eye_h=0.050, iris=56)),
    ('k', 'Sleek', 'Smooth and minimal: a narrow head, almond eyes, no mouth line at all.', dict(L=0.40, W=0.132, Ht=0.082, Hb=0.058, snout_w=0.36, box=2.0, eye_yaw=50, eye_w=0.038, eye_h=0.029, eye_tilt=10, mouth='none', neck=0.064)),
    # Round two, 8 December 2026: the owner's two favourites were C (Crested gecko) and G (Hero). These sit between them.
    ('m', 'Crested hero', 'C and G in equal parts: the crested wedge, the hero\'s narrowed eyes, round pupils.', dict(L=0.38, W=0.148, snout_w=0.43, taper=1.15, brow=0.030, eye_yaw=50, eye_w=0.041, eye_h=0.032, eye_tilt=10, iris=56)),
    ('n', 'Crested hero, slit pupils', 'The same head with a gecko\'s upright pupils.', dict(L=0.38, W=0.148, snout_w=0.43, taper=1.15, brow=0.030, eye_yaw=50, eye_w=0.041, eye_h=0.032, eye_tilt=10, iris=56, pupil='slit')),
    ('o', 'Sharper', 'Leaning to the crested gecko: a harder triangle, a stronger crest, the sternest eyes.', dict(L=0.38, W=0.152, snout_w=0.38, taper=1.3, brow=0.036, eye_yaw=52, eye_w=0.040, eye_h=0.030, eye_tilt=12, iris=56)),
    ('p', 'Broader and calmer', 'Leaning to the hero: a wider jaw and a fuller snout, a lighter crest.', dict(L=0.39, W=0.156, snout_w=0.47, taper=1.1, brow=0.024, eye_yaw=46, eye_w=0.043, eye_h=0.034, eye_tilt=8, iris=56)),
    ('q', 'Friendlier', 'The equal blend with larger, rounder eyes turned further forward.', dict(L=0.37, W=0.148, snout_w=0.44, taper=1.15, brow=0.028, eye_yaw=44, eye_w=0.046, eye_h=0.038, eye_tilt=7, iris=56)),
    ('r', 'Long and noble', 'A longer head and snout with the crest carried further back.', dict(L=0.42, W=0.146, snout_w=0.42, taper=1.1, brow=0.032, eye_yaw=52, eye_w=0.040, eye_h=0.031, eye_tilt=10, iris=56)),
    ('l', 'Broad wedge', 'Very wide at the jaw, narrowing hard to the snout. The strongest silhouette from above.', dict(L=0.38, W=0.165, Ht=0.088, snout_w=0.34, taper=1.3, box=2.2, eye_yaw=50, eye_w=0.044, eye_h=0.038, pupil='slit', neck=0.076)),
]

def build(key, s):
    L, W = s['L'], s['W']; y0 = -0.36 * L + 0.02
    at_y = lambda t: y0 + L * t
    def outline(t):
        """Half the width, the height above and the depth below the head's line at `t` along it (0 the back, 1 the snout's tip)."""
        back = s['back']; cap = math.sqrt(max(0.0, 1 - ((back - t) / back) ** 2)) if t < back else 1.0
        e = ((t - back) / (1 - back)) ** s['taper'] if t > back else 0.0
        tip = math.sqrt(max(0.0, 1 - (max(0.0, t - 0.80) / 0.20) ** 2))
        return (W * cap * (1 + (s['snout_w'] - 1) * e) * tip, s['Ht'] * cap ** 0.8 * (1 + (s['snout_h'] - 1) * ease(e)) * tip ** 0.9,
                s['Hb'] * cap ** 0.9 * (1 + (s['snout_h'] * 0.9 - 1) * ease(e)) * tip, HEAD - s['droop'] * t * t)
    def on_section(t, angle):
        """The point of the head's skin at `t`, `angle` up from level on the right."""
        w, top, bottom, zc = outline(t); k = 2 / s['box']; c, sn = math.cos(angle), math.sin(angle)
        return Vector((w * abs(c) ** k * (1 if c >= 0 else -1), at_y(t), zc + (top if sn >= 0 else bottom) * abs(sn) ** k * (1 if sn >= 0 else -1)))
    bm = bmesh.new(); rings = []
    for i in range(22):
        t = 0.012 + 0.976 * i / 21
        rings.append([bm.verts.new(on_section(t, k / 28 * math.tau)) for k in range(28)])
    for a, b in zip(rings, rings[1:]):
        for k in range(28): bm.faces.new((a[k], a[(k + 1) % 28], b[(k + 1) % 28], b[k]))
    bm.faces.new(list(reversed(rings[0]))); bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    # Each eye: a broad shallow lens set into the side of the head, turned part way forward.
    depth = 0.019
    def leaves(origin, d):
        """Where a line from inside the head, along `d`, comes out of its skin."""
        q = origin
        for i in range(160):
            q = origin + d * (i * 0.003); t = (q.y - y0) / L
            if not 0.012 < t < 0.988: return q
            w, top, bottom, zc = outline(t); h = top if q.z >= zc else bottom
            if w < 1e-5 or (abs(q.x) / w) ** s['box'] + (abs(q.z - zc) / h) ** s['box'] >= 1: return q
        return q
    def eye_frame(side, grow=0.0):
        turn = Quaternion((0, 0, 1), math.radians(-s['eye_yaw'] * side)) @ Quaternion((1, 0, 0), math.radians(s['eye_elev'] * 0.45)) @ Quaternion((0, 1, 0), math.radians(-s['eye_tilt'] * side))
        w, top, bottom, zc = outline(s['eye_t'])
        # From a point inside the head, off its middle toward the eye's own side so two eyes turned to the front stand apart.
        spot = leaves(Vector((side * w * 0.42 * math.cos(math.radians(s['eye_yaw'])), at_y(s['eye_t']), zc + top * math.sin(math.radians(s['eye_elev'])) * 0.55)), turn @ Vector((0, 1, 0)))
        c = spot - (turn @ Vector((0, 1, 0))) * depth * 0.72
        return c, Matrix.Translation(c) @ turn.to_matrix().to_4x4() @ Matrix.Diagonal((s['eye_w'] * (1 + grow), depth * (1 + grow), s['eye_h'] * (1 + grow), 1)), turn
    for side in (-1, 1):
        c, _, turn = eye_frame(side)
        # Round the eye from ahead of its top, over it and down behind it: `back` is toward the tail, `up` is up.
        for back, up, size in ((-0.55, 0.92, 0.75), (0.0, 1.04, 0.95), (0.52, 0.96, 1.0), (0.92, 0.55, 1.0), (1.08, 0.0, 0.95), (0.90, -0.55, 0.8)):
            ball(bm, c + turn @ Vector((side * back * s['eye_w'], -0.010, up * s['eye_h'])), (0.019 * size, 0.024 * size, 0.019 * size), turn)
    for side in (-1, 1):
        if s['brow'] > 0:
            for along, size in ((0.05, 0.85), (-0.04, 1.0), (-0.15, 0.82), (-0.27, 0.55)):
                q = on_section(max(0.06, s['eye_t'] + along), math.radians(s['eye_elev'] + 30)); q.x *= side
                ball(bm, q - Vector((side * 0.012, 0, 0.008)), (s['brow'] * 0.95 * size, 0.062 * size, s['brow'] * size))
    limb(bm, (0, at_y(0.26), HEAD - 0.040), (0, -0.02, COLLAR - 0.07), s['neck'], s['neck'] * 1.22)
    sockets = bmesh.new()
    for side in (-1, 1): bmesh.ops.create_uvsphere(sockets, u_segments=24, v_segments=14, radius=1.0, matrix=eye_frame(side, 0.03)[1])
    skin = organic(f'skin-{key}', bm, 'skin', 0.005, 14, 3400, to_object('sockets', sockets, 'skin'))
    bvh = surface(skin); parts = [skin]
    for side in (-1, 1):
        c, frame, _ = eye_frame(side)
        lens = bmesh.new(); bmesh.ops.create_uvsphere(lens, u_segments=20, v_segments=10, radius=1.0, matrix=frame)
        lens = to_object(f'eye{side}', lens, 'eyewhite')
        for q in lens.data.polygons: q.use_smooth = True
        layer = lambda name, angle, mat, lift, toward=(0, 1, 0), seg=20, rings=3, squeeze=None: cap_on(eye_frame(side, lift)[1] @ (Matrix.Diagonal((*squeeze, 1)) if squeeze else Matrix.Identity(4)), f'{name}{side}', toward, math.radians(angle), mat, seg, rings)
        iris = s['iris']
        parts += [lens, layer('irisrim', iris + 5, 'eyedeep', 0.010), layer('iris', iris, 'eye', 0.018), layer('irisring', iris - 10, 'eyelight', 0.026), layer('irisinner', iris - 15, 'eye', 0.034)]
        rays = bmesh.new()
        for k in range(20):
            az = k / 20 * math.tau + 0.11; w = math.radians(3.6 if k % 2 else 2.2); a0, a1 = math.radians(25), math.radians(iris - (6 if k % 2 else 12))
            rays.faces.new([rays.verts.new(unit(a0, az - w * 0.5)), rays.verts.new(unit(a1, az - w)), rays.verts.new(unit(a1, az + w)), rays.verts.new(unit(a0, az + w * 0.5))])
        spokes = to_object(f'rays{side}', rays, 'eyelight'); spokes.data.transform(eye_frame(side, 0.040)[1]); parts.append(spokes)
        # A round pupil, or a gecko's upright slit.
        parts.append(layer('pupil', 23, 'dark', 0.046, (0, 1, 0), 16, 3) if s['pupil'] == 'round' else layer('pupil', 30, 'dark', 0.046, (0, 1, 0), 16, 3, (0.30, 1, 1.45)))
        parts += [layer('catch', 11, 'catchlight', 0.054, (0.42, 1, 0.46), 12, 2), layer('catchsmall', 5, 'catchlight', 0.054, (-0.30, 1, -0.34), 8, 2)]
        def lid(first, last, count):
            found = []
            for k in range(count):
                beta = math.radians(first + (last - first) * k / (count - 1)); edge = math.radians(88)
                for step in range(46):
                    alpha = math.radians(20 + step * 1.5); q = eye_frame(side, 0.03)[1] @ unit(alpha, beta); n = (q - c).normalized()
                    hit, _, _, dist = bvh.ray_cast(q + n * 0.05, -n)
                    if hit and dist < 0.0488: edge = alpha; break
                found.append([beta, edge])
            for _ in range(4): found = [[b, (found[max(0, i - 1)][1] + e * 2 + found[min(len(found) - 1, i + 1)][1]) / 4] for i, (b, e) in enumerate(found)]
            line = []
            for beta, edge in found:
                q = eye_frame(side, 0.05)[1] @ unit(edge, beta); line.append((q, (q - c).normalized()))
            return line
        upper = lid(10, 170, 19)
        parts.append(tube(f'lash{side}', [q for q, _ in upper], lambda t: 0.0008 + 0.0020 * math.sin(math.pi * t) ** 0.6, 'dark', [n for _, n in upper], 5))
    # The mouth: the edge of the jaw, from under one eye round the snout to under the other. A line, not a grin.
    if s['mouth'] != 'none':
        line, normals = [], []; start = max(0.30, s['eye_t'] - 0.10)
        for i in range(41):
            u = i / 20 - 1; t = start + (1 - start) * (1 - abs(u)) * 0.985; w, top, bottom, zc = outline(t)
            rise = (0.016 if s['mouth'] == 'upturn' else 0.007) * ease((abs(u) - 0.55) / 0.45)
            hit, normal, _, _ = bvh.find_nearest(Vector(((1 if u >= 0 else -1) * w * 1.02, at_y(t), zc - bottom * 0.20 + rise)))
            if hit: line.append(hit - normal * 0.0004); normals.append(normal)
        parts.append(tube('mouth', line, 0.0015, 'mouth', normals, 5))
    for side in (-1, 1):
        w, top, bottom, zc = outline(0.93)
        hit, normal, _, _ = bvh.find_nearest(Vector((side * w * 0.42, at_y(0.93), zc + top * 0.75)))
        if hit:
            nb = bmesh.new(); ball(nb, hit - normal * 0.0014, (0.0052, 0.0052, 0.0034), None, 8, 6); parts.append(to_object(f'nostril{side}', nb, 'mouth'))
    # The collar and its field, as on the whole figure.
    at = (0, -0.015)
    parts.append(lathe('collar', [(0.168, 0.414), (0.166, 0.436), (0.153, 0.490), (0.1475, 0.4975), (0.1395, 0.4965), (0.132, 0.468), (0.094, 0.452)], at, ['suit', 'suit', 'suit', 'halo', 'under', 'under']))
    parts.append(lathe('field', [(0.1435, 0.497), (0.1445, 0.53), (0.146, 0.60)], at, ['field', 'field'], 36))
    return join(f'head-{key}', parts)

scene = bpy.context.scene
scene.render.engine = 'CYCLES'; scene.render.resolution_x = scene.render.resolution_y = int(arg('--size', '620'))
scene.cycles.samples = int(arg('--samples', '56')); scene.cycles.use_denoising = True
try:
    prefs = bpy.context.preferences.addons['cycles'].preferences; prefs.compute_device_type = 'METAL'; prefs.get_devices()
    for d in prefs.devices: d.use = True
    scene.cycles.device = 'GPU'
except Exception as e: print('HEADS: rendering on the processor:', e)
scene.view_settings.view_transform = 'AgX'
try: scene.view_settings.look = 'AgX - Punchy'
except Exception: pass
world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True
nt = world.node_tree; sky = nt.nodes['Background']; sky.inputs['Color'].default_value = (*linear('#f4dccb'), 1); sky.inputs['Strength'].default_value = 0.5
seen = nt.nodes.new('ShaderNodeBackground'); seen.inputs['Color'].default_value = (*linear('#f7e6da'), 1); seen.inputs['Strength'].default_value = 1.15
path = nt.nodes.new('ShaderNodeLightPath'); both = nt.nodes.new('ShaderNodeMixShader'); out = [n for n in nt.nodes if n.type == 'OUTPUT_WORLD'][0]
nt.links.new(path.outputs['Is Camera Ray'], both.inputs[0]); nt.links.new(sky.outputs[0], both.inputs[1]); nt.links.new(seen.outputs[0], both.inputs[2]); nt.links.new(both.outputs[0], out.inputs['Surface'])
def lamp(name, energy, at, size, colour=(1, 1, 1)):
    l = bpy.data.lights.new(name, 'AREA'); l.energy = energy; l.color = colour; l.size = size
    o = bpy.data.objects.new(name, l); COLLECTION.objects.link(o); o.location = at
    o.rotation_euler = (Vector((0, 0, HEAD)) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
lamp('key', 210, (1.5, 2.6, 2.3), 2.6, (1.0, 0.96, 0.91)); lamp('fill', 55, (-2.6, 1.8, 0.9), 3.8, (0.92, 0.95, 1.0)); lamp('rim', 120, (-1.3, -2.4, 2.1), 2.0, (1.0, 0.95, 0.9))
cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); COLLECTION.objects.link(co); scene.camera = co
KEEP = {o.name for o in bpy.data.objects}
VIEWS = (('front', (0, 2.6, HEAD + 0.02)), ('three', (1.75, 1.95, HEAD + 0.14)), ('side', (2.6, 0.07, HEAD + 0.01)), ('top', (0, 0.35, HEAD + 2.6)),
         # From behind the eye, where its back would show if the brow did not cover it.
         ('rear', (2.0, -1.7, HEAD + 0.10)), ('rearhigh', (1.3, -1.5, HEAD + 1.3)), ('low', (1.9, 1.3, HEAD - 0.75)))
for key, name, note, change in STUDIES:
    if ONLY and key not in ONLY.split(','): continue
    s = dict(BASE); s.update(change)
    head = build(key, s)
    aim_at = Vector((0, 0.07 * s['L'] / 0.4, HEAD - 0.05))
    for view, at in VIEWS:
        co.location = at; cam.lens = 170
        co.rotation_euler = (aim_at - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(OUT, f'head-{key}-{view}.png'); bpy.ops.render.render(write_still=True)
    print(f'HEADS {key} {name}: {tris(head)} triangles, {2 * s["W"] / s["L"]:.2f} wide to long')
    for o in list(bpy.data.objects):
        if o.name not in KEEP: bpy.data.objects.remove(o, do_unlink=True)
print('HEADS done')
