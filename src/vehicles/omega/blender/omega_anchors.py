"""Static vehicle-local datums for the Omega geometry export.

Runtime datums here use game axes (+Y up, +Z aft). Convert to Blender when
creating an Empty. The exporter reads the inverse transform and writes final
build coordinates to anchors.json. The rear mesh shift never acts on these
unparented markers.
"""

from math import hypot

import bpy


# omegaChassis.ts OMEGA_BUILDS at default omegaTireScale and
# omegaSuspensionLift. Values are outset, lift, total travel, and the
# front/rear arch caps less tyre radius, before the .002 m runtime margin.
RUNNING_GEAR = {
    "standard": (.02, .06, .24, (-.408, -.366)),
    "behemoth": (.26, .26, .34, (-.561, -.554)),
    "tracks": (.04, .15, .28, (float("inf"), float("inf"))),
    "leviathan": (.06, .10, .26, (-.446, -.439)),
}


def hub_datums(build_id):
    """The rig's constructor pose at half travel, before contact or tuning."""
    outset, lift, travel, arch_limits = RUNNING_GEAR[build_id]
    half_track = .93 + outset
    mid_travel = travel / 2
    bump = -.48 - lift + mid_travel
    axles = [("Front", -1.600, arch_limits[0]), ("Rear", 1.694, arch_limits[1])]
    if build_id == "leviathan":
        axles.append(("Third", 2.784, arch_limits[1]))
    return {
        f"hub{axle}{side}": (sign * half_track, min(bump, cap - .002) - mid_travel, z)
        for axle, z, cap in axles
        for side, sign in (("Left", -1), ("Right", 1))
    }


def front_lens_datums():
    """Two surface points in the retained stockHardware.ts lights."""
    # The head strip's .014 m outer face at the y=2.30 sweep station.
    # dIn(.143) uses Hermite slopes (-.002/.30, .016/.27) over .03 to .20.
    t = (.143 - .03) / .17
    inset = ((1 - t) ** 2 * t * .17 * (-.002 / .30)
             + t**2 * ((3 - 2 * t) * .006 + (t - 1) * .17 * (.016 / .27)))
    # planSweep's adjacent positive-X normals, from the 2.25 and 2.35 knots.
    a = (.05 / hypot(.05, .095), .095 / hypot(.05, .095))
    b = (.05 / hypot(.05, .090), .090 / hypot(.05, .090))
    nx, ny = a[0] + b[0], a[1] + b[1]
    miter = nx * a[0] + ny * a[1]
    head = (.730 - inset - .014 * nx / miter, .143, -(2.30 - .014 * ny / miter))
    # The centre of the fog glass's outer surface. The box adds .005 m
    # to the lens centre on the .52/.85 outward axis.
    fog_offset = .023 / hypot(.52, .85)
    fog = (.78 + .52 * fog_offset, -.13, -(2.355 + .85 * fog_offset))
    return head, fog


def emit_anchors(build_id, *, stretch, bumper_face_y, spare_rear_y):
    # The variant export does not instantiate the shared lamps. Sample their
    # guide station directly from the authoring surface used by the base export.
    from sculptlamps import _surface

    eye = (-.45, .755, .06)  # omegaBody.ts OMEGA_EYE
    if stretch:
        water_centre, water_half = (0, .22, 1.28), (.78, .66, 2.18)
    else:
        water_centre, water_half = (0, .22, .64), (.78, .66, 1.56)

    points = {
        "ridePosition": eye,
        # Vehicle.ts registers the eye as the shared equipment muzzle because
        # COCKPIT_BELOW_EYE is zero. Omega has no thruster socket.
        "weaponMuzzle": eye,
        "noseLocal": (0, -.26, -2.48),
        "noseBumperSurface": (0, -.26, -bumper_face_y),
        # OmegaBody.rear + .04 and the stock receiver's -2.495 - .045 lip
        # give the same longitudinal station.
        "towHitchLocal": (0, -.34, 2.54 + stretch),
        # Project the retained recovery loop and spare cover limits to the
        # longitudinal axis. These are framing bounds, not camera poses.
        "cameraFrontBodyBound": (0, 0, -(2.525 + .017)),
        "cameraRearBodyBound": (0, 0, -spare_rear_y + stretch),
        # ChaseCamera.ts's Omega roof and symmetric cabin projections. Orbit
        # and chase offsets are computed at runtime from the camera settings.
        "cameraRoofReference": (0, 1.08, 0),
        "cameraCabinFrontReference": (0, 0, -1.9),
        "cameraCabinRearReference": (0, 0, 1.9),
        "cockpitWaterCentre": water_centre,
        "cockpitWaterMin": tuple(c - h for c, h in zip(water_centre, water_half)),
        "cockpitWaterMax": tuple(c + h for c, h in zip(water_centre, water_half)),
        # A scalar in the X component, for the rounded cutout box.
        "cockpitWaterRadius": (.24, 0, 0),
        "rearGlassFoot": (0, .525, 2.305 + stretch),
        "rearGlassHeader": (0, .840, 2.138 + stretch),
        # Displacement per metre of drop, not a position or unit vector.
        "rearGlassTrack": (0, -1, 167 / 315),
    }
    points.update(hub_datums(build_id))

    head, fog = front_lens_datums()
    tail_x, tail_y, tail_z = _surface(.851 - .0085, .310, .014)
    for side, sign in (("Left", -1), ("Right", 1)):
        # effects/lamps.ts beam and the retained physical lens are distinct.
        points[f"headLamp{side}"] = (sign * .84, .14, -2.42)
        points[f"headLens{side}"] = (sign * head[0], head[1], head[2])
        points[f"fogLamp{side}"] = (sign * fog[0], fog[1], fog[2])
        points[f"tailLamp{side}"] = (sign * tail_x, tail_z, -tail_y + stretch)

    collection = bpy.context.scene.collection
    for key, (x, up, aft) in points.items():
        marker = bpy.data.objects.new(f"anchor__{key}", None)
        marker.location = (x, -aft, up)
        collection.objects.link(marker)
