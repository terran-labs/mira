/**
 * Buggy parameters, shared by the Mira buggy and the classic Mars Explorer buggy. Both games
 * used the same settings names and defaults (Mars Explorer Settings.js 92-105, Mira
 * CoreSettings.cs 38-50); slider ranges from Settings.js 926-991.
 */
import { defineParam } from '../../shared/params'
import { definePresets } from '../../shared/presets'

import { buggyCornerDownforce, buggySteerLimit, buggySlide, buggyFollowMax, buggyFollowSmoothing } from '../../shared/previewParams'
export { buggySteerLimit, buggySlide, buggyFollowMax, buggyFollowSmoothing }

export const buggyPower = defineParam({
  id: 'buggy.power', label: 'Power', group: 'Buggy', scope: 'world',
  default: 1, min: 0.5, max: 1.5, step: 0.01,
})
export const buggySpeed = defineParam({
  id: 'buggy.speed', label: 'Speed', group: 'Buggy', scope: 'world',
  default: 30, min: 5, max: 55, step: 0.5,
})
export const buggyTraction = defineParam({
  id: 'buggy.traction', label: 'Traction', group: 'Buggy', scope: 'world',
  default: 1, min: 0.1, max: 1.9, step: 0.01,
})
export const buggyShocks = defineParam({
  id: 'buggy.shocks', label: 'Compression damping', group: 'Buggy', scope: 'world',
  default: 68, min: 20, max: 120, step: 1,
})
/** Defined and synced like the original, but its slider was commented out and nothing reads it. */
export const buggySlip = defineParam({
  id: 'buggy.slip', label: 'Slip', group: 'Buggy', scope: 'world',
  default: 50, min: 20, max: 80, step: 1,
})
/**
 * Labelled "Stability" in the original: how low the centre of gravity sits. The stored value
 * is the original's (-0.1 high to -0.7 low, default -0.4, unchanged on the wire and in saved
 * rooms). The settings show it as -0.3 to +0.3 with 0 at the default and higher meaning more
 * stable, by the owner's request of 16 November 2026. "(weight)" keeps it apart from the
 * separate Stability assist.
 */
export const buggyCG = defineParam({
  id: 'buggy.cg', label: 'Stability (weight)', group: 'Buggy', scope: 'world',
  default: -0.4, min: -0.1, max: -0.7, step: 0.01, display: { offset: -0.4, scale: -1 },
})
/** Only the unused "new physics" path reads this (Buggy.js 337). Kept for parity. */
export const buggyAWD = defineParam({
  id: 'buggy.awd', label: 'All wheel drive', group: 'Buggy', scope: 'world',
  default: true,
})
export const buggySmartSuspension = defineParam({
  id: 'buggy.smartSuspension', label: 'Smart suspension', group: 'Buggy', scope: 'world',
  default: true,
})
export const buggyFlightDrag = defineParam({
  id: 'buggy.flightDrag', label: 'Flight drag', group: 'Buggy', scope: 'world',
  default: 300, min: 50, max: 550, step: 1,
})
export const buggyFlightAgility = defineParam({
  id: 'buggy.flightAgility', label: 'Flight agility', group: 'Buggy', scope: 'world',
  default: 1, min: 0.5, max: 1.5, step: 0.01,
})
/**
 * How the wings turn the buggy's motion toward its nose (the label lists the choices; the
 * settings panel shows them as buttons).
 * 0 Classic: Mira. From the first instant the wings are open, all of the buggy's speed points
 *   along its nose, whichever way it was moving.
 * 1 Catch: for the first second and a half after the wings open, the motion swings round to
 *   the nose at a rate that starts gentle and builds, so a buggy that was falling or sliding
 *   sweeps into flight instead of snapping. After that it is Classic.
 * 2 Glide: the wings always turn the motion at a rate that grows with speed, as lift does, so
 *   the buggy carves and slips through turns, loses speed climbing and gains it diving.
 */
