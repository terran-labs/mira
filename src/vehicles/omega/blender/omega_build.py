# The Omega's body, sculpted in Blender and exported as a mesh with no textures (issue 451).
#
#   blender -b --python src/vehicles/omega/blender/omega_build.py -- --out <dir> [--render] [--config stock|offroad|tracks|6x6]
#       [--shots 1,2,...] [--paint '#rrggbb'] [--accent '#rrggbb'] [--tag text] [--pod pod.glb] [--driver gecko.blend]
#
# The owner, 8 December 2026, of the first body, which was plain boxes: "These look like they're
# made out of Legos." And then: "you are authorized to pre-generate meshes and ship those meshes
# as the vehicle bodies in the game. Textures need to be procedural though."
#
# The truck is the owner's own: a 2024 SUV in Neptune Blue Matte, measured from his photographs
# (8 December 2026) and the published size (4.999 m long without the spare, 2.197 m wide without
# mirrors, 1.976 m tall, 3.218 m wheelbase). The game's wheels set the width and the wheelbase:
# the hubs stand where omegaChassis.ts and Omega.ts put them, so the arches fit the wheels drawn.
#
# How the body is made (the owner, after beta v26.12.812: no cut may land on a smooth door). The
# earlier body was one smooth skin with wells, cabin and windows cut out by booleans, which pinched
# the shading and twice destroyed the body. Now every painted panel is its own quad grid laid over
# one flank surface: the fenders, the doors, the quarters, the bonnet, the fascia, the tailgate and
# the roof. An opening is part of a panel's outline, never a hole cut in it: a wheel arch is the
# lower edge of a fender or a door rising over the wheel, a window is the space between pillars, a
# roof bay is cells of the roof's grid left out. Panels meet on real seams, each edge rolled in so
# the seam reads as a shut line. There are no booleans anywhere in this script.
#
# Frame in Blender: +X right, +Y forward, +Z up, metres. The exporter turns that into the game's
# (+X right, +Y up, -Z forward). The origin is the vehicle's: 0.95 m above the ground.
#
# Material slots are names only. The game maps each to its own procedural shading
# (omegaBody.ts glbMaterial): paint, accent (the cladding, the player's accent colour), gloss (black trim),
# matte (liners, plastic), silver, glass, head, amber, fog, tail, tyre, wheel, cabin, seat, trimlight,
# bronze, screen, mirror (a mirror's face). The colours given here are for the preview render.
import bpy, bmesh, math, sys, os
from mathutils import Vector, Matrix, Euler
import numpy as np

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default
OUT = arg('--out', '/tmp/mira451-omega')
CONFIG = arg('--config', 'stock')
RENDER = '--render' in argv
POD_FILE = arg('--pod')
os.makedirs(OUT, exist_ok=True)

# ---- the running gear, as the game has it (omegaChassis.ts OMEGA_BUILDS, Omega.ts) --------------
# Hubs: x = OMEGA.track 0.93 + the build's outset; at rest 0.48 m below the origin less the lift; full
# bump half the travel above rest. A wheel is drawn 0.47 m in radius times the build's tyre size.
# The tracks build's body is the large-tyre build's (BODY_GEAR offroad) with the owner's chamfer (8 December 2026:
# "increase the cut angle on the fenders so that the primary upper chamfer continues down through the bottom of
# the body"): each arch's ends run on down at their own angle (see CHAMFER below), and the rocker, the sliders, the
# sill plates and the bumpers' corners end on those lines, so the pods tuck in where the wheels were.
PODS = CONFIG == 'tracks'
BODY_GEAR = 'offroad' if PODS else CONFIG
GROUND = -0.95
STRETCH = 1.30 if CONFIG == '6x6' else 0.0
# The 6x6's two rear axles stand 1.09 m apart (the owner, 8 December 2026: a tighter tandem in one shared well),
# about the middle of the game's old pair (-1.55, -2.85): 7 cm between the tyres at rest.
# The hubs stand in the measured arches (the standing rule: the game's positions follow the mesh). The rear
# hub is 14 cm behind the game's old -1.55. The 6x6's two rear axles stand 1.09 m apart (a tight tandem in
# one shared well, the owner, 8 December 2026), the leading one where the stock rear axle is.
AXLES = [1.60, -1.694] if CONFIG != '6x6' else [1.60, -1.694, -2.784]
HUB_X = 0.93 + {'stock': 0.0, 'offroad': 0.14, '6x6': 0.02}[BODY_GEAR]
LIFT = {'stock': 0.0, 'offroad': 0.18, '6x6': 0.04}[BODY_GEAR]
TRAVEL = {'stock': 0.36, 'offroad': 0.50, '6x6': 0.40}[BODY_GEAR]
REST_HUB = -0.48 - LIFT
BUMP_HUB, DROOP_HUB = REST_HUB + TRAVEL / 2, REST_HUB - TRAVEL / 2
WHEEL_R = 0.47 * {'stock': 1.0, 'offroad': 1.45, '6x6': 1.08}[BODY_GEAR]
WHEEL_HW = {'stock': 0.20, 'offroad': 0.25, '6x6': 0.20}[BODY_GEAR]   # half the drawn tyre's width, with room
# Steering (shared/omegaParams.ts defaults): fronts 32 degrees, rears 9, and crab steer adds 22 to every wheel.
# The wells' inner walls clear those; the measured arches themselves allow less (the audit reports how much).
FRONT_YAW, REAR_YAW = math.radians(32 + 22), math.radians(9 + 22)
ARCH_TRAVEL = {'stock': 0.0, 'offroad': 0.10, '6x6': 0.0}[BODY_GEAR]     # upward travel an arch is grown to allow, beyond the measured one
# The mesh's own wheel (scaled by the game to WHEEL_R) and where its preview copies stand.
TYRE_R = {'stock': 0.445, 'offroad': 0.645, 'tracks': 0.445, '6x6': 0.48}[CONFIG]
TYRE_W = {'stock': 0.36, 'offroad': 0.46, 'tracks': 0.36, '6x6': 0.37}[CONFIG]
# The tracks build stands on the shared track pod (src/vehicles/tracks/blender/track_pod.py) in the owner's stance A
# (8 December 2026): 1.65 m over its belt, drawn 1.177 times its modelled length and height and 1.0 times its width;
# all four steering 15 degrees each way, the fronts one way and the rears the other; 0.15 m of upward travel; 0.05 m
# clear of the body. The hubs were solved against this body by src/vehicles/tracks/blender/track_stance.py.
#   POD_GROUND: the ground at rest in this frame. The game stands today's tracks build on z -1.337 (its hub 0.48 below
#   the origin less its 0.22 lift, on pods 0.49 x 1.3 in radius: omegaChassis.ts, Omega.ts); POD_LIFT is how much
#   higher the new stance stands than that.
#   POD_HUB_Z: the pod's hub stands 0.459 m over its belt's foot as modelled.
POD_LENGTH, POD_SCALE, POD_STEER, POD_UP, MARGIN = 1.65, 1.177, 15.0, 0.15, 0.05
POD_LIFT = 0.0
POD_GROUND = -1.337 - POD_LIFT
POD_HUB_Z = POD_GROUND + 0.459 * POD_SCALE
POD_HUB_X = 0.93                  # the stock wheels' track: the least that clears is 0.81, set by the rear pods (track_stance.py, 9 December 2026)

# ---- the body's measurements (metres) -------------------------------------------------------
# Every dimension here was measured on the real SUV, 8 December 2026, and is typed in as a number: nothing
# outside this file is read. The owner's own photographs decide anything particular to his truck: paint,
# trim colours, the spare's cover, the wheels.
W = 1.02                          # the doors at their fullest line; the fenders and quarters swell 5 cm more
FRONT, REAR = 2.49, -2.495 - STRETCH
BUMPER_Y = 2.46                   # the front bumper's face (the plate's mount stands to FRONT)
FACE_Y, XF = 2.41, 0.57           # the lamp bar's face, flat across the middle of the nose
# The nose in plan at the bar's height, measured: the side turns in from y 2.05 to the face, round and wide.
NOSE_PLAN = [(2.05, W), (2.15, 1.0), (2.20, 0.925), (2.25, 0.825), (2.30, 0.73), (2.35, 0.64), (FACE_Y, XF)]
CHAMFER_Y = NOSE_PLAN[0][0]
Y_GATE = REAR + 0.105             # the tailgate's face; the bumper stands behind it
RC = 0.06                         # the rear corner's radius in plan, where the lamp turns round it
SILL, Z_BC, ROCKER_LO = -0.55, -0.38, -0.61   # the floor; the foot of the paint on the doors; the cladding's foot
BELT, KICK = 0.465, 0.53          # the side glass's foot (the window seal); the quarter glass's foot
BUMPER_TOP, REAR_BUMPER_TOP = 0.0, 0.008
BAR_LO, BAR_HI = 0.05, 0.236      # the lamp bar's housing, under the bonnet's brow
HOOD_Y0 = 1.12                    # the bonnet's rear edge, at the foot of the screen
SCREEN = ((1.12, 0.50), (0.715, 0.915))      # the screen's foot and head (y, z)
ROOF_Y0 = 0.72                    # the roof's front edge, over the screen's head
Y_SPOIL = REAR + 0.345            # the roof's rear lip; the tailgate glass leans forward under it
Q_REAR = REAR + 0.395             # the quarter glass's rear edge
Q_END = Y_GATE + RC + 0.025       # where the quarter panel meets the lamp, which wraps 2.5 cm round the side
GATE_TOP = 0.52                   # the tailgate's paint below its glass
# The roof (the owner's photographs 07, 09, 15, 22, and his words): four Sky Panels the same size with the
# fixed bow between the pairs. The bow stands where it was measured, y -0.217 to -0.317; the real bays
# are unequal (0.88 m front, 0.74 m rear), and here both are 0.837 m, as the owner asked.
BOW = (-0.217, -0.317)
BAYS = [(BOW[0] + 0.837, BOW[0]), (BOW[1], BOW[1] - 0.837)]
SIDE_LO = 0.30                    # below this a side panel's rows bend over an arch; above it they are level
CREASE = 0.40                     # the shoulder line along the doors and quarters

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
    'paint': material('paint', (0.062, 0.108, 0.142), 0.52, 0.5),     # Neptune Blue Matte: a grey steel blue, satin
    'gloss': material('gloss', (0.006, 0.006, 0.007), 0.12, 0.0),
    'accent': material('accent', (0.006, 0.006, 0.007), 0.12, 0.0),   # the cladding: arch flares, bumpers, sliders, rockers. The player's accent colour; gloss black by default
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
    'mirror': material('mirror', (0.78, 0.80, 0.84), 0.05, 1.0),          # a door mirror's face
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
    """An outline in the side view carried across the body through every x in `xs`; `shape(x, y, z)` moves a point."""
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

def smooth(x, a, b):
    t = min(1.0, max(0.0, (x - a) / (b - a))); return t * t * (3 - 2 * t)
def lerp(a, b, t): return a + (b - a) * t

def hermite(points, x):
    """A smooth curve through (x, y) points sorted by x (Catmull-Rom tangents, clamped at the ends)."""
    if x <= points[0][0]: return points[0][1]
    if x >= points[-1][0]: return points[-1][1]
    for k in range(len(points) - 1):
        (x0, y0), (x1, y1) = points[k], points[k + 1]
        if x <= x1: break
    def slope(i):
        a, b = points[max(0, i - 1)], points[min(len(points) - 1, i + 1)]
        return (b[1] - a[1]) / (b[0] - a[0])
    h = x1 - x0; t = (x - x0) / h; m0, m1 = slope(k) * h, slope(k + 1) * h
    return (2 * t ** 3 - 3 * t ** 2 + 1) * y0 + (t ** 3 - 2 * t ** 2 + t) * m0 + (-2 * t ** 3 + 3 * t ** 2) * y1 + (t ** 3 - t ** 2) * m1

def surface(name, P, mat, hint, roll=0.0, edges='lrbt', sharp_rows=(), sharp_cols=(), skip=None, mats=None):
    """A quad grid from P[i][j] (columns of rows of points). `hint(p)` points outward, so every face's
    normal does. `roll` turns the named boundary rows and columns (left, right, bottom, top) in by that
    much, so the panel's edge reads as a shut line. `skip(i, j)` leaves a cell out (a roof bay)."""
    nc, nr = len(P), len(P[0])
    P = [[Vector(p) for p in col] for col in P]
    if roll:
        Q = [[p.copy() for p in col] for col in P]
        for i in range(nc):
            for j in range(nr):
                if not ((i == 0 and 'l' in edges) or (i == nc - 1 and 'r' in edges) or (j == 0 and 'b' in edges) or (j == nr - 1 and 't' in edges)): continue
                du = P[min(i + 1, nc - 1)][j] - P[max(i - 1, 0)][j]
                dv = P[i][min(j + 1, nr - 1)] - P[i][max(j - 1, 0)]
                n = du.cross(dv)
                if n.length < 1e-9: continue
                n.normalize()
                if n.dot(Vector(hint(P[i][j]))) < 0: n = -n
                Q[i][j] = P[i][j] - n * roll
        P = Q
    bm = bmesh.new()
    V = [[bm.verts.new(p) for p in col] for col in P]
    for i in range(nc - 1):
        for j in range(nr - 1):
            if skip and skip(i, j): continue
            f = bm.faces.new((V[i][j], V[i + 1][j], V[i + 1][j + 1], V[i][j + 1]))
            if mats: f.material_index = mats(i, j)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.normal_update()
    if sum(f.normal.dot(Vector(hint(f.calc_center_median()))) * f.calc_area() for f in bm.faces) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    for j in sharp_rows:
        for i in range(nc - 1):
            e = bm.edges.get((V[i][j], V[i + 1][j])) if V[i][j].is_valid and V[i + 1][j].is_valid else None
            if e: e.smooth = False
    for i in sharp_cols:
        for j in range(nr - 1):
            e = bm.edges.get((V[i][j], V[i][j + 1])) if V[i][j].is_valid and V[i][j + 1].is_valid else None
            if e: e.smooth = False
    return new_object(name, bm, mat)

def sweep(name, frames, profile, mat, caps=True, mats=None):
    """A closed profile [(u, v)] carried through frames [(origin, U, V)]: ring k is origin + U u + V v.
    Capped at both ends into a closed solid, normals outward."""
    bm = bmesh.new()
    rings = [[bm.verts.new(Vector(o) + Vector(U) * u + Vector(Vv) * v) for u, v in profile] for o, U, Vv in frames]
    n = len(profile)
    for a, b in zip(rings, rings[1:]):
        for i in range(n):
            f = bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
            if mats: f.material_index = mats(i)
    if caps: bm.faces.new(rings[0]); bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return new_object(name, bm, mat)

def plan_frames(path, side_up=(0, 0, 1)):
    """Frames along a path in plan [(x, y, z)]: origin, the outward normal (to the right of travel), up.
    Corners are mitred so a profile keeps its width round them."""
    out = []
    for k, p in enumerate(path):
        p = Vector(p)
        t0 = (p - Vector(path[k - 1])) if k > 0 else (Vector(path[1]) - p)
        t1 = (Vector(path[k + 1]) - p) if k < len(path) - 1 else t0
        t0.z = t1.z = 0; t0.normalize(); t1.normalize()
        n0, n1 = Vector((t0.y, -t0.x, 0)), Vector((t1.y, -t1.x, 0))
        n = (n0 + n1); n.normalize()
        n = n / max(0.3, n.dot(n0))
        out.append((p, n, Vector(side_up)))
    return out

def mirrored(make):
    """Call `make(side)` for the left (-1) and the right (1)."""
    return [make(-1), make(1)]

PARTS = []           # every part of the close body, before they are joined: (name, object)
def add(o, weighted=True, flat=False, sharp=None):
    finish(o, weighted, flat)
    if sharp is not None: o.data.set_sharp_from_angle(angle=sharp)
    PARTS.append(o); return o
SMOOTH = math.radians(30)     # a painted surface shades smooth across less than this, and keeps a crisp edge beyond

# ---- the body's shapes ------------------------------------------------------------------
# The quarter in plan toward the tail, measured: 1.07 over the wheel, tapering to 0.948 where the lamp begins.
REAR_PLAN = [(Q_END, 0.948), (REAR + 0.245, 0.975), (REAR + 0.295, 1.008), (REAR + 0.345, 1.035), (REAR + 0.445, 1.07)]
def X(y):
    """Half the body's width at its fullest line, in plan: the side, turning in round the nose and the tail
    (the quarter's own swell is added by quarter_bulge, and taken out here so the two meet the measured plan)."""
    if y > CHAMFER_Y: return hermite(NOSE_PLAN, min(y, FACE_Y))
    if y < REAR + 0.445: return hermite(REAR_PLAN, max(y, Q_END)) - quarter_bulge(y)
    return W
def XQ(y): return X(y) + quarter_bulge(y)
# How far the flank stands in from its fullest line at a height: tucked under at the sill, fullest at the
# hubs' height, a crisp shoulder line along the doors, then leaning in to the belt and the greenhouse.
LOWER = [(-0.62, 0.18), (-0.50, 0.135), (-0.40, 0.09), (-0.30, 0.055), (-0.20, 0.031), (-0.10, 0.008), (0.03, 0.0), (0.20, 0.006), (0.30, 0.016), (0.35, 0.028), (CREASE, 0.043)]
UPPER = [(CREASE, 0.043), (0.43, 0.072), (0.45, 0.093), (BELT, 0.118), (KICK, 0.14), (0.60, 0.16)]
def d(z): return hermite(LOWER, z) if z <= CREASE else hermite(UPPER, z)
def glass_x(z): return 0.895 - 0.100 * (z - BELT) / 0.41      # the side glass, leaning in to the roof (0.895 to 0.795)

