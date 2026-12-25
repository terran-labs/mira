/**
 * Live-tunable parameters for Rey, the playable Space Gecko on foot and on his glowing
 * energy hoverboard (#459). Imported by server/room.ts so the room validates world params.
 * Zero Three.js imports.
 */
import { defineParam } from '../../../shared/params'

/** Standing body origin height above level ground (metres), matched to Rey's capsule & boots. */
export const REY_REST_HEIGHT = 0.92
/** Default luminous energy tint fallback if all vehicle colour channels are black. */
export const REY_DEFAULT_ENERGY = '#49e6ff'

/** Minimum projected rider height for promoting a remote Rey to full detail. */
export const reyNearPixels = defineParam({ id: 'rey.nearPixels', label: 'Rey full detail above (px)', group: 'Graphics', scope: 'client', default: 39, min: 0, max: 160, step: 1 })
export const reyFaceDepth = defineParam({ id: 'rey.faceDepth', label: 'Face depth', group: 'Rey', scope: 'client', default: 1, min: 0.8, max: 1.2, step: 0.01 })
export const reyEyeMotion = defineParam({ id: 'rey.eyeMotion', label: 'Blinks and glances', group: 'Rey', scope: 'client', default: true })
export const reyEntryCamera = defineParam({ id: 'rey.entryCamera', label: 'Follow the climb', group: 'Rey', scope: 'client', default: true })
export const reyClothValue = defineParam({ id: 'rey.clothValue', label: 'Cloth brightness', group: 'Rey', scope: 'client', default: 1, min: .4, max: 1.8, step: .05 })
export const reyCapeDrape = defineParam({ id: 'rey.capeDrape', label: 'Cape over shoulders', group: 'Rey', scope: 'client', default: 1, min: 0, max: 1, step: .05 })
export const reyTailoring = defineParam({ id: 'rey.tailoring', label: 'Seams and creases', group: 'Rey', scope: 'client', default: 1, min: 0, max: 1.5, step: .05 })
export const reyWeave = defineParam({ id: 'rey.weave', label: 'Woven cloth', group: 'Rey', scope: 'client', default: true })
export const reyAmberGlow = defineParam({ id: 'rey.amberGlow', label: 'Amber after dusk', group: 'Rey', scope: 'client', default: 1, min: 0, max: 2, step: .05 })
export const reyFingerCurl = defineParam({ id: 'rey.fingerCurl', label: 'Resting finger curl', group: 'Rey', scope: 'client', default: 1, min: 0, max: 2, step: .05 })
export const reyFingerLength = defineParam({ id: 'rey.fingerLength', label: 'Finger length', group: 'Rey', scope: 'client', default: 1, min: 0.8, max: 1.25, step: 0.01 })
export const reyBootSize = defineParam({ id: 'rey.bootSize', label: 'Boot size', group: 'Rey', scope: 'client', default: 1, min: 0.9, max: 1.2, step: 0.01 })
export const reyWeightShift = defineParam({ id: 'rey.weightShift', label: 'Step weight shift (cm)', group: 'Rey', scope: 'client', default: 3.4, min: 0, max: 6, step: .1 })
export const reyPivotAngle = defineParam({ id: 'rey.pivotAngle', label: 'Turn before stepping (degrees)', group: 'Rey', scope: 'client', default: 24, min: 12, max: 36, step: 1 })
export const reyPivotTime = defineParam({ id: 'rey.pivotTime', label: 'Pivot step (s)', group: 'Rey', scope: 'client', default: .19, min: .12, max: .32, step: .01 })
export const reyBrakeReach = defineParam({ id: 'rey.brakeReach', label: 'Braking step (m)', group: 'Rey', scope: 'client', default: .18, min: .08, max: .24, step: .01 })
export const reyGatherTime = defineParam({ id: 'rey.gatherTime', label: 'Gather step (s)', group: 'Rey', scope: 'client', default: .22, min: .14, max: .30, step: .01 })
export const reyStopFollow = defineParam({ id: 'rey.stopFollow', label: 'Stopping follow-through', group: 'Rey', scope: 'client', default: 1, min: 0, max: 1.2, step: .05 })
export const reyStepDown = defineParam({ id: 'rey.stepDown', label: 'Step down from Omega (m)', group: 'Rey', scope: 'client', default: .61, min: .35, max: .75, step: .01 })
export const reyTurnLead = defineParam({ id: 'rey.turnLead', label: 'Look into turns (degrees)', group: 'Rey', scope: 'client', default: 32, min: 0, max: 55, step: 1 })
export const reyPassRange = defineParam({ id: 'rey.passRange', label: 'Notice passing riders (m)', group: 'Rey', scope: 'client', default: 12, min: 0, max: 24, step: 1 })
export const reyPassPause = defineParam({ id: 'rey.passPause', label: 'Pause between glances (s)', group: 'Rey', scope: 'client', default: 6, min: 3, max: 15, step: .5 })
export const reyTailResponse = defineParam({ id: 'rey.tailResponse', label: 'Tail response', group: 'Rey', scope: 'client', default: 1, min: .5, max: 2, step: .05 })
export const reyRunAt = defineParam({ id: 'rey.runAt', label: 'Break into a run (m/s)', group: 'Rey', scope: 'client', default: 3.8, min: 2, max: 10, step: .1 })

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
export const reyWalkSpeed = defineParam({ id: 'rey.walkSpeed', label: 'Walk speed (m/s)', group: 'Rey', scope: 'world', default: 7.5, min: 2, max: 20, step: 0.5 })
export const reyRunSpeed = defineParam({ id: 'rey.runSpeed', label: 'Run speed (m/s)', group: 'Rey', scope: 'world', default: 14, min: 4, max: 35, step: 0.5 })
export const reyStrafeSpeed = defineParam({ id: 'rey.strafeSpeed', label: 'Strafe speed (m/s)', group: 'Rey', scope: 'world', default: 7, min: 2, max: 20, step: 0.5 })
export const reyJumpSpeed = defineParam({ id: 'rey.jumpSpeed', label: 'Jump velocity (m/s)', group: 'Rey', scope: 'world', default: 9.5, min: 3, max: 22, step: 0.5 })
export const reyTurnRate = defineParam({ id: 'rey.turnRate', label: 'Turn rate (deg/s)', group: 'Rey', scope: 'world', default: 165, min: 60, max: 320, step: 5 })

