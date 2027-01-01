"""Production Standard review geometry in metres. +Y faces forward, Z is up.

Tesla's exterior table gives the overhangs, wheelbase, track and ride height.
The folded-mirror dimension is not the sheet width. Glass cuts and panel stations
are estimates from production side, plan and end views, not factory CAD.
"""
import math

import bmesh
from mathutils import Vector

NOSE, TAIL = 2.84145, -2.84145
FRONT, REAR = NOSE - 0.8783, TAIL + 1.1696
PEAK, HEIGHT = 0.50, 1.7938
RADIUS = 0.254 + 0.285 * 0.65
STANDARD = dict(axles=[(FRONT, "front", 1), (REAR, "rear", 1)], hub_x=0.886, hub=RADIUS)
STEEL, RUBBER, TRIM = "CyberSteel", "CyberTyre", "CyberCladding"
DARK, SATIN, GLASS = "CyberLiner", "CyberAlloy", "CyberGlass"
HEAD, TAILLIGHT = "CyberHeadLamp", "CyberTailLamp"


class Panels:
    """Sweep closed solids into one mesh. Keep material boundaries and split folds."""
    def __init__(self):
        self.bm = bmesh.new()
        self.roles = []

    def loft(self, role, sections):
        if role not in self.roles:
            self.roles.append(role)
        index = self.roles.index(role)
        prev = None
        for section in sections:
            ring = [self.bm.verts.new(pt) for pt in section]
            if prev is None:
                self.bm.faces.new(ring).material_index = index
            else:
                assert len(ring) == len(prev)
                for k in range(len(ring)):
                    self.bm.faces.new((prev[k-1], ring[k-1], ring[k], prev[k])).material_index = index
            prev = ring
        self.bm.faces.new(list(reversed(prev))).material_index = index

    def sheet(self, role, outline, offset):
        self.loft(role, [outline, [Vector(p) + Vector(offset) for p in outline]])

    def block(self, role, x0, x1, y0, y1, z0, z1):
        self.sheet(role, [(x0, y0, z0), (x0, y1, z0), (x1, y1, z0), (x1, y0, z0)], (0, 0, z1-z0))

    def finish(self, api, mats, name, bevel=0):
        bm = self.bm
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        if bevel:
            edges = [e for e in bm.edges if e.calc_face_angle(0) > 0.24]
            bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=2, profile=0.5,
                            affect="EDGES", clamp_overlap=True)
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        obj = api.to_object(name, bm, self.roles, mats)
        return api.shade_beveled_fold(obj, smooth=bool(bevel))


def belt(y):
    return 1.363 + (y - TAIL) * (roof(2.57) - 1.363) / (2.57 - TAIL)


def roof(y):
    if y < PEAK:
        return HEIGHT - (PEAK - y) * (HEIGHT - 1.363) / (PEAK - TAIL)
    # Break the frunk from the windshield at the bottom seal.
    if y < 2.18:
        return HEIGHT - (y - PEAK) * (HEIGHT - 1.243) / (2.18 - PEAK)
    return 1.243 - (y - 2.18) * 0.35


def glass_x(y, z):
    return 1.000 - 0.395 * (z - belt(y))


def outer(y):
    return glass_x(y, roof(y))


def side_x(y, z):
    # The wings and doors use the same brake line, including the lower return.
    if z < 0.622:
        return 0.987 + (z-0.622) * (0.039/0.162)
    return 1 - 0.013 * (belt(y)-z) / (belt(y)-0.622)


def arch_path(hub):
    return [(hub+x, z) for x, z in ((-0.561, 0.316), (-0.545, 0.554), (-0.305, 0.963),
                                    (0.305, 0.963), (0.545, 0.554), (0.561, 0.316))]


