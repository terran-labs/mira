# The Cyber's body, built in Blender as closed solids and exported with no textures (issue 450).
#
#   blender -b --python src/vehicles/cyber/blender/cyber_build.py -- --out <dir> [--render] [--config standard]
#
# The owner, 8 December 2026, after driving the first meshes: the body faced backwards, its surfaces were inside
# out and stacked on each other, the roof and screen leaked, and it wore bull bars and lamps the truck does not
# have. Those meshes were a downloaded model cut about, and an audit found every part of them to be loose
# triangles. So this builds the truck from its measurements, and nothing is exported until an audit passes:
# every solid closed, no edge shared by more than two faces, every surface facing out, the nose at the front.
#
# Measurements (Tesla's owner's manual and site): 5,683 mm long, 2,032 mm wide without mirrors and 2,413 mm with
# them out, 1,791 mm high, 3,635 mm wheelbase, 1,772 mm track.
#
# Frame in Blender: +X right, +Y forward, +Z up, metres, the ground at z = 0. The exporter turns that into the
# game's (+X right, +Y up, -Z forward) with no rotation left on any node: the nose is at -Z in the file itself.
#
# Material slots are names the game maps to its own procedural shading (CyberSkin.ts mapGlbMaterial).
import bpy, bmesh, math, sys, os
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default
OUT = arg('--out', '/tmp/mira450-cyber')
CONFIG = arg('--config', 'standard')
RENDER = '--render' in argv
os.makedirs(OUT, exist_ok=True)

def material(name, colour, rough=0.5, metal=0.0, emit=None, strength=0.0, alpha=1.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*colour, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    if emit: b.inputs['Emission Color'].default_value = (*emit, 1); b.inputs['Emission Strength'].default_value = strength
    if alpha < 1:
        b.inputs['Alpha'].default_value = alpha
        if hasattr(m, 'surface_render_method'): m.surface_render_method = 'BLENDED'
    return m
MAT = {
    'CyberSteel': material('CyberSteel', (0.56, 0.58, 0.60), 0.30, 1.0),
    'CyberGlass': material('CyberGlass', (0.010, 0.013, 0.016), 0.04, 0.0, None, 0.0, 0.62),
    'CyberCladding': material('CyberCladding', (0.012, 0.012, 0.013), 0.80),
    'CyberLiner': material('CyberLiner', (0.008, 0.008, 0.009), 0.9),
    'CyberTonneau': material('CyberTonneau', (0.50, 0.52, 0.54), 0.36, 1.0),
    'CyberHeadLamp': material('CyberHeadLamp', (0.9, 0.95, 1.0), 0.2, 0.0, (0.9, 0.95, 1.0), 9.0),
    'CyberTailLamp': material('CyberTailLamp', (0.4, 0.01, 0.01), 0.25, 0.0, (1.0, 0.04, 0.02), 4.0),
    'CyberAmberLamp': material('CyberAmberLamp', (1.0, 0.45, 0.05), 0.3, 0.0, (1.0, 0.42, 0.04), 3.0),
    'CyberInterior': material('CyberInterior', (0.030, 0.031, 0.034), 0.7),
    'CyberSeat': material('CyberSeat', (0.55, 0.55, 0.54), 0.75),
    'CyberScreen': material('CyberScreen', (0.01, 0.012, 0.016), 0.1, 0.0, (0.25, 0.45, 0.7), 0.8),
}
COLLECTION = bpy.context.scene.collection
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)

# ---- builders: every one returns a closed solid ---------------------------------------------------------------
def solid(name, bm, mat):
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name); bm.to_mesh(mesh); bm.free()
    o = bpy.data.objects.new(name, mesh); COLLECTION.objects.link(o); mesh.materials.append(MAT[mat])
    return o

def prism(name, outline, axis, a, b, mat, shape=None):
    """An outline extruded from `a` to `b` along `axis`: 'x' takes (y, z) points, 'z' takes (x, y) points.
    `shape(p)` may move each corner afterwards (a lean, a taper)."""
    bm = bmesh.new()
    place = (lambda u, v, w: Vector((w, u, v))) if axis == 'x' else (lambda u, v, w: Vector((u, v, w)))
    lo = [bm.verts.new(shape(place(u, v, a)) if shape else place(u, v, a)) for u, v in outline]
    hi = [bm.verts.new(shape(place(u, v, b)) if shape else place(u, v, b)) for u, v in outline]
    n = len(outline)
    bm.faces.new(lo); bm.faces.new(list(reversed(hi)))
    for i in range(n): bm.faces.new((lo[i], hi[i], hi[(i + 1) % n], lo[(i + 1) % n]))
    return solid(name, bm, mat)

