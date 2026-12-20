"""Omega interior tooling. All positions are vehicle metres, +Y forward, +Z up."""

from math import cos, sin, tau

import bmesh
import bpy
from mathutils import Vector


SIDES = (("left", -1), ("right", 1))


def mesh(name, points, faces, smooth=(), uv=None):
    data = bpy.data.meshes.new(name)
    data.from_pydata(points, [], faces)
    data.update()
    for index in smooth:
        data.polygons[index].use_smooth = True
    if uv is None:
        # Every loft is a closed solid, including the blind recesses. Mirrored parts
        # use the same sections and need their winding corrected after reflection.
        topology = bmesh.new()
        topology.from_mesh(data)
        bmesh.ops.recalc_face_normals(topology, faces=list(topology.faces))
        topology.to_mesh(data)
        topology.free()
    else:
        layer = data.uv_layers.new(name="UVMap")
        for loop in data.loops:
            layer.data[loop.index].uv = uv[loop.vertex_index]
    role = name.split("__")[1]
    material = bpy.data.materials.get(role)
    if material is None:
        material = bpy.data.materials.new(role)
    data.materials.append(material)
    bpy.context.scene.collection.objects.link(bpy.data.objects.new(name, data))


def loft(name, rings, smooth=False, join_coincident=False):
    width = len(rings[0])
    sides = [
        (start + i, start + (i + 1) % width,
         start + width + (i + 1) % width, start + width + i)
        for start in range(0, (len(rings) - 1) * width, width)
        for i in range(width)
    ]
    first = tuple(reversed(range(width)))
    last = tuple(range((len(rings) - 1) * width, len(rings) * width))
    points = [p for ring in rings for p in ring]
    faces = [*sides, first, last]
    if join_coincident:
        # The rear shoulder rings end at the original floor vertices up front.
        # Share those vertices so the transition closes with triangles.
        unique = list(dict.fromkeys(points))
        index_of = {point: i for i, point in enumerate(unique)}
        faces = [tuple(dict.fromkeys(index_of[points[i]] for i in face)) for face in faces]
        mesh(name, unique, [face for face in faces if len(face) >= 3])
    else:
        mesh(name, points, faces, range(len(sides)) if smooth else ())


def corners(width, height, bevel):
    x, y = width / 2, height / 2
    if not bevel:
        return [(-x, -y), (x, -y), (x, y), (-x, y)]
    return [(-x + bevel, -y), (x - bevel, -y), (x, -y + bevel), (x, y - bevel),
            (x - bevel, y), (-x + bevel, y), (-x, y - bevel), (-x, -y + bevel)]


def box(name, center, size, bevel=0, basis=None):
    x, y, z = center
    width, length, height = size
    to_vehicle = basis if basis else lambda u, v, w: (u, v, w)
    loft(name, [
        [to_vehicle(x + u, y + v, z + offset) for u, v in corners(width, length, bevel)]
        for offset in (-height / 2, height / 2)
    ])


def pocket(name, at, sections):
    """A closed surround whose successive shapes turn inward to form a blind recess."""
    loft(name, [
        [at(u, depth, v) for u, v in corners(width, height, bevel)]
        for depth, width, height, bevel in sections
    ])


def grip(name, points, up, radius):
    path = list(map(Vector, points))
    normal = Vector(up)
    rings = []
    for i, pos in enumerate(path):
        tangent = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
        side = tangent.cross(normal).normalized()
        rings.append([
            pos + radius * (cos(j * tau / 6) * normal + sin(j * tau / 6) * side)
            for j in range(6)
        ])
    loft(name, rings, smooth=True)


