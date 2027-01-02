/**
 * Five seed-driven procedural secondary monolith architecture archetypes:
 *   - launch-ramp:    multi-stage angular monolith jump ramp with raked buttresses and beacon pylons
 *   - spine-ramp:     two-way monolithic speedway spine bridge with a clear transverse underpass tunnel
 *   - sky-overlook:   swept ascent to a cantilevered hexagonal monolith sky deck and vista frame
 *   - chevron-arcade: ceremonial colonnade of leaning chevron ribs framing an open drive-through lane
 *   - split-kickers:  twin opposing offset kicker ramps straddling an inlaid monolithic courtyard
 *
 * Pure TypeScript using `monumentShapes.ts` sweeps and primitive Rapier colliders. Zero Three.js,
 * DOM, or Rapier imports. Every mass anchors deeply beneath sampled terrain heights so nothing floats.
 */
import { architectureColours } from './architectureFinish'
import type { ArchitectureKind, ArchitecturePlacement } from './architectureLayout'
import { launchRampProfile } from './launchRampProfile'
import { rng } from './noise'
import {
  anchorY, BAR_CHAMFERS, bar, collarY, type Colours, dice, type Frame, type GroundFn, level, mixc, mitred,
  type MonumentShape, type Paint, type PaintFn, PAVING_LIFT, polygon, type Profile, ShapeBuilder, type V3,
} from './monumentShapes'

export interface RampSample {
  z: number
  y: number
}

const SKIRT_PROFILE: Profile = [[-1, -1], [1, -1], [0.92, 1], [-0.92, 1]]
const COLLAR_PROFILE: Profile = [[-1, -1], [1, -1], [0.74, 1], [-0.74, 1]]
const CURB_PROFILE: Profile = [[-1.0, -1], [1.0, -1], [0.76, 1], [-0.76, 1]]
const BAR_PYLON = bar(1, 1, 0.22, 0.07)
const BAR_PYLON_COLLAR = bar(1, 1, 0.2, 0.05)
const BAR_LAUNCH_FIN = bar(0.7, 1.0, 0.16, 0.05)
const BAR_SPINE_PIER = bar(1, 1, 0.22, 0.06)
const BAR_ARCADE_RIB = bar(1.05, 1.2, 0.24, 0.08)
const BAR_ARCADE_COLLAR = bar(1, 1, 0.22, 0.05)
const BAR_SPLIT_FIN = bar(1, 1, 0.2, 0.08)
const HEX_PROFILE = polygon(6, 1)
const OCT_PED_PROFILE = polygon(8, 0.92)
const UNIT_X: V3 = [1, 0, 0]
const UNIT_Y: V3 = [0, 1, 0]
const UNIT_Z: V3 = [0, 0, 1]

// Caps are three adjacent pieces: right guard, the deck between the guard roots,
// and left guard. A fan from the deck centre would cross the concave guard roots.
const LAUNCH_CAP = [
  [1, 2, 6], [2, 3, 4], [2, 4, 5], [2, 5, 6],
  [0, 1, 6], [0, 6, 7], [0, 7, 8], [0, 8, 9], [0, 9, 10], [0, 10, 11],
  [0, 11, 12], [0, 12, 13], [0, 13, 14],
  [0, 14, 18], [18, 14, 15], [18, 15, 16], [18, 16, 17],
] as const

function rampHullProfile(halfW: number, thick: number): Profile {
  const ht = thick * 0.5
  const botW = Math.max(1.2, halfW - 0.65)
  const stripeOuter = Math.max(0.8, halfW - 0.62)
  const stripeInner = Math.max(0.5, halfW - 0.94)
  return [
    [-botW, -ht],
    [botW, -ht],
    [halfW + 0.16, -ht * 0.22],
    [halfW, ht],
    [stripeOuter, ht],
    [stripeInner, ht],
    [-stripeInner, ht],
    [-stripeOuter, ht],
    [-halfW, ht],
    [-halfW - 0.16, -ht * 0.22],
  ]
}

/** Keep the guard crown within a tyre-climbable bank on either side of the deck. */
function launchGuardSection(ground: GroundFn, sample: RampSample, halfW: number, ht: number, blend: number): Profile {
  const shoulder = (x: number, rise: number): [number, number] => {
    // Bury the leading section just beneath the sampled terrain to avoid a coplanar toe.
    const toe = ground(x, sample.z) - 0.05
    return [x, ht + (toe - sample.y) * (1 - blend) + rise * blend]
  }
  const right = shoulder(halfW + 1.6, 0)
  const left = shoulder(-halfW - 1.6, 0)
  const lane = halfW - 0.94
  return [
    [-halfW + 0.65, -ht], [halfW - 0.65, -ht],
    [right[0], right[1] - ht], right,
    shoulder(halfW + 0.92, 0.42), shoulder(halfW + 0.68, 0.42), [halfW, ht],
    [halfW - 0.62, ht], [lane, ht], [lane / 2, ht], [0, ht], [-lane / 2, ht],
    [-lane, ht], [-halfW + 0.62, ht], [-halfW, ht],
    shoulder(-halfW - 0.68, 0.42), shoulder(-halfW - 0.92, 0.42), left,
    [left[0], left[1] - ht],
  ]
}

/**
 * Smooth C2 monotonic S-curve on u in [0, 1] with zero slope and zero curvature at both ends
 * (`h(0)=0, h'(0)=h''(0)=0` and `h(1)=1, h'(1)=h''(1)=0`), easing into a steady launch climb
 * over `[easeIn, 1 - easeOut]` and rounding smoothly over the crest.
 */