def box(name, size, at, mat, turn=(0, 0, 0)):
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1); bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    o = solid(name, bm, mat)
    from mathutils import Euler
    o.data.transform(Matrix.LocRotScale(Vector(at), Euler(turn), None))
    return o

def apply(o):
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    old = o.data; o.modifiers.clear(); o.data = mesh; bpy.data.meshes.remove(old)
    return o

def combine(o, other, how, keep=False):
    """Cut `other` out of `o` ('DIFFERENCE'), keep only what they share ('INTERSECT') or weld them ('UNION')."""
    m = o.modifiers.new('bool', 'BOOLEAN'); m.operation = how; m.object = other; m.solver = 'EXACT'
    if hasattr(m, 'material_mode'): m.material_mode = 'TRANSFER'
    apply(o)
    if not keep: bpy.data.objects.remove(other, do_unlink=True)
    return o

def copy(o, name):
    c = o.copy(); c.data = o.data.copy(); c.name = name; COLLECTION.objects.link(c); return c

def recolour(o, mat):
    o.data.materials.clear(); o.data.materials.append(MAT[mat])
    for p in o.data.polygons: p.material_index = 0
    return o

def join(name, parts):
    bpy.ops.object.select_all(action='DESELECT')
    for p in parts: p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    if len(parts) > 1: bpy.ops.object.join()
    parts[0].name = name
    return parts[0]

tris = lambda o: sum(len(p.vertices) - 2 for p in o.data.polygons)

def audit(o):
    """Open edges, edges shared by more than two faces, and whether the solid's faces point out (its volume is positive)."""
    bm = bmesh.new(); bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    open_edges = sum(1 for e in bm.edges if len(e.link_faces) == 1); crowded = sum(1 for e in bm.edges if len(e.link_faces) > 2)
    volume = bm.calc_volume(signed=True); bm.free()
    return open_edges, crowded, volume

# ---- measurements ----------------------------------------------------------------------------------------------
NOSE, TAIL = 2.84, -2.84                    # 5.68 m long
AXLES = [1.85, -1.85]                       # the game's wheelbase, 3.70 m (the truck's is 3.635)
TYRE_R, HUB_X, HUB_Z = 0.45, 0.905, 0.45
# Stations from nose to tail. Each: y, the underside's height, the sill's half-width, the belt (x, z), the roof's edge (x, z), the roof's centre height.
STATIONS = [
    (2.84, 0.62, 0.90, (0.960, 0.86), (0.930, 1.040), 1.050),   # the nose: an upright fascia under the lamp bar
    (2.42, 0.40, 0.98, (1.016, 0.93), (0.945, 1.100), 1.112),   # the front corner, where the underside comes level
    (1.78, 0.34, 0.98, (1.016, 0.99), (0.950, 1.190), 1.200),   # the foot of the screen
    (0.45, 0.34, 0.98, (1.016, 1.03), (0.760, 1.776), 1.791),   # the roof's peak
    (-0.95, 0.34, 0.98, (1.016, 1.05), (0.860, 1.560), 1.568),  # the back of the cab, where the vault's cover starts
    (-2.40, 0.36, 0.98, (1.016, 1.06), (0.940, 1.386), 1.392),  # the rear quarter
    (-2.84, 0.70, 0.96, (1.000, 1.06), (0.940, 1.340), 1.346),  # the tailgate
]

def hull():
    """The whole truck as one closed solid: its eight-sided section carried from nose to tail and capped."""
    bm = bmesh.new(); rings = []
    for y, zb, xs, (xb, zbelt), (xt, zt), zc in STATIONS:
        half = [(0, zb), (xs, zb), (xb, zbelt), (xt, zt), (0, zc)]
        rings.append([bm.verts.new((x, y, z)) for x, z in half] + [bm.verts.new((-x, y, z)) for x, z in half[-2:0:-1]])
    n = len(rings[0])
    for a, b in zip(rings, rings[1:]):
        for k in range(n): bm.faces.new((a[k], b[k], b[(k + 1) % n], a[(k + 1) % n]))
    bm.faces.new(rings[0]); bm.faces.new(list(reversed(rings[-1])))
    return solid('hull', bm, 'CyberSteel')