def tub_liner(build_id):
    # A folded sill joins a sealed footwell at the front and a shallow cargo pan
    # at the back. The inner floor is the cap of the last ring.
    behemoth = build_id == "behemoth"
    tracks = build_id == "tracks"
    leviathan = build_id == "leviathan"
    rear = -3.58 if leviathan else -2.28
    # Measured sweep extents, in Blender Y (forward positive). Leviathan's
    # aft and middle envelopes meet, so both use a single long recess.
    before, start, end, recess = {
        "standard": (-0.99, -1.13, None, 0.500),
        "behemoth": (-0.81, -0.94, None, 0.550),
        "tracks": (-0.67, -0.77, None, 0.535),
        "leviathan": (-1.01, -1.13, -3.35, 0.610),
    }[build_id]

    def ring(half, back, front, z, front_half, rear_half, shoulder=None,
             front_shoulder=None, front_notch=None, notch_extent=(0.770, 0.779)):
        # Right side from tail to nose. Match its stations on the other side.
        lower = z if shoulder is None else shoulder
        tail_half = rear_half if end is None else half
        side = [(tail_half, back, lower)]
        if end is not None:
            side.append((rear_half, end, lower))
        side.extend([(rear_half, start, lower), (half, before, z)])
        if behemoth:
            side.append((half, 0.70, z))
        if tracks:
            # The rocked pod reaches behind the toe board. Recess the front
            # edge alone, leaving the full-width floor behind the pedal bay.
            front_half, front_z = (front_half, z) if front_shoulder is None else front_shoulder
            side.extend([(half, 0.57, z), (front_half, 0.65, front_z)])
            notch_half = front_half if front_notch is None else front_notch
            notch_end, recovery = notch_extent
            side.extend([(notch_half, 0.750, front_z), (notch_half, notch_end, front_z),
                         (front_half, recovery, front_z)])
        else:
            front_z = z
        side.append((front_half, front, front_z))
        return side + [(-x, y, height) for x, y, height in reversed(side)]

    front_outer, front_inner = {
        "behemoth": (0.560, 0.538),
        "tracks": (0.530, 0.511),
    }.get(build_id, (0.790, 0.744))
    outer = (0.790, rear, 1.07, -0.546, front_outer)
    inner = (0.744, rear + 0.071, 0.980, -0.522, front_inner)
    outer_side = [ring(*outer, recess)]
    inner_side = [ring(*inner, recess - 0.027)]
    if tracks:
        # Recover the wall before the aft tread (y=0.7815) at the lower lip.
        # The raked pad sits farther forward higher up, so the notch can
        # follow the belt toward the nose and narrow across the top.
        for rings, floor, rear_half, low, shelf, above_pad, notch in [
            (outer_side, outer, recess, (0.538, -0.400), 0.560, 0.544, 0.532),
            (inner_side, inner, recess - 0.027, (0.524, -0.398), 0.554, 0.534, 0.518),
        ]:
            rings.append(ring(*floor, rear_half, front_shoulder=low))
            for height, width, notch_extent in [
                (-0.372, shelf, (0.770, 0.779)),
                (-0.354, shelf, (0.773, 0.780)),
                (-0.305, shelf, (0.785, 0.795)),
                (-0.295, above_pad, (0.785, 0.795)),
            ]:
                rings.append(ring(*floor, rear_half, front_shoulder=(width, height),
                                  front_notch=notch, notch_extent=notch_extent))
    has_shoulder = build_id in ("standard", "tracks")
    if has_shoulder:
        # Hold the lower width through the deeper inward swing at mid-height,
        # then flare to the sill. The forward floor vertices are shared.
        outer_side.append(ring(*outer, recess, shoulder=-0.230,
                               front_shoulder=(0.544, -0.150) if tracks else None,
                               front_notch=0.532 if tracks else None,
                               notch_extent=(0.785, 0.795) if tracks else (0.770, 0.779)))
        inner_side.append(ring(*inner, recess - 0.027, shoulder=-0.225,
                               front_shoulder=(0.534, -0.150) if tracks else None,
                               front_notch=0.518 if tracks else None,
                               notch_extent=(0.785, 0.795) if tracks else (0.770, 0.779)))
    loft("tub__cabin__liner", [
        *outer_side,
        ring(0.790, rear, 1.07, 0.439, 0.790, 0.790),
        ring(0.766, rear + 0.022, 1.046, 0.435, 0.766, 0.766),
        *reversed(inner_side),
    ], join_coincident=has_shoulder)


