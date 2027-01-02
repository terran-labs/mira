/**
 * Pure physics helpers for Rey's Hoverboard Carving, Hovercraft Wakeboarding, Precipice Gliding,
 * and Automatic Maglev Landing Cushion (#459).
 *
 * Kept pure (zero Three.js or Rapier imports) so every curve, wake ramp, carving stability
 * bound, and cliff-drop cushion can be exhaustively verified in headless unit tests.
 */

/** Pose only. Use the time to reach the supporting pads, not the time
 * to splash through the water. Losing the line also unwinds the tuck. */
export class WakeGrab {
  private age = 0
  private reach = 0
  weight = 0
  sweep = 0

  reset() { this.age = this.reach = this.weight = this.sweep = 0 }

  step(dt: number, airborne: boolean, gap: number, vy: number, gravity: number) {
    if (!Number.isFinite(dt + gap + vy + gravity) || gravity <= 0) { this.reset(); return }
    dt = Math.max(0, Math.min(.1, dt))
    if (airborne) this.age += dt
    else this.age = 0
    const left = (vy + Math.sqrt(vy * vy + 2 * gravity * Math.max(0, gap))) / gravity
    const hold = this.age > .085 && gap > .12 && left > (this.reach ? .38 : .7)
    this.reach = Math.max(0, Math.min(1, this.reach + dt * (hold ? 3.3 : -3.9)))
    this.weight = this.reach ** 2 * (3 - 2 * this.reach)
    if (hold) this.sweep = Math.sin(Math.min(1, this.age / (this.age + left)) * Math.PI * 1.6 - 1.25)
    else this.sweep *= Math.exp(-4 * dt)
  }
}

export interface WakeSample {
  /** Signed gap to the nearest lip. Negative between the two crests. */
  readonly gap: number
  readonly across: number
  readonly rightX: number
  readonly rightZ: number
  /** Additional water surface elevation (m) from the towing craft's V-shaped stern wake crest. */
  readonly height: number
  /** Local upward slope along Rey's velocity crossing the wake crest (radians-equivalent tan). */
  readonly rampBoost: number
  /** True when Rey is riding inside the wake envelope behind a moving craft on water. */
  readonly inWake: boolean
  /** Signed lateral offset from the tow craft's centerline (m, +right, -left). */
  readonly lateralOffset: number
}

// WakeEdge checks inWake before reading the lip gap, so no sentinel is needed.
function inactiveWake(lateralOffset = 0): WakeSample {
  return { gap: 0, across: 0, rightX: 0, rightZ: 0, height: 0, rampBoost: 0, inWake: false, lateralOffset }
}

/**
 * Synthesize the physical V-shaped stern wake height and ramp boost behind a moving craft
 * (such as a Hovercraft) over water so Rey's energy hoverboard physically rides the wake
 * crest and pops flips off the stern wake!
 */
export function sampleCraftWake(
  reyX: number, reyZ: number,
  reyVx: number, reyVz: number,
  towX: number, towZ: number,
  towVx: number, towVz: number,
): WakeSample {
  if (!Number.isFinite(reyX) || !Number.isFinite(reyZ) || !Number.isFinite(towX) || !Number.isFinite(towZ)
    || !Number.isFinite(towVx) || !Number.isFinite(towVz)) {
    return inactiveWake()
  }
  const towSpeedSq = towVx * towVx + towVz * towVz
  if (!(towSpeedSq >= 4.0) || !Number.isFinite(towSpeedSq)) {
    return inactiveWake()
  }
  const safeReyVx = Number.isFinite(reyVx) ? reyVx : 0
  const safeReyVz = Number.isFinite(reyVz) ? reyVz : 0
  const towSpeed = Math.sqrt(towSpeedSq)
  const fx = towVx / towSpeed
  const fz = towVz / towSpeed
  // Right perpendicular in XZ plane (Y up: right = forward x up = (-fz, fx))
  const rx = -fz
  const rz = fx

  // Vector from tow craft to Rey.
  const dx = reyX - towX
  const dz = reyZ - towZ
  // Distance astern (positive behind the towing craft).
  const astern = -(dx * fx + dz * fz)
  const lateral = dx * rx + dz * rz

  if (!Number.isFinite(astern) || !Number.isFinite(lateral)) return inactiveWake()
  if (astern < 2.2 || astern > 48) return inactiveWake(lateral)

  // Kelvin wake half-angle ~19.5 deg (tan ~ 0.35), widening smoothly behind the stern.
  const crestHalfSpan = 1.6 + astern * 0.33
  const distToCrest = Math.abs(Math.abs(lateral) - crestHalfSpan)
  const crestWidth = 1.15 + astern * 0.045
  const asternFade = Math.max(0, 1 - (astern - 2.2) / 46) * Math.min(1, (astern - 2.2) / 4.0)
  const speedScale = Math.min(1.45, (towSpeed - 2.0) / 14.0)

  // Twin V-crest ridges + subtle center trough so cutting across the wake feels unmistakably crisp.
  const crestBell = Math.exp(-Math.pow(distToCrest / crestWidth, 2))
  const trough = Math.abs(lateral) < crestHalfSpan * 0.7 ? -0.14 * (1 - Math.abs(lateral) / (crestHalfSpan * 0.7)) : 0
  const height = Math.max(0, (crestBell * 0.68 + trough) * asternFade * speedScale)

  // Cutting laterally across a wake crest generates upward ramp launch velocity for flips!
  const across = safeReyVx * rx + safeReyVz * rz
  if (!Number.isFinite(across)) return inactiveWake(lateral)
  const reyLatVel = Math.abs(across)
  const rampBoost = crestBell * asternFade * speedScale * Math.min(1.5, reyLatVel / 7.0)

  return {
    gap: Math.abs(lateral) - crestHalfSpan, across, rightX: rx, rightZ: rz,
    height,
    rampBoost,
    inWake: Math.abs(lateral) <= crestHalfSpan + crestWidth * 1.6,
    lateralOffset: lateral,
  }
}

