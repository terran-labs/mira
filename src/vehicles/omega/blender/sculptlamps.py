"""Omega's shared rear lamps, in Blender metres (+Y forward, +Z up)."""

from math import cos, pi, sin, sqrt

import bpy


# The stock tailAssembly datum. Leviathan's shift belongs to the rear rig.
GATE = -2.390
REAR_FACE = GATE - 0.020
BEND = 0.856
REAR_WIDTH = (
    (-2.305, 0.948), (-2.25, 0.975), (-2.2, 1.008),
    (-2.15, 1.035), (-2.05, 1.070),
)
LOWER_INSET = (
    (-0.1, 0.008), (0.03, 0), (0.2, 0.006), (0.3, 0.016),
    (0.35, 0.026), (0.4, 0.042),
)
UPPER_INSET = (
    (0.4, 0.042), (0.43, 0.072), (0.45, 0.093),
    (0.465, 0.118), (0.53, 0.14), (0.6, 0.16),
)
ROLES = {
    "matte": "tail_pocket",
    "gloss": "tail_lens",
    "ruby": "tail_reflectors",
    "tailguide": "tail_perimeter",
    "silver": "tail_blade",
}


def _mix(a, b, t):
    return a + (b - a) * t


def _unit(t):
    return min(1, max(0, t))


def _hermite(profile, x):
    if x <= profile[0][0]:
        return profile[0][1]
    if x >= profile[-1][0]:
        return profile[-1][1]
    i = next(i for i in range(len(profile) - 1) if x <= profile[i + 1][0])

    def slope(k):
        ax, ay = profile[max(0, k - 1)]
        bx, by = profile[min(len(profile) - 1, k + 1)]
        return (by - ay) / (bx - ax)

    ax, ay = profile[i]
    bx, by = profile[i + 1]
    h = bx - ax
    t = (x - ax) / h
    return (
        (1 - t) ** 2 * ((1 + 2 * t) * ay + t * h * slope(i))
        + t**2 * ((3 - 2 * t) * by + (t - 1) * h * slope(i + 1))
    )


def _inset(z):
    return _hermite(LOWER_INSET if z <= 0.4 else UPPER_INSET, z)


RADIUS = REAR_WIDTH[0][1] - _inset(0.252) - BEND
SIDE_START = BEND + RADIUS * pi / 2
LAMP_MID_Z = 0.260


def _surface(u, z, depth):
    """Keep the original shoulder datum sampled by the exported lamp anchors."""
    angle = min(pi / 2, max(0, (u - BEND) / RADIUS))
    land = max(0, u - SIDE_START)
    sn, cs = sin(angle), cos(angle)
    inset = _inset(z)
    tuck = (inset - _inset(0.252)) * _mix(0.4, 0.96, _unit((u - 0.72) / 0.23))
    x = min(u, BEND) + RADIUS * sn + 0.28 * land - tuck
    y = REAR_FACE + RADIUS * (1 - cs) + land
    shoulder_inset = inset
    if 0.40 < z < 0.53:
        shoulder_inset = min(inset, _mix(_inset(0.4), _inset(0.53), (z - 0.40) / 0.13))
    width = _hermite(REAR_WIDTH, y) + 0.009
    wrap = _unit((y - GATE + 0.022) / 0.015)
    gap = width - shoulder_inset - x
    transition = max(0, 0.012 - abs(gap))
    join = max(0, gap) + transition**2 / 0.048
    brow = _unit((u - 0.868) / 0.016) * _unit((z - 0.40) / 0.026)
    clearance = _mix(max(0, width - inset - x) * wrap, join * wrap**2 * (3 - 2 * wrap), brow)
    return (x + clearance + depth * sn, y - depth * cs, z)


def _optic_surface(u, z, depth):
    """Extrude a fixed plan shape up the lamp, including its quarter return."""
    # Use the anchor's height across the rear face. The side return samples
    # the fuller part of the quarter so the flat lamp edge still covers it.
    datum = _mix(0.310, 0.160, _unit((u - 0.875) / 0.065))
    x, y, _ = _surface(u, datum, depth)
    return (x, y, z)