def structure(build_id):
    tub_liner(build_id)

    if build_id == "tracks":
        loft("tub__matte__toe_board", [
            [(-half, back, back_z), (half, back, back_z),
             (half, front, front_z), (-half, front, front_z)]
            for half, back, back_z, front, front_z in [
                (0.542, 0.974, -0.525, 1.084, -0.525),
                (0.557, 0.878, -0.160, 1.095, -0.160),
                (0.775, 0.762, 0.278, 1.110, 0.348),
            ]
        ])
    else:
        lower_half = 0.560 if build_id == "behemoth" else 0.775
        loft("tub__matte__toe_board", [
            [(side * half, y, z) for y, z, half in [
                (0.974, -0.525, lower_half), (1.084, -0.525, lower_half),
                (1.110, 0.348, 0.775), (0.762, 0.278, 0.775),
            ]]
            for side in (-1, 1)
        ])
    # Meet the fixed windscreen sill while keeping the dash clear of the door slots.
    loft("dash__matte__windscreen_cowl", [
        [(x, rear_y, 0.298), (x, 1.118, 0.337),
         (x, 1.118, front_top), (x, rear_y, rear_top)]
        for x, rear_y, rear_top, front_top in [
            (-0.866, 0.687, 0.405, 0.482), (-0.740, 0.637, 0.427, 0.494),
            (0, 0.667, 0.443, 0.494), (0.740, 0.637, 0.427, 0.494),
            (0.866, 0.687, 0.405, 0.482),
        ]
    ])


