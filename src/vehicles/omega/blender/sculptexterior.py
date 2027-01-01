"""Omega exterior panels in metres, with +Y forward and +Z up.

The exporter supplies the cabin, hardware and running gear. The rear group uses
Standard coordinates on every build, including the Leviathan bumper corners.
"""

from dataclasses import dataclass
from math import hypot, sqrt

import bmesh
import bpy

from omega_anchors import emit_anchors


REAR = -2.495
GATE = -2.390
SPARE_HEIGHT = 0.285
SPARE_REAR_DEPTH = -.350
FRONT_BUMPER_FACE_Y = 2.460
# Section through the bumper face at its centre, from below the fog strip
# through the lower break. Shared by the grapple-height surface reference.
FRONT_BUMPER_FACE = ((-.310, -.013), (-.196, .004))
ROCKER = -0.378
FRONT_AXLE = 1.600
REAR_AXLE = -1.694

# Wheel-opening traces from side elevation, rear to front. The broad top
# segments form the flat crowns. The last stations land on the bumper steps.
FRONT_OPEN = (
    (-.580, ROCKER), (-.530, -.262), (-.419, -.078),
    (-.350, .044), (-.296, .092), (-.215, .102),
    (.202, .102), (.285, .085), (.345, .041), (.423, -.008),
    (.510, -.010),
)
REAR_OPEN = (
    (-.498, -.008), (-.441, .013), (-.373, .098),
    (-.305, .139), (-.222, .149), (.193, .148),
    (.273, .129), (.340, .050), (.418, -.078),
    (.500, -.214), (.572, -.351), (.604, ROCKER),
)

# Build-specific apertures use the same sill and hood hardpoints as Standard.
# Tracks adds more space at the inner ends for the steering and rocking belt.
TRACKS_FRONT = (
    # The rear end of the front belt rises into this heel at full rock.
    (.610, ROCKER), (.655, -.235), (.811, -.048), (.963, .147),
    (1.055, .226), (1.152, .242), (1.982, .242),
    (2.134, .194), (2.274, .101), (2.397, -.008),
)
TRACKS_REAR = (
    (-2.308, .009), (-2.223, .085), (-2.117, .184),
    (-2.012, .235), (-1.914, .250), (-1.215, .250),
    (-1.116, .207), (-1.016, .096), (-.895, -.047),
    (-.784, -.243), (-.738, ROCKER),
)

HOOD_HEIGHT = (
    (1.107, .488), (1.29, .482), (1.51, .471), (1.78, .446),
    (2.02, .410), (2.18, .375), (2.32, .337), (2.405, .292),
)
NOSE_PLAN = (
    (2.04, 1.056), (2.15, 1.006), (2.20, .925), (2.25, .825),
    (2.30, .730), (2.35, .640), (2.41, .571),
)


def mix(a, b, t):
    return a + (b - a) * t


def clamp(t):
    return min(1.0, max(0.0, t))


def profile(points, x):
    if x <= points[0][0]:
        return points[0][1]
    for (left, a), (right, b) in zip(points, points[1:]):
        if x <= right:
            return mix(a, b, (x - left) / (right - left))
    return points[-1][1]


def chamfered_rect(half_y, half_z, cut):
    return (
        (-half_y + cut, -half_z), (half_y - cut, -half_z),
        (half_y, -half_z + cut), (half_y, half_z - cut),
        (half_y - cut, half_z), (-half_y + cut, half_z),
        (-half_y, half_z - cut), (-half_y, -half_z + cut),
    )


class Solid:
    """Orient a closed component together before splitting it by export role."""

    def __init__(self):
        self.points = []
        self.faces = []
        self.creases = set()

    def loop(self, points):
        indices = range(len(self.points), len(self.points) + len(points))
        self.points.extend(points)
        return list(indices)

    def face(self, indices, role, smooth=False):
        self.faces.append((tuple(indices), role, smooth))

    def band(self, a, b, role, smooth=False):
        for i, current in enumerate(a):
            following = (i + 1) % len(a)
            self.face((current, a[following], b[following], b[i]), role, smooth)

    def crease(self, a, b):
        self.creases.add(tuple(sorted((a, b))))

    def emit(self, group, name):
        bm = bmesh.new()
        verts = [bm.verts.new(point) for point in self.points]
        faces = [bm.faces.new([verts[i] for i in loop]) for loop, _, _ in self.faces]
        bmesh.ops.recalc_face_normals(bm, faces=faces)
        bm.verts.index_update()
        by_role = {}
        for face, (_, role, smooth) in zip(faces, self.faces):
            by_role.setdefault(role, []).append((tuple(v.index for v in face.verts), smooth))

        for role, polygons in by_role.items():
            used = dict.fromkeys(i for loop, _ in polygons for i in loop)
            local = {i: j for j, i in enumerate(used)}
            mesh = bpy.data.meshes.new(f"{group}__{role}__{name}")
            mesh.from_pydata([self.points[i] for i in used], [],
                             [tuple(local[i] for i in loop) for loop, _ in polygons])
            for polygon, (_, smooth) in zip(mesh.polygons, polygons):
                polygon.use_smooth = smooth
            if self.creases:
                # Edge sharpness survives role batching in BMesh. Register
                # only authored breaks within a role; role boundaries already
                # have independent normals and no duplicated faces.
                source = list(used)
                sharp_edges = [
                    edge.index for edge in mesh.edges
                    if tuple(sorted(source[i] for i in edge.vertices)) in self.creases
                ]
                if sharp_edges:
                    sharp = mesh.attributes.get("sharp_edge")
                    if sharp is None:
                        sharp = mesh.attributes.new("sharp_edge", "BOOLEAN", "EDGE")
                    for index in sharp_edges:
                        sharp.data[index].value = True
            mesh.materials.append(material(role))
            mesh.update()
            obj = bpy.data.objects.new(mesh.name, mesh)
            bpy.context.scene.collection.objects.link(obj)
        bm.free()


