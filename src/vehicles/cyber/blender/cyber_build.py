# The Cyber's body, built in Blender from its own measurements and exported with no textures (issue 450).
#
#   blender -b --python src/vehicles/cyber/blender/cyber_build.py -- --out <dir> [--config standard] [--render]
#           [--shots front34,rear34,...]
#
# The truck is a handful of planes, and this builds it from them. The hood and the windscreen are one plane from the
# nose's top edge to the roof's peak; the deck is one plane from the peak to the tailgate's top edge; each upper flank
# is one triangle between the peak, the nose's corner and the tail's corner, meeting the lower side along a straight
# shoulder crease; the frunk's face is a shallow V with its corners cut back. The body above the wells is convex, so
# it is made as the convex hull of those corners (named below), mirrored left to right, and then cut: the wells, the
# glass, the cabin. Every plane is exact and the two sides are exact mirror images.
#
# Real truck (Tesla's owner's manual and site): 5,683 mm long, 2,032 mm wide without mirrors, 2,413 mm with them
# out, 1,791 mm high, 3,635 mm wheelbase. The game's axles (Cyber.ts) are 3.70 m apart, and the body is laid out on
# them: it comes out 5.645 m long, the tail's bumper 12 mm beyond that.
#
# Nothing is exported until an audit passes: every solid closed after a weld, no edge shared by more than two faces,
# every surface facing out (positive volume), the head lamps at the nose and the tail lamps at the tail.
#
# Frame in Blender: +X right, +Y forward, +Z up, metres, the ground under the standard tyre at z = 0. The exporter
# turns that into the game's (+X right, +Y up, -Z forward) with no rotation left on any node.
#
# Material slots are names the game maps to its own procedural shading (CyberSkin.ts mapGlbMaterial).
import bpy, bmesh, math, sys, os
from mathutils import Vector, Matrix, Euler
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default
HERE = os.path.dirname(os.path.abspath(__file__))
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
    'CyberGlass': material('CyberGlass', (0.010, 0.013, 0.016), 0.04, 0.0, None, 0.0, 0.55),
    'CyberCladding': material('CyberCladding', (0.012, 0.012, 0.013), 0.80),
    'CyberLiner': material('CyberLiner', (0.008, 0.008, 0.009), 0.9),
    'CyberTonneau': material('CyberTonneau', (0.035, 0.037, 0.040), 0.42, 0.55),
    'CyberAlloy': material('CyberAlloy', (0.05, 0.05, 0.055), 0.34, 0.8),
    'CyberHeadLamp': material('CyberHeadLamp', (0.9, 0.95, 1.0), 0.2, 0.0, (0.9, 0.95, 1.0), 9.0),
    'CyberTailLamp': material('CyberTailLamp', (0.4, 0.01, 0.01), 0.25, 0.0, (1.0, 0.04, 0.02), 4.0),
    'CyberInterior': material('CyberInterior', (0.030, 0.031, 0.034), 0.7),
    'CyberSeat': material('CyberSeat', (0.030, 0.032, 0.036), 0.8),
    # The driver's own seat back and headrest: the seat's look in its own slot, so the game can leave it out of the
    # view from the seat (CyberSkin tags it hideInRide).
    'CyberDriverSeat': material('CyberDriverSeat', (0.030, 0.032, 0.036), 0.8),
    'CyberInteriorLight': material('CyberInteriorLight', (0.52, 0.53, 0.54), 0.7),
    'CyberScreen': material('CyberScreen', (0.01, 0.012, 0.016), 0.1, 0.0, (0.25, 0.45, 0.7), 0.8),
}
COLLECTION = bpy.context.scene.collection
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)

# ---- builders: every one returns a closed solid ---------------------------------------------------------------
def to_object(name, bm, mats):
    mesh = bpy.data.meshes.new(name); bm.to_mesh(mesh); bm.free()
    for m in mats: mesh.materials.append(MAT[m])
    o = bpy.data.objects.new(name, mesh); COLLECTION.objects.link(o)
    return o

def solid(name, bm, mat):
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return to_object(name, bm, [mat])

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
    o.data.transform(Matrix.LocRotScale(Vector(at), Euler(turn), None))
    return o

def hull_of(name, points, mat):
    """The convex hull of `points`: a closed solid by construction."""
    bm = bmesh.new()
    for p in points: bm.verts.new(p)
    bmesh.ops.convex_hull(bm, input=bm.verts)
    return solid(name, bm, mat)

def apply(o):
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    old = o.data; o.modifiers.clear(); o.data = mesh; bpy.data.meshes.remove(old)
    return o

def combine(o, other, how, keep=False, folded=False):
    """Cut `other` out of `o` ('DIFFERENCE'), keep only what they share ('INTERSECT') or weld them ('UNION').
    `folded`: `o` may cross itself (a skin drawn in along its normals folds where the hull is thin)."""
    m = o.modifiers.new('bool', 'BOOLEAN'); m.operation = how; m.object = other; m.solver = 'EXACT'
    if folded: m.use_self = True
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

def offset(o, d):
    """Move every vertex `d` along its normal: a skin grown out (d > 0) or drawn in (d < 0)."""
    bm = bmesh.new(); bm.from_mesh(o.data); bm.normal_update()
    moves = [(v, v.normal.copy()) for v in bm.verts]
    for v, n in moves: v.co += n * d
    bm.to_mesh(o.data); bm.free(); o.data.update()
    return o

tris = lambda o: sum(len(p.vertices) - 2 for p in o.data.polygons)

# Positions other code derives from this mesh (the owner, 8 December 2026: when the mesh changes, every position
# taken from it changes too). Printed as `ANCHOR <build> <name>` in Blender's frame and the game's. The exporter
# turns Blender (x, y, z) into glTF (x, z, -y): +Y up, the nose at -Z.
def game(v): return (v[0], v[2], -v[1])
def anchor(name, v, note=''):
    g = game(v)
    print(f'ANCHOR {CONFIG} {name}: blender ({v[0]:+.3f}, {v[1]:+.3f}, {v[2]:+.3f}) game ({g[0]:+.3f}, {g[1]:+.3f}, {g[2]:+.3f}){"; " + note if note else ""}')
def anchor_box(name, o):
    lo = [min(v.co[i] for v in o.data.vertices) for i in range(3)]; hi = [max(v.co[i] for v in o.data.vertices) for i in range(3)]
    anchor(name, [(a + b) / 2 for a, b in zip(lo, hi)], f'extent blender x {lo[0]:+.3f} to {hi[0]:+.3f}, y {lo[1]:+.3f} to {hi[1]:+.3f}, z {lo[2]:+.3f} to {hi[2]:+.3f}')

def audit(o):
    """Open edges, edges shared by more than two faces, and whether the solid's faces point out (its volume is positive)."""
    bm = bmesh.new(); bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    open_edges = sum(1 for e in bm.edges if len(e.link_faces) == 1); crowded = sum(1 for e in bm.edges if len(e.link_faces) > 2)
    volume = bm.calc_volume(signed=True); bm.free()
    return open_edges, crowded, volume

def symmetrize(o):
    """Keep the right half (x >= 0) and mirror it to the left, welded on the centreline. The cuts through the hull
    are not mirror-exact (each side's triangles are cut on their own), and they once left slivers on the left alone:
    the steel and the glass are made exact mirror images."""
    bm = bmesh.new(); bm.from_mesh(o.data)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, 0), plane_no=(1, 0, 0), clear_inner=True)
    for v in bm.verts:
        if abs(v.co.x) < 1e-6: v.co.x = 0.0
    dup = bmesh.ops.duplicate(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:])['geom']
    for e in dup:
        if isinstance(e, bmesh.types.BMVert): e.co.x = -e.co.x
    bmesh.ops.reverse_faces(bm, faces=[e for e in dup if isinstance(e, bmesh.types.BMFace)])
    bmesh.ops.remove_doubles(bm, verts=[v for v in bm.verts if abs(v.co.x) < 1e-6], dist=1e-6)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.to_mesh(o.data); bm.free(); o.data.update()
    return o

def seal(o):
    """Weld what coincides after the cuts and close any sliver a cut leaves where two cuts meet at a point."""
    bm = bmesh.new(); bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges)
    bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if len(e.link_faces) == 1], sides=8)
    bmesh.ops.triangulate(bm, faces=bm.faces); bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(o.data); bm.free()
    return o

# ---- the builds -------------------------------------------------------------------------------------------------
# Axles and tyres are the game's (Cyber.ts, CyberSkin.ts). Each axle names the well (ARCHES) whose outline its arch
# takes ('front' or 'rear') and how far that outline is stretched along the truck (`ky`), about the axle.
#   radius, hub: the tyre's radius and the hub's height in the body's frame (a lifted build's hub sits lower).
#   wide, tall: the leviathan's body is wider and taller; `length` (nose, tail) places its stretched body.
BUILDS = {
    'standard': dict(axles=[(1.924, 'front', 1.0), (-1.776, 'rear', 1.0)], radius=0.45, hub=0.45, hub_x=0.905, wide=1.0, tall=1.0, bells=True),
    # Baja: lifted 0.14 on tyres 1.17 times the size. The standard wells clear them; a little more length for lock.
    'baja': dict(axles=[(1.924, 'front', 1.06), (-1.776, 'rear', 1.06)], radius=0.527, hub=0.31, hub_x=0.905, wide=1.0, tall=1.0, bells=True),
    # Tracks: the baja's body with the owner's chamfered arches (8 December 2026: "increase the cut angle on the
    # fenders so that the primary upper chamfer continues down through the bottom of the body", and stance A: 1.65 m
    # pods, the truck riding 0.15 m higher on them, all four steering 15 degrees each way). Each arch keeps its flat
    # top and sloping upper edges, and the edges run on at their own angle through the sill and the bumper corners
    # (`chamfer`, see CHAMFER_EDGES below), so the opening is one trapezoid open at the bottom.
    #   hub_x: the pods' hubs, solved by src/vehicles/tracks/blender/track_stance.py against this body (0.89 at the
    #   front, 0.86 at the rear: one for all four, so the truck stands square).
    #   hub, radius: the pod's hub height in the body's frame and its height above the ground (the pod's hub to its
    #   belt's foot, 0.459 m as modelled, drawn 1.177 times): the ground is 0.15 m lower than under the old tracks
    #   build (z -0.12), which is the lift.
    'tracks': dict(axles=[(1.924, 'front', 1.06), (-1.776, 'rear', 1.06)], radius=0.540, hub=-0.270 + 0.540, hub_x=0.890, wide=1.0, tall=1.0, bells=True,
                   chamfer=True, pod=dict(length=1.65, scale=1.177, lift=0.15, steer=15.0, travel=0.15, margin=0.05)),
    # Leviathan: a wider, taller body stretched over a third axle. Both rear axles share one long well on each side:
    # one trapezoid, flat across the top between the tyres, clear of both at 0.15 m of bump (`shared`, side view).
    # The rear tandem sits 1.20 m apart about the same midpoint as the game's (-1.547 and -2.918 before, 8 December
    # 2026), for a tighter look: 120 mm between the tyres at rest. Cyber.ts must move its rear axles to match.
    'leviathan': dict(axles=[(2.061, 'front', 1.20), (-1.6325, 'shared', 1.0), (-2.8325, 'shared', 1.0)], radius=0.54, hub=0.54, hub_x=1.06,
                      wide=1.23, tall=1.145, length=(3.02, -4.00), bells=True, bump=0.15, old_rear=(-1.547, -2.918),
                      shared=[(-3.46, 0.45), (-3.46, 0.80), (-3.18, 1.27), (-1.29, 1.27), (-0.99, 0.75), (-0.99, 0.45)]),
}
B = BUILDS[CONFIG]
TYRE_R, HUB_X, HUB_Z = B['radius'], B['hub_x'], B['hub']