export const buggyFlightModel = defineParam<number>({
  id: 'buggy.flightModel', label: 'Wing flight: 0 Classic, 1 Catch, 2 Glide', group: 'Buggy', scope: 'world',
  default: 1, min: 0, max: 2, step: 1,
})
/** "Stall blending": keep some sideslip in flight instead of snapping velocity to the nose. */
export const buggyFlightSlip = defineParam({
  id: 'buggy.flightSlip', label: 'Stall blending', group: 'Buggy', scope: 'world',
  default: true,
})
/**
 * Aerodynamic nose-down stall recovery authority with wings deployed (#687). Scales the smooth,
 * physics-simulated pitching moment that drops the nose into a recovery dive whenever forward
 * airspeed falls below flying speed, then fades cleanly to 0 once locked-in flight resumes.
 */
export const buggyStallPitch = defineParam({
  id: 'buggy.stallPitch', label: 'Stall nose-down recovery', group: 'Buggy', scope: 'world',
  default: 1, min: 0, max: 2, step: 0.05,
})
/** "Powered loops": the nose speed boost also applies at full stick. */
export const buggyFlightLooPower = defineParam({
  id: 'buggy.flightLooPower', label: 'Powered loops', group: 'Buggy', scope: 'world',
  default: false,
})
/**
 * Mira VhiclMe.cs auto brake: with no input at all and speed under 1 m/s, brakes engage, which
 * parks the buggy through the brake drag state. Off gives Mars Explorer's free rolling.
 */
export const buggyIdleHold = defineParam({
  id: 'buggy.idleHold', label: 'Idle hold', group: 'Buggy', scope: 'world',
  default: true,
})

/**
 * Tyre size, as a multiple of the 0.5 m wheel radius (owner's request, 16 November 2026). It is
 * physical: the wheel rays, the ride height and the rolling speed all follow it, and the body
 * rises with the tyres. Width grows at half the rate of the radius, and the wheels move out just
 * far enough that the tyres clear the body and each other. Ground speed and drive force do not
 * change: the hub motors are geared to the tread, so this changes ride and handling, not top
 * speed. It applies live, easing at TYRE_GROW_RATE (MiraBuggy.ts) and lifting the body from the
 * ground contact so a change at speed does not launch it.
 */
export const buggyTyreSize = defineParam({
  id: 'buggy.tyreSize', label: 'Tyre size', group: 'Buggy', scope: 'world',
  default: 1, min: 0.6, max: 3, step: 0.05,
})

// ---- Next-gen tyre model (Mira buggy only; new, not from either original) ----------------

/**
 * Next-gen physics: each wheel holds with static friction up to grip x load, and gives up a
 * fifth of that once it is sliding. Off restores the classic Mira wheel equations
 * (VhiclBuggy.cs 280-332), whose friction is a pure damper on slip speed.
 */
export const buggyNextGen = defineParam({
  id: 'buggy.nextGen', label: 'Next-gen physics', group: 'Buggy', scope: 'world',
  default: true,
})
/** Friction coefficient at low speed: how hard a tyre holds before it lets go. */
export const buggyGrip = defineParam({
  id: 'buggy.grip', label: 'Grip at low speed', group: 'Buggy', scope: 'world',
  default: 1.2, min: 0.3, max: 2, step: 0.01,
})
/**
 * Next-gen aerodynamic downforce with the wheels down, in g at 40 m/s. It grows with speed
 * squared. Off by default: grip at speed is already three times the grip at rest, and with
 * the tail fin on, 0.3 g of it pressed the buggy onto its bump stops hard enough to flip it
 * over a 0.4 m bump at 42 m/s, where the owner wants a clean launch.
 */