def material(role):
    existing = bpy.data.materials.get(role)
    if existing is not None:
        return existing
    mat = bpy.data.materials.new(role)
    mat.diffuse_color = {
        "paint": (.105, .24, .31, 1), "accent": (.023, .027, .031, 1),
        "gloss": (.013, .016, .019, 1), "matte": (.039, .041, .044, 1),
        "ruby": (.26, .012, .017, 1),
    }[role]
    return mat


def loft(group, name, points, roles, smooth_bands=()):
    solid = Solid()
    rings = [solid.loop(ring) for ring in points]
    solid.face(rings[0], roles[0])
    for i, (a, b) in enumerate(zip(rings, rings[1:])):
        solid.band(a, b, roles[i], i in smooth_bands)
    solid.face(reversed(rings[-1]), roles[-1])
    solid.emit(group, name)


def sweep(group, name, points, roles, *, smooth_bands=(), creases=(), cap_role=None):
    """Loft a closed constant-topology section with roles across its width."""
    solid = Solid()
    rings = [solid.loop(ring) for ring in points]
    solid.face(rings[0], cap_role or roles[0])
    for a, b in zip(rings, rings[1:]):
        for i, role in enumerate(roles):
            j = (i + 1) % len(roles)
            solid.face((a[i], a[j], b[j], b[i]), role, i in smooth_bands)
        for i in creases:
            solid.crease(a[i], b[i])
    solid.face(reversed(rings[-1]), cap_role or roles[0])
    solid.emit(group, name)


@dataclass(frozen=True)
class Size:
    radius: float
    half_width: float
    hub: float
    front_bump: float
    rear_bump: float
    lip: float
    stretch: float = 0
    tracks: bool = False

    @property
    def rear(self):
        return REAR - self.stretch

    @property
    def last_axle(self):
        return -2.784 if self.stretch else REAR_AXLE


SIZES = {
    "standard": Size(.470, .200, -.480, -.408, -.366, 1.116),
    "behemoth": Size(.6815, .250, -.660, -.561, -.554, 1.255),
    "tracks": Size(.6815, .250, -.660, -.540, -.540, 1.205, tracks=True),
    "leviathan": Size(.5076, .210, -.520, -.446, -.439, 1.146, stretch=1.30),
}


def arch(size, front):
    if size.tracks:
        return TRACKS_FRONT if front else TRACKS_REAR

    def station(dy, height):
        axle = FRONT_AXLE if front else size.last_axle if dy < 0 else REAR_AXLE
        dz = height - size.hub
        travel = .10 if size.radius > .60 else 0
        distance = hypot(dy, dz)
        reach = size.radius + .041 + travel * max(0, dz / distance)
        scale = max(1, reach / distance)
        y = axle + dy * scale
        z = size.hub + dz * scale
        return y, max(ROCKER, z)

    trace = [station(dy, z) for dy, z in (FRONT_OPEN if front else REAR_OPEN)]
    bump = size.front_bump if front else size.rear_bump
    # The outer shoulder must clear the yawed tyre even away from its crown.
    turn_radius = hypot(size.radius, size.half_width)
    relieved = []
    for idx, (y, z) in enumerate(trace):
        axle = FRONT_AXLE if front else size.last_axle if idx < 5 else REAR_AXLE
        span = abs(y - axle)
        tyre_top = bump + sqrt(max(0, turn_radius ** 2 - span ** 2)) + .013
        if span < turn_radius:
            z = max(z, tyre_top)
        relieved.append((y, z))
    if size.stretch and not front:
        # The two rear tyres share a single crown, with no post between them.
        crown = max(z for _, z in relieved)
        relieved[4:6] = [(relieved[4][0], crown), (relieved[5][0], crown)]

    # Seat lifted rocker-side arch feet flush on ROCKER so the painted door edge and
    # fender flare never hang above the rock slider (#1280).
    if front and relieved[0][1] > ROCKER + 1e-4:
        span_r = sqrt(max(0.0, turn_radius ** 2 - (ROCKER - size.front_bump) ** 2)) + .015
        foot_y = min(relieved[0][0] - .015, FRONT_AXLE - span_r)
        relieved.insert(0, (foot_y, ROCKER))
    elif not front and relieved[-1][1] > ROCKER + 1e-4:
        span_r = sqrt(max(0.0, turn_radius ** 2 - (ROCKER - size.rear_bump) ** 2)) + .015
        foot_y = max(relieved[-1][0] + .015, REAR_AXLE + span_r)
        relieved.append((foot_y, ROCKER))

    # On lifted rear builds (Behemoth), sweep the rear arch foot back cleanly to meet
    # the top front edge of the relieved rear bumper corner instead of leaving a gap (#1280).
    if not front and size.radius > .60:
        bumper_top_y = (size.last_axle + .50 * (.008 - size.rear_bump)
                        - turn_radius * sqrt(1.25) - .023)
        if bumper_top_y < relieved[0][0] - .016:
            target_y = max(size.rear + .20, bumper_top_y + .012)
            relieved[0] = (target_y, relieved[0][1])

    return relieved


def skin_width(size, y, z):
    """Shallow door crown with two narrow shoulder breaks and a clipped tail."""
    local_rear_y = y + size.stretch
    width = profile(
        ((-2.306, .948), (-2.267, .977), (-2.214, 1.026), (-2.055, 1.071)),
        local_rear_y,
    )
    if y > -1.29:
        width = profile(((-1.29, 1.071), (-1.10, 1.020), (.84, 1.020),
                         (1.18, 1.066), (1.70, 1.078), (2.04, 1.056)), y)
    if y > 2.04:
        width = profile(NOSE_PLAN, y)
    inset = profile((
        (ROCKER, .096), (-.265, .051), (-.157, .027), (-.124, .018),
        (.100, .007), (.255, .013), (.382, .032), (.402, .043),
        (.426, .066), (.465, .118), (.53, .140), (.59, .156),
    ), z)
    # Keep the back of the clipped quarter inboard of the lamp's flange.
    recess = .018 * clamp((-2.214 - local_rear_y) / .090)
    # The front optical bar wraps into the wing. Its lip stays outboard of
    # the vertical paint face from the amber marker to the grille.
    recess += .035 * clamp((y - 2.115) / .085) * clamp((.254 - z) / .028)
    return width - inset - recess