# ---- the truck's dimensions --------------------------------------------------------------------------------------
# The standard truck, in Blender's frame (+Y forward), metres, the ground under the standard tyre at z = 0. The game's
# axles are at y +1.924 (front) and -1.776 (rear).
NOSE_Y = 2.800                    # the nose's top edge on the centreline: the front of the hood, where the light bar runs
PEAK_Y, PEAK_Z = 0.375, 1.791     # the roof's peak: 1.549 m behind the front axle, at the truck's full height
RIDGE_HALF = 0.775                # half the peak's width, where the hood-and-screen plane meets the deck plane
NOSE_EDGE_Z = 0.997               # the nose's top edge's height on the centreline (sets the hood-and-screen plane's slope)
TAIL_Y, TAIL_Z = -2.840, 1.358    # the tailgate's top edge, where the deck plane ends
SHOULDER_HALF = 1.016             # half the body's width along the shoulder crease: 2.032 m across
CORNER_Y = 2.490                  # where the shoulder crease meets the nose's corner
FACE_V = 0.069                    # the frunk's face sweeps back this far per metre out from the centreline
FACE_KINK_X = 0.650               # where the face's V turns into its cut-back corner
FACE_RAKE = 0.040                 # how far the face's foot sits behind its top edge
FACE_FOOT_Z = 0.700               # the face's foot on the centreline, where the lower front begins
CHIN_Z = 0.453                    # the underside's height under the nose
CHIN = [(0.000, 2.678), (0.680, 2.642), (0.943, 2.464)]   # the chin's edge in plan (x, y), centreline to corner
FLOOR_FRONT = (1.297, 0.414)      # the floor just behind the front wells: y, z
FLOOR_REAR = (-1.189, 0.456)      # the floor just ahead of the rear wells: y, z
SILL_HALF = 0.875                 # half-width of the underside's edge
ROCKER_HALF, ROCKER_Z = 0.942, 0.600   # the lower side's foot, where it turns under to the sill
REAR_ROCKER = (0.933, -2.296, 0.705)   # the lower side's foot behind the rear wheel
TAIL_FOOT_Y, TAIL_FOOT_Z, TAIL_FOOT_HALF = -2.740, 0.729, 0.889   # the tail face's foot
# Glass and the vault's cover.
SCREEN_FOOT_Y, SCREEN_FOOT_SWEEP = 1.999, 0.121   # the windscreen's foot on the centreline, and how far it sweeps back per metre out
SCREEN_HALF_FOOT, SCREEN_HALF_TOP = 0.925, 0.745  # the windscreen's half-width at its foot and at the peak
PEAK_BAR = 0.015                  # half the steel header across the peak, between the windscreen and the roof glass
ROOF_END = -0.858                 # the roof glass's back edge: the vault's cover starts here
ROOF_HALF_BACK = 0.780            # the roof glass's half-width at its back edge
COVER_HALF = (0.800, 0.930)       # the vault cover's half-width at its front and at the tailgate (steel rails outside it)
CAB_BACK = -0.96                  # the cab's back wall
WINDOW_DROP = 0.045               # the side glass's top edge sits this far below the roof's edge
WINDOW_SILL = ((1.299, 1.271), (-0.861, 1.383))  # two points on the side glass's lower edge (y, z)
WINDOW_FRONT, WINDOW_BACK = 1.850, -0.900         # the side glass's front tip and back edge
B_PILLAR = (-0.120, -0.040)       # the pillar between the front and rear door glass

def front_z(y): return PEAK_Z + (NOSE_EDGE_Z - PEAK_Z) * (y - PEAK_Y) / (NOSE_Y - PEAK_Y)     # the hood-and-screen plane
def deck_z(y): return TAIL_Z + (PEAK_Z - TAIL_Z) * (y - TAIL_Y) / (PEAK_Y - TAIL_Y)           # the deck plane
FRONT_N = Vector((0, (PEAK_Z - NOSE_EDGE_Z) / (NOSE_Y - PEAK_Y), 1)).normalized()
DECK_N = Vector((0, -(PEAK_Z - TAIL_Z) / (PEAK_Y - TAIL_Y), 1)).normalized()
def roof_edge_z(y): return front_z(y) if y > PEAK_Y else deck_z(y)

HULL_MATS = ['CyberSteel', 'CyberGlass', 'CyberTonneau']
STEEL, GLASS, TONNEAU = 0, 1, 2

def on_lower_side(p):
    """`p` moved across (in x) onto the lower side's one plane: through the shoulder crease (the nose's and the tail's
    corners) and the rocker's front foot. The rear rocker corners sat up to 16 mm proud of it, so the hull folded the
    lower side into two triangles a degree apart and the stainless caught a diagonal shine along the fold (the owner,
    9 December 2026). On the plane, the lower side is one flat panel from the crease to the rocker."""
    a = Vector((SHOULDER_HALF, CORNER_Y, front_z(CORNER_Y))); b = Vector((SHOULDER_HALF, TAIL_Y, TAIL_Z)); c = Vector((ROCKER_HALF, FLOOR_FRONT[0], ROCKER_Z))
    n = (b - a).cross(c - a).normalized(); q = Vector(p)
    return (q.x - (q - a).dot(n) / n.x, q.y, q.z)

def corners():
    """The body's corners on the right; the left are their mirror images."""
    face_top = lambda x: (x, NOSE_Y - FACE_V * x, front_z(NOSE_Y - FACE_V * x))
    # The face's foot runs parallel to its top edge, so each half of the V and each cut-back corner is one flat plane.
    def foot(p): return (p[0], p[1] - FACE_RAKE, p[2] - (NOSE_EDGE_Z - FACE_FOOT_Z))
    top = [face_top(0.0), face_top(FACE_KINK_X), (SHOULDER_HALF, CORNER_Y, front_z(CORNER_Y))]
    pts = [(0.0, PEAK_Y, PEAK_Z), (RIDGE_HALF, PEAK_Y, PEAK_Z), (0.0, TAIL_Y, TAIL_Z), (SHOULDER_HALF, TAIL_Y, TAIL_Z)]
    pts += top + [foot(p) for p in top]
    pts += [(x, y, CHIN_Z) for x, y in CHIN]
    pts += [(x, y, z) for y, z in (FLOOR_FRONT, FLOOR_REAR) for x in (0.0, SILL_HALF)]
    pts += [(ROCKER_HALF, FLOOR_FRONT[0], ROCKER_Z), on_lower_side((ROCKER_HALF, FLOOR_REAR[0], ROCKER_Z)), on_lower_side(REAR_ROCKER)]
    pts += [(0.0, TAIL_FOOT_Y, TAIL_FOOT_Z), (TAIL_FOOT_HALF, TAIL_FOOT_Y, TAIL_FOOT_Z)]
    return pts

def body_hull():
    bm = bmesh.new(); seen = set()
    for x, y, z in corners():
        for sx in ((1, -1) if x > 1e-9 else (1,)):
            key = (round(sx * x, 6), round(y, 6), round(z, 6))
            if key not in seen: seen.add(key); bm.verts.new(key)
    res = bmesh.ops.convex_hull(bm, input=bm.verts[:])
    bmesh.ops.delete(bm, geom=list({g for g in res['geom_interior'] + res['geom_unused'] if isinstance(g, bmesh.types.BMVert)}), context='VERTS')
    # Lines the vault's cover is cut along: the roof glass's back edge and the cover's two side rails.
    a, b = COVER_HALF
    for sx in (1, -1):
        d = Vector((sx * (b - a), TAIL_Y - ROOF_END, 0)); n = d.cross(Vector((0, 0, 1))).normalized()
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(sx * a, ROOF_END, 0), plane_no=n)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, ROOF_END, 0), plane_no=(0, 1, 0))
    bmesh.ops.triangulate(bm, faces=bm.faces); bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        c = f.calc_center_median()
        rail = a + (b - a) * (ROOF_END - c.y) / (ROOF_END - TAIL_Y)
        if f.normal.angle(DECK_N, 0) < math.radians(0.5) and c.y < ROOF_END and abs(c.x) < rail: f.material_index = TONNEAU
    return bm

hull = to_object('hull', body_hull(), HULL_MATS)
o, c, v = audit(hull)
print(f'CYBER hull: open edges {o}, crowded edges {c}, volume {v:.3f}, {len(hull.data.polygons)} faces')
if o or c or v <= 0: raise SystemExit('CYBER: the hull is not a closed solid')

# The glass's openings, each a slab through the steel square to its plane (the windscreen, the roof) or straight
# across the truck (the side glass, both sides at once).
def plane_slab(name, plan, zf, n):
    bm = bmesh.new()
    top = [bm.verts.new(Vector((x, y, zf(y))) + n * 0.03) for x, y in plan]
    bot = [bm.verts.new(Vector((x, y, zf(y))) - n * 0.12) for x, y in plan]
    bm.faces.new(top); bm.faces.new(list(reversed(bot)))
    for i in range(len(plan)): bm.faces.new((top[i], bot[i], bot[(i + 1) % len(plan)], top[(i + 1) % len(plan)]))
    return solid(name, bm, 'CyberCladding')