/** Apply edge drag in the craft's frame. Crossing either lip in either
 * direction can launch once. Riding parallel or landing on it cannot. */
export class WakeEdge {
  private previous = Infinity
  dragX = 0
  dragZ = 0
  pop = 0

  step(wake: WakeSample | undefined, supported: boolean, boost: number, ollie: number) {
    this.dragX = this.dragZ = this.pop = 0
    if (!wake?.inWake || !supported) { this.previous = Infinity; return }
    const { gap, across, height, rampBoost } = wake
    const resistance = -across * height * 1.8
    this.dragX = resistance * wake.rightX
    this.dragZ = resistance * wake.rightZ
    if (Number.isFinite(this.previous) && this.previous * gap <= 0 && this.previous !== 0 &&
        Math.abs(across) > 4 && rampBoost > .25) {
      this.pop = ollie * Math.min(1.6, Math.sqrt(rampBoost * boost))
    }
    this.previous = gap
  }
}

export interface PrecipiceGlideOut {
  /** True when Rey is high enough and moving downward enough to engage squirrel-suit gliding. */
  readonly gliding: boolean
  /** Upward aerodynamic lift acceleration (m/s^2) to apply. */
  readonly liftAccel: number
  /** Forward aerodynamic glide acceleration (m/s^2) to convert fall into smooth forward travel. */
  readonly forwardAccel: number
  /** Visual glide pose blend (0..1) for outstretched arms and billowing tunic. */
  readonly poseBlend: number
}

/**
 * Compute gentle squirrel-suit-style precipice glide lift when Rey leaps off tall cliffs.
 * Active above 3.2 m altitude while descending (or holding glide/jump in air), smoothly capping
 * sink speed near `maxSink` so Rey glides gracefully rather than plummeting.
 */
export function computePrecipiceGlide(
  altitude: number,
  vy: number,
  forwardInput: number,
  glideHold: boolean,
  gravity: number,
  glideLift: number,
  maxSink: number,
): PrecipiceGlideOut {
  if (!Number.isFinite(altitude) || !Number.isFinite(vy) || !Number.isFinite(gravity)
    || !Number.isFinite(glideLift) || !Number.isFinite(maxSink)) {
    return { gliding: false, liftAccel: 0, forwardAccel: 0, poseBlend: 0 }
  }
  const safeFwd = Number.isFinite(forwardInput) ? forwardInput : 0
  const deliberate = glideHold || safeFwd > 0.2
  const minAlt = deliberate ? 4.5 : 7.5
  if (!(glideLift > 0) || !(gravity > 0) || altitude < minAlt || vy > -1.2) {
    return { gliding: false, liftAccel: 0, forwardAccel: 0, poseBlend: 0 }
  }
  const altBlend = Math.min(1, (altitude - minAlt) / 3.5)
  const sinkSpeed = -vy
  const triggerSpeed = deliberate ? 2.2 : 6.8
  if (sinkSpeed <= triggerSpeed) {
    return { gliding: false, liftAccel: 0, forwardAccel: 0, poseBlend: 0 }
  }
  const excess = Math.max(0, sinkSpeed - maxSink)
  const baseSupport = gravity * (deliberate ? 0.72 : 0.56) * glideLift
  const sinkClamp = excess * 3.8 * glideLift
  const liftAccel = Math.min(gravity * 1.35, (baseSupport + sinkClamp) * altBlend)
  const forwardAccel = (deliberate ? 6.2 : 3.2) * Math.max(0.25, 0.5 + 0.5 * Math.max(0, safeFwd)) * altBlend * glideLift
  const poseBlend = Math.min(1, altBlend * Math.min(1, (sinkSpeed - triggerSpeed) / 3.5))
  return { gliding: true, liftAccel, forwardAccel, poseBlend }
}