export const buggyDownforce = defineParam({
  id: 'buggy.downforce', label: 'Downforce at speed (g)', group: 'Buggy', scope: 'world',
  default: 0, min: 0, max: 1, step: 0.05,
})
/** Speed (m/s) by which grip has gone from its low speed to its high speed value. */
export const buggyGripFade = defineParam({
  id: 'buggy.gripFade', label: 'High speed from (m/s)', group: 'Buggy', scope: 'world',
  default: 30, min: 5, max: 80, step: 1,
})
/** Next-gen regen braking on the reverse key while rolling forward, in g at full key. */
export const buggyRegen = defineParam({
  id: 'buggy.regen', label: 'Regen braking (g)', group: 'Buggy', scope: 'world',
  default: 0.6, min: 0.1, max: 1.2, step: 0.01,
})
/** Next-gen drivetrain drag when coasting off throttle, per second of motor speed. */
export const buggyCoastDrag = defineParam({
  id: 'buggy.coastDrag', label: 'Coast drag', group: 'Buggy', scope: 'world',
  default: 0.2, min: 0, max: 2, step: 0.01,
})
/**
 * Next-gen ride height at speed: the suspension travel (m) the smart suspension lowers to at
 * buggy.speed. Mira used 0.1, which leaves little room before the body hits the ground.
 */
export const buggyRideHeight = defineParam({
  id: 'buggy.rideHeight', label: 'Ride height at speed', group: 'Buggy', scope: 'world',
  // 0.16 m adds 60% more high-speed Baja wheel travel over classic Mira (0.10 m) while keeping CoM low
  // and planted through 30 m/s off-camber corners (#688).
  default: 0.16, min: 0.1, max: 0.4, step: 0.01,
})
/**
 * Next-gen progressive bump stop: extra spring stiffness over the last 0.2 m before the body
 * would hit the ground, in multiples of the main spring at full compression. Paired with
 * hydraulic bump-stop damping (`buggy.bumpDamp`) so hard drops dissipate instead of bouncing (#688).
 */
export const buggyBumpStop = defineParam({
  id: 'buggy.bumpStop', label: 'Bump stop stiffness', group: 'Buggy', scope: 'world',
  default: 0.45, min: 0, max: 2.5, step: 0.05,
})
/**
 * Next-gen rebound damping, as a multiple of compression damping (`buggy.shocks`). Baja shocks
 * run plush high-speed compression bypass and firm rebound (~2.4x) so drops plant cleanly instead of pogo-bouncing (#688).
 */
export const buggyRebound = defineParam({
  id: 'buggy.rebound', label: 'Rebound damping', group: 'Buggy', scope: 'world',
  default: 2.4, min: 1, max: 4, step: 0.1,
})
/**
 * Next-gen friction coefficient for a tyre travelling broadside at speed (slip angle past about
 * 70 degrees). Low values let the buggy slide and tumble on when it lands or spins sideways;
 * set it to the high speed grip to make broadside tyres bite as hard as steering ones.
 */
export const buggySideGrip = defineParam({
  id: 'buggy.sideGrip', label: 'Grip when sideways', group: 'Buggy', scope: 'world',
  default: 0.6, min: 0.1, max: 4, step: 0.05,
})
/**
 * Next-gen counter-steer assist. Steering range shrinks with speed so full lock cannot spin
 * the buggy, which also meant that once the body had slid a few degrees off its direction of
 * travel the front wheels could no longer be pointed back along it, and holding full
 * counter-steer held the slide. With this at 1 the front wheels swing toward the direction of
 * travel once the buggy slides more than a few degrees, and the driver's steering is added to
 * that. Normal cornering is unchanged. 0 is the old behaviour. On by default since 26 November
 * 2026 (the Assisted preset): with it off, counter-steering held a slide instead of ending it.
 */
export const buggySteerFollow = defineParam({
  id: 'buggy.steerFollow', label: 'Counter-steer assist', group: 'Buggy', scope: 'world',
  default: 1, min: 0, max: 1, step: 0.01,
})
/**
 * How much steering input hands the front wheels fully to the driver (owner, 30 November 2026:
 * the counter-steer assist "should not overrule my steering inputs when I am actively steering
 * above 50% left or right input... if I'm steering perhaps 10% left with joystick... blend").
 * The assist fades out linearly as the input rises to this fraction: at 10% input with 0.5 it
 * keeps 80% of its pull, at 50% and above it is gone. 0 never lets the driver override it.
 */
