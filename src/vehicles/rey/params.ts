/**
 * Live-tunable parameters for Rey, the playable Space Gecko on foot and on his glowing
 * energy hoverboard (#459). Imported by server/room.ts so the room validates world params.
 * Zero Three.js imports.
 */
import { defineParam } from '../../../shared/params'

/** Standing body origin height above level ground (metres), matched to Rey's capsule & boots. */
export const REY_REST_HEIGHT = 0.92
/** Shoulder anchor before the resting pose settles into the linen. */
export const REY_SHOULDER_Y = .38
/** Default luminous energy tint fallback if all vehicle colour channels are black. */
export const REY_DEFAULT_ENERGY = '#49e6ff'

/** Minimum projected rider height for promoting a remote Rey to full detail. */
export const reyNearPixels = defineParam({ id: 'rey.nearPixels', label: 'Rey full detail above (px)', group: 'Graphics', scope: 'client', default: 39, min: 0, max: 160, step: 1 })
export const reyLookRange = defineParam({ id: 'rey.lookRange', label: 'Look toward visitors within (m)', group: 'Rey', scope: 'client', default: 12, min: 0, max: 24, step: 1 })
export const reyFaceDepth = defineParam({ id: 'rey.faceDepth', label: 'Face depth', group: 'Rey', scope: 'client', default: 1, min: 0.8, max: 1.2, step: 0.01 })
export const reyFingerLength = defineParam({ id: 'rey.fingerLength', label: 'Finger length', group: 'Rey', scope: 'client', default: 1, min: 0.8, max: 1.25, step: 0.01 })
export const reyBootSize = defineParam({ id: 'rey.bootSize', label: 'Boot size', group: 'Rey', scope: 'client', default: 1, min: 0.9, max: 1.2, step: 0.01 })

/**
 * Pick a non-black luminous hex tint from preferred + fallback colours so Rey's collar rim,
 * energy hoverboard, and Dune personal shield never disappear on dark or stealth colour pairs.
 */
export function pickReyEnergyHex(preferred: string, fallbacks: readonly (string | undefined)[] = []): string {
  const candidates = [preferred, ...fallbacks]
  for (const raw of candidates) {
    if (!raw || typeof raw !== 'string') continue
    const clean = raw.trim().replace(/^#/, '')
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) continue
    const r = parseInt(clean.slice(0, 2), 16) / 255
    const g = parseInt(clean.slice(2, 4), 16) / 255
    const b = parseInt(clean.slice(4, 6), 16) / 255
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    const peak = Math.max(r, g, b)
    if (luma >= 0.09 || peak >= 0.24) return `#${clean.toLowerCase()}`
  }
  return REY_DEFAULT_ENERGY
}

// --- On-foot movement ---
export const reyWalkSpeed = defineParam({ id: 'rey.walkSpeed', label: 'Walk speed (m/s)', group: 'Rey', scope: 'world', default: 3.2, min: 2, max: 20, step: 0.1 })
export const reyRunSpeed = defineParam({ id: 'rey.runSpeed', label: 'Run speed (m/s)', group: 'Rey', scope: 'world', default: 14, min: 4, max: 35, step: 0.5 })
export const reyStrafeSpeed = defineParam({ id: 'rey.strafeSpeed', label: 'Strafe speed (m/s)', group: 'Rey', scope: 'world', default: 7, min: 2, max: 20, step: 0.5 })
export const reyJumpSpeed = defineParam({ id: 'rey.jumpSpeed', label: 'Jump velocity (m/s)', group: 'Rey', scope: 'world', default: 9.5, min: 3, max: 22, step: 0.5 })
export const reyTurnRate = defineParam({ id: 'rey.turnRate', label: 'Turn rate (deg/s)', group: 'Rey', scope: 'world', default: 165, min: 60, max: 320, step: 5 })