def sides(steel, trim, windows, level):
    """Fold the sill into the floor, and cut the two doors from the same planes."""
    for s in (-1, 1):
        def sheet(role, yz, depth=0, thickness=0.010):
            dst = steel if role == STEEL else windows if role == GLASS else trim
            dst.sheet(role, [(s*(glass_x(y, z)+depth), y, z) for y, z in yz], (-s*thickness, 0, 0))

        def panel(stations):
            def cross(y, bottom):
                top = belt(y)
                fold = max(0.622, bottom+0.040)
                lip, foot = side_x(y, fold), side_x(y, bottom)
                return [(s*x, y, z) for x, z in ((1.0, top), (lip, fold), (foot, bottom),
                                               (foot-0.018, bottom), (lip-0.019, fold), (0.982, top))]
            steel.loft(STEEL, [cross(y, z) for y, z in stations])

        # Front and rear wings run over the wells. The flares lap their cut edges.
        for hub, start, end in [(FRONT, 1.3115, 2.566), (REAR, TAIL+0.014, -0.8915)]:
            a = arch_path(hub)
            panel([(start, 0.460 if hub == FRONT else 0.690)] +
                  [(y, z+0.012) for y, z in a[1:-1]] +
                  [(end, 0.670 if hub == FRONT else 0.460)])
            # Taper the lip into a deep return. Only the outside of the octagon
            # catches the highlight. No separate step projects below the door.
            flare = []
            for (y, z), dy, dz in zip(a, (-0.073, -0.073, -0.040, 0.040, 0.073, 0.073),
                                   (0, 0.025, 0.068, 0.068, 0.025, 0)):
                flare.append([(s*x, y+dy*u, z+dz*u) for x, u in
                              ((0.716, 0), (1.0158, 0), (1.0158, 0.62), (0.993, 1),
                               (0.960, 1), (0.716, 0.45))])
            trim.loft(TRIM, flare)

        cuts = [(-0.8885, 0.1435), (0.1465, 1.3085)] if not level else [(-0.889, 1.309)]
        for a, b in cuts:
            steel.loft(STEEL, [[(s*x, y, z) for x, z in
                                ((1.0, belt(y)), (0.987, 0.622), (0.948, 0.460),
                                 (0.930, 0.460), (0.968, 0.622), (0.982, belt(y)))] for y in (a, b)])
        # Recessed backing strips under the actual 3 mm daylight gaps.
        if not level:
            for y in (-0.89, 0.145, 1.31):
                trim.loft(DARK, [[(s*x, v, z) for x, z in
                                 ((0.996, belt(v)-0.001), (0.983, 0.623), (0.944, 0.463),
                                  (0.935, 0.463), (0.975, 0.623), (0.987, belt(v)-0.001))]
                                 for v in (y-0.009, y+0.009)])
        trim.loft(TRIM, [[(s*x, y, z) for x, z in
                         ((0.920, 0.454), (0.947, 0.454), (0.950, 0.434), (0.887, 0.354),
                          (0.795, 0.314), (0.782, 0.332))] for y in (REAR+0.555, FRONT-0.555)])

        # A single swept greenhouse, with a steel belt, slim roof rail, black
        # ceramic perimeter and a narrower B-pillar at the crown than at its foot.
        def high(y):
            return roof(y)-0.062

        def low(y):
            return belt(y)+0.084

        # Intersection of the straight A-pillar gasket and lower belt.
        back = -0.90
        rise = (HEIGHT - 1.243) / (2.18 - PEAK)
        tip = PEAK + (high(PEAK) - low(PEAK)) / (rise + belt(1) - belt(0))
        # Continue the three lower door cuts through the inclined belt. Lean the
        # parting lines towards the pillar bases instead of cutting through glass.
        joints = [(-0.89, back), (0.145, 0.116), (1.31, 1.34)]
        edges = [(TAIL, TAIL)] + ([] if level else joints) + [(2.57, tip)]
        for i, ((a, b), (c, d)) in enumerate(zip(edges, edges[1:])):
            if i:
                a += 0.0015
                b += 0.0015
            if i < len(edges)-2:
                c -= 0.0015
                d -= 0.0015
            yz = [(a, belt(a)), (c, belt(c)), (d, low(d))]
            if i:
                yz.append((b, low(b)))
            elif level:
                yz.append((back, low(back)))
            sheet(STEEL, yz)
        if not level:
            for y, t in joints:
                sheet(DARK, [(y-0.009, belt(y-0.009)-0.002), (y+0.009, belt(y+0.009)-0.002),
                            (t+0.009, low(t+0.009)+0.002), (t-0.009, low(t-0.009)+0.002)], -0.004, 0.004)
        sheet(STEEL, [(TAIL, belt(TAIL)), (back if level else back-0.0015, low(back if level else back-0.0015)),
                      (-0.87, high(-0.87)), (-0.862, roof(-0.862))])
        sheet(STEEL, [(-0.862, roof(-0.862)), (PEAK, HEIGHT), (2.18, roof(2.18)),
                      (2.57, belt(2.57)), (tip, low(tip)), (PEAK, high(PEAK)), (-0.87, high(-0.87))])
        if level:
            sheet(SATIN, [(back, low(back)), (-0.87, high(-0.87)), (PEAK, high(PEAK)), (tip, low(tip))], 0.001)
            continue

        def pane(role, y0, t0, y1, t1, depth):
            top = [(t0, high(t0))]
            if t0 < PEAK < t1:
                top.append((PEAK, high(PEAK)))
            top.append((t1, high(t1)))
            sheet(role, [(y0, low(y0))]+top+[(y1, low(y1))], depth, 0.008)

        pane(TRIM, back, -0.87, -0.806, -0.798, 0.001)
        pane(GLASS, -0.806, -0.798, 0.062, 0.030, -0.001)
        pane(TRIM, 0.062, 0.030, 0.215, 0.165, 0.001)
        pane(GLASS, 0.215, 0.165, 1.327, 1.254, -0.001)
        pane(TRIM, 1.327, 1.254, 1.353, 1.282, 0.001)
        sheet(GLASS, [(1.353, low(1.353)), (1.282, high(1.282)), (tip, low(tip))], -0.001)
        for y0, y1 in ((-0.868, PEAK), (PEAK, tip)):
            sheet(DARK, [(y0, high(y0)+0.002), (y1, high(y1)+0.002), (y1, high(y1)-0.012),
                        (y0, high(y0)-0.012)], 0.003, 0.006)
        sill_end = tip-0.078
        sheet(DARK, [(back, low(back)-0.002), (sill_end, low(sill_end)-0.002), (sill_end, low(sill_end)+0.010),
                    (back, low(back)+0.010)], 0.003, 0.006)
        for top_y, base_y in ((0.031, 0.063), (0.164, 0.214)):
            sheet(SATIN, [(base_y, low(base_y)+0.012), (top_y, high(top_y)-0.014),
                         (top_y+0.003, high(top_y)-0.014), (base_y+0.003, low(base_y)+0.012)], 0.003, 0.004)

        # Forward camera and deployed, triangular mirror housing with a black foot.
        trim.loft(TRIM, [[(s*x, y, z) for y, z in yz] for x, yz in (
            (0.922, [(1.10, 1.215), (1.325, 1.215), (1.32, 1.255), (1.12, 1.27)]),
            (1.053, [(1.11, 1.243), (1.307, 1.246), (1.30, 1.304), (1.12, 1.30)]))])
        mirror = [(0.982, 1.268), (1.195, 1.278), (1.20665, 1.322), (1.028, 1.448), (0.982, 1.43)]
        # Sweep the trailing face back towards the outer tip. The foot stays
        # flush with the quarter light and the raised corner points inboard.
        def trailing(x):
            return 1.035 + (1.20665-x)*0.76

        trim.loft(TRIM, [[(s*x, trailing(x), z) for x, z in mirror],
                         [(s*(1.06+(x-1.06)*0.96), trailing(x)+0.057, z-0.004) for x, z in mirror],
                         [(s*(1.067+(x-1.067)*0.32), 1.323, 1.282+(z-1.282)*0.34) for x, z in mirror]])
        inset = [(1.081+(x-1.081)*0.89, 1.33+(z-1.33)*0.85) for x, z in mirror]
        trim.sheet(SATIN, [(s*x, trailing(x)-0.002, z) for x, z in inset], (0, 0.004, 0))