function smoothBridgeCurve(u: number, easeIn: number, easeOut: number): number {
  const sMax = 1 / (1 - 0.5 * (easeIn + easeOut))
  if (u <= 0) return 0
  if (u >= 1) return 1
  if (u <= easeIn) {
    const t = u / easeIn
    return sMax * easeIn * (t * t * t * (1 - 0.5 * t))
  }
  if (u <= 1 - easeOut) {
    return 0.5 * sMax * easeIn + sMax * (u - easeIn)
  }
  const t = (1 - u) / easeOut
  return 1 - sMax * easeOut * (t * t * t * (1 - 0.5 * t))
}

/** Sample positions on [0, 1] with denser slices through the curved entry and crest transitions. */
function bridgeCurveUs(easeIn: number, easeOut: number, nIn: number, nMid: number, nOut: number): number[] {
  const us: number[] = []
  for (let i = 0; i < nIn; i++) us.push((easeIn * i) / nIn)
  const midSpan = 1 - easeIn - easeOut
  for (let i = 0; i < nMid; i++) us.push(easeIn + (midSpan * i) / nMid)
  for (let i = 0; i <= nOut; i++) us.push(1 - easeOut + (easeOut * i) / nOut)
  return us
}

/**
 * Emit a chamfered, inlaid drivable ramp/bridge deck along `samples` (in local +Z order)
 * with fitted colliders aligned to each segment's top surface and optional
 * solid under-skirts / funnel-flared beveled guardrails.
 */