def dashboard():
    box("dash__cabin__lower_fascia", (0, 0.712, 0.243), (1.60, 0.34, 0.175), 0.035)
    # The passenger pad folds around a deep open shelf. The metallic rail
    # sits on its lower lip, ahead of a darker ribbed back.
    at_shelf = lambda u, d, v: (0.495 + u, 0.563 + d, 0.388 + v)
    pocket("dash__trimlight__passenger_shelf", at_shelf, [
        (0.261, 0.610, 0.183, 0.029), (0.027, 0.610, 0.171, 0.029),
        (0.000, 0.565, 0.135, 0.017), (0.118, 0.486, 0.078, 0.012),
    ])
    box("dash__matte__shelf_back", (0.495, 0.681, 0.388), (0.483, 0.008, 0.075), 0.003)
    box("dash__silver__satin_rail", (0.497, 0.614, 0.343), (0.520, 0.058, 0.012), 0.009)
    for i in range(5):
        box(f"dash__seat__shelf_rib_{i}", (0.495, 0.673, 0.361 + i * 0.012),
            (0.462, 0.006, 0.004))

    # Driver and centre stack share the same rake. A short brow wraps each
    # bezel and drops into its cowl mount at the original forward station.
    for kind, x, y, z, width, height in [
        ("driver", -0.45, 0.4795, 0.435, 0.246, 0.092),
        ("centre", 0.006, 0.496, 0.409, 0.332, 0.145),
    ]:
        def at(u, d, v):
            return (x + u, y + 0.25 * v + d, z + v)

        loft(f"dash__seat__{kind}_hood", [
            [at(u, depth - 0.25 * rise, v + rise) for u, v in corners(w, h, bevel)]
            for depth, w, h, bevel, rise in [
                (0.211, width + 0.025, height * 0.52, 0.012, -0.035),
                (0.085, width + 0.032, height + 0.005, 0.014, -0.016),
                (0.015, width + 0.035, height + 0.036, 0.013, 0),
                (-0.011, width + 0.030, height + 0.026, 0.008, 0),
                (0.013, width + 0.022, height + 0.012, 0.005, 0),
            ]
        ])
        pocket(f"dash__gloss__{kind}_bezel", at, [
            (0.016, width + 0.025, height + 0.019, 0.005),
            (-0.004, width + 0.022, height + 0.017, 0.004),
            (-0.007, width + 0.007, height + 0.007, 0.002),
            (0.005, width + 0.004, height + 0.004, 0.001),
        ])
        for i in range(5):
            # Ribbing on the lower return, clear of the screen opening.
            def below(u, v, w):
                return at(u, v, w - height / 2 - 0.020)

            box(f"dash__cabin__{kind}_rib_{i}", ((i - 2) * 0.042, -0.011, 0),
                (0.037, 0.008, 0.005), basis=below)
        if kind == "centre":
            box("dash__matte__centre_display", (0, 0.001, 0), (width, 0.004, height),
                basis=at)
            # Dark gloss face over the matte backing, leaving a narrow matte
            # border between this polished edge and the surrounding bezel.
            loft("dash__gloss__centre_glass", [
                [at(u, depth, v) for u, v in corners(w, h, 0.004)]
                for depth, w, h in [(0.0, width - 0.010, height - 0.010),
                                    (-0.005, width - 0.014, height - 0.014)]
            ])
    # Keep screen unique to the live driver face. Exporter preserves UV0.
    mesh("dash__screen__driver", [
        (-0.573, 0.468, 0.389), (-0.327, 0.468, 0.389),
        (-0.327, 0.491, 0.481), (-0.573, 0.491, 0.481),
    ], [(0, 1, 2, 3)], uv=[(0, 0), (1, 0), (1, 1), (0, 1)])

    def switch_face(u, depth, v):
        return (0.006 + u, 0.471 + depth + 0.33 * v, 0.282 + v)

    pocket("dash__gloss__switch_tray", switch_face, [
        (0.089, 0.353, 0.052, 0.009), (0.012, 0.368, 0.052, 0.010),
        (-0.002, 0.355, 0.042, 0.008), (0.021, 0.331, 0.030, 0.005),
    ])
    for i in range(6):
        x = (i - 2.5) * 0.046
        role = "bronze" if i == 2 else "seat"
        loft(f"cabin__{role}__rocker_{i}", [
            [switch_face(x + u, depth, v) for u, v in corners(width, height, 0.004)]
            for depth, width, height in [(0.023, 0.042, 0.022), (-0.011, 0.039, 0.019)]
        ])
        mesh(f"cabin__trimlight__rocker_mark_{i}", [
            switch_face(x + u, -0.0125, v + 0.002)
            for u, v in corners(0.014, 0.003, 0)
        ], [(0, 1, 2, 3)], uv=[(0, 0), (1, 0), (1, 1), (0, 1)])
    for label, side in SIDES:
        loft(f"cabin__bronze__switch_dial_{label}", [
            [switch_face(side * 0.157 + radius * cos(i * tau / 8), depth,
                         radius * sin(i * tau / 8)) for i in range(8)]
            for depth, radius in [(0.024, 0.0145), (-0.013, 0.0115)]
        ])
    for label, side in SIDES:
        x = side * 0.785

        def vent(u, d, v):
            # The driver sees the rim ahead of the shelf and its inset slate
            # throat at an angle. Keep the outboard edge inside the glass.
            return (x + u + side * (0.30 * d + 0.12 * v), 0.558 + d - side * 0.32 * u, 0.341 + v)

        pocket(f"dash__bronze__vent_surround_{label}", vent, [
            (0.127, 0.104, 0.218, 0.011), (0, 0.106, 0.213, 0.011),
            (-0.014, 0.074, 0.179, 0.007), (0.035, 0.064, 0.163, 0.006),
        ])
        pocket(f"dash__trimlight__vent_throat_{label}", vent, [
            (0.029, 0.068, 0.170, 0.008), (-0.009, 0.069, 0.171, 0.007),
            (0.022, 0.051, 0.150, 0.005),
        ])
        box(f"dash__matte__vent_back_{label}", (0, 0.022, 0), (0.050, 0.006, 0.148), basis=vent)
        for i in range(3):
            def vane(u, d, v):
                return vent(u + side * 0.25 * (d - 0.008), d, v)

            box(f"dash__cabin__vent_vane_{label}_{i}", ((i - 1) * 0.016, 0.008, 0),
                (0.007, 0.028, 0.140), basis=vane)