def top(steel, trim, windows, level, runtime=False):
    # Transverse edges of the windshield and roof are shared by both surfaces.
    def panel(dst, role, a, b, inset=0, offset=0):
        pts = [(s*(outer(y)-inset), y, roof(y)+offset) for s, y in ((1, a), (-1, a), (-1, b), (1, b))]
        dst.sheet(role, pts, (0, 0, -0.012))

    for a, b in ((-0.86, PEAK-0.015), (PEAK+0.015, 2.18)):
        panel(windows if not level else trim, GLASS if not level else SATIN, a, b, 0.036)
        for s in (-1, 1):
            def rail(dst, role, w0, w1, dz):
                start, end = (a+0.001, b-0.001) if role == DARK else (a, b)
                dst.sheet(role, [(s*(outer(y)-w), y, roof(y)+dz)
                                 for y, w in ((start, w0), (start, w1), (end, w1), (end, w0))], (0, 0, -0.011))
            rail(steel, STEEL, 0, 0.036, 0.0002)
            if not level:
                rail(trim, DARK, 0.035, 0.061, 0.001)
        if not level:
            panel(trim, DARK, a+0.002, a+0.045, 0.055, 0.0013)
            panel(trim, DARK, b-0.056, b-0.002, 0.055, 0.0013)
    # End the crown at the inner edge of the 10 mm side returns. Compensate
    # for the material removed when beveling the ridgeline.
    steel.loft(STEEL, [[(s*(outer(y)-0.010), y, roof(y)+0.00013-d) for s, d in
                        ((1, 0), (-1, 0), (-1, 0.012), (1, 0.012))]
                       for y in (PEAK-0.015, PEAK, PEAK+0.015)])

    # A flush bed cover sits between the two straight sail rails.
    if runtime and not level:
        # A vertical 2 mm lip on each rib aliases to black stripes at the
        # chase camera's grazing angle. Form the same 37 mm pitch as shallow
        # folds in a single closed cover, with a flat underside.
        rows = [(TAIL+0.032, 0)]
        for k in range(52):
            y = TAIL + 0.057 + 0.037*k
            rows.extend([(y-0.009, 0), (y, 0.00018), (y+0.009, 0)])
        rows.append((-0.862, 0))
        trim.loft("CyberTonneau", [
            [(s*(outer(y)-0.159), y, roof(y)+z) for s, z in
             ((1, h-0.009), (-1, h-0.009), (-1, -0.021), (1, -0.021))]
            for y, h in rows])
    else:
        panel(trim, "CyberTonneau" if not level else SATIN, TAIL+0.032, -0.862, 0.159, -0.009)
    for s in (-1, 1):
        steel.sheet(STEEL, [(s*(outer(y)-w), y, roof(y)+0.0005) for y, w in
                            ((TAIL, 0), (TAIL, 0.159), (-0.86, 0.159), (-0.86, 0))], (0, 0, -0.021))
    if not level:
        if not runtime:
            for k in range(52):
                y = TAIL + 0.055 + 0.037*k
                panel(trim, DARK, y, y+0.004, 0.162, -0.007)
        # Dark returns under the two transverse glass joints stop light leaks.
        trim.block(DARK, -0.840, 0.840, -0.892, -0.843, 1.569, 1.603)
        trim.block(DARK, -0.912, 0.912, 2.153, 2.210, 1.198, 1.223)
        # One parked wiper, offset above the driver's side glass.
        trim.loft(TRIM, [[(-outer(y)+w, y, roof(y)+h) for w, h in
                         ((0.066, 0.004), (0.099, 0.004), (0.094, 0.019), (0.074, 0.021))]
                         for y in (0.574, 1.860, 2.103)])
        trim.block(TRIM, -0.872, -0.828, 2.082, 2.147, 1.252, 1.290)