def sill_z(y):
    (ya, za), (yb, zb) = WINDOW_SILL; return za + (zb - za) * (y - ya) / (yb - ya)
def side_glass(name, y0, y1):
    top = lambda y: roof_edge_z(y) - WINDOW_DROP
    ys = [y0, y1] if not (y1 < PEAK_Y < y0) else [y0, PEAK_Y, y1]
    outline = [(y, top(y)) for y in ys] + [(y1, sill_z(y1)), (y0, sill_z(y0))]
    if abs(top(y0) - sill_z(y0)) < 0.02: outline = outline[:-1]
    return prism(name, outline, 'x', -1.4, 1.4, 'CyberCladding')
# The side glass's front tip: where its top and bottom edges meet ahead of the door.
tip = WINDOW_FRONT
while roof_edge_z(tip) - WINDOW_DROP - sill_z(tip) < 0.004 and tip > 1.0: tip -= 0.005
OPENINGS = [
    plane_slab('screen', [(-SCREEN_HALF_FOOT, SCREEN_FOOT_Y - SCREEN_FOOT_SWEEP * SCREEN_HALF_FOOT), (0.0, SCREEN_FOOT_Y),
                          (SCREEN_HALF_FOOT, SCREEN_FOOT_Y - SCREEN_FOOT_SWEEP * SCREEN_HALF_FOOT), (SCREEN_HALF_TOP, PEAK_Y + PEAK_BAR), (-SCREEN_HALF_TOP, PEAK_Y + PEAK_BAR)], front_z, FRONT_N),
    # The roof glass reaches 4 mm into the cover's line, so its edge never runs along one of the hull's own edges.
    plane_slab('roof', [(-SCREEN_HALF_TOP, PEAK_Y - PEAK_BAR), (SCREEN_HALF_TOP, PEAK_Y - PEAK_BAR), (ROOF_HALF_BACK, ROOF_END - 0.004), (-ROOF_HALF_BACK, ROOF_END - 0.004)], deck_z, DECK_N),
    side_glass('frontdoor', tip, B_PILLAR[1]),
    side_glass('reardoor', B_PILLAR[0], WINDOW_BACK),
]

# ---- carried to the build's size --------------------------------------------------------------------------------
# An affine map keeps every plane a plane, so the deck stays one plane on every build.
Y_NOSE = max(v.co.y for v in hull.data.vertices); Y_TAIL = min(v.co.y for v in hull.data.vertices)
if 'length' in B:
    nose, tail = B['length']; ka = (nose - tail) / (Y_NOSE - Y_TAIL); kb = nose - Y_NOSE * ka
else: ka, kb = 1.0, 0.0
CARRY = Matrix.Translation((0, kb, 0)) @ Matrix.Diagonal((B['wide'], ka, B['tall'], 1))
def carried(o):
    o.data.transform(CARRY); o.data.update(); return o
def carry_y(y): return y * ka + kb

# ---- the cabin's air --------------------------------------------------------------------------------------------
# The hull scaled in about the cabin's centre (an affine copy cannot cross itself, as a skin drawn in along its
# normals does where the hull is thin), kept under the glass: from the screen's foot to the cab's back wall, from
# the floor to the roof. Cut out of the hull it leaves a steel skin 23 to 35 mm thick with the cabin inside.
cavity = copy(hull, 'cavity')
cavity.data.transform(Matrix.Translation((0, 0.30, 1.0)) @ Matrix.Diagonal((0.965, 0.985, 0.96, 1)) @ Matrix.Translation((0, -0.30, -1.0)))
cavity = combine(cavity, prism('cabin', [(1.40, 0.47), (1.40, 0.96), (2.06, 1.10), (2.06, 2.0), (CAB_BACK, 2.0), (CAB_BACK, 0.47)],
                                'x', -1.2, 1.2, 'CyberInterior'), 'INTERSECT')
recolour(cavity, 'CyberInterior')
if '--debug' in argv: print('DBG cavity', audit(cavity), round(max(abs(v.co.x) for v in cavity.data.vertices), 3))
carried(hull); carried(cavity)
for op in OPENINGS: carried(op)
BODY_BVH = BVHTree.FromObject(hull, bpy.context.evaluated_depsgraph_get())
Y_NOSE, Y_TAIL = carry_y(Y_NOSE), carry_y(Y_TAIL)

def surface_x(y, z, side):
    """Where the hull's side is at (y, z), seen from outside."""
    for dz in (0.0, 0.01, 0.03, -0.01, 0.06):
        hit = BODY_BVH.ray_cast(Vector((side * 4.0, y, z + dz)), Vector((-side, 0, 0)))
        if hit[0] is not None: return abs(hit[0].x)
    return None

def floor_z(y, side):
    """The underside's height at `y`, just inside the side."""
    hit = BODY_BVH.ray_cast(Vector((side * 0.80 * B['wide'], y, -3.0)), Vector((0, 0, 1)))
    return hit[0].z if hit[0] is not None else 0.0

# ---- wells ------------------------------------------------------------------------------------------------------
# The wells' trapezoids in the side view: (metres ahead of the axle, height), from the well's back foot over its top
# to its front foot. The front well's back leg rises straight to a knee, then slopes in to a top that falls gently
# toward the nose; the rear well mirrors it, its back leg sloping down to the tail's underside.
ARCHES = {
    'front': [(-0.627, 0.414), (-0.627, 0.587), (-0.321, 1.053), (0.376, 0.991), (0.518, 0.701), (0.518, 0.647)],
    'rear': [(-0.520, 0.705), (-0.287, 1.021), (0.320, 0.997), (0.587, 0.616), (0.587, 0.532), (0.587, 0.456)],
}
# The chamfered arch (the tracks build): the outline's flat top and its two sloping upper edges, each edge carried
# on at its own angle down to CHAMFER_Z, below the body's lowest point (the sills' 0.34 m), so no upright leg is
# left. For each well, the indices in ARCHES of (rear knee, rear end of the top, front end of the top, front knee).
CHAMFER_EDGES = {'front': (1, 2, 3, 4), 'rear': (0, 1, 2, 3)}
CHAMFER_Z = 0.20
# Each edge's run below its old knee is cut as deep as the well (to its inner wall, 0.54), so a pod's end can swing
# in under the nose's corner, the rocker and the belly plate's corners, except the rear well's rear edge: it passes
# the outer diffuser bells at x 0.60 (the game's plumes stand there on every build), so below the old knee it is cut
# from CHAMFER_WALL outwards, behind them. From the side the opening is one trapezoid either way.
# For each well: (rear edge deep, front edge deep).
CHAMFER_DEEP = {'front': (True, True), 'rear': (False, True)}
CHAMFER_WALL = 0.72
def chamfered(pts, which, inner=False):
    """The trapezoid. `inner`: the part cut to the well's own wall, where an edge that is not deep keeps its old
    leg (the cutter takes the leg straight down)."""
    ir, itr, itf, ifr = CHAMFER_EDGES[which]
    kr, tr, tf, kf = pts[ir], pts[itr], pts[itf], pts[ifr]
    def on(a, b):     # the line from a through b, carried on to CHAMFER_Z
        t = (CHAMFER_Z * B['tall'] - a[1]) / (b[1] - a[1]); return (a[0] + (b[0] - a[0]) * t, CHAMFER_Z * B['tall'])
    deep_r, deep_f = CHAMFER_DEEP[which] if inner else (True, True)
    return ([on(tr, kr)] if deep_r else pts[:itr]) + [tr, tf] + ([on(tf, kf)] if deep_f else pts[itf + 1:])

def well_outline(axle_y, which, ky, grow=0.0, chamfer=None):
    """The well's outline (side view) for `which` axle, stretched by `ky` about this build's axle. Points run from
    the rear end over the top to the front end; the cutters take the ends straight down. `chamfer`: the tracks
    build's outline, its sloping edges carried down through the bottom of the body: 'full' the whole trapezoid,
    'inner' the part cut to the well's own wall (see CHAMFER_DEEP)."""
    if chamfer:
        pts = chamfered([(axle_y + dy * ky, z * B['tall']) for dy, z in ARCHES[which]], which, chamfer == 'inner')
        if grow:
            # Each edge moved out from the opening by `grow`, square to itself: corners where two edges meet.
            def shift(a, b):
                d = Vector((b[0] - a[0], b[1] - a[1])).normalized(); n = Vector((-d.y, d.x)) * grow
                return (a[0] + n.x, a[1] + n.y), (b[0] + n.x, b[1] + n.y)
            lines = [shift(pts[k], pts[k + 1]) for k in range(len(pts) - 1)]
            def meet(l0, l1):
                (p, q), (r, s) = l0, l1; d1 = Vector((q[0] - p[0], q[1] - p[1])); d2 = Vector((s[0] - r[0], s[1] - r[1]))
                den = d1.x * d2.y - d1.y * d2.x
                if abs(den) < 1e-9: return q      # two edges in line (a leg's two points)
                t = ((r[0] - p[0]) * d2.y - (r[1] - p[1]) * d2.x) / den
                return (p[0] + d1.x * t, p[1] + d1.y * t)
            pts = [lines[0][0]] + [meet(lines[k], lines[k + 1]) for k in range(len(lines) - 1)] + [lines[-1][1]]
        return pts
    if which == 'shared':
        pts = list(B['shared'])
        if grow:
            cy = sum(p[0] for p in pts) / len(pts)
            pts = [(y + math.copysign(grow, y - cy), z + grow if z > HUB_Z else z) for y, z in pts]
        return pts
    pts = [(axle_y + dy * ky, z * B['tall']) for dy, z in ARCHES[which]]
    if grow:
        cy = sum(p[0] for p in pts) / len(pts); cz = HUB_Z
        pts = [(y + math.copysign(grow, y - cy), z + grow if z > cz else z) for y, z in pts]
    return pts

# The arch trims (below): their face stands FLARE out of the steel; BAND is their width round the opening.
FLARE, BAND = 0.085, 0.065