whole = hull()

def arch(y, grow=0.0):
    """A wheel arch in the side view: flat across the top, sloping out to the sill. The truck's are trapezoids."""
    top = HUB_Z + TYRE_R + 0.115 + grow
    return [(y - TYRE_R - 0.30 - grow, 0.20), (y - TYRE_R * 0.62 - grow, top), (y + TYRE_R * 0.62 + grow, top), (y + TYRE_R + 0.30 + grow, 0.20)]

# The cabin's air: under the screen and the roof, leaning in with the sides.
def lean(p):
    if p.z > 1.03: p.x *= 1 - 0.30 * min(1.0, (p.z - 1.03) / 0.72)
    return p
cavity = prism('cavity', [(1.64, 0.50), (1.68, 1.10), (0.45, 1.725), (-0.90, 1.500), (-0.90, 0.50)], 'x', -0.90, 0.90, 'CyberInterior', lean)

# Openings for the glass. The screen and the roof pane are cut from above, the side windows from the side.
taper = lambda y, a, b, ya, yb: a + (b - a) * (y - ya) / (yb - ya)
def from_above(name, y0, y1, w0, w1):
    return prism(name, [(-w0, y0), (w0, y0), (w1, y1), (-w1, y1)], 'z', 1.0, 2.1, 'CyberGlass')
OPENINGS = [
    from_above('screen', 1.70, 0.56, 0.84, 0.675),
    from_above('roofpane', 0.33, -0.86, 0.668, 0.765),
    # The side glass: a long triangle under the roof's edge, split by the pillar behind the front door.
    prism('sidefront', [(1.52, 1.085), (0.50, 1.585), (0.36, 1.585), (-0.02, 1.52), (-0.02, 1.105)], 'x', -1.3, 1.3, 'CyberGlass'),
    prism('siderear', [(-0.13, 1.108), (-0.13, 1.505), (-0.84, 1.395), (-0.84, 1.12)], 'x', -1.3, 1.3, 'CyberGlass'),
]

body = copy(whole, 'steel')
for i, y in enumerate(AXLES):
    for side in (-1, 1):
        well = prism(f'well{i}{side}', arch(y), 'x', side * 0.56, side * 1.3, 'CyberLiner')
        combine(body, well, 'DIFFERENCE')
combine(body, cavity, 'DIFFERENCE', True)
glass = []
for opening in OPENINGS:
    pane = copy(whole, 'pane-' + opening.name); combine(pane, opening, 'INTERSECT', True); combine(pane, cavity, 'DIFFERENCE', True)
    glass.append(recolour(pane, 'CyberGlass'))
    combine(body, opening, 'DIFFERENCE')
bpy.data.objects.remove(cavity, do_unlink=True); bpy.data.objects.remove(whole, do_unlink=True)
# The cuts can leave a sliver unclosed where two of them meet at a point: weld what coincides and close any such hole.
def seal(o):
    bm = bmesh.new(); bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges)
    bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if len(e.link_faces) == 1], sides=8)
    bmesh.ops.triangulate(bm, faces=bm.faces); bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(o.data); bm.free()
    return o
seal(body)
for q in body.data.polygons:
    if body.data.materials[q.material_index].name == 'CyberGlass': q.material_index = 0
for pane in glass: seal(pane)

parts = {'Body_Steel_0': [body], 'Body_Window_0': glass, 'Body_Cladding_0': [], 'Body_FrontLight_0': [], 'Body_RearLight_0': [], 'Body_Amber_0': [], 'Body_Tonneau_0': [], 'Body_Interior_0': [], 'Body_Seats_0': [], 'Body_Screen_0': []}