def front(steel, trim, lamps, level):
    """Full-width diffuser under the frunk edge, then steel, projectors and intake."""
    def nose(x):
        x = abs(x)
        return NOSE - 0.069*min(x, 0.67) - max(x-0.67, 0)*0.6826

    stations = (-1, -0.67, 0, 0.67, 1)

    def ribbon(dst, role, xs, profile):
        # Taper the returns into the leading edge of the wheel liner. A constant
        # flange depth leaves a rectangular tab visible in front of the tire.
        def station(x):
            f = max(0, abs(x)-0.67)/0.33
            return [(x, nose(x)-d+0.84*f*max(0, d-0.036), z) for d, z in profile(roof(nose(x)), x)]
        dst.loft(role, [station(x) for x in xs])

    # Use a fixed Y at the sill to get a flat frunk plane with a slight grille rake.
    steel.loft(STEEL, [[(x, nose(x)-0.002, roof(nose(x))),
                        (x*outer(2.18), 2.183, roof(2.183)),
                        (x*outer(2.18), 2.183, roof(2.183)-0.018),
                        (x, nose(x)-0.002, roof(nose(x))-0.008)] for x in stations])
    ribbon(trim, DARK, (-0.993, -0.67, 0, 0.67, 0.993), lambda z, x: [(0.008, z-0.006), (0.012, z-0.065), (0.051, z-0.064), (0.053, z-0.007)])
    ribbon(lamps, HEAD, (-0.994, -0.67, 0, 0.67, 0.994),
           lambda z, x: [(0.004, z-0.010), (0.007, z-0.042-0.009*abs(x)),
                        (0.017, z-0.042-0.009*abs(x)), (0.014, z-0.010)])
    ribbon(steel, STEEL, stations, lambda z, x: [(0.002, z-0.058), (0.016, 0.666),
                                             (0.050, 0.666), (0.043, z-0.058)])
    ribbon(trim, DARK, (-0.996, -0.67, 0, 0.67, 0.996), lambda z, x: [(0.039, 0.674), (0.045, 0.595), (0.135, 0.588), (0.094, 0.675)])
    if not level:
        for s in (-1, 1):
            ribbon(lamps, HEAD, (s*0.679, s*0.891),
                   lambda z, x: [(0.025, 0.652), (0.026, 0.632), (0.047, 0.632), (0.046, 0.652)])
            for k in range(6):
                x = 0.422+0.041*k
                ribbon(lamps if k>1 else trim, HEAD if k>1 else SATIN, (s*x, s*(x+0.034)),
                       lambda z, x: [(0.028, 0.653), (0.030, 0.626), (0.05, 0.626), (0.048, 0.653)])
            # Side closures under the hood return.
            trim.sheet(TRIM, [(s*(side_x(y, z)-0.005), y, z) for y, z in
                       ((2.496, 0.544), (2.562, 0.55), (2.569, 1.082), (2.530, 1.02))], (-s*0.022, 0, 0))

    ribbon(trim, TRIM, stations, lambda z, x: [(0, 0.605), (0.013, 0.518), (0.121, 0.507), (0.128, 0.605)])
    for s in (-1, 1):
        ribbon(trim, TRIM, (s*0.673, s*0.999), lambda z, x: [(0.014, 0.519), (0.042, 0.397),
                                                        (0.146, 0.341), (0.164, 0.514)])
    ribbon(trim, TRIM, stations, lambda z, x: [(0.041, 0.399), (0.095, 0.315),
                                              (0.335, 0.285), (0.322, 0.397)])
    ribbon(trim, DARK, (-0.675, 0, 0.675), lambda z, x: [(0.108, 0.523), (0.124, 0.386), (0.156, 0.383), (0.155, 0.522)])
    if not level:
        for k in range(4):
            h = 0.410+k*0.030
            ribbon(trim, TRIM, (-0.670, 0, 0.670), lambda z, x: [(0.059, h), (0.062, h-0.006), (0.122, h-0.007), (0.123, h)])
        for k in range(-5, 6):
            x = k*0.108
            trim.block(TRIM, x-0.003, x+0.003, nose(x)-0.131, nose(x)-0.070, 0.397, 0.520)
        trim.block(TRIM, -0.164, 0.164, 2.810, 2.8411, 0.486, 0.579)
        trim.block(DARK, -0.157, 0.157, 2.837, 2.84145, 0.495, 0.570)