export const swimSpeed = defineParam({ id: 'rey.swimSpeed', label: 'Swim speed (m/s)', group: 'Rey', scope: 'world', default: 4.8, min: 1, max: 12, step: .1 })
export const diveSpeed = defineParam({ id: 'rey.diveSpeed', label: 'Dive speed (m/s)', group: 'Rey', scope: 'world', default: 3, min: 1, max: 8, step: .1 })
export const reyGaitStep = defineParam({ id: 'rey.gaitStep', label: 'Minimum step length (m)', group: 'Rey', scope: 'world', default: 0.48, min: 0.30, max: 0.75, step: 0.01 })
export const reyGaitLift = defineParam({ id: 'rey.gaitLift', label: 'Boot swing clearance (m)', group: 'Rey', scope: 'world', default: 0.11, min: 0.05, max: 0.24, step: 0.01 })

export const reyTailWave = defineParam({ id: 'rey.tailWave', label: 'Tail sweep', group: 'Rey', scope: 'client', default: 1, min: 0, max: 1.4, step: .05 })
export const reyCapeDrag = defineParam({ id: 'rey.capeDrag', label: 'Linen drag', group: 'Rey', scope: 'client', default: 1, min: .6, max: 1.4, step: .05 })

// --- Energy Hoverboard (glide-only + grapple/wakeboard carving + snow/skate stunts) ---
export const reyHoverHeight = defineParam({ id: 'rey.hoverHeight', label: 'Hoverboard ride height (m)', group: 'Rey', scope: 'world', default: 0.58, min: 0.25, max: 1.4, step: 0.02 })
export const reyHoverCarve = defineParam({ id: 'rey.hoverCarve', label: 'Hoverboard carve turn authority', group: 'Rey', scope: 'world', default: 1.25, min: 0.3, max: 3, step: 0.05 })
export const reyHoverDrag = defineParam({ id: 'rey.hoverDrag', label: 'Hoverboard glide drag', group: 'Rey', scope: 'world', default: 0.055, min: 0.01, max: 0.4, step: 0.005 })
export const reyHoverSideGrip = defineParam({ id: 'rey.hoverSideGrip', label: 'Hoverboard edge carving grip', group: 'Rey', scope: 'world', default: 18, min: 4, max: 45, step: 1 })
export const reyHoverOllie = defineParam({ id: 'rey.hoverOllie', label: 'Hoverboard ollie pop (m/s)', group: 'Rey', scope: 'world', default: 10.8, min: 4, max: 22, step: 0.4 })
export const reyHoverAirSpin = defineParam({ id: 'rey.hoverAirSpin', label: 'Air spin & flip rate (deg/s)', group: 'Rey', scope: 'world', default: 400, min: 60, max: 540, step: 10 })
export const reyRailGrind = defineParam({ id: 'rey.railGrind', label: 'Hoverboard rail grinding', group: 'Rey', scope: 'world', default: 1, min: 0, max: 1, step: 1 })
export const reyMaglevFeel = defineParam({ id: 'rey.maglevFeel', label: 'Hoverboard maglev body roll', group: 'Rey', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })

// --- Hoverboard ride feel (#1753): carving that keeps speed, push, pump, charged ollie, landings, rail balance ---
export const reyCarveKeep = defineParam({ id: 'rey.carveKeep', label: 'Hoverboard carve energy kept', group: 'Rey', scope: 'world', default: 0.9, min: 0, max: 1, step: 0.02 })
export const reyPushSpeed = defineParam({ id: 'rey.pushSpeed', label: 'Hoverboard flat-ground push cruise (m/s)', group: 'Rey', scope: 'world', default: 14, min: 0, max: 22, step: 0.5 })
export const reyPushAccel = defineParam({ id: 'rey.pushAccel', label: 'Hoverboard push strength (m/s²)', group: 'Rey', scope: 'world', default: 5.5, min: 0, max: 12, step: 0.25 })
export const reyPumpGain = defineParam({ id: 'rey.pumpGain', label: 'Hoverboard pump in dips', group: 'Rey', scope: 'world', default: 1, min: 0, max: 2.5, step: 0.05 })
export const reyOllieCharge = defineParam({ id: 'rey.ollieCharge', label: 'Ollie full charge time (s)', group: 'Rey', scope: 'world', default: 0.32, min: 0.1, max: 0.8, step: 0.02 })
export const reyLandingBurst = defineParam({ id: 'rey.landingBurst', label: 'Clean landing speed burst', group: 'Rey', scope: 'world', default: 0.12, min: 0, max: 0.3, step: 0.01 })
export const reyLandingScrub = defineParam({ id: 'rey.landingScrub', label: 'Crooked landing speed scrub', group: 'Rey', scope: 'world', default: 0.25, min: 0, max: 0.6, step: 0.01 })
export const reyRailBalance = defineParam({ id: 'rey.railBalance', label: 'Rail grind balance difficulty', group: 'Rey', scope: 'world', default: 1, min: 0, max: 2.5, step: 0.05 })