# ---- cladding: arches that are part of the body's line, the sills, the lower fascia and the rear bumper ----------
for i, y in enumerate(AXLES):
    for side in (-1, 1):
        outer = prism(f'arch{i}{side}', arch(y, 0.085), 'x', side * 0.99, side * 1.062, 'CyberCladding')
        inner = prism(f'archcut{i}{side}', arch(y, -0.004), 'x', side * 0.8, side * 1.2, 'CyberCladding')
        combine(outer, inner, 'DIFFERENCE')
        combine(outer, box(f'archfoot{i}{side}', (0.5, 2.4, 0.4), (side * 1.02, y, 0.13), 'CyberCladding'), 'DIFFERENCE')
        parts['Body_Cladding_0'].append(outer)
for side in (-1, 1):
    y0, y1 = AXLES[0] - TYRE_R - 0.36, AXLES[1] + TYRE_R + 0.36
    parts['Body_Cladding_0'].append(box(f'sill{side}', (0.07, y0 - y1, 0.13), (side * 1.000, (y0 + y1) / 2, 0.395), 'CyberCladding'))
# The fascia under the lamp bar is dark, and so is the bumper under it.
parts['Body_Cladding_0'].append(prism('fascia', [(2.848, 0.985), (2.848, 0.66), (2.70, 0.415), (2.66, 0.44), (2.80, 0.67), (2.80, 0.985)], 'x', -0.90, 0.90, 'CyberCladding'))
parts['Body_Cladding_0'].append(prism('rearbumper', [(-2.848, 0.90), (-2.848, 0.72), (-2.66, 0.40), (-2.62, 0.43), (-2.80, 0.74), (-2.80, 0.90)], 'x', -0.94, 0.94, 'CyberCladding'))

# ---- lamps: one bar of light across the nose and one across the tail. Nothing else is lit. -----------------------
parts['Body_FrontLight_0'].append(box('lampbar', (1.80, 0.030, 0.026), (0, 2.838, 1.016), 'CyberHeadLamp'))
for side in (-1, 1): parts['Body_FrontLight_0'].append(box(f'headlamp{side}', (0.26, 0.030, 0.055), (side * 0.70, 2.853, 0.80), 'CyberHeadLamp'))
parts['Body_RearLight_0'].append(box('tailbar', (1.84, 0.030, 0.045), (0, -2.846, 1.265), 'CyberTailLamp'))
for side in (-1, 1): parts['Body_Amber_0'].append(box(f'marker{side}', (0.012, 0.10, 0.03), (side * 1.012, 2.48, 0.95), 'CyberAmberLamp'))

# ---- mirrors: large matte black triangles on the doors, as the truck's are -----------------------------------------
for side in (-1, 1):
    wedge = prism(f'mirror{side}', [(1.50, 1.085), (1.30, 1.085), (1.30, 1.285)], 'x', side * 1.00, side * 1.205, 'CyberCladding',
                  lambda p: Vector((p.x, p.y - 0.05 * (abs(p.x) - 1.0) / 0.2, p.z)))
    parts['Body_Cladding_0'].append(wedge)

# ---- the vault's cover: slats down the sloping back ---------------------------------------------------------------
(yE, _, _, _, (xE, zE), _), (yF, _, _, _, (xF, zF), _) = STATIONS[4], STATIONS[5]
slope = math.atan2(zE - zF, yE - yF)
for k in range(9):
    t = (k + 0.5) / 9; y = yE + (yF - yE) * t - 0.02; z = zE + (zF - zE) * t + 0.012
    parts['Body_Tonneau_0'].append(box(f'slat{k}', (2 * (xE + (xF - xE) * t) - 0.10, (yE - yF) / 9 - 0.012, 0.014), (0, y, z), 'CyberTonneau', (slope, 0, 0)))

