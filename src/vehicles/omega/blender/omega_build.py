# The Omega's body, sculpted in Blender and exported as a mesh with no textures (issue 451).
#
#   blender -b --python src/vehicles/omega/blender/omega_build.py -- --out <dir> [--render] [--config stock|offroad|tracks|6x6]
#
# The owner, 8 December 2026, of the first body, which was plain boxes: "These look like they're
# made out of Legos." And then: "you are authorized to pre-generate meshes and ship those meshes
# as the vehicle bodies in the game. Textures need to be procedural though."
#
# So the body is built here from measurements, with what a modelling program is for: a side
# profile extruded to a solid, wheel wells and a cabin cut out of it with booleans, every edge
# bevelled, and weighted normals so flat panels shade flat. Nothing is drawn by hand and no
# image is used: run the script again and the same mesh comes out.
#
# Frame in Blender: +X right, +Y forward, +Z up, metres. The exporter turns that into the game's
# (+X right, +Y up, -Z forward). The origin is the vehicle's: 0.95 m above the ground.
#
# Material slots are names only. The game maps each to its own procedural shading
# (skins/showroom.ts): paint, accent (the cladding, the player's accent colour), gloss (black trim), matte (liners, plastic), silver, glass, head,
# amber, fog, tail, tyre, wheel, cabin, seat. The colours given here are for the preview render.
import bpy, bmesh, math, sys, os
from mathutils import Vector, Matrix, Euler

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default
OUT = arg('--out', '/tmp/mira451-omega')
CONFIG = arg('--config', 'stock')
RENDER = '--render' in argv
os.makedirs(OUT, exist_ok=True)

# ---- measurements (metres) -------------------------------------------------------------
GROUND = -0.95
HALF_W = 1.10            # half the body's width at the fenders
FRONT, REAR = 2.50, -2.50  # y of the nose and the tail (stock)
STRETCH = 1.30 if CONFIG == '6x6' else 0.0
REAR -= STRETCH
# The owner's photographs, 8 December 2026: the glass is about three tenths of the height from sill to roof and the
# hood runs nearly level into the belt. The first body had the belt 0.10 m lower, which made the cabin a van's.
# RAISE is that correction: the belt, the hood and everything on the nose above the bumper stand this much higher.
RAISE = 0.085
SILL, BELT, ROOF = -0.42, 0.50 + RAISE, 1.05
AXLES = [1.634, -1.584] + ([-2.884] if CONFIG == '6x6' else [])
TYRE_R = {'stock': 0.445, 'offroad': 0.645, 'tracks': 0.445, '6x6': 0.48}[CONFIG]
TYRE_W = {'stock': 0.36, 'offroad': 0.46, 'tracks': 0.36, '6x6': 0.37}[CONFIG]
LIFT = {'stock': 0.0, 'offroad': 0.18, 'tracks': 0.10, '6x6': 0.04}[CONFIG]
OUTSET = {'stock': 0.0, 'offroad': 0.14, 'tracks': 0.10, '6x6': 0.02}[CONFIG]
HUB_Z = GROUND + 0.445 - LIFT          # where the hub rests in the body's frame
TRACK = 0.955 + OUTSET    # the tyre's outer face stands level with the arch lip
FLARE = {'stock': 0.035, 'offroad': 0.22, 'tracks': 0.16, '6x6': 0.05}[CONFIG]  # how far the arch lip stands off the body

# ---- materials ------------------------------------------------------------------------
def material(name, colour, rough=0.5, metal=0.0, emit=None, strength=0.0, alpha=1.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*colour, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    if emit:
        b.inputs['Emission Color'].default_value = (*emit, 1); b.inputs['Emission Strength'].default_value = strength
    if alpha < 1:
        b.inputs['Alpha'].default_value = alpha
        m.surface_render_method = 'BLENDED' if hasattr(m, 'surface_render_method') else m.surface_render_method
    return m
MAT = {
    'paint': material('paint', (0.062, 0.108, 0.142), 0.52, 0.5),     # Neptune Blue Matte: a grey steel blue, satin (bluer and lighter in the owner's photographs than the first guess)
    'gloss': material('gloss', (0.006, 0.006, 0.007), 0.12, 0.0),
    'accent': material('accent', (0.006, 0.006, 0.007), 0.12, 0.0),   # the cladding: arch lips, bumpers, sliders, mirror housings. The player's accent colour; gloss black by default
    'matte': material('matte', (0.012, 0.012, 0.013), 0.85, 0.0),
    'silver': material('silver', (0.52, 0.54, 0.55), 0.42, 1.0),
    'glass': material('glass', (0.010, 0.014, 0.018), 0.04, 0.0, None, 0.0, 0.45),   # dark, and seen through: the driver shows behind it
    'head': material('head', (0.9, 0.95, 1.0), 0.2, 0.0, (0.85, 0.93, 1.0), 9.0),
    'amber': material('amber', (1.0, 0.45, 0.05), 0.3, 0.0, (1.0, 0.42, 0.04), 7.0),
    'fog': material('fog', (0.9, 0.95, 1.0), 0.2, 0.0, (0.9, 0.95, 1.0), 5.0),
    'tail': material('tail', (0.35, 0.01, 0.01), 0.25, 0.0, (1.0, 0.04, 0.02), 2.5),
    'tyre': material('tyre', (0.016, 0.016, 0.016), 0.88, 0.0),
    'wheel': material('wheel', (0.022, 0.022, 0.024), 0.42, 0.7),
    'cabin': material('cabin', (0.020, 0.021, 0.023), 0.75, 0.0),
    'seat': material('seat', (0.035, 0.036, 0.040), 0.8, 0.0),
    'trimlight': material('trimlight', (0.115, 0.120, 0.130), 0.8, 0.0),   # the lighter of the cabin's two greys: seat middles, door cards
    'bronze': material('bronze', (0.30, 0.19, 0.11), 0.4, 0.8),            # vents, the dash's strip, the seats' plaques
    'screen': material('screen', (0.01, 0.03, 0.05), 0.2, 0.0, (0.16, 0.52, 0.85), 1.6),   # the lit face of a display
}

# The preview can wear any pair, as a player's truck can: --paint and --accent take #rrggbb.
def linear(hexa):
    n = int(hexa.lstrip('#'), 16)
    return tuple((c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4) for c in ((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255))
TAG = arg('--tag', '')
for slot, given in (('paint', arg('--paint')), ('accent', arg('--accent'))):
    if given: MAT[slot].node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*linear(given), 1)

# ---- mesh helpers ---------------------------------------------------------------------
COLLECTION = bpy.context.scene.collection
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)

def new_object(name, bm, mat):
    mesh = bpy.data.meshes.new(name); bm.normal_update(); bm.to_mesh(mesh); bm.free()
    o = bpy.data.objects.new(name, mesh); COLLECTION.objects.link(o)
    for m in (mat if isinstance(mat, (list, tuple)) else [mat]): mesh.materials.append(MAT[m])
    return o

def prism(name, outline, x0, x1, mat):
    """An outline in the side view, as (y, z) points, extruded from x0 to x1."""
    bm = bmesh.new()
    verts = [bm.verts.new((x0, y, z)) for y, z in outline]
    face = bm.faces.new(verts)
    out = bmesh.ops.extrude_face_region(bm, geom=[face])
    bmesh.ops.translate(bm, vec=(x1 - x0, 0, 0), verts=[g for g in out['geom'] if isinstance(g, bmesh.types.BMVert)])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return new_object(name, bm, mat)

def box(name, size, at, mat, turn=(0, 0, 0)):
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    o = new_object(name, bm, mat)
    # The whole placement at once, so it holds before the scene is next evaluated (a wheel's parts are turned straight after).
    o.matrix_world = Matrix.LocRotScale(Vector(at), Euler(turn), None)
    return o

def loft(name, outline, xs, mat, shape=None):
    """An outline in the side view carried across the body through every x in `xs`, so the surface can be
    shaped across its width: `shape(x, y, z)` returns where a point goes (a crown, a lean, a chamfered shoulder)."""
    bm = bmesh.new()
    rings = [[bm.verts.new(shape(x, y, z) if shape else (x, y, z)) for y, z in outline] for x in xs]
    n = len(outline)
    for a, b in zip(rings, rings[1:]):
        for i in range(n): bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
    bm.faces.new(rings[0]); bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return new_object(name, bm, mat)

def bevel(o, width, segments=3, angle=0.6):
    m = o.modifiers.new('bevel', 'BEVEL'); m.width = width; m.segments = min(segments, 2); m.limit_method = 'ANGLE'; m.angle_limit = angle
    m.harden_normals = False
    return o

def cut(o, cutter, keep_cutter=False):
    m = o.modifiers.new('cut', 'BOOLEAN'); m.operation = 'DIFFERENCE'; m.object = cutter; m.solver = 'EXACT'
    if hasattr(m, 'material_mode'): m.material_mode = 'TRANSFER'
    cutter.hide_render = True; cutter.display_type = 'WIRE'
    if not keep_cutter: CUTTERS.append(cutter)
    return o