function addRampDeck(
  b: ShapeBuilder,
  C: Colours,
  ground: GroundFn,
  samples: readonly RampSample[],
  centerX: number,
  halfW: number,
  deckThick: number,
  opts: {
    openUnder?: boolean
    curbs?: boolean
    curbStartIdx?: number
    curbEndIdx?: number
    curbHeight?: number
    funnelStart?: boolean
    funnelEnd?: boolean
    funnelFlare?: number
    funnelLen?: number
    taperStart?: boolean
    taperEnd?: boolean
    inlayGlow?: number
    primaryLaunch?: boolean
  } = {},
): void {
  const profile = rampHullProfile(halfW, deckThick)
  const ht = deckThick * 0.5
  const frames: Frame[] = samples.map(s => ({
    o: [centerX, s.y - ht, s.z],
    u: UNIT_X,
    v: UNIT_Y,
  }))
  const glowStr = opts.inlayGlow ?? 0.72
  const inlayPaint: Paint = { c: C.inlay, glow: glowStr, gloss: 0.45 }
  const obsidianPaint: Paint = { c: C.obsidian, gloss: 0.78 }
  const edgePaint: Paint = { c: mixc(C.body, C.pale, 0.18), gloss: 0.16 }
  const deckPaint: Paint = { c: mixc(C.body, C.paving, 0.35), gloss: 0.14, course: 1 }
  const bodyPaint: Paint = { c: C.body, gloss: 0.15, course: 1 }
  const paint: PaintFn = (e, _t, _seg): Paint => {
    if (e === 4 || e === 6) return inlayPaint
    if (e === 1 || e === 9 || e === 2 || e === 8) return obsidianPaint
    if (e === 3 || e === 7) return edgePaint
    if (e === 5) return deckPaint
    return bodyPaint
  }
  const hasFunnel = !!(opts.funnelStart || opts.funnelEnd)
  const flareOut = opts.funnelFlare ?? 1.85
  const flareLen = opts.funnelLen ?? 7.2
  const z0All = samples[0].z
  const z1All = samples[samples.length - 1].z
  const smooth01 = (t: number): number => t * t * (3 - 2 * t)
  const clamp01 = (t: number): number => Math.max(0, Math.min(1, t))
  // S-curve funnel: stays wide while the rail rises cleanly out of the terrain near t=0,
  // then curves smoothly inward at a shallow ~16-22 deg glancing angle onto the straight deck.
  const flareEase = (t: number): number => 1 - smooth01(t)
  const deckHalfWAt = (z: number): number => {
    if (!hasFunnel) return halfW
    const tStart = opts.funnelStart ? clamp01((z - z0All) / flareLen) : 1
    const tEnd = opts.funnelEnd ? clamp01((z1All - z) / flareLen) : 1
    const amt = (opts.funnelStart ? flareEase(tStart) : 0) + (opts.funnelEnd ? flareEase(tEnd) : 0)
    return halfW + flareOut * amt
  }

  if (opts.primaryLaunch) {
    // Short segments follow the planet bend in the renderer. Preserve each original
    // slope break, with closer samples on the buried approach where the guards meet soil.
    const toe = samples[0], join = samples[1]
    const deck = samples.flatMap((s, i) => {
      const end = samples[i + 1]
      if (!end) return [s]
      const segments = Math.ceil((end.z - s.z) / (i === 0 ? 1 : 2.5))
      return Array.from({ length: segments }, (_, j) => {
        const t = j / segments
        return { z: s.z + (end.z - s.z) * t, y: s.y + (end.y - s.y) * t }
      })
    })
    const sections = deck.map(s => {
      const t = Math.min(1, (s.z - toe.z) / (join.z - toe.z))
      return launchGuardSection(ground, s, halfW, ht, t * t * (3 - 2 * t))
    })
    const deckFrames: Frame[] = deck.map(s => ({ o: [centerX, s.y - ht, s.z], u: UNIT_X, v: UNIT_Y }))
    const first = b.idx.length
    b.sweep(deckFrames, sections[0], e => {
      if (e === 4 || e === 7 || e === 12 || e === 15) return inlayPaint
      if (e >= 8 && e <= 11) return deckPaint
      if (e === 6 || e === 13) return edgePaint
      return e <= 0 ? bodyPaint : obsidianPaint
    }, { capStart: true, capEnd: true, sectionAt: i => sections[i], capTriangles: LAUNCH_CAP })
    // Weld the driving surface through the slope breaks and transverse banks. The wheels
    // see the same triangles as the renderer, including the sloped edges and launch lip.
    b.solidMesh(first, { rampDeck: true })
  } else {
    const deckSections = hasFunnel ? samples.map(s => rampHullProfile(deckHalfWAt(s.z), deckThick)) : null
    const first = b.idx.length
    b.sweep(
      frames,
      deckSections ? deckSections[0] : profile,
      paint,
      deckSections
        ? { smoothAlong: true, capStart: true, capEnd: true, sectionAt: i => deckSections[i] }
        : { smoothAlong: true, capStart: true, capEnd: true },
    )
    // One welded trimesh (FIX_INTERNAL_EDGES) keeps high-speed wheels and skids from catching
    // on inter-slice hull seams while matching the drawn deck surface 1:1 (#484, #1326).
    b.solidMesh(first, { rampDeck: true })
  }

  // Solid tapered structural foundation skirt rooted deeply underneath elevated segments.
  if (!opts.openUnder && samples.length >= 3) {
    const crestAtStart = samples[0].y > samples[samples.length - 1].y + 0.5
    const zFirst = samples[0].z, zLast = samples[samples.length - 1].z
    const span = Math.max(1e-3, zLast - zFirst)
    const sampleDeckY = (z: number): number => {
      if (z <= samples[0].z) return samples[0].y
      const last = samples[samples.length - 1]
      if (z >= last.z) return last.y
      for (let i = 0; i < samples.length - 1; i++) {
        const a = samples[i], c = samples[i + 1]
        if (z <= c.z) {
          const t = (z - a.z) / Math.max(1e-6, c.z - a.z)
          return a.y + (c.y - a.y) * t
        }
      }
      return last.y
    }
    // Support only the elevated ~75% of the ramp body, keeping foundation skirts and collars
    // offset cleanly behind every deck cap (#592) and strictly monotonic in Z.
    const zSkirtLo = crestAtStart ? zFirst + 0.8 : zFirst + span * 0.25
    const zSkirtHi = crestAtStart ? zLast - span * 0.25 : zLast - 0.8
    const zCollarLo = crestAtStart ? zFirst + 0.55 : zFirst + span * 0.25 + 0.35
    const zCollarHi = crestAtStart ? zLast - span * 0.25 - 0.35 : zLast - 0.55

    const skirtHalfW = Math.max(1.2, halfW - 1.1)
    if (zSkirtHi > zSkirtLo + 0.5) {
      const steps = 12
      const footMin = Math.min(
        anchorY(ground, centerX, zSkirtLo, halfW, 5),
        anchorY(ground, centerX, zSkirtHi, halfW, 5),
      )
      const skirtFrames: Frame[] = []
      for (let k = 0; k <= steps; k++) {
        const z = zSkirtLo + ((zSkirtHi - zSkirtLo) * k) / steps
        const dy = sampleDeckY(z)
        const gHere = Math.max(ground(centerX - halfW * 0.5, z), ground(centerX, z), ground(centerX + halfW * 0.5, z))
        const topY = Math.min(dy - deckThick * 0.65, gHere + Math.max(0.1, dy - gHere - 0.5))
        const botY = Math.min(footMin, topY - 0.8)
        const midY = (topY + botY) * 0.5
        const hy = (topY - botY) * 0.5
        skirtFrames.push({
          o: [centerX, midY, z],
          u: [skirtHalfW, 0, 0],
          v: [0, hy, 0],
        })
      }
      const skirtFirst = b.idx.length
      const skirtSidePaint: Paint = { c: C.body, gloss: 0.14, course: 1 }
      const skirtObsPaint: Paint = { c: C.obsidian, gloss: 0.55 }
      b.sweep(skirtFrames, SKIRT_PROFILE, e => (e === 1 || e === 3 ? skirtSidePaint : skirtObsPaint), { capStart: true, capEnd: true })
      b.solidMesh(skirtFirst)
    }

    // A matte footing wraps the foundation skirt along the cross slope while staying
    // strictly inside the deck width and below the deck underside on any terrain (#2101).
    if (!opts.primaryLaunch && zCollarHi > zCollarLo + 0.5) {
      const steps = 12
      const width = Math.min(halfW - 0.25, skirtHalfW + 0.65)
      const collar: Frame[] = []
      for (let k = 0; k <= steps; k++) {
        const z = zCollarLo + ((zCollarHi - zCollarLo) * k) / steps
        const maxTop = sampleDeckY(z) - deckThick * 0.60
        const topL = Math.min(ground(centerX - width, z) + 0.25, maxTop)
        const topR = Math.min(ground(centerX + width, z) + 0.25, maxTop)
        collar.push({
          o: [centerX, (topL + topR) * 0.5 - 0.45, z],
          u: [width, (topR - topL) * 0.5, 0],
          v: [0, 0.45, 0],
        })
      }
      const collarFirst = b.idx.length
      const collarPaint: Paint = { c: mixc(C.rim, C.body, 0.45), gloss: 0.04 }
      b.sweep(collar, COLLAR_PROFILE, () => collarPaint, { smoothAlong: true, capStart: true, capEnd: true })
      // Solid wherever exposed beneath the elevated deck (#484).
      b.solidMesh(collarFirst)
    }
  }

  // Outward-beveled, funnel-flared guardrails seated flush along the flared deck edges: entry ends
  // widen smoothly outward at a shallow glancing angle and taper cleanly into the terrain so
  // incoming traffic never meets a 90-degree face or drops off the deck edge.
  if (!opts.primaryLaunch && opts.curbs !== false) {
    const i0 = opts.curbStartIdx ?? 0
    const i1 = opts.curbEndIdx ?? samples.length - 1
    const ch = opts.curbHeight ?? 0.52
    const taperLen = 2.6
    if (i1 > i0) {
      const curbObsPaint: Paint = { c: C.obsidian, gloss: 0.74 }
      const curbInnerPaint: Paint = { c: mixc(C.obsidian, C.body, 0.14), gloss: 0.68 }
      const startInset = i0 === 0 ? Math.min(0.14, 0.25 * (samples[1].z - samples[0].z)) : 0
      const endInset = i1 === samples.length - 1 ? Math.min(0.14, 0.25 * (samples[i1].z - samples[i1 - 1].z)) : 0
      const zMin = samples[i0].z + startInset
      const zMax = samples[i1].z - endInset

      for (const side of [-1, 1] as const) {
        const stations: { x: number; midY: number; hy: number; z: number; hw: number }[] = []
        for (let i = i0; i <= i1; i++) {
          const z = i === i0 ? zMin : i === i1 ? zMax : samples[i].z
          const dStart = Math.max(0, z - zMin)
          const dEnd = Math.max(0, zMax - z)
          const tStart = opts.funnelStart ? clamp01(dStart / flareLen) : 1
          const tEnd = opts.funnelEnd ? clamp01(dEnd / flareLen) : 1
          const localHalfW = deckHalfWAt(z)
          const cx = centerX + side * (localHalfW + 0.28)
          const deckY = samples[i].y
          const gHere = ground(cx, z)

          const funnelT = Math.min(tStart, tEnd)
          const inFunnel = funnelT < 1
          const riseSmooth = smooth01(clamp01(funnelT / 0.22))
          let topY: number
          let botY: number
          if (inFunnel) {
            const blendDeck = smooth01(funnelT)
            const buriedTop = Math.min(deckY, gHere) - 0.04
            const fullTop = deckY + ch * 0.90
            // Buried -0.04 m below terrain/deck at the flared mouth, rising smoothly to wheel-guiding height.
            topY = buriedTop * (1 - riseSmooth) + fullTop * riseSmooth
            const deckBot = deckY - 0.34
            const groundBot = Math.min(deckBot, gHere - 0.95)
            botY = deckBot * blendDeck + groundBot * (1 - blendDeck)
          } else {
            let endScale = 1
            if (opts.taperStart && dStart < taperLen) endScale = Math.min(endScale, smooth01(dStart / taperLen))
            if (opts.taperEnd && dEnd < taperLen) endScale = Math.min(endScale, smooth01(dEnd / taperLen))
            topY = deckY + 0.03 + (ch * 0.90 - 0.03) * endScale
            botY = deckY - 0.34
          }
          if (botY > topY - 0.24) botY = topY - 0.24
          const hw = 0.26 + 0.10 * riseSmooth
          stations.push({ x: cx, midY: (topY + botY) * 0.5, hy: (topY - botY) * 0.5, z, hw })
        }

        const cFrames: Frame[] = stations.map((p, k) => {
          const prev = stations[Math.max(0, k - 1)]
          const next = stations[Math.min(stations.length - 1, k + 1)]
          const tx = next.x - prev.x
          const tz = next.z - prev.z
          const len = Math.hypot(tx, tz) || 1
          // Horizontal normal perpendicular to the flared rail path in XZ.
          const nx = tz / len
          const nz = -tx / len
          return {
            o: [p.x, p.midY, p.z],
            u: [nx * p.hw, 0, nz * p.hw],
            v: [0, p.hy, 0],
          }
        })

        const innerEdge = side > 0 ? 3 : 1
        const curbFirst = b.idx.length
        b.sweep(cFrames, CURB_PROFILE, (e, t) => {
          if (e === 2) return { c: C.inlay, glow: 0.48 + 0.36 * Math.sin(Math.PI * t), gloss: 0.42 }
          if (e === innerEdge) return curbInnerPaint
          return curbObsPaint
        }, { smoothAlong: true, capStart: true, capEnd: true })
        // One welded trimesh (FIX_INTERNAL_EDGES) matches the flared guardrail 1:1 with zero
        // inter-segment seam snags and slick obsidian glancing friction so off-center entries
        // deflect cleanly onto the deck at speed (#484, #1326, #1362).
        b.solidMesh(curbFirst, { friction: 0.08 })
      }
    }
  }
}