def rear(steel, trim, lamps, level):
    """Separate the corner lamps from the moving gate and recess the plate pocket."""
    def band(dst, role, x0, x1, z0, z1, depth, thickness):
        dst.block(role, x0, x1, TAIL+depth, TAIL+depth+thickness, z0, z1)

    band(trim, SATIN, -1, 1, 1.345, 1.363, 0.001, 0.034)
    band(trim, DARK, -0.9935, 0.9935, 1.232, 1.345, 0.005, 0.072)
    if level:
        band(lamps, TAILLIGHT, -0.991, 0.991, 1.303, 1.328, 0, 0.013)
    else:
        for s in (-1, 1):
            band(lamps, TAILLIGHT, s*0.182, s*0.831, 1.302, 1.324, 0, 0.014)
            band(lamps, TAILLIGHT, s*0.856, s*0.985, 1.302, 1.324, 0, 0.014)
            band(trim, TRIM, s*0.840, s*0.848, 1.234, 1.344, 0.002, 0.012)
            band(trim, TRIM, s*0.858, s*0.983, 1.247, 1.288, 0.003, 0.017)
        for k in (-1, 0, 1):
            x = 0.120*k
            band(lamps, TAILLIGHT, x-0.058, x+0.058, 1.302, 1.324, 0, 0.014)
        def socket(role, x, z, depth, r):
            trim.loft(role, [[(x+w*math.cos(k*math.pi/4), TAIL+d, z+w*math.sin(k*math.pi/4))
                              for k in range(8)] for w, d in ((r, depth), (1.24*r, depth+0.013))])

        # Camera bezel under the blade and recessed plate mounts in the bumper.
        socket(SATIN, 0, 1.254, 0.001, 0.014)
        socket(DARK, 0, 1.254, 0.0002, 0.009)
        for s in (-1, 1):
            socket(TRIM, s*0.081, 0.594, 0.145, 0.014)
            socket(SATIN, s*0.081, 0.537, 0.147, 0.006)

    # Only the light strip splits at the corners. The gate is one folded panel.
    steel.loft(STEEL, [[(x*(1 if h>1 else 0.976), TAIL+y, h) for y, h in
                       ((0.015, 1.232), (0.011, 1.211), (0.054, 0.712), (0.099, 0.712), (0.074, 1.232))]
                      for x in (-1, 1)])
    band(trim, DARK, -0.952, 0.952, 0.631, 0.715, 0.084, 0.114)
    band(trim, TRIM, -0.995, 0.995, 0.455, 0.510, 0.028, 0.276)
    for s in (-1, 1):
        trim.loft(TRIM, [[(s*x, TAIL+d, h) for x, d, h in corners] for corners in (
            [(0.317, 0.006, 0.657), (0.341, 0.027, 0.509), (0.295, 0.302, 0.505), (0.279, 0.297, 0.651)],
            [(0.996, 0.006, 0.657), (0.989, 0.027, 0.509), (0.971, 0.303, 0.505), (0.98, 0.297, 0.651)])])
        trim.loft(TRIM, [[(s*x, TAIL+d, h) for x, h in
                         ((0.799, 0.441), (0.949, 0.452), (0.982, 0.664), (0.806, 0.675))]
                        for d in (0.291, 0.598)])
        if not level:
            band(trim, "CyberAccent", s*0.777, s*0.924, 0.666, 0.690, 0.076, 0.024)
            band(trim, SATIN, s*0.133, s*0.201, 0.630, 0.641, 0.073, 0.035)
    band(trim, DARK, -0.318, 0.318, 0.508, 0.654, 0.153, 0.05)
    trim.loft(TRIM, [[(x, TAIL+y, z) for y, z in
                     ((0.142, 0.459), (0.259, 0.338), (0.538, 0.308), (0.461, 0.460))]
                    for x in (-0.94, 0.94)])