CUTTERS = []

def finish(o, weighted=True, flat=False):
    """Apply the object's modifiers and its transform, and shade it smooth with weighted normals.
    `flat` keeps every face flat: a pane of glass reflects the sky as a plane, not as a pillow."""
    if weighted:
        w = o.modifiers.new('weighted', 'WEIGHTED_NORMAL'); w.keep_sharp = True; w.weight = 60
    for p in o.data.polygons: p.use_smooth = not flat
    bpy.context.view_layer.update()
    mesh = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()), preserve_all_data_layers=True, depsgraph=bpy.context.evaluated_depsgraph_get())
    mesh.transform(o.matrix_world)
    old = o.data; o.modifiers.clear(); o.data = mesh; o.matrix_world = Matrix.Identity(4)
    bpy.data.meshes.remove(old)
    return o

def join(name, parts):
    bpy.ops.object.select_all(action='DESELECT')
    for p in parts: p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    parts[0].name = name
    return parts[0]

def mirrored(make):
    """Call `make(side)` for the left (-1) and the right (1)."""
    return [make(-1), make(1)]

# ---- the body shell ---------------------------------------------------------------------
# Not a side profile pushed across the body: that gives slab sides and cardboard creases. The body is a
# run of cross-sections from nose to tail, each a ring of points (sill, a lower door cove, the flank's
# fullest line, a rolled shoulder, then either the bonnet's crown or the cabin leaning in to its roof),
# skinned and subdivided twice. The flanks are convex, the fenders swell round the wheels, and the
# bonnet, the screen and the roof run into each other as one surface.
def smooth(x, a, b):
    t = min(1.0, max(0.0, (x - a) / (b - a))); return t * t * (3 - 2 * t)
def haunch_at(y):
    """How much the body swells round a wheel at `y`: 1 over an axle, 0 between them."""
    return max(max(0.0, 1 - ((y - a) / 0.85) ** 2) for a in AXLES)
def section(y, top, cabin, wide=1.0, floor=SILL):
    """One cross-section's right half, floor centre to roof centre, as (x, z)."""
    w = HALF_W * wide
    full = w * (1.0 + 0.034 * haunch_at(y))              # the flank's fullest line, swollen over a wheel
    cove = w * (0.972 - 0.016 * (1 - haunch_at(y)))      # the lower door, drawn in a little between the wheels
    low = [(0.0, floor), (w * 0.60, floor), (w * 0.93, floor + 0.03), (cove, floor + 0.20), (full, 0.06 + RAISE * 0.6)]
    if cabin:
        return low + [(w * 0.992, BELT - 0.11), (w * 0.968, BELT - 0.015), (w * 0.928, BELT + 0.04), (w * 0.895, top - 0.13), (w * 0.80, top - 0.012), (0.0, top + 0.022)]
    return low + [(w * 0.992, top - 0.13), (w * 0.955, top - 0.045), (w * 0.86, top - 0.004), (w * 0.55, top + 0.02), (w * 0.25, top + 0.031), (0.0, top + 0.035)]
STATIONS = [
    section(FRONT, 0.395 + RAISE, False, 0.935, -0.10), section(FRONT - 0.035, 0.415 + RAISE, False, 0.962, -0.16), section(FRONT - 0.22, 0.452 + RAISE, False, 0.992, SILL + 0.03),
    section(AXLES[0], 0.476 + RAISE, False), section(1.16, 0.498 + RAISE, False), section(1.02, 0.512 + RAISE, False),
    section(0.50, ROOF - 0.04, True), section(0.38, ROOF, True), section(-0.55, ROOF, True), section(AXLES[1], ROOF, True),
]
STATION_Y = [FRONT, FRONT - 0.035, FRONT - 0.22, AXLES[0], 1.16, 1.02, 0.50, 0.38, -0.55, AXLES[1]]
if CONFIG == '6x6':
    STATIONS += [section(-2.2, ROOF, True), section(AXLES[2], ROOF, True)]; STATION_Y += [-2.2, AXLES[2]]
STATIONS += [section(REAR + 0.26, ROOF, True, 0.995, SILL + 0.02), section(REAR + 0.035, ROOF - 0.035, True, 0.975, -0.16), section(REAR, ROOF - 0.075, True, 0.955, -0.10)]
STATION_Y += [REAR + 0.26, REAR + 0.035, REAR]

bm = bmesh.new()
rings = []
for y, half in zip(STATION_Y, STATIONS):
    right = [bm.verts.new((x, y, z)) for x, z in half]
    left = [bm.verts.new((-x, y, z)) for x, z in half[-2:0:-1]]
    rings.append(right + left)
n = len(rings[0])
for a, b in zip(rings, rings[1:]):
    for k in range(n): bm.faces.new((a[k], b[k], b[(k + 1) % n], a[(k + 1) % n]))
bm.faces.new(rings[0]); bm.faces.new(list(reversed(rings[-1])))
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
body = new_object('body', bm, ['paint', 'matte', 'cabin', 'gloss'])
sub = body.modifiers.new('subdivide', 'SUBSURF'); sub.levels = 2; sub.render_levels = 2
finish(body, False)
# Where paint meets the black greenhouse must be an edge of the mesh, or the boundary is ragged: cut the
# skin along the belt, the foot of the screen, the wide pillar's two edges and the roof's edge.
PILLAR = (-0.98, -1.50)       # the pillar behind the rear door, at the belt: its front and rear edges
GREEN_Z, SCREEN_Y, ROOF_Z = BELT + 0.036, 0.985, ROOF - 0.06
bm = bmesh.new(); bm.from_mesh(body.data)
for co, no in (((0, 0, GREEN_Z), (0, 0, 1)), ((0, SCREEN_Y, 0), (0, 1, 0)), ((0, PILLAR[0] + 0.04, 0), (0, 1, 0)), ((0, PILLAR[1] - 0.05, 0), (0, 1, 0)), ((0, 0, ROOF_Z), (0, 0, 1))):
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co, plane_no=no)
bm.to_mesh(body.data); bm.free()

def arch_outline(y, r, grow=0.0):
    """A wheel well in the side view: a trapezoid, wider at the foot, its top clear of the tyre at full bump."""
    top = min(BELT - 0.14, HUB_Z + 0.20 + r + 0.07) + grow
    # The off-road arch is a touch shorter at the sill: at 0.20 its front edge fell on a seam of the raised nose and the cut destroyed the body.
    foot, head = r + (0.172 if CONFIG == 'offroad' else (0.21 if CONFIG == '6x6' else 0.20)) + grow, r + 0.03 + grow
    if CONFIG == 'tracks': foot, head = r * 1.95 + grow, r * 1.5 + grow
    return [(y - foot, SILL - 0.3), (y - head, top), (y + head, top), (y + foot, SILL - 0.3)]

# The wells: pockets cut in from each side, lined in matte black, leaving the body whole between them.
for i, y in enumerate(AXLES):
    for side in (-1, 1):
        well = prism(f'well{i}{side}', arch_outline(y, TYRE_R), side * 0.60, side * (HALF_W + 0.4), 'matte')
        bevel(well, 0.07, 3, 1.2); finish(well, False)
        well.data.materials.clear(); well.data.materials.append(MAT['matte'])
        cut(body, well)

# The cabin: hollowed from the floor up, open where the roof panels sit, with its windows cut through.
cab_front, cab_rear = 0.96, REAR + 0.16
cavity = prism('cavity', [(cab_front - 0.02, -0.34), (cab_front - 0.06, BELT - 0.06), (0.47, ROOF - 0.07), (cab_rear + 0.06, ROOF - 0.07), (cab_rear, BELT - 0.2), (cab_rear, -0.34)], -HALF_W + 0.15, HALF_W - 0.15, 'cabin')
for v in cavity.data.vertices:
    if v.co.z > BELT: v.co.x *= 1 - 0.105 * min(1.0, (v.co.z - BELT) / (ROOF - BELT))
cut(body, cavity)
roof_front, roof_rear = 0.30, -1.62
# The owner, 8 December 2026: "the rear crossmember should remain installed when the roof panels are
# removed. That's how the factory body works." So the roof has two openings, not one: a pair of panels
# over the front seats and a pair over the rear, with a fixed crossmember between them above the pillar
# behind the front doors. Only the panels and the spine down the middle of each pair lift out.
CROSS = (0.05, -0.14)          # the bow's front and rear edges: a thick hoop over the pillars between the doors
ROOF_BAYS = [(roof_front, CROSS[0]), (CROSS[1], roof_rear)]
# One opening is cut and the crossmember is set across it (further down, with the roof's parts): two
# openings side by side left the body's flanks with broken shading.
cut(body, box('roofhole', (1.62, roof_front - roof_rear, 0.3), (0, (roof_front + roof_rear) / 2, ROOF), 'gloss'))
# Side glass: three panes a side, between raked pillars.
# Each pane: where its front and rear edges stand at the belt, and how far each leans back by the roof.
# The pillar behind the rear door is wide and leans forward, as the truck's does; it stays in paint.
panes = [(0.88, 0.02, 0.42, 0.0), (-0.06, PILLAR[0], 0.0, -0.10), (PILLAR[1], cab_rear + 0.12, -0.16, 0.0)]
pane_outline = lambda a, b, la, lb, pad=0.0: [(a + pad, BELT + 0.045 - pad), (a - la + pad, ROOF - 0.095 + pad), (b - lb - pad, ROOF - 0.095 + pad), (b - pad, BELT + 0.045 - pad)]
for i, (a, b, la, lb) in enumerate(panes):
    window = prism(f'window{i}', pane_outline(a, b, la, lb), -HALF_W - 0.2, HALF_W + 0.2, 'gloss')
    bevel(window, 0.035, 2, 1.2); finish(window, False)
    cut(body, window)