def top_edge(size, y, front):
    if front:
        return profile(HOOD_HEIGHT, y) - .052
    kick = clamp((-1.01 - y) / .31)
    return mix(.471, .530, kick * kick * (3 - 2 * kick))


def body_bottom(size, traces, y):
    front, rear = traces
    for trace in traces:
        if trace[0][0] <= y <= trace[-1][0]:
            return profile(trace, y) + .029
    if y < rear[0][0] or y > front[-1][0]:
        return .004
    return ROCKER


def side_panel(size, traces, side, name, start, end, handle=None, front=False,
               shape_start=0, shape_end=0):
    """Stamp the outer panel and cut the handle pocket directly into its skin."""
    if end - start < .017:
        return
    stations = {start, end}
    stations.update(y for trace in traces for y, _ in trace if start < y < end)
    stations.update(y for y, _ in NOSE_PLAN if start < y < end)
    stations.update(y for y in (-1.32, -1.17, -.70, .39, .80, 1.12, 1.27, 1.63, 1.95, 2.04)
                    if start < y < end)
    if handle is not None:
        stations.update((handle - .133, handle + .133))
    stations = sorted(stations)
    fractions = (0, .025, .19, .35, .41, .66, .756, .893, .965, 1)
    base = Solid()

    def point(y, t):
        # Unroll the two sloped outer door gaps as they approach the rocker.
        u = (y - start) / (end - start)
        y += mix(shape_start, shape_end, u) * (1 - t) ** 2
        low = body_bottom(size, traces, y)
        high = top_edge(size, y, front)
        z = mix(min(low, high - .024), high, t)
        x = skin_width(size, y, z)
        roll = .004 if t in (0, 1) or u in (0, 1) else 0
        return side * (x - roll), y, z

    rings = [base.loop([point(y, t) for t in fractions]) for y in stations]
    cut_start = stations.index(handle - .133) if handle is not None else -1
    cut_end = stations.index(handle + .133) if handle is not None else -1
    for i, (a, b) in enumerate(zip(rings, rings[1:])):
        for j in range(len(fractions) - 1):
            if not (cut_start <= i < cut_end and j == 6):
                base.face((a[j], b[j], b[j + 1], a[j + 1]), "paint", smooth=True)
        # Keep the small folded edges above the rocker and below the glass.
        # The reflection across the main pressing should run through its rows.
        for j in (1, 8):
            base.crease(a[j], b[j])
    if handle is not None:
        pocket = rings[cut_start:cut_end + 1]
        opening = [ring[6] for ring in pocket] + [ring[7] for ring in reversed(pocket)]
        for a, b in zip(opening, opening[1:] + opening[:1]):
            base.crease(a, b)
        door_pull(base, side, opening)

    perimeter = ([ring[0] for ring in rings] + rings[-1][1:]
                 + [ring[-1] for ring in reversed(rings[:-1])]
                 + list(reversed(rings[0][1:-1])))
    inset = base.loop([(x - side * .042, y, z) for x, y, z in
                       (base.points[i] for i in perimeter)])
    # Follow the arch and belt at full resolution. Between their inner rails,
    # the hidden back only needs one face per station and the full end returns.
    backing = dict(zip(perimeter, inset))
    inner_rows = (1, len(fractions) - 2)
    for ring in rings[1:-1]:
        interior = [ring[j] for j in inner_rows]
        backing.update(zip(interior, base.loop(
            [(x - side * .042, y, z) for x, y, z in (base.points[i] for i in interior)])))
    low, high = inner_rows
    for i, (a, b) in enumerate(zip(rings, rings[1:])):
        first = a[low:high + 1] if i == 0 else [a[low], a[high]]
        last = b[low:high + 1] if i == len(rings) - 2 else [b[low], b[high]]
        for face in ((a[0], a[low], b[low], b[0]), first + last[::-1],
                     (a[high], a[-1], b[-1], b[high])):
            base.face([backing[j] for j in face], "matte")
    base.band(perimeter, inset, "matte")
    base.emit("body", name)

    if handle is not None:
        y = handle + mix(shape_start, shape_end, (handle - start) / (end - start)) * .03
        z = mix(body_bottom(size, traces, y), top_edge(size, y, False), .840)
        x = skin_width(size, y, z)
        section = ((.088, .014, -.024), (.106, .015, -.013),
                   (.104, .014, .003), (.096, .010, .010))
        loft("body", name + "_pull", [
            [(side * (x + dx), y + dy, z + dz)
             for dy, dz in chamfered_rect(w, h, .009)]
            for w, h, dx in section
        ], ("matte", "paint", "paint"))


def door_pull(solid, side, opening):
    corners = [solid.points[i] for i in opening]
    centre = tuple(sum(p[axis] for p in corners) / len(corners) for axis in range(3))
    loops = [opening]
    for width, height, depth in ((.98, .86, .003), (.89, .68, .010), (.77, .54, .033)):
        loops.append(solid.loop([
            (mix(centre[0], x, height) - side * depth,
             mix(centre[1], y, width), mix(centre[2], z, height))
            for x, y, z in corners
        ]))
    for a, b, role in zip(loops, loops[1:], ("paint", "gloss", "matte")):
        solid.band(a, b, role)
    solid.face(loops[-1], "matte")


def door_joint(size, traces, side, name, y, low_shift=0, front=False):
    rings = []
    for t in (.009, .032, .26, .48, .69, .89, .990):
        fore = y + low_shift * (1 - t) ** 2
        z = mix(body_bottom(size, traces, fore), top_edge(size, fore, front), t)
        x = skin_width(size, fore, z) - .009
        rings.append([(side * (x + dx), fore + dy, z) for dx, dy in
                      ((0, -.008), (0, .008), (-.014, .008), (-.014, -.008))])
    sweep("body", name, rings, ("gloss", "matte", "matte", "matte"))