def well_cutters(grow=0.0, name='well'):
    """One cutter per well and side: the arch's outline from the side, from `inner` outwards."""
    out = []
    for i, (y, which, ky) in enumerate(B['axles']):
        for side in (-1, 1):
            if which == 'shared' and i > 0 and B['axles'][i - 1][1] == 'shared': continue
            pts = well_outline(y, which, ky, grow, 'inner' if B.get('chamfer') else None)
            outline = [(pts[0][0], -1.0)] + pts + [(pts[-1][0], -1.0)]
            inner = 0.54 * B['wide'] - grow
            c = prism(f'{name}{i}{side}', outline, 'x', side * inner, side * 2.0 * B['wide'], 'CyberLiner')
            out.append(c)
            if '--debug' in argv: print('CUTTER', c.name, audit(c))
            if B.get('chamfer') and not all(CHAMFER_DEEP[which]):
                # The rest of the chamfer: the whole trapezoid, from CHAMFER_WALL out, welded to the well's cutter so
                # a part both reach takes one cut, not two meeting inside it. It is drawn 2 mm inside the arch's line
                # so no face of it lies on one of the well's own (the exact boolean is unreliable on coplanar faces);
                # the 2 mm step at the knee sits under the trim.
                pts = well_outline(y, which, ky, grow - 0.002, 'full')
                outline = [(pts[0][0], -1.0)] + pts + [(pts[-1][0], -1.0)]
                combine(c, prism(f'{name}{i}{side}c', outline, 'x', side * (CHAMFER_WALL * B['wide'] - grow), side * 2.0 * B['wide'], 'CyberLiner'), 'UNION')
                if '--debug' in argv: print('CUTTER', c.name, 'with its chamfer', audit(c))
    return out

if 'shared' in B:
    # Both rear tyres against the shared outline, at rest and at full bump: the nearest the tyre comes to any edge.
    poly = B['shared']
    def seg_dist(p, a, b):
        ab = Vector((b[0] - a[0], b[1] - a[1])); ap = Vector((p[0] - a[0], p[1] - a[1]))
        t = max(0.0, min(1.0, ap.dot(ab) / ab.length_squared)); return (ap - ab * t).length
    for yy, which, _ in B['axles']:
        if which != 'shared': continue
        for bump in (0.0, B['bump']):
            c = (yy, HUB_Z + bump)
            gap = min(seg_dist(c, a, b) for a, b in zip(poly, poly[1:])) - TYRE_R
            print(f'CYBER shared well: tyre at y {yy:+.3f}, bump {bump:.2f} m: {gap * 1000:.0f} mm clear of the outline')
    rear_axles = [a[0] for a in B['axles'] if a[1] == 'shared']
    print(f'CYBER shared well: {abs(rear_axles[0] - rear_axles[1]) * 1000 - 2 * TYRE_R * 1000:.0f} mm between the two rear tyres at rest')
    for new, old in zip(rear_axles, B['old_rear']):
        print(f'CYBER leviathan rear axle: Blender y {new:+.4f} (was {old:+.4f}); game z {-new:+.4f} (was {-old:+.4f})')

# The wells' tubs come out of the cabin's air, so a well never opens into the cabin.
for t in well_cutters(0.03, 'tub'):
    nm = t.name; combine(cavity, t, 'DIFFERENCE')
    if '--debug' in argv: print('DBG cavity -', nm, audit(cavity), round(max(abs(v.co.x) for v in cavity.data.vertices), 3))

# ---- glass ------------------------------------------------------------------------------------------------------
slabs = OPENINGS
glass = []
for s_ in slabs:
    pane = copy(hull, 'pane-' + s_.name); combine(pane, s_, 'INTERSECT', True); combine(pane, cavity, 'DIFFERENCE', True)
    if len(pane.data.polygons): glass.append(recolour(pane, 'CyberGlass'))
    else: bpy.data.objects.remove(pane, do_unlink=True)

body = copy(hull, 'steel')
combine(body, cavity, 'DIFFERENCE', True)
def dbg(tag, o):
    if '--debug' in argv: print('DBG', tag, round(max(abs(v.co.x) for v in o.data.vertices), 3), audit(o))
dbg('after cavity', body)
for s in slabs: nm = s.name; combine(body, s, 'DIFFERENCE'); dbg(nm, body)
for c in well_cutters(): nm = c.name; combine(body, c, 'DIFFERENCE'); dbg(nm, body)
seal(body)
for pane in glass: seal(pane)
# Faces the glass cut left in the body are the openings' edges: dark, as the truck's frames are.
parts = {'Body_Steel_0': [body], 'Body_Window_0': glass, 'Body_Cladding_0': [], 'Body_FrontLight_0': [], 'Body_RearLight_0': [],
         'Body_Thruster_0': [], 'Body_Interior_0': [], 'Body_Seats_0': [], 'Body_DriverSeat_0': [], 'Body_Screen_0': [], 'Body_Trim_0': []}
STD = []   # parts built in the standard truck's frame, carried to the build's size below

# ---- lamps: one thin bar across the nose's top edge and one across the tail ---------------------------------------
# Each is a slice of the hull, then grown 4 mm, so the bar follows the nose's own curve round its corners. The slice
# is grown, not the hull: a small simple solid grows cleanly where the whole hull, drawn along its normals, folds.
def slice_of_hull(name, grow, lo, hi, mat):
    s = copy(hull, name)
    combine(s, box(name + 'box', (hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), [(a + b) / 2 for a, b in zip(lo, hi)], mat), 'INTERSECT')
    return recolour(offset(s, grow), mat)

W, H = B['wide'], B['tall']
parts['Body_FrontLight_0'].append(slice_of_hull('lampbar', 0.004, (-0.97 * W, Y_NOSE - 0.40 * ka, 0.968 * H), (0.97 * W, Y_NOSE + 0.1, 0.992 * H), 'CyberHeadLamp'))
parts['Body_RearLight_0'].append(slice_of_hull('tailbar', 0.004, (-0.99 * W, Y_TAIL - 0.1, 1.286 * H), (0.99 * W, Y_TAIL + 0.08, 1.343 * H), 'CyberTailLamp'))

# ---- arches: the truck's trapezoid trims, set into the body's side round each well -----------------------------
# A band round the well's outline: its back face 30 mm inside the steel and its face standing `FLARE` out, so it
# sits in the side and is never a plate stuck on. Its ends stop at the underside.
def clip_to_floor(pts, side):
    out = list(pts)
    for end in (0, -1):
        while len(out) > 2:
            a = out[end]; b = out[end + 1] if end == 0 else out[end - 1]
            fa, fb = floor_z(a[0], side), floor_z(b[0], side)
            if a[1] >= fa - 1e-3: break
            if b[1] < fb:
                out.pop(end); continue
            t = (fa - a[1]) / ((b[1] - a[1]) - (fb - fa) + 1e-9)
            out[end] = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t); break
    return out

def clip_to_body(pts, side, step=0.005):
    """The chamfered outline cut back at each end to where it leaves the body: below the underside, or past the
    nose or the tail, where nothing is under it. Walked in `step`s, so each end lands within 5 mm of the edge."""
    def inside(p):
        hit = BODY_BVH.ray_cast(Vector((side * 0.80 * B['wide'], p[0], -3.0)), Vector((0, 0, 1)))
        return hit[0] is not None and p[1] >= hit[0].z
    out = densify(pts, step)
    while len(out) > 2 and not inside(out[0]): out.pop(0)
    while len(out) > 2 and not inside(out[-1]): out.pop()
    # Back to the outline's own corners between the two ends, so the band's rings stay sparse.
    keep = [p for p in pts if out[0][0] < p[0] < out[-1][0] and inside(p)]
    return [out[0]] + keep + [out[-1]]

FOOT = 0.24
def densify(pts, step=0.04):
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        m = max(1, int(math.dist(a, b) / step))
        out += [(a[0] + (b[0] - a[0]) * j / m, a[1] + (b[1] - a[1]) * j / m) for j in range(1, m + 1)]
    return out

def arch_band(name, pts, side, hub):
    pts = densify(pts); n = len(pts)
    def normal(i):
        acc = Vector((0, 0))
        for j in (i - 1, i + 1):
            if 0 <= j < n:
                d = Vector((pts[j][0] - pts[i][0], pts[j][1] - pts[i][1])).normalized(); acc += Vector((-d.y, d.x)) if j > i else Vector((d.y, -d.x))
        acc.normalize()
        if acc.dot(Vector((pts[i][0] - hub[0], pts[i][1] - hub[1]))) < 0: acc = -acc
        return acc
    # Each foot tapers over its last FOOT metres: the trim thins and its face sinks to 4 mm proud, so it tucks into
    # the valance, the sill or the bumper it meets instead of ending as a block.
    run = [0.0]
    for a, b in zip(pts, pts[1:]): run.append(run[-1] + math.dist(a, b))
    bm = bmesh.new(); rings = []
    for i, (y, z) in enumerate(pts):
        t = min(1.0, min(run[i], run[-1] - run[i]) / FOOT); t = t * t * (3 - 2 * t)
        flare, band = 0.004 + (FLARE - 0.004) * t, 0.018 + (BAND - 0.018) * t
        nrm = normal(i); xs = surface_x(y, z, side) or surface_x(y, z + 0.05, side) or 0.98 * W
        # The band's outer edge stays inside the body's length.
        oy, oz = min(max(y + nrm.x * band, Y_TAIL + 0.004), Y_NOSE - 0.004), z + nrm.y * band
        xo = surface_x(oy, oz, side) or xs
        rings.append([bm.verts.new((side * (xs - 0.03), y, z)), bm.verts.new((side * (xs + flare), y, z)),
                      bm.verts.new((side * (xo + flare), oy, oz)), bm.verts.new((side * (xo - 0.03), oy, oz))])
    for a, b in zip(rings, rings[1:]):
        for k in range(4): bm.faces.new((a[k], b[k], b[(k + 1) % 4], a[(k + 1) % 4]))
    bm.faces.new(rings[0]); bm.faces.new(list(reversed(rings[-1])))
    band = solid(name, bm, 'CyberCladding')
    # A long band can defeat the normals' guess; a closed band with its faces in is turned the right way out.
    if audit(band)[2] < 0: band.data.flip_normals()
    return band

for i, (y, which, ky) in enumerate(B['axles']):
    for side in (-1, 1):
        if which == 'shared' and i > 0 and B['axles'][i - 1][1] == 'shared': continue
        pts = clip_to_body(well_outline(y, which, ky, chamfer='full'), side) if B.get('chamfer') else clip_to_floor(well_outline(y, which, ky), side)
        hub = (y, HUB_Z) if which != 'shared' else ((B['shared'][0][0] + B['shared'][-1][0]) / 2, HUB_Z)
        parts['Body_Cladding_0'].append(arch_band(f'arch{i}{side}', pts, side, hub))