screen = prism('screen', [(1.2, BELT + 0.07), (1.2, ROOF - 0.09), (0.2, ROOF - 0.09), (0.2, BELT + 0.07)], -0.86, 0.86, 'gloss')
bevel(screen, 0.04, 2, 1.2); finish(screen, False); cut(body, screen)
back = prism('backlight', [(REAR - 0.2, BELT + 0.1), (REAR - 0.2, ROOF - 0.12), (REAR + 0.4, ROOF - 0.12), (REAR + 0.4, BELT + 0.1)], -0.74, 0.74, 'gloss')
bevel(back, 0.04, 2, 1.2); finish(back, False); cut(body, back)
# Shut lines: narrow grooves cut into each flank, dark inside. The doors' edges and the bonnet's.
for side in (-1, 1):
    for y in (0.97, -0.02, PILLAR[0] + 0.02):
        cut(body, box(f'shutline{side}{y}', (0.16, 0.007, BELT - SILL - 0.07), (side * (HALF_W + 0.035), y, (BELT + SILL) / 2 + 0.03), 'matte'))
    cut(body, box(f'bonnetshut{side}', (0.007, FRONT - 1.16, 0.07), (side * (HALF_W - 0.125), (FRONT + 1.0) / 2 - 0.02, 0.49 + RAISE), 'matte'))
cut(body, box('bonnetfront', (2 * HALF_W - 0.25, 0.007, 0.07), (0, FRONT - 0.13, 0.47 + RAISE), 'matte'))
bevel(body, 0.014, 1, 0.6)
finish(body)
# The body alone, kept for the distant builds.
body_far = body.copy(); body_far.data = body.data.copy(); COLLECTION.objects.link(body_far); body_far.name = 'body-far'; body_far.hide_render = True
for c in CUTTERS: bpy.data.objects.remove(c, do_unlink=True)
CUTTERS.clear()
# The greenhouse is gloss black: pillars, header and roof frame. Everything from the belt down is paint.
paint_i, gloss_i = 0, body.data.materials.find('gloss')
# A face is greenhouse only if every corner of it is above the belt: the side's large faces span both.
for p in body.data.polygons:
    if p.material_index != paint_i or p.center.z <= GREEN_Z or p.center.y >= SCREEN_Y: continue
    # The wide pillar behind the rear door is body colour up to the roof's edge, and so is the tailgate.
    if p.center.y < REAR + 0.05 and p.center.z < ROOF_Z: continue
    p.material_index = gloss_i

parts = [body]
def add(o, weighted=True, flat=False): parts.append(finish(o, weighted, flat)); return o

# ---- glass -----------------------------------------------------------------------------
lean_x = lambda z: 1 - 0.105 * min(1.0, max(0.0, (z - BELT) / (ROOF - BELT)))
glass_x = lambda z: 1.008 - 0.036 * min(1.0, max(0.0, (z - BELT) / (ROOF - 0.13 - BELT)))   # just inside the cabin's skin
# The owner, 8 December 2026: "all the windows, including the rear window, should roll down when the roof
# panels are removed." The four door windows and the tailgate's glass are their own mesh, `omega-drop-glass`,
# which the game lowers by DROP into the doors and the gate. The quarter glass behind the wide pillar is
# fixed on the truck and stays part of the body.
DROP = 0.50
drop_glass = []
for side in (-1, 1):
    for i, (a, b, la, lb) in enumerate(panes):
        g = prism(f'glass{i}{side}', pane_outline(a, b, la, lb, -0.02), 0.0, 0.01, 'glass')
        for v in g.data.vertices: v.co.x = side * (glass_x(v.co.z) + v.co.x)
        if i < 2: drop_glass.append(finish(g, False, True))
        else: add(g, False, True)
# The screen lies along the pillars' rake, just inside the opening; the back glass stands in the tailgate.
ws = prism('windscreen', [(0.965, BELT + 0.05), (0.977, BELT + 0.05), (0.512, ROOF - 0.075), (0.500, ROOF - 0.075)], -0.88, 0.88, 'glass')
for v in ws.data.vertices: v.co.x *= lean_x(v.co.z)
add(ws, False, True)
drop_glass.append(finish(prism('backglass', [(REAR + 0.05, BELT + 0.08), (REAR + 0.062, BELT + 0.08), (REAR + 0.105, ROOF - 0.10), (REAR + 0.093, ROOF - 0.10)], -0.76, 0.76, 'glass'), False, True))
# The roof panels: two tinted panes over each bay, either side of a spine. Their own mesh, `omega-roof`,
# which the game lifts off; the crossmember between the bays is part of the body and stays.
# The skin was subdivided, which draws it in below ROOF: seat the roof's parts on the body as built.
SKIN = max((v.co.z for v in body.data.vertices if 0.70 < abs(v.co.x) < 0.84 and roof_rear < v.co.y < roof_front), default=None)
# A cut that lands on a seam can destroy the body and leave a few dozen points. Nothing is exported from that.
if SKIN is None or len(body.data.vertices) < 2000: raise SystemExit(f'OMEGA {CONFIG}: a cut into the body failed (the body has {len(body.data.vertices)} points); nothing exported')
add(bevel(box('crossmember', (1.66, CROSS[0] - CROSS[1], 0.06), (0, (CROSS[0] + CROSS[1]) / 2, SKIN - 0.026), 'gloss'), 0.014, 2))
# GMC's own guide: the front I-Bar comes out after the front panels, and "the rear I-Bar can't be removed".
# So the spine between the rear panels is part of the body, and the front one lifts off with the panels.
roof_parts = []
for i, (a, b) in enumerate(ROOF_BAYS):
    for side in (-1, 1):
        roof_parts.append(finish(bevel(box(f'panel{i}{side}', (0.765, a - b - 0.02, 0.02), (side * 0.4225, (a + b) / 2, SKIN - 0.008), 'glass'), 0.008, 2), False))
    spine = bevel(box(f'spine{i}', (0.07, a - b + 0.02, 0.03), (0, (a + b) / 2, SKIN - 0.006), 'gloss'), 0.01, 2)
    if i == 0: roof_parts.append(finish(spine, False))
    else: add(spine)
# Wheel tubs: what the cabin sees of each well, so no well opens into it.
for i, y in enumerate(AXLES):
    for side in (-1, 1):
        o = arch_outline(y, TYRE_R, 0.03)
        tub = prism(f'tub{i}{side}', [(o[0][0], SILL + 0.02), o[1], o[2], (o[3][0], SILL + 0.02)], side * 0.57, side * (HALF_W - 0.06), 'cabin')
        add(bevel(tub, 0.04, 2, 1.2))

# ---- bonnet: a raised centre, the power dome --------------------------------------------
dome = loft('dome', [(FRONT - 0.30, 0.478 + RAISE), (FRONT - 0.40, 0.508 + RAISE), (1.22, 0.556 + RAISE), (1.14, 0.536 + RAISE)], [-0.50, -0.42, -0.2, 0, 0.2, 0.42, 0.50], 'paint', lambda x, y, z: (x, y, z + 0.012 * (1 - (x / 0.5) ** 2) - (0.03 if abs(x) > 0.46 else 0)))
add(bevel(dome, 0.02, 3, 1.2))

# ---- the nose: the lit bar, corner markers, bumper, fog lamps, skid plate, hooks ---------
# Five lit cells that spell the name, between amber markers that wrap the corners (the owner's choice, 8 December 2026).
CELLS = int(arg('--cells', '5'))
LETTERS = {'O': ['#####', '#...#', '#...#', '#...#', '#####'], 'M': ['#...#', '##.##', '#.#.#', '#...#', '#...#'], 'E': ['#####', '#....', '####.', '#....', '#####'],
           'G': ['#####', '#....', '#.###', '#...#', '#####'], 'A': ['#####', '#...#', '#####', '#...#', '#...#']}