def side_panels(size, traces):
    back = -2.305 - size.stretch
    for side, label in ((-1, "left"), (1, "right")):
        for name, start, end, handle, leading, trailing in (
            ("quarter", back, -1.112, None, 0, .069),
            ("rear_door", -1.104, -.187, -.903, .069, -.012),
            ("front_door", -.180, .971, .069, -.012, -.034),
            ("cowl_cheek", .978, 1.120, None, -.034, 0),
            ("nose_wing", 1.125, 2.408, None, 0, 0),
        ):
            side_panel(size, traces, side, f"{label}_{name}", start, end, handle,
                       name == "nose_wing", leading, trailing)
        for i, (y, shift) in enumerate(((-1.108, .069), (-.1835, -.012), (.9745, -.034))):
            door_joint(size, traces, side, f"{label}_shut_{i}", y, shift)


def hood(size):
    # The raised outer shoulders lead to the cross-car brow. The middle is
    # dished around the retained windshield cowl and comes down flush to it.
    rings = []
    for y, z in HOOD_HEIGHT:
        width = skin_width(size, y, top_edge(size, y, True))
        relief = profile(((1.107, .021), (1.51, .043), (1.78, .050),
                          (2.18, .034), (2.405, .010)), y)
        right = [(0, z - relief - .003), (.48 * width, z - relief),
                 (.61 * width, z - relief + .008), (.72 * width, z - .008),
                 (.86 * width, z), (.95 * width, z - .014),
                 (width - .002, z - .044), (width + .001, z - .053)]
        # Blend the raised pressings into one cross-car brow. Match the wing
        # at the outer edge and leave the .236 m light bar clear beneath it.
        brow = clamp((y - 2.02) / (HOOD_HEIGHT[-1][0] - 2.02))
        blend = brow * brow * (3 - 2 * brow)
        edge_x, edge_z = right[-1]
        right = [(x, mix(h, edge_z + .024 * (1 - (x / edge_x) ** 4), blend))
                 for x, h in right]
        upper = [(-x, h) for x, h in reversed(right[1:])] + right
        lower = [(x * .996, h - mix(.025, min(.025, max(.002, h - .238)), blend))
                 for x, h in reversed(upper)]
        rings.append([(x, y, h) for x, h in upper + lower])
    painted = len(rings[0]) // 2 - 1
    roles = ("paint",) * painted + ("gloss",) * (len(rings[0]) - painted)
    sweep("body", "hood_stamp", rings, roles,
          smooth_bands=range(painted), creases=(3, 11), cap_role="gloss")

    # Painted lip below the read-through lamp bar. Leave its .05 to .236
    # section open, including the turn into the existing amber marker.
    nose = [(x, y) for y, x in NOSE_PLAN[1:]]
    path = nose + [(0, 2.409)] + [(-x, y) for x, y in reversed(nose)]
    sweep("body", "lower_grille_surround", [
        [(x * factor, y + dy, z) for factor, dy, z in (
            (.978, -.013, .052), (1, -.008, .042), (1, -.008, .009),
            (.975, -.019, .002), (.967, -.071, .002), (.958, -.062, .052))]
        for x, y in path
    ], ("paint", "paint", "paint", "gloss", "matte", "matte"))


def window_seats(size):
    # Close the narrow body-to-glass joint. The moving glass and fixed seals are
    # fitted by the exporter. Keep the roof and its hardware out of this mesh.
    for side, label in ((-1, "left"), (1, "right")):
        rings = []
        for y in (-2.297 - size.stretch, -2.17 - size.stretch, -1.89 - size.stretch,
                  -1.32, -1.19, -1.04, -.186, .39, .92, 1.095):
            z = top_edge(size, y, False)
            x = skin_width(size, y, z)
            inner = min(x - .027, .883 - .244 * (z - .465))
            rings.append([(side * u, y, z + dz) for u, dz in
                          ((inner, -.001), (x - .006, -.003), (x - .010, -.017),
                           (inner, -.029), (inner - .009, -.019))])
        sweep("body", label + "_glass_seat", rings,
              ("gloss", "gloss", "matte", "matte", "matte"))


def wheel_surround(size, trace, side, name, front):
    # Lateral ribs trace the same profile as the painted skirt. Every flange
    # station stays on or outside the opening in side elevation.
    visible = [point for point in trace if point[0] <= 2.15] if front else trace
    if front and visible[-1][0] < min(2.15, trace[-1][0]):
        visible.append((2.15, profile(trace, 2.15)))
    rings = []
    for i, (y, z) in enumerate(visible):
        a = visible[max(0, i - 1)]
        b = visible[min(len(visible) - 1, i + 1)]
        length = hypot(b[0] - a[0], b[1] - a[1])
        ny = (a[1] - b[1]) / length
        nz = (b[0] - a[0]) / length
        end_blend = clamp(min(y - visible[0][0], visible[-1][0] - y) / .13)
        sx = skin_width(size, y, z)
        # Taper flare ends smoothly into the rocker and rear bumper corner instead of jutting out (#1280).
        outer_x = mix(sx + .025, size.lip, .12 + .88 * end_blend)
        # Anchor the inner underside soffit solidly into the wheel-well liner on wide builds (Behemoth/Tracks/Leviathan)
        # so zero floating hollow gap opens between the flare and the body tub (#1280).
        inner_x = min(outer_x - .104, sx - .042)
        # The opening closes into a deep liner, with the steep visual breaks
        # concentrated in the black flange instead of the painted shoulder.
        width = mix(.045, .076, end_blend)
        rings.append([
            (side * x, y + ny * offset, z + nz * offset)
            for x, offset in (
                (inner_x, .002), (outer_x - .019, .002),
                (outer_x - .005, .006), (outer_x, .014),
                (outer_x - .005, .032), (outer_x - .017, width - .015),
                (sx + .004, width),
                (sx - .027, width - .003),
                (inner_x, .022),
            )
        ])
    sweep("body", name + "_flare", rings,
          ("matte", "matte", "gloss", "matte", "matte", "matte", "matte", "matte", "matte"))

    # A deep, black roof for each wheel well. Raise the inboard return clear
    # of the swept tyre crown before it reaches the frame.
    liner = []
    for y, z in trace:
        x = skin_width(size, y, z)
        liner.append([(side * u, y, z + dz) for u, dz in
                      ((x - .035, .018), (x - .125, .028), (.485, .074),
                       (.485, .113), (x - .147, .051), (x - .044, .043))])
    if not (front and size == SIZES["standard"]):
        sweep("body", name + "_liner", liner, ("matte",) * 6)
        return

    # Fold the inboard wall down across the crown. The lower leg tucks
    # toward the frame where a larger tyre can swing farther inward.
    solid = Solid()
    sections = []
    for ring in liner:
        section = solid.loop(ring)
        lower, upper = ring[2], ring[3]
        y = lower[1]
        drop = clamp((y - 1.25) / .13) * clamp((1.97 - y) / .15)
        if drop > 0:
            fold = solid.loop([
                (lower[0], y, mix(lower[2], -.025, drop)),
                (side * mix(.485, .350, drop), y, mix(lower[2], -.150, drop)),
                (side * mix(.485, .330, drop), y, mix(upper[2], -.150, drop)),
            ])
        else:
            # Reuse the original return edge at the ends of the fold.
            fold = [section[2], section[2], section[3]]
        section[3:3] = fold
        sections.append(section)

    solid.face(tuple(dict.fromkeys(sections[0])), "matte")
    for a, b in zip(sections, sections[1:]):
        for i in range(len(a)):
            j = (i + 1) % len(a)
            face = tuple(dict.fromkeys((a[i], a[j], b[j], b[i])))
            if len(face) >= 3:
                solid.face(face, "matte")
    solid.face(tuple(dict.fromkeys(reversed(sections[-1]))), "matte")
    solid.emit("body", name + "_liner")


