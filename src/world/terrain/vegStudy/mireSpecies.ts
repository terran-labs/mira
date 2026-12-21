/**
 * Mire (`swamp`) procedural botanical species for the vegetation upgrade study (#802):
 *  1. Mesmerizing Animated Alien Star-Bloom (`alien-star-bloom`) — monumental 3.5-4.4 m tall
 *     bioluminescent botanical sculpture:
 *       - Wide ring of 8 thick, fluted, splayed basal root-buttresses hugging the mossy ground
 *       - Scalloped collar of 8 luminous pore-rimmed calyx lobes
 *       - 8-lobed deeply ribbed teardrop/bulbous outer bud that smoothly animates open and closed
 *         into a dramatic 8-pointed star-rosette flower
 *       - Swirling, spiraled inner petal-whorl corolla (3 concentric spiral rings)
 *       - 14 graceful, long, slender S-curved arching luminous stamen-tendrils with glowing
 *         pollen-bulb tips that weave and sway hypnotically in 3D via TSL vertex animation!
 *  2. Mire Jurassic / Cretaceous Giant Bog Fern & Ringed Horsetail / Prehistoric Cycad
 *     (`mire-jurassic-fern`)
 *  3. Mire Bioluminescent Fantasy Lotus & Giant Floating Lily Pads (`mire-fantasy-lotus`)
 *
 * 100% original Mira procedural botanical architecture — zero external references or bitmaps.
 */
import type * as THREE from 'three/webgpu'
import { rng } from '../noise'
import { mireUV } from './vegAtlasPaint'
import {
  VegMeshOut,
  add,
  addArchedFrond,
  addLoftedTube,
  lerp,
  mixRGB,
  norm3,
  smooth01,
  v3,
  type RGB,
  type Vec3,
} from './meshBuilder'
import type { VegLOD } from './tropicSpecies'

/**
 * 1. Mire Mesmerizing Animated Alien Star-Bloom (`alien-star-bloom`) — ~4.0 m monumental height.
 */