/** Add a tapering monolith obelisk pillar seated deeply below local ground. */
function addBeaconPylon(
  b: ShapeBuilder,
  C: Colours,
  ground: GroundFn,
  x: number,
  z: number,
  topY: number,
  rx: number,
  rz: number,
  inlayFace: 'left' | 'right' | 'both',
): void {
  const foot = anchorY(ground, x, z, Math.max(rx, rz) + 1.5, 5.5)
  const collarTop = collarY(ground, x, z, Math.max(rx, rz) + 1) + 0.75
  const leanX = Math.sign(x || 1) * 0.55
  const pylonObsPaint: Paint = { c: C.obsidian, gloss: 0.85 }
  const pylonFrames = [
    level(x, foot, z, rx, rz, 0),
    level(x + leanX * 0.4, (foot + topY) * 0.5, z, rx * 0.78, rz * 0.82, 0),
    level(x + leanX, topY, z, rx * 0.42, rz * 0.48, 0),
  ]
  b.sweep(pylonFrames, BAR_PYLON, (e, t) => {
    const glowLeft = (inlayFace === 'left' || inlayFace === 'both') && e === 9
    const glowRight = (inlayFace === 'right' || inlayFace === 'both') && e === 3
    if (glowLeft || glowRight) return { c: C.inlay, glow: 0.4 + 0.55 * t, gloss: 0.4 }
    if (BAR_CHAMFERS.has(e)) return pylonObsPaint
    return { c: mixc(C.body, C.pale, 0.1 * t), gloss: 0.2, course: 1 }
  }, { capEnd: true })
  b.hulls(pylonFrames, BAR_PYLON, -Infinity)

  // Grounded stepped plinth collar
  const collarObsPaint: Paint = { c: C.obsidian, gloss: 0.65 }
  const collarPavingPaint: Paint = { c: C.paving, gloss: 0.1, course: 1 }
  const collarFrames = [
    level(x, foot, z, rx * 1.4, rz * 1.4, 0),
    level(x, collarTop, z, rx * 1.25, rz * 1.25, 0),
  ]
  b.sweep(collarFrames, BAR_PYLON_COLLAR, e => (BAR_CHAMFERS.has(e) ? collarObsPaint : collarPavingPaint), { capEnd: true })
  // The plinth is wider than the pylon's own collider: solid where it is drawn (#484).
  b.hulls(collarFrames, BAR_PYLON_COLLAR, -Infinity)
}