# ---- the face: a flat stainless frunk under the light bar, a black lower bumper with the lamps low in pockets ----
front = slice_of_hull('frontbumper', 0.014, (-1.3 * W, Y_NOSE - 0.55 * ka, 0.36 * H), (1.3 * W, Y_NOSE + 0.2, 0.665 * H), 'CyberCladding')
def nose_y(x, z):
    hit = BVHTree.FromObject(front, bpy.context.evaluated_depsgraph_get()).ray_cast(Vector((x, Y_NOSE + 1, z)), Vector((0, -1, 0)))
    return hit[0].y if hit[0] is not None else Y_NOSE
lamps = []
for side in (-1, 1):
    # Inside the straight run of the bumper's V (it bends at x 0.68), so each lamp sits square in its pocket.
    x = side * 0.40 * W; zc = 0.575 * H
    ya, yb = nose_y(x - 0.12, zc), nose_y(x + 0.12, zc); turn = math.atan2(yb - ya, 0.24); yc = nose_y(x, zc)
    pocket = box(f'pocket{side}', (0.30, 0.10, 0.058), (x, yc, zc), 'CyberLiner', (0, 0, turn))
    combine(front, pocket, 'DIFFERENCE')
    lamps.append(box(f'headlamp{side}', (0.27, 0.03, 0.036), (x - math.sin(turn) * 0.0, yc - 0.035, zc), 'CyberHeadLamp', (0, 0, turn)))
parts['Body_Cladding_0'].append(front); parts['Body_FrontLight_0'] += lamps

def bumper_taper(piece, toward_front):
    """The bumper's corner beside a well is cut away on the diagonal in plan, so it thins into the well's edge and
    the arch's tapered foot meets it, instead of ending as a square block beside the wheel."""
    for y, which, ky in B['axles']:
        o = well_outline(y, which, ky)
        edge = max(p[0] for p in o) if toward_front else min(p[0] for p in o)
        if toward_front and y < 0: continue
        if not toward_front and y > 0: continue
        s_ = 1 if toward_front else -1
        for side in (-1, 1):
            tri = [(side * 0.80 * W, edge - s_ * 0.02), (side * 1.4 * W, edge - s_ * 0.02), (side * 1.4 * W, edge + s_ * 0.28)]
            if side < 0: tri.reverse()
            combine(piece, prism('taper', tri, 'z', 0.0, 1.2 * H, 'CyberCladding'), 'DIFFERENCE', folded=True)
# Only the rear bumper: the front one is the hull's own skin grown 14 mm, so its corner is already flush, and cutting
# it back bares the steel under it.

# ---- the tail: the bumper under the tailgate, and the cold-gas thrusters' bells recessed in its diffuser ---------
# The bumper's underside sweeps up toward the tail: a shallow diffuser panel with five strakes under it.
# The bumper's rear face stands 5 mm behind the tail face's foot; the diffuser rises over its last 0.425 m.
REAR_FACE = carry_y(TAIL_FOOT_Y) - 0.005
UP_FROM, UP_TO = REAR_FACE + 0.425, REAR_FACE
def diffuser_z(y): return (0.355 + (UP_FROM - y) / (UP_FROM - UP_TO) * 0.145) * H
rear = prism('rearbumper', [(REAR_FACE + 0.585, 0.355 * H), (UP_FROM, 0.355 * H), (UP_TO, 0.50 * H), (UP_TO, 0.735 * H),
                            (REAR_FACE + 0.075, 0.765 * H), (REAR_FACE + 0.585, 0.745 * H)], 'x', -0.975 * W, 0.975 * W, 'CyberCladding')
for k, x in enumerate((-0.80 * W, -0.40 * W, 0.0, 0.40 * W, 0.80 * W)):
    fin = [(UP_FROM + 0.02, 0.36 * H), (REAR_FACE + 0.035, 0.405 * H), (REAR_FACE + 0.013, 0.43 * H), (REAR_FACE + 0.013, diffuser_z(REAR_FACE + 0.013) + 0.02), (UP_FROM + 0.02, diffuser_z(UP_FROM + 0.02) + 0.02)]
    parts['Body_Cladding_0'].append(prism(f'strake{k}', fin, 'x', x - 0.011, x + 0.011, 'CyberCladding'))

def bell_solid(name, throat, d, n=20, k=1.0, kl=None):
    """A short flared bell: a horn widening to a rolled lip, dark metal outside, a darker throat inside. `throat` is
    the closed end's centre, `d` the axis toward the mouth. Lofted ring by ring, so the flare is kept."""
    u = Vector((1, 0, 0)); v = d.cross(u).normalized()
    kl = k if kl is None else kl
    outer = [(a * kl, b * k) for a, b in ((0.000, 0.030), (0.040, 0.034), (0.070, 0.041), (0.092, 0.050), (0.106, 0.059), (0.114, 0.064))]
    lip = [(0.119 * kl, 0.062 * k)]
    inner = [(a * kl, b * k) for a, b in ((0.112, 0.055), (0.100, 0.048), (0.080, 0.038), (0.050, 0.027), (0.016, 0.020))]
    bm = bmesh.new()
    def ring(sv, r): return [bm.verts.new(throat + d * sv + (u * math.cos(2 * math.pi * j / n) + v * math.sin(2 * math.pi * j / n)) * r) for j in range(n)]
    rings = [(ring(sv, r), 0) for sv, r in outer] + [(ring(sv, r), 0) for sv, r in lip] + [(ring(sv, r), 1) for sv, r in inner]
    for (a, _), (b, mat) in zip(rings, rings[1:]):
        for j in range(n):
            f = bm.faces.new((a[j], a[(j + 1) % n], b[(j + 1) % n], b[j])); f.material_index = mat
    for (r, mat), sv in ((rings[0], 0.0), (rings[-1], inner[-1][0])):
        c = bm.verts.new(throat + d * sv)
        for j in range(n):
            f = bm.faces.new((c, r[(j + 1) % n], r[j])); f.material_index = 1 if r is rings[-1][0] else 0
    bmesh.ops.triangulate(bm, faces=bm.faces); bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return to_object(name, bm, ['CyberAlloy', 'CyberLiner'])

if B['bells']:
    # Four bells, one in each channel between the strakes, set up into the diffuser and aimed back and a little down.
    # Their mouths sit 10 cm forward of the bumper's face and above its lower edge: from a standing height behind the
    # truck they are dark recesses, from low behind they are bells. Dark metal, no glow: the plume is the game's.
    d = Vector((0, -math.cos(math.radians(20)), -math.sin(math.radians(20)))).normalized()
    for k, x in enumerate((-0.60 * W, -0.20 * W, 0.20 * W, 0.60 * W)):
        my = REAR_FACE + 0.105; mouth = Vector((x, my, diffuser_z(my) - 0.010)); throat = mouth - d * 0.114
        u, v = Vector((1, 0, 0)), d.cross(Vector((1, 0, 0))).normalized()
        pocket = [mouth + d * sv + (u * math.cos(a) + v * math.sin(a)) * 0.074 for sv in (-0.16, 0.06) for a in [2 * math.pi * j / 20 for j in range(20)]]
        combine(rear, hull_of(f'pocket{k}', pocket, 'CyberLiner'), 'DIFFERENCE')
        parts['Body_Thruster_0'].append(bell_solid(f'bell{k}', throat, d))
        g = game(d); anchor(f'diffuser_bell_{k}', mouth, f'axis blender ({d.x:+.3f}, {d.y:+.3f}, {d.z:+.3f}) game ({g[0]:+.3f}, {g[1]:+.3f}, {g[2]:+.3f})')
# The chamfered build's bumper ends on the chamfer's own line (the wells' cut below), with no taper in plan.
if not B.get('chamfer'): bumper_taper(rear, False)
parts['Body_Cladding_0'].append(rear)

# ---- sills: a black rocker under each door, between the arches ----------------------------------------------------
for side in (-1, 1):
    ys = sorted([a[0] for a in B['axles']], reverse=True)
    for a, b in zip(ys, ys[1:]):
        sill = box(f'sill{side}{a}', (0.10, (a - b), 0.12), (side * 0.955 * W, (a + b) / 2, 0.40 * H), 'CyberCladding')
        for c in well_cutters(0.01, 'sillcut'): combine(sill, c, 'DIFFERENCE')
        if len(sill.data.polygons): parts['Body_Cladding_0'].append(sill)

# ---- the belly: a flat armoured plate between the sills and the wells, and four lift nozzles let into it ----------
# The plate's underside sits at 0.395 m, above the sills' 0.34 m, so the truck's lowest point and its clearance are
# unchanged. Each nozzle is a short flared bell facing straight down in a round recess through the plate and into the
# steel above it (which stops 10 mm short of the cabin), its mouth 5 mm inside the plate: nothing hangs below.
ys = sorted([a[0] for a in B['axles']], reverse=True)
outlines = [well_outline(y, w, k) for y, w, k in B['axles']]
front_back = min(p[0] for p in outlines[0]); rear_front = max(max(p[0] for p in o) for o in outlines[1:])
PLATE_LO, PLATE_HI = 0.395 * H, 0.428 * H
y0, y1 = rear_front + 0.05, front_back - 0.05
plate = hull_of('bellyplate', [Vector((sx * xw, yy, zz)) for sx in (-1, 1) for (xw, yy, zz) in
                               ((0.90 * W, y0, PLATE_HI), (0.90 * W, y1, PLATE_HI), (0.88 * W, y0 + 0.02, PLATE_LO), (0.88 * W, y1 - 0.02, PLATE_LO))], 'CyberCladding')
LIFT = [(sx * 0.60 * W, yy) for yy in (y1 - 0.25, y0 + 0.25) for sx in (-1, 1)]
down = Vector((0, 0, -1))
for k, (x, yy) in enumerate(LIFT):
    # Wide and short: 1.35 times the diffuser bells' width at 0.80 of their length, so they read from below and stop
    # under the cabin's floor.
    mouth = Vector((x, yy, PLATE_LO + 0.005)); kr, kl_ = 1.35, 0.80
    ring = [Vector((x + 0.098 * math.cos(a), yy + 0.098 * math.sin(a), z)) for z in (PLATE_LO - 0.02, 0.46 * H) for a in [2 * math.pi * j / 24 for j in range(24)]]
    recess = hull_of(f'liftrecess{k}', ring, 'CyberLiner')
    combine(plate, recess, 'DIFFERENCE', True); combine(body, recess, 'DIFFERENCE')
    parts['Body_Thruster_0'].append(bell_solid(f'lift{k}', mouth - down * (0.119 * kl_), down, 24, kr, kl_))
    anchor(f'lift_nozzle_{k}', mouth, 'axis straight down: blender (0, 0, -1), game (0, -1, 0)')