def wheels(api, mats, runtime):
    """20 inch seven-fin covers with a recessed hub and a relief jacket for Studio.

    Wheel_Spin carries the smooth shader carcass. Studio_Tread adds 10 mm of rubber
    for Cycles only. It is a sibling, never a child of either runtime wheel node.
    """
    carcass = RADIUS if runtime else RADIUS - 0.010
    prof = [(0.254, -0.106), (0.280, -0.130), (0.360, -0.1425), (0.408, -0.135),
            (carcass, -0.106), (carcass, 0.106), (0.418, 0.128), (0.397, 0.139),
            (0.373, 0.1425), (0.338, 0.140), (0.320, 0.135), (0.254, 0.106), (0.254, -0.106)]
    tire = api.spin_profile("carcass", prof, 56, RUBBER, mats)
    for face in tire.data.polygons:
        face.use_smooth = True

    def polar(x, r, a):
        return (x, math.sin(a)*r, math.cos(a)*r)

    # Broad continuous black inserts between the raised ribs. Each sector
    # terminates in the same stepped outline as its molded tire locator.
    cover = Panels()
    pitch = math.tau / 7

    def rib(a, r, w, x, bevel):
        return [(u, math.sin(a)*r+math.cos(a)*v, math.cos(a)*r-math.sin(a)*v)
                for u, v in ((x-0.024, -w), (x-bevel, -w), (x, -w+bevel),
                            (x, w-bevel), (x-bevel, w), (x-0.024, w))]

    for k in range(7):
        a = math.pi + pitch*k
        cover.loft(SATIN, [rib(a, 0.106, 0.033, 0.166, 0.006), rib(a, 0.294, 0.044, 0.162, 0.005),
                          rib(a, 0.311, 0.044, 0.157, 0.004), rib(a, 0.322, 0.042, 0.154, 0.003)])
        cover.loft(TRIM, [rib(a, 0.306, 0.049, 0.149, 0.003), rib(a, 0.338, 0.050, 0.145, 0.004)])
        # Recessed stepped edges around the central cover, one for each fin.
        cover.loft(SATIN, [[polar(x, r, a+t*pitch) for x, r in
                            ((0.156, 0.068), (0.1665, 0.068), (0.168, 0.077), (0.155, 0.085))]
                           for t in (-0.314, 0.314)])
        # Registration flanges follow the molded heptagon on the sidewall.
        cover.loft(TRIM, [rib(a, 0.314, 0.058, 0.143, 0.002),
                          rib(a, 0.344, 0.054, 0.144, 0.002)])
        cover.loft(TRIM, [[polar(x, r, a+t*pitch) for x, r in
                          ((0.129, 0.314), (0.144, 0.317), (0.143, 0.326), (0.121, 0.329))]
                          for t in (0.161, 0.839)])
        cover.sheet(SATIN, [polar(0.148, r, a+t*pitch) for r, t in
                           ((0.116, 0.14), (0.297, 0.12), (0.280, 0.50),
                            (0.297, 0.88), (0.116, 0.86))], (-0.031, 0, 0))
        cover.loft(TRIM, [[polar(x, r, a+t*pitch) for x, r in
                         ((0.128, 0.269), (0.154, 0.295), (0.144, 0.317), (0.110, 0.320))]
                          for t in (0.116, 0.884)])

    # Deep center socket, polygonal register, unadorned matte cap. No exposed studs.
    ring = api.spin_profile("hub", [(0.067, 0.102), (0.065, 0.154), (0.072, 0.164),
                            (0.087, 0.166), (0.103, 0.151), (0.137, 0.146),
                            (0.138, 0.106), (0.067, 0.102)], 14, TRIM, mats)
    cap = api.spin_profile("cap", [(0, 0.157), (0.061, 0.157), (0.065, 0.153),
                           (0.069, 0.118), (0, 0.118), (0, 0.157)], 14, SATIN, mats)
    drum = api.spin_profile("drum", [(0, -0.055), (0.226, -0.066), (0.248, -0.106),
                             (0.255, -0.106), (0.255, 0.095), (0.274, 0.122),
                             (0.246, 0.135), (0, 0.111), (0, -0.055)], 28, TRIM, mats)
    spinner = api.join_objs("Wheel_Spin", [tire, cover.finish(api, mats, "aero"), ring, cap, drum])
    brake = api.box("Wheel_Caliper", (0.046, 0.135, 0.082), (-0.076, -0.158, 0.035),
                    "CyberAccent", mats, (0.22, 0, 0))

    if runtime:
        return [spinner, brake]

    # Offset left and right blocks half a pitch. The shoulder wraps down onto
    # the sidewall, leaving room for a row of buttresses on each cover facet.
    tread = Panels()
    step = math.tau/42
    for k in range(42):
        for s in (-1, 1):
            a = math.pi + step*(k+0.25*s)
            def section(x, phase, lo, hi, width):
                return [polar(s*x, r, a+step*(phase+dt)) for r, dt in
                        ((lo, -width), (hi, -width+0.038), (hi, width-0.038), (lo, width))]
            tread.loft(RUBBER, [section(0.004, 0, 0.423, RADIUS, 0.40),
                                section(0.078, 0.35*s, 0.422, RADIUS, 0.39)])
            tread.loft(RUBBER, [section(0.086, 0.29*s, 0.422, RADIUS, 0.393),
                                section(0.116, 0.13*s, 0.414, RADIUS-0.002, 0.421),
                                section(0.138, 0.09*s, 0.392, 0.422, 0.380)])
        r = 0.378 if k % 6 in (0, 1, 5) else 0.352
        a = math.pi + step*(k+0.25)
        tread.loft(RUBBER, [rib(a-0.016, r, 0.016, 0.145, 0.003),
                           rib(a+0.012, 0.405, 0.024, 0.147, 0.003)])
    return [spinner, brake, tread.finish(api, mats, "Studio_Tread")]