/** 1. Angular multi-stage monolithic launch ramp soaring to a cantilevered lip with beacon towers. */
function buildLaunchRamp(b: ShapeBuilder, C: Colours, ground: GroundFn, seed: number): void {
  const next = rng(seed)
  const { halfW, endZ, samples } = launchRampProfile(ground, next)

  addRampDeck(b, C, ground, samples, 0, halfW, 1.7, {
    primaryLaunch: true,
    inlayGlow: 0.78,
  })

  // Twin flanking angled monolith buttress ribs near the elevated prow + beacon spires clear of the deck.
  const ribH = samples[samples.length - 1].y + (7.5 + (11.0 - 7.5) * next())
  const finBodyPaint: Paint = { c: C.body, gloss: 0.2, course: 1 }
  for (const side of [-1, 1]) {
    addBeaconPylon(b, C, ground, side * (halfW + 3.6), endZ - 2.6, ribH, 1.35, 2.35, side < 0 ? 'right' : 'left')
    // Raked diagonal side fin bracing the high prow into the terrain
    const finX = side * (halfW + 2.65)
    const finBot = anchorY(ground, finX, endZ - 11, 2, 5)
    const finPts: V3[] = [
      [finX, finBot, endZ - 11.5],
      [finX, samples[samples.length - 1].y - 1.2, endZ - 2.5],
    ]
    const finFrames = mitred(finPts, UNIT_X)
    b.sweep(finFrames, BAR_LAUNCH_FIN, (e, t) => (
      e === 3 || e === 9 ? { c: C.inlay, glow: 0.35 + 0.45 * t, gloss: 0.4 } : finBodyPaint
    ), { capStart: true, capEnd: true })
    b.hulls(finFrames, BAR_LAUNCH_FIN, -Infinity)
  }
}