// --- Overhead hoverboard glider (#1753) ---
// A board held overhead is a brake he can steer, not a sailplane: it comes down about as steeply as
// it goes forward (the owner, 31 December 2026: "He shouldn't be able to glide nearly as far with
// the hoverboard. He should be able to steer his descents, but right now it feels like an actual
// glider, which is wildly unrealistic.").
export const reyGliderRatio = defineParam({ id: 'rey.gliderRatio', label: 'Board glider glide ratio', group: 'Rey', scope: 'world', default: 1.25, min: 0.75, max: 9, step: 0.25 })
export const reyGliderSpeed = defineParam({ id: 'rey.gliderSpeed', label: 'Board glider cruise speed (m/s)', group: 'Rey', scope: 'world', default: 7.5, min: 4, max: 24, step: 0.5 })
export const reyGliderBank = defineParam({ id: 'rey.gliderBank', label: 'Board glider maximum bank (deg)', group: 'Rey', scope: 'world', default: 34, min: 10, max: 45, step: 1 })

// --- Energy grapple (#1753): how much faster Rey reels in than a vehicle does ---
export const reyGrappleReelMult = defineParam({ id: 'rey.grappleReelMult', label: 'Grapple reel speed multiple', group: 'Rey', scope: 'world', default: 3, min: 2, max: 4, step: 0.1 })

// --- Hovercraft Wakeboarding ---
export const reyWakeCarve = defineParam({ id: 'rey.wakeCarve', label: 'Wakeboard carving response', group: 'Rey', scope: 'world', default: 1.4, min: 0.4, max: 3, step: 0.05 })
export const reyWakeRampBoost = defineParam({ id: 'rey.wakeRampBoost', label: 'Stern wake ramp flip boost', group: 'Rey', scope: 'world', default: 1.35, min: 0.5, max: 3, step: 0.05 })
export const reyWakeDamping = defineParam({ id: 'rey.wakeDamping', label: 'Wakeboard tow stability damping', group: 'Rey', scope: 'world', default: 0.9, min: 0.1, max: 2.5, step: 0.05 })

// --- Precipice Gliding & Automatic Maglev Landing Cushion ---
export const reyGlideLift = defineParam({ id: 'rey.glideLift', label: 'Board glider lift (0 turns it off)', group: 'Rey', scope: 'world', default: 0.9, min: 0, max: 2.5, step: 0.05 })
export const reyGlideSink = defineParam({ id: 'rey.glideSink', label: 'Board glider sink in a dive (m/s)', group: 'Rey', scope: 'world', default: 6, min: 1.5, max: 12, step: 0.2 })
export const reyMaglevCushion = defineParam({ id: 'rey.maglevCushion', label: 'Automatic maglev landing cushion', group: 'Rey', scope: 'world', default: 1.45, min: 0.4, max: 3, step: 0.05 })

// --- Velocity-Scaled Dune Personal Energy Shield ---
export const reyShieldThreshold = defineParam({ id: 'rey.shieldThreshold', label: 'Shield activation closing speed (m/s)', group: 'Rey', scope: 'world', default: 4.5, min: 1, max: 15, step: 0.25 })
export const reyShieldBaseRange = defineParam({ id: 'rey.shieldBaseRange', label: 'Shield base stand-off (m)', group: 'Rey', scope: 'world', default: 0.95, min: 0.5, max: 3, step: 0.05 })
export const reyShieldVelGain = defineParam({ id: 'rey.shieldVelGain', label: 'Shield reach per m/s closing speed (s)', group: 'Rey', scope: 'world', default: 0.26, min: 0.05, max: 0.8, step: 0.01 })
export const reyShieldDeflect = defineParam({ id: 'rey.shieldDeflect', label: 'Shield deflection strength', group: 'Rey', scope: 'world', default: 1.2, min: 0.3, max: 3, step: 0.05 })
