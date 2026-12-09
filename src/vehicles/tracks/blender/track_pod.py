# The track pod every tracked Cyber truck in Mira wears (#450, #451). The owner chose an industrial truss on
# 8 December 2026 and asked for a machine whose every part has a job and a joint, on a clean Kevlar-reinforced
# rubber belt with no spikes. This script builds all of it from its own numbers; it reads no mesh file except,
# for preview renders only, our own vehicle files.
#
#   blender -b --python src/vehicles/tracks/blender/track_pod.py -- --out <dir> [--install] [--render [--preview-lugs] [--views 1,2,...] [--samples N]]
#
# It writes <dir>/track-pod.glb (what the game loads; --install copies it to public/models/vehicles/
# cyber-wheel-track.glb) and <dir>/track-pod-preview.glb (the same with the tread's lugs stood on the belt as
# geometry, for whole truck renders by track_stance.py). It refuses to write either if the audit fails.
#
# How the machine works. The truck's hub drives the sprocket. The carrier hangs from the hub on two bearing
# housings and must not turn with it, so an anti-rotation link ties it to the truck. The carrier carries the
# trailing idler on its own axle, the leading idler on a swing arm that a coilover pushes forward to keep the belt
# tight, and two tandem bogies, each a rocker on a pin in a clevis under the carrier's lower chord.
#
#   Track_Belt          the belt (CyberTrack). Smooth outside: the game's `track` shader draws the tread as relief
#                       that scrolls with the belt, so u runs across the outer face 0..1 and v in metres along the
#                       loop, one seam. Guide horns stand on the inner face down the middle.
#   Track_Sprocket      an empty at the hub, the drive sprocket's centre; Track_SprocketMesh under it turns about X.
#   Track_Carrier       the two forged side plates, cross tubes, clevises, swing arms, bearing housings (CyberAlloy).
#   Track_Metal         idlers, bogie wheels, axles, pins, rockers, the coilover (CyberRotor; tyre bands CyberTyre).
#   Track_Struts        the anti-rotation link and its bracket, which tie the pod to the truck (CyberAccent).
# Frame: drawn for the truck's right side, +X outboard, +Y forward, +Z up, the hub at the origin.
import bpy, bmesh, math, os, sys, shutil
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default=None): return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default
OUT = arg('--out', '/tmp/mira-track-pod'); RENDER = '--render' in argv; INSTALL = '--install' in argv
REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', '..'))
os.makedirs(OUT, exist_ok=True)
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)
SCENE = bpy.context.scene.collection
TAU = math.tau

# ---- the layout, metres ---------------------------------------------------------------------------------------
# The envelope the stance and fender work hold us to: 0.758 ahead of the hub, 0.644 behind, 0.459 down to the
# belt's lowest point, belt 0.38 wide, whole pod within 0.45 across.
HALF_W = 0.19                      # half the belt's width
BELT_T = 0.030                     # the belt's thickness
SPROCKET_R = 0.150                 # hub to the belt's inner face on the sprocket
LEAD = (0.603, -0.245, 0.125)      # leading idler (y, z, tyre radius): forward and high, so the nose climbs
TRAIL = (-0.499, -0.300, 0.115)    # trailing idler
BOGIE_R = 0.075
BOGIE_Z = -0.459 + BELT_T + BOGIE_R
TANDEMS = [(-0.18, 0.12), (0.24, 0.12)]   # rocker pivot y and half the rocker's span
PIVOT_Z = -0.300                   # rocker pins
CHORD_TUBE_Z = -0.238              # the cross tubes the clevises hang from
BOGIES = [(py + s * h, BOGIE_Z, BOGIE_R) for py, h in TANDEMS for s in (-1, 1)]

PLATE_X = (0.148, 0.164)           # each side plate, |x| from and to
WHEEL_X = (0.040, 0.140)           # each wheel of a pair, |x| from and to; the guide horns run between the pair
HORN_HALF = 0.016                  # the guide horns' half width at the base
ARM_X = (0.166, 0.180)             # the leading idler's swing arms, outside the plates
ARM_PIVOT = (0.322, -0.192)        # where the swing arms pivot on the plates
SPRING_TOP = (0.188, -0.100)       # the coilover's upper eye, on a cross tube between the plates
SPRING_LOW = (0.468, -0.206)       # its lower eye, on the swing arms' yoke
SPROCKET_TEETH = 10
SEG = 24                           # segments round every wheel

# ---- materials ------------------------------------------------------------------------------------------------
def material(name, colour, rough, metal):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*colour, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    return m
MAT = {
    'CyberTrack': material('CyberTrack', (0.012, 0.012, 0.013), 0.62, 0.0),
    'CyberAlloy': material('CyberAlloy', (0.08, 0.083, 0.09), 0.40, 0.9),
    'CyberRotor': material('CyberRotor', (0.34, 0.35, 0.37), 0.32, 1.0),
    'CyberAccent': material('CyberAccent', (0.16, 0.10, 0.05), 0.38, 0.9),
    'CyberTyre': material('CyberTyre', (0.025, 0.025, 0.026), 0.85, 0.0),
}

# ---- builders: each adds one closed solid to a bmesh ----------------------------------------------------------
class Part:
    """One exported object: a bmesh and the materials its faces use."""
    def __init__(self, name, mats):
        self.name, self.mats, self.bm = name, mats, bmesh.new()
        self.ledger, self.last = [], 0
    def mi(self, mat): return self.mats.index(mat)
    def tris(self): return sum(len(f.verts) - 2 for f in self.bm.faces)
    def mark(self, label):
        """Record what the geometry since the last mark cost, for the budget report."""
        t = self.tris(); self.ledger.append((label, t - self.last)); self.last = t