/** 2. Dual-ended monolithic spine speedway bridge with a transverse drivable underpass tunnel. */
function buildSpineRamp(b: ShapeBuilder, C: Colours, ground: GroundFn, seed: number): void {
  const d = dice(seed)
  const halfW = d.f(5.5, 6.2)
  const crestHalfL = d.f(3.2, 4.4)
  const rampSpan = d.f(15.5, 18.0)
  const outerZ = crestHalfL + rampSpan
  const funnelFlare = 2.35
  const funnelLen = 8.6
  const mouthHalfW = halfW + funnelFlare
  const gNegRaw = Math.min(
    ground(-mouthHalfW, -outerZ), ground(-halfW, -outerZ), ground(0, -outerZ), ground(halfW, -outerZ), ground(mouthHalfW, -outerZ),
  )
  const gPosRaw = Math.min(
    ground(-mouthHalfW, outerZ), ground(-halfW, outerZ), ground(0, outerZ), ground(halfW, outerZ), ground(mouthHalfW, outerZ),
  )
  const gMin = Math.min(gNegRaw, gPosRaw)
  const gCenter = ground(0, 0)
  const deckThick = 0.90
  // Keep underside clearance >= 5.55 m above gCenter at z = 0 for every vehicle including Leviathans.
  const crestY = Math.max(gMin + d.f(5.5, 6.4), gCenter + 5.55 + deckThick)

  // Shallow 1.2 cm ground burial avoids a floating toe while keeping ground emergence under ~2.8 deg.
  const gNeg = gNegRaw - 0.012
  const gPos = gPosRaw - 0.012
  const riseNeg = crestY - gNeg
  const risePos = crestY - gPos

  const easeIn = 0.36
  const easeOut = 0.30
  const spineY = (z: number): number => {
    const u = Math.max(0, Math.min(1, 1 - Math.abs(z) / outerZ))
    const h = smoothBridgeCurve(u, easeIn, easeOut)
    return z <= 0 ? gNeg + riseNeg * h : gPos + risePos * h
  }

  // Smooth C2 entry keeps funnel mouth flat, launch <= 30 deg, and slice steps <= 2.5 deg (#1326, #1362).
  const halfUs = bridgeCurveUs(easeIn, easeOut, 20, 2, 20)
  const samples: RampSample[] = []
  for (let i = 0; i < halfUs.length; i++) {
    const z = -outerZ * (1 - halfUs[i])
    samples.push({ z, y: spineY(z) })
  }
  for (let i = halfUs.length - 2; i >= 0; i--) {
    const z = outerZ * (1 - halfUs[i])
    samples.push({ z, y: spineY(z) })
  }

  // Underpass must remain open at (z=0), so build deck with openUnder: true and place piers flanking the tunnel.
  addRampDeck(b, C, ground, samples, 0, halfW, deckThick, {
    openUnder: true,
    curbStartIdx: 0,
    curbEndIdx: samples.length - 1,
    curbHeight: 0.82,
    funnelStart: true,
    funnelEnd: true,
    funnelFlare,
    funnelLen,
    inlayGlow: 0.68,
  })

  // Solid abutment piers either side of the transverse tunnel (-3.8..+3.8 along Z stays clear for vehicles along X!).
  const pierZ = crestHalfL + 4.4
  const pierInlayPaint: Paint = { c: C.inlay, glow: 0.45, gloss: 0.35 }
  const pierBodyPaint: Paint = { c: C.body, gloss: 0.16, course: 1 }
  for (const sz of [-pierZ, pierZ]) {
    const foot = anchorY(ground, 0, sz, halfW, 5)
    // Sample the lower outer edge of the pier (+1.9 m in |z|) so the pier embeds cleanly
    // into the smooth deck underside without ever poking through the driving surface.
    const outerEdgeZ = Math.sign(sz) * (Math.abs(sz) + 1.9)
    const pierTop = Math.min(spineY(outerEdgeZ) - deckThick * 0.55, spineY(sz) - deckThick * 0.85)
    if (pierTop > foot + 1) {
      const pierFrames = [
        level(0, foot, sz, halfW - 0.6, 2.2, 0),
        level(0, pierTop, sz, halfW - 0.8, 1.9, 0),
      ]
      b.sweep(pierFrames, BAR_SPINE_PIER, e => (
        e === 3 || e === 9 ? pierInlayPaint : pierBodyPaint
      ), { capEnd: true })
      b.hulls(pierFrames, BAR_SPINE_PIER, -Infinity)
    }
  }

  // Twin sentinel dorsal fins framing the bridge flanks clear of the transverse underpass (|z| <= 3.8).
  for (const side of [-1, 1]) {
    addBeaconPylon(b, C, ground, side * (halfW + 2.2), side * 6.5, crestY + d.f(5.5, 8.0), 1.05, 1.85, side < 0 ? 'right' : 'left')
  }
}

/** 3. Swept ascent to a cantilevered hexagonal monolith sky overlook deck facing the horizon. */
function buildSkyOverlook(b: ShapeBuilder, C: Colours, ground: GroundFn, seed: number): void {
  const d = dice(seed)
  const halfW = d.f(5.4, 6.0)
  const entryZ = -18.5
  const deckStartZ = 4.5
  const deckEndZ = 18.5
  const entryY = Math.min(ground(-halfW, entryZ), ground(0, entryZ), ground(halfW, entryZ)) - 0.08
  const midGround = Math.max(ground(-halfW, deckStartZ), ground(0, deckStartZ), ground(halfW, deckStartZ))
  const deckY = Math.max(entryY + d.f(6.2, 7.8), midGround + 5.0)
  const rise = deckY - entryY
  const span = deckStartZ - entryZ

  // Smooth C2 ascent from 0 deg at ground entry to 0 deg flush onto the hex sky deck.
  const easeIn = 0.48
  const easeOut = 0.30
  const us = bridgeCurveUs(easeIn, easeOut, 18, 2, 16)
  const rampSamples: RampSample[] = us.map(u => ({
    z: entryZ + span * u,
    y: entryY + rise * smoothBridgeCurve(u, easeIn, easeOut),
  }))
  addRampDeck(b, C, ground, rampSamples, 0, halfW, 1.35, {
    openUnder: false,
    curbStartIdx: 0,
    curbEndIdx: rampSamples.length - 1,
    curbHeight: 0.42,
    funnelStart: true,
    taperEnd: true,
    funnelFlare: 1.65,
    funnelLen: 5.8,
    inlayGlow: 0.72,
  })

  // Wide cantilevered prow platform from z = deckStartZ..deckEndZ.
  const deckHalfW = halfW + 2.4
  const deckMidZ = (deckStartZ + deckEndZ) * 0.5
  const deckHalfL = (deckEndZ - deckStartZ) * 0.5
  const platThick = 1.6
  const platTopPaint: Paint = { c: mixc(C.body, C.paving, 0.4), gloss: 0.25, course: 1 }
  const platObsPaint: Paint = { c: C.obsidian, gloss: 0.7 }
  const deckFrames = [
    level(0, deckY - platThick, deckMidZ, deckHalfW * 0.78, deckHalfL * 0.78, 0),
    level(0, deckY - platThick * 0.35, deckMidZ, deckHalfW + 0.25, deckHalfL + 0.25, 0),
    level(0, deckY, deckMidZ, deckHalfW, deckHalfL, 0),
  ]
  b.sweep(deckFrames, HEX_PROFILE, (_e, t) => (
    t > 0.75 ? platTopPaint : platObsPaint
  ), { capStart: true, capEnd: true })
  b.hulls(deckFrames, HEX_PROFILE, -Infinity)

  // Deep central pedestal pier anchored beneath the overlook prow, plus open horizon frame ribs.
  const pedZ = deckStartZ + 4.5
  const pedFoot = anchorY(ground, 0, pedZ, 5, 6)
  const pedBodyPaint: Paint = { c: C.body, gloss: 0.18, course: 1 }
  const pedObsPaint: Paint = { c: C.obsidian, gloss: 0.6 }
  const pedFrames = [
    level(0, pedFoot, pedZ, 3.6, 4.2, 0),
    level(0, deckY - platThick + 0.1, pedZ + 1.5, 2.8, 3.4, 0),
  ]
  b.sweep(pedFrames, OCT_PED_PROFILE, e => (e % 2 === 0 ? pedBodyPaint : pedObsPaint), { capEnd: true })
  b.hulls(pedFrames, OCT_PED_PROFILE, -Infinity)

  // Flanking open vista pylons framing the forward flight edge without blocking the launch prow.
  const crownH = deckY + d.f(10.5, 13.0)
  for (const side of [-1, 1]) {
    addBeaconPylon(b, C, ground, side * (deckHalfW - 0.6), deckMidZ - 1.5, crownH, 1.1, 1.6, side < 0 ? 'right' : 'left')
  }
}