# ---- the cabin: plain surfaces in a few colours, for the view from the seat -----------------------------------------
I = parts['Body_Interior_0']
I.append(box('floor', (1.78, 2.56, 0.04), (0, 0.38, 0.515), 'CyberInterior'))
I.append(prism('dash', [(1.66, 0.98), (1.66, 1.105), (1.30, 1.085), (1.20, 1.03), (1.24, 0.80), (1.50, 0.80)], 'x', -0.86, 0.86, 'CyberInterior'))
I.append(box('dashstrip', (1.60, 0.012, 0.014), (0, 1.198, 1.045), 'CyberHeadLamp'))
I.append(box('console', (0.30, 1.30, 0.24), (0, 0.62, 0.66), 'CyberInterior'))
I.append(box('rearwall', (1.74, 0.04, 0.70), (0, -0.88, 0.86), 'CyberInterior'))
for side in (-1, 1): I.append(box(f'doorcard{side}', (0.03, 2.40, 0.46), (side * 0.885, 0.38, 0.80), 'CyberInterior'))
parts['Body_Screen_0'].append(box('screen', (0.46, 0.022, 0.27), (0, 1.185, 1.10), 'CyberScreen', (-0.22, 0, 0)))
# The yoke: a squared wheel, left-hand drive.
for at, size in (((-0.42, 1.06, 1.005), (0.34, 0.03, 0.035)), ((-0.42, 1.06, 0.915), (0.24, 0.03, 0.03)), ((-0.575, 1.06, 0.96), (0.035, 0.03, 0.12)), ((-0.265, 1.06, 0.96), (0.035, 0.03, 0.12))):
    I.append(box('yoke', size, at, 'CyberInterior', (-0.35, 0, 0)))
I.append(box('column', (0.05, 0.22, 0.05), (-0.42, 1.17, 0.94), 'CyberInterior', (0.35, 0, 0)))
S = parts['Body_Seats_0']
for x in (-0.42, 0.42):
    for y, wide in ((0.52, 0.50), (-0.50, 0.50)):
        S.append(box(f'squab{x}{y}', (wide, 0.50, 0.13), (x, y + 0.02, 0.70), 'CyberSeat'))
        S.append(box(f'back{x}{y}', (wide - 0.02, 0.12, 0.62), (x, y - 0.27, 1.02), 'CyberSeat', (-0.16, 0, 0)))
        S.append(box(f'rest{x}{y}', (0.24, 0.09, 0.16), (x, y - 0.335, 1.385), 'CyberSeat', (-0.16, 0, 0)))

# ---- audit: nothing leaves here unless every solid is closed and faces out -----------------------------------------
failed = False; objects = {}
for name, group in parts.items():
    if not group: continue
    for o in group:
        open_edges, crowded, volume = audit(o)
        if open_edges or crowded or volume <= 0:
            failed = True; print(f'AUDIT FAIL {name}/{o.name}: open edges {open_edges}, crowded edges {crowded}, volume {volume:.5f}')
    mat = group[0].data.materials[0].name
    objects[name] = join(name, group)
    for p in objects[name].data.polygons: p.use_smooth = False
lamp_y = sum((v.co.y for v in objects['Body_FrontLight_0'].data.vertices)) / len(objects['Body_FrontLight_0'].data.vertices)
tail_y = sum((v.co.y for v in objects['Body_RearLight_0'].data.vertices)) / len(objects['Body_RearLight_0'].data.vertices)
if not (lamp_y > 2 and tail_y < -2): failed = True; print(f'AUDIT FAIL facing: head lamps at y {lamp_y:.2f}, tail lamps at y {tail_y:.2f}')
total = sum(tris(o) for o in objects.values())
lo = [min(v.co[i] for o in objects.values() for v in o.data.vertices) for i in range(3)]; hi = [max(v.co[i] for o in objects.values() for v in o.data.vertices) for i in range(3)]
print(f'AUDIT {CONFIG}: {"FAILED" if failed else "passed"}; {total} triangles; {hi[1] - lo[1]:.3f} m long, {hi[0] - lo[0]:.3f} m wide with mirrors, {hi[2]:.3f} m high; nose at +Y (the game\'s -Z)')
print('CYBER parts: ' + ', '.join(f'{n} {tris(o)}' for n, o in objects.items()))
if failed and '--force' not in argv: raise SystemExit('CYBER: the audit failed; nothing exported')