def tread_pad(group, name, cx, cy, z, half_x, half_y, axis="x"):
    def plate(w, h, rise):
        return [(cx + x, cy + y, z + rise) for x, y in chamfered_rect(w, h, .020)]

    loft(group, name, [plate(half_x - .006, half_y - .006, -.012),
                       plate(half_x, half_y, -.005),
                       plate(half_x - .008, half_y - .008, 0)],
         ("matte", "matte", "matte"))
    # Local cast rubber ribs stop inside the chamfer; their own short facets
    # make them show up even on the lowest material tier.
    along, across = (half_y, half_x) if axis == "x" else (half_x, half_y)
    for i in range(1, 7):
        offset = mix(-along * .70, along * .70, i / 7)
        station = [
            (-across * .76, offset - .008), (-across * .18, offset + .008),
            (across * .65, offset - .008), (across * .76, offset + .002),
            (-across * .15, offset + .017), (-across * .76, offset + .003),
        ]
        points = [(cx + a, cy + b) if axis == "x" else (cx + b, cy + a)
                  for a, b in station]
        loft(group, f"{name}_rib_{i}", [[(x, y, z + depth) for x, y in points]
                                       for depth in (-.002, .005)], ("matte",))


def rocker(size, traces, side, name):
    front, rear = traces
    start = rear[-1][0] + (.108 if size.tracks else .061)
    end = front[0][0] - (.117 if size.tracks else .060)
    rings = []
    for y, tuck, rise in ((start, .094, .052), (start + .08, .028, .024),
                          (start + .145, 0, 0), (end - .145, 0, 0),
                          (end - .066, .028, .024), (end, .094, .052)):
        rings.append([(side * (x - tuck), y, z + rise) for x, z in (
            (.800, -.367), (.938, -.366), (.990, -.399), (1.023, -.431),
            (1.016, -.463), (.974, -.475), (1.052, -.504), (1.101, -.510),
            (1.113, -.532), (1.100, -.558), (1.064, -.568), (.820, -.551),
        )])
    sweep("body", name + "_rock_slider", rings, (
        "matte", "matte", "gloss", "matte", "matte", "matte", "matte",
        "matte", "matte", "matte", "matte", "matte",
    ))

    for i, (a, b) in enumerate(((start + .105, (start + end) * .5 - .053),
                                ((start + end) * .5 + .053, end - .105))):
        if b - a > .13:
            tread_pad("body", f"{name}_sill_step_{i}", side * 1.058,
                      (a + b) * .5, -.496, .066, (b - a) * .5)