# The roof in side view: one curve from the screen's head to the spoiler's lip, highest over the rear doors
# (the owner's photographs 23, 34 and 35, and his words: "one continuous curve through the roof").
# The roof's measured top line: 0.945 at the header, highest (0.995) over the rear doors, 0.948 at the lip.
# Taken as a share of the roof's length, so the 6x6's longer roof keeps the same curve.
CROWN = [(0.0, 0.945), (0.094, 0.960), (0.164, 0.970), (0.251, 0.982), (0.425, 0.993), (0.53, 0.995), (0.634, 0.990), (0.739, 0.982), (0.843, 0.972), (0.948, 0.958), (1.0, 0.948)]
STOCK_SPAN = 2.87                 # the stock roof's length; the 6x6 keeps its front half and stretches the rest
def crown(y):
    d_ = ROOF_Y0 - y; span = ROOF_Y0 - Y_SPOIL; peak = 0.53 * STOCK_SPAN
    u = d_ / STOCK_SPAN if d_ <= peak else 0.53 + 0.47 * (d_ - peak) / (span - peak)
    return hermite(CROWN, min(1.0, max(0.0, u)))
def GT(y): return crown(y) - 0.115          # the side glass's head, under the roof's rolled edge

# ---- wheel arches -----------------------------------------------------------------------------
# Each arch is a curve in the side view, from its rear foot over the wheel to its front foot. Its top
# clears the tyre at full bump and its legs clear a tyre turned to full lock (FRONT_YAW, REAR_YAW), for a
# truck on wheels; on tracks it clears the whole sweep of a pod. The flares are squared, as the truck's are.
def rounded(poly, r, steps=6):
    """A polyline with its inner corners rounded off by quadratic curves of size r."""
    out = [poly[0]]
    for k in range(1, len(poly) - 1):
        p0, p1, p2 = Vector(poly[k - 1]), Vector(poly[k]), Vector(poly[k + 1])
        a = p1 + (p0 - p1).normalized() * min(r, (p0 - p1).length / 2)
        b = p1 + (p2 - p1).normalized() * min(r, (p2 - p1).length / 2)
        for s in range(steps + 1):
            t = s / steps
            out.append(tuple((1 - t) ** 2 * a + 2 * (1 - t) * t * p1 + t ** 2 * b))
    out.append(poly[-1])
    return out

# The arch openings measured on the real truck: (y from the hub, z) round each opening from its rear foot to its
# front foot. The front opening is flat-topped at 0.083 and its front leg ends on the bumper's top; the rear's
# top is 0.125 and its rear leg ends on the rear bumper. The flares stand 10 cm round them, out to 1.108.
FRONT_OPEN = [(-0.55, -0.378), (-0.511, -0.271), (-0.461, -0.169), (-0.411, -0.080), (-0.361, 0.001), (-0.311, 0.067), (-0.261, 0.083),
              (0.0, 0.080), (0.24, 0.072), (0.289, 0.039), (0.339, -0.003), (0.41, -0.006)]
REAR_OPEN = [(-0.459, -0.012), (-0.359, -0.012), (-0.309, 0.028), (-0.259, 0.088), (-0.209, 0.123), (-0.159, 0.125), (0.0, 0.122), (0.241, 0.118),
             (0.291, 0.095), (0.341, 0.024), (0.391, -0.059), (0.441, -0.15), (0.491, -0.242), (0.541, -0.37), (0.564, -0.378)]
def grow(points, hub_y, hub_z, travel):
    """The measured opening, pushed out round the hub only where this build's tyre at rest (plus `travel` up,
    plus 3 cm) would reach it; elsewhere it is the measured line."""
    out = []
    for y, z in points:
        v = Vector((0, y - hub_y, z - hub_z)); d_ = v.length
        need = WHEEL_R + 0.03 + travel * max(0.0, v.z / d_)
        if d_ < need: v = v * (need / d_)
        out.append((hub_y + v.y, hub_z + v.z))
    out.sort()
    return out
def detail(points, steps=3):
    """More points along a polyline, for the flares and the panels' columns."""
    out = [points[0]]
    for (y0, z0), (y1, z1) in zip(points, points[1:]):
        out += [(lerp(y0, y1, k / steps), lerp(z0, z1, k / steps)) for k in range(1, steps + 1)]
    return out
def arch_for(axles, front):
    if front: pts = [(AXLES[0] + dy, z) for dy, z in FRONT_OPEN]
    else:
        lead, trail = max(axles), min(axles)
        pts = [(trail + dy, z) for dy, z in REAR_OPEN if dy < 0] + [(lead + dy, z) for dy, z in REAR_OPEN if dy >= 0]
    curve = []
    for a_ in axles:
        part = [(y, z) for y, z in pts if (len(axles) == 1 or (y < (max(axles) + min(axles)) / 2) == (a_ == min(axles)))]
        curve += grow(part, a_, REST_HUB, ARCH_TRAVEL)
    curve.sort()
    curve = [(y, z) for y, z in curve if Q_END < y < FACE_Y - 0.03]
    return {'axle': sum(axles) / len(axles), 'curve': curve, 'top': max(z for _, z in curve), 'front': front}
ARCHES = [arch_for([AXLES[0]], True), arch_for(AXLES[1:], False)]

# ---- the chamfer (the tracks build) ------------------------------------------------------------------------
# Each arch's two ends carried on down as straight lines, at the angle of the arch's last CHAMFER_RUN of curve, to
# below the body. The arch curves themselves are untouched, so no painted panel moves: the lines only decide where
# the black lower body ends (the rocker, the sliders, the sill plates, the bumpers' corners) and where the flares and
# the wells' liners run on to. A line is (y, z) at the arch's end, metres along the truck per metre down, and which
# way it runs as it falls (-1 toward the tail, +1 toward the nose).
CHAMFER = PODS
CHAMFER_RUN = 0.20
CHAMFER_FLOOR = SILL - 0.05       # the lines' liners and walls stop here, under the sill plates
CHAMFER_X = 0.75                  # the inner wall behind a line's opening, under the doors: clear of a pod's swing
def chamfer_line(curve, front_end):
    pts = curve[::-1] if front_end else curve
    end = pts[0]; run = 0.0
    for a, b in zip(pts, pts[1:]):
        step = math.dist(a, b)
        if run + step >= CHAMFER_RUN:
            t = (CHAMFER_RUN - run) / step; up = (lerp(a[0], b[0], t), lerp(a[1], b[1], t)); break
        run += step
    else: up = pts[-1]
    return (end[0], end[1], abs(end[0] - up[0]) / max(1e-6, up[1] - end[1]), 1 if front_end else -1)
def line_y(line, z):
    """Where a chamfer line is at height z (z below its top end)."""
    y0, z0, k, s_ = line; return y0 + s_ * k * (z0 - z)
def line_z(line, y):
    """How high a chamfer line is at y (y beyond its top end)."""
    y0, z0, k, s_ = line; return z0 - (y - y0) * s_ / k
if CHAMFER:
    for a in ARCHES: a['lines'] = (chamfer_line(a['curve'], False), chamfer_line(a['curve'], True))
    DOOR_FRONT, DOOR_REAR = ARCHES[0]['lines'][0], ARCHES[1]['lines'][1]       # the lines either side of the doors
    NOSE_LINE, TAIL_LINE = ARCHES[0]['lines'][1], ARCHES[1]['lines'][0]         # the lines through the bumpers' corners
    for nm, l_ in (('front arch, rear end', DOOR_FRONT), ('front arch, front end', NOSE_LINE), ('rear arch, rear end', TAIL_LINE), ('rear arch, front end', DOOR_REAR)):
        print(f'OMEGA {CONFIG} chamfer: {nm} at y {l_[0]:+.3f} z {l_[1]:+.3f}, {l_[2]:.2f} m along per m down; at the rocker\'s foot (z {ROCKER_LO}) y {line_y(l_, ROCKER_LO):+.3f}')
def line_points(line, z_lo, y_lo=-9.0, y_hi=9.0, step=0.04):
    """Points down a chamfer line from just below its top end to z_lo, kept within y_lo..y_hi."""
    y0, z0 = line[0], line[1]; n = max(1, int((z0 - z_lo) / step))
    pts = [(line_y(line, z0 - (z0 - z_lo) * k / n), z0 - (z0 - z_lo) * k / n) for k in range(1, n + 1)]
    return [p for p in pts if y_lo < p[0] < y_hi]

def arch_z(y):
    """How high the body's lower edge rises over a wheel at y: the highest arch there, or -inf."""
    best = -1e9
    for a in ARCHES:
        c = a['curve']
        if not (c[0][0] <= y <= c[-1][0]): continue
        for (y0, z0), (y1, z1) in zip(c, c[1:]):
            if y0 <= y <= y1 and y1 > y0: best = max(best, z0 + (z1 - z0) * (y - y0) / (y1 - y0))
    return best
def base(y):
    """The body's lower edge away from the arches: the bumpers at the ends, the rocker between."""
    if y > max(a['curve'][-1][0] for a in ARCHES): return BUMPER_TOP - 0.005
    if y < min(a['curve'][0][0] for a in ARCHES): return REAR_BUMPER_TOP
    return Z_BC
def lower_edge(y): return max(base(y), arch_z(y))

def columns(y0, y1, step=0.075, extra=()):
    """Column positions from y0 to y1 (either way round): even steps, every arch curve point between them,
    a column 9 mm in from each end for the rolled edge, and any `extra`."""
    lo, hi = min(y0, y1), max(y0, y1)
    ys = {lo, hi, lo + 0.009, hi - 0.009}
    n = max(2, int((hi - lo) / step))
    ys.update(lo + (hi - lo) * k / n for k in range(n + 1))
    for a in ARCHES:
        for y, z in a['curve']:
            if lo + 0.02 < y < hi - 0.02: ys.add(y)
    ys.update(e for e in extra if lo <= e <= hi)
    ys = sorted(ys)
    clean = [ys[0]]
    for y in ys[1:]:
        if y - clean[-1] > 0.006: clean.append(y)
    if clean[-1] != hi: clean[-1] = hi
    return clean if y1 > y0 else clean[::-1]

def tyre_reach(z):
    """How far along the truck from its hub a tyre at rest reaches at height z."""
    h = abs(z - REST_HUB)
    return math.sqrt(max(0.0, WHEEL_R ** 2 - h * h)) if h < WHEEL_R else 0.0
# The housing wraps round to the side as far back as y 2.10, or less where a big tyre turned to full lock reaches.
HOUSING_Y = next(y for y in (2.10, 2.15, 2.20, 2.25, 2.30) if math.hypot(X(y) - HUB_X, y - AXLES[0]) > tyre_reach(BAR_LO) + 0.07)

# ---- side panels: front fender, two doors, rear quarter -----------------------------------------
# The shut lines (the owner's photographs 23, 28 and 35): the front door from the fender's rear edge to the
# pillar between the doors; the rear door to just behind its glass, its lower rear corner round the arch.
FRONT_DOOR, REAR_DOOR = (0.972, -0.18), (-0.19, -1.11)
FENDER_REAR, QUARTER_FRONT = 0.978, -1.116
def te(y):
    """The bonnet's side seam on the fender: at the belt by the screen, falling to the bar's top at the nose."""
    if y > HOUSING_Y: return BAR_HI + 0.003
    # Over a big tyre's arch the seam rises to stay 2.5 cm above the opening.
    return max(0.40 - 0.161 * smooth(y, HOOD_Y0, HOUSING_Y), arch_z(y) + 0.025)
def quarter_top(y): return lerp(BELT, KICK, smooth(y, -1.00, -1.32))
# The fenders and the quarters swell 5 cm past the doors over the wheels (measured: 1.07 against 1.02).
def fender_bulge(y): return 0.048 * smooth(y, 1.0, 1.22) * (1 - smooth(y, 1.95, 2.10))
def quarter_bulge(y): return 0.050 * smooth(y, -1.12, -1.34)

def side_rows(b, t, crease):
    """The heights of one column's rows from its lower edge b to its top t."""
    if not crease:
        e = min(0.04, 0.009 / max(0.02, t - b))
        f = [0, e] + [k / 10 for k in range(1, 10)] + [1 - e, 1]
        return [b + (t - b) * min(1, max(0, u)) for u in sorted(f)]
    lo = [b + (SIDE_LO - b) * u for u in (0, 0.009 / max(0.02, SIDE_LO - b), 0.16, 0.33, 0.5, 0.67, 0.84)]
    mid = [SIDE_LO, 0.345, CREASE, 0.43]
    up = [0.43 + (t - 0.43) * u for u in (0.33, 0.66, 1 - 0.009 / (t - 0.43))] + [t]
    return lo + mid + up

def side_panel(name, y0, y1, side, top, bulge, crease=True):
    ys = columns(y0, y1)
    P = []
    for y in ys:
        b = lower_edge(y); t = top(y)
        P.append([(side * (X(y) - d(z) + bulge(y)), y, z) for z in side_rows(b, t, crease)])
    sharp = [side_rows(Z_BC, BELT, True).index(CREASE)] if crease else []
    return surface(name, P, 'paint', lambda p: (side, 0, 0), roll=0.0055, sharp_rows=sharp)

def fender_top(y): return BAR_LO if y > HOUSING_Y - 0.001 else te(y) - 0.004
for side in (-1, 1):
    # The fender runs round the nose's corner facet to the fascia (photographs 14, 22, 31): its columns follow
    # the facet, whose ends are crisp.
    ys = columns(FACE_Y, FENDER_REAR, extra=(CHAMFER_Y, HOUSING_Y - 0.006, HOUSING_Y, 2.15, 2.20, 2.25, 2.30, 2.35, 2.38, FACE_Y - 0.009))
    P = []
    for y in ys:
        t = fender_top(y); b = min(lower_edge(y), t - 0.015)     # a big arch may rise past the fender's top: keep a strip
        P.append([(side * (X(y) - d(z) + fender_bulge(y)), y, z) for z in side_rows(b, t, False)])
    add(surface(f'fender{side}', P, 'paint', lambda p: (side, 0, 0), roll=0.0055, sharp_cols=[ys.index(min(ys, key=lambda v: abs(v - CHAMFER_Y)))]), False, sharp=SMOOTH)
    door_bulge = lambda y0, y1: (lambda y: 0.008 * math.sin(math.pi * min(1, max(0, (y - y1) / (y0 - y1)))))
    add(side_panel(f'frontdoor{side}', FRONT_DOOR[0], FRONT_DOOR[1], side, lambda y: BELT, door_bulge(*FRONT_DOOR)), False, sharp=SMOOTH)
    add(side_panel(f'reardoor{side}', REAR_DOOR[0], REAR_DOOR[1], side, lambda y: BELT, door_bulge(*REAR_DOOR)), False, sharp=SMOOTH)
    add(side_panel(f'quarter{side}', QUARTER_FRONT, Q_END, side, quarter_top, quarter_bulge), False, sharp=SMOOTH)
    # A dark strip behind each shut line, so a seam shows shadow and never the sky.
    for y in (FENDER_REAR - 0.003, FRONT_DOOR[1] - 0.005, REAR_DOOR[1] - 0.003):
        z0 = max(Z_BC, lower_edge(y)); z1 = BELT if y > -1.0 else KICK
        if z1 - z0 > 0.05: add(box(f'shutback{side}{y:.2f}', (0.03, 0.03, z1 - z0), (side * (W - 0.05), y, (z0 + z1) / 2), 'matte'), False)

# ---- the bonnet: a clamshell with a ridge along each fender top, and the black cowl between -----------
# The owner, after beta v26.12.812, "the big one": the bonnet was inverted. On his truck (photographs 14,
# 19, 22, 31) the bonnet is body colour with two raised ridges that run back along the fender tops, and a
# raised black cowl in the middle, ribbed, widening toward the screen.
# The bonnet's measured top line: 0.49 at the screen, 0.445 at the front axle, 0.29 at the brow. The ridges
# stand 3.7 cm over the bonnet's middle, easing to 1 cm at the brow.
HOOD_TOP = [(1.12, 0.49), (1.30, 0.484), (1.55, 0.466), (1.75, 0.445), (1.95, 0.42), (2.10, 0.388), (2.25, 0.34), (2.35, 0.31), (FACE_Y, 0.29)]
def ridge(y): return 0.037 * (1 - 0.7 * smooth(y, 2.25, FACE_Y))
def hood_base(y): return hermite(HOOD_TOP, y) - ridge(y)
def hood_section(y):
    yy = min(y, FACE_Y)
    Xh = X(yy) + fender_bulge(yy)
    b = hood_base(yy) - (0.010 * smooth(y, 2.395, 2.408) + 0.020 * smooth(y, 2.408, 2.417))
    t = te(yy)
    top_skirt = max(b - 0.03, t + 0.006)
    skirt = [(Xh - d(z), z) for z in (t, t + 0.33 * (top_skirt - t), t + 0.66 * (top_skirt - t), top_skirt)]
    # The ridges and the valley inside them follow a smooth line in plan that ends on the face's corner, so the
    # bonnet's top shades without a ripple where the nose turns in.
    Xr = W + fender_bulge(yy) - (W - XF) * smooth(y, 2.0, 2.417)
    k = ridge(yy) / 0.037; inner = Xr - 0.32
    top = [(Xh - d(top_skirt) - 0.006, max(b - 0.005, top_skirt + 0.003)), (Xh - 0.04, b + 0.016 * k), (Xr - 0.09, b + 0.031 * k), (Xr - 0.16, b + 0.037 * k), (Xr - 0.235, b + 0.027 * k),
           (inner, b + 0.010 * k), (inner * 0.62, b + 0.006), (inner * 0.30, b + 0.011), (0.0, b + 0.014)]
    return skirt + top