parts['Body_Cladding_0'].append(plate)
print(f'CYBER belly: plate y {y0:+.3f} to {y1:+.3f}, underside z {PLATE_LO:.3f}; lift nozzles at ' + ', '.join(f'({x:+.2f}, {yy:+.2f})' for x, yy in LIFT))

# ---- no mirrors ----------------------------------------------------------------------------------------------------
# The owner, 9 December 2026: no mirrors; this is Mars. The truck has cameras, and nothing stands off its doors.

# ---- the cabin: plain surfaces in a few colours, for the view from the seat ----------------------------------------
# Reworked 9 December 2026 (the owner: a giant gray box behind the driver, a gray plane through the windscreen, the
# headrest in the view). The dash is a thin dark shelf low under the screen's foot, so from the raised eye (ANCHOR
# driver_eye) the whole windscreen is clear over it; its light trim is a narrow lip at its back edge. The cab's back
# wall is the cavity's own face (the old rear wall box stood 10 mm in front of it and flickered); a dark rear window
# with a light frame is set into it, so the view back reads as glass into the vault, not a wall. The driver's seat
# back and headrest are their own slot, left out of the view from the seat.
def I(name, size, at, mat, turn=(0, 0, 0), part='Body_Interior_0'): STD.append((part, box(name, size, at, mat, turn)))
I('floor', (1.80, 2.30, 0.04), (0, 0.30, 0.49), 'CyberInterior')
STD.append(('Body_Interior_0', prism('dash', [(1.90, 1.100), (1.90, 1.128), (1.32, 1.062), (1.26, 1.050), (1.28, 1.030), (1.60, 1.045)], 'x', -0.88, 0.88, 'CyberInterior')))
STD.append(('Body_Trim_0', prism('dashlip', [(1.32, 1.062), (1.26, 1.050), (1.262, 1.064), (1.322, 1.073)], 'x', -0.86, 0.86, 'CyberInteriorLight')))
I('dashblock', (0.80, 0.36, 0.22), (0, 1.42, 0.90), 'CyberInterior')
I('dashstrip', (1.50, 0.010, 0.010), (0, 1.262, 1.040), 'CyberHeadLamp', part='Body_Interior_0')
I('console', (0.30, 1.30, 0.22), (0, 0.62, 0.61), 'CyberInterior')
I('armrest', (0.26, 0.42, 0.05), (0, 0.42, 0.745), 'CyberSeat', part='Body_Seats_0')
I('consolestrip', (0.008, 1.10, 0.008), (0.152, 0.66, 0.705), 'CyberScreen', part='Body_Screen_0')
I('consolestripL', (0.008, 1.10, 0.008), (-0.152, 0.66, 0.705), 'CyberScreen', part='Body_Screen_0')
# The rear window in the cab's back wall (the wall is the cavity's face at CAB_BACK).
I('rearwindow', (1.10, 0.012, 0.30), (0, CAB_BACK + 0.012, 1.22), 'CyberLiner')
for zz, h in ((1.37 + 0.012, 0.024), (1.07 - 0.012, 0.024)): I('rearframe', (1.14, 0.014, h), (0, CAB_BACK + 0.014, zz), 'CyberInteriorLight', part='Body_Trim_0')
for xx in (-0.57, 0.57): I('rearframe', (0.024, 0.014, 0.33), (xx, CAB_BACK + 0.014, 1.22), 'CyberInteriorLight', part='Body_Trim_0')
for side in (-1, 1):
    I(f'pillartrim{side}', (0.03, 0.10, 0.44), (side * 0.86, -0.075, 1.30), 'CyberInteriorLight', (0, side * 0.36, 0), 'Body_Trim_0')
    I(f'doorcard{side}', (0.03, 1.10, 0.40), (side * 0.90, 0.26, 0.83), 'CyberInterior')
    I(f'doortop{side}', (0.03, 1.60, 0.05), (side * 0.91, 0.30, 1.055), 'CyberInteriorLight', part='Body_Trim_0')
    I(f'doorglow{side}', (0.008, 1.00, 0.008), (side * 0.884, 0.26, 0.99), 'CyberScreen', part='Body_Screen_0')
I('screen', (0.40, 0.020, 0.24), (0.02, 1.215, 1.12), 'CyberScreen', (-0.30, 0, 0), 'Body_Screen_0')
# The yoke: a squared wheel, left-hand drive.
for at, size in (((-0.42, 1.06, 1.005), (0.34, 0.03, 0.035)), ((-0.42, 1.06, 0.915), (0.24, 0.03, 0.03)), ((-0.575, 1.06, 0.96), (0.035, 0.03, 0.12)), ((-0.265, 1.06, 0.96), (0.035, 0.03, 0.12))):
    I('yoke', size, at, 'CyberInterior', (-0.35, 0, 0))
I('column', (0.05, 0.22, 0.05), (-0.42, 1.17, 0.94), 'CyberInterior', (0.35, 0, 0))
for x in (-0.42, 0.42):
    I(f'squab{x}', (0.50, 0.50, 0.13), (x, 0.54, 0.62), 'CyberSeat', part='Body_Seats_0')
    driver = x < 0
    I(f'back{x}', (0.48, 0.12, 0.62), (x, 0.25, 0.96), 'CyberDriverSeat' if driver else 'CyberSeat', (-0.16, 0, 0), 'Body_DriverSeat_0' if driver else 'Body_Seats_0')
    I(f'rest{x}', (0.24, 0.09, 0.16), (x, 0.185, 1.33), 'CyberDriverSeat' if driver else 'CyberSeat', (-0.16, 0, 0), 'Body_DriverSeat_0' if driver else 'Body_Seats_0')
I('bench', (1.50, 0.48, 0.13), (0, -0.46, 0.62), 'CyberSeat', part='Body_Seats_0')
I('benchback', (1.50, 0.12, 0.56), (0, -0.74, 0.93), 'CyberSeat', (-0.12, 0, 0), 'Body_Seats_0')
for x in (-0.50, 0.0, 0.50): I(f'benchrest{x}', (0.24, 0.08, 0.14), (x, -0.785, 1.25), 'CyberSeat', (-0.12, 0, 0), 'Body_Seats_0')

# Carried to the build's size; anything in the cabin that a well's tub reaches is cut back to it.
tubs = well_cutters(0.035, 'tubcut')
for name, o in STD:
    carried(o)
    lo = Vector([min(v.co[i] for v in o.data.vertices) for i in range(3)]); hi = Vector([max(v.co[i] for v in o.data.vertices) for i in range(3)])
    if True:
        for t in tubs:
            tl = Vector([min(v.co[i] for v in t.data.vertices) for i in range(3)]); th = Vector([max(v.co[i] for v in t.data.vertices) for i in range(3)])
            if all(lo[i] < th[i] and hi[i] > tl[i] for i in range(3)): combine(o, t, 'DIFFERENCE', True)
    if len(o.data.polygons): parts[name].append(o)
    else: bpy.data.objects.remove(o, do_unlink=True)
for t in tubs: bpy.data.objects.remove(t, do_unlink=True)
bpy.data.objects.remove(hull, do_unlink=True)

# Where a build's wells reach the dressing (bumpers, lamp bars, sills), it gives way, 20 mm clear of the well.
def bounds(o):
    return (Vector([min(v.co[i] for v in o.data.vertices) for i in range(3)]), Vector([max(v.co[i] for v in o.data.vertices) for i in range(3)]))
clear = well_cutters(0.02, 'clear')
for name in ('Body_Cladding_0', 'Body_FrontLight_0', 'Body_RearLight_0', 'Body_Thruster_0'):
    keep = []
    for o in parts[name]:
        if o.name.startswith('arch'): keep.append(o); continue
        if not len(o.data.vertices): print('CYBER empty part', name, o.name); continue
        lo, hi = bounds(o)
        for t in clear:
            tl, th = bounds(t)
            if all(lo[i] < th[i] and hi[i] > tl[i] for i in range(3)): combine(o, t, 'DIFFERENCE', True)
        # A cut can leave a crumb: keep only pieces of any size.
        if len(o.data.polygons) and audit(o)[2] > 1e-6: keep.append(o)
        else: bpy.data.objects.remove(o, do_unlink=True)
    parts[name] = keep
for t in clear: bpy.data.objects.remove(t, do_unlink=True)

symmetrize(body)
# Each pane on its own (two panes meet at the roof's peak on the centreline): a pane wholly on the left goes, and its
# mirror comes from the right's.
panes = []
for pane in parts['Body_Window_0']:
    symmetrize(pane)
    if len(pane.data.polygons): panes.append(pane)
    else: bpy.data.objects.remove(pane, do_unlink=True)
parts['Body_Window_0'] = panes

# ---- anchors -----------------------------------------------------------------------------------------------------
print(f'ANCHOR {CONFIG} frame: game = (blender x, blender z, -blender y); ground under the tyres at blender z {HUB_Z - TYRE_R:+.3f}, game y {HUB_Z - TYRE_R:+.3f}')
outer = [o for nm in ('Body_Steel_0', 'Body_Cladding_0', 'Body_FrontLight_0', 'Body_RearLight_0') for o in parts[nm]]
centre = [v.co for o in outer for v in o.data.vertices if abs(v.co.x) < 0.03]
tip = max(centre, key=lambda c: c.y); anchor('nose_tip', tip, 'foremost point of the body within 30 mm of the centreline')
fb = max((v.co for v in front.data.vertices), key=lambda c: c.y); anchor('front_bumper_front', fb, 'foremost point of the front bumper')
rb = BVHTree.FromObject(rear, bpy.context.evaluated_depsgraph_get()).ray_cast(Vector((0, Y_TAIL - 2.0, 0.62 * H)), Vector((0, 1, 0)))[0]
anchor('rear_bumper_rear', rb, 'the rear bumper\'s face on the centreline, at its mid height')
eye = Vector((-0.42 * W, carry_y(0.36), 1.40 * H))
anchor('driver_eye', eye, 'left seat: 0.72 m above the cushion top (raised 0.12 m, 9 December 2026, to see over the dash), 0.11 m ahead of the seat back, on the seat centreline; Cyber.ts CYBER_EYE_Y')
anchor_box('head_lamp_bar', parts['Body_FrontLight_0'][0]); anchor_box('tail_lamp_bar', parts['Body_RearLight_0'][0])
for i, (y, _, _) in enumerate(B['axles']):
    for side in (-1, 1): anchor(f'hub_{i}_{"left" if side < 0 else "right"}', (side * HUB_X, y, HUB_Z), f'tyre radius {TYRE_R:.3f}' if 'pod' not in B else f'track pod hub, {TYRE_R:.3f} m above the ground at rest, steering {B["pod"]["steer"]:.0f} degrees each way')