export const reyGaitStep = defineParam({ id: 'rey.gaitStep', label: 'Minimum step length (m)', group: 'Rey', scope: 'world', default: 0.48, min: 0.30, max: 0.75, step: 0.01 })
export const reyGaitLift = defineParam({ id: 'rey.gaitLift', label: 'Boot swing clearance (m)', group: 'Rey', scope: 'world', default: 0.11, min: 0.05, max: 0.24, step: 0.01 })

// --- Energy Hoverboard (glide-only + grapple/wakeboard carving + snow/skate stunts) ---
export const reyHoverHeight = defineParam({ id: 'rey.hoverHeight', label: 'Hoverboard ride height (m)', group: 'Rey', scope: 'world', default: 0.58, min: 0.25, max: 1.4, step: 0.02 })
export const reyHoverCarve = defineParam({ id: 'rey.hoverCarve', label: 'Hoverboard carve turn authority', group: 'Rey', scope: 'world', default: 1.25, min: 0.3, max: 3, step: 0.05 })
export const reyHoverDrag = defineParam({ id: 'rey.hoverDrag', label: 'Hoverboard glide drag', group: 'Rey', scope: 'world', default: 0.055, min: 0.01, max: 0.4, step: 0.005 })
export const reyHoverSideGrip = defineParam({ id: 'rey.hoverSideGrip', label: 'Hoverboard edge carving grip', group: 'Rey', scope: 'world', default: 18, min: 4, max: 45, step: 1 })
export const reyHoverOllie = defineParam({ id: 'rey.hoverOllie', label: 'Hoverboard ollie pop (m/s)', group: 'Rey', scope: 'world', default: 10.8, min: 4, max: 22, step: 0.4 })
export const reyHoverAirSpin = defineParam({ id: 'rey.hoverAirSpin', label: 'Air spin & flip rate (deg/s)', group: 'Rey', scope: 'world', default: 270, min: 60, max: 540, step: 10 })
export const reyMaglevFeel = defineParam({ id: 'rey.maglevFeel', label: 'Hoverboard maglev body roll', group: 'Rey', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })

// --- Hovercraft Wakeboarding ---
export const reyWakeCarve = defineParam({ id: 'rey.wakeCarve', label: 'Wakeboard carving response', group: 'Rey', scope: 'world', default: 1.4, min: 0.4, max: 3, step: 0.05 })
export const reyWakeRampBoost = defineParam({ id: 'rey.wakeRampBoost', label: 'Stern wake ramp flip boost', group: 'Rey', scope: 'world', default: 1.35, min: 0.5, max: 3, step: 0.05 })
export const reyWakeDamping = defineParam({ id: 'rey.wakeDamping', label: 'Wakeboard tow stability damping', group: 'Rey', scope: 'world', default: 0.9, min: 0.1, max: 2.5, step: 0.05 })

// --- Precipice Gliding & Automatic Maglev Landing Cushion ---
export const reyGlideLift = defineParam({ id: 'rey.glideLift', label: 'Precipice glide lift', group: 'Rey', scope: 'world', default: 0.9, min: 0, max: 2.5, step: 0.05 })
export const reyGlideSink = defineParam({ id: 'rey.glideSink', label: 'Precipice glide max sink (m/s)', group: 'Rey', scope: 'world', default: 4.2, min: 1.5, max: 12, step: 0.2 })
export const reyMaglevCushion = defineParam({ id: 'rey.maglevCushion', label: 'Automatic maglev landing cushion', group: 'Rey', scope: 'world', default: 1.45, min: 0.4, max: 3, step: 0.05 })

// --- Velocity-Scaled Dune Personal Energy Shield ---
export const reyShieldThreshold = defineParam({ id: 'rey.shieldThreshold', label: 'Shield activation closing speed (m/s)', group: 'Rey', scope: 'world', default: 4.5, min: 1, max: 15, step: 0.25 })
export const reyShieldBaseRange = defineParam({ id: 'rey.shieldBaseRange', label: 'Shield base stand-off (m)', group: 'Rey', scope: 'world', default: 0.95, min: 0.5, max: 3, step: 0.05 })
export const reyShieldVelGain = defineParam({ id: 'rey.shieldVelGain', label: 'Shield reach per m/s closing speed (s)', group: 'Rey', scope: 'world', default: 0.26, min: 0.05, max: 0.8, step: 0.01 })
export const reyShieldDeflect = defineParam({ id: 'rey.shieldDeflect', label: 'Shield deflection strength', group: 'Rey', scope: 'world', default: 1.2, min: 0.3, max: 3, step: 0.05 })