/** 4. Ceremonial colonnade of leaning chevron ribs over an open 14 m wide drive-through runway. */
function buildChevronArcade(b: ShapeBuilder, C: Colours, ground: GroundFn, seed: number): void {
  const d = dice(seed)
  const ribCount = d.i(4, 6)
  const halfSpan = d.f(7.6, 8.8) // Clear interior width >= 13.6 m!
  const clearH = d.f(11.4, 14.2)
  const ribSpacing = d.f(7.8, 9.2)
  const totalLen = (ribCount - 1) * ribSpacing
  const baseRadius = halfSpan + 3.2
  b.drape(baseRadius, baseRadius - 2.2, ground, C.paving, C.rim, C.inlay)

  const ribObsPaint: Paint = { c: C.obsidian, gloss: 0.85 }
  const ribBodyPaint: Paint = { c: mixc(C.body, C.pale, 0.08), gloss: 0.2, course: 1 }
  const footObsPaint: Paint = { c: C.obsidian, gloss: 0.65 }
  const footPavingPaint: Paint = { c: C.paving, gloss: 0.1, course: 1 }

  for (let i = 0; i < ribCount; i++) {
    const z = -totalLen * 0.5 + i * ribSpacing
    const fGround = ground(-halfSpan, z)
    const rGround = ground(halfSpan, z)
    const fFoot = anchorY(ground, -halfSpan, z, 2.4, 5.5)
    const rFoot = anchorY(ground, halfSpan, z, 2.4, 5.5)
    const shoulderY = Math.max(fGround, rGround) + clearH * 0.64
    const peakY = Math.max(fGround, rGround) + clearH + 1.8
    const insetX = d.f(1.2, 2.2)
    const leanZ = ((i % 2 === 0 ? 1 : -1) * d.f(0.4, 1.4))

    const pts: V3[] = [
      [-halfSpan, fFoot, z],
      [-halfSpan + insetX * 0.55, shoulderY, z + leanZ * 0.5],
      [0, peakY, z + leanZ],
      [halfSpan - insetX * 0.55, shoulderY, z + leanZ * 0.5],
      [halfSpan, rFoot, z],
    ]
    const frames = mitred(pts, UNIT_Z)
    b.sweep(frames, BAR_ARCADE_RIB, (e, t) => {
      if (e === 3 || e === 9) return { c: C.inlay, glow: 0.55 + 0.35 * Math.sin(Math.PI * t), gloss: 0.45 }
      if (BAR_CHAMFERS.has(e)) return ribObsPaint
      return ribBodyPaint
    }, { capStart: true, capEnd: true })
    b.hulls(frames, BAR_ARCADE_RIB, -Infinity)

    for (const [px, foot, gy] of [[-halfSpan, fFoot, fGround], [halfSpan, rFoot, rGround]] as const) {
      const collar = [
        level(px, foot, z, 1.55, 1.75, 0),
        level(px, gy + 0.85, z, 1.38, 1.55, 0),
      ]
      b.sweep(collar, BAR_ARCADE_COLLAR, e => (BAR_CHAMFERS.has(e) ? footObsPaint : footPavingPaint), { capEnd: true })
      // The collar is wider than the rib's colliders: solid where it is drawn (#484).
      b.hulls(collar, BAR_ARCADE_COLLAR, -Infinity)
    }
  }
}