def lathe(p, profile, y, z, seg=SEG, phase=0.0, closed=False, mats=None):
    """Turn a profile of (r, x) points about an axle along X through (y, z). A point at r = 0 is the axle itself, so
    a profile that starts and ends there is a closed solid; a ring that does not touch the axle needs closed=True.
    mats[k], if given, is the material of the band from point k to k + 1."""
    bm = p.bm; rings = []
    for r, x in profile:
        if r <= 1e-9: rings.append([bm.verts.new((x, y, z))])
        else: rings.append([bm.verts.new((x, y + r * math.cos(phase + k / seg * TAU), z + r * math.sin(phase + k / seg * TAU))) for k in range(seg)])
    pairs = list(range(len(rings) - 1)) + ([len(rings) - 1] if closed else [])
    for k in pairs:
        a, b = rings[k], rings[(k + 1) % len(rings)]
        for s in range(seg):
            if len(a) == 1 and len(b) == 1: continue
            if len(a) == 1: f = bm.faces.new((a[0], b[(s + 1) % seg], b[s]))
            elif len(b) == 1: f = bm.faces.new((a[s], a[(s + 1) % seg], b[0]))
            else: f = bm.faces.new((a[s], a[(s + 1) % seg], b[(s + 1) % seg], b[s]))
            f.material_index = p.mi(mats[k]) if mats else 0
    return rings

def frame_to(a, b):
    """A matrix whose local Z runs from a to b (3D), origin at a."""
    a, b = Vector(a), Vector(b); d = b - a
    return Matrix.Translation(a) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4(), d.length

def tube(p, a, b, radius, seg=10, mat=None, r2=None):
    """A closed round bar from a to b (3D points), optionally tapering to r2."""
    m, length = frame_to(a, b)
    made = bmesh.ops.create_cone(p.bm, cap_ends=True, cap_tris=False, segments=seg, radius1=radius, radius2=radius if r2 is None else r2,
        depth=length, matrix=m @ Matrix.Translation((0, 0, length / 2)))
    for f in {f for v in made['verts'] for f in v.link_faces}: f.material_index = p.mi(mat) if mat else 0

def across(p, y, z, x0, x1, radius, seg=12, mat=None):
    """A closed bar along X at (y, z), from x0 to x1."""
    tube(p, (x0, y, z), (x1, y, z), radius, seg, mat)

def offset_loop(pts, d):
    """Move each point of a counter-clockwise loop outward by d (inward if d < 0), along its corner's mitre."""
    out = []; n = len(pts)
    for i in range(n):
        a, b, c = Vector(pts[i - 1]), Vector(pts[i]), Vector(pts[(i + 1) % n])
        e1 = (b - a).normalized(); e2 = (c - b).normalized()
        n1 = Vector((e1.y, -e1.x)); n2 = Vector((e2.y, -e2.x))
        m = (n1 + n2); m = m.normalized() if m.length > 1e-6 else n1
        out.append(tuple(b + m * (d / max(0.35, m.dot(n1)))))
    return out

def ccw(pts):
    area = sum(pts[i - 1][0] * pts[i][1] - pts[i][0] * pts[i - 1][1] for i in range(len(pts)))
    return pts if area > 0 else list(reversed(pts))

def rounded(pts, r, steps=1):
    """Fillet each corner of a loop with `steps` extra points (1 = a chamfer, 2 or more = a round)."""
    out = []; n = len(pts)
    for i in range(n):
        a, b, c = Vector(pts[i - 1]), Vector(pts[i]), Vector(pts[(i + 1) % n])
        d1, d2 = (a - b), (c - b); rr = min(r, d1.length * 0.45, d2.length * 0.45)
        p0, p1 = b + d1.normalized() * rr, b + d2.normalized() * rr
        for k in range(steps + 1):
            t = k / steps; q = (p0 * (1 - t) + b * t) * (1 - t) + (b * (1 - t) + p1 * t) * t
            out.append((q.x, q.y))
    return out

def circle(cy, cz, r, n, phase=0.0):
    return [(cy + r * math.cos(phase + k / n * TAU), cz + r * math.sin(phase + k / n * TAU)) for k in range(n)]

def plate(p, outline, holes, x0, x1, chamfer=0.003, mat=None):
    """A forged plate in the side plane, outline and through-holes given as (y, z) loops, from x0 to x1 across, its
    edges and the holes' edges chamfered. Built as four loops per edge: the two faces, inset by the chamfer, and the
    full outline a chamfer in from each face."""
    bm = p.bm; mi = p.mi(mat) if mat else 0
    loops = [(ccw(outline), 1)] + [(list(reversed(ccw(h))), -1) for h in holes]   # holes run clockwise
    caps = {x0: [], x1: []}
    for pts, _ in loops:
        if chamfer > 0:
            inset = offset_loop(pts, -chamfer)
            xs = [(x0, inset), (x0 + chamfer, pts), (x1 - chamfer, pts), (x1, inset)]
        else: xs = [(x0, pts), (x1, pts)]
        rings = [[bm.verts.new((x, y, z)) for y, z in ring] for x, ring in xs]
        n = len(pts)
        for k in range(len(xs) - 1):
            for i in range(n):
                f = bm.faces.new((rings[k][i], rings[k][(i + 1) % n], rings[k + 1][(i + 1) % n], rings[k + 1][i])); f.material_index = mi
        caps[x0].append(rings[0]); caps[x1].append(rings[-1])
    for x, rings in caps.items():
        edges = []
        for ring in rings: edges += [bm.edges.get((ring[i], ring[(i + 1) % len(ring)])) for i in range(len(ring))]
        made = bmesh.ops.triangle_fill(bm, use_beauty=True, use_dissolve=False, edges=edges, normal=Vector((1, 0, 0)))
        for f in made['geom']:
            if isinstance(f, bmesh.types.BMFace): f.material_index = mi