def front_bumper(size):
    if size.tracks:
        half = ((.840, 2.335), (.680, 2.405), (.550, 2.460))
    elif size.radius > .60:
        half = ((.965, 2.238), (.905, 2.292), (.840, 2.335), (.680, 2.405), (.550, 2.460))
    else:
        half = ((1.035, 2.095), (1.006, 2.175), (.939, 2.264),
                (.840, 2.335), (.680, 2.405), (.550, 2.460))

    # Bump hubs in the mounted rig. The tyre's fore support at height h is
    # bounded by sqrt(radius² + half_width² - h²) over every steer angle.
    # A tangent to that arc also bounds the faces spanning adjacent heights.
    if not size.tracks:
        bump = -.570 if size.radius > .60 else -.450 if size.stretch else -.420
        half_width = max(size.half_width, .260) if size.radius > .60 else size.half_width
        tangent_height = .18
        tangent = sqrt(size.radius**2 + half_width**2 - tangent_height**2)

    path = [(-x, y) for x, y in half] + [(0, FRONT_BUMPER_FACE_Y)] + list(reversed(half))
    roles = ("matte", "gloss", "matte", "matte", "matte", "matte",
             "matte", "matte", "matte", "matte", "matte")
    # The belt crown is about -.177 at full bump and rock. Split the cap
    # above it so triangulation cannot bridge the upper fog shelf to the
    # tucked lower return through the belt.
    track_split = -.155
    rings = []
    for x, y in path:
        cheek = clamp((abs(x) - .56) / .48)
        fold = clamp((.28 - abs(abs(x) - .78)) / .20)
        ring = []
        for scale, depth, setback, z, rise in (
            (.924, -.095, .000, .000, .004),
            (.995, -.009, .000, -.006, .002),
            (1.00, .002, .000, -.024, .001),
            (1.00, .002, .000, -.062, .000),
            (.988, -.011, .020, -.077, .000),
            (.986, -.022, .021, -.177, .003),
            (.995, FRONT_BUMPER_FACE[1][1], .000, FRONT_BUMPER_FACE[1][0], .012),
            (.973, FRONT_BUMPER_FACE[0][1], .000, FRONT_BUMPER_FACE[0][0], .083),
            (.938, -.052, .000, -.446, .126),
            (.890, -.115, .000, -.491, .122),
            (.851, -.153, .000, -.443, .121),
        ):
            lateral = x * scale
            fore = y + depth - setback * fold
            height = z + rise * cheek
            if not size.tracks and abs(x) > .550:
                bound = FRONT_AXLE + tangent - (height - bump - tangent_height) * tangent_height / tangent
                fore += max(0, bound + .010 - fore) * clamp((abs(x) - .550) / .130)
            ring.append((lateral, fore, height))
        if size.tracks:
            for index in (len(ring) - 1, 4):
                a, b = ring[index], ring[(index + 1) % len(ring)]
                t = (track_split - a[2]) / (b[2] - a[2])
                ring.insert(index + 1, (mix(a[0], b[0], t), mix(a[1], b[1], t), track_split))
            if abs(x) > .550:
                # At fore f, the inner edge of the yawed belt is
                # hub_x - half_width / cos(yaw) - (f - axle) * tan(yaw).
                # Rock about the axle leaves that belt-width plane intact.
                cos_yaw, tan_yaw = .965926, .267949  # 15 degrees
                for index, (lateral, fore, height) in enumerate(ring):
                    inside = .970 - .195 / cos_yaw - (fore - FRONT_AXLE) * tan_yaw - .010
                    relief = profile(((track_split, 1), (-.100, 0)), height)
                    lateral = mix(lateral, max(-inside, min(lateral, inside)), relief)
                    ring[index] = (lateral, fore, height)
        rings.append(ring)
    # A narrow highlight on the upper roll defines the edge of the satin fascia.
    if size.tracks:
        solid = Solid()
        sections = [solid.loop(ring) for ring in rings]
        split_roles = roles[:5] + (roles[4],) + roles[5:] + (roles[-1],)
        for a, b in zip(sections, sections[1:]):
            for i, role in enumerate(split_roles):
                j = (i + 1) % len(a)
                solid.face((a[i], a[j], b[j], b[i]), role)
        for end in (sections[0], sections[-1]):
            solid.face([*end[:6], end[-1]], "matte")
            solid.face(end[5:], "matte")
        solid.emit("body", "front_step_and_fog_cheeks")
    else:
        sweep("body", "front_step_and_fog_cheeks", rings, roles)


def underbody(size):
    rings = []
    for y, w, z in ((size.rear + .17, .428, -.412), (size.rear + .49, .461, -.563),
                    (-.92, .482, -.605), (.67, .482, -.605),
                    (1.49, .463, -.593), (2.12, .443, -.521)):
        rings.append([(-w, y, z + .060), (-w + .027, y, z + .008),
                      (-w + .055, y, z), (w - .055, y, z),
                      (w - .027, y, z + .008), (w, y, z + .060),
                      (w - .028, y, z + .125), (-w + .028, y, z + .125)])
    sweep("body", "undertray", rings,
          ("matte",) * 8)


def tailgate():
    # The first ring backs the shut line; the paint stops before the lamp's
    # inboard edge at x=.711. The retained window sill sits at z=.519.
    layers = (
        (.696, .323, .037, GATE + .071),
        (.708, .321, .031, GATE + .010),
        (.699, .316, .029, GATE - .003),
        (.686, .307, .024, GATE - .014),
    )
    rings = [[(x, y + .008 * (abs(x) / w) ** 2 + .021 * max(0, -z / h),
               .184 + z) for x, z in chamfered_rect(w, h, cut)]
             for w, h, cut, y in layers]
    loft("rear", "tailgate_pressing", rings, ("matte", "gloss", "paint"))
    for side, name in ((-1, "left"), (1, "right")):
        # Narrow dark link behind the lens lip. It closes the joint behind the
        # painted quarter with room for the .020 m pocket depth.
        loft("rear", name + "_tailgate_return", [
            [(side * x, y + dy, z) for x, dy, z in (
                (.665, 0, -.022), (.812, .027, -.019), (.848, .061, .042),
                (.856, .060, .379), (.820, .031, .492), (.697, .010, .504))]
            for y in (GATE + .062, GATE + .119)
        ], ("matte",))