def _band(face, role, outer, inner):
    for i in range(len(outer)):
        j = (i + 1) % len(outer)
        face(role, (outer[i], outer[j], inner[j], inner[i]))


def _housing(face):
    # Each ring gives the same section to the top and bottom of the moulding.
    # Keep the fore/aft overlap where the back of the lamp seats into the post.
    rims = (
        (0.719, SIDE_START + 0.037, 0.221, 0.021, -0.038),
        (0.711, SIDE_START + 0.043, 0.230, 0.024, -0.011),
        (0.718, SIDE_START + 0.043, 0.228, 0.024, 0.013),
        (0.731, SIDE_START + 0.031, 0.210, 0.019, 0.018),
        (0.738, SIDE_START + 0.018, 0.201, 0.013, 0.002),
    )
    columns = (0, 0.035, 0.11, 0.28, 0.49, 0.66, 0.79, 0.94, 1)
    heights = (-1, -0.46, 0.46, 1)

    def grid(left, right, half_height, radius, depth, lens=False):
        rows = [[] for _ in heights]
        for t in columns:
            u = _mix(left, right, t)
            edge = min(radius, u - left, right - u)
            rounding = radius - sqrt(max(0, radius**2 - (radius - edge)**2))
            for row, height in zip(rows, heights):
                # Equal convexity at both ends keeps the smoked face from
                # skewing its highlight even when viewed from the quarter.
                dish = 0.006 * sin(pi * t) * cos(pi * height / 2) if lens else 0
                z = LAMP_MID_Z + height * (half_height - rounding)
                row.append(_optic_surface(u, z, depth - dish))
        return rows

    def boundary(rows):
        middle = rows[1:-1]
        return rows[0] + [r[-1] for r in middle] + rows[-1][::-1] + [r[0] for r in middle[::-1]]

    grids = [grid(*rim, lens=i == len(rims) - 1) for i, rim in enumerate(rims)]
    loops = [boundary(rows) for rows in grids]
    face("matte", loops[0][::-1])
    # The lower return is a separate dark wall beneath the polished wrap.
    for role, a, b in zip(("matte", "gloss", "gloss", "matte"), loops, loops[1:]):
        _band(face, role, a, b)
    for low, high in zip(grids[-1], grids[-1][1:]):
        for i in range(len(columns) - 1):
            face("gloss", (low[i], low[i + 1], high[i + 1], high[i]), smooth=True)


# Distance below the horizontal centerline, inboard edge, outboard edge.
# Mirror these stations for identical returns, straight uprights and waist.
GUIDE_HALF = (
    (0.172, 0.745, 0.860), (0.165, 0.742, 0.865),
    (0.070, 0.742, 0.865), (0.050, 0.756, 0.851),
)


def _guide_loop(inset, depth):
    def edge(outboard):
        low = []
        for i, (height, left, right) in enumerate(GUIDE_HALF):
            u = right - inset if outboard else left + inset
            z = LAMP_MID_Z - height + (inset if i < 2 else 0)
            low.append(_optic_surface(u, z, depth))
        return low + [_mirror_z(point) for point in reversed(low)]

    return edge(True) + list(reversed(edge(False)))


def _mirror_z(point):
    x, y, z = point
    return (x, y, 2 * LAMP_MID_Z - z)


def _inlay(face, role, outline, base, top):
    outer = [_optic_surface(u, z, base) for u, z in outline]
    middle_u = sum(u for u, _ in outline) / len(outline)
    middle_z = sum(z for _, z in outline) / len(outline)
    inner = [_optic_surface(_mix(middle_u, u, 0.81), _mix(middle_z, z, 0.97), top) for u, z in outline]
    face(role, outer[::-1])
    _band(face, role, outer, inner)
    face(role, inner)


def _rect(left, right, bottom, top):
    return ((left, bottom), (right, bottom), (right, top), (left, top))


