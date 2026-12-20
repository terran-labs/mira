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
BROW = (
    (0.70, 0.009), (0.75, 0.018), (BEND, 0.020),
    (SIDE_START - 0.034, 0.002), (SIDE_START + 0.023, -0.037),
)


def _surface(u, z, depth):
    """Unroll the curved shoulder so the optics and moulding use one seat."""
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


def _band(face, role, outer, inner):
    for i in range(len(outer)):
        j = (i + 1) % len(outer)
        face(role, (outer[i], outer[j], inner[j], inner[i]))


def _housing(face):
    # The two middle rings keep the stock exposed lip and upper seal fit.
    rims = (
        (0.719, SIDE_START + 0.037, 0.039, 0.470, 0.021, -0.038),
        (0.711, SIDE_START + 0.043, 0.032, 0.486, 0.024, -0.011),
        (0.718, SIDE_START + 0.043, 0.036, 0.484, 0.024, 0.013),
        (0.731, SIDE_START + 0.031, 0.050, 0.464, 0.019, 0.018),
        (0.738, SIDE_START + 0.018, 0.059, 0.451, 0.013, 0.002),
    )
    columns = (0, 0.035, 0.11, 0.28, 0.49, 0.66, 0.79, 0.94, 1)
    heights = (0, 0.43, 0.84, 1)

    def station(u, z, depth, height, high):
        flank = _unit((u - SIDE_START + 0.035) / 0.041)
        if flank == 0 or height not in (0.84, 1):
            return _surface(u, z, depth)
        if height == 0.84:
            z = _mix(z, min(0.40, high - 0.008), flank)
        x0, y, _ = _surface(u, z, 0)
        d = y - GATE
        if d < 0.069:
            crease = _mix(0.907, 0.9145, _unit((d - 0.031) / 0.038))
        else:
            crease = _mix(0.9145, 0.9325, _unit((d - 0.069) / 0.050))
        paint = crease - (z - 0.40) * (0.77 if z > 0.40 else 0.27)
        shoulder = min(_unit((z - 0.375) / 0.025), _unit((0.465 - z) / 0.030))
        fit = (paint + 0.005 - x0) * shoulder
        x, y, z = _surface(u, z, depth)
        return (x + max(0.004 if height == 0.84 else 0, fit) * flank, y, z)

    def grid(left, right, bottom, top, radius, depth, lens=False):
        rows = [[] for _ in heights]
        for t in columns:
            u = _mix(left, right, t)
            edge = min(radius, u - left, right - u)
            rounding = radius - sqrt(max(0, radius**2 - (radius - edge)**2))
            low = bottom + rounding
            high = top + _hermite(BROW, u) - rounding
            for row, height in zip(rows, heights):
                # The opaque smoked face bows into the recess. Keep its rim,
                # side return and D-post seat on their existing datums.
                dish = 0.006 * sin(pi * t) * sin(pi * height) if lens else 0
                row.append(station(u, _mix(low, high, height), depth - dish, height, high))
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


# Height stations for the two waisted edges of the light guide. Each row is
# height, inboard edge, outboard edge. End stations turn across the pocket.
GUIDE = (
    (0.088, 0.745, 0.860), (0.095, 0.742, 0.865),
    (0.192, 0.742, 0.864), (0.222, 0.755, 0.851),
    (0.310, 0.756, 0.851), (0.337, 0.744, 0.866),
    (0.424, 0.745, 0.866), (0.432, 0.752, 0.860),
)


def _guide_loop(inset, depth):
    def point(i, side):
        z, left, right = GUIDE[i]
        if i < 2:
            z += inset
        elif i >= len(GUIDE) - 2:
            z -= inset
        return _surface(left + inset if side == 0 else right - inset, z, depth)

    return [point(i, 1) for i in range(len(GUIDE))] + [
        point(i, 0) for i in reversed(range(len(GUIDE)))
    ]


def _inlay(face, role, outline, base, top):
    outer = [_surface(u, z, base) for u, z in outline]
    middle_u = sum(u for u, _ in outline) / len(outline)
    middle_z = sum(z for _, z in outline) / len(outline)
    inner = [_surface(_mix(middle_u, u, 0.81), _mix(middle_z, z, 0.97), top) for u, z in outline]
    face(role, outer[::-1])
    _band(face, role, outer, inner)
    face(role, inner)


def _rect(left, right, bottom, top):
    return ((left, bottom), (right, bottom), (right, top), (left, top))


def _blade(face, foot, shoulder, ridge, tilt):
    """A canted silver ridge in a dark, bevelled reflector body."""
    base = [_surface(u, z, -0.008) for u, z in _rect(*foot)]
    bevel = [_surface(u, z, 0.010) for u, z in _rect(*shoulder)]
    cap = [
        _surface(u, z, 0.016 + tilt * (1 if i in (1, 2) else -1))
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
           (0.790, 0.817, 0.151, 0.387),
           (0.794, 0.815, 0.156, 0.382),
           (0.800, 0.810, 0.164, 0.376), 0.002)
    _blade(face,
           (0.774, 0.834, 0.118, 0.143),
           (0.778, 0.831, 0.121, 0.140),
           (0.782, 0.827, 0.126, 0.136), -0.001)

    # A separate side retroreflector follows the corner without brake emission.
    u = SIDE_START - 0.035
    side = (
        (u, 0.149), (u + 0.004, 0.141), (u + 0.026, 0.151),
        (u + 0.030, 0.161), (u + 0.030, 0.348),
        (u + 0.026, 0.357), (u + 0.004, 0.369), (u, 0.363),
    )
    _inlay(face, "ruby", side, -0.003, 0.014)

    # Three wider tooling ribs leave the triangles for the blade bevels.
    for z in (0.071, 0.449, 0.461):
        left, right = (0.755, 0.857) if z > 0.46 else (0.748, 0.861)
        profile = ((z, -0.003), (z + 0.002, 0.007), (z + 0.005, -0.003))
        a = [_surface(left, h, d) for h, d in profile]
        b = [_surface(right, h, d) for h, d in profile]
        face("matte", a)
        face("gloss", (b[0], b[1], a[1], a[0]))
        face("matte", (b[1], b[2], a[2], a[1]))
        face("matte", (b[2], b[0], a[0], a[2]))
        face("matte", b[::-1])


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