def spare():
    # Keep the cover's full radius on the dark wrap and carry that wrap
    # across the rear face to the edge of the smaller painted pressing.
    radius = .389
    cols = (-1, -.94, -.80, -.65, -.44, -.23, -.083, 0,
            .083, .23, .44, .65, .80, .94, 1)
    # Each station gives height, rear depth, lower-dish relief and the
    # face role above it. The shelf descends sharply into the lower dish.
    rows = (
        (-.994, -.322, 0, "matte"), (-.957, -.328, 0, "matte"), (-.882, -.334, 0, "matte"),
        (-.800, -.339, 0, "paint"), (-.720, -.344, .006, "paint"), (-.600, -.348, .016, "paint"),
        (-.460, -.350, .048, "paint"), (-.320, -.350, .069, "paint"), (-.205, -.350, .086, "paint"),
        (-.120, -.350, .088, "paint"), (-.060, -.348, .050, "paint"), (.025, SPARE_REAR_DEPTH, 0, "paint"),
        (.095, SPARE_REAR_DEPTH, 0, "paint"), (.260, SPARE_REAR_DEPTH, 0, "paint"), (.420, -.348, 0, "paint"),
        (.645, -.341, 0, "matte"), (.793, -.336, 0, "matte"), (.926, -.329, 0, "matte"), (.994, -.322, 0, "matte"),
    )
    solid = Solid()
    rings = []
    for height, depth, scoop, _ in rows:
        span = radius * sqrt(1 - height ** 2)
        # Broaden the crescents toward the center while keeping each rise
        # change smaller than the spacing to the next row.
        rise = {-.800: .038, -.720: .022, .645: -.069}.get(height, 0)
        points = []
        for u in cols:
            fade = clamp((.92 - abs(u)) / .43)
            shelf = fade * fade * (3 - 2 * fade)
            roll = .014 * u * u * (1 - height * height)
            taper = clamp((.66 - abs(u)) / .43)
            centre = taper * taper * (3 - 2 * taper)
            points.append((span * u, GATE + depth + roll + scoop * shelf,
                           SPARE_HEIGHT + radius * height + rise * centre))
        rings.append(solid.loop(points))

    centre_col = len(cols) // 2
    finger_row, shelf_row = 8, 10
    for i, (a, b) in enumerate(zip(rings, rings[1:])):
        for j in range(len(cols) - 1):
            if i == finger_row and centre_col - 2 <= j < centre_col + 2:
                continue
            if i == shelf_row and centre_col - 1 <= j < centre_col + 1:
                continue
            role = rows[i][3]
            if i == shelf_row and max(abs(cols[j]), abs(cols[j + 1])) <= .65:
                role = "matte"
            solid.face((a[j], b[j], b[j + 1], a[j + 1]), role, smooth=True)
            if i == shelf_row and max(abs(cols[j]), abs(cols[j + 1])) <= .80:
                solid.crease(b[j], b[j + 1])

    for row, half_cols, sections, floor in (
        (finger_row, 2, ((.92, .95, .004, "paint"), (.74, .80, .036, "matte")), "matte"),
        (shelf_row, 1, ((.88, .93, .003, "matte"), (.60, .71, .022, "matte"),
                        (.44, .56, .024, "matte")), "gloss"),
    ):
        a, b = rings[row:row + 2]
        cut = slice(centre_col - half_cols, centre_col + half_cols + 1)
        spare_pocket(solid, a[cut] + b[cut][::-1], sections, floor)

    perimeter = ([r[0] for r in rings] + rings[-1][1:]
                 + [r[-1] for r in reversed(rings[:-1])]
                 + list(reversed(rings[0][1:-1])))
    shoulders = [perimeter]
    for r, depth in ((.430, -.338), (.440, -.320), (.447, -.278), (.447, -.168),
                     (.440, -.086), (.406, -.045), (.361, -.014)):
        band = []
        for station, i in enumerate(perimeter):
            x, _, z = solid.points[i]
            dz = z - SPARE_HEIGHT
            # Shallow moulded relief on the visible sidewall. Keep its
            # maximum radius on the two neighboring full-radius rails.
            texture = .0016 * (station % 2) if depth == -.086 else 0
            scale = (r - texture) / hypot(x, dz)
            band.append((x * scale, GATE + depth, SPARE_HEIGHT + dz * scale))
        shoulders.append(solid.loop(band))
    for i, (a, b) in enumerate(zip(shoulders, shoulders[1:])):
        solid.band(a, b, "gloss" if i == 1 else "matte", smooth=True)
    for a, b in zip(perimeter, perimeter[1:] + perimeter[:1]):
        solid.crease(a, b)
    solid.face(reversed(shoulders[-1]), "matte")
    solid.emit("rear", "spare_cover")

    loft("rear", "spare_carrier", [
        [(x, GATE + depth, SPARE_HEIGHT + z)
         for x, z in chamfered_rect(w, h, .028)]
        for w, h, depth in ((.107, .149, -.057), (.129, .157, -.035),
                            (.123, .149, .035))
    ], ("matte", "gloss"))


def spare_pocket(solid, opening, sections, floor):
    outline = [solid.points[i] for i in opening]
    mid = tuple(sum(point[axis] for point in outline) / len(outline) for axis in range(3))
    previous = opening
    for width, height, depth, role in sections:
        loop = solid.loop([
            (mix(mid[0], x, width), mix(mid[1], y, height) + depth, mix(mid[2], z, height))
            for x, y, z in outline
        ])
        solid.band(previous, loop, role, smooth=role == "paint")
        previous = loop
    solid.face(previous, floor)


def rear_bumper(size, trace):
    rear = REAR
    # Break the ledge into an upper tread, a hollow-looking gloss band, and a
    # lower dark valance. The original receiver occupies the open lower centre.
    for sign, name in ((-1, "left"), (1, "right")):
        rings = []
        for x, depth in ((.078, -.002), (.173, 0), (.408, .005), (.568, .014)):
            rings.append([(sign * x, rear + y + depth, z) for y, z in (
                (.161, -.174), (.034, -.174), (.015, -.188),
                (.016, -.218), (.039, -.231), (.051, -.280),
                (.043, -.342), (.067, -.397), (.126, -.428), (.191, -.379),
            )])
        sweep("rear", name + "_center_step", rings,
              ("matte", "gloss", "matte", "matte", "matte", "matte",
               "matte", "matte", "matte", "matte"))
        tread_pad("rear", name + "_bumper_tread", sign * .376, rear + .087,
                  -.168, .172, .052, axis="y")

        corner = Solid()
        lip = trace[0][0] + size.stretch
        if size.tracks:
            # Leave the lateral pod sweep behind the toe; the centre tread
            # bridges at x=.489, inside the swept inner belt.
            path = ((.489, 0), (.535, .12), (.728, .38), (.835, .48),
                    (.903, .56), (.950, .73), (.994, .90), (1.016, 1))
        else:
            path = ((.542, 0), (.664, .025), (.781, .065), (.861, .18),
                    (.923, .27), (.968, .53), (1.000, .79), (1.027, 1))
        rings = []
        for x, t in path:
            section = []
            for dx, z, inner in (
                (-.083, .008, True), (-.017, .006, False), (.003, -.016, False),
                (.005, -.065, False), (.005, -.204, False), (-.003, -.261, False),
                (-.015, -.355, False), (-.045, -.425, False),
                (-.116, -.439, True), (-.149, -.380, True),
            ):
                if size.tracks:
                    limit = lip - .024 if x <= .49 else -2.695
                    outer = mix(REAR + .015, -2.725, clamp((x - .489) / .30))
                    y = mix(outer, max(outer + .006, limit), t)
                    if inner and x > .49:
                        y = min(y + .028, -2.695)
                else:
                    clearance = (size.last_axle + size.stretch + .50 * (z - size.rear_bump)
                                 - hypot(size.radius, size.half_width) * sqrt(1.25))
                    limit = min(lip - .016, clearance - .023)
                    outer = min(REAR + .012, limit - .068)
                    y = mix(outer, limit, t)
                    if inner:
                        y = min(y + .047, limit)
                section.append((sign * (x + dx), y, z + .038 * t * max(0, -z / .44)))
            rings.append(corner.loop(section))

        roles = ("matte", "gloss", "matte", "matte", "matte",
                 "matte", "matte", "matte", "matte", "matte")
        corner.face(rings[0], "matte")
        for i, (a, b) in enumerate(zip(rings, rings[1:])):
            for j, role in enumerate(roles):
                k = (j + 1) % len(roles)
                face = (a[j], a[k], b[k], b[j])
                if i == 3 and j == 3:
                    reflector(corner, face, sign)
                else:
                    corner.face(face, role)
        corner.face(reversed(rings[-1]), "matte")
        corner.emit("rear", name + "_bumper_corner")

        if not size.tracks:
            mud_flap(size, trace, sign, name)