def _blade(face, foot, shoulder, ridge, tilt):
    """A canted silver ridge in a dark, bevelled reflector body."""
    base = [_optic_surface(u, z, -0.008) for u, z in _rect(*foot)]
    bevel = [_optic_surface(u, z, 0.010) for u, z in _rect(*shoulder)]
    cap = [
        _optic_surface(u, z, 0.016 + tilt * (1 if i in (1, 2) else -1))
        for i, (u, z) in enumerate(_rect(*ridge))
    ]
    face("gloss", base[::-1])
    _band(face, "gloss", base, bevel)
    _band(face, "gloss", bevel, cap)
    face("silver", cap)


def _optics(face):
    # The broader optical core is recessed between a polished outside wall
    # and a dark ruby inner facet. In the waist the two sides stay separate.
    rings = [_guide_loop(inset, depth) for inset, depth in (
        (0, 0.013), (0.004, 0.009), (0.017, 0.011), (0.021, 0.016), (0.027, -0.008),
    )]
    for role, a, b in zip(("ruby", "tailguide", "ruby", "gloss", "matte"), rings, rings[1:] + rings[:1]):
        _band(face, role, a, b)

    _blade(face,
           (0.790, 0.817, 0.142, 0.378),
           (0.794, 0.815, 0.147, 0.373),
           (0.800, 0.810, 0.154, 0.366), 0.002)

    def paired_end(role, points):
        face(role, points)
        face(role, [_mirror_z(point) for point in reversed(points)])

    # Identical passive end bars, with a dark chamfer behind each silver face.
    foot = [_optic_surface(u, z, -0.008) for u, z in _rect(0.774, 0.834, 0.115, 0.140)]
    cap = [_optic_surface(u, z, 0.015) for u, z in _rect(0.782, 0.827, 0.124, 0.134)]
    paired_end("gloss", foot[::-1])
    _band(paired_end, "gloss", foot, cap)
    paired_end("silver", cap)

    # A separate side retroreflector follows the corner without brake emission.
    u = SIDE_START - 0.035
    lower = (
        (u, 0.154), (u + 0.004, 0.146), (u + 0.026, 0.156),
        (u + 0.030, 0.166),
    )
    side = lower + tuple((x, 2 * LAMP_MID_Z - z) for x, z in reversed(lower))
    _inlay(face, "ruby", side, -0.003, 0.014)

    # One moulding rib at each end leaves room for the matching upper bar.
    profile = ((0.071, -0.003), (0.073, 0.007), (0.076, -0.003))
    a = [_optic_surface(0.748, h, d) for h, d in profile]
    b = [_optic_surface(0.861, h, d) for h, d in profile]
    paired_end("matte", a)
    paired_end("gloss", (b[0], b[1], a[1], a[0]))
    paired_end("matte", (b[1], b[2], a[2], a[1]))
    paired_end("matte", (b[2], b[0], a[0], a[2]))
    paired_end("matte", b[::-1])


def build(build_id: str):
    """Link the shared lamp meshes into the active scene."""
    if build_id not in ("standard", "behemoth", "tracks", "leviathan"):
        raise ValueError(f"Unknown Omega build: {build_id}")

    parts = {role: [] for role in ROLES}
    for side in (-1, 1):
        def face(role, points, smooth=False):
            if side < 0:
                points = tuple((-x, y, z) for x, y, z in reversed(points))
            parts[role].append((points, smooth))

        _housing(face)
        _optics(face)

    for role, faces in parts.items():
        name = f"rear__{role}__{ROLES[role]}"
        indices = {}
        vertices = []
        polygons = []
        for points, _ in faces:
            polygon = []
            for point in points:
                if point not in indices:
                    indices[point] = len(vertices)
                    vertices.append(point)
                polygon.append(indices[point])
            polygons.append(polygon)
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices, [], polygons)
        for polygon, (_, smooth) in zip(mesh.polygons, faces):
            polygon.use_smooth = smooth
        mesh.update()
        material = bpy.data.materials.get(role)
        if material is None:
            material = bpy.data.materials.new(role)
        mesh.materials.append(material)
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