export interface MaglevLandingOut {
  /** True when approaching terrain fast enough to auto-deploy hoverboard & engage landing cushion. */
  readonly active: boolean
  /** Upward magnetic cushion braking acceleration (m/s^2). */
  readonly upwardAccel: number
  /** Visual maglev wave flare intensity (0..1). */
  readonly flare: number
}

/**
 * Automatic Hoverboard Maglev Landing Cushion:
 * Whenever Rey descends rapidly toward terrain or water (e.g. after a huge cliff leap or wakeboard
 * launch), automatically deploys the hoverboard and applies smooth magnetic vertical damping over
 * the final several metres so every landing ends in a silky, zero-damage stop.
 */
export function computeMaglevLandingCushion(
  clearance: number,
  vy: number,
  gravity: number,
  cushionGain: number,
  fromGlide = false,
): MaglevLandingOut {
  if (!Number.isFinite(clearance) || !Number.isFinite(vy) || !Number.isFinite(gravity) || !Number.isFinite(cushionGain)) {
    return { active: false, upwardAccel: 0, flare: 0 }
  }
  const minFall = fromGlide ? 2.2 : 12.5
  if (!(cushionGain > 0) || !(gravity > 0) || vy >= -minFall || clearance < 0) {
    return { active: false, upwardAccel: 0, flare: 0 }
  }
  const fallSpeed = -vy
  // Lead height grows with fall speed so even 35 m/s cliff drops begin cushioning comfortably early.
  const leadHeight = Math.min(14.0, (fromGlide ? 5.5 : 2.8) + fallSpeed * 0.34)
  if (clearance > leadHeight) {
    return { active: false, upwardAccel: 0, flare: 0 }
  }
  const proximity = Math.max(0, Math.min(1, 1 - clearance / Math.max(0.5, leadHeight)))
  // Target gentle landing velocity (~1.2 m/s at touchdown) via proportional-quadratic braking.
  const targetSink = 1.0 + (1 - proximity) * 3.2
  const overSink = Math.max(0, fallSpeed - targetSink)
  const upwardAccel = Math.min(gravity * 6.5, (gravity + overSink * (3.8 + 5.2 * proximity)) * cushionGain * (0.4 + 0.6 * proximity))
  const flare = Math.min(1, 0.35 + 0.65 * proximity)
  return { active: true, upwardAccel, flare }
}

export interface WakeboardCarveOut {
  /** Lateral carving acceleration perpendicular to tow/travel direction (m/s^2). */
  readonly lateralAccel: number
  /** Target board bank angle into the carve (radians, signed). */
  readonly bankRad: number
  /** Yaw rate (rad/s) keeping Rey smoothly oriented along travel & carving line. */
  readonly yawRate: number
}

/**
 * Compute wakeboarding carving authority & banking when Rey is towed on his hoverboard.
 * Gives crisp, playful left/right cutting across a Hovercraft's wake without spinning out.
 */
export function computeWakeboardCarve(
  steer: number,
  forwardSpeed: number,
  lateralSpeed: number,
  carveGain: number,
  dampingGain: number,
): WakeboardCarveOut {
  const s = Math.max(-1, Math.min(1, Number.isFinite(steer) ? steer : 0))
  const spd = Math.max(0, Math.min(60, Number.isFinite(forwardSpeed) ? forwardSpeed : 0))
  const lat = Number.isFinite(lateralSpeed) ? lateralSpeed : 0
  const carve = Number.isFinite(carveGain) ? Math.max(0, carveGain) : 0
  const damp = Number.isFinite(dampingGain) ? Math.max(0, dampingGain) : 0
  // Edge bite scales smoothly with speed so carving across a Hovercraft wake feels exhilarating.
  const edgeAuthority = Math.min(1.6, 0.35 + spd * 0.065) * carve
  const lateralAccel = s * 16.5 * edgeAuthority - lat * (2.6 * damp)
  const bankRad = Math.max(-0.56, Math.min(0.56, s * 0.44 * Math.min(1.2, 0.45 + spd * 0.04)))
  const yawRate = -s * (0.95 + Math.min(0.85, spd * 0.03)) * carve + 0
  return { lateralAccel, bankRad, yawRate }
}