# ---- export -------------------------------------------------------------------------------------------------------
# Three builds in one file, each under its own node with no rotation: the close one, and two for distance that
# are their own thinner meshes without the cabin's furniture (the vehicle pattern's rule on levels of detail).
lod0 = bpy.data.objects.new('LOD0', None); COLLECTION.objects.link(lod0)
for o in objects.values(): o.parent = lod0
exported = [lod0] + list(objects.values())
def distant(level, target, names):
    node = bpy.data.objects.new(f'LOD{level}', None); COLLECTION.objects.link(node); made = [node]
    budget = sum(tris(objects[n]) for n in names)
    for n in names:
        c = copy(objects[n], f'LOD{level}_{n}')
        if budget > target:
            d = c.modifiers.new('thin', 'DECIMATE'); d.ratio = max(0.05, target / budget); apply(c)
        c.parent = node; made.append(c)
    print(f'CYBER LOD{level}: {sum(tris(o) for o in made[1:])} triangles')
    return made
exported += distant(1, 2500, ['Body_Steel_0', 'Body_Window_0', 'Body_Cladding_0', 'Body_FrontLight_0', 'Body_RearLight_0', 'Body_Tonneau_0'])
exported += distant(2, 500, ['Body_Steel_0', 'Body_Window_0', 'Body_Cladding_0', 'Body_FrontLight_0', 'Body_RearLight_0'])
bpy.ops.object.select_all(action='DESELECT')
for o in exported: o.select_set(True)
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, f'cyber-{CONFIG}.glb'), export_format='GLB', use_selection=True, export_materials='EXPORT',
    export_image_format='NONE', export_texcoords=False, export_normals=True, export_apply=True, export_yup=True, export_cameras=False, export_lights=False)

# ---- preview ------------------------------------------------------------------------------------------------------
if RENDER:
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE'; scene.render.resolution_x, scene.render.resolution_y = 1280, 800
    try: scene.eevee.use_raytracing = True
    except Exception: pass
    scene.view_settings.view_transform = 'AgX'
    world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True
    nt = world.node_tree; sky = nt.nodes.new('ShaderNodeTexSky')
    for key, value in (('sun_elevation', math.radians(40)), ('sun_rotation', math.radians(140)), ('turbidity', 2.5)):
        try: setattr(sky, key, value)
        except Exception: pass
    nt.links.new(sky.outputs['Color'], nt.nodes['Background'].inputs['Color']); nt.nodes['Background'].inputs['Strength'].default_value = 0.22
    ground = box('ground', (120, 120, 0.1), (0, 0, -0.05), 'CyberCladding'); ground.data.materials.clear(); ground.data.materials.append(material('floor', (0.20, 0.19, 0.18), 0.9))
    # Stand-in wheels, so the stance can be judged; the game mounts its own.
    for y in AXLES:
        for side in (-1, 1):
            bm = bmesh.new(); bmesh.ops.create_cone(bm, cap_ends=True, segments=28, radius1=TYRE_R, radius2=TYRE_R, depth=0.30, matrix=Matrix.Translation((side * HUB_X, y, HUB_Z)) @ Matrix.Rotation(math.pi / 2, 4, 'Y'))
            solid('standin', bm, 'CyberLiner')
    sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = 2.6; sun.angle = 0.25
    so = bpy.data.objects.new('sun', sun); COLLECTION.objects.link(so); so.rotation_euler = (math.radians(50), 0, math.radians(-140))
    cabin = bpy.data.lights.new('cabin', 'POINT'); cabin.energy = 8; co2 = bpy.data.objects.new('cabin', cabin); COLLECTION.objects.link(co2); co2.location = (0, 0.3, 1.45)
    cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); COLLECTION.objects.link(co); scene.camera = co
    def shoot(name, at, look, lens=40):
        co.location = at; cam.lens = lens; cam.clip_start = 0.02
        co.rotation_euler = (Vector(look) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(OUT, f'{CONFIG}-{name}.png'); bpy.ops.render.render(write_still=True)
    shoot('1-front', (-4.2, 6.6, 1.5), (0, 0.6, 0.8), 42)
    shoot('2-rear', (4.4, -6.6, 1.9), (0, -0.4, 0.8), 42)
    shoot('3-side', (-10.5, 0, 1.0), (0, 0, 0.9), 62)
    shoot('4-above', (-3.2, 3.4, 6.0), (0, 0, 0.9), 42)
    shoot('5-detail', (-2.9, 3.3, 1.15), (-0.95, 1.6, 0.85), 50)
    shoot('6-seat', (-0.42, 0.42, 1.30), (-0.30, 3.0, 1.12), 20)
print('CYBER done')