def hexbolt(p, y, z, x, out, r=0.0075, h=0.005, mat=None):
    """A low six-sided bolt head standing `h` proud of the face at x, toward `out` (+1 or -1); its foot sits 1 mm in."""
    lathe(p, [(0, x - out * 0.001), (r, x - out * 0.001), (r, x + out * h), (0, x + out * h)], y, z, seg=6, phase=math.pi / 6,
        mats=[mat] * 3 if mat else None)

def bolt_circle(p, y, z, x, out, radius, count, phase=0.0, r=0.0075, mat=None):
    for k in range(count):
        a = phase + k / count * TAU; hexbolt(p, y + radius * math.cos(a), z + radius * math.sin(a), x, out, r, mat=mat)

def capsule(a, b, ra, rb, n=8):
    """The outline of a forged link round two bosses at a and b (each (y, z)): arcs at each end, straight flanks."""
    a, b = Vector(a), Vector(b); d = (b - a).normalized(); ang = math.atan2(d.y, d.x)
    pts = [(b.x + rb * math.cos(ang - math.pi / 2 + k / n * math.pi), b.y + rb * math.sin(ang - math.pi / 2 + k / n * math.pi)) for k in range(n + 1)]
    pts += [(a.x + ra * math.cos(ang + math.pi / 2 + k / n * math.pi), a.y + ra * math.sin(ang + math.pi / 2 + k / n * math.pi)) for k in range(n + 1)]
    return pts

def wheel(p, y, z, R, side, kind):
    """One road wheel of a pair. side = +1 outboard, -1 inboard. The outboard wheel of a pair is the one a player
    sees, so it is turned in full on 24 segments: a rubber tyre band (CyberTyre) on a steel rim with a proud flange,
    a dished web, a recessed hub with a bolt circle and a bearing cap. The inboard wheel, behind it, is a plain
    chamfered disc on fewer segments. kind is 'idler' or 'bogie'."""
    xo, xi = side * WHEEL_X[1], side * WHEEL_X[0]          # the show face and the face toward the guide horns
    w = abs(xo - xi); d = lambda t: xo - side * t           # a depth in from the show face
    S, T = 'CyberRotor', 'CyberTyre'
    cap = 0.24 * R
    if side < 0:
        lathe(p, [(0, d(0)), (0.76 * R, d(0)), (R, d(0.006)), (R, d(w)), (0, d(w))], y, z, seg=10, mats=[S, T, T, S])
        return
    if kind == 'idler':
        prof = [(0, d(-0.004)), (cap, d(-0.004)), (cap, d(0.016)), (0.66 * R, d(0.006)),     # bearing cap, recess, dished web
                (0.76 * R, d(-0.002)), (R, d(0.010)), (R, d(w - 0.008)), (0, d(w))]          # rim flange, then the tyre's face
        lathe(p, prof, y, z, mats=[S, S, S, S, T, T, S])
        bolt_circle(p, y, z, d(0.0135), side, 0.40 * R, 3, 0.5, r=0.0065)
    else:
        prof = [(0, d(-0.003)), (cap, d(-0.003)), (cap * 1.15, d(0.012)), (0.74 * R, d(-0.001)),
                (R, d(0.011)), (R, d(w)), (0, d(w))]
        lathe(p, prof, y, z, seg=20, mats=[S, S, S, T, T, S])

# ---- the belt ---------------------------------------------------------------------------------------------------
def hull(points):
    pts = sorted(set(points))
    def half(seq):
        out = []
        for p in seq:
            while len(out) >= 2 and (out[-1][0] - out[-2][0]) * (p[1] - out[-2][1]) - (out[-1][1] - out[-2][1]) * (p[0] - out[-2][0]) <= 0: out.pop()
            out.append(p)
        return out
    lower, upper = half(pts), half(list(reversed(pts)))
    return lower[:-1] + upper[:-1]

dense = []
for y, z, r in [(0.0, 0.0, SPROCKET_R), LEAD, TRAIL] + BOGIES:
    dense += circle(y, z, r, 96)
dense = hull(dense)                                   # counter-clockwise in (y, z)
# Keep a station wherever the loop has turned 13 degrees or run 0.2 m since the last, so the arcs are round and the
# straights cheap.
# The nose, the tail and the lowest point always get a station, so the envelope is exact.
must = {max(range(len(dense)), key=lambda i: dense[i][0]), min(range(len(dense)), key=lambda i: dense[i][0])}
loop = [dense[0]]; turned = 0.0
for i in range(1, len(dense)):
    if i in must: loop.append(dense[i]); turned = 0.0; continue
    a, b, c = Vector(dense[i - 1]), Vector(dense[i]), Vector(dense[(i + 1) % len(dense)])
    turned += abs((c - b).angle(b - a, 0.0)) if (c - b).length > 1e-9 and (b - a).length > 1e-9 else 0.0
    if turned >= math.radians(11) or (b - Vector(loop[-1])).length >= 0.45: loop.append(dense[i]); turned = 0.0
N = len(loop)
def outward(i):
    a, b = loop[i - 1], loop[(i + 1) % N]; dy, dz = b[0] - a[0], b[1] - a[1]; n = math.hypot(dy, dz) or 1
    return (dz / n, -dy / n)
run = [0.0]
for i in range(N): run.append(run[-1] + math.hypot(loop[(i + 1) % N][0] - loop[i][0], loop[(i + 1) % N][1] - loop[i][1]))
PERIMETER = run[-1]