sweep = lambda x, a=0.78, b=1.06, back=0.11: back * smooth(abs(x), a, b)     # how far the nose's corners sit back
xs_wide = [HALF_W * k for k in (-0.985, -0.93, -0.84, -0.7, -0.35, 0, 0.35, 0.7, 0.84, 0.93, 0.985)]
housing = loft('barhousing', [(FRONT + 0.03, 0.135 + RAISE), (FRONT + 0.03, 0.375 + RAISE), (FRONT - 0.06, 0.39 + RAISE), (FRONT - 0.06, 0.12 + RAISE)], xs_wide, 'gloss', lambda x, y, z: (x, y - sweep(x), z))
bar_w = 1.60
BAR_Z = 0.258 + RAISE
recess = box('barrecess', (bar_w + 0.03, 0.05, 0.165), (0, FRONT + 0.03, BAR_Z), 'matte')
cut(housing, recess)
add(bevel(housing, 0.012, 2))
for c in CUTTERS: bpy.data.objects.remove(c, do_unlink=True)
CUTTERS.clear()
END_W, LETTER_W = 0.25, 0.22
segments = [(END_W, None)] + [(LETTER_W, ch) for ch in 'OMEGA'] + [(END_W, None)]
edge = bar_w / 2
for i, (wide, letter) in enumerate(segments):
    cx = edge - wide / 2; edge -= wide      # from the viewer's left, which is the truck's right: +X
    cell_w = wide
    # Each cell is a crystal block; the light is one blade through the middle of them all (drawn once, below).
    add(bevel(box(f'cell{i}', (cell_w - 0.03, 0.02, 0.135), (cx, FRONT + 0.012, BAR_Z), 'silver'), 0.008, 2))
    # Crystal ribs across each cell, and a letter's cell has its letter, small and dark, in the middle.
    for r in range(1, 4 if letter else 6):
        add(box(f'rib{i}{r}', (0.004, 0.006, 0.125), (cx - (cell_w - 0.03) / 2 + (cell_w - 0.03) * r / (4 if letter else 6), FRONT + 0.024, BAR_Z), 'glass'), False)
    rows = LETTERS[letter] if letter else None
    if rows:
        bm = bmesh.new(); dot = 0.011
        for r, row in enumerate(rows):
            for c, ch in enumerate(row):
                if ch != '#': continue
                x, z = cx + (2 - c) * dot, BAR_Z + (2 - r) * dot
                bm.faces.new([bm.verts.new((x - dot / 2, FRONT + 0.0235, z - dot / 2)), bm.verts.new((x - dot / 2, FRONT + 0.0235, z + dot / 2)), bm.verts.new((x + dot / 2, FRONT + 0.0235, z + dot / 2)), bm.verts.new((x + dot / 2, FRONT + 0.0235, z - dot / 2))])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        add(new_object(f'letter{i}', bm, 'matte'), False)
add(box('blade', (bar_w - 0.02, 0.006, 0.040), (0, FRONT + 0.019, BAR_Z), 'head'), False)
for k in (-1, 1): add(box(f'bladeedge{k}', (bar_w - 0.02, 0.006, 0.008), (0, FRONT + 0.019, BAR_Z + k * 0.052), 'head'), False)
for side in (-1, 1):
    marker = loft(f'marker{side}', [(FRONT + 0.034, 0.165 + RAISE), (FRONT + 0.034, 0.35 + RAISE), (FRONT - 0.14, 0.35 + RAISE), (FRONT - 0.14, 0.165 + RAISE)], [side * k for k in (0.845, 0.89, 0.94, 0.975, 0.995)], 'amber', lambda x, y, z: (x, y - sweep(x), z))
    add(bevel(marker, 0.018, 2))
# The bumper wraps the corners, its cheeks chamfered back, with the fog lamps set deep in them.
bumper = loft('bumper', [(FRONT + 0.075, -0.115), (FRONT + 0.075, 0.095 + RAISE), (FRONT - 0.20, 0.125 + RAISE), (FRONT - 0.20, SILL + 0.0), (FRONT + 0.0, SILL + 0.0), (FRONT + 0.055, -0.30)],
    [HALF_W * k for k in (-1.035, -0.985, -0.9, -0.74, -0.4, 0, 0.4, 0.74, 0.9, 0.985, 1.035)], 'accent', lambda x, y, z: (x, y - sweep(x, 0.7, 1.12, 0.17), z))
for side in (-1, 1):
    cut(bumper, box(f'fogpocket{side}', (0.30, 0.12, 0.095), (side * 0.80, FRONT + 0.055, -0.005 + RAISE * 0.7), 'matte'))
cut(bumper, box('intake', (1.14, 0.12, 0.17 + RAISE * 0.7), (0, FRONT + 0.06, RAISE * 0.4), 'matte'))
cut(bumper, box('skidseat', (1.62, 0.2, 0.24), (0, FRONT + 0.07, -0.27), 'matte'))
add(bevel(bumper, 0.022, 3))
for c in CUTTERS: bpy.data.objects.remove(c, do_unlink=True)
CUTTERS.clear()
for k in range(7):
    add(bevel(box(f'slat{k}', (1.10, 0.03, 0.012), (0, FRONT + 0.03, -0.062 + k * 0.031), 'gloss'), 0.004, 1))
for side in (-1, 1):
    add(bevel(box(f'fog{side}', (0.25, 0.02, 0.06), (side * 0.80, FRONT - 0.0, -0.005 + RAISE * 0.7), 'fog'), 0.008, 2))
# The skid plate: brushed steel, curving up from under the nose, with two pockets for the hooks.
skid = loft('skid', [(FRONT + 0.092, -0.145), (FRONT + 0.105, -0.25), (FRONT + 0.02, -0.40), (FRONT - 0.34, SILL - 0.13), (FRONT - 0.38, SILL - 0.085), (FRONT - 0.02, -0.33), (FRONT + 0.03, -0.15)],
    [k * 0.80 for k in (-1, -0.9, -0.6, 0, 0.6, 0.9, 1)], 'silver', lambda x, y, z: (x, y - 0.03 * smooth(abs(x), 0.5, 0.80), z + 0.02 * smooth(abs(x), 0.62, 0.80)))
for side in (-1, 1):
    cut(skid, box(f'pocket{side}', (0.25, 0.10, 0.16), (side * 0.43, FRONT + 0.10, -0.225), 'matte'))
add(bevel(skid, 0.02, 3))
for c in CUTTERS: bpy.data.objects.remove(c, do_unlink=True)
CUTTERS.clear()
for side in (-1, 1):
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, segments=8, radius=0.021)
    bmesh.ops.translate(bm, verts=bm.verts, vec=(0.058, 0, 0))
    bmesh.ops.spin(bm, geom=bm.verts[:] + bm.edges[:], cent=(0, 0, 0), axis=(0, 1, 0), angle=math.pi, steps=10)
    hook = new_object(f'hook{side}', bm, 'gloss')
    hook.matrix_world = Matrix.LocRotScale(Vector((side * 0.43, FRONT + 0.085, -0.225)), Euler((math.pi / 2, 0, math.pi / 2)), None)
    add(hook, False)
add(bevel(box('cowl', (1.74, 0.15, 0.014), (0, 1.085, 0.508 + RAISE), 'matte', (0.10, 0, 0)), 0.005, 1))
for x in (-0.56, 0.0, 0.56):
    add(box(f'wiper{x}', (0.46, 0.022, 0.016), (x, 0.985, BELT + 0.075), 'matte', (0, 0, 0.05)), False)
    add(box(f'wiperarm{x}', (0.022, 0.10, 0.014), (x + 0.20, 1.03, BELT + 0.045), 'matte', (0.5, 0, 0)), False)
# Three amber markers on the roof above the screen.
for k in (-1, 0, 1):
    add(bevel(box(f'roofmarker{k}', (0.085, 0.05, 0.028), (k * 0.20, 0.385, ROOF + 0.012), 'amber'), 0.01, 2))

# ---- arch lips and flares -------------------------------------------------------------
for i, y in enumerate(AXLES):
    for side in (-1, 1):
        outer = prism(f'lip{i}{side}', arch_outline(y, TYRE_R, 0.06 + FLARE * 0.25), side * (HALF_W - 0.05), side * (HALF_W * 1.034 + FLARE), 'accent')
        bevel(outer, 0.07, 3, 1.2); finish(outer, False)
        inner = prism(f'lipcut{i}{side}', arch_outline(y, TYRE_R, -0.004), side * (HALF_W - 0.2), side * (HALF_W + FLARE + 0.3), 'gloss')
        bevel(inner, 0.07, 3, 1.2); finish(inner, False)
        trim = box(f'liptrim{i}{side}', (1.0, 3.0, 0.5), (side * HALF_W, y, SILL - 0.26), 'gloss')
        cut(outer, inner); cut(outer, trim)
        bevel(outer, min(0.03, FLARE * 0.4), 3, 0.5)
        add(outer)
for c in CUTTERS: bpy.data.objects.remove(c, do_unlink=True)
CUTTERS.clear()