export function buildAlienStarBloom(
  seed: number,
  lod: VegLOD = 'hero',
  scale = 1.0,
  phaseOffset = 0.0,
): THREE.BufferGeometry {
  const hero = lod === 'hero'
  const random = rng(seed * 8039 + 7)
  const out = new VegMeshOut(true)
  const S = scale

  // ---------------------------------------------------------------------------
  // PART 0: Broad fluted mossy pedestal + 8 wide ground-hugging basal root-buttresses + scalloped pore-rimmed calyx collar
  // ---------------------------------------------------------------------------
  const pedRings = hero ? 10 : 6
  const pedPts: Vec3[] = []
  for (let i = 0; i <= pedRings; i++) {
    const t = i / pedRings
    pedPts.push(v3(0, (-0.22 + t * 1.36) * S, 0))
  }
  addLoftedTube(
    out,
    pedPts,
    hero ? 24 : 16,
    (t, ang) => {
      // Broad grounded mossy base tapering gracefully into a fluted collar bowl (zero hollow gap!)
      const baseSpread = Math.pow(Math.max(0, 1 - t * 2.1), 1.8) * 0.62
      const waist = 0.72 + baseSpread - 0.14 * Math.sin(t * Math.PI * 0.85) + 0.26 * smooth01(0.68, 1.0, t)
      const fluting = 1 + 0.18 * Math.cos(ang * 8) * (1 - 0.25 * t)
      return waist * S * fluting
    },
    (u, v) => mireUV('starBase', u, v * 0.72),
    {
      tintAt: t => mixRGB([0.52, 0.7, 0.56], [0.92, 1.04, 0.96], smooth01(0.1, 0.9, t)),
      shadeAt: t => lerp(0.55, 1.0, smooth01(0, 0.45, t)),
      glowAt: (t, ang) => {
        const poreBand = smooth01(0.72, 0.96, t)
        const lobeDot = Math.pow(0.5 + 0.5 * Math.cos(ang * 16), 4)
        return poreBand * (0.28 + 0.62 * lobeDot)
      },
      leaf: 0.25,
      animAt: (t, ang) => ({
        a: [0, phaseOffset, smooth01(0.6, 1.0, t), ang],
        b: [0, 0, 0, 0],
      }),
    },
  )

  // 8 thick, fluted, splayed basal root-buttresses hugging the mossy wetland mound seamlessly (botanical buttress fins, zero spider legs!)
  const buttressCount = 8
  for (let i = 0; i < buttressCount; i++) {
    const az = (i / buttressCount) * Math.PI * 2
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const sx = -dz
    const sz = dx
    const reach = lerp(1.78, 2.08, random()) * S
    const bSegs = hero ? 10 : 6
    const wSegs = hero ? 6 : 4
    const cols = wSegs + 1
    const start = out.position.length / 3

    for (let li = 0; li <= bSegs; li++) {
      const t = li / bSegs
      const r = lerp(0.38 * S, reach, Math.pow(t, 0.86))
      // Sculpted organic buttress fin ridge sloping smoothly from pedestal waist straight into mossy soil
      const ridgeH = (0.94 * Math.pow(1 - t, 1.35) + 0.12 * Math.sin(t * Math.PI)) * S
      const halfW = lerp(0.38, 0.14, Math.pow(t, 0.72)) * S * (1 + 0.15 * Math.sin(t * Math.PI * 2))

      for (let wi = 0; wi <= wSegs; wi++) {
        const vFrac = wi / wSegs
        const across = vFrac * 2 - 1 // -1..+1 across buttress fin
        const absA = Math.abs(across)
        // Broad grounded bell-shaped cross-section that hugs the ground continuously all the way out!
        const profile = Math.pow(Math.max(0, 1 - absA * absA), 1.35)
        const flute = 1 + 0.14 * Math.cos(absA * Math.PI * 3)
        const py = lerp(-0.24 * S, ridgeH * flute, profile)
        const px = dx * r + sx * across * halfW
        const pz = dz * r + sz * across * halfW
        const n = norm3(v3(dx * 0.35 + sx * across * 0.85, 0.65 * (1 - absA * 0.5) + 0.25, dz * 0.35 + sz * across * 0.85))
        const glow = (1 - smooth01(0.0, 0.35, t)) * (1 - absA) * 0.22
        const tint = mixRGB([0.64, 0.88, 0.74], [0.42, 0.58, 0.44], smooth01(0.25, 1.0, t))
        out.vertex(
          v3(px, py, pz),
          n,
          lerp(0.95, 0.58, t * 0.7 + absA * 0.3),
          tint,
          mireUV('starBase', vFrac, Math.min(0.65, t * 0.65)),
          0.18,
          0,
          glow,
          [0, phaseOffset, 0, az],
          [0, 0, 0, 0],
        )
      }
    }
    for (let li = 0; li < bSegs; li++) {
      for (let wi = 0; wi < wSegs; wi++) {
        const a = start + li * cols + wi
        out.quad(a, a + cols, a + cols + 1, a + 1)
      }
    }
  }

  // Scalloped collar of 8 luminous pore-rimmed calyx lobes cradling the bud base
  for (let i = 0; i < 8; i++) {
    const az = ((i + 0.5) / 8) * Math.PI * 2
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const sx = -dz
    const sz = dx
    const lSegs = hero ? 6 : 4
    const wSegs = hero ? 6 : 4
    const cols = wSegs + 1
    const start = out.position.length / 3

    for (let li = 0; li <= lSegs; li++) {
      const u = li / lSegs
      const r = (0.58 + 0.52 * Math.sin(u * Math.PI * 0.72) + 0.14 * u) * S
      const y = (0.86 + 0.54 * Math.sin(u * Math.PI * 0.78) - 0.16 * u * u) * S
      const halfW = (0.42 * Math.sin(Math.PI * Math.pow(Math.min(1, u * 0.92 + 0.08), 0.7))) * S
      for (let wi = 0; wi <= wSegs; wi++) {
        const vFrac = wi / wSegs
        const across = vFrac * 2 - 1
        const edgeRoll = 0.08 * S * (1 - across * across) * Math.sin(u * Math.PI)
        const px = dx * (r + edgeRoll) + sx * across * halfW
        const py = y - 0.06 * S * across * across
        const pz = dz * (r + edgeRoll) + sz * across * halfW
        const n = norm3(v3(dx * 0.72 + sx * across * 0.35, 0.62, dz * 0.72 + sz * across * 0.35))
        // Glowing turquoise pore-rim band along the outer scalloped margin
        const poreRim = smooth01(0.55, 0.95, u) * (0.45 + 0.55 * Math.pow(Math.abs(across), 1.5))
        const poreDots = Math.pow(0.5 + 0.5 * Math.cos(across * Math.PI * 3), 6)
        const glow = poreRim * (0.45 + 0.55 * poreDots)
        const tint = mixRGB([0.74, 0.94, 0.84], [0.88, 1.18, 1.12], glow)
        out.vertex(
          v3(px, py, pz),
          n,
          lerp(0.74, 1.06, u),
          tint,
          mireUV('starBase', vFrac, 0.68 + u * 0.28),
          0.45,
          0,
          glow,
          [0, phaseOffset, u, az],
          [0, 0, 0, 0],
        )
      }
    }
    for (let li = 0; li < lSegs; li++) {
      for (let wi = 0; wi < wSegs; wi++) {
        const a = start + li * cols + wi
        const b = a + 1
        const c = a + cols + 1
        const d = a + cols
        out.quad(a, d, c, b)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // PART 1: 8-lobed deeply ribbed bulbous teardrop outer petals (hinge smoothly from bud -> 8-star rosette!)
  // ---------------------------------------------------------------------------
  const pivotR = 0.46 * S
  const pivotY = 1.08 * S
  const budHeight = 2.15 * S
  const outerPetals = 8

  for (let i = 0; i < outerPetals; i++) {
    const az = (i / outerPetals) * Math.PI * 2
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const sx = -dz
    const sz = dx
    const lSegs = hero ? 14 : 8
    const wSegs = hero ? 6 : 4
    const cols = wSegs + 1

    // Build BOTH outer sculpted dorsal surface (deeply ribbed emerald/jade) AND inner pearlescent concave surface
    // so each petal has solid sculptural botanical thickness from every camera angle!
    for (const face of [1, -1] as const) {
      const start = out.position.length / 3
      const isOuter = face === 1
      for (let li = 0; li <= lSegs; li++) {
        const u = li / lSegs // 0 base hinge -> 1 pointed teardrop apex
        // Closed bulbous teardrop bud profile: swells out to r=0.84*S around u=0.35, gracefully converges to pointed tip at r=0.05*S
        const rBulge =
          pivotR * (1 - u) +
          (0.62 * S * Math.sin(Math.PI * Math.pow(u, 0.78)) + 0.045 * S * (1 - u))
        const y = pivotY + budHeight * Math.pow(u, 0.94)
        // Angular span slightly wider than 2*PI/8 at belly so closed bud interlocks seamlessly with sculptural seams
        const sectorHalf = (Math.PI / outerPetals) * (1.06 * Math.sin(Math.PI * Math.pow(Math.min(1, u * 0.94 + 0.06), 0.72)))
        const halfW = Math.max(0.015 * S, rBulge * Math.sin(sectorHalf) * 1.12)

        for (let wi = 0; wi <= wSegs; wi++) {
          const vFrac = wi / wSegs
          const across = vFrac * 2 - 1 // -1..+1
          const absA = Math.abs(across)

          // Deep exterior dorsal keel rib + cupped boat-shaped petal thickness!
          const ribProfile = Math.pow(Math.max(0, 1 - absA * 1.35), 2.2) * 0.16 * S * Math.sin(u * Math.PI)
          const secondaryFlute = Math.cos(absA * Math.PI * 2.5) * 0.028 * S * Math.sin(u * Math.PI)
          const cupCurvature = (1 - across * across) * 0.12 * S * Math.sin(u * Math.PI)
          const wallThick = (0.045 * (1 - 0.65 * absA) * Math.sin(Math.PI * Math.pow(u, 0.75)) + 0.012) * S

          const radOffset = isOuter
            ? cupCurvature + ribProfile + secondaryFlute + wallThick
            : cupCurvature - wallThick * 0.55

          const rLocal = rBulge + radOffset
          const px = dx * rLocal + sx * across * halfW
          const py = y
          const pz = dz * rLocal + sz * across * halfW

          // Smooth analytical normal for both exterior ribbed shell and pearlescent interior
          const drdu = Math.cos(Math.PI * Math.pow(Math.min(0.99, u), 0.78)) * 0.65
          const nx = (dx + sx * across * 0.68) * face
          const ny = (-drdu * 0.55 + (isOuter ? 0.18 : 0.42))
          const nz = (dz + sz * across * 0.68) * face

          // Rich iridescent emerald/jade exterior vs luminous pearlescent orchid-aqua interior!
          const tint: RGB = isOuter
            ? mixRGB([0.78, 0.98, 0.9], [1.05, 1.02, 1.18], smooth01(0.45, 0.98, u) * 0.65 + absA * 0.35)
            : mixRGB([0.92, 1.16, 1.12], [1.22, 0.94, 1.28], smooth01(0.2, 0.92, u))
          const shade = isOuter ? lerp(0.74, 1.08, smooth01(0.05, 0.65, u)) : lerp(0.88, 1.16, smooth01(0.05, 0.7, u))
          // Subtle glowing vein lines on outer seams; vivid inner-petal bioluminescence on interior!
          const glow = isOuter
            ? (1 - smooth01(0.0, 0.25, absA)) * 0.35 * smooth01(0.15, 0.9, u) + smooth01(0.8, 1.0, absA) * 0.25
            : lerp(0.85, 0.42, u) * (0.65 + 0.35 * (1 - absA))

          out.vertex(
            v3(px, py, pz),
            norm3(v3(nx, ny, nz)),
            shade,
            tint,
            mireUV('starPetal', u, vFrac),
            isOuter ? 0.55 : 0.95,
            0,
            glow,
            [1, phaseOffset, u, az],
            [pivotR, pivotY, 1.24, 0],
          )
        }
      }
      for (let li = 0; li < lSegs; li++) {
        for (let wi = 0; wi < wSegs; wi++) {
          const a = start + li * cols + wi
          const b = a + 1
          const c = a + cols + 1
          const d = a + cols
          if (isOuter) out.quad(a, d, c, b)
          else out.quad(a, b, c, d)
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // PART 2: Swirling, spiraled inner petal-whorl corolla (3 concentric spiral rings + glowing heart core!)
  // ---------------------------------------------------------------------------
  const corollaRings = hero
    ? [
        { n: 8, rBase: 0.34, len: 1.32, w: 0.42, openAng: 0.88, swirl: 0.46, yOff: 1.12, tint0: [0.82, 1.22, 1.14] as RGB, tint1: [1.18, 0.88, 1.28] as RGB },
        { n: 8, rBase: 0.24, len: 1.08, w: 0.34, openAng: 0.62, swirl: 0.56, yOff: 1.16, tint0: [0.95, 1.28, 1.16] as RGB, tint1: [1.24, 0.96, 1.26] as RGB },
        { n: 6, rBase: 0.14, len: 0.82, w: 0.28, openAng: 0.38, swirl: 0.64, yOff: 1.20, tint0: [1.15, 1.32, 1.12] as RGB, tint1: [1.28, 1.14, 1.32] as RGB },
      ]
    : [
        { n: 8, rBase: 0.32, len: 1.26, w: 0.46, openAng: 0.84, swirl: 0.48, yOff: 1.12, tint0: [0.85, 1.22, 1.14] as RGB, tint1: [1.2, 0.9, 1.28] as RGB },
        { n: 6, rBase: 0.18, len: 0.92, w: 0.34, openAng: 0.46, swirl: 0.58, yOff: 1.18, tint0: [1.08, 1.3, 1.14] as RGB, tint1: [1.26, 1.08, 1.3] as RGB },
      ]

  corollaRings.forEach((ring, ri) => {
    const az0 = ri * 0.42 + 0.2
    for (let i = 0; i < ring.n; i++) {
      const az = az0 + (i / ring.n) * Math.PI * 2
      const lSegs = hero ? 7 : 4
      const wSegs = hero ? 4 : 2
      const cols = wSegs + 1
      const start = out.position.length / 3

      for (let li = 0; li <= lSegs; li++) {
        const u = li / lSegs
        // Spiral twist around the vertical axis so the inner corolla forms a mesmerizing vortex swirl!
        const aSwirl = az + ring.swirl * Math.pow(u, 1.15)
        const dx = Math.cos(aSwirl)
        const dz = Math.sin(aSwirl)
        const sx = -dz
        const sz = dx
        const r = (ring.rBase + 0.24 * Math.sin(u * Math.PI * 0.82) * (1 - 0.35 * u)) * S
        const y = (ring.yOff + ring.len * u) * S
        const halfW = ring.w * 0.5 * S * Math.sin(Math.PI * Math.pow(Math.min(1, u * 0.94 + 0.06), 0.74))

        for (let wi = 0; wi <= wSegs; wi++) {
          const vFrac = wi / wSegs
          const across = vFrac * 2 - 1
          const cup = (1 - across * across) * 0.08 * S * Math.sin(u * Math.PI)
          const px = dx * (r + cup) + sx * across * halfW
          const py = y
          const pz = dz * (r + cup) + sz * across * halfW
          const n = norm3(v3(dx * 0.65 - sx * across * 0.42, 0.72, dz * 0.65 - sz * across * 0.42))
          const tint = mixRGB(ring.tint0, ring.tint1, u)
          const glow = lerp(1.0, 0.62, u)
          out.vertex(
            v3(px, py, pz),
            n,
            lerp(0.95, 1.15, u),
            tint,
            mireUV('starCorolla', u, vFrac),
            1.0,
            0,
            glow,
            [2, phaseOffset, u, az],
            [ring.rBase * S, ring.yOff * S, ring.openAng, 0],
          )
        }
      }
      for (let li = 0; li < lSegs; li++) {
        for (let wi = 0; wi < wSegs; wi++) {
          const a = start + li * cols + wi
          const b = a + 1
          const c = a + cols + 1
          const d = a + cols
          out.quad(a, d, c, b)
        }
      }
    }
  })

  // Glowing bioluminescent heart dome at the core of the corolla
  const corePts = [v3(0, 1.12 * S, 0), v3(0, 1.28 * S, 0), v3(0, 1.44 * S, 0)]
  addLoftedTube(
    out,
    corePts,
    hero ? 12 : 8,
    t => Math.cos(t * Math.PI * 0.46) * 0.24 * S,
    (u, v) => mireUV('starCorolla', 0.25 + v * 0.3, 0.5 + Math.cos(u * Math.PI * 2) * 0.2),
    {
      tintAt: () => [1.0, 1.38, 1.25],
      shadeAt: () => 1.15,
      glowAt: () => 1.0,
      leaf: 0.9,
      capTip: true,
      animAt: () => ({ a: [0, phaseOffset, 0.5, 0], b: [0, 0, 0, 0] }),
    },
  )

  // ---------------------------------------------------------------------------
  // PART 3: 14 graceful long slender S-curved arching luminous stamen-tendrils with glowing pollen-bulb tips!
  // ---------------------------------------------------------------------------
  const tendrilPivotY = 1.24 * S
  const tendrils = hero
    ? [
        // 6 tall graceful inner sentinel tendrils soaring up to ~4.1 m
        ...Array.from({ length: 6 }, (_, i) => ({
          az: (i / 6) * Math.PI * 2 + 0.15,
          height: lerp(2.35, 2.75, (i % 3) / 2),
          reach: lerp(0.62, 0.92, ((i + 1) % 3) / 2),
          swirl: 0.42 * (i % 2 === 0 ? 1 : -1),
          sway: 1.05,
          bulbR: 0.068,
        })),
        // 8 sweeping outer S-curved arching filament stalks weaving out to ~1.35 m radius
        ...Array.from({ length: 8 }, (_, i) => ({
          az: (i / 8) * Math.PI * 2 + 0.38,
          height: lerp(1.65, 2.18, (i % 4) / 3),
          reach: lerp(0.95, 1.38, ((i + 2) % 4) / 3),
          swirl: 0.55 * (i % 2 === 0 ? -1 : 1),
          sway: 1.25,
          bulbR: 0.06,
        })),
      ]
    : Array.from({ length: 8 }, (_, i) => ({
        az: (i / 8) * Math.PI * 2 + 0.2,
        height: i % 2 === 0 ? 2.65 : 1.95,
        reach: i % 2 === 0 ? 0.78 : 1.18,
        swirl: 0.45 * (i % 2 === 0 ? 1 : -1),
        sway: 1.1,
        bulbR: 0.082,
      }))

  tendrils.forEach((td, ti) => {
    const segs = hero ? 14 : 9
    const pts: Vec3[] = []
    for (let k = 0; k <= segs; k++) {
      const t = k / segs
      // Elegant botanical S-curve: sweeps smoothly outward, inflects upward, arches gracefully at the glowing pollen-bulb tip!
      const a = td.az + td.swirl * Math.sin(t * Math.PI * 0.9) * t
      const r =
        (0.08 + td.reach * (Math.pow(t, 1.25) * 0.85 + 0.22 * Math.sin(t * Math.PI * 1.35))) * S
      const y =
        tendrilPivotY +
        td.height * S * (Math.pow(t, 0.88) - 0.14 * Math.pow(Math.max(0, t - 0.72) / 0.28, 2))
      pts.push(v3(Math.cos(a) * r, y, Math.sin(a) * r))
    }

    // Slender translucent glowing filament stalk
    addLoftedTube(
      out,
      pts,
      hero ? 6 : 4,
      t => lerp(0.028, 0.012, Math.pow(t, 0.7)) * S,
      (u, v) => mireUV('starCorolla', Math.min(0.95, 0.15 + v * 0.75), 0.5 + (u - 0.5) * 0.2),
      {
        tintAt: t => mixRGB([0.56, 1.08, 0.98], [0.95, 1.35, 1.28], t),
        shadeAt: () => 1.1,
        glowAt: t => lerp(0.55, 1.0, Math.pow(t, 0.7)),
        leaf: 0.9,
        animAt: t => ({
          a: [3, phaseOffset + ti * 0.23, t, td.az],
          b: [0, tendrilPivotY, 0, td.sway],
        }),
      },
    )

    // Sculpted luminous teardrop pollen-bulb crowning the tip of each filament stalk!
    const tip = pts[pts.length - 1]
    const prev = pts[pts.length - 2]
    const tipDir = norm3(v3(tip.x - prev.x, tip.y - prev.y, tip.z - prev.z))
    const bulbLen = td.bulbR * 3.1 * S
    const bulbPts: Vec3[] = []
    for (let k = 0; k <= 6; k++) {
      const f = k / 6
      bulbPts.push(add(tip, tipDir, (f - 0.15) * bulbLen))
    }
    addLoftedTube(
      out,
      bulbPts,
      hero ? 8 : 6,
      (t, ang) => {
        const env = Math.sin(Math.PI * Math.pow(t, 0.65)) * td.bulbR * S
        return env * (1 + 0.1 * Math.cos(ang * 5))
      },
      (u, v) => mireUV('starCorolla', 0.15 + v * 0.4, 0.5 + (u - 0.5) * 0.25),
      {
        tintAt: t => mixRGB([0.75, 1.35, 1.25], [1.38, 1.22, 1.45], t),
        shadeAt: () => 1.25,
        glowAt: () => 1.0,
        leaf: 1.0,
        capTip: true,
        animAt: () => ({
          a: [3, phaseOffset + ti * 0.23, 1.0, td.az],
          b: [0, tendrilPivotY, 0, td.sway],
        }),
      },
    )
  })

  return out.build(`alien-star-bloom-${lod}`)
}

/**
 * 2a. Mire Jurassic Giant Bog Tree Fern (`mire-jurassic-fern`) — 5.2 to 8.0 m mossy prehistoric fern.
 */
export function buildMireJurassicFern(seed: number, lod: VegLOD = 'hero', height = 6.8): THREE.BufferGeometry {
  const hero = lod === 'hero'
  const random = rng(seed * 8051 + 19)
  const out = new VegMeshOut(false)
  const s = height / 6.8

  // Gnarly mossy curved peat-brown caudex trunk
  const leanAz = random() * Math.PI * 2
  const leanAmt = height * lerp(0.08, 0.16, random())
  const rings = hero ? 15 : 9
  const spine: Vec3[] = []
  for (let i = 0; i <= rings; i++) {
    const t = i / rings
    const bend = Math.sin(t * Math.PI * 0.85) * leanAmt
    const gnarl = Math.sin(t * Math.PI * 2.5) * 0.18 * s
    spine.push(
      v3(
        Math.cos(leanAz) * bend - Math.sin(leanAz) * gnarl,
        -0.25 + t * (height + 0.25),
        Math.sin(leanAz) * bend + Math.cos(leanAz) * gnarl,
      ),
    )
  }

  addLoftedTube(
    out,
    spine,
    hero ? 10 : 7,
    (t, ang) => {
      const flare = Math.pow(Math.max(0, 1 - t * 3.5), 2) * 0.28
      const crownSwell = smooth01(0.84, 1.0, t) * 0.12
      const r = (lerp(0.32, 0.22, Math.pow(t, 0.65)) + flare + crownSwell) * s
      return r * (1 + 0.09 * Math.sin(ang * 5 + t * 14))
    },
    (u, v) => mireUV('mireBark', u, ((v % 1) + 1) % 1),
    {
      uvVScale: Math.max(3, Math.round(height * 0.65)),
      tintAt: t => mixRGB([0.62, 0.76, 0.62], [0.85, 0.96, 0.8], smooth01(0.15, 0.85, t)),
      shadeAt: t => lerp(0.55, 0.95, smooth01(0, 0.35, t)),
      swayAt: t => 0.16 * t * t,
      capTip: true,
    },
  )

  const crown = spine[spine.length - 1]

  // Curled dark-emerald/bronze bog fiddlehead crosiers
  const crosiers = hero ? 4 : 2
  for (let i = 0; i < crosiers; i++) {
    const az = (i / crosiers) * Math.PI * 2 + random() * 0.4
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const pts: Vec3[] = []
    for (let k = 0; k <= 5; k++) {
      const t = k / 5
      pts.push(v3(crown.x + dx * (0.08 + 0.14 * t) * s, crown.y + 0.72 * s * t, crown.z + dz * (0.08 + 0.14 * t) * s))
    }
    const cc = add(pts[pts.length - 1], v3(dx * 0.12 * s, 0.04 * s, dz * 0.12 * s))
    for (let k = 1; k <= 10; k++) {
      const f = k / 10
      const th = Math.PI + f * Math.PI * 2.8
      const rad = 0.12 * s * Math.pow(0.25, f)
      pts.push(v3(cc.x + dx * Math.cos(th) * rad, cc.y + Math.sin(th) * rad, cc.z + dz * Math.cos(th) * rad))
    }
    addLoftedTube(
      out,
      pts,
      5,
      t => lerp(0.048, 0.015, t) * s,
      (u, v) => mireUV('mireBark', u, v % 1),
      {
        tintAt: t => mixRGB([0.55, 0.78, 0.56], [0.74, 1.05, 0.78], t),
        shadeAt: () => 0.95,
        swayAt: t => 0.2 * t,
        capTip: true,
      },
    )
  }

  // Lush dark-emerald / verdigris prehistoric bipinnate bog fronds
  const tiers = hero
    ? [
        { count: 9, reach: [3.6, 4.4], rise: [0.95, 1.3], droop: [1.45, 2.0], width: 0.96, yOff: -0.1 },
        { count: 7, reach: [2.7, 3.5], rise: [1.5, 1.95], droop: [0.85, 1.25], width: 0.84, yOff: 0.05 },
        { count: 5, reach: [1.7, 2.2], rise: [1.7, 2.15], droop: [0.35, 0.65], width: 0.68, yOff: 0.12 },
      ]
    : [
        { count: 6, reach: [3.5, 4.3], rise: [1.0, 1.3], droop: [1.4, 1.95], width: 1.0, yOff: -0.08 },
        { count: 5, reach: [2.4, 3.2], rise: [1.5, 1.95], droop: [0.75, 1.15], width: 0.86, yOff: 0.06 },
      ]

  tiers.forEach((tier, ti) => {
    const az0 = ti * 0.48 + random() * 0.35
    for (let i = 0; i < tier.count; i++) {
      const az = az0 + (i / tier.count) * Math.PI * 2 + (random() - 0.5) * 0.24
      const dx = Math.cos(az)
      const dz = Math.sin(az)
      const reach = lerp(tier.reach[0], tier.reach[1], random()) * s
      const rise = lerp(tier.rise[0], tier.rise[1], random()) * s
      const droop = lerp(tier.droop[0], tier.droop[1], random()) * s
      const segs = hero ? 9 : 6
      const pts: Vec3[] = []
      for (let k = 0; k <= segs; k++) {
        const t = k / segs
        const r = 0.16 * s + reach * Math.pow(t, 0.88)
        const y = crown.y + tier.yOff + rise * Math.sin(t * Math.PI * 0.72) - droop * Math.pow(t, 2.1)
        pts.push(v3(crown.x + dx * r, y, crown.z + dz * r))
      }
      const wMax = tier.width * s * lerp(0.9, 1.14, random())
      const tone = lerp(0.86, 1.08, random())
      addArchedFrond(
        out,
        pts,
        t => wMax * (0.14 + 0.86 * Math.sin(Math.PI * Math.pow(t, 0.72))),
        (u, v) => mireUV('mireFernFrond', u, v),
        {
          camber: 0.26,
          roll: (random() - 0.5) * 0.24,
          widthSegs: hero ? 4 : 2,
          tintAt: t => mixRGB([0.82, 0.96, 0.88], [0.96, 1.12, 0.98], smooth01(0.25, 0.95, t)),
          shadeAt: t => lerp(0.55, 1.04, smooth01(0.05, 0.55, t)) * tone,
          swayBase: 0.18,
          swayTip: 0.92,
        },
      )
    }
  })

  return out.build(`mire-jurassic-fern-${lod}`)
}

/**
 * 2b. Mire Ringed Cretaceous Horsetail Spires & Prehistoric Cycad Cluster (`mire-horsetail-cycad`).
 */
export function buildMireHorsetailCycad(seed: number, lod: VegLOD = 'hero', height = 4.6): THREE.BufferGeometry {
  const hero = lod === 'hero'
  const random = rng(seed * 8059 + 31)
  const out = new VegMeshOut(false)
  const s = height / 4.6

  // Cluster of 4 tall segmented jointed Cretaceous Equisetum/horsetail spires
  const spires = hero ? 4 : 3
  for (let sp = 0; sp < spires; sp++) {
    const az = (sp / spires) * Math.PI * 2 + random() * 0.45
    const baseR = sp === 0 ? 0.08 * s : lerp(0.32, 0.65, random()) * s
    const h = height * (sp === 0 ? 1.05 : lerp(0.68, 0.92, random()))
    const leanX = Math.cos(az) * h * 0.08
    const leanZ = Math.sin(az) * h * 0.08
    const bx = Math.cos(az) * baseR
    const bz = Math.sin(az) * baseR
    const nodes = hero ? 10 : 7
    const pts: Vec3[] = []
    for (let k = 0; k <= nodes * 2; k++) {
      const t = k / (nodes * 2)
      pts.push(v3(bx + leanX * t * t, -0.2 + t * (h + 0.2), bz + leanZ * t * t))
    }

    // Jointed ringed stalk with distinctive dark nodal bulges
    addLoftedTube(
      out,
      pts,
      hero ? 8 : 5,
      t => {
        const nodePulse = Math.pow(Math.abs(Math.sin(t * Math.PI * nodes)), 8) * 0.025
        return (lerp(0.11, 0.036, Math.pow(t, 0.78)) + nodePulse) * s
      },
      (u, v) => mireUV('mireBark', u, ((v * 2) % 1 + 1) % 1),
      {
        uvVScale: nodes * 0.5,
        tintAt: t => mixRGB([0.62, 0.82, 0.64], [0.88, 1.12, 0.86], t),
        shadeAt: t => lerp(0.65, 1.05, t),
        swayAt: t => 0.35 * t * t,
        capTip: true,
      },
    )

    // Lush whorls of prehistoric needle-fronds at upper nodes
    const firstWhorl = Math.floor(nodes * 0.28)
    for (let wn = firstWhorl; wn < nodes; wn++) {
      const tf = wn / nodes
      const center = pts[wn * 2]
      const whorlRadius = lerp(1.28, 0.52, (wn - firstWhorl) / Math.max(1, nodes - firstWhorl)) * s
      const blades = hero ? 8 : 5
      for (let b = 0; b < blades; b++) {
        const ba = (b / blades) * Math.PI * 2 + wn * 0.55
        const dx = Math.cos(ba)
        const dz = Math.sin(ba)
        const bPts = [
          center,
          v3(center.x + dx * whorlRadius * 0.52, center.y + whorlRadius * 0.22, center.z + dz * whorlRadius * 0.52),
          v3(center.x + dx * whorlRadius, center.y - whorlRadius * 0.18, center.z + dz * whorlRadius),
        ]
        addArchedFrond(
          out,
          bPts,
          t => whorlRadius * 0.5 * Math.sin(Math.PI * (0.14 + 0.86 * t)),
          (u, v) => mireUV('horsetailFrond', u, v),
          {
            camber: 0.22,
            widthSegs: 2,
            tintAt: t => mixRGB([0.74, 0.98, 0.86], [0.98, 1.26, 1.08], t),
            shadeAt: () => lerp(0.78, 1.06, tf),
            swayBase: 0.35 * tf * tf,
            swayTip: 0.35 * tf * tf + 0.45,
            glowAt: t => smooth01(0.65, 1.0, t) * 0.2,
          },
        )
      }
    }

    // Terminal glowing spore strobilus cone at spire tip
    const tip = pts[pts.length - 1]
    const strobPts = [tip, add(tip, v3(0, 0.18 * s, 0)), add(tip, v3(0, 0.36 * s, 0))]
    addLoftedTube(
      out,
      strobPts,
      6,
      t => Math.sin(Math.PI * Math.pow(t, 0.72)) * 0.068 * s,
      (u, v) => mireUV('starBase', u, 0.7 + v * 0.25),
      {
        tintAt: () => [0.85, 1.18, 0.92],
        shadeAt: () => 1.08,
        swayAt: () => 0.42,
        glowAt: t => 0.3 + 0.5 * Math.sin(t * Math.PI),
        leaf: 0.5,
        capTip: true,
      },
    )
  }

  // Low armored prehistoric Mire Cycad rosette beside the horsetail spires
  const cycadCenter = v3(0.95 * s, 0, 0.45 * s)
  const caudexPts = [
    add(cycadCenter, v3(0, -0.15, 0)),
    add(cycadCenter, v3(0, 0.42 * s, 0)),
    add(cycadCenter, v3(0, 0.82 * s, 0)),
  ]
  addLoftedTube(
    out,
    caudexPts,
    hero ? 9 : 6,
    (t, ang) => lerp(0.32, 0.24, t) * s * (1 + 0.09 * Math.cos(ang * 7 + t * 10)),
    (u, v) => mireUV('mireBark', u, v % 1),
    {
      tintAt: () => [0.68, 0.76, 0.64],
      shadeAt: t => lerp(0.6, 0.92, t),
      capTip: true,
    },
  )
  const cycadTop = caudexPts[caudexPts.length - 1]
  // Glowing amber-jade prehistoric ovulate cycad cone in the center of the crown
  const conePts = [cycadTop, add(cycadTop, v3(0, 0.22 * s, 0)), add(cycadTop, v3(0, 0.46 * s, 0))]
  addLoftedTube(
    out,
    conePts,
    hero ? 8 : 5,
    t => Math.sin(Math.PI * Math.pow(t, 0.72)) * 0.13 * s,
    (u, v) => mireUV('starBase', u, 0.7 + v * 0.25),
    {
      tintAt: () => [0.95, 1.18, 0.74],
      shadeAt: () => 1.08,
      glowAt: t => 0.28 + 0.4 * Math.sin(t * Math.PI),
      leaf: 0.5,
      capTip: true,
    },
  )
  const cycadFronds = hero ? 18 : 10
  for (let i = 0; i < cycadFronds; i++) {
    const az = (i / cycadFronds) * Math.PI * 2 + (random() - 0.5) * 0.14
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const inner = i % 2 === 1
    const reach = (inner ? 1.55 : 2.15) * s
    const rise = (inner ? 1.08 : 0.72) * s
    const pts: Vec3[] = []
    for (let k = 0; k <= 5; k++) {
      const t = k / 5
      pts.push(v3(cycadTop.x + dx * reach * t, cycadTop.y + rise * Math.sin(t * Math.PI * 0.78) - 0.48 * s * t * t, cycadTop.z + dz * reach * t))
    }
    addArchedFrond(
      out,
      pts,
      t => 0.56 * s * Math.sin(Math.PI * Math.pow(t, 0.72)),
      (u, v) => mireUV('horsetailFrond', u, v),
      {
        camber: 0.28,
        widthSegs: 2,
        tintAt: t => mixRGB([0.68, 0.94, 0.84], [0.94, 1.2, 1.04], t),
        shadeAt: t => lerp(0.65, 1.05, t),
        swayBase: 0.08,
        swayTip: 0.42,
      },
    )
  }

  return out.build(`mire-horsetail-cycad-${lod}`)
}

/**
 * 3a. Mire Bioluminescent Giant Floating Lily Pad (1.6 to 3.6 m diameter)
 * Dark jade-emerald ruffled Victoria pad with glowing violet-cyan radiating veins and cleft notch.
 */
export function buildMireLilyPad(
  seed: number,
  diameter = 2.6,
  lod: VegLOD = 'hero',
): THREE.BufferGeometry {
  const hero = lod === 'hero'
  const random = rng(seed * 8069 + 13)
  const out = new VegMeshOut(false)
  const R = diameter * 0.5
  const rimH = Math.min(0.16, Math.max(0.07, diameter * 0.052))

  const radialSegs = hero ? 6 : 4
  const angSegs = hero ? 40 : 24
  const notchGap = 0.28
  const start = out.position.length / 3
  const totalRings = radialSegs + 2
  const phase = random() * Math.PI * 2

  for (let ri = 0; ri < totalRings; ri++) {
    let rFrac: number
    let baseY: number
    let rimTint: number
    if (ri <= radialSegs - 1) {
      const f = ri / (radialSegs - 1)
      rFrac = f * 0.89
      baseY = 0.018 + 0.022 * Math.sin(f * Math.PI)
      rimTint = 0
    } else if (ri === radialSegs) {
      rFrac = 0.91
      baseY = 0.02 + rimH * 0.55
      rimTint = 0.55
    } else {
      rFrac = 0.895
      baseY = 0.02 + rimH
      rimTint = 1.0
    }

    for (let ai = 0; ai <= angSegs; ai++) {
      const af = ai / angSegs
      const ang = notchGap * 0.5 + af * (Math.PI * 2 - notchGap)
      const ruffle =
        rimTint > 0
          ? (0.015 * Math.sin(ang * 14 + phase) + 0.009 * Math.cos(ang * 21)) * (diameter / 2.4)
          : 0.006 * Math.sin(ang * 13) * rFrac
      const rad = rFrac * R + ruffle * 0.55
      const x = Math.cos(ang) * rad
      const z = Math.sin(ang) * rad
      const y = baseY + ruffle
      const uvRad = rimTint > 0 ? 0.455 + rimTint * 0.012 : rFrac * 0.49
      const uAtlas = 0.5 + Math.cos(ang) * uvRad
      const vAtlas = 0.5 + Math.sin(ang) * uvRad
      const n =
        rimTint > 0.3
          ? norm3(v3(Math.cos(ang) * 0.72, 0.68, Math.sin(ang) * 0.72))
          : norm3(v3(Math.cos(ang) * 0.06, 1.0, Math.sin(ang) * 0.06))
      const veinPulse = Math.pow(0.5 + 0.5 * Math.cos(ang * 13), 8) * smooth01(0.15, 0.9, rFrac)
      const glow = Math.max(veinPulse * 0.55, rimTint * 0.42)
      const tint = mixRGB([0.88, 1.02, 0.98], [1.05, 0.82, 1.24], rimTint * 0.65)
      out.vertex(
        v3(x, y, z),
        n,
        lerp(0.88, 1.04, rFrac),
        tint,
        mireUV('mireLilyPad', uAtlas, vAtlas),
        0.75,
        0.5 + 0.5 * rFrac,
        glow,
      )
    }
  }

  const stride = angSegs + 1
  for (let ri = 0; ri < totalRings - 1; ri++) {
    for (let ai = 0; ai < angSegs; ai++) {
      const a = start + ri * stride + ai
      const b = a + 1
      const c = a + stride + 1
      const d = a + stride
      out.quad(a, b, c, d)
    }
  }

  return out.build(`mire-lilypad-${lod}`)
}

/**
 * 3b. Mire Bioluminescent Fantasy Lotus (`mire-fantasy-lotus`) — 1.3 to 2.1 m glowing jade & violet crown.
 */
export function buildMireFantasyLotus(seed: number, lod: VegLOD = 'hero', scale = 1.0): THREE.BufferGeometry {
  const hero = lod === 'hero'
  const random = rng(seed * 8081 + 41)
  const out = new VegMeshOut(false)
  const S = scale

  const addPetal = (
    origin: Vec3,
    az: number,
    length: number,
    maxW: number,
    pitch: number,
    cup: number,
    reflex: number,
    tint0: RGB,
    tint1: RGB,
    g0: number,
    g1: number,
  ) => {
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const sx = -dz
    const sz = dx
    const lSegs = hero ? 7 : 4
    const wSegs = hero ? 4 : 2
    const cols = wSegs + 1
    const start = out.position.length / 3
    for (let i = 0; i <= lSegs; i++) {
      const u = i / lSegs
      const r = length * Math.sin(u * Math.PI * 0.52) * Math.cos(pitch * 0.55) + length * 0.42 * u * Math.cos(pitch)
      const y = length * (u * Math.sin(pitch) + 0.24 * Math.sin(u * Math.PI) * Math.cos(pitch * 0.6) - reflex * 0.26 * Math.pow(u, 2.4))
      const halfW = maxW * 0.5 * Math.sin(Math.PI * Math.pow(Math.min(1, u * 0.96 + 0.04), 0.76))
      for (let j = 0; j <= wSegs; j++) {
        const vFrac = j / wSegs
        const across = vFrac * 2 - 1
        const cOff = cup * (1 - across * across) * Math.sin(u * Math.PI)
        const px = origin.x + dx * (r + cOff * Math.sin(pitch)) + sx * across * halfW
        const py = origin.y + y - cOff * Math.cos(pitch)
        const pz = origin.z + dz * (r + cOff * Math.sin(pitch)) + sz * across * halfW
        const n = norm3(v3(dx * 0.5 - sx * across * 0.48, 0.76, dz * 0.5 - sz * across * 0.48))
        const tint = mixRGB(tint0, tint1, smooth01(0.15, 0.92, u))
        const glow = lerp(g0, g1, u)
        out.vertex(v3(px, py, pz), n, lerp(0.88, 1.12, u), tint, mireUV('mireLotusPetal', u, vFrac), 1.0, 0.45 + 0.55 * u, glow)
      }
    }
    for (let i = 0; i < lSegs; i++) {
      for (let j = 0; j < wSegs; j++) {
        const a = start + i * cols + j
        out.quad(a, a + cols, a + cols + 1, a + 1)
      }
    }
  }

  const whorls = hero
    ? [
        { n: 9, r0: 0.14, len: 1.02, w: 0.52, pitch: 0.2, cup: 0.16, reflex: 0.4, t0: [0.55, 1.08, 0.98] as RGB, t1: [0.96, 0.78, 1.24] as RGB, g0: 0.42, g1: 0.28 },
        { n: 8, r0: 0.12, len: 0.88, w: 0.46, pitch: 0.52, cup: 0.19, reflex: 0.24, t0: [0.72, 1.18, 1.12] as RGB, t1: [1.14, 0.86, 1.32] as RGB, g0: 0.62, g1: 0.45 },
        { n: 7, r0: 0.09, len: 0.72, w: 0.38, pitch: 0.86, cup: 0.18, reflex: 0.1, t0: [0.88, 1.28, 1.2] as RGB, t1: [1.24, 1.02, 1.38] as RGB, g0: 0.85, g1: 0.62 },
        { n: 6, r0: 0.07, len: 0.52, w: 0.3, pitch: 1.16, cup: 0.15, reflex: -0.04, t0: [1.05, 1.38, 1.26] as RGB, t1: [1.3, 1.16, 1.42] as RGB, g0: 1.0, g1: 0.78 },
      ]
    : [
        { n: 7, r0: 0.14, len: 0.98, w: 0.58, pitch: 0.24, cup: 0.16, reflex: 0.34, t0: [0.6, 1.1, 1.0] as RGB, t1: [1.0, 0.8, 1.26] as RGB, g0: 0.48, g1: 0.3 },
        { n: 6, r0: 0.1, len: 0.72, w: 0.42, pitch: 0.78, cup: 0.18, reflex: 0.12, t0: [0.88, 1.26, 1.2] as RGB, t1: [1.24, 1.0, 1.36] as RGB, g0: 0.82, g1: 0.58 },
      ]

  whorls.forEach((w, wi) => {
    const azOff = wi * 0.47 + random() * 0.25
    for (let i = 0; i < w.n; i++) {
      const az = azOff + (i / w.n) * Math.PI * 2 + (random() - 0.5) * 0.08
      const j = lerp(0.94, 1.06, random())
      addPetal(
        v3(Math.cos(az) * w.r0 * S, (0.05 + wi * 0.025) * S, Math.sin(az) * w.r0 * S),
        az,
        w.len * S * j,
        w.w * S * j,
        w.pitch,
        w.cup * S,
        w.reflex,
        w.t0,
        w.t1,
        w.g0,
        w.g1,
      )
    }
  })

  // Glowing cyan-gold heart & arching luminous stamen filaments
  const podPts = [v3(0, 0.05 * S, 0), v3(0, 0.22 * S, 0), v3(0, 0.32 * S, 0)]
  addLoftedTube(
    out,
    podPts,
    hero ? 12 : 8,
    t => lerp(0.08, 0.2, t) * S,
    (u, v) => mireUV('starCorolla', 0.2 + v * 0.25, 0.5 + (u - 0.5) * 0.2),
    {
      tintAt: () => [0.95, 1.4, 1.28],
      shadeAt: () => 1.2,
      swayAt: () => 0.45,
      glowAt: () => 1.0,
      leaf: 0.9,
      capTip: true,
    },
  )

  const stamens = hero ? 18 : 8
  for (let i = 0; i < stamens; i++) {
    const az = (i / stamens) * Math.PI * 2 + random() * 0.14
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const r0 = 0.16 * S
    const h = lerp(0.36, 0.56, random()) * S
    const stPts = [
      v3(dx * r0, 0.1 * S, dz * r0),
      v3(dx * (r0 + 0.1 * S), 0.1 * S + h * 0.58, dz * (r0 + 0.1 * S)),
      v3(dx * (r0 + 0.17 * S), 0.1 * S + h, dz * (r0 + 0.17 * S)),
    ]
    addLoftedTube(
      out,
      stPts,
      4,
      t => (t > 0.78 ? 0.028 : 0.011) * S,
      (u, v) => mireUV('starCorolla', 0.15 + v * 0.2, 0.5),
      {
        tintAt: t => mixRGB([0.68, 1.28, 1.2], [1.28, 1.15, 1.45], t),
        shadeAt: () => 1.2,
        swayAt: t => 0.5 + 0.7 * t,
        glowAt: () => 1.0,
        leaf: 1.0,
        capTip: true,
      },
    )
  }

  return out.build(`mire-fantasy-lotus-${lod}`)
}