belt = Part('Track_Belt', ['CyberTrack'])
bm = belt.bm; uv = bm.loops.layers.uv.new('UVMap')
# The section, going round: inner face edge, the outer face's rolled shoulder, the flat outer face, and back. Each
# point is (share of the half width, u, share of the thickness).
SECTION = [(-1.0, 0.0, 0.0), (-1.0, 0.0, 0.62), (-0.95, 0.025, 1.0), (0.95, 0.975, 1.0), (1.0, 1.0, 0.62), (1.0, 1.0, 0.0)]
rows = []
for i, (y, z) in enumerate(loop):
    ny, nz = outward(i)
    rows.append([bm.verts.new((sx * HALF_W, y + ny * BELT_T * t, z + nz * BELT_T * t)) for sx, _, t in SECTION])
M = len(SECTION)
for i in range(N):
    r0, r1 = rows[i], rows[(i + 1) % N]; v0, v1 = run[i], run[i + 1]
    for k in range(M):
        k1 = (k + 1) % M
        f = bm.faces.new((r0[k], r1[k], r1[k1], r0[k1]))
        if k < M - 1: us = (SECTION[k][1], SECTION[k1][1])
        else: us = (1.0, 0.0)                                   # the inner face
        for l, (u, v) in zip(f.loops, ((us[0], v0), (us[0], v1), (us[1], v1), (us[1], v0))): l[uv].uv = (u, v)
# Guide horns: moulded wedges down the inner face's middle, one per sprocket pitch; the bogies and idlers run in
# pairs either side of them, and the sprocket's drive bars push on them.
PITCH = TAU * SPROCKET_R / SPROCKET_TEETH
HORNS = round(PERIMETER / PITCH)
def at_run(s):
    s %= PERIMETER; i = max(k for k in range(N) if run[k] <= s); t = (s - run[i]) / (run[i + 1] - run[i])
    a, b = Vector(loop[i]), Vector(loop[(i + 1) % N]); return a.lerp(b, t), (b - a).normalized()
horn_at = []
for n in range(HORNS):
    c, fwd = at_run((n + 0.5) * PERIMETER / HORNS); nrm = Vector((fwd.y, -fwd.x))     # nrm points out of the loop
    horn_at.append(c)
    # A wedge: a footprint 32 by 48 mm moulded into the belt, rising to a ridge across the belt 34 mm tall.
    def pt(x, along, h): q = c + fwd * along - nrm * h; return bm.verts.new((x, q.x, q.y))
    vs = [pt(-HORN_HALF, -0.024, -0.004), pt(HORN_HALF, -0.024, -0.004), pt(HORN_HALF, 0.024, -0.004), pt(-HORN_HALF, 0.024, -0.004),
          pt(-0.007, 0.0, 0.034), pt(0.007, 0.0, 0.034)]
    for face in ((0, 1, 2, 3), (0, 4, 5, 1), (2, 5, 4, 3), (1, 5, 2), (3, 4, 0)):
        f = bm.faces.new([vs[j] for j in face])
        for l in f.loops: l[uv].uv = (0.5, (n + 0.5) * PERIMETER / HORNS)
belt.mark('belt loop and guide horns')

# ---- the drive sprocket -----------------------------------------------------------------------------------------
# A drum on the hub, closed at both ends: the truck's hub flange inboard, a bolted hub cap outboard. Two machined
# tooth rings in the middle straddle the guide horns, joined at each tooth gap by a drive bar that pushes a horn.
spr = Part('Track_SprocketMesh', ['CyberRotor'])
ROOT, TIP = 0.112, 0.147
lathe(spr, [(0, -0.190), (0.084, -0.180), (0.045, -0.172),                         # hub flange to the truck
            (0.045, 0.170), (0.056, 0.172), (0.056, 0.184),                                          # drum, outer flange
            (0.030, 0.190), (0.020, 0.199), (0, 0.199)], 0, 0, seg=16)                              # domed cap
spr.mark('drum, hub flange and hub cap')
bolt_circle(spr, 0, 0, 0.184, 1, 0.043, 5, r=0.0058)
spr.mark('hub cap bolt circle')
# Horns sit between drive bars; turn the sprocket so a bar gap faces each nearby horn at rest.
top_horn = min(horn_at, key=lambda c: abs(math.atan2(c.y, c.x) - math.pi / 2))
PHASE = math.atan2(top_horn.y, top_horn.x)
tooth = []
for k in range(SPROCKET_TEETH):
    a = PHASE + (k + 0.5) / SPROCKET_TEETH * TAU; h = TAU / SPROCKET_TEETH
    for t, r in ((-0.34, ROOT), (-0.17, TIP), (0.17, TIP), (0.34, ROOT)): tooth.append((ROOT if r == ROOT else r, a + t * h))
ring = [(r * math.cos(a), r * math.sin(a)) for r, a in tooth]
# Both rings are hidden behind the belt and the side plates, so their teeth are tapered in outline only.
plate(spr, ring, [], 0.020, 0.048, chamfer=0)
plate(spr, ring, [], -0.048, -0.020, chamfer=0)
spr.mark('two tooth rings')
for k in range(SPROCKET_TEETH):
    a = PHASE + k / SPROCKET_TEETH * TAU
    across(spr, 0.124 * math.cos(a), 0.124 * math.sin(a), -0.044, 0.044, 0.0085, seg=3)
spr.mark('drive bars')

# ---- the carrier: two forged A-frame side plates and what ties them together ----------------------------------
car = Part('Track_Carrier', ['CyberAlloy'])
TY, TZ = TRAIL[0], TRAIL[1]
outline = rounded([(TY - 0.045, TZ + 0.005), (TY - 0.005, TZ - 0.045), (TY + 0.06, TZ - 0.035),
    (-0.18, CHORD_TUBE_Z - 0.032), (0.24, CHORD_TUBE_Z - 0.030), (ARM_PIVOT[0] + 0.030, ARM_PIVOT[1] - 0.034),
    (ARM_PIVOT[0] + 0.046, ARM_PIVOT[1] + 0.012), (ARM_PIVOT[0] + 0.005, ARM_PIVOT[1] + 0.058),
    (0.080, 0.058), (0.030, 0.096), (-0.030, 0.096), (-0.085, 0.052), (TY + 0.03, TZ + 0.060)], 0.03, 1)