# The owner, 8 December 2026: a proper shiny steel armour plate under the vehicle. Behind the front shield the
# battery's armour runs the whole length between the wheels: a broad stamped plate with ribs along it, wider
# between the axles, rising at the tail to the rear bumper. Lower arms of bright metal show in each well.
belly_front, belly_rear = FRONT - 0.36, REAR + 0.34
add(bevel(box('belly', (1.12, belly_front - belly_rear, 0.03), (0, (belly_front + belly_rear) / 2, SILL - 0.06), 'silver'), 0.008, 1))
span0, span1 = max(AXLES) - TYRE_R - 0.30, min(AXLES) + TYRE_R + 0.30
if CONFIG != '6x6':
    for side in (-1, 1): add(bevel(box(f'bellyside{side}', (0.40, span0 - span1, 0.03), (side * 0.76, (span0 + span1) / 2, SILL - 0.06), 'silver'), 0.008, 1))
for x in (-0.42, -0.21, 0.0, 0.21, 0.42):
    add(box(f'bellyrib{x}', (0.05, belly_front - belly_rear - 0.3, 0.012), (x, (belly_front + belly_rear) / 2, SILL - 0.079), 'silver'), False)
add(bevel(box('tailshield', (1.05, 0.42, 0.03), (0, REAR + 0.17, SILL + 0.035), 'silver', (-0.5, 0, 0)), 0.008, 1))
for y in AXLES:
    for side in (-1, 1):
        for dy in (-0.11, 0.11):
            add(box(f'arm{y}{side}{dy}', (TRACK - 0.74, 0.05, 0.04), (side * (0.56 + (TRACK - 0.74) / 2), y + dy, HUB_Z - 0.10), 'silver'), False)

# ---- sides: rock sliders, mirrors, handles, shut lines ----------------------------------
for side in (-1, 1):
    y0, y1 = AXLES[0] - TYRE_R - 0.28, AXLES[1] + TYRE_R + 0.28
    add(bevel(box(f'slider{side}', (0.16, y0 - y1, 0.075), (side * (HALF_W + 0.03), (y0 + y1) / 2, SILL - 0.045), 'accent'), 0.022, 3))
    add(bevel(box(f'rocker{side}', (0.03, y0 - y1 + 0.10, 0.17), (side * (HALF_W * 0.968), (y0 + y1) / 2, SILL + 0.095), 'accent'), 0.01, 1))
    add(bevel(box(f'step{side}', (0.13, y0 - y1 - 0.3, 0.02), (side * (HALF_W + 0.07), (y0 + y1) / 2, SILL - 0.005), 'matte'), 0.006, 1))
    add(bevel(box(f'mirrorarm{side}', (0.18, 0.06, 0.05), (side * (HALF_W - 0.01), 0.93, BELT + 0.07), 'gloss'), 0.015, 2))
    add(bevel(box(f'mirror{side}', (0.13, 0.27, 0.22), (side * (HALF_W + 0.12), 0.94, BELT + 0.14), 'paint'), 0.035, 2))
    add(bevel(box(f'mirrorstrip{side}', (0.135, 0.275, 0.03), (side * (HALF_W + 0.12), 0.94, BELT + 0.085), 'gloss'), 0.008, 1))
    add(bevel(box(f'beltline{side}', (0.02, 0.96 - (cab_rear + 0.02), 0.03), (side * (HALF_W * 0.948), (0.96 + cab_rear + 0.02) / 2, BELT + 0.015), 'gloss'), 0.008, 2))
    for y in (0.20, -0.86):
        add(bevel(box(f'handle{side}{y}', (0.014, 0.19, 0.035), (side * (HALF_W - 0.006), y, BELT - 0.105), 'paint'), 0.004, 1))

# ---- the tail: lamps, bumper, skid, the spare -------------------------------------------
for side in (-1, 1):
    # The tail lamp: a tall gloss black housing that wraps the rear corner, seen from behind and from the side.
    # Behind its smoked lens two upright red blades are joined by a bar across the middle (the truck's signature),
    # with a clear reversing prism between them above the bar and a red marker strip down the housing's outer side.
    lean = (0, side * -0.085, 0); cx = side * (HALF_W * 0.868); cz = 0.50
    add(bevel(box(f'tailhouse{side}', (0.175, 0.20, 0.70), (cx, REAR + 0.075, cz), 'gloss', lean), 0.022, 2))
    add(bevel(box(f'taillens{side}', (0.135, 0.012, 0.62), (cx, REAR - 0.028, cz), 'glass', lean), 0.01, 1))
    for off in (-0.036, 0.036):
        add(box(f'tailblade{side}{off}', (0.016, 0.016, 0.52), (cx + off, REAR - 0.034, cz), 'tail', lean), False)
    add(box(f'tailbridge{side}', (0.072, 0.016, 0.026), (cx, REAR - 0.034, cz - 0.02), 'tail', lean), False)
    for z in (0.24, -0.26): add(box(f'tailhook{side}{z}', (0.05, 0.016, 0.018), (cx + side * 0.012, REAR - 0.034, cz + z), 'tail', lean), False)
    add(box(f'reverse{side}', (0.03, 0.014, 0.15), (cx, REAR - 0.033, cz + 0.11), 'silver', lean), False)   # clear, and not a head lamp: it must not light with them
    add(box(f'tailside{side}', (0.012, 0.035, 0.42), (cx + side * 0.094, REAR + 0.04, cz), 'tail', lean), False)
    # A narrow red reflector in the bumper's corner under each lamp.
    add(bevel(box(f'reflector{side}', (0.035, 0.02, 0.13), (side * (HALF_W - 0.13), REAR - 0.052, -0.04), 'tail'), 0.006, 1))
    # The body's colour rises under the quarter glass behind the rear door: a panel leaning in with the cabin's side.
    kick = prism(f'kick{side}', [(PILLAR[0] + 0.10, BELT + 0.02), (PILLAR[1] + 0.08, BELT + 0.165), (REAR + 0.03, BELT + 0.165), (REAR + 0.03, BELT + 0.02)], 0.0, 1.0, 'paint')
    for v in kick.data.vertices:
        skin = HALF_W * (0.935 - 0.10 * (v.co.z - BELT - 0.02))
        v.co.x = side * (skin + (0.004 if v.co.x > 0.5 else -0.03))
    add(bevel(kick, 0.003, 1))
rear_bumper = prism('rearbumper', [(REAR - 0.05, -0.11), (REAR - 0.05, 0.02), (REAR + 0.2, 0.04), (REAR + 0.2, SILL + 0.02), (REAR + 0.02, SILL + 0.02)], -HALF_W - 0.01, HALF_W + 0.01, 'accent')
add(bevel(rear_bumper, 0.03, 3))
add(bevel(box('rearskid', (1.15, 0.05, 0.16), (0, REAR - 0.04, SILL + 0.07), 'silver', (0.25, 0, 0)), 0.02, 2))
# The swing gate: its handle, two hinges on the right, a plate recess, and a stop lamp across its top.
add(bevel(box('gatehandle', (0.035, 0.03, 0.16), (-0.82, REAR - 0.012, 0.22), 'gloss'), 0.01, 2))
for z in (0.02, 0.40):
    add(bevel(box(f'hinge{z}', (0.10, 0.035, 0.05), (HALF_W * 0.86, REAR - 0.012, z), 'gloss'), 0.012, 2))
add(bevel(box('plate', (0.34, 0.012, 0.17), (-0.50, REAR - 0.004, -0.02), 'matte'), 0.01, 1))
add(bevel(box('stoplamp', (0.50, 0.03, 0.022), (0, REAR + 0.085, ROOF - 0.085), 'tail'), 0.008, 2))
# No roof rails: the owner's truck has a clean black roof (his photographs, 8 December 2026).
fin = prism('fin', [(-1.86, ROOF - 0.02), (-1.99, ROOF + 0.075), (-2.14, ROOF - 0.03)], -0.022, 0.022, 'gloss')
add(bevel(fin, 0.008, 1))
for k in (-1, 0, 1): add(bevel(box(f'rearmarker{k}', (0.085, 0.04, 0.022), (k * 0.20, REAR + 0.20, ROOF - 0.045), 'tail'), 0.008, 1))
# The spare under its hard cover: the tyre's edge in black, the cover and its raised middle in the body's colour.
def disc(name, radius, depth, y, mat, segments=28):
    bm = bmesh.new(); bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segments, radius1=radius, radius2=radius, depth=depth,
        matrix=Matrix.Translation((0, y, 0.16)) @ Matrix.Rotation(math.pi / 2, 4, 'X'))
    return new_object(name, bm, mat)
add(bevel(disc('sparetyre', 0.47, 0.30, REAR - 0.02 - 0.15, 'matte'), 0.03, 2))
add(bevel(disc('sparecover', 0.405, 0.05, REAR - 0.02 - 0.315, 'paint'), 0.018, 2))
add(bevel(disc('spareboss', 0.235, 0.03, REAR - 0.02 - 0.345, 'paint', 20), 0.012, 1))