HOOD_YS = [HOOD_Y0, HOOD_Y0 + 0.009, 1.20, 1.30, 1.42, 1.55, 1.68, 1.81, 1.94, 2.02, 2.10, 2.15, 2.20, 2.25, 2.30, 2.35, 2.38, 2.395, 2.405, 2.412, 2.417]
def hood_grid():
    P = []
    for i, y in enumerate(HOOD_YS):
        right = hood_section(y)
        ring = right + [(-x, z) for x, z in reversed(right[:-1])]
        P.append([(x, y, z) for x, z in ring])
    # Rows run across the bonnet here: transpose so the grid's columns are along y.
    return [list(col) for col in zip(*P)]
HP = hood_grid()
add(surface('bonnet', HP, 'paint', lambda p: (p[0], 0, p[2] - 0.1), roll=0.005, edges='lrb'), False, sharp=SMOOTH)

# The cowl: a raised black piece on the bonnet's middle, narrow toward the nose, wide at the screen; slots
# across its rear half (the owner's photographs 19 and 22).
# Measured: the black centre piece runs y 1.17 to 1.64, 1.02 m wide at the screen, its top 0.484.
COWL_Y = (1.135, 1.64)
def cowl_frame(y):
    t = (y - COWL_Y[0]) / (COWL_Y[1] - COWL_Y[0])
    z0 = hood_base(y) + 0.014
    return lerp(0.51, 0.30, t), max(0.006, lerp(0.484, z0 + 0.01, t ** 1.2) - z0), z0
cowl_rings = []
for k in range(12):
    y = lerp(COWL_Y[0], COWL_Y[1], k / 11)
    hw, h, z0 = cowl_frame(y)
    cowl_rings.append([(-hw - 0.035, y, z0 - 0.012), (-hw, y, z0 + h * 0.55), (-hw + 0.05, y, z0 + h), (0, y, z0 + h + 0.006), (hw - 0.05, y, z0 + h), (hw, y, z0 + h * 0.55), (hw + 0.035, y, z0 - 0.012)])
bm = bmesh.new()
R = [[bm.verts.new(p) for p in ring] for ring in cowl_rings]
for a, b in zip(R, R[1:]):
    for i in range(len(a) - 1):
        f = bm.faces.new((a[i], a[i + 1], b[i + 1], b[i]))
        f.material_index = 1 if (2 <= i <= 3 and a[i].co.y < 1.38) else 0      # the slotted top of its rear half is the dark vent
bm.faces.new([R[0][i] for i in range(len(R[0]))]); bm.faces.new([R[-1][i] for i in reversed(range(len(R[-1])))])
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
add(new_object('cowl', bm, ['gloss', 'matte']), False, sharp=SMOOTH)
for k in range(7):
    y = 1.155 + k * 0.032
    hw, h, z0 = cowl_frame(y)
    add(bevel(box(f'cowlrib{k}', (2 * (hw - 0.07), 0.016, 0.014), (0, y, z0 + h + 0.003), 'gloss'), 0.004, 1))
# The screen's foot: a black strip across under the glass, and three wipers on it.
add(bevel(box('cowlstrip', (1.76, 0.07, 0.03), (0, SCREEN[0][0] - 0.005, SCREEN[0][1] - 0.012), 'gloss'), 0.008, 1))
for x in (-0.56, 0.0, 0.56):
    add(box(f'wiper{x}', (0.46, 0.022, 0.016), (x, SCREEN[0][0] - 0.03, SCREEN[0][1] + 0.025), 'matte', (0.75, 0, 0.05)), False)
# The ribbed black vents at the bonnet's rear outer corners, beside the screen (photograph 19;
# measured x 0.56 to 0.91, y to 1.37).
for side in (-1, 1):
    for k in range(5):
        y = 1.15 + k * 0.042; w_ = 0.30 - k * 0.035
        add(bevel(box(f'cornervent{side}{k}', (w_, 0.026, 0.012), (side * (0.905 - w_ / 2 - 0.02), y, hermite(HOOD_TOP, y) + 0.004), 'gloss'), 0.004, 1))

# ---- the nose: fascia, the lamp bar, its corner markers, bumper, fog lamps, skid plate, hooks ---------
# Under the bonnet's brow a black housing runs across the face and round both corner facets. In it, the
# bar (the owner's decision, 8 December 2026): seven segments, a wide strip of light at each end and five
# lit letters between spelling O M E G A. The owner, after beta v26.12.812: a black face showed through
# the bar. The old cells, blade, letters and the housing's cut recess lay within 2 mm of one another and
# dark ribs and dark letters stood in front of the lit blade. Now every layer stands clear of the one
# behind it, back to front: the housing's back wall, 2.4 cm of crystal cell, then the light (blade and
# letters) 4 to 7 mm proud of the cells. Nothing dark lies in front of anything lit.
BAR_BACK = 0.045                  # how deep the housing's back wall sits behind its face
CORNER = [(X(y), y, 0) for y in sorted({HOUSING_Y, 2.15, 2.20, 2.25, 2.30, 2.35}) if y >= HOUSING_Y] + [(XF, FACE_Y, 0)]      # the right corner, side to face
NOSE_PATH = CORNER + [(-x, y, 0) for x, y, _ in reversed(CORNER)]
def flush(p, z):
    """A point on the nose path pulled onto the flank at height z (the side and the facets lean with d)."""
    x, y, _ = p
    return (x - math.copysign(d(z), x) if abs(x) > XF + 0.001 else x, y, 0.0)
def inward(frames):
    """Frames whose u axis points into the body, whichever way the path runs."""
    out = []
    for o, n, up in frames:
        if n.dot(Vector((-o.x, 1.6 - o.y, 0))) < 0: n = -n
        out.append((o, n, up))
    return out
# The housing: a channel, its top and bottom bezels flush with the body, its back wall set in.
hframes = inward(plan_frames([flush(p, (BAR_LO + BAR_HI) / 2) for p in NOSE_PATH]))        # u runs into the body
add(sweep('barhousing', hframes, [(0, BAR_LO), (0, BAR_LO + 0.028), (BAR_BACK, BAR_LO + 0.028), (BAR_BACK, BAR_HI - 0.028), (0, BAR_HI - 0.028),
    (0, BAR_HI), (BAR_BACK + 0.04, BAR_HI), (BAR_BACK + 0.04, BAR_LO)], 'gloss'), False, sharp=math.radians(20))
BAR_Z = (BAR_LO + BAR_HI) / 2
CELL_H = (BAR_HI - BAR_LO) - 2 * 0.028 - 0.014    # 7 mm clear of each bezel
back_y = FACE_Y - BAR_BACK
LETTER_W = 2 * XF / 5
LETTERS = {'O': ['#####', '#...#', '#...#', '#...#', '#####'], 'M': ['#...#', '##.##', '#.#.#', '#...#', '#...#'], 'E': ['#####', '#....', '####.', '#....', '#####'],
           'G': ['#####', '#....', '#.###', '#...#', '#####'], 'A': ['#####', '#...#', '#####', '#...#', '#...#']}
segments = [(LETTER_W, ch) for ch in 'OMEGA']
edge = XF
for i, (wide, letter) in enumerate(segments):
    cx = edge - wide / 2; edge -= wide      # from the viewer's left, which is the truck's right: +X
    # A crystal cell standing off the back wall, 6 mm apart from its neighbours.
    add(bevel(box(f'cell{i}', (wide - 0.012, 0.024, CELL_H), (cx, back_y + 0.012, BAR_Z), 'silver'), 0.005, 1))
    if letter is None:
        # An end segment's strip of light, 7 mm proud of its cell.
        add(bevel(box(f'blade{i}', (wide - 0.05, 0.011, 0.046), (cx, back_y + 0.0255, BAR_Z), 'head'), 0.003, 1))
    else:
        # The letter, lit, 4 mm proud of its cell: one quad a pixel, merged into runs along each row.
        bm = bmesh.new(); dot = 0.013; yf = back_y + 0.028
        for r, row in enumerate(LETTERS[letter]):
            c = 0
            while c < 5:
                if row[c] != '#': c += 1; continue
                c1 = c
                while c1 + 1 < 5 and row[c1 + 1] == '#': c1 += 1
                x0, x1 = cx + (2 - c1) * dot - dot / 2, cx + (2 - c) * dot + dot / 2
                z = BAR_Z + (2 - r) * dot
                bm.faces.new([bm.verts.new((x0, yf, z - dot / 2)), bm.verts.new((x1, yf, z - dot / 2)), bm.verts.new((x1, yf, z + dot / 2)), bm.verts.new((x0, yf, z + dot / 2))])
                c = c1 + 1
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        for f in bm.faces:
            if f.normal.y < 0: f.normal_flip()
        add(new_object(f'letter{i}', bm, 'head'), False, True)
# The ends of the bar: a wide strip of white light round each corner (where the truck's headlamps are), and a
# small amber marker where the housing meets the side (the lead's review: amber only there).
def corner_light(name, ys, mat, side):
    path = [flush((side * X(y), y, 0), (BAR_LO + BAR_HI) / 2) if y < FACE_Y else (side * XF, FACE_Y, 0) for y in ys]
    fr = inward(plan_frames(path))
    add(sweep(name, fr, [(BAR_BACK - 0.024, BAR_Z - CELL_H / 2), (BAR_BACK - 0.024, BAR_Z + CELL_H / 2), (BAR_BACK - 0.004, BAR_Z + CELL_H / 2), (BAR_BACK - 0.004, BAR_Z - CELL_H / 2)], 'silver'), False, sharp=math.radians(20))
    add(sweep(name + 'light', fr, [(BAR_BACK - 0.031, BAR_Z - 0.026), (BAR_BACK - 0.031, BAR_Z + 0.026), (BAR_BACK - 0.024, BAR_Z + 0.026), (BAR_BACK - 0.024, BAR_Z - 0.026)], mat), False, sharp=math.radians(20))
for side in (-1, 1):
    corner_light(f'endstrip{side}', sorted({y for y in (HOUSING_Y + 0.045, 2.20, 2.25, 2.30, 2.35, 2.385) if HOUSING_Y + 0.045 <= y < FACE_Y - 0.01}) + [FACE_Y], 'head', side)
    fr = inward(plan_frames([flush((side * X(y), y, 0), (BAR_LO + BAR_HI) / 2) for y in (HOUSING_Y + 0.004, HOUSING_Y + 0.020, HOUSING_Y + 0.036)]))
    add(sweep(f'marker{side}', fr, [(BAR_BACK - 0.02, BAR_Z - 0.03), (BAR_BACK - 0.02, BAR_Z + 0.03), (BAR_BACK - 0.004, BAR_Z + 0.03), (BAR_BACK - 0.004, BAR_Z - 0.03)], 'amber'), False, sharp=math.radians(20))

# The fascia: the body-colour band under the bar, with a black slot along it (photograph 32).
FX = [-XF, -XF + 0.009, -0.46, -0.45, -0.2, 0, 0.2, 0.45, 0.46, XF - 0.009, XF]
FASCIA_LO = BUMPER_TOP - 0.005
_h = BAR_LO - FASCIA_LO
FZ = [FASCIA_LO, FASCIA_LO + 0.004, FASCIA_LO + 0.18 * _h, FASCIA_LO + 0.24 * _h, FASCIA_LO + 0.40 * _h, FASCIA_LO + 0.55 * _h, FASCIA_LO + 0.78 * _h, BAR_LO - 0.009, BAR_LO]
SLOT = (FX.index(-0.45), FX.index(0.45), 3, 4)
add(surface('fascia', [[(x, FACE_Y, z) for z in FZ] for x in FX], 'paint', lambda p: (0, 1, 0), roll=0.004, edges='bt',
    skip=lambda i, j: SLOT[0] <= i < SLOT[1] and SLOT[2] <= j < SLOT[3]), False, sharp=SMOOTH)
add(box('fasciaslot', (0.92, 0.02, 0.16 * _h + 0.008), (0, FACE_Y - 0.012, FASCIA_LO + 0.32 * _h), 'gloss'), False)

# The bumper wraps the corners, its cheeks following the facets, back along each side to the arch.
DESIGN_LOCK = (math.radians(30), math.radians(10))     # the steering the nose and tail are kept clear of
def gear_free_steered(x, y, pad=0.03, z0=-0.60, z1=0.10):
    """True if a column of the body at (x, y), z0 to z1, keeps pad clear of each tyre at rest turned to its design lock."""
    for a in AXLES:
        yaw = DESIGN_LOCK[0] if a == AXLES[0] else DESIGN_LOCK[1]
        dz = 0.0 if z0 <= REST_HUB <= z1 else min(abs(z0 - REST_HUB), abs(z1 - REST_HUB))
        if dz >= WHEEL_R + pad: continue
        chord = math.sqrt((WHEEL_R + pad) ** 2 - dz * dz)
        for k in range(-6, 7):
            th = yaw * k / 6; c, s_ = math.cos(th), math.sin(th)
            rx, ry = abs(x) - HUB_X, y - a
            if abs(rx * c + ry * s_) < WHEEL_HW + pad and abs(-rx * s_ + ry * c) < chord: return False
    return True
def gear_free(x, y, pad=0.04, z0=-0.60, z1=0.10):
    """True if a column of the body at (x, y) from z0 to z1 keeps pad clear of every tyre at rest."""
    for a in AXLES:
        if abs(abs(x) - HUB_X) > WHEEL_HW + pad: continue
        dz = 0.0 if z0 <= REST_HUB <= z1 else min(abs(z0 - REST_HUB), abs(z1 - REST_HUB))
        if (y - a) ** 2 + dz ** 2 < (WHEEL_R + pad) ** 2: return False
    return True
def trim_path(path, pad=0.04, steered=False):
    """A path in plan with its ends cut back to where they come clear of the running gear; its corners kept."""
    pts, corner = [], []
    for k, (p0, p1) in enumerate(zip(path, path[1:])):
        n = max(1, int((Vector(p1) - Vector(p0)).length / 0.01))
        for j in range(n):
            pts.append(tuple(float(c) for c in Vector(p0).lerp(Vector(p1), j / n))); corner.append(j == 0)
    pts.append(tuple(float(c) for c in path[-1])); corner.append(True)
    ok = [(gear_free_steered(p[0], p[1], pad) if steered else gear_free(p[0], p[1], pad)) for p in pts]
    i0 = ok.index(True); i1 = len(ok) - 1 - ok[::-1].index(True)
    keep = [pts[i0]] + [pts[i] for i in range(i0 + 1, i1) if corner[i]] + [pts[i1]]
    clean = [keep[0]]
    for p in keep[1:]:
        if (Vector(p) - Vector(clean[-1])).length > 0.005: clean.append(p)
    return clean
def bumper_path():
    # The measured plan at the bumper's middle height: round the corners from the side to the face at 2.46.
    right = [(1.035, 2.10, 0), (0.99, 2.20, 0), (0.93, 2.27, 0), (0.83, 2.33, 0), (0.68, 2.40, 0), (0.55, BUMPER_Y, 0)]
    out = right + [(-x, y, 0) for x, y, _ in reversed(right)]
    return out
# The chamfered build: outside NOSE_WALL each corner's underside rises along the nose line (the front arch's front end
# carried on down), so the corner ends on that line as a chopped, high corner; the middle keeps its full depth.
NOSE_WALL, TAIL_WALL = 0.68, 0.80
def chop(path, line, wall, top, step=0.02):
    """A bumper's path in plan for the chamfered build: dense, with a frame either side of the wall (5 mm apart) so
    the full-depth middle ends square, and cut back at each end to where the chopped corner has 4 cm of height left
    (`top` the bumper's top)."""
    def alive(p): return abs(p[0]) <= wall or line_z(line, p[1]) < top - 0.04
    out = []
    for p0, p1 in zip(path, path[1:]):
        p0, p1 = Vector(p0), Vector(p1); n = max(1, int((p1 - p0).length / step))
        for j in range(n):
            a_, b_ = p0.lerp(p1, j / n), p0.lerp(p1, (j + 1) / n)
            out.append(a_)
            if (abs(a_.x) <= wall) != (abs(b_.x) <= wall):
                t = (wall - abs(a_.x)) / (abs(b_.x) - abs(a_.x)); d_ = 0.0025 / max(1e-6, (b_ - a_).length)
                out += [a_.lerp(b_, min(1.0, max(0.0, t - d_))), a_.lerp(b_, min(1.0, max(0.0, t + d_)))]
    out.append(Vector(path[-1]))
    keep = [tuple(q) for q in out if alive(q)]
    clean = [keep[0]]
    for q in keep[1:]:
        if math.dist(q, clean[-1]) > 0.002: clean.append(q)
    return clean