# Lightening pockets cut through the plate between the truss's members: a rear and a front triangle, a small one
# under the hub. The hub's own bore takes the bearing housing.
holes = [rounded([(-0.105, -0.075), (-0.395, -0.240), (-0.140, -0.225)], 0.022, 1),
         rounded([(0.090, -0.050), (0.150, -0.118), (0.105, -0.196), (-0.075, -0.205), (-0.085, -0.120)], 0.02, 1),
         rounded([(0.205, -0.140), (0.285, -0.170), (0.225, -0.200), (0.140, -0.205)], 0.012, 1)]
# The outer plate is the face of the pod: through-pockets with chamfered edges, bosses round each pin, a bolted
# bearing housing. The inner plate, behind the running gear, is the same forging without the finish.
plate(car, outline, holes, PLATE_X[0], PLATE_X[1], chamfer=0.005)    # its hub bore lies under the housing
car.mark('outer side plate')
plate(car, outline, [], -PLATE_X[1], -PLATE_X[0], chamfer=0)       # its hub bore lies under the housing
car.mark('inner side plate')
for s in (1, -1):
    # Bearing housing in the hub bore: a flanged ring round the sprocket's drum.
    xa, xb = s * (PLATE_X[0] - 0.008), s * (PLATE_X[1] + 0.006)
    if s > 0: lathe(car, [(0.047, xa), (0.066, xa), (0.066, xb - 0.004), (0.084, xb - 0.004), (0.084, xb), (0.047, xb)], 0, 0, seg=14, closed=True)
    else: lathe(car, [(0.047, xa), (0.080, xa), (0.080, xb), (0.047, xb)], 0, 0, seg=6, closed=True)
bolt_circle(car, 0, 0, PLATE_X[1] + 0.006, 1, 0.0715, 5, 0.26, r=0.0055)
car.mark('bearing housings and their bolts')
for (by, bz, br) in ((TY, TZ, 0.032), (ARM_PIVOT[0], ARM_PIVOT[1], 0.028)):
    xo = PLATE_X[1] + 0.005                                  # a boss round each pin and tube on the outer face
    lathe(car, [(0, PLATE_X[1] - 0.002), (br, PLATE_X[1] - 0.002), (br - 0.0025, xo), (0, xo)], by, bz, seg=12)
car.mark('bosses on the outer plate')
# Cross tubes tying the plates together, at the lower chord (one over each bogie) and at the coilover's top.
for py, _ in TANDEMS: across(car, py, CHORD_TUBE_Z, -PLATE_X[0] - 0.001, PLATE_X[0] + 0.001, 0.016, seg=6)
across(car, SPRING_TOP[0], SPRING_TOP[1], -PLATE_X[0] - 0.001, PLATE_X[0] + 0.001, 0.015, seg=6)
car.mark('cross tubes')
# A clevis under each bogie's tube, and one on the coilover's top tube: two ears with the pin's bore between.
def clevis(p, top, pin, gap, thick=0.010, wide=0.022, chamfer=0.002, n=3):
    out = capsule(top, pin, wide * 0.9, wide * 0.75, n)
    for s in (1, -1):                                         # only the outboard ear is seen, so only it is chamfered
        x0, x1 = sorted((s * gap, s * (gap + thick))); plate(p, out, [], x0, x1, chamfer=chamfer if s > 0 else 0)
for py, _ in TANDEMS: clevis(car, (py, CHORD_TUBE_Z), (py, PIVOT_Z), 0.015)
spring_dir = (Vector(SPRING_LOW) - Vector(SPRING_TOP)).normalized()
clevis(car, SPRING_TOP, tuple(Vector(SPRING_TOP) + spring_dir * 0.030), 0.012, 0.008, 0.018, 0, 2)
car.mark('clevises')
# The leading idler's swing arms, outside the plates, and the yoke between them that the coilover pushes.
LY, LZ = LEAD[0], LEAD[1]
arm = capsule(ARM_PIVOT, (LY, LZ), 0.030, 0.028, 5)
plate(car, arm, [], ARM_X[0], ARM_X[1], chamfer=0.004)
plate(car, arm, [], -ARM_X[1], -ARM_X[0], chamfer=0)
lathe(car, [(0, ARM_X[1] - 0.002), (0.022, ARM_X[1] - 0.002), (0.022, ARM_X[1] + 0.007), (0, ARM_X[1] + 0.007)], LY, LZ, seg=12)
yoke = tuple(Vector(SPRING_LOW) + spring_dir * 0.030)
across(car, yoke[0], yoke[1], -ARM_X[0] - 0.001, ARM_X[0] + 0.001, 0.014, seg=8)
clevis(car, yoke, SPRING_LOW, 0.012, 0.008, 0.018, 0, 2)
car.mark('swing arms, yoke and axle cap')

# ---- running gear: idlers, bogies, pins, the coilover ---------------------------------------------------------
met = Part('Track_Metal', ['CyberRotor', 'CyberTyre'])
for (y, z, r), rich in ((LEAD, True), (TRAIL, True)):
    for s in (1, -1): wheel(met, y, z, r, s, 'idler')