def console():
    # Sculpt the console below the lip of the dash, with a tapered handrest
    # and two independent cup wells sunk into the deck.
    loft("cabin__cabin__console_base", [
        [(x, y + v, z) for x, v in corners(width, length, 0.020)]
        for z, y, width, length in [(-0.35, 0.065, 0.264, 1.17),
                                     (0.110, 0.035, 0.316, 1.18),
                                     (0.143, 0.025, 0.300, 1.16)]
    ])
    for label, side in SIDES:
        box(f"cabin__silver__console_rail_{label}", (side * 0.150, 0.033, 0.153),
            (0.018, 1.040, 0.018), 0.004)
    box("cabin__seat__armrest", (0, -0.373, 0.177), (0.271, 0.315, 0.074), 0.033)
    for i, y in enumerate((-0.050, 0.102)):
        def cup_ring(z, radius, square=False):
            result = []
            for j in range(12):
                angle = (j + 0.5) * tau / 12
                u, v = cos(angle), sin(angle)
                scale = (radius / max(abs(u), abs(v))) if square else radius
                result.append((0.064 + u * scale, y + v * scale, z))
            return result

        # The deck overlaps the console cap, with its well floor above the cap.
        loft(f"cabin__matte__cup_{i}", [
            cup_ring(0.138, 0.074, True), cup_ring(0.213, 0.074, True),
            cup_ring(0.213, 0.062), cup_ring(0.158, 0.051),
        ], smooth=True)
    box("cabin__gloss__shifter_socket", (-0.045, 0.355, 0.148), (0.130, 0.190, 0.023), 0.014)
    grip("cabin__matte__shifter_stem", [(-0.055, 0.355, 0.150), (-0.058, 0.332, 0.219),
                                      (-0.057, 0.313, 0.251)], (1, 0, 0), 0.023)
    box("cabin__seat__shifter_grip", (-0.035, 0.307, 0.252), (0.103, 0.078, 0.053), 0.016)
    box("cabin__silver__shifter_insert", (-0.035, 0.307, 0.280), (0.060, 0.034, 0.005), 0.006)
    for role, radius, low, high in [("bronze", 0.037, 0.144, 0.177), ("matte", 0.029, 0.174, 0.180)]:
        loft(f"cabin__{role}__console_dial", [
            [(-0.069 + radius * cos(i * tau / 12), 0.067 + radius * sin(i * tau / 12), z)
             for i in range(12)] for z in (low, high)
        ])


def doors_and_header():
    for label, side in SIDES:
        for row, y0 in enumerate((0.225, -0.645)):
            # The door shoulder rakes out as it rises. The grip pocket sits
            # below it inside the glass drop slot.
            def door(u, d, v):
                return (side * (0.758 + 0.12 * v - d), y0 + u, 0.200 + v)

            def card(u, d, v):
                # Compress only the plain forward end of the front card,
                # starting past the latch. Keep its bevel clear of the vent.
                end_start = 0.260
                if row == 0 and u > end_start:
                    stock_end = 0.813 / 2
                    card_end = 0.525 - y0
                    u = end_start + (u - end_start) * (card_end - end_start) / (stock_end - end_start)
                return door(u, d, v)

            pocket(f"cabin__seat__door_card_{label}_{row}", card, [
                (-0.020, 0.813, 0.456, 0.054), (0.006, 0.813, 0.456, 0.054),
                (0.047, 0.756, 0.401, 0.052), (0.068, 0.719, 0.349, 0.043),
            ])
            pocket(f"cabin__matte__door_pull_{label}_{row}", door, [
                (0.058, 0.410, 0.088, 0.012), (0.096, 0.410, 0.088, 0.012),
                (0.096, 0.363, 0.054, 0.009), (0.073, 0.348, 0.048, 0.008),
            ])
            box(f"cabin__bronze__door_pull_rail_{label}_{row}", (0, 0.096, -0.035),
                (0.353, 0.007, 0.011), 0.003, door)
            box(f"cabin__silver__door_latch_{label}_{row}", (0.196, 0.075, 0.109),
                (0.108, 0.024, 0.023), 0.007, door)
        # Endpoint pads enter the fixed pillar; the centre of the grip is inboard.
        grip(f"cabin__seat__pillar_handle_{label}", [
            (side * 0.841, 0.832, 0.555), (side * 0.798, 0.823, 0.570),
            (side * 0.784, 0.799, 0.617), (side * 0.757, 0.745, 0.731),
            (side * 0.767, 0.732, 0.760), (side * 0.799, 0.740, 0.774),
        ], (0, 1, 0), 0.016)
    # Between the roof bar's forward tip and the fixed mirror housing.
    box("cabin__matte__overhead", (0, 0.649, 0.893), (0.276, 0.051, 0.053), 0.014)
    for i in range(3):
        box(f"cabin__trimlight__overhead_switch_{i}", ((i - 1) * 0.052, 0.639, 0.865),
            (0.027, 0.018, 0.008), 0.004)