# ---- audit: nothing leaves here unless every solid is closed and faces out -----------------------------------------
failed = False; objects = {}; report = []
for name, group in parts.items():
    group = [o for o in group if len(o.data.polygons)]
    if not group: continue
    for o in group:
        open_edges, crowded, volume = audit(o)
        if name in ('Body_Steel_0',): report.append(f'{name}/{o.name}: open edges {open_edges}, crowded edges {crowded}, volume {volume:.4f} m3')
        if open_edges or crowded or volume <= 0:
            failed = True; print(f'AUDIT FAIL {name}/{o.name}: open edges {open_edges}, crowded edges {crowded}, volume {volume:.5f}')
    objects[name] = join(name, group)
    for p in objects[name].data.polygons: p.use_smooth = False
lamp_y = sum((v.co.y for v in objects['Body_FrontLight_0'].data.vertices)) / len(objects['Body_FrontLight_0'].data.vertices)
tail_y = sum((v.co.y for v in objects['Body_RearLight_0'].data.vertices)) / len(objects['Body_RearLight_0'].data.vertices)
if not (lamp_y > 2 and tail_y < -2 and lamp_y > tail_y): failed = True; print(f'AUDIT FAIL facing: head lamps at y {lamp_y:.2f}, tail lamps at y {tail_y:.2f}')
total = sum(tris(o) for o in objects.values())
lo = [min(v.co[i] for o in objects.values() for v in o.data.vertices) for i in range(3)]; hi = [max(v.co[i] for o in objects.values() for v in o.data.vertices) for i in range(3)]
bw = max(abs(v.co.x) for v in objects['Body_Steel_0'].data.vertices) * 2
for line in report: print('AUDIT ' + line)
if '--debug' in argv:
    for nm, o in objects.items(): print('DBG extent', nm, round(min(v.co.y for v in o.data.vertices), 3), round(max(v.co.y for v in o.data.vertices), 3))
# The deck, checked on the exported steel: every vertex on it lies in one plane from the peak to the tailgate's edge.
sv = [v.co for v in objects['Body_Steel_0'].data.vertices]
pk = max(sv, key=lambda c: c.z); tz = max(c.z for c in sv if c.y < Y_TAIL + 0.03)
dplane = lambda y: tz + (pk.z - tz) * (y - Y_TAIL) / (pk.y - Y_TAIL)
# The 5 mm next to the peak is left out: the two vertices there belong to the ridge where the screen meets the roof.
on = [c for c in sv if Y_TAIL + 0.005 < c.y < pk.y - 0.005 and abs(c.z - dplane(c.y)) < 0.02] + [c for c in sv if c.y <= Y_TAIL + 0.005 and abs(c.z - dplane(c.y)) < 2e-3]
above = [c for c in sv if Y_TAIL - 1e-3 < c.y < pk.y - 1e-3 and c.z > dplane(c.y) + 1e-4]
if '--debug' in argv:
    for c in on:
        if abs(c.z - dplane(c.y)) > 5e-4: print('DBG off deck', tuple(round(q, 3) for q in c), round((c.z - dplane(c.y)) * 1000, 2))
print(f'AUDIT deck {CONFIG}: {len(on)} vertices on it, furthest {max(abs(c.z - dplane(c.y)) for c in on) * 1000:.3f} mm from one plane; {len(above)} vertices above the plane')
print(f'AUDIT {CONFIG}: {"FAILED" if failed else "passed"}; LOD0 {total} triangles; {hi[1] - lo[1]:.3f} m long, steel {bw:.3f} m wide, {hi[0] - lo[0]:.3f} m overall, {hi[2]:.3f} m high; nose at +Y (the game\'s -Z)')
if 'Body_Thruster_0' in objects:
    tv = [v.co for v in objects['Body_Thruster_0'].data.vertices]
    rv = [c for c in tv if c.y < REAR_FACE + 0.5]; lv = [c for c in tv if c.y >= REAR_FACE + 0.5]
    if rv: print(f'AUDIT bells {CONFIG}: diffuser bells\' rearmost point {(min(c.y for c in rv) - REAR_FACE) * 1000:.1f} mm forward of (inside) the rear face of the bumper, lowest {min(c.z for c in rv):.3f} m against its lower edge at {0.355 * H:.3f} m')
    if lv: print(f'AUDIT bells {CONFIG}: lift nozzles\' lowest point {min(c.z for c in lv):.3f} m against the belly plate\'s underside at {PLATE_LO:.3f} m and the sills\' {0.34 * H:.3f} m')
print('CYBER parts: ' + ', '.join(f'{n} {tris(o)}' for n, o in objects.items()))
POD_HUB_X = [HUB_X, HUB_X]
if 'pod' in B:
    # Stance A (the owner, 8 December 2026). The pods' hubs (the hub lines above) were solved against this body by
    # src/vehicles/tracks/blender/track_stance.py: the least hub x at which no part of a pod comes within `margin`
    # of the body or its trims through the whole steering swing (fronts and rears, `steer` each way) and from rest
    # to `travel` of bump. One hub x for all four, so the truck stands square.
    P = B['pod']
    anchor('pod_lift', (0.0, 0.0, P['lift']), f'the body rides {P["lift"]:.2f} m higher on its tracks than the old tracks build: the ground under the pods at blender z {HUB_Z - TYRE_R:+.3f} (was -0.120)')
    print(f'ANCHOR {CONFIG} pod: {P["length"]:.2f} m long, drawn {P["scale"]:.3f} times its modelled length and height and 1.0 times its width; '
          f'hub {TYRE_R:.3f} m above the ground; all four steer {P["steer"]:.0f} degrees each way (fronts one way, rears the other); '
          f'{P["travel"]:.2f} m of upward travel; margin {P["margin"]:.2f} m')
if failed and '--force' not in argv: raise SystemExit('CYBER: the audit failed; nothing exported')

# ---- export -------------------------------------------------------------------------------------------------------
# Three builds in one file, each under its own node with no rotation: the close one, and two for distance that
# are their own thinner meshes without the cabin's furniture (the vehicle pattern's rule on levels of detail).
lod0 = bpy.data.objects.new('LOD0', None); COLLECTION.objects.link(lod0)
for o in objects.values(): o.parent = lod0
exported = [lod0] + list(objects.values())
def distant(level, target, names):
    node = bpy.data.objects.new(f'LOD{level}', None); COLLECTION.objects.link(node); made = [node]
    names = [n for n in names if n in objects]
    budget = sum(tris(objects[n]) for n in names)
    for n in names:
        c = copy(objects[n], f'LOD{level}_{n}')
        if budget > target:
            d = c.modifiers.new('thin', 'DECIMATE'); d.ratio = max(0.05, target / budget); apply(c)
        c.parent = node; made.append(c)
    print(f'CYBER LOD{level}: {sum(tris(o) for o in made[1:])} triangles')
    return made
exported += distant(1, 2400, ['Body_Steel_0', 'Body_Window_0', 'Body_Cladding_0', 'Body_FrontLight_0', 'Body_RearLight_0'])
exported += distant(2, 480, ['Body_Steel_0', 'Body_Window_0', 'Body_Cladding_0', 'Body_FrontLight_0', 'Body_RearLight_0'])
bpy.ops.object.select_all(action='DESELECT')
for o in exported: o.select_set(True)
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, f'cyber-{CONFIG}.glb'), export_format='GLB', use_selection=True, export_materials='EXPORT',
    export_image_format='NONE', export_texcoords=False, export_normals=True, export_apply=True, export_yup=True, export_cameras=False, export_lights=False)

# ---- preview ------------------------------------------------------------------------------------------------------
for o in exported:
    if o.name.startswith('LOD') and o.type == 'MESH': o.hide_render = True