met.mark('idlers')
across(met, TY, TZ, -PLATE_X[1] - 0.006, PLATE_X[1] + 0.008, 0.018, 8)                  # trailing axle
across(met, LY, LZ, -ARM_X[1] - 0.004, ARM_X[1] + 0.004, 0.016, 8)                       # leading axle
for s in (1, -1):                                                                         # the arms' pivot pins
    lathe(met, [(0, s * (PLATE_X[0] - 0.002)), (0.019, s * (PLATE_X[0] - 0.002)), (0.019, s * (ARM_X[1] + 0.008)), (0, s * (ARM_X[1] + 0.008))],
          ARM_PIVOT[0], ARM_PIVOT[1], seg=6, phase=math.pi / 6)
met.mark('idler axles and arm pivot pins')
# Bogies: a forged rocker beam in each clevis on a pin with a bushing collar each side, a wheel pair on a stub
# axle at each end.
for py, h in TANDEMS:
    a, b = (py - h, BOGIE_Z), (py + h, BOGIE_Z)
    rock = rounded([(a[0] - 0.024, a[1] + 0.002), (a[0] - 0.004, a[1] - 0.022), (py, PIVOT_Z - 0.026),
                    (b[0] + 0.004, b[1] - 0.022), (b[0] + 0.024, b[1] + 0.002), (b[0] - 0.004, b[1] + 0.022),
                    (py + 0.024, PIVOT_Z + 0.022), (py - 0.024, PIVOT_Z + 0.022), (a[0] + 0.004, a[1] + 0.022)], 0.012, 1)
    plate(met, rock, [], -0.010, 0.010, chamfer=0.0025)
    for s in (1, -1):
        lathe(met, [(0.0085, s * 0.0105), (0.018, s * 0.0105), (0.018, s * 0.0145), (0.0085, s * 0.0145)], py, PIVOT_Z, seg=6, closed=True)    # bushing collar
    lathe(met, [(0, -0.030), (0.010, -0.030), (0.010, -0.025), (0.008, -0.025), (0.008, 0.025), (0.014, 0.025), (0.014, 0.031), (0, 0.031)],
          py, PIVOT_Z, seg=6, phase=math.pi / 6)                                         # the pin: its head outboard, a nut inboard
    met.mark('bogie rocker, pin and collars')
    for y in (a[0], b[0]):
        across(met, y, BOGIE_Z, -WHEEL_X[0] - 0.002, WHEEL_X[0] + 0.002, 0.014, 6)   # stub axle between the pair
        for s in (1, -1): wheel(met, y, BOGIE_Z, BOGIE_R, s, 'bogie')
    met.mark('bogie wheels and stub axles')
# The coilover: a damper body and rod with a rod-end eye at each end, inside a wound spring between two seats.
def eye(p, centre, r_out=0.013, r_in=0.006, half=0.011):
    lathe(p, [(r_in, -half), (r_out, -half), (r_out, half), (r_in, half)], centre[0], centre[1], seg=6, phase=math.pi / 6, closed=True)
    across(p, centre[0], centre[1], -half - 0.0035, half + 0.0035, r_in + 0.0004, 4)     # its pin
def coilover(p, top, low):
    top, low = Vector(top), Vector(low); d = (low - top).normalized(); L = (low - top).length
    P = lambda t: (0.0, *(top + d * t))
    eye(p, top); eye(p, low)
    tube(p, P(0.010), P(0.17 * L + 0.11), 0.016, 8)         # damper body, from the top eye
    tube(p, P(0.17 * L + 0.11), P(L - 0.010), 0.0065, 6)     # bright rod, to the low eye
    s0, s1 = 0.045, L - 0.040
    for t in (s0, s1): tube(p, P(t - 0.003), P(t + 0.003), 0.030, 6)     # spring seats
    # The spring, wound as a real helix of square section wire.
    m, _ = frame_to(P(0), P(1))
    turns, steps, rc, rw = 4.5, 7, 0.0235, 0.0048
    count = int(turns * steps)
    rings = []
    for k in range(count + 1):
        t = k / count; a = t * turns * TAU; c = Vector((rc * math.cos(a), rc * math.sin(a), s0 + 0.006 + t * (s1 - s0 - 0.012)))
        radial = Vector((math.cos(a), math.sin(a), 0)); axial = Vector((0, 0, 1))
        # A three-sided wire, smooth shaded, reads round at this size for half the cost of four sides.
        rings.append([p.bm.verts.new(m @ (c + radial * (rw * math.cos(q)) + axial * (rw * math.sin(q)))) for q in (0.0, TAU / 3, 2 * TAU / 3)])
    for k in range(count):
        for j in range(3): p.bm.faces.new((rings[k][j], rings[k][(j + 1) % 3], rings[k + 1][(j + 1) % 3], rings[k + 1][j]))
    p.bm.faces.new(list(reversed(rings[0]))); p.bm.faces.new(rings[-1])
coilover(met, SPRING_TOP, SPRING_LOW)
met.mark('coilover')

# ---- the anti-rotation link -------------------------------------------------------------------------------------
# From a clevis bracket on the inboard plate's rear leg to the truck, so the carrier cannot turn with the hub.
st = Part('Track_Struts', ['CyberAccent'])
ANCHOR = (-0.170, -0.035)
bracket = rounded([(ANCHOR[0] - 0.035, ANCHOR[1] - 0.030), (ANCHOR[0] + 0.035, ANCHOR[1] - 0.030), (ANCHOR[0] + 0.022, ANCHOR[1] + 0.028), (ANCHOR[0] - 0.022, ANCHOR[1] + 0.028)], 0.01, 1)
plate(st, bracket, [], -PLATE_X[1] - 0.012, -PLATE_X[1] + 0.001, chamfer=0)
a3 = Vector((-PLATE_X[1] - 0.012, ANCHOR[0], ANCHOR[1])); b3 = Vector((-0.222, ANCHOR[0] + 0.045, ANCHOR[1] + 0.040))
tube(st, a3, a3.lerp(b3, 0.55), 0.011, 6)                    # damper body
tube(st, a3.lerp(b3, 0.5), b3, 0.0055, 6)                    # rod
# Rod-end eye at the truck end: a ring whose bore takes the truck's pin, laid across the link.
e = Matrix.Translation(b3) @ Matrix.Rotation(math.pi / 2, 4, 'Y')
ring_v = []
for k in range(6):
    a = k / 6 * TAU
    ring_v.append([st.bm.verts.new(e @ Vector((r * math.cos(a), r * math.sin(a), h))) for r, h in ((0.006, -0.008), (0.013, -0.008), (0.013, 0.008), (0.006, 0.008))])