def distant(api, mats):
    """One continuous low-poly silhouette with four explicit open wheel wells."""
    body = Panels()
    # The wheel arches, roof break and bed slope survive the final switch.
    outline = [(TAIL, belt(TAIL)), (2.57, belt(2.57)), (NOSE, roof(NOSE)), (NOSE-0.055, 0.474)]
    for y in (FRONT, REAR):
        outline.extend(reversed(arch_path(y)))
    outline.append((TAIL+0.042, 0.492))
    body.sheet(STEEL, [(-0.990, y, z) for y, z in outline], (1.980, 0, 0))
    for s in (-1, 1):
        body.sheet(STEEL, [(s*outer(y), y, roof(y)) for y in (TAIL, PEAK, 2.18, 2.57)], (-s*0.022, 0, 0))
        body.sheet(SATIN, [(s*(glass_x(y, z)+0.002), y, z) for y, z in
                          ((-0.898, 1.35), (-0.875, 1.55), (PEAK, 1.716), (2.066, 1.19))], (-s*0.012, 0, 0))
    for a, b, role in [(TAIL, -0.86, TRIM), (-0.86, PEAK, SATIN), (PEAK, 2.18, SATIN), (2.18, 2.57, STEEL)]:
        body.sheet(role, [(s*(outer(y)-0.021), y, roof(y)-0.002)
                          for s, y in ((1, a), (-1, a), (-1, b), (1, b))], (0, 0, -0.018))
    body.block(HEAD, -0.996, 0.996, NOSE-0.031, NOSE, 0.956, 1.000)
    body.block(TRIM, -0.994, 0.994, 2.53, NOSE, 0.374, 0.611)
    body.block(TAILLIGHT, -0.988, 0.988, TAIL-0.001, TAIL+0.014, 1.295, 1.32)
    body.block(TRIM, -0.996, 0.996, TAIL-0.002, TAIL+0.318, 0.428, 0.664)
    return body.finish(api, mats, "LOD2")