if RENDER:
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE'; scene.render.resolution_x, scene.render.resolution_y = 1280, 800
    try: scene.eevee.use_raytracing = True
    except Exception: pass
    scene.view_settings.view_transform = 'AgX'
    world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True
    # A neutral studio: a soft grey world, a grey floor, and lights that turn with the camera (set in take() below),
    # so black cladding reads black from every side and no warm sun lights the truck from behind.
    # The world is a grey gradient, light overhead and darker toward the horizon, so the stainless has a sky to reflect.
    nt = world.node_tree; bg = nt.nodes['Background']; bg.inputs['Strength'].default_value = 1.05
    tc = nt.nodes.new('ShaderNodeTexCoord'); sep = nt.nodes.new('ShaderNodeSeparateXYZ'); ramp = nt.nodes.new('ShaderNodeValToRGB')
    nt.links.new(tc.outputs['Generated'], sep.inputs[0]); nt.links.new(sep.outputs['Z'], ramp.inputs['Fac'])
    ramp.color_ramp.elements[0].position = 0.0; ramp.color_ramp.elements[0].color = (0.36, 0.37, 0.38, 1)
    ramp.color_ramp.elements[1].position = 0.75; ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1)
    nt.links.new(ramp.outputs['Color'], bg.inputs['Color'])
    # The preview's own looks, set after the export so the shipped files are untouched (the game shades these slots
    # itself): bright brushed steel, glass glossier and darker than anything else, and the vault cover satin dark
    # grey with fine slats across it, so it never reads as a second pane of glass.
    def bsdf(name): return MAT[name].node_tree.nodes['Principled BSDF']
    b = bsdf('CyberSteel'); b.inputs['Base Color'].default_value = (0.80, 0.81, 0.82, 1); b.inputs['Roughness'].default_value = 0.20
    b = bsdf('CyberGlass'); b.inputs['Base Color'].default_value = (0.002, 0.003, 0.004, 1); b.inputs['Roughness'].default_value = 0.02; b.inputs['Alpha'].default_value = 0.90
    cover = MAT['CyberTonneau']; nt2 = cover.node_tree; b = bsdf('CyberTonneau')
    b.inputs['Base Color'].default_value = (0.085, 0.088, 0.092, 1); b.inputs['Roughness'].default_value = 0.55; b.inputs['Metallic'].default_value = 0.15
    tco = nt2.nodes.new('ShaderNodeTexCoord'); wave = nt2.nodes.new('ShaderNodeTexWave'); bump = nt2.nodes.new('ShaderNodeBump')
    wave.wave_type = 'BANDS'; wave.bands_direction = 'Y'; wave.wave_profile = 'SAW'; wave.inputs['Scale'].default_value = 3.9   # slats about 80 mm wide (the wave's period is 2 pi / 20 / scale)
    nt2.links.new(tco.outputs['Object'], wave.inputs['Vector']); nt2.links.new(wave.outputs['Fac'], bump.inputs['Height'])
    bump.inputs['Strength'].default_value = 0.6; bump.inputs['Distance'].default_value = 0.004
    nt2.links.new(bump.outputs['Normal'], b.inputs['Normal'])
    # A thin dark line at each slat's joint.
    lines = nt2.nodes.new('ShaderNodeValToRGB'); nt2.links.new(wave.outputs['Fac'], lines.inputs['Fac'])
    lines.color_ramp.elements[0].position = 0.0; lines.color_ramp.elements[0].color = (0.02, 0.02, 0.022, 1)
    lines.color_ramp.elements[1].position = 0.10; lines.color_ramp.elements[1].color = (0.13, 0.135, 0.14, 1)
    nt2.links.new(lines.outputs['Color'], b.inputs['Base Color'])
    ground = box('ground', (120, 120, 0.1), (0, 0, HUB_Z - TYRE_R - 0.05), 'CyberCladding'); ground.data.materials.clear(); ground.data.materials.append(material('floor', (0.18, 0.18, 0.18), 0.9))
    # The game's own wheels and track pods at the hubs, as the game mounts them (CyberSkin.ts).
    kind = {'standard': 'aero', 'baja': 'baja', 'tracks': 'track', 'leviathan': 'aero'}[CONFIG]
    wheel_file = os.path.join(HERE, '..', '..', '..', '..', 'public', 'models', 'vehicles', f'cyber-wheel-{kind}.glb')
    # --bare: the body alone, for a clear look at the wells.
    before = set(bpy.data.objects)
    if '--bare' not in argv: bpy.ops.import_scene.gltf(filepath=wheel_file)
    bpy.context.view_layer.update()
    meshes = [o for o in bpy.data.objects if o not in before and o.type == 'MESH']
    for o in meshes: o.data.transform(o.matrix_world); o.parent = None; o.matrix_world = Matrix.Identity(4)
    for o in [o for o in bpy.data.objects if o not in before and o.type != 'MESH']: bpy.data.objects.remove(o, do_unlink=True)
    wheel = join('wheelsrc', meshes) if meshes else box('wheelsrc', (0.01, 0.01, 0.01), (0, 0, -5), 'CyberCladding')
    for slot in wheel.material_slots:
        if slot.material and 'Principled BSDF' in slot.material.node_tree.nodes:
            bsdf = slot.material.node_tree.nodes['Principled BSDF']; name = slot.material.name
            bsdf.inputs['Base Color'].default_value = {'CyberTyre': (0.015, 0.015, 0.015, 1), 'CyberTrack': (0.015, 0.015, 0.015, 1), 'CyberAlloy': (0.05, 0.05, 0.055, 1), 'CyberRotor': (0.30, 0.31, 0.32, 1), 'CyberAccent': (0.55, 0.05, 0.05, 1)}.get(name.split('.')[0], (0.1, 0.1, 0.1, 1))
            bsdf.inputs['Roughness'].default_value = 0.8 if 'Tyre' in name or 'Track' in name else 0.4
    low_z = min(v.co.z for v in wheel.data.vertices); half_w = {'aero': 0.152, 'baja': 0.175, 'track': 0.195}[kind]
    tyre_half = 0.152 * TYRE_R / 0.45 if CONFIG != 'tracks' else 0.152
    for y, _, _ in B['axles']:
        for side in (-1, 1):
            c = copy(wheel, 'wheel')
            if kind == 'track': scale = Matrix.Translation((0, 0, low_z * (1 - 1.5) * TYRE_R / 0.45)) @ Matrix.Diagonal((tyre_half * 1.5 / half_w, 1.5 * TYRE_R / 0.45, 1.5 * TYRE_R / 0.45, 1))
            else: scale = Matrix.Diagonal((tyre_half / half_w, TYRE_R / 0.45, TYRE_R / 0.45, 1))
            # Tracks: the pods are placed for the preview where the pod report says they clear the body.
            hx = HUB_X if kind != 'track' else (POD_HUB_X[0] if y > 0 else POD_HUB_X[1])
            c.matrix_world = Matrix.Translation((side * hx, y, HUB_Z)) @ Matrix.Rotation(0 if side > 0 else math.pi, 4, 'Z') @ scale
    bpy.data.objects.remove(wheel, do_unlink=True)
    if '--debug' in argv:
        from collections import Counter
        for nm in ('Body_Cladding_0', 'Body_Steel_0'):
            o = objects[nm]; cnt = Counter(o.data.materials[p.material_index].name for p in o.data.polygons)
            print('DBG mats', nm, [(m.name, tuple(round(c, 3) for c in m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value[:3])) for m in o.data.materials], dict(cnt))
    # Key: from over the camera's shoulder, high. Fill: half as strong from the camera's other side, lower.
    lamps = []
    for nm, energy in (('key', 3.8), ('fill', 1.3)):
        l = bpy.data.lights.new(nm, 'SUN'); l.energy = energy; l.angle = 0.35; l.color = (1.0, 1.0, 1.0)
        lo_ = bpy.data.objects.new(nm, l); COLLECTION.objects.link(lo_); lamps.append(lo_)
    def aim_lamps(at, look):
        view = Vector(look) - Vector(at); flat = Vector((view.x, view.y, 0)).normalized() if Vector((view.x, view.y)).length > 1e-3 else Vector((0, 1, 0))
        side = flat.cross(Vector((0, 0, 1))).normalized()
        up = view.normalized().z > 0.5   # looking up at the underside: light it from below
        for lamp, (turn, drop) in zip(lamps, ((0.45, -0.75), (-0.60, -0.35))):
            d = (flat + side * turn + Vector((0, 0, abs(drop) if up else drop))).normalized()
            lamp.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    cabin = bpy.data.lights.new('cabin', 'POINT'); cabin.energy = 45; co2 = bpy.data.objects.new('cabin', cabin); COLLECTION.objects.link(co2); co2.location = (0, carry_y(0.6), 1.45 * H)
    cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); COLLECTION.objects.link(co); scene.camera = co
    SHOTS = arg('--shots', 'front34,rear34,side,front,rear,above,flank,lightbar,bells,seat').split(',')
    def take(name, at, look, lens=40):
        if name not in SHOTS: return
        co.location = at; cam.lens = lens; cam.clip_start = 0.02
        co.rotation_euler = (Vector(look) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
        aim_lamps(at, look)
        scene.render.filepath = os.path.join(OUT, f'{CONFIG}-{name}.png'); bpy.ops.render.render(write_still=True)
    k = W; mid = (hi[1] + lo[1]) / 2; nose_z = 0.98 * H
    take('front34', (-4.6 * k, hi[1] + 3.8 * k, 1.7 * k), (0, mid + 0.6, 0.85), 40)
    take('rear34', (4.8 * k, lo[1] - 3.9 * k, 1.9 * k), (0, mid - 0.4, 0.85), 40)
    take('side', (-12.5 * k, mid, 1.0), (0, mid, 0.9), 62)
    take('front', (0, hi[1] + 9.0 * k, 1.0), (0, mid, 0.9), 50)
    take('rear', (0, lo[1] - 9.0 * k, 0.75), (0, mid, 0.85), 50)
    take('rearstand', (0.9, lo[1] - 6.0, 1.65), (0, lo[1] + 0.6, 0.62 * H), 40)
    take('rearlow', (0.7, lo[1] - 2.6, 0.20 * H), (0, lo[1] + 0.4, 0.50 * H), 40)
    take('pillar', (-2.0 * k, carry_y(3.4), 1.85 * H), (-0.82 * k, carry_y(1.15), 1.50 * H), 40)
    for nm, sx in (('jointL', -1), ('jointR', 1)):
        take(nm, (sx * 2.6 * k, carry_y(0.9), 2.45 * H), (sx * 0.80 * k, carry_y(0.05), 1.62 * H), 32)
    fa = B['axles'][0][0]
    take('archfoot', (-2.3 * k, fa + 1.15, 0.50 * H), (-1.0 * k, fa + 0.50, 0.55 * H), 45)
    ra = B['axles'][-1][0]
    take('archfootR', (-2.3 * k, ra - 1.15, 0.50 * H), (-1.0 * k, ra - 0.50, 0.55 * H), 45)
    if 'under' in SHOTS:
        ground.hide_render = True
        take('under', (-1.2, mid - 0.6, -4.2), (0, mid, 0.4), 32)
        ground.hide_render = False
    take('above', (-3.0, mid + 2.2, 8.5 * k), (0, mid, 0.9), 40)
    take('flank', (-5.2 * k, carry_y(-0.6), 0.95 * H), (0, carry_y(0.2), 0.80 * H), 38)
    take('lightbar', (-1.25 * k, hi[1] + 1.5, 1.20 * H), (-0.15, hi[1] - 0.15, 0.78 * H), 34)
    take('frontclose', (0, hi[1] + 3.2 * k, 1.75 * H), (0, mid + 0.8, 1.30 * H), 45)
    take('bells', (0.9, lo[1] - 1.5, 0.30 * H), (0, lo[1] + 0.2, 0.52 * H), 40)
    take('seat', (-0.42 * k, carry_y(0.36), 1.40 * H), (-0.22 * k, carry_y(4.0), 1.10 * H), 17)
    take('seatback', (0.30 * k, carry_y(1.1), 1.30 * H), (0.0, carry_y(-1.5), 1.05 * H), 20)
print('CYBER done')