for k in range(6):
    for j in range(4): st.bm.faces.new((ring_v[k][j], ring_v[k][(j + 1) % 4], ring_v[(k + 1) % 6][(j + 1) % 4], ring_v[(k + 1) % 6][j]))
st.mark('anti-rotation link')

# ---- finish, audit, export ------------------------------------------------------------------------------------
def finish(p, smooth_angle=32):
    bm = p.bm
    if p.tris() > p.last: p.mark('rest')
    for label, t in p.ledger: print(f'TRACKPOD   {p.name}: {label} {t}')
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    open_edges = sum(1 for e in bm.edges if len(e.link_faces) < 2)
    over_edges = sum(1 for e in bm.edges if len(e.link_faces) > 2)
    me = bpy.data.meshes.new(p.name); bm.to_mesh(me); bm.free()
    for m in p.mats: me.materials.append(MAT[m])
    for poly in me.polygons: poly.use_smooth = True
    me.set_sharp_from_angle(angle=math.radians(smooth_angle))
    o = bpy.data.objects.new(p.name, me); SCENE.objects.link(o)
    tris = sum(len(poly.vertices) - 2 for poly in me.polygons)
    print(f'TRACKPOD audit {p.name}: triangles {tris}, open edges {open_edges}, edges on more than two faces {over_edges}')
    return o, tris, open_edges + over_edges

root = bpy.data.objects.new('WheelRoot', None); SCENE.objects.link(root)
sprocket = bpy.data.objects.new('Track_Sprocket', None); SCENE.objects.link(sprocket); sprocket.parent = root
built = {p.name: finish(p, 40 if p.name == 'Track_Belt' else 32) for p in (belt, spr, car, met, st)}
for name, (o, _, _) in built.items(): o.parent = sprocket if name == 'Track_SprocketMesh' else root
PARTS = [o for o, _, _ in built.values()]
total = sum(t for _, t, _ in built.values()); faults = sum(f for _, _, f in built.values())

def extent(objs):
    lo, hi = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for o in objs:
        for v in o.data.vertices:
            w = o.matrix_world @ v.co
            for k in range(3): lo[k] = min(lo[k], w[k]); hi[k] = max(hi[k], w[k])
    return lo, hi
bpy.context.view_layer.update()
lo, hi = extent(PARTS); blo, bhi = extent([built['Track_Belt'][0]])
print(f'TRACKPOD triangles {total}; belt {PERIMETER:.3f} m round, {N} stations, {HORNS} guide horns')
print(f'TRACKPOD envelope: long {bhi.y - blo.y:.3f}, hub to nose {bhi.y:.3f}, hub to tail {-blo.y:.3f}, hub to belt bottom {-blo.z:.3f}, '
      f'belt wide {bhi.x - blo.x:.3f}, pod across {hi.x - lo.x:.3f} ({lo.x:.3f} to {hi.x:.3f}), pod top {hi.z:.3f}')
checks = [('length', bhi.y - blo.y, 1.402), ('nose', bhi.y, 0.758), ('tail', -blo.y, 0.644), ('bottom', -blo.z, 0.459), ('belt width', bhi.x - blo.x, 0.38)]
bad = [f'{n} {v:.3f} wants {want:.3f}' for n, v, want in checks if abs(v - want) > 0.01]
if hi.x - lo.x > 0.45: bad.append(f'pod across {hi.x - lo.x:.3f} over 0.45')
# The mounted Tracks truck is held to 35,000 triangles (tests/vehicles2/cyber-glb.test.ts): the body's 10,740 and
# four pods, so a pod may spend about 6,050.
if not 5000 <= total <= 6050: bad.append(f'triangles {total} outside 5000 to 6050')
if faults: bad.append(f'{faults} open or overshared edges')
if bad:
    print('TRACKPOD audit FAILED, nothing written: ' + '; '.join(bad)); sys.exit(1)
print('TRACKPOD audit passed')

def export(path, extra=()):
    bpy.ops.object.select_all(action='DESELECT')
    for o in PARTS + [root, sprocket] + list(extra): o.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_materials='EXPORT', export_image_format='NONE',
        export_texcoords=True, export_normals=True, export_apply=True, export_yup=True, export_cameras=False, export_lights=False,
        export_draco_mesh_compression_enable=False)
    print(f'TRACKPOD wrote {path}, {os.path.getsize(path)} bytes, images {len(bpy.data.images)}')
export(os.path.join(OUT, 'track-pod.glb'))
if INSTALL:
    dst = os.path.join(REPO, 'public', 'models', 'vehicles', 'cyber-wheel-track.glb'); shutil.copyfile(os.path.join(OUT, 'track-pod.glb'), dst)
    print(f'TRACKPOD installed {dst}')