/** 5. Dual staggered opposing angular kickers straddling an inlaid monolithic plaza with a central spine. */
function buildSplitKickers(b: ShapeBuilder, C: Colours, ground: GroundFn, seed: number): void {
  const d = dice(seed)
  const rawLaneOffX = d.f(5.4, 6.2)
  const halfW = d.f(4.2, 4.8)
  // Keep both inner guardrails (halfW + 0.64 m) clear of the central divider fin (half-width 0.62 m) (#2101).
  const laneOffX = Math.max(rawLaneOffX, halfW + 1.42)
  const zBack = -19.5
  const zLip = -2.0
  const riseH = d.f(5.0, 6.2)
  const funnelFlare = 1.05
  const funnelLen = 5.4

  // Left lane launches +Z; right lane launches -Z.
  const kickerSegs = 18
  const lanes: {
    cx: number
    dir: 1 | -1
    ordered: RampSample[]
    zMin: number
    zMax: number
    deckYAt: (z: number) => number
    halfWAt: (z: number) => number
  }[] = []
  for (const lane of [-1, 1] as const) {
    const cx = lane * laneOffX
    const dir: 1 | -1 = lane < 0 ? 1 : -1
    const z0 = zBack * dir
    const z3 = zLip * dir
    const g0 = Math.min(ground(cx - halfW, z0), ground(cx, z0), ground(cx + halfW, z0)) - 0.04
    const topY = Math.max(g0 + riseH, ground(cx, z3) + 4.2)
    const rise = topY - g0
    const ordered: RampSample[] = Array.from({ length: kickerSegs + 1 }, (_, i) => {
      const u = i / kickerSegs
      // Constant-curvature quadratic kicker: 0 deg tangent at entry, cuts peak entry G-load >2x (#1362).
      const h = u * u
      return { z: z0 + (z3 - z0) * u, y: g0 + rise * h }
    })
    if (dir < 0) ordered.reverse()
    const zMin = ordered[0].z
    const zMax = ordered[ordered.length - 1].z
    const deckYAt = (z: number): number => {
      const clamped = Math.max(zMin, Math.min(zMax, z))
      const u = (clamped - z0) / (z3 - z0)
      return g0 + rise * u * u
    }
    const halfWAt = (z: number): number => {
      const dEntry = dir > 0 ? Math.max(0, z - zMin) : Math.max(0, zMax - z)
      const t = Math.max(0, Math.min(1, dEntry / funnelLen))
      return halfW + funnelFlare * (1 - t * t * (3 - 2 * t))
    }
    lanes.push({ cx, dir, ordered, zMin, zMax, deckYAt, halfWAt })
  }

  // Keep the draped circular plaza cleanly beneath the lower kicker approaches on sloped terrain (#2101).
  const pavingGround: GroundFn = (x, z) => {
    let y = ground(x, z)
    for (const lane of lanes) {
      const dz = z < lane.zMin ? lane.zMin - z : z > lane.zMax ? z - lane.zMax : 0
      if (dz >= 1.6) continue
      const hw = lane.halfWAt(z) + 1.15
      const dx = Math.max(0, Math.abs(x - lane.cx) - hw)
      const dist = Math.hypot(dx, dz)
      if (dist >= 1.6) continue
      const maxGround = lane.deckYAt(z) - PAVING_LIFT - 0.32
      if (y > maxGround) {
        const t = dist / 1.6
        const blend = 1 - t * t * (3 - 2 * t)
        y += (maxGround - y) * blend
      }
    }
    return y
  }
  b.drape(15.5, 13.0, pavingGround, C.paving, C.rim, C.inlay)

  for (const lane of lanes) {
    addRampDeck(b, C, ground, lane.ordered, lane.cx, halfW, 1.35, {
      curbStartIdx: 0,
      curbEndIdx: lane.ordered.length - 1,
      curbHeight: 0.38,
      funnelStart: lane.dir > 0,
      funnelEnd: lane.dir < 0,
      taperStart: lane.dir < 0,
      taperEnd: lane.dir > 0,
      funnelFlare,
      funnelLen,
      inlayGlow: 0.72,
    })
  }

  // Sculpted obsidian divider monolith fin centered safely between the two kicker lanes (`|x| <= 0.62 m`).
  const finFoot = anchorY(ground, 0, 0, 2, 5.5)
  const finTop = d.f(9.0, 12.5)
  const finObsPaint: Paint = { c: C.obsidian, gloss: 0.88 }
  const finBodyPaint: Paint = { c: C.body, gloss: 0.2, course: 1 }
  const finFrames = [
    level(0, finFoot, 0, 0.62, 5.5, 0),
    level(0, finTop * 0.55, 0, 0.54, 4.2, 0),
    level(0, finTop, 0, 0.32, 2.2, 0),
  ]
  b.sweep(finFrames, BAR_SPLIT_FIN, (e, t) => (
    e === 3 || e === 9 ? { c: C.inlay, glow: 0.5 + 0.45 * t, gloss: 0.4 }
      : BAR_CHAMFERS.has(e) ? finObsPaint
      : finBodyPaint
  ), { capEnd: true })
  b.hulls(finFrames, BAR_SPLIT_FIN, -Infinity)
}

const ARCH_BUILDERS: Record<ArchitectureKind, (b: ShapeBuilder, C: Colours, ground: GroundFn, seed: number) => void> = {
  'launch-ramp': buildLaunchRamp,
  'spine-ramp': buildSpineRamp,
  'sky-overlook': buildSkyOverlook,
  'chevron-arcade': buildChevronArcade,
  'split-kickers': buildSplitKickers,
}

/** Build merged outward-wound triangle geometry, surface attributes, and Rapier colliders for a structure. */
export function buildArchitectureShape(p: ArchitecturePlacement, ground: GroundFn = () => 0): MonumentShape {
  const C = architectureColours(p.look)
  const b = new ShapeBuilder()
  ARCH_BUILDERS[p.kind](b, C, ground, p.seed)
  const { stone, paving } = b.meshes(p.scale)
  return {
    ...stone,
    ...(paving ? { paving } : {}),
    colliders: b.colliders,
    fitted: b.fitted,
    height: b.top * p.scale,
  }
}