def chopped_sweep(name, frames, profile, mat, line, wall, top, bottom):
    """sweep() for a chamfered bumper: outside `wall` (judged by each frame's own place on the path, so a ring is
    never torn) the underside is raised to the chamfer line, each point squashed toward the top so the foot lands on
    the line at its own y and the profile keeps its shape."""
    bm = bmesh.new(); rings = []
    for o, U, V in frames:
        ring = []
        for u, v in profile:
            p = Vector(o) + Vector(U) * u + Vector(V) * v
            if abs(o.x) > wall:
                zb = max(bottom, line_z(line, p.y)); p.z = top - (top - p.z) * (top - zb) / (top - bottom)
            ring.append(bm.verts.new(p))
        rings.append(ring)
    n = len(profile)
    for a_, b_ in zip(rings, rings[1:]):
        for i in range(n): bm.faces.new((a_[i], a_[(i + 1) % n], b_[(i + 1) % n], b_[i]))
    bm.faces.new(rings[0]); bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return new_object(name, bm, mat)
BUMPER_PROFILE = [(0, -0.43), (0, FASCIA_LO - 0.045), (0.006, FASCIA_LO - 0.023), (0.018, FASCIA_LO + 0.011), (0.22, FASCIA_LO + 0.011), (0.22, -0.525), (0.07, -0.525), (0.012, -0.48)]
if CHAMFER:
    bp = plan_frames(chop(bumper_path(), NOSE_LINE, NOSE_WALL, FASCIA_LO + 0.011))
    add(chopped_sweep('bumper', inward(bp), BUMPER_PROFILE, 'accent', NOSE_LINE, NOSE_WALL, FASCIA_LO + 0.011, -0.525), False, sharp=math.radians(35))
else:
    bp = plan_frames(trim_path(bumper_path(), 0.16, True))      # the bumper's inner edge stands back from its face where it wraps round
    add(sweep('bumper', inward(bp), BUMPER_PROFILE, 'accent'), False, sharp=math.radians(35))
FOGS = []
# The fog lamps (measured): in black bezels on the bumper's corner facets, facing out across the corner.
for side in (-1, 1):
    # On the corner facet, or nearer the middle where a big tyre turned to full lock would reach it.
    spot = next(((x_, y_) for x_, y_ in ((0.885, 2.30), (0.82, 2.335), (0.76, 2.37), (0.70, 2.40), (0.64, 2.43)) if math.hypot(x_ - HUB_X, y_ - AXLES[0]) > tyre_reach(-0.06) + 0.16
                 and (not CHAMFER or x_ < NOSE_WALL or line_z(NOSE_LINE, y_ - 0.06) < -0.215)), (0.60, 2.44))
    n = Vector((side * 0.55, 0.83, 0)).normalized(); turn = (0, 0, -side * math.atan2(0.55, 0.83))
    c = Vector((side * spot[0], spot[1], -0.13)) + n * 0.012
    for dz in (-0.045, 0.045): add(box(f'fogrim{side}{dz}', (0.21, 0.02, 0.014), tuple(c + n * 0.006 + Vector((0, 0, dz))), 'gloss', turn), False)
    t_ = Vector((n.y, -n.x, 0))
    for dx in (-0.098, 0.098): add(box(f'fogside{side}{dx}', (0.014, 0.02, 0.104), tuple(c + n * 0.006 + t_ * dx), 'gloss', turn), False)
    add(box(f'fogback{side}', (0.19, 0.006, 0.076), tuple(c - n * 0.004), 'matte', turn), False)
    add(bevel(box(f'fog{side}', (0.15, 0.008, 0.034), tuple(c + n * 0.001), 'fog', turn), 0.003, 1)); FOGS.append(c + n * 0.001)
# The lower grille across the bumper's face: a dark panel with slats across it.
GRILLE_X = 0.45
add(box('grilleback', (2 * GRILLE_X, 0.006, 0.15), (0, BUMPER_Y + 0.003, -0.13), 'matte'), False)
for k in range(5):
    add(bevel(box(f'slat{k}', (2 * GRILLE_X - 0.04, 0.012, 0.011), (0, BUMPER_Y + 0.009, -0.185 + k * 0.028), 'gloss'), 0.003, 1))
# The skid plate: satin steel, curving up from under the nose, with two black pockets for the hooks.
# The skid plate, measured: from the front, two satin panels set into the black bumper either side of the plate
# (x 0.20 to 0.60, z -0.25 to -0.45) with a lip across under them, the hook pockets in the panels; the plate
# itself runs back under the nose. Not a second bumper.
SKID_X = 0.59
for side in (-1, 1):
    add(box(f'skidpanel{side}', (0.39, 0.012, 0.20), (side * 0.395, BUMPER_Y + 0.005, -0.35), 'silver'), False)
    add(box(f'pocket{side}', (0.10, 0.006, 0.12), (side * 0.51, BUMPER_Y + 0.0135, -0.385), 'matte'), False)
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, segments=8, radius=0.016)
    bmesh.ops.translate(bm, verts=bm.verts, vec=(0.040, 0, 0))
    bmesh.ops.spin(bm, geom=bm.verts[:] + bm.edges[:], cent=(0, 0, 0), axis=(0, 1, 0), angle=math.pi, steps=10)
    hook = new_object(f'hook{side}', bm, 'gloss')
    hook.matrix_world = Matrix.LocRotScale(Vector((side * 0.51, BUMPER_Y + 0.016, -0.385)), Euler((math.pi / 2, 0, math.pi / 2)), None)
    add(hook, False)
add(bevel(box('skidlip', (2 * SKID_X, 0.10, 0.025), (0, BUMPER_Y - 0.04, -0.4625), 'silver'), 0.006, 1))
add(bevel(box('skidplate', (0.84, 0.42, 0.02), (0, BUMPER_Y - 0.27, -0.53), 'silver', (-0.28, 0, 0)), 0.006, 1))      # narrower under the nose, clear of the turned tyres

# ---- wells: a liner round each arch, and the wall inside it ---------------------------------------
# Each liner is the arch's curve carried in from the flank to the well's inner wall, seen matte from the
# wheel and in the cabin's colour from inside, so a wheel or a pod never shows through to the cabin.
def well_depth(a, y):
    """The inner wall's x at y: clear of the tyre at full lock."""
    if a['front']: return HUB_X - math.hypot(WHEEL_R, WHEEL_HW) - 0.03        # a front wheel may turn any way at all
    return HUB_X - (WHEEL_HW * math.cos(REAR_YAW) + WHEEL_R * math.sin(REAR_YAW)) - 0.03
for a in ARCHES:
    c = a['curve']
    if len(c) < 2: continue
    floor = SILL - 0.03
    for side in (-1, 1):
        def outer(y, z): return side * (X(y) - d(z) - 0.03)
        cols = [[(outer(y, z), y, z), (side * well_depth(a, y), y, z)] for y, z in c]
        add(surface(f'liner{a["axle"]}{side}', cols, 'matte', lambda p: (0, a['axle'] - p[1], a['top'] - 0.4 - p[2])), False, sharp=SMOOTH)
        add(surface(f'linerin{a["axle"]}{side}', cols, 'cabin', lambda p: (0, p[1] - a['axle'], p[2] - a['top'] + 0.4)), False, sharp=SMOOTH)
        wall = [[(side * well_depth(a, y), y, z), (side * well_depth(a, y), y, min(z, floor))] for y, z in c]
        add(surface(f'wall{a["axle"]}{side}', wall, 'matte', lambda p: (side, 0, 0)), False, sharp=SMOOTH)
        add(surface(f'wallin{a["axle"]}{side}', wall, 'cabin', lambda p: (-side, 0, 0)), False, sharp=SMOOTH)
    if CHAMFER:
        # The line beside the doors: its liner from the flank in to CHAMFER_X, and a wall there down to the floor, so
        # the opening the line adds under the rocker is closed behind (a pod's end swings far below it).
        line = a['lines'][0] if a['front'] else a['lines'][1]
        run = [(line[0], line[1])] + line_points(line, CHAMFER_FLOOR + 0.005)
        hub_y = a['axle']
        for side in (-1, 1):
            cols = [[(side * (X(y) - d(z) - 0.03), y, z), (side * CHAMFER_X, y, z)] for y, z in run]
            add(surface(f'chamferliner{hub_y}{side}', cols, 'matte', lambda p: (0, hub_y - p[1], -0.2)), False, sharp=SMOOTH)
            add(surface(f'chamferlinerin{hub_y}{side}', cols, 'cabin', lambda p: (0, p[1] - hub_y, 0.2)), False, sharp=SMOOTH)
            wall = [[(side * CHAMFER_X, y, z), (side * CHAMFER_X, y, CHAMFER_FLOOR)] for y, z in run]
            add(surface(f'chamferwall{hub_y}{side}', wall, 'matte', lambda p: (side, 0, 0)), False, sharp=SMOOTH)
            add(surface(f'chamferwallin{hub_y}{side}', wall, 'cabin', lambda p: (-side, 0, 0)), False, sharp=SMOOTH)

# ---- flares: squared black cladding round every arch ----------------------------------------------
LIP_OUT = max(W + 0.093, HUB_X + 0.183)      # measured 1.113 for the stock truck; always over the drawn tyre (half width 0.17)
for a in ARCHES:
    c = a['curve']
    if len(c) < 2: continue
    for side in (-1, 1):
        frames = []
        c = [(y, z) for y, z in a['curve'] if y < CHAMFER_Y]
        if len(c) < 2: continue
        if CHAMFER:
            # Down each line to the rocker's foot, within the body's length (the nose turns in at CHAMFER_Y, the
            # quarter meets the lamp at Q_END), the lip easing in from LIP_OUT to 3 cm over the cladding as it falls.
            lr, lf = a['lines']
            c = line_points(lr, ROCKER_LO, Q_END, CHAMFER_Y)[::-1] + c + line_points(lf, ROCKER_LO, Q_END, CHAMFER_Y)
        for k, (y, z) in enumerate(c):
            y0, z0 = c[max(0, k - 1)]; y1, z1 = c[min(len(c) - 1, k + 1)]
            t = Vector((0, y1 - y0, z1 - z0)).normalized()
            out = Vector((0, -t.z, t.y))                 # away from the wheel, in the side view
            if out.dot(Vector((0, y - a['axle'], z - (a['top'] - 0.5)))) < 0: out = -out
            xs = X(y) - d(z)
            lip = LIP_OUT if not CHAMFER else lerp(LIP_OUT, xs + 0.04, smooth(-z, -min(cz_ for _, cz_ in a['curve']), -ROCKER_LO))
            frames.append((Vector((side * xs, y, z)), out, Vector((side, 0, 0)), lip - xs))
        prof = lambda F: [(-0.018, -0.03), (-0.018, F), (0.055, F), (0.088, F * 0.35), (0.092, -0.012)]
        bm = bmesh.new()
        rings = [[bm.verts.new(o + U * u + V * v) for u, v in prof(F)] for o, U, V, F in frames]
        for r0, r1 in zip(rings, rings[1:]):
            for i in range(5): bm.faces.new((r0[i], r0[(i + 1) % 5], r1[(i + 1) % 5], r1[i]))
        bm.faces.new(rings[0]); bm.faces.new(list(reversed(rings[-1])))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        add(new_object(f'flare{a["axle"]}{side}', bm, 'accent'), False, sharp=math.radians(35))

# ---- rockers, sliders and steps ------------------------------------------------------------------
# Between the arches, black cladding under the doors with diagonal ribs (photograph 27), and a tubular
# rock slider with two step pads (photographs 27 and 28).
front_foot = ARCHES[0]['curve'][0][0]
rear_foot = ARCHES[1]['curve'][-1][0]
def rocker_span(z):
    """The chamfered build's rocker at height z: from the rear arch's line to the front arch's, 5 mm inside each,
    so the flare running down the line covers the cladding's end."""
    return line_y(DOOR_FRONT, min(z, DOOR_FRONT[1])) - 0.005, line_y(DOOR_REAR, min(z, DOOR_REAR[1])) + 0.005
for side in (-1, 1):
    y0, y1 = front_foot - 0.01, rear_foot + 0.01
    # A big tyre, or one turned to the design lock, reaches past the arch's foot low down: the rocker stops short.
    while not CHAMFER and y0 > y1 and not (gear_free_steered(W, y0, 0.03, SILL - 0.05, Z_BC) and gear_free_steered(W - 0.19, y0, 0.03, SILL - 0.05, Z_BC)): y0 -= 0.01
    while not CHAMFER and y1 < y0 and not (gear_free_steered(W, y1, 0.03, SILL - 0.05, Z_BC) and gear_free_steered(W - 0.19, y1, 0.03, SILL - 0.05, Z_BC)): y1 += 0.01
    if CHAMFER:
        # The cladding's ends lie on the lines: each row runs between them at its own height.
        cz = [ROCKER_LO, -0.56, -0.47, Z_BC + 0.012]
        n_ = max(2, int((y0 - y1) / 0.15))
        cols = [[(side * (X(lerp(*rocker_span(z)[::-1], u / n_)) - d(z) + 0.010), lerp(*rocker_span(z)[::-1], u / n_), z) for z in cz] for u in range(n_ + 1)]
        add(surface(f'rocker{side}', cols[::-1], 'accent', lambda p: (side, 0, 0)), False, sharp=SMOOTH)
        f_, r_ = rocker_span(-0.50)
        n = int((f_ - r_) / 0.16)
        for k in range(1, n):
            y = r_ + (f_ - r_) * k / n
            add(bevel(box(f'rib{side}{k}', (0.012, 0.018, 0.13), (side * (X(y) - d(-0.50) + 0.016), y, -0.50), 'accent', (0.6, 0, 0)), 0.004, 1))
    elif y0 - y1 > 0.3:
        cz = [ROCKER_LO, -0.56, -0.47, Z_BC + 0.012]
        cols = [[(side * (X(y) - d(z) + 0.010), y, z) for z in cz] for y in columns(y0, y1, 0.15)]
        add(surface(f'rocker{side}', cols, 'accent', lambda p: (side, 0, 0)), False, sharp=SMOOTH)
        n = int((y0 - y1) / 0.16)
        for k in range(1, n):
            y = y1 + (y0 - y1) * k / n
            add(bevel(box(f'rib{side}{k}', (0.012, 0.018, 0.13), (side * (X(y) - d(-0.50) + 0.016), y, -0.50), 'accent', (0.6, 0, 0)), 0.004, 1))
    # The slider, kept clear of the running gear (on the chamfered build, ending on the lines beside the doors).
    sy = [y / 100 for y in range(int(y1 * 100) + 4, int(y0 * 100) - 3)]
    ok = [y for y in sy if gear_free_steered(W + 0.10, y, 0.03, -0.60, -0.48) and gear_free_steered(W - 0.06, y, 0.03, -0.60, -0.48)]
    if CHAMFER: ok = [rocker_span(-0.555)[1] + 0.03, rocker_span(-0.555)[0] - 0.03]
    if len(ok) > 30 or CHAMFER:
        s0, s1 = max(ok), min(ok)
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=10, radius1=0.035, radius2=0.035, depth=s0 - s1,
            matrix=Matrix.Translation((side * (W + 0.02), (s0 + s1) / 2, -0.555)) @ Matrix.Rotation(math.pi / 2, 4, 'X'))
        if CHAMFER:
            # Each end cut on its line: the cap's points slid along the tube to the line at their own height.
            mid_ = (s0 + s1) / 2
            for v in bm.verts:
                f_, r_ = rocker_span(v.co.z)
                v.co.y = (f_ - 0.03) if v.co.y > mid_ else (r_ + 0.03)
        add(new_object(f'slider{side}', bm, 'accent'), False, sharp=math.radians(40))
        for y in (s1 + 0.12, (s0 + s1) / 2, s0 - 0.12):
            add(bevel(box(f'bracket{side}{y:.2f}', (0.11, 0.05, 0.05), (side * (W - 0.01), y, -0.53), 'gloss'), 0.01, 1))
        for y in ((FRONT_DOOR[0] + FRONT_DOOR[1]) / 2 - 0.05, (REAR_DOOR[0] + REAR_DOOR[1]) / 2):
            if s1 + 0.2 < y < s0 - 0.2:
                add(bevel(box(f'step{side}{y:.2f}', (0.12, 0.36, 0.022), (side * (W + 0.03), y, -0.513), 'matte'), 0.006, 1))
                for r in range(4): add(box(f'tread{side}{y:.2f}{r}', (0.11, 0.012, 0.006), (side * (W + 0.03), y - 0.135 + r * 0.09, -0.50), 'gloss'), False)
    # Under each rocker a plate closes the sill from below.
    if CHAMFER: y0, y1 = rocker_span(SILL - 0.03)
    add(box(f'sillplate{side}', (0.18, max(0.1, y0 - y1), 0.02), (side * (W - 0.10), (y0 + y1) / 2, SILL - 0.03), 'matte'), False)