def seats_and_pedals():
    for label, side in SIDES:
        for row, (x, y, width) in enumerate(((side * 0.45, -0.23, 0.493),
                                             (side * 0.355, -1.245, 0.574))):
            name = f"{label}_{row}"
            loft(f"cabin__seat__seat_cushion_{name}", [
                [(x + u, y + v + 0.046, z + 0.07 * v) for u, v in corners(w, l, bevel)]
                for z, w, l, bevel in [(-0.286, width - 0.05, 0.420, 0.054),
                                        (-0.212, width, 0.477, 0.068),
                                        (-0.139, width - 0.036, 0.422, 0.066)]
            ], smooth=True)
            box(f"cabin__trimlight__seat_pad_{name}", (x, y + 0.049, -0.138),
                (width - 0.185, 0.337, 0.030), 0.030,
                lambda u, v, w: (u, v, w + 0.07 * (v - y - 0.046)))
            def seat(u, d, h):
                return (x + u, y - 0.264 + d - 0.17 * h, h)

            # Shape the shoulder and waist independently. A recessed front
            # panel and raised wing tips share the backrest's main loft.
            loft(f"cabin__seat__seat_back_{name}", [
                [seat(u, d, h) for u, d in [
                    (-w, -0.076), (w, -0.076), (w, 0.024),
                    (w * 0.79, wing), (w * 0.58, 0.041),
                    (-w * 0.58, 0.041), (-w * 0.79, wing), (-w, 0.024),
                ]]
                for h, w, wing in [(-0.177, width * 0.44, 0.079),
                                      (0.055, width * 0.42, 0.113),
                                      (0.322, width * 0.47, 0.109),
                                      (0.451, width * 0.34, 0.070)]
            ], smooth=True)
            box(f"cabin__trimlight__back_pad_{name}", (0, 0.045, 0.112),
                (width * 0.52, 0.023, 0.403), 0.006, seat)
            box(f"cabin__seat__headrest_{name}", (0, -0.012, 0.531),
                (0.220, 0.108, 0.144), 0.025, seat)
            box(f"cabin__bronze__buckle_{name}", (x - side * (width / 2 + 0.014), y - 0.124, -0.109),
                (0.030, 0.044, 0.072), 0.007)
    for name, x, width, height in [("brake", -0.505, 0.089, 0.061), ("throttle", -0.387, 0.042, 0.111)]:
        grip(f"cabin__matte__{name}_arm", [(x, 0.932, -0.178), (x, 0.859, -0.281),
                                           (x, 0.812, -0.337)], (1, 0, 0), 0.010)
        box(f"cabin__seat__{name}_pad", (x, 0.804, -0.338), (width, 0.020, height), 0.007,
            lambda u, v, w: (u, v + (w + 0.338) * 0.42, w))
        for i in range(3):
            box(f"cabin__silver__{name}_tread_{i}",
                (x, 0.792 + (i - 1) * 0.008, -0.338 + (i - 1) * 0.019),
                (width - 0.017, 0.005, 0.004))