# ---- cabin: dashboard, screens, console, door cards, four seats ---------------------------
# The owner's cockpit photograph, 8 December 2026: an upright dash with a flat top just under the belt, a cluster
# behind a squared wheel, a wide screen standing in the middle over a bank of switches, bronze vents at the dash's
# ends, a tall wide console, and two-tone seats. The driver's eye (OMEGA_EYE in omegaBody.ts) is at his head, so
# from the seat the dash's top, both screens and the wheel's rim show under the screen's view of the bonnet.
DASH_TOP = BELT - 0.025
add(bevel(box('dash', (1.76, 0.38, 0.30), (0, cab_front - 0.23, DASH_TOP - 0.15), 'cabin'), 0.04, 1))
dash_face = cab_front - 0.42                              # the dash's face toward the seats
add(box('dashstrip', (0.60, 0.012, 0.026), (0.47, dash_face - 0.004, DASH_TOP - 0.10), 'bronze'), False)
add(box('dashshelf', (0.64, 0.012, 0.075), (0.47, dash_face - 0.003, DASH_TOP - 0.165), 'trimlight'), False)
for x in (-0.83, 0.83): add(box(f'vent{x}', (0.05, 0.014, 0.17), (x, dash_face - 0.005, DASH_TOP - 0.12), 'bronze'), False)
# The cluster behind the wheel and the wide screen in the middle: a black slab each, its face lit.
for name, x, wide, tall, z in (('cluster', -0.45, 0.31, 0.135, DASH_TOP - 0.035), ('centre', 0.0, 0.40, 0.215, DASH_TOP - 0.045)):
    add(bevel(box(f'{name}slab', (wide, 0.03, tall), (x, dash_face - 0.03, z), 'gloss', (-0.10, 0, 0)), 0.008, 1))
    add(box(f'{name}face', (wide - 0.035, 0.004, tall - 0.035), (x, dash_face - 0.047, z + 0.0015), 'screen', (-0.10, 0, 0)), False)
add(box('toggles', (0.36, 0.06, 0.05), (0, dash_face - 0.02, DASH_TOP - 0.20), 'gloss'), False)
add(box('togglestrip', (0.32, 0.01, 0.012), (0, dash_face - 0.052, DASH_TOP - 0.195), 'silver'), False)
# The console: tall and wide between the front seats, with the shifter on it.
add(bevel(box('console', (0.30, 1.10, 0.42), (0, 0.0, -0.08), 'cabin'), 0.03, 1))
add(box('consoletray', (0.20, 0.42, 0.012), (0, 0.20, 0.134), 'trimlight'), False)
add(bevel(box('shifter', (0.065, 0.11, 0.075), (-0.03, -0.08, 0.165), 'gloss'), 0.015, 1))
add(box('rearconsole', (0.27, 0.55, 0.25), (0, -1.05, -0.16), 'cabin'), False)
# The mirror under the header.
add(box('mirror', (0.25, 0.025, 0.065), (0, 0.52, ROOF - 0.155), 'gloss'), False)
# Door cards: a lighter panel under the glass and an armrest, front and rear on each side; a grab handle on each
# front pillar.
wall = HALF_W - 0.15
for side in (-1, 1):
    for name, y, long in (('front', 0.05, 0.92), ('rear', -1.02, 0.86)):
        add(box(f'card{name}{side}', (0.02, long, 0.26), (side * (wall - 0.012), y, BELT - 0.19), 'trimlight'), False)
        add(bevel(box(f'armrest{name}{side}', (0.085, long * 0.72, 0.055), (side * (wall - 0.05), y - 0.04, BELT - 0.31), 'seat'), 0.015, 1))
    add(box(f'grab{side}', (0.03, 0.03, 0.20), (side * (wall - 0.075), 0.80, BELT + 0.16), 'cabin', (0.55, 0, 0)), False)
for x in (-0.45, 0.45):
    for y in (-0.22, -1.17):
        add(bevel(box(f'squab{x}{y}', (0.52, 0.52, 0.13), (x, y + 0.05, -0.20), 'seat'), 0.05, 1))
        add(bevel(box(f'backrest{x}{y}', (0.50, 0.12, 0.62), (x, y - 0.26, 0.13), 'seat', (-0.13, 0, 0)), 0.05, 1))
        add(bevel(box(f'headrest{x}{y}', (0.25, 0.09, 0.17), (x, y - 0.31, 0.55), 'seat', (-0.13, 0, 0)), 0.035, 1))
        # Two-tone: a lighter middle on the cushion and the backrest, and a small bronze plaque at its top.
        add(box(f'squabmid{x}{y}', (0.30, 0.40, 0.012), (x, y + 0.06, -0.131), 'trimlight'), False)
        add(box(f'backmid{x}{y}', (0.28, 0.012, 0.42), (x, y - 0.198, 0.11), 'trimlight', (-0.13, 0, 0)), False)
        add(box(f'plaque{x}{y}', (0.07, 0.012, 0.022), (x, y - 0.232, 0.375), 'bronze', (-0.13, 0, 0)), False)

# The steering wheel: its own mesh, `omega-steering`, turning about its column. Left-hand drive.
SEAT = Vector((-0.45, -0.27, -0.05))                     # the driver's hips
WHEEL_AT, WHEEL_RAKE, WHEEL_R = Vector((-0.45, 0.16, 0.36)), 0.42, 0.17    # STEERING_PIVOT in omegaGlb.ts
def build_steering():
    axis = Vector((0, -math.cos(WHEEL_RAKE), math.sin(WHEEL_RAKE))); q = axis.to_track_quat('Z', 'Y')
    pieces = []
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, segments=8, radius=0.016)
    bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, 'X'))
    bmesh.ops.translate(bm, verts=bm.verts, vec=(WHEEL_R, 0, 0))
    bmesh.ops.spin(bm, geom=bm.verts[:] + bm.edges[:], cent=(0, 0, 0), axis=(0, 0, 1), angle=math.tau, steps=24, use_merge=True)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    pieces.append(new_object('rim', bm, 'cabin'))
    for a in (0, math.pi, -math.pi / 2):
        pieces.append(box('spoke', (WHEEL_R - 0.03, 0.03, 0.012), ((WHEEL_R / 2 + 0.015) * math.cos(a), (WHEEL_R / 2 + 0.015) * math.sin(a), -0.012), 'cabin', (0, 0, a)))
    pieces.append(bevel(box('hub', (0.13, 0.11, 0.035), (0, 0, -0.012), 'gloss'), 0.012, 1))
    for x in (-0.085, 0.085): pieces.append(box(f'pad{x}', (0.035, 0.05, 0.014), (x, 0, -0.004), 'silver'))
    pieces.append(box('column', (0.055, 0.055, 0.40), (0, 0, -0.22), 'cabin'))
    for p in pieces:
        p.matrix_world = Matrix.Translation(WHEEL_AT) @ q.to_matrix().to_4x4() @ p.matrix_world
        finish(p, False)
    wheel_ = join('omega-steering', pieces)
    wheel_.data.set_sharp_from_angle(angle=0.6)
    return wheel_
steering = build_steering()

shell = join('omega-body', parts)
tris = lambda o: sum(len(p.vertices) - 2 for p in o.data.polygons)
# The booleans leave flat regions cut into many slivers: put coplanar faces back together.
flatten = shell.modifiers.new('planar', 'DECIMATE'); flatten.decimate_type = 'DISSOLVE'; flatten.angle_limit = math.radians(0.05); flatten.delimit = {'MATERIAL', 'SHARP'}
finish(shell, False)
for p in shell.data.polygons:
    if shell.data.materials[p.material_index].name == 'glass': p.use_smooth = False
glass = join('omega-drop-glass', drop_glass)
roof = join('omega-roof', roof_parts)

# ---- a wheel: an all-terrain tyre on a beadlock rim, built once, axle along X -----------
def spin_profile(name, profile, segments, mat):
    """A profile of (radius, x) points turned about the X axis."""
    bm = bmesh.new()
    verts = [bm.verts.new((x, 0, r)) for r, x in profile]
    for a, b in zip(verts, verts[1:]): bm.edges.new((a, b))
    bmesh.ops.spin(bm, geom=bm.verts[:] + bm.edges[:], cent=(0, 0, 0), axis=(1, 0, 0), angle=math.tau, steps=segments, use_merge=True)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return new_object(name, bm, mat)