# ---- the greenhouse: pillars, glass, and the screen -------------------------------------------------
# The owner, after beta v26.12.812: much taller windows. On his truck (photographs 23 and 35) the side glass
# is three tenths of the height from the paint's foot to the roof, and the roof's black edge over it is
# thin. Here the glass runs from the belt (0.555) to 7.6 cm under the roof, 0.36 m at the front door and
# 0.39 m at the rear one. Each pane has its own shape: the front door's raked to the screen's pillar, the
# rear door's square, the fixed quarter glass over the kick-up of the paint, its rear corner round.
def side_slab(name, outline, side, mat, thick=0.035, proud=0.012):
    """A flat black piece lying on the side glass's plane: an outline [(y, z)] given its leaning x."""
    bm = bmesh.new()
    outer = [bm.verts.new((side * (glass_x(z) + proud), y, z)) for y, z in outline]
    inner = [bm.verts.new((side * (glass_x(z) + proud - thick), y, z)) for y, z in outline]
    bm.faces.new(outer); bm.faces.new(list(reversed(inner)))
    n = len(outline)
    for i in range(n): bm.faces.new((outer[i], outer[(i + 1) % n], inner[(i + 1) % n], inner[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return new_object(name, bm, mat)
def pane(name, outline, side):
    bm = bmesh.new()
    bm.faces.new([bm.verts.new((side * glass_x(z), y, z)) for y, z in outline])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bm.faces[0].normal.x * side < 0: bmesh.ops.reverse_faces(bm, faces=bm.faces)
    return new_object(name, bm, 'glass')
def rounded_top(y_front, y_rear, z_lo, r_front=0.06, r_rear=0.03, top=GT):
    """A window's outline: its foot at z_lo, its head under the roof's curve, the upper corners rounded."""
    pts = [(y_front, z_lo)]
    for k in range(5):
        a = math.pi / 2 * k / 4
        pts.append((y_front - r_front * (1 - math.cos(a)), top(y_front - r_front) - r_front * (1 - math.sin(a)) * 0.6))
    ys = [lerp(y_front - r_front, y_rear + r_rear, k / 6) for k in range(1, 6)]
    pts += [(y, top(y)) for y in ys]
    for k in range(5):
        a = math.pi / 2 * k / 4
        pts.append((y_rear + r_rear * (1 - math.sin(a)), top(y_rear + r_rear) - r_rear * (1 - math.cos(a)) * 0.6))
    pts.append((y_rear, z_lo))
    return pts
A_FOOT, A_HEAD = 0.80, 0.64           # the front door glass's front edge, at the belt and at its head
drop_glass = []
for side in (-1, 1):
    # The glass (the front door's raked to the pillar, the rear door's square, the quarter's over the kick).
    front_pane = [(A_FOOT, BELT + 0.004)] + [(lerp(A_FOOT, A_HEAD, k / 6), lerp(BELT, GT(A_HEAD), k / 6)) for k in range(1, 6)] + [(A_HEAD - 0.04, GT(A_HEAD - 0.04) + 0.004)] + \
        [(y, GT(y) + 0.004) for y in (0.3, 0.0, -0.18)] + [(-0.18, BELT + 0.004)]
    g = pane(f'glass0{side}', front_pane, side); finish(g, False, True); drop_glass.append(g)
    g = pane(f'glass1{side}', [(-0.265, BELT + 0.004), (-0.265, GT(-0.265) + 0.004)] + [(y, GT(y) + 0.004) for y in (-0.5, -0.75)] + [(-0.97, GT(-0.97) + 0.004), (-0.995, BELT + 0.004)], side)
    finish(g, False, True); drop_glass.append(g)
    add(pane(f'glass2{side}', [(-1.32, KICK + 0.004)] + rounded_top(-1.31, Q_REAR - 0.01, KICK + 0.004, 0.02, 0.08)[1:-1] + [(Q_REAR - 0.01, KICK + 0.004)], side), False, True)
    # The pillars: A from the screen to the door glass, B between the doors, C behind the rear door (black, the
    # paint kicking up under it), and D round the rear corner.
    add(side_slab(f'pillarB{side}', [(-0.165, BELT - 0.004), (-0.165, GT(-0.165) + 0.02), (-0.275, GT(-0.275) + 0.02), (-0.275, BELT - 0.004)], side, 'gloss'), sharp=math.radians(40))
    kick = [(y, quarter_top(y) - 0.004) for y in [lerp(-0.985, -1.335, k / 8) for k in range(9)]]
    add(side_slab(f'pillarC{side}', [(-0.96, GT(-0.96) + 0.02)] + kick + [(-1.335, GT(-1.335) + 0.02)], side, 'gloss'), sharp=math.radians(40))
    # The A pillar: rings up its length from the belt to the screen's head, each wrapping the screen's edge.
    rings = []
    for k in range(7):
        t = k / 6
        z = lerp(BELT - 0.004, SCREEN[1][1] + 0.012, t)
        y_scr = lerp(SCREEN[0][0], SCREEN[1][0], t); y_r = lerp(A_FOOT + 0.012, A_HEAD + 0.012, t)
        xs = glass_x(z) + 0.012; hw = lerp(0.865, 0.76, t)
        rings.append([(side * xs, y_r, z), (side * xs, y_scr + 0.035 - 0.02 * t, z), (side * (hw + 0.02), y_scr + 0.016, z), (side * (hw - 0.03), y_scr + 0.008, z), (side * (xs - 0.05), y_r, z)])
    bm = bmesh.new(); R = [[bm.verts.new(p) for p in r] for r in rings]
    for r0, r1 in zip(R, R[1:]):
        for i in range(5): bm.faces.new((r0[i], r0[(i + 1) % 5], r1[(i + 1) % 5], r1[i]))
    bm.faces.new(R[0]); bm.faces.new(list(reversed(R[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    add(new_object(f'pillarA{side}', bm, 'gloss'), False, sharp=math.radians(40))
    # The window seal along the belt, rising with the kick-up behind the rear door.
    seal = [(y, BELT if y > -0.99 else quarter_top(y)) for y in columns(A_FOOT, Q_REAR, 0.12, extra=[lerp(-0.99, -1.34, k / 8) for k in range(9)])]
    frames = [(Vector((side * (glass_x(z) + 0.005), y, z)), Vector((side, 0, 0)), Vector((0, 0, 1))) for y, z in seal]
    add(sweep(f'seal{side}', frames, [(0, -0.006), (X(0) - d(BELT) - glass_x(BELT) - 0.002, -0.006), (X(0) - d(BELT) - glass_x(BELT) - 0.002, 0.008), (0, 0.014)], 'gloss'), False, sharp=math.radians(40))
# The screen lies along the pillars' rake, just inside them; the back glass stands in the tailgate.
(sy0, sz0), (sy1, sz1) = SCREEN
bm = bmesh.new(); bm.faces.new([bm.verts.new(p) for p in ((-0.865, sy0, sz0), (0.865, sy0, sz0), (0.76, sy1, sz1), (-0.76, sy1, sz1))])
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
if bm.faces[0].normal.y < 0: bmesh.ops.reverse_faces(bm, faces=bm.faces)
add(new_object('windscreen', bm, 'glass'), False, True)
# The tailgate's glass (the owner: "especially the rear window, which is just stupid"). On his truck
# (photographs 24, 25 and 26) it is as tall as the side glass and runs nearly the full width between the
# black corner pillars; the spare's cover reaches up over its lower middle.
# It leans forward from the tailgate to the roof's lip: foot 8.5 cm inside the gate's face, head under the lip.
REAR_GLASS = (0.70, GATE_TOP + 0.005, 0.84)
def back_y(z): return lerp(Y_GATE + 0.085, Y_SPOIL + 0.012, min(1.0, max(0.0, (z - REAR_GLASS[1]) / (REAR_GLASS[2] - REAR_GLASS[1]))))
bm = bmesh.new(); bm.faces.new([bm.verts.new((x, back_y(z), z)) for x, z in ((-REAR_GLASS[0], REAR_GLASS[1]), (-REAR_GLASS[0], REAR_GLASS[2]), (REAR_GLASS[0], REAR_GLASS[2]), (REAR_GLASS[0], REAR_GLASS[1]))])
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
if bm.faces[0].normal.y > 0: bmesh.ops.reverse_faces(bm, faces=bm.faces)
g = new_object('backglass', bm, 'glass'); finish(g, False, True); drop_glass.append(g)

# ---- the tail: tailgate, the corners and their lamps, the D pillars ------------------------------------
XL = 0.72                         # the tailgate's paint runs to here (measured); the lamps from here round the corners
def gate_y(x, z): return Y_GATE - 0.010 * (1 - (x / XL) ** 2) * (1 - ((z - 0.25) / 0.40) ** 2)
GATE_LO = -0.10
gx = [-XL, -XL + 0.009] + [XL * k / 6 for k in range(-5, 6)] + [XL - 0.009, XL]
gz = [GATE_LO, GATE_LO + 0.009] + [lerp(GATE_LO, GATE_TOP - 0.04, k / 4) for k in range(1, 5)] + [GATE_TOP - 0.009, GATE_TOP]
add(surface('tailgate', [[(x, gate_y(x, z), z) for z in gz] for x in gx], 'paint', lambda p: (0, -1, 0), roll=0.005), False, sharp=SMOOTH)
add(box('gateseal', (2 * XL, 0.10, 0.018), (0, Y_GATE + 0.05, GATE_TOP + 0.002), 'gloss'), False)
add(box('rearheader', (2 * REAR_GLASS[0] + 0.06, 0.03, 0.07), (0, Y_SPOIL + 0.02, REAR_GLASS[2] + 0.03), 'gloss'), False)
add(box('valance', (1.12, 0.05, 0.18), (0, Y_GATE + 0.02, -0.18), 'accent'), False)

# The tail lamps (the owner, after beta v26.12.812: recessed, crisp, architectural; photographs 15, 24, 25,
# 26): tall lamps set flush into the rear corners, a dark chamber behind the body's surface, and in it a thin
# red signature (two uprights joined top and foot), with a clear reversing element between them and a red
# marker down the outer side. No lens face is drawn over the chamber: the game's glass is nearly
# opaque, and would hide the signature.
LAMP_LO, LAMP_HI = 0.0, 0.50      # the lamp's opening (measured 0 to 0.525, its lens 0.07 to 0.43)
def corner_path(z, steps=8):
    """The rear corner at height z: (point, outward normal, path length) from the side round to x = XL."""
    xs = XQ(Q_END) - d(z); cx, cy = XQ(Q_END) - RC, Y_GATE + RC
    rx, ry = xs - cx, cy - Y_GATE
    pts = [(Vector((xs, Q_END, z)), Vector((1, 0, 0)))]
    for k in range(steps + 1):
        th = math.pi / 2 * k / steps
        p = Vector((cx + rx * math.cos(th), cy - ry * math.sin(th), z))
        n = Vector((math.cos(th) / rx, -math.sin(th) / ry, 0)).normalized()
        pts.append((p, n))
    for k in (1, 2, 3):
        x = lerp(cx, XL, k / 3); pts.append((Vector((x, gate_y(x, z), z)), Vector((0, -1, 0))))
    return pts
def corner_grid(side, z0, z1, rows, name, mat='paint'):
    zs = [lerp(z0, z1, k / (rows - 1)) for k in range(rows)]
    P = [[None] * rows for _ in corner_path(0)]
    for j, z in enumerate(zs):
        for i, (p, n) in enumerate(corner_path(z)): P[i][j] = (side * p.x, p.y, p.z)
    return add(surface(name, P, mat, lambda p: (side * (abs(p[0]) - (W - RC - 0.1)), p[1] - (Y_GATE + RC + 0.1), 0), roll=0.004, edges='bt'), False, sharp=SMOOTH)
TAIL_LAMPS = []
for side in (-1, 1):
    corner_grid(side, REAR_BUMPER_TOP - 0.01, LAMP_LO + 0.001, 3, f'cornerlow{side}') if LAMP_LO > REAR_BUMPER_TOP else None
    # Above the lamp: paint to the belt, rising to the kick-up's height at the side.
    zs = [LAMP_HI, lerp(LAMP_HI, BELT, 0.5)]
    P = []
    for i, (p, n) in enumerate(corner_path(LAMP_HI)):
        top = lerp(KICK, GATE_TOP, min(1, i / 9))
        P.append([(side * q.x, q.y, z) for z in (LAMP_HI, (LAMP_HI + top) / 2, top) for q, _ in [corner_path(z)[i]]])
    add(surface(f'cornerhigh{side}', P, 'paint', lambda p: (side * (abs(p[0]) - (W - RC - 0.1)), p[1] - (Y_GATE + RC + 0.1), 0), roll=0.004, edges='b'), False, sharp=SMOOTH)
    # The lamp's chamber: a channel round the corner, its rims flush, its back 3 cm in.
    path = corner_path((LAMP_LO + LAMP_HI) / 2)
    frames = [(Vector((side * p.x, p.y, 0)), Vector((-side * n.x, -n.y, 0)), Vector((0, 0, 1))) for p, n in path]
    depth = 0.03
    add(sweep(f'lamphouse{side}', frames, [(0, LAMP_LO), (0, LAMP_LO + 0.012), (depth, LAMP_LO + 0.012), (depth, LAMP_HI - 0.012), (0, LAMP_HI - 0.012), (0, LAMP_HI), (depth + 0.03, LAMP_HI), (depth + 0.03, LAMP_LO)], 'gloss'), False, sharp=math.radians(25))
    # The signature, measured: a red frame 13.5 cm wide and 35 cm tall standing 1.7 cm behind the body's surface,
    # its strokes 2.5 cm, each upright thickened inward by 1.5 cm over its middle; a clear reversing bar in
    # the frame and a red marker down the outer side.
    lens = [0.0]
    for (p0, _), (p1, _) in zip(path, path[1:]): lens.append(lens[-1] + (p1 - p0).length)
    def at(s):
        s = min(max(s, 0.0), lens[-1] - 1e-6)
        k = max(i for i in range(len(lens) - 1) if lens[i] <= s)
        t = (s - lens[k]) / (lens[k + 1] - lens[k])
        (p0, n0), (p1, n1) = path[k], path[k + 1]
        p = p0.lerp(p1, t); n = n0.lerp(n1, t).normalized(); tg = (p1 - p0).normalized()
        return Vector((side * p.x, p.y, 0)), Vector((-side * n.x, -n.y, 0)), Vector((side * tg.x, tg.y, 0))
    def line(name, pts, width, mat):
        fr = []
        for k, (s_, z) in enumerate(pts):
            s0, z0 = pts[max(0, k - 1)]; s1, z1 = pts[min(len(pts) - 1, k + 1)]
            ts, tz = s1 - s0, z1 - z0; l = math.hypot(ts, tz) or 1; ts, tz = ts / l, tz / l
            o, inward_, tg = at(s_)
            fr.append((o + Vector((0, 0, z)), inward_, (tg * -tz + Vector((0, 0, ts))).normalized()))
        add(sweep(name, fr, [(depth - 0.013, -width / 2), (depth - 0.013, width / 2), (depth - 0.004, width / 2), (depth - 0.004, -width / 2)], mat), False, sharp=math.radians(25))
    L = lens[-1]
    s_of = lambda x_: L - (x_ - XL)              # a point on the flat back, by its x
    sA, sB = s_of(0.8575), s_of(0.7525)            # the frame's stroke centres, measured
    z0, z1 = 0.0875, 0.4125
    h_ = 0.0125      # half a stroke: four straight strips overlapping at the corners
    line(f'signaturetop{side}', [(sA - h_, z1), (sB + h_, z1)], 0.025, 'tail'); line(f'signaturefoot{side}', [(sA - h_, z0), (sB + h_, z0)], 0.025, 'tail')
    line(f'signatureout{side}', [(sA, z0 + h_), (sA, z1 - h_)], 0.025, 'tail'); line(f'signaturein{side}', [(sB, z0 + h_), (sB, z1 - h_)], 0.025, 'tail')
    for s_ in (sA + 0.018, sB - 0.018): line(f'waist{side}{s_:.3f}', [(s_, 0.21), (s_, 0.30)], 0.014, 'tail')
    line(f'reverse{side}', [((sA + sB) / 2, 0.13), ((sA + sB) / 2, 0.37)], 0.010, 'silver')      # clear, and not a head lamp: it must not light with them
    line(f'sidemarker{side}', [(0.012, LAMP_LO + 0.08), (0.012, LAMP_HI - 0.08)], 0.014, 'tail')
    TAIL_LAMPS.append((at((sA + sB) / 2)[0] + Vector((0, 0, (z0 + z1) / 2))))
    # A narrow red reflector in the bumper's corner under each lamp.
    add(bevel(box(f'reflector{side}', (0.035, 0.02, 0.12), (side * 0.89, REAR - 0.006, -0.10), 'tail'), 0.006, 1))
    # The D pillar: black round the corner, from the quarter glass's rear edge to the back glass's side, leaning
    # forward with the back glass.
    rings = []
    for k in range(7):
        v = k / 6
        pts_o, pts_i = [], []
        for sidx in range(10):
            zb = lerp(KICK, GATE_TOP, min(1, sidx / 9)) - 0.004
            zt = GT(Q_REAR) + 0.02 if sidx < 5 else crown(Y_SPOIL) - 0.05
            z = lerp(zb, zt, v)
            yb = back_y(z) - 0.004
            rd = max(0.03, min(0.12, Q_REAR - 0.02 - yb))
            cx, cy = REAR_GLASS[0] - 0.01, yb + rd
            xs = glass_x(z) + 0.012
            if sidx == 0: p, n = Vector((xs, Q_REAR + 0.015, z)), Vector((1, 0, 0))
            else:
                th = math.pi / 2 * (sidx - 1) / 8
                p = Vector((cx + (xs - cx) * math.cos(th), cy - rd * math.sin(th), z))
                n = Vector((math.cos(th) / max(0.01, xs - cx), -math.sin(th) / rd, 0)).normalized()
            pts_o.append(p); pts_i.append(p - n * 0.04)
        rings.append([Vector((side * p.x, p.y, p.z)) for p in pts_o + pts_i[::-1]])
    bm = bmesh.new(); R = [[bm.verts.new(p) for p in r] for r in rings]
    n = len(rings[0])
    for r0, r1 in zip(R, R[1:]):
        for i in range(n): bm.faces.new((r0[i], r0[(i + 1) % n], r1[(i + 1) % n], r1[i]))
    bm.faces.new(R[0]); bm.faces.new(list(reversed(R[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    add(new_object(f'pillarD{side}', bm, 'gloss'), False, sharp=math.radians(40))

# The rear bumper: a black step across the back, its corners wrapping round to the rear arches, its middle
# lower under the spare; a hitch receiver and a hook (photographs 24 and 26).
REAR_TUCK = ARCHES[-1]['curve'][0][0] + 0.02
for side in (-1, 1):
    # The measured plan at the bumper's middle height, round from the back to the side.
    path = [(side * x_, REAR + dy, 0) for x_, dy in ((0.55, 0.0), (0.80, 0.0), (0.847, 0.045), (0.919, 0.095), (0.946, 0.145), (0.971, 0.195), (0.992, 0.245), (1.009, 0.295), (1.026, 0.345))] + [(side * (W + 0.03), REAR_TUCK, 0)]
    fr = plan_frames(chop(path, TAIL_LINE, TAIL_WALL, REAR_BUMPER_TOP) if CHAMFER else trim_path(path, 0.16, True))
    sign = -1 if side > 0 else 1
    prof = [(0, -0.46), (0, REAR_BUMPER_TOP - 0.015), (0.02, REAR_BUMPER_TOP), (0.24, REAR_BUMPER_TOP), (0.24, -0.50), (0.05, -0.50)]
    rf = [(o, n * sign, up) for o, n, up in fr]
    add(chopped_sweep(f'rearbumper{side}', rf, prof, 'accent', TAIL_LINE, TAIL_WALL, REAR_BUMPER_TOP, -0.50) if CHAMFER else sweep(f'rearbumper{side}', rf, prof, 'accent'), False, sharp=math.radians(35))
add(bevel(box('rearstep', (1.12, 0.24, 0.30), (0, REAR + 0.12, -0.33), 'accent'), 0.015, 2))
add(box('steppad', (1.0, 0.16, 0.012), (0, REAR + 0.10, -0.174), 'matte'), False)
add(bevel(box('hitch', (0.075, 0.08, 0.075), (0, REAR + 0.02, -0.36), 'gloss'), 0.008, 1))
add(bevel(box('rearhook', (0.03, 0.06, 0.06), (0.32, REAR + 0.01, -0.36), 'gloss'), 0.008, 1))
add(bevel(box('rearskid', (1.0, 0.05, 0.12), (0, REAR + 0.05, -0.44), 'silver', (0.35, 0, 0)), 0.02, 2))
# The swing gate's handle and hinges, and the stop lamp under the spoiler.
add(bevel(box('gatehandle', (0.035, 0.03, 0.16), (-0.62, Y_GATE - 0.016, 0.22), 'gloss'), 0.01, 2))
for z in (0.02, 0.40):
    add(bevel(box(f'hinge{z}', (0.10, 0.035, 0.05), (XL - 0.08, Y_GATE - 0.018, z), 'gloss'), 0.012, 2))

# ---- the roof: one curve, four Sky Panels, the bow, the rear deck --------------------------------------
# A grid over the roof's plan whose rows include the bays' edges, the bow's and the rear deck's, and whose
# columns include the openings' sides and the spine's: the bays are cells left out, so the openings are
# part of the roof's own edge flow. The front spine lifts out with the panels; the rear one stays (GMC's
# guide: "the rear I-Bar can't be removed"). Its edge rolls down to the glass.
XR = glass_x(0.88) + 0.012
RX = [0.0, 0.016, 0.10, 0.25, 0.40, 0.55, 0.66, 0.725, 0.745, 0.765, 0.785, 0.797, XR]
RDZ = lambda x: -0.022 * (min(x, 0.745) / 0.9) ** 2 - (0.0 if x <= 0.745 else {0.765: 0.012, 0.785: 0.03, 0.797: 0.05}.get(x, 0.0))
def roof_halfwidth(y):
    if y > ROOF_Y0 - 0.06: return XR - 0.03 * smooth(y, ROOF_Y0 - 0.06, ROOF_Y0)
    if y < Q_REAR + 0.10:
        t = min(1.0, (Q_REAR + 0.10 - y) / (Q_REAR + 0.10 - Y_SPOIL))
        return 0.74 + (XR - 0.74) * math.sqrt(max(0.0, 1 - t * t))
    return XR
ry = sorted({ROOF_Y0, ROOF_Y0 - 0.012, ROOF_Y0 - 0.03, ROOF_Y0 - 0.055, BAYS[0][0] + 0.012, BAYS[0][0], 0.40, 0.2, 0.0, BAYS[0][1], BOW[1], -0.5, -0.7, -0.9, -1.05, BAYS[1][1],
    BAYS[1][1] - 0.012} | {BAYS[1][1] - 0.15 - k * 0.15 for k in range(int((BAYS[1][1] - 0.15 - (Q_REAR + 0.10)) / 0.15) + 1)} | {Q_REAR + 0.10, Q_REAR + 0.05, Q_REAR + 0.02, Q_REAR - 0.01, Q_REAR - 0.03, Y_SPOIL + 0.01, Y_SPOIL}, reverse=True)
ry = [y for y in ry if Y_SPOIL <= y <= ROOF_Y0]
def roof_z(x, y):
    curl = -0.035 * (1 - smooth(ROOF_Y0 - y, 0, 0.055)) - 0.022 * smooth(y, Y_SPOIL + 0.035, Y_SPOIL)
    return crown(y) + RDZ(abs(x)) + curl
def roof_point(x, y):
    hw = roof_halfwidth(y); k = abs(x) / XR
    xx = math.copysign(hw * k if abs(x) > 0.74 or hw < XR - 1e-6 else abs(x), x) if x else 0.0
    if abs(x) >= XR - 1e-6: return (math.copysign(hw, x), y, GT(y) + 0.006 if y > Q_REAR else roof_z(XR * 0.97, y) - 0.03)
    return (xx, y, roof_z(abs(x), y))
rxs = [-x for x in reversed(RX[1:])] + RX
roof_cols = [[roof_point(x, y) for y in ry[::-1]] for x in rxs]
ry_up = ry[::-1]
def bay_cell(i, j):
    x0, x1 = rxs[i], rxs[i + 1]; y0, y1 = ry_up[j], ry_up[j + 1]
    for k, (a, b) in enumerate(BAYS):
        if b <= y0 and y1 <= a:
            inner = 0.016 if k == 1 else -0.001       # the front bay is open across the middle (its spine lifts out)
            if (x0 >= inner - 1e-6 and x1 <= 0.725 + 1e-6) or (x1 <= -inner + 1e-6 and x0 >= -0.725 - 1e-6) or (k == 0 and -0.017 < x0 and x1 < 0.017): return True
    return False
roof_shell = surface('roofshell', roof_cols, 'gloss', lambda p: (p[0] * 0.3, 0, 1), skip=bay_cell)
sol = roof_shell.modifiers.new('thick', 'SOLIDIFY'); sol.thickness = 0.022; sol.offset = -1; sol.use_rim = True; sol.material_offset = 1; sol.material_offset_rim = 1
roof_shell.data.materials.append(MAT['cabin'])
add(roof_shell, False, sharp=SMOOTH)
# Three amber markers along the header over the screen, three red ones on the spoiler; the fin follows the
# roof's rear edge on every build (it was placed by a fixed number, which stranded it mid-roof on the 6x6).
for k in (-1, 0, 1):
    add(bevel(box(f'roofmarker{k}', (0.085, 0.045, 0.024), (k * 0.20, ROOF_Y0 - 0.03, roof_z(k * 0.2, ROOF_Y0 - 0.03) + 0.008), 'amber', (0.3, 0, 0)), 0.008, 2))
    add(bevel(box(f'rearmarker{k}', (0.085, 0.035, 0.02), (k * 0.20, Y_SPOIL + 0.05, roof_z(k * 0.2, Y_SPOIL + 0.05) + 0.006), 'tail'), 0.006, 1))
FIN_Y = Y_SPOIL + 0.20
fin = prism('fin', [(FIN_Y + 0.13, crown(FIN_Y + 0.13) - 0.03), (FIN_Y - 0.01, crown(FIN_Y) + 0.07), (FIN_Y - 0.03, crown(FIN_Y - 0.03) - 0.03)], -0.022, 0.022, 'gloss')
add(bevel(fin, 0.008, 1))
add(bevel(box('stoplamp', (0.50, 0.025, 0.02), (0, Y_SPOIL + 0.02, roof_z(0, Y_SPOIL + 0.02) - 0.035), 'tail'), 0.006, 1))
# The Sky Panels: four tinted panes the same size, flush in the bays, and the front spine between the front
# pair. Their own mesh, `omega-roof`, which the game lifts off; the bow and the rear spine stay.
roof_parts = []
for k, (a, b) in enumerate(BAYS):
    for side in (-1, 1):
        xs = [lerp(0.03, 0.72, t / 5) for t in range(6)]; ys = [lerp(a - 0.01, b + 0.01, t / 5) for t in range(6)]
        P = [[(side * x, y, roof_z(x, y) - 0.001) for y in ys] for x in xs]
        o = surface(f'panel{k}{side}', P, 'glass', lambda p: (0, 0, 1))
        s = o.modifiers.new('thick', 'SOLIDIFY'); s.thickness = 0.018; s.offset = -1; s.use_rim = True
        roof_parts.append(finish(o, False, True))
xs = [-0.015, 0, 0.015]; ys = [lerp(BAYS[0][0] - 0.005, BAYS[0][1] + 0.005, t / 6) for t in range(7)]
o = surface('spine0', [[(x, y, roof_z(0, y) + 0.004) for y in ys] for x in xs], 'gloss', lambda p: (0, 0, 1))
s = o.modifiers.new('thick', 'SOLIDIFY'); s.thickness = 0.032; s.offset = -1; s.use_rim = True
roof_parts.append(finish(o, False))
roof_parts[-1].data.set_sharp_from_angle(angle=math.radians(40))

# ---- the spare under its hard cover (photographs 15, 24, 25, 26) -----------------------------------------
SPARE_Z = 0.285                   # measured: the spare's middle, its cover's face 0.31 m behind the gate
def disc(name, radius, depth, y, mat, segments=28):
    bm = bmesh.new(); bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segments, radius1=radius, radius2=radius, depth=depth,
        matrix=Matrix.Translation((0, y, SPARE_Z)) @ Matrix.Rotation(math.pi / 2, 4, 'X'))
    return new_object(name, bm, mat)
add(bevel(disc('sparetyre', 0.447, 0.30, Y_GATE - 0.14, 'matte'), 0.03, 2))
add(bevel(disc('sparecover', 0.39, 0.05, Y_GATE - 0.305, 'paint'), 0.018, 2))
add(bevel(disc('spareboss', 0.225, 0.03, Y_GATE - 0.335, 'paint', 20), 0.012, 1))
add(bevel(box('sparemount', (0.20, 0.05, 0.30), (0, Y_GATE - 0.01, SPARE_Z), 'gloss'), 0.01, 1))

# ---- mirrors (the owner, after beta v26.12.812: they faced the wrong way; photographs 17, 18, 19) --------
# A blocky body-colour shell, wider across than it is deep, its open face to the rear holding the glass; its
# lower part black with the dark signal strip across the front; on a black stalk off the door under the glass.
for side in (-1, 1):
    cx, cy, cz = side * 1.07, 0.6625, 0.52          # measured: glass face at y 0.60, x 0.96 to 1.18, z 0.43 to 0.61
    add(bevel(box(f'mirrorshell{side}', (0.22, 0.115, 0.135), (cx, cy + 0.0075, cz + 0.0325), 'paint'), 0.018, 2))
    add(bevel(box(f'mirrorbase{side}', (0.22, 0.115, 0.07), (cx, cy + 0.0075, cz - 0.068), 'gloss'), 0.012, 2))
    add(box(f'mirrorsignal{side}', (0.205, 0.006, 0.022), (cx, cy + 0.068, cz - 0.03), 'glass'), False)
    add(box(f'mirrorsignalside{side}', (0.006, 0.09, 0.022), (cx + side * 0.113, cy + 0.02, cz - 0.03), 'glass'), False)
    # The rim stands 2.5 cm behind the shell's back face, round the glass set inside it.
    # A thin gloss black bezel round the glass, which fills nearly the whole rear face (measured: 0.22 by 0.18 m).
    for dz in (-0.093, 0.093): add(box(f'mirrorrimh{side}{dz}', (0.22, 0.025, 0.014), (cx, cy - 0.0625, cz + dz), 'gloss'), False)
    for dx in (-0.103, 0.103): add(box(f'mirrorrimv{side}{dx}', (0.014, 0.025, 0.2), (cx + dx, cy - 0.0625, cz), 'gloss'), False)
    add(box(f'mirrorglass{side}', (0.194, 0.005, 0.174), (cx, cy - 0.0525, cz), 'mirror'), False)
    # The stalk: from the door's skin under the glass out and up to the shell's foot.
    foot = Vector((side * (W - d(0.33) - 0.01), 0.71, 0.33)); top = Vector((side * 0.99, cy + 0.02, cz - 0.09))
    mid = (foot + top) / 2; v = top - foot
    add(bevel(box(f'mirrorstalk{side}', (0.05, 0.06, v.length + 0.03), tuple(mid), 'gloss', (math.atan2(v.y, v.z) * -1, math.atan2(v.x, v.z), 0)), 0.012, 1))
    # Flush door handles in body colour (photograph 28).
    for y in (0.05, -0.81):
        add(bevel(box(f'handle{side}{y}', (0.012, 0.19, 0.034), (side * (X(y) - d(0.145) + 0.005), y, 0.145), 'paint'), 0.004, 1))

# ---- under the body: steel armour, arms ------------------------------------------------------------
# The owner, 8 December 2026: a proper shiny steel armour plate under the vehicle. Behind the front shield the
# battery's armour runs the whole length between the wheels: a broad stamped plate with ribs along it, wider
# between the axles, rising at the tail to the rear bumper. Lower arms of bright metal show in each well.
belly_front, belly_rear = FRONT - 0.36, REAR + 0.34
BELLY_X = min(0.56, min(well_depth(a, a['axle']) for a in ARCHES) - 0.06)      # narrower where the wheels turn
add(bevel(box('belly', (2 * BELLY_X, belly_front - belly_rear, 0.03), (0, (belly_front + belly_rear) / 2, SILL - 0.06), 'silver'), 0.008, 1))
rho_ = math.hypot(WHEEL_R, WHEEL_HW) + 0.10
span0, span1 = AXLES[0] - rho_, AXLES[1] + rho_
if CONFIG != '6x6' and span0 - span1 > 0.3:
    for side in (-1, 1): add(bevel(box(f'bellyside{side}', (0.96 - BELLY_X + 0.02, span0 - span1, 0.03), (side * (0.96 + BELLY_X - 0.02) / 2, (span0 + span1) / 2, SILL - 0.06), 'silver'), 0.008, 1))
for x in [BELLY_X * k for k in (-0.75, -0.375, 0.0, 0.375, 0.75)]:
    add(box(f'bellyrib{x}', (0.05, belly_front - belly_rear - 0.3, 0.012), (x, (belly_front + belly_rear) / 2, SILL - 0.079), 'silver'), False)
add(bevel(box('tailshield', (min(1.05, 2 * BELLY_X + 0.1), 0.42, 0.03), (0, REAR + 0.17, SILL + 0.035), 'silver', (-0.5, 0, 0)), 0.008, 1))
ARMS = []
# On tracks the wells carry no wheel arms: a pod's inner face swings 0.31 m in from its hub at full lock, past where
# the arms would end, and the pods hang on their own mounts, which the game draws.
arm_end = HUB_X - WHEEL_HW - 0.02
for y in (AXLES if not PODS else []):
    for side in (-1, 1):
        for dy in (-0.11, 0.11):
            o = box(f'arm{y}{side}{dy}', (arm_end - 0.56, 0.05, 0.04), (side * (0.56 + (arm_end - 0.56) / 2), y + dy, REST_HUB - 0.10), 'silver')
            add(o, False); ARMS.append(o)

# ---- cabin: floor, walls, dashboard, screens, console, door cards, four seats -----------------------------
# The owner's cockpit photograph, 8 December 2026: an upright dash with a flat top just under the belt, a cluster
# behind a squared wheel, a wide screen standing in the middle over a bank of switches, bronze vents at the dash's
# ends, a tall wide console, and two-tone seats. The driver's eye (OMEGA_EYE in omegaBody.ts) is at his head, so
# from the seat the dash's top, both screens and the wheel's rim show under the screen's view of the bonnet.
wall = 0.775                                   # the cabin's side walls, inside the doors and their dropped glass
CAB_REAR = Y_GATE + 0.10                       # the cabin's back wall, inside the tailgate
cab_front = 0.96
CAB_FRONT_LOW = min(1.00, AXLES[0] - math.hypot(WHEEL_R, WHEEL_HW) - 0.06)
# The floor and the side walls stop at each well: the well's own liner is the cabin's wall there.
def outside_wells(y0, y1):
    """The spans of [y1, y0] (y0 > y1) that lie clear of every wheel well, as (front, rear) pairs."""
    rho_w = math.hypot(WHEEL_R, WHEEL_HW) + 0.05
    cuts = sorted([(a['curve'][-1][0] + 0.03, a['curve'][0][0] - 0.03) for a in ARCHES] + [(a_ + rho_w, a_ - rho_w) for a_ in AXLES])
    spans, top = [], y0
    for hi_, lo_ in sorted(cuts, reverse=True):
        if lo_ >= top or hi_ <= y1: continue
        if hi_ < top: spans.append((top, hi_))
        top = min(top, lo_)
    if top > y1: spans.append((top, y1))
    return [(a, b) for a, b in spans if a - b > 0.05]
FLOOR_IN = min(well_depth(a, a['axle']) for a in ARCHES) - 0.01
add(box('floor', (2 * FLOOR_IN, CAB_FRONT_LOW - (CAB_REAR), 0.03), (0, (CAB_FRONT_LOW + CAB_REAR) / 2, SILL + 0.025), 'cabin'), False)
for a_, b_ in outside_wells(CAB_FRONT_LOW, CAB_REAR):
    for side in (-1, 1):
        add(box(f'floorside{side}{a_:.2f}', (wall - FLOOR_IN, a_ - b_, 0.03), (side * (wall + FLOOR_IN) / 2, (a_ + b_) / 2, SILL + 0.025), 'cabin'), False)
        add(box(f'cabwall{side}{a_:.2f}', (0.015, a_ - b_, BELT - 0.02 - SILL), (side * (wall + 0.0075), (a_ + b_) / 2, (BELT - 0.02 + SILL) / 2), 'cabin'), False)
add(box('firewall', (2 * wall, 0.03, 0.72), (0, CAB_FRONT_LOW + 0.015, SILL + 0.36), 'cabin'), False)
for side in (-1, 1):
    add(box(f'cabsill{side}', (0.11, 0.96 - (-1.0), 0.02), (side * (wall + 0.055), (0.96 - 1.0) / 2, BELT - 0.014), 'cabin'), False)
    add(box(f'cabkick{side}', (0.11, -1.0 - (CAB_REAR + 0.01), KICK - BELT + 0.01), (side * (wall + 0.055), (-1.0 + CAB_REAR + 0.01) / 2, (KICK + BELT) / 2 - 0.01), 'cabin'), False)
GATE_IN = min(wall, HUB_X - (WHEEL_HW * math.cos(DESIGN_LOCK[1]) + WHEEL_R * math.sin(DESIGN_LOCK[1])) - 0.04)      # inside the rear tyres at their design lock
add(box('gatewall', (2 * GATE_IN, 0.015, GATE_TOP - 0.01 - SILL), (0, CAB_REAR - 0.008, (GATE_TOP - 0.01 + SILL) / 2), 'cabin'), False)
DASH_TOP = BELT - 0.025
add(bevel(box('dash', (2 * wall - 0.02, 0.50, 0.30), (0, 0.79, DASH_TOP - 0.15), 'cabin'), 0.04, 1))
dash_face = cab_front - 0.42                              # the dash's face toward the seats
add(box('dashstrip', (0.60, 0.012, 0.026), (0.47, dash_face - 0.004, DASH_TOP - 0.10), 'bronze'), False)
add(box('dashshelf', (0.64, 0.012, 0.075), (0.47, dash_face - 0.003, DASH_TOP - 0.165), 'trimlight'), False)
for x in (-(wall - 0.06), wall - 0.06): add(box(f'vent{x}', (0.05, 0.014, 0.17), (x, dash_face - 0.005, DASH_TOP - 0.12), 'bronze'), False)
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
add(box('rearconsole', (0.20, 0.55, 0.25), (0, -1.05, -0.16), 'cabin'), False)
# The mirror under the header.
add(box('mirror', (0.25, 0.025, 0.065), (0, 0.60, crown(0.60) - 0.10), 'gloss'), False)
# Door cards: a lighter panel under the glass and an armrest, front and rear on each side; a grab handle on each
# front pillar.
for side in (-1, 1):
    for name, y, long in (('front', 0.05, 0.92), ('rear', -0.72, 0.86)):
        add(box(f'card{name}{side}', (0.02, long, 0.26), (side * (wall - 0.012), y, BELT - 0.19), 'trimlight'), False)
        add(bevel(box(f'armrest{name}{side}', (0.085, long * 0.72, 0.055), (side * (wall - 0.05), y - 0.04, BELT - 0.31), 'seat'), 0.015, 1))
    add(box(f'grab{side}', (0.03, 0.03, 0.20), (side * (wall - 0.075), 0.80, BELT + 0.16), 'cabin', (0.55, 0, 0)), False)
# Front seats either side of the console; the rear pair narrower, clear of the rear wells' inner walls.
for x, y, wide in ((-0.45, -0.22, 0.52), (0.45, -0.22, 0.52), (-0.30, -1.17, 0.36), (0.30, -1.17, 0.36)):
    add(bevel(box(f'squab{x}{y}', (wide, 0.52, 0.13), (x, y + 0.05, -0.20), 'seat'), 0.05, 1))
    add(bevel(box(f'backrest{x}{y}', (wide - 0.02, 0.12, 0.62), (x, y - 0.26, 0.13), 'seat', (-0.13, 0, 0)), 0.05, 1))
    add(bevel(box(f'headrest{x}{y}', (min(0.25, wide - 0.08), 0.09, 0.17), (x, y - 0.31, 0.55), 'seat', (-0.13, 0, 0)), 0.035, 1))
    # Two-tone: a lighter middle on the cushion and the backrest, and a small bronze plaque at its top.
    add(box(f'squabmid{x}{y}', (wide - 0.22, 0.40, 0.012), (x, y + 0.06, -0.131), 'trimlight'), False)
    add(box(f'backmid{x}{y}', (wide - 0.24, 0.012, 0.42), (x, y - 0.198, 0.11), 'trimlight', (-0.13, 0, 0)), False)
    add(box(f'plaque{x}{y}', (0.07, 0.012, 0.022), (x, y - 0.232, 0.375), 'bronze', (-0.13, 0, 0)), False)

# The steering wheel: its own mesh, `omega-steering`, turning about its column. Left-hand drive.
SEAT = Vector((-0.45, -0.27, -0.05))                     # the driver's hips
WHEEL_AT, WHEEL_RAKE, WHEEL_RIM = Vector((-0.45, 0.16, 0.36)), 0.42, 0.17    # STEERING_PIVOT in omegaGlb.ts
def build_steering():
    axis = Vector((0, -math.cos(WHEEL_RAKE), math.sin(WHEEL_RAKE))); q = axis.to_track_quat('Z', 'Y')
    pieces = []
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, segments=8, radius=0.016)
    bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, 'X'))
    bmesh.ops.translate(bm, verts=bm.verts, vec=(WHEEL_RIM, 0, 0))
    bmesh.ops.spin(bm, geom=bm.verts[:] + bm.edges[:], cent=(0, 0, 0), axis=(0, 0, 1), angle=math.tau, steps=24, use_merge=True)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    pieces.append(new_object('rim', bm, 'cabin'))
    for a in (0, math.pi, -math.pi / 2):
        pieces.append(box('spoke', (WHEEL_RIM - 0.03, 0.03, 0.012), ((WHEEL_RIM / 2 + 0.015) * math.cos(a), (WHEEL_RIM / 2 + 0.015) * math.sin(a), -0.012), 'cabin', (0, 0, a)))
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

# ---- checks: refuse to export a broken body -------------------------------------------------------
EYE = Vector((-0.45, -0.16, 0.72))          # the driver's eye in the game (OMEGA_EYE, game frame -> Blender)
def samples(o):
    """Every vertex of an object and points spread over each of its faces, as an (n, 3) array."""
    me = o.data; co = np.array([v.co[:] for v in me.vertices])
    pts = [co]
    for p in me.polygons:
        vs = co[list(p.vertices)]; c = vs.mean(axis=0)
        for k in (0.33, 0.66): pts.append(vs + (c - vs) * k)
        pts.append(c[None, :])
    return np.concatenate(pts)
def wheel_clearance(P, front_yaw=0.0, rear_yaw=0.0, up=0.0, axles=None):
    """The least distance from points P to the tyres: each turned through +-its yaw, from rest to `up` above it."""
    best = 1e9
    for a in (axles or AXLES):
        yaw = front_yaw if a == AXLES[0] else rear_yaw
        for side in (-1, 1):
            hub = np.array([side * HUB_X, a])
            near = P[(np.abs(P[:, 1] - a) < 1.2) & (np.abs(P[:, 0] - side * HUB_X) < 1.2) & (P[:, 2] < REST_HUB + up + WHEEL_R + 0.3)]
            if not len(near): continue
            hz = np.clip(near[:, 2], REST_HUB, REST_HUB + up); dz = near[:, 2] - hz
            n_ = 12 if yaw > 0 else 0
            for k in range(-n_, n_ + 1):
                th = yaw * k / max(1, n_); c, s = math.cos(th), math.sin(th)
                rel = near[:, :2] - hub
                ax = np.abs(rel[:, 0] * c + rel[:, 1] * s)          # along the axle
                fw = -rel[:, 0] * s + rel[:, 1] * c                  # along the tread
                radial = np.sqrt(fw ** 2 + dz ** 2) - WHEEL_R
                across = ax - WHEEL_HW
                out = np.sqrt(np.maximum(radial, 0) ** 2 + np.maximum(across, 0) ** 2) + np.minimum(np.maximum(radial, across), 0)
                if float(out.min()) < best: best = float(out.min()); WORST_POINT[:] = list(near[int(out.argmin())])
    return best
WORST_POINT = [0, 0, 0]
problems = []
for o in PARTS:
    for v in o.data.vertices:
        if not all(math.isfinite(c) for c in v.co): problems.append(f'{o.name} has a point that is not finite'); break
    small = sum(1 for p in o.data.polygons if p.area < 1e-9)
    if small: problems.append(f'{o.name} has {small} faces of no area')
clear_parts = [o for o in PARTS if o not in ARMS]
cloud = np.concatenate([samples(o) for o in clear_parts])
gear_clear = wheel_clearance(cloud)                       # every tyre at rest, straight ahead
worst = min(clear_parts, key=lambda o: wheel_clearance(samples(o)))
worst_clear = wheel_clearance(samples(worst))
def most(test, hi):
    """The largest value up to hi for which test(value) still keeps the tyres off the body (bisection)."""
    lo_ = 0.0
    if test(hi) >= 0: return hi
    for _ in range(14):
        m = (lo_ + hi) / 2
        if test(m) >= 0: lo_ = m
        else: hi = m
    return lo_
fronts, rears = [AXLES[0]], AXLES[1:]
for o in sorted(clear_parts, key=lambda o: wheel_clearance(samples(o), front_yaw=math.radians(30), axles=fronts))[:3]: print('OMEGA lock-limit at 30 degrees', o.name, round(wheel_clearance(samples(o), front_yaw=math.radians(30), axles=fronts), 3))
for o in sorted(clear_parts, key=lambda o: wheel_clearance(samples(o), rear_yaw=math.radians(10), axles=rears))[:3]: print('OMEGA rear-lock-limit at 10 degrees', o.name, round(wheel_clearance(samples(o), rear_yaw=math.radians(10), axles=rears), 3))
TRAVEL_FRONT = most(lambda t: wheel_clearance(cloud, up=t, axles=fronts), 0.40)
TRAVEL_REAR = most(lambda t: wheel_clearance(cloud, up=t, axles=rears), 0.40)
LOCK_FRONT = math.degrees(most(lambda a_: wheel_clearance(cloud, front_yaw=a_, axles=fronts), math.radians(60)))
LOCK_REAR = math.degrees(most(lambda a_: wheel_clearance(cloud, rear_yaw=a_, axles=rears), math.radians(60)))
print(f'OMEGA {CONFIG} wheels: the measured arches leave the game\'s tyre (radius {WHEEL_R:.3f}, hub z {REST_HUB:.3f}) {TRAVEL_FRONT:.3f} m of upward travel '
      f'at the front and {TRAVEL_REAR:.3f} m at the rear before it touches (the game asks {TRAVEL / 2:.3f}); steering at rest to {LOCK_FRONT:.0f} degrees '
      f'at the front and {LOCK_REAR:.0f} at the rear (the game asks {math.degrees(FRONT_YAW):.0f} and {math.degrees(REAR_YAW):.0f} with crab)')
print(f'OMEGA {CONFIG} audit: the closest point is at ({WORST_POINT[0]:.3f}, {WORST_POINT[1]:.3f}, {WORST_POINT[2]:.3f})')
eye_clear, eye_part = min((float(np.linalg.norm(samples(o) - np.array(EYE[:]), axis=1).min()), o.name) for o in PARTS + [steering])
lo = cloud.min(axis=0); hi = cloud.max(axis=0)
print(f'OMEGA {CONFIG} audit: extent y {lo[1]:.3f} to {hi[1]:.3f}, x {lo[0]:.3f} to {hi[0]:.3f}, z {lo[2]:.3f} to {hi[2]:.3f}')
print(f'OMEGA {CONFIG} audit: {BODY_GEAR} tyres clear the body by {gear_clear:.3f} m at the closest (nearest part {worst.name}, {worst_clear:.3f} m)')
print(f'OMEGA {CONFIG} audit: the driver\'s eye is {eye_clear:.3f} m from the nearest surface ({eye_part}); body {hi[1] - lo[1]:.3f} m long, {hi[0] - lo[0]:.3f} m wide (mirrors), {hi[2] - GROUND:.3f} m tall')
if gear_clear < 0.01: problems.append(f'a tyre at rest comes within {gear_clear:.3f} m of the body ({worst.name})')
if eye_clear < 0.25: problems.append(f'a surface comes within {eye_clear:.3f} m of the driver\'s eye')
if not (4.9 + STRETCH < hi[1] - lo[1] < 5.7 + STRETCH and 1.9 < hi[2] - GROUND < 2.05): problems.append('the body is not the size of the truck')
if problems: raise SystemExit(f'OMEGA {CONFIG}: refusing to export: ' + '; '.join(problems))

shell = join('omega-body', PARTS)
tris = lambda o: sum(len(p.vertices) - 2 for p in o.data.polygons)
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
    R, W_ = radius, width / 2
    rim = 0.232            # an 18 inch rim whatever the tyre: a bigger tyre is more sidewall
    tyre = spin_profile('tyre', [
        (rim, -W_ * 0.80), (rim + 0.025, -W_ * 0.94), (R * 0.78, -W_ * 1.03), (R * 0.93, -W_ * 1.01), (R * 0.985, -W_ * 0.92), (R, -W_ * 0.74),
        (R, W_ * 0.74), (R * 0.985, W_ * 0.92), (R * 0.93, W_ * 1.01), (R * 0.78, W_ * 1.03), (rim + 0.025, W_ * 0.94), (rim, W_ * 0.80)], 24, 'tyre')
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
            place(box(f'crown{k}{sgn}', (W_ * 0.50, pitch * 0.70, tall), (sgn * W_ * 0.27, 0, R + tall / 2 - 0.004), 'tyre', (0, 0, sgn * 0.08)), k, half)
            # The shoulder: a long block and a short one by turns, standing between the crown's blocks.
            long = (k % 2 == 0)
            wide = W_ * (0.40 if long else 0.30)
            place(box(f'shoulder{k}{sgn}', (wide, pitch * 0.68, tall + 0.004), (sgn * (W_ * 0.99 - wide / 2), 0, R + tall / 2 - 0.006), 'tyre'), k, half + 0.5)
            # Over the edge and down the sidewall: a slanted lug under each shoulder block, deeper under the long ones.
            deep = R * (0.135 if long else 0.085) * (1.5 if knobs else 1.0)
            if knobs or long: place(box(f'lug{k}{sgn}', (0.018 if not knobs else 0.05, pitch * 0.50, deep), (sgn * W_ * 1.005, 0, R * 0.975 - deep / 2), 'tyre', (0, sgn * 0.10, 0)), k, half + 0.5)
    # The rim, on the outer side: a barrel, a dish falling to the hub, and the beadlock ring standing proud of both.
    face = -W_ * 0.80
    barrel = spin_profile('barrel', [(rim, W_ * 0.80), (rim - 0.02, W_ * 0.70), (rim - 0.03, face + 0.05), (rim - 0.012, face + 0.012), (rim, face)], 20, 'wheel')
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

def imported_pod(path):
    """The shared pod from its own file (--pod), in place of the one built here. Its convention is the
    wheel's: a left-hand unit, origin at the hub, its length along Blender +Y (forward), +Z up, its outer
    face toward -X; the game turns it half round about the vertical for the right side, where its outer
    face points +X. In the file's own glTF frame that is +Y up and -Z forward, as every Mira mesh is."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    meshes = [o for o in bpy.data.objects if o not in before and o.type == 'MESH']
    for o in bpy.data.objects:
        if o not in before and o.type != 'MESH': bpy.data.objects.remove(o, do_unlink=True)
    if not meshes: raise SystemExit(f'OMEGA: {path} has no mesh to use as the pod')
    for o in meshes:
        o.parent = None
        mesh = o.data.copy(); mesh.transform(o.matrix_world); o.data = mesh; o.matrix_world = Matrix.Identity(4)
        for m in o.data.materials:
            if m and m.name.split('.')[0] in MAT: pass
    return join('omega-pod', meshes)

wheel = build_wheel(TYRE_R, TYRE_W, CONFIG == 'offroad')
pod = (imported_pod(POD_FILE) if POD_FILE else build_pod(1.3, TYRE_W + 0.06)) if PODS else None
for o in (wheel, pod):
    if o: o.data.set_sharp_from_angle(angle=0.6)     # round things shade round; blocks, lugs and spokes keep their edges

# Stand a copy of the wheel on every hub for the render, and the spare on the tailgate. The game places its own.
shown = []
running = pod or wheel
scale = 1.0 if pod else WHEEL_R / (TYRE_R * 1.0)
for y in AXLES:
    for side in (-1, 1):
        w = running.copy(); w.data = running.data; COLLECTION.objects.link(w)
        # Pods stand on the game's hubs as they are today, wheels where the game has them.
        at = (side * POD_HUB_X, y, POD_HUB_Z) if pod else (side * HUB_X, y, REST_HUB)
        w.matrix_world = Matrix.Translation(at) @ Matrix.Rotation(0 if side < 0 else math.pi, 4, 'Z') @ Matrix.Scale(scale, 4)
        shown.append(w)
if pod: pod.hide_render = True
wheel.hide_render = True

def audit(o):
    """Open edges, edges shared by more than two faces, and the signed volume, after welding split corners."""
    bm = bmesh.new(); bm.from_mesh(o.data); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    result = (sum(1 for e in bm.edges if len(e.link_faces) == 1), sum(1 for e in bm.edges if len(e.link_faces) > 2), bm.calc_volume(signed=True)); bm.free()
    return result

# ---- the distant builds -----------------------------------------------------------------------------
# Rule 4 of the vehicle pattern: a distant build is its own mesh, not the close one thinned by level. Each is
# a closed loft of cross-sections taken from the same measurements: paint below the belt, black above,
# the cladding at the foot, the wells as notches in the sections over each wheel; on plain wheels.
def far_section(y, n_side):
    """One cross-section's right half, floor centre to roof centre, as (x, z), with its materials."""
    front = y > HOOD_Y0; rear = y < Y_GATE + 0.02
    Xs = X(min(y, FACE_Y))
    az = arch_z(y)
    low = max(az, Z_BC) if az > -1e8 else (BUMPER_TOP if y > AXLES[0] + 0.6 else (REAR_BUMPER_TOP if y < min(AXLES) - 0.6 else Z_BC))
    if front:
        top = hood_base(min(y, 2.45)) + 0.02
        flank = [(Xs - d(z), z) for z in [lerp(low, te(y), k / (n_side - 1)) for k in range(n_side)]]
        roofl = [(Xs - 0.16, top + 0.035), (0.0, top + 0.014)]
        mats = ['accent', 'accent'] + ['paint'] * (n_side - 1) + ['paint', 'paint']
    else:
        belt = quarter_top(y) if y < -1.1 else BELT
        flank = [(Xs - d(z), z) for z in [lerp(low, belt, k / (n_side - 1)) for k in range(n_side)]]
        cz = crown(max(Y_SPOIL, min(ROOF_Y0, y)))
        roofl = [(glass_x(BELT), BELT + 0.01), (XR, GT(max(Y_SPOIL, min(ROOF_Y0, y)))), (0.86, cz - 0.02), (0.0, cz)]
        mats = ['accent', 'accent'] + ['paint'] * (n_side - 1) + ['gloss', 'gloss', 'gloss', 'gloss']
    well = 0.60 if az > -1e8 else Xs - 0.05
    pts = [(0.0, SILL), (0.58, SILL), (well, low)] + flank + roofl
    return pts, mats
def distant(name, n_y, n_side, sides):
    ys = sorted(set([FRONT - 0.04, CHAMFER_Y, 2.30] + [lerp(REAR + 0.06, FRONT - 0.04, k / (n_y - 1)) for k in range(n_y)] +
        [y for a in ARCHES for y in (a['curve'][0][0] + 0.01, a['axle'] - 0.3, a['axle'] + 0.3, a['curve'][-1][0] - 0.01)]), reverse=True)
    ys = [y for y in ys if REAR + 0.06 <= y <= FRONT - 0.04]
    bm = bmesh.new()
    rings = []
    ring_mats = None
    sections = [far_section(y, n_side) for y in ys]
    count = min(len(s[0]) for s in sections)
    for y, (half, mats) in zip(ys, sections):
        if len(half) != count:
            # A bonnet section has fewer points than a cabin one: repeat its last point to match.
            half = half[:-1] + [half[-1]] * (count - len(half) + 1) if len(half) < count else half[:count]
        right = [bm.verts.new((x, y, z)) for x, z in half]
        left = [bm.verts.new((-x, y, z)) for x, z in half[-2:0:-1]]
        rings.append((right + left, mats))
    n = len(rings[0][0])
    for (a, ma), (b, mb) in zip(rings, rings[1:]):
        for k in range(n):
            if len({a[k].co[:], b[k].co[:], b[(k + 1) % n].co[:], a[(k + 1) % n].co[:]}) < 3: continue
            try: f = bm.faces.new((a[k], b[k], b[(k + 1) % n], a[(k + 1) % n]))
            except ValueError: continue
            half_n = count - 1
            idx = k if k < count else (n - k)
            idx = min(idx, len(ma) - 1)
            f.material_index = {'paint': 0, 'gloss': 1, 'accent': 2}[ma[idx]]
    bm.faces.new(rings[0][0]); bm.faces.new(list(reversed(rings[-1][0])))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    whole = new_object(name + '-body', bm, ['paint', 'gloss', 'accent'])
    finish(whole, False); whole.data.set_sharp_from_angle(angle=math.radians(40))
    pieces = [whole]
    for y in AXLES:
        for side in (-1, 1):
            fr_, fhw, fx, fz = (POD_HUB_Z - POD_GROUND, 0.21, POD_HUB_X, POD_HUB_Z) if PODS else (WHEEL_R, WHEEL_HW, HUB_X, REST_HUB)
            bm = bmesh.new(); bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=True, segments=sides, radius1=fr_, radius2=fr_, depth=2 * fhw - 0.03,
                matrix=Matrix.Translation((side * fx, y, fz)) @ Matrix.Rotation(math.pi / 2, 4, 'Y'))
            pieces.append(new_object('farwheel', bm, 'tyre'))
    bm = bmesh.new(); bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=True, segments=sides, radius1=0.445, radius2=0.445, depth=0.30,
        matrix=Matrix.Translation((0, Y_GATE - 0.17, SPARE_Z)) @ Matrix.Rotation(math.pi / 2, 4, 'X'))
    pieces.append(new_object('farspare', bm, 'tyre'))
    whole = join(name, pieces)
    whole.hide_render = True
    return whole
SIX = CONFIG == '6x6'
lod1, lod2 = distant('omega-lod1', 30 if SIX else 38, 8 if SIX else 9, 12), distant('omega-lod2', 6 if SIX else 10, 3, 6)
for o in (shell, glass, roof, steering, wheel, lod1, lod2) + ((pod,) if pod else ()):
    print(f'OMEGA audit {o.name}: {tris(o)} triangles, open edges %d, edges shared by more than two faces %d, signed volume %.4f' % audit(o))
close = tris(shell) + tris(glass) + tris(roof) + tris(steering) + len(AXLES) * 2 * tris(pod or wheel)
print(f'OMEGA {CONFIG}: close level {close} triangles (body {tris(shell)}, glass {tris(glass)}, roof {tris(roof)}, steering {tris(steering)}, each wheel or pod {tris(pod or wheel)}), lod1 {tris(lod1)}, lod2 {tris(lod2)}')
print(f'OMEGA {CONFIG}: body {tris(shell)} triangles, wheel {tris(wheel)} triangles, pod {tris(pod) if pod else 0} triangles, images {len(bpy.data.images)}')

# ---- export: meshes only, no images -----------------------------------------------------
bpy.ops.object.select_all(action='DESELECT')
for o in (shell, glass, roof, steering, wheel, lod1, lod2) + ((pod,) if pod else ()): o.select_set(True)
wheel.hide_render = False
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, f'omega-{CONFIG}.glb'), export_format='GLB', use_selection=True, export_materials='EXPORT',
    export_image_format='NONE', export_texcoords=False, export_normals=True, export_apply=True, export_yup=True, export_cameras=False, export_lights=False)
wheel.hide_render = True

# ---- anchors: positions measured from the exported body, for the game's own numbers to follow ----------------
# Blender (x, y, z) here; the game's frame is (x, z, -y) of that (glTF: +Y up, -Z the nose). The ground at rest
# lies at the height the game rests the truck: 0.48 + lift + the running gear's radius below the origin.
def g(v): return f'blender ({v[0]:.3f}, {v[1]:.3f}, {v[2]:.3f}) game ({v[0]:.3f}, {v[2]:.3f}, {-v[1]:.3f})'
co_ = np.array([v.co[:] for v in shell.data.vertices])
ground_rest = POD_GROUND if PODS else -(0.48 + LIFT + WHEEL_R)
print(f'ANCHOR {CONFIG} ground-at-rest blender z {ground_rest:.3f} game y {ground_rest:.3f}')
c_ = co_[np.abs(co_[:, 0]) < 0.05]; i_ = c_[:, 1].argmax()
print(f'ANCHOR {CONFIG} nose-tip {g(c_[i_])}')
i_ = co_[:, 1].argmax(); print(f'ANCHOR {CONFIG} front-foremost {g(co_[i_])}')
i_ = co_[:, 1].argmin(); print(f'ANCHOR {CONFIG} rear-rearmost {g(co_[i_])}')
print(f'ANCHOR {CONFIG} driver-eye {g(EYE)}')
print(f'ANCHOR {CONFIG} steering-centre {g(WHEEL_AT)}')
print(f'ANCHOR {CONFIG} lightbar-centre {g((0.0, FACE_Y, BAR_Z))} extents x +-{X(2.105):.3f} z {BAR_LO:.3f} to {BAR_HI:.3f}, letters x +-{XF:.3f}')
for k_, f_ in enumerate(FOGS): print(f'ANCHOR {CONFIG} fog-lamp-{"left" if f_.x < 0 else "right"} {g(f_)}')
for f_ in TAIL_LAMPS: print(f'ANCHOR {CONFIG} tail-lamp-{"left" if f_.x < 0 else "right"} {g(f_)}')
for a_ in AXLES:
    for side in (-1, 1): print(f'ANCHOR {CONFIG} hub-{"left" if side < 0 else "right"}-y{a_:+.3f} {g((side * (POD_HUB_X if PODS else HUB_X), a_, POD_HUB_Z if PODS else REST_HUB))}'
                               + (f' track pod hub, {POD_HUB_Z - POD_GROUND:.3f} m above the ground at rest, steering {POD_STEER:.0f} degrees each way' if PODS else ''))
if PODS:
    print(f'ANCHOR {CONFIG} pod-lift {POD_LIFT:+.3f}: the truck stands {POD_LIFT:.3f} m higher on its pods than the game\'s tracks build today (ground blender z {POD_GROUND:.3f}, was -1.337)')
    print(f'ANCHOR {CONFIG} pod: {POD_LENGTH:.2f} m long over its belt, drawn {POD_SCALE:.3f} times its modelled length and height and 1.0 times its width; '
          f'all four steer {POD_STEER:.0f} degrees each way (fronts one way, rears the other); {POD_UP:.2f} m of upward travel; margin {MARGIN:.2f} m')
cab = ((0.0, (CAB_FRONT_LOW + CAB_REAR) / 2, (SILL + 0.04 + GT(-0.5)) / 2), (wall, (CAB_FRONT_LOW - (CAB_REAR)) / 2, (GT(-0.5) - SILL - 0.04) / 2))
print(f'ANCHOR {CONFIG} cabin-box centre {g(cab[0])} half blender ({cab[1][0]:.3f}, {cab[1][1]:.3f}, {cab[1][2]:.3f}) game ({cab[1][0]:.3f}, {cab[1][2]:.3f}, {cab[1][1]:.3f})')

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
    # Each picture is labelled in its corner (Blender's stamp), so a contact sheet needs no other tool.
    r = scene.render
    r.use_stamp = True
    for flag in ('use_stamp_date', 'use_stamp_time', 'use_stamp_render_time', 'use_stamp_frame', 'use_stamp_frame_range', 'use_stamp_memory', 'use_stamp_hostname',
                 'use_stamp_camera', 'use_stamp_lens', 'use_stamp_scene', 'use_stamp_marker', 'use_stamp_filename', 'use_stamp_sequencer_strip', 'use_stamp_peak_memory'):
        if hasattr(r, flag): setattr(r, flag, False)
    r.use_stamp_note = True; r.stamp_font_size = 26
    world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True
    nt = world.node_tree; bg = nt.nodes['Background']
    sky = nt.nodes.new('ShaderNodeTexSky')
    try: sky.sky_type = 'HOSEK_WILKIE'
    except Exception: pass
    for name, value in (('sun_direction', Vector((-0.5, 0.55, 0.67)).normalized()), ('sun_elevation', math.radians(42)), ('sun_rotation', math.radians(140)), ('turbidity', 2.5)):
        try: setattr(sky, name, value)
        except Exception: pass
    nt.links.new(sky.outputs['Color'], bg.inputs['Color']); bg.inputs['Strength'].default_value = 1.6
    scene.view_settings.exposure = 0.7
    floor_z = GROUND if not pod else POD_GROUND
    ground = box('ground', (120, 120, 0.1), (0, 0, floor_z - 0.05), 'matte')
    gm = material('floor', (0.16, 0.15, 0.14), 0.9); ground.data.materials.clear(); ground.data.materials.append(gm)
    sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = 4.5; sun.angle = 0.25
    so = bpy.data.objects.new('sun', sun); COLLECTION.objects.link(so); so.rotation_euler = (math.radians(48), 0, math.radians(-140))
    fill = bpy.data.lights.new('fill', 'AREA'); fill.energy = 900; fill.size = 9; fill.specular_factor = 0.0
    fo = bpy.data.objects.new('fill', fill); COLLECTION.objects.link(fo); fo.location = (-7, 6, 4.5)
    fill2 = bpy.data.lights.new('fill2', 'AREA'); fill2.energy = 1100; fill2.size = 10; fill2.specular_factor = 0.0
    f2 = bpy.data.objects.new('fill2', fill2); COLLECTION.objects.link(f2); f2.location = (8, -1, 3.0); f2.rotation_euler = (Vector((0, 0, 0)) - Vector((8, -1, 3.0))).to_track_quat('-Z', 'Y').to_euler()
    cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); COLLECTION.objects.link(co); scene.camera = co
    cam.clip_start = 0.02
    SHOTS = arg('--shots', '1,2,3,4,5,6,7,8,9,a,b,c,d,e').split(',')
    def shoot(name, at, look, lens=40, open_top=False, ortho=0.0, label=''):
        if name.split('-')[0] not in SHOTS: return
        # Open: the panels and their spine are off, and the door and tailgate glass is down.
        roof.hide_render = open_top
        glass.matrix_world = Matrix.Translation((0, 0, -DROP_GLASS if open_top else 0))
        co.location = at
        cam.type = 'ORTHO' if ortho else 'PERSP'
        if ortho: cam.ortho_scale = ortho
        else: cam.lens = lens
        co.rotation_euler = (Vector(look) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
        if 'plan' in label or 'from above' in label: co.rotation_euler = (0, 0, math.pi / 2)     # straight down, the nose to the left
        r.stamp_note_text = f'{CONFIG}: {label or name}'
        scene.render.filepath = os.path.join(OUT, f'{CONFIG}-{name}{TAG}.png'); bpy.ops.render.render(write_still=True)
    DROP_GLASS = 0.50
    mid = (FRONT + REAR) / 2
    shoot('1-front', (5.0, 6.6, 2.6), (0.1, 0.6, -0.05), 40, label='front three-quarter, high (photo 22)')
    shoot('2-rear', (4.6, REAR - 4.8, 2.3), (0, mid - 0.2, 0.0), 40, label='rear three-quarter, high (photo 24)')
    shoot('3-side', (14.0, mid, 0.05), (0, mid, 0.05), ortho=6.6 + STRETCH, label='dead side, right (photo 23)')
    shoot('4-front', (0, 14.0, 0.15), (0, 0, 0.15), ortho=3.4, label='dead front (photo 32)')
    shoot('5-back', (0, -14.0, 0.15), (0, 0, 0.15), ortho=3.4, label='dead rear (photo 26)')
    shoot('6-plan', (0, mid, 14.0), (0, mid + 0.0001, 0), ortho=6.4 + STRETCH, label='plan, from above: bonnet, nose, four panels')
    shoot('7-hood', (1.9, 3.9, 1.6), (0, 1.45, 0.45), 45, label='bonnet: ridges and the black cowl')
    shoot('8-mirror', (1.40, -0.55, 0.70), (1.07, 0.66, 0.52), 60, label='right mirror from behind')
    shoot('9-tail', (1.9, REAR - 1.2, 0.55), (0.88, REAR + 0.1, 0.28), 55, label='right tail lamp')
    shoot('f-tailsq', (0.82, REAR - 1.6, 0.27), (0.82, REAR, 0.27), 50, label='right tail lamp, square on')
    shoot('a-bar', (-0.5, FRONT + 1.9, 0.45), (0, FRONT, 0.31), 55, label='lamp bar')
    shoot('b-open', (0, mid, 14.0), (0, mid + 0.0001, 0), ortho=6.4 + STRETCH, open_top=True, label='plan, roof panels off')
    shoot('c-openhigh', (-4.2, 3.4, 3.6), (0, -0.4, 0.3), 40, True, label='roof panels off, glass down')
    shoot('d-low', (-3.6, 6.2, -0.15), (0.15, 0.9, -0.05), 38, label='front three-quarter, low (photo 16)')
    shoot('e-under', (-3.2, 4.6, -0.78), (0, 0.6, -0.35), 40, label='underside and wells')
    shoot('s-seat', (-0.45, -0.16, 0.72), (-0.45, 3.0, 0.62), 15, label='driver seat view')
    shoot('w-wheel', (-2.6, AXLES[0] + 1.3, -0.30), (-1.0, AXLES[0], -0.40), 45, label='front wheel and arch')
print('OMEGA done')