def steering():
    # Use the stock rim centre and axis so the hand animation still grips
    # the wheel and the runtime can rotate this group about its existing pivot.
    rake = 0.42

    def wheel(u, v, depth):
        return (-0.45 + u, 0.16 + v * sin(rake) - depth * cos(rake),
                0.36 + v * cos(rake) + depth * sin(rake))

    around, section = 24, 6
    points = []
    faces = []
    for i in range(around):
        angle = i * tau / around
        for j in range(section):
            profile = j * tau / section
            radius = 0.170 + 0.016 * cos(profile)
            points.append(wheel(radius * cos(angle), radius * sin(angle), 0.016 * sin(profile)))
            first = i * section
            following = (i + 1) % around * section
            next_j = (j + 1) % section
            faces.append((first + j, following + j, following + next_j, first + next_j))
    mesh("steering__seat__wheel_rim", points, faces, range(len(faces)))

    # The padded face follows the shell's outline. Seat its lower rail behind
    # the gloss shoulder to leave a narrow seam and one continuous front pad.
    hub_outline = (
        (-1, -.32), (-.83, -.77), (-.48, -.99), (.48, -.99), (.83, -.77), (1, -.32),
        (1, .42), (.82, .80), (.44, 1), (-.44, 1), (-.82, .80), (-1, .42),
    )

    def hub_profile(sections):
        return [[wheel(u * half_width, centre + v * half_height, depth)
                 for u, v in hub_outline]
                for half_width, half_height, centre, depth in sections]

    loft("steering__gloss__wheel_boss", hub_profile([
        (.060, .049, -.009, -.026), (.077, .057, -.008, .005),
        (.068, .049, -.004, .027),
    ]), smooth=True)
    loft("steering__seat__wheel_boss_pad", hub_profile([
        (.065, .046, -.004, .024), (.061, .043, -.004, .033),
    ]), smooth=True)
    box("steering__cabin__steering_column", (0, 0, -0.171), (0.061, 0.061, 0.320), 0.010, wheel)
    loft("steering__silver__lower_spoke", [
        [wheel(u, end, depth + d) for u, d in corners(width, thickness, bevel)]
        for end, width, thickness, depth, bevel in [
            (-.045, .064, .030, .005, .010), (-.107, .046, .024, -.002, .008),
            (-.168, .040, .018, -.009, .006),
        ]
    ], smooth=True)
    for label, side in SIDES:
        # The first section seats in the hub, the second backs the thumb pad,
        # and the third slips into the rim with a gradual rake and taper.
        loft(f"steering__silver__spoke_{label}", [
            [wheel(side * end, height + v, depth + d)
             for v, d in corners(width, thickness, bevel)]
            for end, height, width, thickness, depth, bevel in [
                (.048, -.008, .058, .030, .008, .010),
                (.110, -.011, .058, .023, .004, .009),
                (.168, -.019, .043, .018, -.008, .006),
            ]
        ], smooth=True)
        box(f"steering__matte__thumb_pad_{label}", (side * 0.093, 0.004, 0.010),
            (0.047, 0.062, 0.014), 0.008, wheel)
        for i, v in enumerate((-0.017, 0.017)):
            box(f"steering__seat__thumb_rocker_{label}_{i}", (side * 0.093, v, 0.019),
                (0.030, 0.012, 0.007), basis=wheel)


def build(build_id: str):
    """Link the interior in the active scene, leaving stock greenhouse and rigs separate."""
    if build_id not in {"standard", "behemoth", "tracks", "leviathan"}:
        raise ValueError(f"Unknown Omega build: {build_id}")
    structure(build_id)
    dashboard()
    console()
    doors_and_header()
    seats_and_pedals()
    steering()