def build_wheel(radius, width, knobs):
    """From the owner's photograph of his own wheel (8 December 2026): a mud-terrain tyre with square
    shoulders, big staggered blocks across the crown, shoulder blocks of two lengths that run over the
    edge, and slanted lugs down the sidewall; on an 18 inch gloss black rim with a wide beadlock ring
    of eighteen bolts, six twin spokes, six nuts and a small cap."""
    R, W = radius, width / 2
    rim = 0.232            # an 18 inch rim whatever the tyre: a bigger tyre is more sidewall
    tyre = spin_profile('tyre', [
        (rim, -W * 0.80), (rim + 0.025, -W * 0.94), (R * 0.78, -W * 1.03), (R * 0.93, -W * 1.01), (R * 0.985, -W * 0.92), (R, -W * 0.74),
        (R, W * 0.74), (R * 0.985, W * 0.92), (R * 0.93, W * 1.01), (R * 0.78, W * 1.03), (rim + 0.025, W * 0.94), (rim, W * 0.80)], 24, 'tyre')
    pieces = [finish(tyre, False)]
    count = 16 if not knobs else 14
    pitch = R * math.tau / count
    tall = 0.017 if not knobs else 0.045
    def place(b, k, shift):
        b.matrix_world = Matrix.Rotation((k + shift) / count * math.tau, 4, 'X') @ b.matrix_world
        pieces.append(finish(b, False))
    for k in range(count):
        for sgn in (-1, 1):
            half = 0.0 if sgn < 0 else 0.5
            # The crown: two rows of broad blocks, each row half a pitch round from the other, turned a little.
            place(box(f'crown{k}{sgn}', (W * 0.50, pitch * 0.70, tall), (sgn * W * 0.27, 0, R + tall / 2 - 0.004), 'tyre', (0, 0, sgn * 0.08)), k, half)
            # The shoulder: a long block and a short one by turns, standing between the crown's blocks.
            long = (k % 2 == 0)
            wide = W * (0.40 if long else 0.30)
            place(box(f'shoulder{k}{sgn}', (wide, pitch * 0.68, tall + 0.004), (sgn * (W * 0.99 - wide / 2), 0, R + tall / 2 - 0.006), 'tyre'), k, half + 0.5)
            # Over the edge and down the sidewall: a slanted lug under each shoulder block, deeper under the long ones.
            deep = R * (0.135 if long else 0.085) * (1.5 if knobs else 1.0)
            if knobs or long: place(box(f'lug{k}{sgn}', (0.018 if not knobs else 0.05, pitch * 0.50, deep), (sgn * W * 1.005, 0, R * 0.975 - deep / 2), 'tyre', (0, sgn * 0.10, 0)), k, half + 0.5)
    # The rim, on the outer side: a barrel, a dish falling to the hub, and the beadlock ring standing proud of both.
    face = -W * 0.80
    barrel = spin_profile('barrel', [(rim, W * 0.80), (rim - 0.02, W * 0.70), (rim - 0.03, face + 0.05), (rim - 0.012, face + 0.012), (rim, face)], 20, 'wheel')
    pieces.append(finish(barrel, False))
    dish = spin_profile('dish', [(rim - 0.03, face + 0.05), (rim * 0.55, face + 0.115), (0.095, face + 0.10), (0.085, face + 0.055), (0.0, face + 0.055)], 20, 'matte')
    pieces.append(finish(dish, False))
    ring_in, ring_out, proud = rim - 0.028, rim + 0.022, face - 0.014
    ring = spin_profile('beadlock', [(ring_in - 0.004, face + 0.02), (ring_in, proud), (ring_out, proud), (ring_out + 0.005, face + 0.006), (ring_in - 0.004, face + 0.02)], 24, 'gloss')
    pieces.append(finish(ring, False))
    mid = (ring_in + ring_out) / 2
    for k in range(12):
        bolt = spin_profile(f'bolt{k}', [(0.0, proud - 0.007), (0.0075, proud - 0.007), (0.009, proud - 0.001), (0.0, proud - 0.001)], 5, 'wheel')
        bolt.matrix_world = Matrix.Rotation(k / 12 * math.tau, 4, 'X') @ Matrix.Translation((0, 0, mid))
        pieces.append(finish(bolt, False))
    # Six twin spokes, leaning in from the ring to the hub, with a nut between each pair's feet.
    for k in range(6):
        for twin in (-1, 1):
            length = ring_in - 0.075
            spoke = box(f'spoke{k}{twin}', (0.045, 0.030, length), (face + 0.052, twin * 0.034, 0.070 + length / 2), 'wheel', (twin * -0.10, -0.22, 0))
            spoke.matrix_world = Matrix.Rotation(k / 6 * math.tau, 4, 'X') @ spoke.matrix_world
            pieces.append(finish(spoke, False))
        nut = spin_profile(f'nut{k}', [(0.0, face + 0.030), (0.011, face + 0.030), (0.013, face + 0.055), (0.0, face + 0.055)], 6, 'gloss')
        nut.matrix_world = Matrix.Rotation((k + 0.5) / 6 * math.tau, 4, 'X') @ Matrix.Translation((0, 0, 0.070))
        pieces.append(finish(nut, False))
    cap = spin_profile('cap', [(0.0, face + 0.028), (0.040, face + 0.028), (0.048, face + 0.040), (0.048, face + 0.055), (0.0, face + 0.055)], 16, 'gloss')
    pieces.append(finish(cap, False))
    return join('omega-wheel', pieces)

def build_pod(size, width):
    """A rubber-track unit for one hub, axle along X: a belt with cleats round a toothed drive sprocket at the
    hub, an idler at each end of the foot and three bogie wheels between them, on an angled frame."""
    centres = [(0.0, 0.03 * size), (0.52 * size, -0.36 * size), (-0.52 * size, -0.36 * size)]     # (y, z): hub, front foot, rear foot
    r = 0.15 * size
    # The belt's outline: round each centre, joined by straight runs.
    outline = []
    for i in range(3):
        before, at, after = centres[i - 1], centres[i], centres[(i + 1) % 3]
        a0 = math.atan2(at[1] - before[1], at[0] - before[0]) + math.pi / 2
        a1 = math.atan2(after[1] - at[1], after[0] - at[0]) + math.pi / 2
        while a1 > a0: a1 -= math.tau
        for k in range(9):
            a = a0 + (a1 - a0) * k / 8
            outline.append((at[0] + math.cos(a) * r, at[1] + math.sin(a) * r, math.cos(a), math.sin(a)))
    bm = bmesh.new(); thick = 0.04; n = len(outline); ring = []
    for y, z, ny, nz in outline:
        ring.append([bm.verts.new((sx * width / 2, y - ny * t, z - nz * t)) for sx in (-1, 1) for t in (0, thick)])
    for a, b in zip(ring, ring[1:] + ring[:1]):
        for i, j in ((0, 2), (2, 3), (3, 1), (1, 0)): bm.faces.new((a[i], a[j], b[j], b[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    pieces = [finish(new_object('belt', bm, 'tyre'), False)]
    # Cleats along the whole belt.
    length = sum(math.hypot(outline[(i + 1) % n][0] - outline[i][0], outline[(i + 1) % n][1] - outline[i][1]) for i in range(n))
    count, walked, i = int(length / 0.115), 0.0, 0
    for c in range(count):
        target = c * length / count
        while True:
            a, b = outline[i % n], outline[(i + 1) % n]; seg = math.hypot(b[0] - a[0], b[1] - a[1])
            if walked + seg >= target or seg == 0: break
            walked += seg; i += 1
        t = (target - walked) / seg if seg else 0
        y, z = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        ny, nz = a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t
        cleat = box(f'cleat{c}', (width, 0.05, 0.028), (0, y + ny * 0.012, z + nz * 0.012), 'tyre', (math.atan2(nz, ny) - math.pi / 2, 0, 0))
        pieces.append(finish(cleat, False))
    def roller(name, radius, at, mat='wheel', teeth=0):
        o = spin_profile(name, [(0.0, -width * 0.36), (radius * 0.6, -width * 0.36), (radius, -width * 0.30), (radius, width * 0.30), (radius * 0.6, width * 0.36), (0.0, width * 0.36)], 16, mat)
        o.matrix_world = Matrix.Translation((0, at[0], at[1])); pieces.append(finish(o, False))
        for k in range(teeth):
            a = k / teeth * math.tau
            tooth = box(f'{name}tooth{k}', (width * 0.5, 0.03, 0.03), (0, at[0] + math.cos(a) * radius, at[1] + math.sin(a) * radius), 'wheel', (a, 0, 0))
            pieces.append(finish(tooth, False))
    inner = r - thick
    roller('sprocket', inner - 0.015, centres[0], 'wheel', 10)
    roller('idlerfront', inner, centres[1]); roller('idlerrear', inner, centres[2])
    for k in (-1, 0, 1):
        roller(f'bogie{k}', inner * 0.62, (k * 0.25 * size, centres[1][1] - inner * 0.38))
    # The frame: a strut from the hub down to each idler, a beam along the foot, and the hub's carrier.
    for end in (centres[1], centres[2]):
        dy, dz = end[0] - centres[0][0], end[1] - centres[0][1]
        strut = box('strut', (0.07, math.hypot(dy, dz), 0.05), (-width * 0.42, (end[0] + centres[0][0]) / 2, (end[1] + centres[0][1]) / 2), 'gloss', (math.atan2(dz, dy), 0, 0))
        pieces.append(finish(bevel(strut, 0.012, 2), False))
    pieces.append(finish(bevel(box('beam', (0.07, 1.04 * size, 0.06), (-width * 0.42, 0, centres[1][1]), 'gloss'), 0.012, 2), False))
    pieces.append(finish(bevel(box('carrier', (0.12, 0.20, 0.20), (-width * 0.40, 0, centres[0][1]), 'gloss'), 0.03, 2), False))
    return join('omega-pod', pieces)

wheel = build_wheel(TYRE_R if CONFIG != 'tracks' else 0.445, TYRE_W if CONFIG != 'tracks' else 0.36, CONFIG == 'offroad')
pod = build_pod(1.3, TYRE_W + 0.06) if CONFIG == 'tracks' else None
for o in (wheel, pod):
    if o: o.data.set_sharp_from_angle(angle=0.6)     # round things shade round; blocks, lugs and spokes keep their edges

# Stand a copy of the wheel on every hub for the render, and the spare on the tailgate. The game places its own.
shown = []
running = pod or wheel
for y in AXLES:
    for side in (-1, 1):
        w = running.copy(); w.data = running.data; COLLECTION.objects.link(w)
        w.matrix_world = Matrix.Translation((side * TRACK, y, HUB_Z + (0.10 if pod else 0))) @ Matrix.Rotation(0 if side < 0 else math.pi, 4, 'Z')
        shown.append(w)
if pod: pod.hide_render = True
wheel.hide_render = True

def audit(o):
    """Open edges, edges shared by more than two faces, and the signed volume, after welding split corners."""
    bm = bmesh.new(); bm.from_mesh(o.data); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    result = (sum(1 for e in bm.edges if len(e.link_faces) == 1), sum(1 for e in bm.edges if len(e.link_faces) > 2), bm.calc_volume(signed=True)); bm.free()
    return result

def distant(name, target, sides):
    """A distant build (the vehicle pattern's rule 4): its own mesh, not the close one thinned by level. The body's
    skin alone collapsed to `target` triangles, on plain wheels of `sides` sides, as one mesh."""
    whole = body_far.copy(); whole.data = body_far.data.copy(); COLLECTION.objects.link(whole)
    d = whole.modifiers.new('collapse', 'DECIMATE'); d.ratio = min(1.0, target / max(1, tris(whole)))
    finish(whole, False)
    pieces = [whole]
    for y in AXLES:
        for side in (-1, 1):
            bm = bmesh.new(); bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=True, segments=sides, radius1=TYRE_R, radius2=TYRE_R, depth=TYRE_W,
                matrix=Matrix.Translation((side * TRACK, y, HUB_Z)) @ Matrix.Rotation(math.pi / 2, 4, 'Y'))
            pieces.append(new_object('farwheel', bm, 'tyre'))
    bm = bmesh.new(); bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=True, segments=sides, radius1=0.445, radius2=0.445, depth=0.36,
        matrix=Matrix.Translation((0, REAR - 0.02 - 0.18, 0.16)) @ Matrix.Rotation(math.pi / 2, 4, 'X'))
    pieces.append(new_object('farspare', bm, 'tyre'))
    whole = join(name, pieces)
    whole.hide_render = True
    return whole
lod1, lod2 = distant('omega-lod1', 2150, 12), distant('omega-lod2', 380, 6)
print('OMEGA audit body skin alone: open edges %d, edges shared by more than two faces %d, signed volume %.4f' % audit(body_far))
for o in (shell, glass, roof, steering, wheel, lod1, lod2) + ((pod,) if pod else ()):
    print(f'OMEGA audit {o.name}: {tris(o)} triangles, open edges %d, edges shared by more than two faces %d, signed volume %.4f' % audit(o))
close = tris(shell) + len(AXLES) * 2 * tris(pod or wheel)
print(f'OMEGA {CONFIG}: close level {close} triangles (body {tris(shell)}, each wheel or pod {tris(pod or wheel)}), lod1 {tris(lod1)}, lod2 {tris(lod2)}')
print(f'OMEGA {CONFIG}: body {tris(shell)} triangles, wheel {tris(wheel)} triangles, pod {tris(pod) if pod else 0} triangles, images {len(bpy.data.images)}')

# ---- export: meshes only, no images -----------------------------------------------------
bpy.ops.object.select_all(action='DESELECT')
for o in (shell, glass, roof, steering, wheel, lod1, lod2) + ((pod,) if pod else ()): o.select_set(True)
wheel.hide_render = False
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, f'omega-{CONFIG}.glb'), export_format='GLB', use_selection=True, export_materials='EXPORT',
    export_image_format='NONE', export_texcoords=False, export_normals=True, export_apply=True, export_yup=True, export_cameras=False, export_lights=False)