export const buggySteerOverride = defineParam({
  id: 'buggy.steerOverride', label: 'Steering that overrides the assist', group: 'Buggy', scope: 'world',
  default: 0.5, min: 0, max: 1, step: 0.05,
})
/**
 * Shift as a rear handbrake (owner, 30 November 2026: "holding Shift should be more like a rear
 * axle handbrake that allows me to take turns at speed and drift around corners, especially when
 * the throttle is also on"). Above buggy.handbrakeStop the rear wheels keep only this share of
 * their grip, so the tail steps out, while the motor keeps driving the front wheels.
 * Below it Shift is the full four-wheel brake, so it still stops and parks. 0 keeps the old
 * four-wheel brake at every speed. Bots keep the four-wheel brake.
 */
export const buggyHandbrakeGrip = defineParam({
  id: 'buggy.handbrakeGrip', label: 'Handbrake rear grip', group: 'Buggy', scope: 'world',
  default: 0.7, min: 0, max: 1.5, step: 0.05,
})
/**
 * Rear-first service braking with front ABS steering control (#550): when braking without throttle,
 * the rear axle carries full braking load first while the front axle prioritizes lateral steering
 * and uses at most this share of its remaining friction circle for longitudinal braking.
 */
export const buggyFrontBrakeBias = defineParam({
  id: 'buggy.frontBrakeBias', label: 'Front ABS brake share', group: 'Buggy', scope: 'world',
  default: 0.6, min: 0, max: 1, step: 0.05,
})
/** Share of the slide-catching assists (counter-steer, fin, stability) the handbrake takes away while held. */
export const buggyHandbrakeEase = defineParam({
  id: 'buggy.handbrakeEase', label: 'Handbrake eases assists', group: 'Buggy', scope: 'world',
  default: 0.5, min: 0, max: 1, step: 0.05,
})
/** Speed (m/s) below which Shift is the full brake rather than the rear handbrake. */
export const buggyHandbrakeStop = defineParam({
  id: 'buggy.handbrakeStop', label: 'Handbrake below this, full brake (m/s)', group: 'Buggy', scope: 'world',
  default: 4, min: 0, max: 15, step: 0.5,
})
/**
 * Precision creep speed (m/s) when both brake and throttle are held below buggy.handbrakeStop.
 * Instead of locking all four wheels into a dead stop, the buggy crawls smoothly in the
 * commanded direction with tightened steering for docks, ramps and narrow gaps. 0 restores
 * the full four-wheel brake whenever Shift is held below buggy.handbrakeStop.
 */
export const buggyCreepSpeed = defineParam<number>({
  id: 'buggy.creepSpeed', label: 'Creep speed with brake + throttle (m/s)', group: 'Buggy', scope: 'world',
  default: 3, min: 0, max: 10, step: 0.25,
})
/**
 * Steering multiplier applied during brake+throttle precision creep, tightening the turn radius
 * for low-speed maneuvering (capped per axle so wheels stay well clear of 90-degree lock).
 */
export const buggyCreepSteerScale = defineParam<number>({
  id: 'buggy.creepSteerScale', label: 'Creep turn-radius tighten', group: 'Buggy', scope: 'world',
  default: 1.55, min: 1, max: 2, step: 0.05,
})
/**
 * Next-gen rear steering at speed, as a fraction of the Mira rear angle. Mira steers the
 * rear wheels against the fronts at every speed (1), which tightens slow turns but makes the
 * tail step out at speed. Counter-phase rear steer fades out over 8 to 18 m/s into this share:
 * 0 holds the rear wheels straight at speed; negative values (-0.15 default, #2091) steer them
 * slightly with the fronts to plant the rear axle on fast roadways.
 */
export const buggyRearSteerFast = defineParam({
  id: 'buggy.rearSteerFast', label: 'Rear steering at speed', group: 'Buggy', scope: 'world',
  default: -0.15, min: -1, max: 1, step: 0.05,
})
/**
 * Next-gen: the least grip a broadside tyre keeps, as a fraction of its grip at that speed,
 * except just after a landing. A buggy that lands sideways still slides and tumbles on
 * (buggy.sideGrip), but a slide that starts on the ground can be caught. 0 is the old
 * behaviour: any broadside tyre falls to buggy.sideGrip.
 */