# The tread for previews only: deep chevron lugs stood on the belt, which the game draws as scrolling relief instead.
lug = Part('preview-lugs', ['CyberTrack'])
for n in range(int(PERIMETER / 0.105)):
    c, fwd = at_run(n * 0.105); nrm = Vector((fwd.y, -fwd.x))
    for side in (-1, 1):
        def q(x, along, h): w = c + fwd * along + nrm * (BELT_T + h); return lug.bm.verts.new((x, w.x, w.y))
        x_in, x_out = side * 0.012, side * (HALF_W - 0.016); sw = 0.055             # each half of a chevron sweeps back
        vs = [q(x_in, 0.016 + sw * 0, -0.002), q(x_out, 0.016 - sw, -0.002), q(x_out, -0.016 - sw, -0.002), q(x_in, -0.016, -0.002),
              q(x_in, 0.012, 0.020), q(x_out, 0.012 - sw, 0.020), q(x_out, -0.012 - sw, 0.020), q(x_in, -0.012, 0.020)]
        for face in ((0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)): lug.bm.faces.new([vs[j] for j in face])
lugs, _, _ = finish(lug); lugs.parent = root
export(os.path.join(OUT, 'track-pod-preview.glb'), [lugs])
lugs.hide_render = '--preview-lugs' not in argv

if RENDER:
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'; scene.cycles.samples = int(arg('--samples', '96')); scene.cycles.use_denoising = True
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences; prefs.compute_device_type = 'METAL'; prefs.get_devices()
        for d in prefs.devices: d.use = True
        scene.cycles.device = 'GPU'
    except Exception as e: print('TRACKPOD rendering on the processor:', e)
    scene.render.resolution_x, scene.render.resolution_y = int(arg('--width', '1200')), int(arg('--height', '860'))
    scene.view_settings.view_transform = 'AgX'; scene.view_settings.look = 'AgX - Medium High Contrast'
    # A bright neutral studio: a grey world lighter overhead, a key from the camera's side, a soft fill, a rim.
    world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True; nt = world.node_tree
    bg = nt.nodes['Background']; grad = nt.nodes.new('ShaderNodeTexGradient'); ramp = nt.nodes.new('ShaderNodeValToRGB')
    coord = nt.nodes.new('ShaderNodeTexCoord'); sep = nt.nodes.new('ShaderNodeSeparateXYZ'); mapr = nt.nodes.new('ShaderNodeMapRange')
    nt.links.new(coord.outputs['Generated'], sep.inputs[0]); nt.links.new(sep.outputs['Z'], mapr.inputs['Value'])
    mapr.inputs['From Min'].default_value = -0.3; mapr.inputs['From Max'].default_value = 1.0
    nt.links.new(mapr.outputs['Result'], ramp.inputs['Fac'])
    ramp.color_ramp.elements[0].color = (0.30, 0.31, 0.33, 1); ramp.color_ramp.elements[1].color = (0.92, 0.93, 0.95, 1)
    nt.links.new(ramp.outputs['Color'], bg.inputs['Color']); bg.inputs['Strength'].default_value = 0.85
    fl = Part('floor', ['CyberTrack']); bmesh.ops.create_circle(fl.bm, cap_ends=True, radius=6, segments=48)
    floor, _, _ = finish(fl); floor.location = (0, 0, blo.z - 0.0005)
    floor.data.materials.clear(); floor.data.materials.append(material('floor', (0.42, 0.43, 0.45), 0.7, 0.0))
    lamps = []
    def lamp(name, energy, size):
        l = bpy.data.lights.new(name, 'AREA'); l.energy = energy; l.size = size
        o = bpy.data.objects.new(name, l); SCENE.objects.link(o); lamps.append(o); return o
    key, fill, rim = lamp('key', 320, 1.6), lamp('fill', 120, 3.0), lamp('rim', 160, 1.4)
    cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); SCENE.objects.link(co); scene.camera = co
    def aim(o, at, look): o.location = at; o.rotation_euler = (Vector(look) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
    def shoot(name, at, look, lens):
        at, look = Vector(at), Vector(look); cam.lens = lens; aim(co, at, look)
        view = (look - at).normalized(); side = view.cross(Vector((0, 0, 1))).normalized()
        aim(key, look - view * 2.2 - side * 1.4 + Vector((0, 0, 1.6)), look)    # from the camera's side, high
        aim(fill, look - view * 2.0 + side * 2.0 + Vector((0, 0, 0.3)), look)
        aim(rim, look + view * 2.0 + Vector((0, 0, 1.4)), look)
        scene.render.filepath = os.path.join(OUT, f'pod-{name}.png'); bpy.ops.render.render(write_still=True)
    C = (0, 0.05, -0.17)
    views = arg('--views', 'all')
    shots = [
        ('1-outer34', (2.3, 1.45, 0.75), C, 62),
        ('2-side-outer', (3.4, 0.057, -0.17), C, 88),
        ('3-inner34', (-2.2, 1.3, 0.55), C, 62),
        ('4-nose', (0.85, 1.75, 0.15), (0.04, 0.48, -0.19), 60),
        ('5-bogie', (0.75, 0.38, -0.33), (0.0, 0.23, -0.31), 58),
        ('6-sprocket', (0.70, 0.36, 0.22), (0.12, 0.0, 0.0), 62),
        ('7-belt-inner', (0.0, -0.05, -0.10), (0.0, 0.60, -0.36), 24),
        ('8-above', (0.45, 0.02, 1.9), (0, 0.06, -0.15), 40),
    ]
    for name, at, look, lens in shots:
        if views == 'all' or name.split('-')[0] in views.split(','):
            if name == '7-belt-inner':
                # Look along the belt's inner face from inside the loop: hide what stands between.
                for o in PARTS:
                    if o.name != 'Track_Belt': o.hide_render = True
            shoot(name, at, look, lens)
            for o in PARTS: o.hide_render = False
print('TRACKPOD done')