wheel.hide_render = True

# ---- preview renders ------------------------------------------------------------------
# The driver, for the picture only: the gecko's posed parts from his own script's Blender file (--driver <file>).
if RENDER and arg('--driver'):
    with bpy.data.libraries.load(arg('--driver')) as (src, dst): dst.objects = [n for n in src.objects if n.startswith('gecko-')]
    for o in dst.objects:
        if o is None: continue
        COLLECTION.objects.link(o); o.matrix_world = Matrix.Translation(SEAT) @ o.matrix_basis
if RENDER:
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE'
    scene.render.resolution_x, scene.render.resolution_y = 1280, 800
    scene.view_settings.view_transform = 'AgX' if 'AgX' in [v.name for v in bpy.types.ColorManagedViewSettings.bl_rna.properties['view_transform'].enum_items] else 'Filmic'
    try: scene.eevee.use_raytracing = True
    except Exception: pass
    world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True
    nt = world.node_tree; bg = nt.nodes['Background']
    sky = nt.nodes.new('ShaderNodeTexSky')
    try: sky.sky_type = 'HOSEK_WILKIE'
    except Exception: pass
    for name, value in (('sun_direction', Vector((-0.5, 0.55, 0.67)).normalized()), ('sun_elevation', math.radians(42)), ('sun_rotation', math.radians(140)), ('turbidity', 2.5)):
        try: setattr(sky, name, value)
        except Exception: pass
    nt.links.new(sky.outputs['Color'], bg.inputs['Color']); bg.inputs['Strength'].default_value = 1.0
    ground = box('ground', (120, 120, 0.1), (0, 0, GROUND - 0.05), 'matte')
    gm = material('floor', (0.16, 0.15, 0.14), 0.9); ground.data.materials.clear(); ground.data.materials.append(gm)
    sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = 4.5; sun.angle = 0.25
    so = bpy.data.objects.new('sun', sun); COLLECTION.objects.link(so); so.rotation_euler = (math.radians(48), 0, math.radians(-140))
    fill = bpy.data.lights.new('fill', 'AREA'); fill.energy = 900; fill.size = 9
    fo = bpy.data.objects.new('fill', fill); COLLECTION.objects.link(fo); fo.location = (-7, 6, 4.5)
    cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); COLLECTION.objects.link(co); scene.camera = co
    SHOTS = arg('--shots', '1,2,3,4,5,6,7,8,9,a,b,c,d,e').split(',')
    def shoot(name, at, look, lens=40, open_top=False):
        if name[0] not in SHOTS: return
        # Open: the panels and their spines are off, and the door and tailgate glass is down.
        roof.hide_render = open_top
        glass.matrix_world = Matrix.Translation((0, 0, -DROP if open_top else 0))
        co.location = at; cam.lens = lens
        co.rotation_euler = (Vector(look) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(OUT, f'{CONFIG}-{name}{TAG}.png'); bpy.ops.render.render(write_still=True)
    mid = (FRONT + REAR) / 2
    # The owner's photograph: low, off the front left corner.
    shoot('1-front', (-3.6, 6.2, -0.15), (0.15, 0.9, -0.05), 38)
    shoot('2-rear', (4.2, REAR - 5.2, 0.5), (0, mid - 0.4, 0.0), 40)
    shoot('3-side', (-9.0, mid, 0.1), (0, mid, 0.0), 60)
    shoot('4-wheel', (-2.5, AXLES[0] + 1.25, -0.35), (-1.0, AXLES[0], -0.42), 50)
    shoot('5-above', (-3.4, 3.6, 4.2), (0, -0.3, 0.3), 40)
    shoot('6-open', (-3.4, 3.6, 4.2), (0, -0.3, 0.3), 40, True)
    shoot('7-openside', (-7.5, mid - 2.5, 2.6), (0, mid, 0.3), 55, True)
    shoot('8-openrear', (3.6, REAR - 4.6, 2.4), (0, mid - 0.2, 0.3), 40, True)
    shoot('c-tail', (2.4, REAR - 3.0, 0.35), (0.55, REAR, 0.35), 55)
    shoot('d-under', (-3.2, 4.6, -0.78), (0, 0.6, -0.35), 40)
    shoot('e-bar', (-0.9, FRONT + 2.2, 0.55), (0, FRONT, 0.33), 60)
    shoot('s-seat', (-0.45, -0.16, 0.72), (-0.45, 3.0, 0.62), 15)
    shoot('t-seatopen', (-0.45, -0.16, 0.72), (-0.30, 3.0, 0.95), 15, True)
    shoot('9-driver', (-1.15, 3.7, 1.05), (-0.45, -0.2, 0.62), 80, True)
    shoot('a-driverside', (-3.7, -0.05, 0.95), (-0.45, -0.1, 0.55), 90, True)
    shoot('b-drivertop', (-2.3, -1.9, 2.7), (-0.4, 0.0, 0.45), 70, True)
print('OMEGA done')