export const buggySideHold = defineParam({
  id: 'buggy.sideHold', label: 'Grip kept in a slide', group: 'Buggy', scope: 'world',
  default: 0.5, min: 0, max: 1, step: 0.05,
})
/**
 * Next-gen tail fin: a side force at the tail that grows with speed and turns the buggy to
 * point where it is going, on the ground and in the air. 0 is none.
 */
export const buggyFin = defineParam({
  id: 'buggy.fin', label: 'Tail fin', group: 'Buggy', scope: 'world',
  default: 1, min: 0, max: 3, step: 0.05,
})
/**
 * Whether the tail fin also acts with no wheel on the ground. On, it turns a buggy thrown into
 * the air toward its direction of travel (Sunday 15 November's behaviour), which the owner
 * found disturbing after a crash; off, the fin only helps catch a slide on the ground.
 */
export const buggyFinAir = defineParam({
  id: 'buggy.finAir', label: 'Tail fin in the air', group: 'Buggy', scope: 'world',
  default: false,
})
/**
 * Next-gen stability assist: mild high-speed yaw-rate damping (per second) with the wheels down.
 * Runs gently through normal steering to keep the rear planted on fast roadways (#2091), and
 * eases cleanly when the Shift handbrake is held so deliberate drifts stay effortless.
 */
export const buggyStability = defineParam({
  id: 'buggy.stability', label: 'Stability assist', group: 'Buggy', scope: 'world',
  default: 0.7, min: 0, max: 5, step: 0.1,
})

// ---- Body friction and self righting (26 November 2026) -------------------------------------

/**
 * Friction of the roof: the hull above HULL_CUT (MiraBuggy.ts), the cage and upper body. It
 * combines with the ground by Max, so terrain cannot dilute it. High, so a buggy that lands on
 * its roof grips and tumbles over instead of sliding along like a sled (the owner, 26 November).
 */
export const buggyRoofGrip = defineParam({
  id: 'buggy.roofGrip', label: 'Roof grip', group: 'Buggy', scope: 'world',
  default: 1.5, min: 0, max: 3, step: 0.05,
})
/**
 * Friction of the lower hull, the sides below the roof, averaged with the ground's (Mira's
 * rule): 0.6 is Mira's, 0.8 against terrain. Measured 26 November 2026: lower values do not help
 * a roof landing, they let the buggy skate on its side edge instead of tipping over (at 0.2 it
 * stayed on its roof 4.4 s and 66 m from 30 m/s, against 0.8 s and 20 m at 0.6). The skid plate
 * itself has no friction at all.
 */
export const buggyBodyGrip = defineParam({
  id: 'buggy.bodyGrip', label: 'Body side grip', group: 'Buggy', scope: 'world',
  default: 0.6, min: 0, max: 1.5, step: 0.05,
})
/**
 * Self righting (Mira VB 545-562) pushes an upside down buggy back onto its wheels only while it
 * moves slower than this (m/s). 2.83 is Mira's (speed squared under 8).
 */
export const buggySelfRightSpeed = defineParam({
  id: 'buggy.selfRightSpeed', label: 'Self-right below (m/s)', group: 'Buggy', scope: 'world',
  default: 2.83, min: 0, max: 30, step: 0.01,
})
/**
 * Self righting acts only while the buggy spins slower than this (rad/s). 1.41 is Mira's (spin
 * squared under 2). It is what keeps the push off while a buggy is still tumbling.
 */
export const buggySelfRightSpin = defineParam({
  id: 'buggy.selfRightSpin', label: 'Self-right under spin (rad/s)', group: 'Buggy', scope: 'world',
  default: 1.41, min: 0, max: 10, step: 0.01,
})
export { buggyBumpDamp, buggyRoughGroundAssist, buggySpringRate, buggyTravel } from '../../shared/params'