def dimensions(body, wheel_copies):
    """Measure the evaluated assembly, excluding the mirror pods from sheet width."""
    points = [obj.matrix_world @ v.co for obj in body for v in obj.data.vertices]
    hubs = [o.matrix_world.translation for o in wheel_copies]
    def span(values):
        return round(1000 * (max(values)-min(values)), 2)
    return dict(length=span([v.y for v in points]), track=span([p.x for p in hubs]),
                wheelbase=span([p.y for p in hubs]), width=span([v.x for v in points if v.z < 1.2]),
                width_mirrors=span([v.x for v in points]), height=round(1000*max(v.z for v in points), 2),
                clearance=round(1000*min(v.z for v in points), 2))


def build(api, mats, runtime=False):
    steel, trim, glass, lights, tails = [Panels() for _ in range(5)]
    sides(steel, trim, glass, 0)
    top(steel, trim, glass, 0, runtime)
    front(steel, trim, lights, 0)
    rear(steel, trim, tails, 0)
    trim.block(DARK, -0.714, 0.714, -2.570, 2.530, 0.312, 0.439)
    # Close the angled rocker directly into the underside of the battery tray.
    trim.loft(TRIM, [[(x, y, z) for x, z in ((-0.794, 0.336), (0.794, 0.336), (0.798, 0.314),
                      (0.632, 0.257), (-0.632, 0.257), (-0.798, 0.314))]
                    for y in (REAR+0.536, FRONT-0.536)])
    trim.block(DARK, -0.712, 0.712, -2.719, -0.928, 0.498, 1.221)
    trim.block(DARK, -0.714, 0.714, 1.360, 2.650, 0.524, 0.968)
    trim.block(DARK, -0.855, 0.855, -0.958, -0.916, 0.502, 1.563)
    # Keep direct sight lines through the slots between the steel and the sill dark.
    for s in (-1, 1):
        trim.block(DARK, s*0.913, s*0.932, -1.025, 1.382, 0.437, 0.481)
        # The air deflector and amber marker occupy the front lower edge of the flare.
        trim.sheet(TRIM, [(s*1.010, y, z) for y, z in ((2.532, 0.528), (2.657, 0.513),
                   (2.596, 0.268), (2.552, 0.266))], (-s*0.170, 0, 0))
        trim.sheet("CyberAmberLamp", [(s*1.0156, y, z) for y, z in ((2.552, 0.556),
                   (2.574, 0.566), (2.585, 0.533), (2.550, 0.527))], (-s*0.007, 0, 0))
    if runtime:
        # Hitch sleeve and insert. Put the cord on the exposed face of the insert.
        trim.block(SATIN, -0.059, 0.059, TAIL+0.017, TAIL+0.243, 0.363, 0.461)
        trim.block(DARK, -0.041, 0.041, TAIL+0.012, TAIL+0.021, 0.378, 0.447)
    body = steel.finish(api, mats, "LOD0_Steel", 0.0010)
    cladding = trim.finish(api, mats, "LOD0_Cladding")
    shared = api.cabin_furniture(mats)
    shared.update(Shared_Window=glass.finish(api, mats, "Shared_Window"),
                  Shared_FrontLight=lights.finish(api, mats, "Shared_FrontLight"),
                  Shared_RearLight=tails.finish(api, mats, "Shared_RearLight"))

    mid = Panels()
    sides(mid, mid, mid, 1)
    top(mid, mid, mid, 1)
    front(mid, mid, mid, 1)
    rear(mid, mid, mid, 1)
    mid.block(TRIM, -0.725, 0.725, -2.5, 2.45, 0.32, 0.462)
    parts = [body, cladding, mid.finish(api, mats, "LOD1"), distant(api, mats)]
    api.export_standard(shared, parts, wheels(api, mats, runtime), STANDARD, dimensions)