def reflector(solid, outer, side):
    centre = tuple(sum(solid.points[i][axis] for i in outer) / 4 for axis in range(3))
    a = outer
    for scale, setback, role in ((.90, .003, "matte"), (.74, .011, "gloss"),
                                  (.69, .014, "matte")):
        b = solid.loop([(mix(centre[0], x, scale) - side * setback * .69,
                         mix(centre[1], y, scale) + setback * .70,
                         mix(centre[2], z, scale))
                        for x, y, z in (solid.points[i] for i in outer)])
        solid.band(a, b, role)
        a = b
    solid.face(a, "ruby")


def mud_flap(size, trace, side, name):
    """Bolt the rear mud flap directly into the solid underside of the rear bumper corner.

    Top stations embed inside the bumper corner volume (x in [0.76, 1.02], z in [-0.24, -0.38])
    and the lower flap drops cleanly behind the height-dependent full-bump 31-deg tire envelope
    without sticking outboard of the bumper corner or floating behind the body (#1280).
    """
    lip = trace[0][0] + size.stretch
    turn_radius = hypot(size.radius, size.half_width)
    # Height-dependent worst-case rear tyre envelope across rest..full-bump and 31 deg rear steer.
    cos_yaw, sin_yaw = .857167, .515038

    def bumper_front_local(z):
        clearance = (size.last_axle + size.stretch + .50 * (z - size.rear_bump)
                     - turn_radius * sqrt(1.25))
        return min(lip - .016, clearance - .023)

    def tyre_back_local(z):
        best = -1e9
        for k in range(9):
            hub = mix(size.hub, size.rear_bump, k / 8)
            dz = abs(z - hub)
            if dz < size.radius:
                best = max(best, sqrt(size.radius ** 2 - dz ** 2) * cos_yaw + size.half_width * sin_yaw)
        return (size.last_axle + size.stretch) - best if best > -1e8 else -1e9

    # Top two stations bury cleanly inside the solid rear bumper corner (z in [-0.22, -0.39]);
    # lower two stations hang cleanly below the bumper corner valance.
    drop = .135 if size.radius > .60 else .095
    rings = []
    for z, half_w, thickness, inset_x in (
        (-.235, .112, .018, .000),
        (-.365, .118, .015, .002),
        (-.365 - drop * .55, .114, .012, .008),
        (-.365 - drop, .102, .010, .016),
    ):
        # Keep the mounting flange buried inside the bumper corner and strictly clear of the tire
        # and behind/flush with the rear bumper outer face (REAR + 0.022).
        front_edge = min(bumper_front_local(z) - .016, tyre_back_local(z) - .022)
        station = max(REAR + .024, front_edge)
        # Flush with the outer cheek of the rear bumper corner (x <= 1.022), centered well under it.
        centre = .902 - inset_x
        rings.append([(side * (centre + x), station + fore, z)
                      for x, fore in chamfered_rect(half_w, thickness, .008)])
    sweep("rear", name + "_mud_flap", rings, ("matte",) * 8)


def batch_roles(objects):
    """Reduce GLB node and accessor overhead while keeping the rear pivot."""
    groups = {}
    for obj in objects:
        group, role, _ = obj.name.split("__")
        groups.setdefault((group, role), []).append(obj)
    for (group, role), sources in groups.items():
        name = f"{group}__{role}__exterior"
        mesh = bpy.data.meshes.new(name)
        combined = bmesh.new()
        for obj in sources:
            combined.from_mesh(obj.data)
        combined.to_mesh(mesh)
        combined.free()
        mesh.materials.append(material(role))
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        for source in sources:
            data = source.data
            bpy.data.objects.remove(source, do_unlink=True)
            bpy.data.meshes.remove(data)


def build(build_id: str):
    """Create and link one configuration in the active Blender scene."""
    size = SIZES[build_id]
    scene = bpy.context.scene
    existing = set(scene.objects)
    traces = (arch(size, True), arch(size, False))
    side_panels(size, traces)
    hood(size)
    window_seats(size)
    front_bumper(size)
    for side, name in ((-1, "left"), (1, "right")):
        wheel_surround(size, traces[0], side, name + "_front", True)
        wheel_surround(size, traces[1], side, name + "_rear", False)
        rocker(size, traces, side, name)
    underbody(size)
    tailgate()
    spare()
    rear_bumper(size, traces[1])
    batch_roles([obj for obj in scene.objects if obj not in existing])
    emit_anchors(
        build_id,
        stretch=size.stretch,
        bumper_face_y=FRONT_BUMPER_FACE_Y + profile(FRONT_BUMPER_FACE, -.26),
        spare_rear_y=GATE + SPARE_REAR_DEPTH,
    )