/**
 * Handling presets (the Handling dropdown in the Buggy settings). Each sets the same settings;
 * the defaults above are Assisted, the first. Measured in the handling report (tools/handling-report.ts),
 * 16 November 2026. Assisted became the default on 26 November 2026 (the owner: Balanced fishtailed
 * and could not be controlled at speed). It differs from Sunday 15 November's Assisted in three
 * values kept as they were: the tail fin does not act in the air, stall blending stays on, and grip
 * at high speed stays 3.3 (at 3, bots on bumpy worlds shook the chase camera twice as hard).
 * "Course change" is in one second at full lock.
 */
export const BUGGY_PRESETS = definePresets('Buggy', [
  {
    name: 'Assisted',
    description: 'The default. Precision high-speed 4WS, a grip-bounded steering cap, counter-steer, tail fin, and mild yaw stability keep fast roadways planted while Shift handbrake still drifts cleanly.',
    values: {
      'buggy.steerFollow': 1, 'buggy.rearSteerFast': -0.15, 'buggy.sideHold': 0.5,
      'buggy.fin': 1, 'buggy.finAir': false, 'buggy.stability': 0.7,
      // Resolve these when selecting or matching the preset, after the room chooses its channel.
      get 'buggy.steerLimit'() { return buggySteerLimit.def.default },
      get 'buggy.slide'() { return buggySlide.def.default },
      get 'buggy.cornerDownforce'() { return buggyCornerDownforce.def.default },
      'buggy.downforce': 0, 'buggy.flightSlip': true, 'buggy.flightModel': 1,
    },
  },
  {
    name: 'Balanced',
    description: 'The default until 26 November. Turns in sharper than it did before the assists, settles itself when you let go of the steering, and nothing acts on it in the air.',
    values: { 'buggy.steerFollow': 0, 'buggy.rearSteerFast': 1, 'buggy.sideHold': 0.5, 'buggy.fin': 0, 'buggy.finAir': false, 'buggy.stability': 1, 'buggy.steerLimit': 2.75, 'buggy.slide': 3.3, 'buggy.cornerDownforce': 0, 'buggy.downforce': 0, 'buggy.flightSlip': true, 'buggy.flightModel': 1 },
  },
  {
    name: 'Planted',
    description: 'Easy to turn at speed and the wheels never steer themselves; a small fin on the ground helps catch a slide, and nothing acts in the air.',
    values: { 'buggy.steerFollow': 0, 'buggy.rearSteerFast': 0.6, 'buggy.sideHold': 0.7, 'buggy.fin': 0.4, 'buggy.finAir': false, 'buggy.stability': 0, 'buggy.steerLimit': 2.5, 'buggy.slide': 3.3, 'buggy.cornerDownforce': 0, 'buggy.downforce': 0, 'buggy.flightSlip': true, 'buggy.flightModel': 1 },
  },
  {
    name: 'Classic',
    description: 'How it drove before the assists (Saturday 14 November): the tail steps out in a turn, and a slide is caught by letting go, not by counter-steering.',
    values: { 'buggy.steerFollow': 0, 'buggy.rearSteerFast': 1, 'buggy.sideHold': 0, 'buggy.fin': 0, 'buggy.finAir': false, 'buggy.stability': 0, 'buggy.steerLimit': 2, 'buggy.slide': 3, 'buggy.cornerDownforce': 0, 'buggy.downforce': 0, 'buggy.flightSlip': false, 'buggy.flightModel': 0 },
  },
  {
    name: 'Direct',
    description: 'No assists at all: the wheels do only what you say and nothing acts in the air. On the ground it drives as Classic does; the wings use stall blending.',
    values: { 'buggy.steerFollow': 0, 'buggy.rearSteerFast': 1, 'buggy.sideHold': 0, 'buggy.fin': 0, 'buggy.finAir': false, 'buggy.stability': 0, 'buggy.steerLimit': 2, 'buggy.slide': 3, 'buggy.cornerDownforce': 0, 'buggy.downforce': 0, 'buggy.flightSlip': true, 'buggy.flightModel': 1 },
  },
])
