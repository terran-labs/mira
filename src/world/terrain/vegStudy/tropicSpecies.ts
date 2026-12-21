/**
 * Tropic (`archipelago`) procedural botanical species for the vegetation upgrade study (#802):
 *  1. Giant Tree Fern (`giant-tree-fern`) — towering 5.5-8.5 m fibrous trunk, curled fiddlehead
 *     crosiers, hanging aged skirt fronds, and sweeping multi-tier bipinnate canopy fronds.
 *  2. Cretaceous Coastal Palm / Cycad-Pandanus (`cretaceous-palm`) — sweeping curved ringed trunk,
 *     flared arched prop-roots, clustered prehistoric seed cones, and broad radiating palm-cycad crown.
 *  3. Tropic Victoria Floating Lily Pads + Photorealistic & Oversized Fantasy Lotus (`tropic-lotus`) —
 *     upturned ruffled rims, radial underside ribs, cleft notches, multi-tiered cupped veined petals,
 *     and glowing golden seed receptacles & stamens.
 *
 * Every species builds both `hero` and `mid` LOD geometries from the exact same deterministic seed,
 * ready for Mira's instanced forest renderer and hemi-octahedral impostor baking.
 */
import type * as THREE from 'three/webgpu'
import { rng } from '../noise'
import { tropicUV } from './vegAtlasPaint'
import {
  VegMeshOut,
  WHITE,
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

export type VegLOD = 'hero' | 'mid'

/**
 * Curled fiddlehead crosier (logarithmic spiral young fern shoot emerging from the crown apex).
 */
function addFiddleheadCrosier(
  out: VegMeshOut,
  base: Vec3,
  az: number,
  height: number,
  scale: number,
  hero: boolean,
): void {
  const dx = Math.cos(az)
  const dz = Math.sin(az)
  const pts: Vec3[] = []
  const stemSegs = hero ? 6 : 4
  const spiralSegs = hero ? 14 : 9

  // Rising curved stalk
  for (let i = 0; i <= stemSegs; i++) {
    const t = i / stemSegs
    const reach = 0.08 * scale + 0.16 * scale * Math.sin(t * Math.PI * 0.65)
    pts.push(v3(base.x + dx * reach, base.y + height * t, base.z + dz * reach))
  }

  // Tight inward logarithmic coil at the tip
  const coilCenter = add(pts[pts.length - 1], v3(dx * 0.14 * scale, 0.04 * scale, dz * 0.14 * scale))
  const r0 = 0.14 * scale
  for (let i = 1; i <= spiralSegs; i++) {
    const s = i / spiralSegs
    const theta = Math.PI + s * Math.PI * 3.1
    const rad = r0 * Math.pow(0.24, s)
    const horiz = Math.cos(theta) * rad
    const vert = Math.sin(theta) * rad
    pts.push(v3(coilCenter.x + dx * horiz, coilCenter.y + vert, coilCenter.z + dz * horiz))
  }

  addLoftedTube(
    out,
    pts,
    hero ? 7 : 5,
    t => lerp(0.052, 0.015, Math.pow(t, 0.85)) * scale,
    (u, v) => tropicUV('fiddlehead', u, v % 1),
    {
      uvVScale: 2.5,
      tintAt: t => mixRGB([0.78, 0.56, 0.34], [1.05, 0.86, 0.42], smooth01(0.45, 0.95, t)),
      shadeAt: t => lerp(0.75, 1.05, t),
      swayAt: t => 0.18 * t,
      capTip: true,
    },
  )
}

/**
 * 1. Tropic Giant Tree Fern (`giant-tree-fern`) — 5.5 to 8.5 m tall.
 */
export function buildGiantTreeFern(seed: number, lod: VegLOD = 'hero', height = 7.2): THREE.BufferGeometry {
  const hero = lod === 'hero'
  const random = rng(seed * 8021 + 11)
  const out = new VegMeshOut(false)

  // Gently sweeping fibrous trunk spine
  const leanAz = random() * Math.PI * 2
  const leanAmt = height * lerp(0.06, 0.12, random())
  const trunkRings = hero ? 16 : 10
  const spine: Vec3[] = []
  for (let i = 0; i <= trunkRings; i++) {
    const t = i / trunkRings
    const sCurve = Math.sin(t * Math.PI * 0.92) * leanAmt + Math.sin(t * Math.PI * 2.1) * 0.14
    spine.push(v3(Math.cos(leanAz) * sCurve, -0.25 + t * (height + 0.25), Math.sin(leanAz) * sCurve))
  }

  addLoftedTube(
    out,
    spine,
    hero ? 11 : 7,
    (t, ang) => {
      // Wide fibrous buttress base tapering gracefully, swelling slightly into the shaggy crown head
      const baseFlare = Math.pow(Math.max(0, 1 - t * 3.8), 2.1) * 0.28
      const crownSwell = smooth01(0.84, 1.0, t) * 0.11
      const baseR = lerp(0.30, 0.21, Math.pow(t, 0.65)) + baseFlare + crownSwell
      const rough = 1 + 0.08 * Math.sin(ang * 5 + t * 18) + 0.04 * Math.cos(ang * 9 - t * 24)
      return baseR * rough
    },
    (u, v) => tropicUV('fernBark', u, ((v % 1) + 1) % 1),
    {
      uvVScale: Math.max(3, Math.round(height * 0.7)),
      tintAt: t => mixRGB([0.78, 0.72, 0.64], [0.95, 0.88, 0.76], smooth01(0.15, 0.85, t)),
      shadeAt: t => lerp(0.58, 0.98, smooth01(0.0, 0.3, t)) * lerp(1.0, 0.72, smooth01(0.82, 1.0, t)),
      swayAt: t => 0.18 * t * t,
      capTip: true,
    },
  )

  const crown = spine[spine.length - 1]

  // Curled velvety fiddlehead crosiers unfurling in the center of the crown
  const crosiers = hero ? 5 : 3
  for (let i = 0; i < crosiers; i++) {
    const az = (i / crosiers) * Math.PI * 2 + random() * 0.5
    const h = lerp(0.55, 0.95, random()) * (height / 7.2)
    addFiddleheadCrosier(out, add(crown, v3(Math.cos(az) * 0.08, -0.05, Math.sin(az) * 0.08)), az, h, height / 7.2, hero)
  }

  // Hanging skirt of aged golden-russet fronds tucked under the live crown
  const skirtCount = hero ? 7 : 4
  for (let i = 0; i < skirtCount; i++) {
    const az = (i / skirtCount) * Math.PI * 2 + random() * 0.45
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const reach = lerp(1.4, 2.0, random()) * (height / 7.2)
    const segs = hero ? 6 : 4
    const pts: Vec3[] = []
    for (let k = 0; k <= segs; k++) {
      const t = k / segs
      const r = 0.18 + reach * Math.pow(t, 0.85) * 0.55
      const y = crown.y - 0.18 + 0.16 * Math.sin(t * Math.PI * 0.5) - reach * 1.15 * t * t
      pts.push(v3(crown.x + dx * r, y, crown.z + dz * r))
    }
    addArchedFrond(
      out,
      pts,
      t => 0.44 * (0.25 + 0.85 * Math.sin(Math.PI * Math.pow(t, 0.72))) * (height / 7.2),
      (u, v) => tropicUV('treeFernFrond', u, v),
      {
        camber: 0.28,
        roll: (random() - 0.5) * 0.35,
        widthSegs: 2,
        tintAt: t => mixRGB([0.55, 0.38, 0.22], [0.76, 0.54, 0.26], t),
        shadeAt: t => lerp(0.42, 0.76, t),
        swayBase: 0.16,
        swayTip: 0.52,
      },
    )
  }

  // Sweeping multi-tier bipinnate green canopy fronds (3 tiers: outer wide arch, mid sweeping arch, inner rising plume)
  const tiers = hero
    ? [
        { count: 9, reach: [3.7, 4.5], rise: [1.05, 1.38], droop: [1.35, 1.85], width: 0.92, yOff: -0.1, tint: [0.96, 1.02, 0.92] as RGB },
        { count: 7, reach: [2.8, 3.6], rise: [1.55, 2.05], droop: [0.82, 1.25], width: 0.82, yOff: 0.04, tint: [1.04, 1.08, 0.92] as RGB },
        { count: 5, reach: [1.7, 2.3], rise: [1.75, 2.25], droop: [0.35, 0.65], width: 0.66, yOff: 0.12, tint: [1.14, 1.16, 0.88] as RGB },
      ]
    : [
        { count: 6, reach: [3.6, 4.4], rise: [1.05, 1.38], droop: [1.35, 1.8], width: 0.98, yOff: -0.08, tint: [0.98, 1.02, 0.92] as RGB },
        { count: 5, reach: [2.5, 3.3], rise: [1.55, 2.0], droop: [0.75, 1.15], width: 0.86, yOff: 0.06, tint: [1.08, 1.12, 0.9] as RGB },
      ]

  const scaleH = height / 7.2
  tiers.forEach((tier, ti) => {
    const azOffset = ti * 0.42 + random() * 0.3
    for (let i = 0; i < tier.count; i++) {
      const az = azOffset + (i / tier.count) * Math.PI * 2 + (random() - 0.5) * 0.24
      const dx = Math.cos(az)
      const dz = Math.sin(az)
      const reach = lerp(tier.reach[0], tier.reach[1], random()) * scaleH
      const rise = lerp(tier.rise[0], tier.rise[1], random()) * scaleH
      const droop = lerp(tier.droop[0], tier.droop[1], random()) * scaleH
      const segs = hero ? 9 : 6
      const pts: Vec3[] = []
      const sideCurl = (random() - 0.5) * 0.28
      for (let k = 0; k <= segs; k++) {
        const t = k / segs
        // Classic graceful tree-fern parabolic arch: rises strongly from crown, crests at t~0.42, sweeps softly downward
        const r = 0.16 + reach * Math.pow(t, 0.88)
        const y = crown.y + tier.yOff + rise * Math.sin(t * Math.PI * 0.72) - droop * Math.pow(t, 2.15)
        const lat = sideCurl * reach * t * t
        pts.push(v3(crown.x + dx * r - dz * lat, y, crown.z + dz * r + dx * lat))
      }
      const wMax = tier.width * scaleH * lerp(0.9, 1.14, random())
      const frondTone = lerp(0.88, 1.08, random())
      addArchedFrond(
        out,
        pts,
        t => wMax * (0.14 + 0.86 * Math.sin(Math.PI * Math.pow(t, 0.74))),
        (u, v) => tropicUV('treeFernFrond', u, v),
        {
          camber: 0.24,
          roll: (random() - 0.5) * 0.24,
          widthSegs: hero ? 4 : 2,
          tintAt: (t, across) => {
            const sunTip = smooth01(0.3, 0.95, t) * 0.55 + Math.abs(across) * 0.2
            return mixRGB([tier.tint[0] * 0.86, tier.tint[1] * 0.9, tier.tint[2] * 0.88], [tier.tint[0] * 1.12, tier.tint[1] * 1.08, tier.tint[2] * 0.92], sunTip)
          },
          shadeAt: t => lerp(0.55, 1.06, smooth01(0.05, 0.55, t)) * frondTone,
          swayBase: 0.22,
          swayTip: 1.05,
        },
      )
    }
  })

  return out.build(`giant-tree-fern-${lod}`)
}

/**
 * 2. Tropic Cretaceous Coastal Palm / Cycad-Pandanus (`cretaceous-palm`) — 6.8 to 9.6 m tall.
 */
export function buildCretaceousPalm(seed: number, lod: VegLOD = 'hero', height = 8.4): THREE.BufferGeometry {
  const hero = lod === 'hero'
  const random = rng(seed * 8023 + 17)
  const out = new VegMeshOut(false)
  const s = height / 8.4

  // Graceful sweeping coastal curve: leans seaward then turns skyward at the crown
  const sweepAz = random() * Math.PI * 2
  const sweepDist = height * lerp(0.18, 0.28, random())
  const trunkRings = hero ? 18 : 11
  const spine: Vec3[] = []
  for (let i = 0; i <= trunkRings; i++) {
    const t = i / trunkRings
    const curve = Math.sin(t * Math.PI * 0.78) * sweepDist
    const twist = Math.sin(t * Math.PI * 1.6) * 0.24 * s
    spine.push(
      v3(
        Math.cos(sweepAz) * curve - Math.sin(sweepAz) * twist,
        -0.25 + t * (height + 0.25),
        Math.sin(sweepAz) * curve + Math.cos(sweepAz) * twist,
      ),
    )
  }

  // Ringed curved trunk with subtle annular bulges
  addLoftedTube(
    out,
    spine,
    hero ? 10 : 7,
    (t, ang) => {
      const baseSwelling = Math.pow(Math.max(0, 1 - t * 4.5), 2) * 0.14
      const crownNeck = smooth01(0.86, 1.0, t) * 0.12
      const ringRidge = 1 + 0.045 * Math.sin(t * Math.PI * 36)
      const r = (lerp(0.32, 0.19, Math.pow(t, 0.6)) + baseSwelling + crownNeck) * s * ringRidge
      return r * (1 + 0.03 * Math.cos(ang * 5))
    },
    (u, v) => tropicUV('palmBark', u, ((v % 1) + 1) % 1),
    {
      uvVScale: Math.max(4, Math.round(height * 0.62)),
      tintAt: t => mixRGB([0.82, 0.78, 0.72], [0.98, 0.94, 0.86], smooth01(0.1, 0.8, t)),
      shadeAt: t => lerp(0.62, 1.0, smooth01(0, 0.25, t)),
      swayAt: t => 0.25 * t * t,
      capTip: true,
    },
  )

  // Flared Pandanus-style arching stilt / prop-roots gripping the sandbank
  const propCount = hero ? 8 : 5
  for (let i = 0; i < propCount; i++) {
    const az = (i / propCount) * Math.PI * 2 + (random() - 0.5) * 0.28
    const attachIdx = Math.max(2, Math.round(trunkRings * lerp(0.12, 0.24, random())))
    const attach = spine[Math.min(attachIdx, spine.length - 1)]
    const footR = lerp(0.85, 1.45, random()) * s
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const rootPts: Vec3[] = []
    const rSegs = hero ? 7 : 5
    for (let k = 0; k <= rSegs; k++) {
      const t = k / rSegs
      const r = lerp(0.16 * s, footR, Math.pow(t, 0.82))
      const y = lerp(attach.y, -0.28, Math.pow(t, 1.45)) + Math.sin(t * Math.PI) * 0.22 * s
      rootPts.push(v3(attach.x * (1 - t * 0.3) + dx * r, y, attach.z * (1 - t * 0.3) + dz * r))
    }
    addLoftedTube(
      out,
      rootPts,
      hero ? 6 : 5,
      t => lerp(0.088, 0.048, t) * s,
      (u, v) => tropicUV('palmBark', u, ((v % 1) + 1) % 1),
      {
        uvVScale: 2,
        tintAt: t => mixRGB([0.76, 0.68, 0.58], [0.58, 0.52, 0.42], t),
        shadeAt: t => lerp(0.85, 0.55, t),
        swayAt: t => 0.04 * (1 - t),
      },
    )
  }

  const crown = spine[spine.length - 1]

  // Clustered prehistoric cycad/pandanus golden-russet seed cones tucked beneath the crown fronds
  const cones = hero ? 5 : 3
  for (let i = 0; i < cones; i++) {
    const az = (i / cones) * Math.PI * 2 + random() * 0.4
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const conePts: Vec3[] = []
    const coneLen = lerp(0.46, 0.64, random()) * s
    for (let k = 0; k <= 6; k++) {
      const t = k / 6
      conePts.push(v3(crown.x + dx * (0.24 * s + 0.16 * s * t), crown.y - 0.14 * s - coneLen * t, crown.z + dz * (0.24 * s + 0.16 * s * t)))
    }
    addLoftedTube(
      out,
      conePts,
      hero ? 8 : 5,
      (t, ang) => Math.sin(Math.PI * Math.pow(t, 0.78)) * 0.16 * s * (1 + 0.08 * Math.cos(ang * 6 + t * 14)),
      (u, v) => tropicUV('fiddlehead', u, v % 1),
      {
        tintAt: t => mixRGB([0.92, 0.62, 0.24], [1.14, 0.86, 0.34], smooth01(0.2, 0.85, t)),
        shadeAt: t => lerp(0.65, 1.02, Math.sin(t * Math.PI)),
        swayAt: () => 0.25,
        capTip: true,
      },
    )
  }

  // Broad prehistoric palm-cycad crown fronds (3 sweeping tiers)
  const tiers = hero
    ? [
        { count: 9, reach: [3.2, 4.1], rise: [0.85, 1.25], droop: [1.55, 2.15], width: 0.94, tile: 'palmFrond' as const },
        { count: 7, reach: [2.7, 3.4], rise: [1.55, 2.1], droop: [0.95, 1.45], width: 0.86, tile: 'palmFrond' as const },
        { count: 5, reach: [1.7, 2.3], rise: [1.85, 2.35], droop: [0.35, 0.68], width: 0.68, tile: 'cycadFrond' as const },
      ]
    : [
        { count: 7, reach: [3.1, 4.0], rise: [0.9, 1.3], droop: [1.5, 2.1], width: 1.0, tile: 'palmFrond' as const },
        { count: 5, reach: [2.3, 3.0], rise: [1.55, 2.1], droop: [0.75, 1.2], width: 0.86, tile: 'palmFrond' as const },
      ]

  tiers.forEach((tier, ti) => {
    const az0 = ti * 0.55 + random() * 0.4
    for (let i = 0; i < tier.count; i++) {
      const az = az0 + (i / tier.count) * Math.PI * 2 + (random() - 0.5) * 0.26
      const dx = Math.cos(az)
      const dz = Math.sin(az)
      const reach = lerp(tier.reach[0], tier.reach[1], random()) * s
      const rise = lerp(tier.rise[0], tier.rise[1], random()) * s
      const droop = lerp(tier.droop[0], tier.droop[1], random()) * s
      const segs = hero ? 9 : 6
      const pts: Vec3[] = []
      for (let k = 0; k <= segs; k++) {
        const t = k / segs
        const r = 0.14 * s + reach * Math.pow(t, 0.85)
        const y = crown.y + rise * Math.sin(t * Math.PI * 0.72) - droop * Math.pow(t, 2.2)
        pts.push(v3(crown.x + dx * r, y, crown.z + dz * r))
      }
      const wMax = tier.width * s * lerp(0.88, 1.15, random())
      const tone = lerp(0.88, 1.08, random())
      addArchedFrond(
        out,
        pts,
        t => wMax * (0.18 + 0.82 * Math.sin(Math.PI * Math.pow(t, 0.68))),
        (u, v) => tropicUV(tier.tile, u, v),
        {
          camber: 0.32,
          roll: (random() - 0.5) * 0.28,
          widthSegs: hero ? 4 : 2,
          tintAt: t => mixRGB([0.92, 0.98, 0.88], [1.1, 1.12, 0.86], smooth01(0.25, 0.95, t)),
          shadeAt: t => lerp(0.62, 1.08, smooth01(0.05, 0.5, t)) * tone,
          swayBase: 0.26,
          swayTip: 1.15,
        },
      )
    }
  })

  return out.build(`cretaceous-palm-${lod}`)
}

/**
 * 3a. Tropic Victoria-style Giant Floating Lily Pad (1.5 to 3.5 m diameter).
 * Features upturned ruffled perimeter rim, cleft V-notch cutout, gentle surface undulation,
 * and structural underside radial ribs.
 */
export function buildTropicLilyPad(
  seed: number,
  diameter = 2.4,
  lod: VegLOD = 'hero',
): THREE.BufferGeometry {
  const hero = lod === 'hero'
  const random = rng(seed * 8027 + 5)
  const out = new VegMeshOut(false)
  const R = diameter * 0.5
  const rimH = Math.min(0.16, Math.max(0.065, diameter * 0.052))

  // Polar mesh with cleft notch opening around angle 0 (gap of ~16 degrees)
  const radialSegs = hero ? 6 : 4
  const angSegs = hero ? 40 : 24
  const notchGap = 0.26 // radians total opening at rim
  const start = out.position.length / 3

  // Rings: 0..radialSegs-2 on flat floating platter, radialSegs-1 at rim base, radialSegs at upturned ruffled lip!
  const totalRings = radialSegs + 2
  const ringRadii = (ri: number): { rFrac: number; y: number; rimTint: number } => {
    if (ri <= radialSegs - 1) {
      const f = ri / (radialSegs - 1)
      // Gentle convex buoyancy dome + subtle structural rib wave
      const y = 0.018 + 0.024 * Math.sin(f * Math.PI)
      return { rFrac: f * 0.89, y, rimTint: 0 }
    }
    if (ri === radialSegs) {
      return { rFrac: 0.91, y: 0.02 + rimH * 0.55, rimTint: 0.55 }
    }
    return { rFrac: 0.895, y: 0.02 + rimH, rimTint: 1.0 }
  }

  const phaseRuffle = random() * Math.PI * 2
  for (let ri = 0; ri < totalRings; ri++) {
    const { rFrac, y: baseY, rimTint } = ringRadii(ri)
    for (let ai = 0; ai <= angSegs; ai++) {
      const af = ai / angSegs
      const ang = notchGap * 0.5 + af * (Math.PI * 2 - notchGap)
      const ruffle =
        rimTint > 0
          ? (0.014 * Math.sin(ang * 14 + phaseRuffle) + 0.008 * Math.cos(ang * 23)) * (diameter / 2.2)
          : 0.006 * Math.sin(ang * 13) * rFrac
      const rad = rFrac * R + ruffle * 0.6
      const x = Math.cos(ang) * rad
      const z = Math.sin(ang) * rad
      const y = baseY + ruffle
      // Map polar position safely inside the solid disc of the 512x512 lilyPad atlas tile (r <= 0.465)
      // so the upturned ruffled rim wall never clips the alpha edge!
      const uvRad = rimTint > 0 ? 0.455 + rimTint * 0.012 : rFrac * 0.49
      const uAtlas = 0.5 + Math.cos(ang) * uvRad
      const vAtlas = 0.5 + Math.sin(ang) * uvRad
      const n =
        rimTint > 0.3
          ? norm3(v3(Math.cos(ang) * 0.72, 0.68, Math.sin(ang) * 0.72))
          : norm3(v3(Math.cos(ang) * 0.06, 1.0, Math.sin(ang) * 0.06))
      const tint: RGB = mixRGB([0.98, 1.04, 0.92], [1.05, 0.72, 0.62], rimTint * 0.65)
      const shade = lerp(0.92, 1.06, smooth01(0.1, 0.85, rFrac)) * (rimTint > 0.5 ? 0.92 : 1.0)
      out.vertex(v3(x, y, z), n, shade, tint, tropicUV('lilyPad', uAtlas, vAtlas), 0.7, 0.5 + 0.5 * rFrac, 0)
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

  // Radial underside structural ribs (visible peeking near water edge & giving realistic thickness)
  if (hero) {
    const ribs = 11
    for (let k = 0; k < ribs; k++) {
      const ang = notchGap + (k / (ribs - 1)) * (Math.PI * 2 - notchGap * 2)
      const dx = Math.cos(ang)
      const dz = Math.sin(ang)
      const rPts = [
        v3(dx * 0.08 * R, -0.04, dz * 0.08 * R),
        v3(dx * 0.48 * R, -0.025, dz * 0.48 * R),
        v3(dx * 0.88 * R, 0.005, dz * 0.88 * R),
      ]
      addLoftedTube(
        out,
        rPts,
        4,
        t => lerp(0.036, 0.012, t) * (diameter / 2.2),
        (u, v) => tropicUV('lilyPad', 0.5 + dx * v * 0.4, 0.5 + dz * v * 0.4),
        {
          tintAt: () => [0.58, 0.36, 0.34],
          shadeAt: () => 0.72,
          swayAt: t => 0.5 + 0.5 * t,
          leaf: 0.4,
        },
      )
    }
  }

  return out.build(`tropic-lilypad-${lod}`)
}

/**
 * Helper: Sculpt a 3D cupped, pointed, cambered botanical lotus petal.
 */
function addCuppedLotusPetal(
  out: VegMeshOut,
  origin: Vec3,
  az: number,
  length: number,
  maxWidth: number,
  pitchBase: number,
  cupDepth: number,
  reflexTip: number,
  tintBase: RGB,
  tintTip: RGB,
  uvFn: (u: number, v: number) => [number, number],
  hero: boolean,
  glowBase = 0,
  glowTip = 0,
): void {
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
    // Plump sculptural spoon-shaped Nelumbo lotus petal curve: rises smoothly from base, cups deeply, delicately curls at tip
    const r =
      length * (Math.pow(u, 0.86) * Math.cos(pitchBase) + 0.14 * Math.sin(u * Math.PI) * Math.sin(pitchBase)) +
      length * 0.16 * reflexTip * Math.pow(u, 2.2)
    const y =
      length *
      (Math.pow(u, 0.92) * Math.sin(pitchBase) +
        0.22 * Math.sin(u * Math.PI * 0.9) * Math.cos(pitchBase * 0.5) -
        reflexTip * 0.22 * Math.pow(u, 2.5))
    const halfW = maxWidth * 0.5 * Math.pow(Math.sin(Math.PI * Math.pow(Math.min(1, u * 0.95 + 0.05), 0.64)), 0.78)

    for (let j = 0; j <= wSegs; j++) {
      const vFrac = j / wSegs
      const across = vFrac * 2 - 1 // -1..+1
      // Spoon-like cupped concavity: edges curl upward around the golden heart
      const cup = cupDepth * (1 - across * across) * Math.sin(u * Math.PI)
      const px = origin.x + dx * (r + cup * Math.sin(pitchBase)) + sx * across * halfW
      const py = origin.y + y - cup * Math.cos(pitchBase)
      const pz = origin.z + dz * (r + cup * Math.sin(pitchBase)) + sz * across * halfW

      const n = norm3(
        v3(
          dx * (0.45 * Math.sin(pitchBase) + 0.25 * u) - sx * across * 0.52,
          0.72 + 0.25 * Math.cos(pitchBase),
          dz * (0.45 * Math.sin(pitchBase) + 0.25 * u) - sz * across * 0.52,
        ),
      )
      const tint = mixRGB(tintBase, tintTip, smooth01(0.15, 0.92, u))
      const shade = lerp(0.84, 1.08, smooth01(0.08, 0.72, u))
      const glow = lerp(glowBase, glowTip, u)
      out.vertex(v3(px, py, pz), n, shade, tint, uvFn(u, vFrac), 1.0, 0.45 + 0.55 * u, glow)
    }
  }

  for (let i = 0; i < lSegs; i++) {
    for (let j = 0; j < wSegs; j++) {
      const a = start + i * cols + j
      const b = a + 1
      const c = a + cols + 1
      const d = a + cols
      out.quad(a, d, c, b)
    }
  }
}

/**
 * 3b. Tropic Lotus Blossom (`tropic-lotus`):
 *  - `style = 'natural'`: photorealistic 0.62 m blush-ivory-rose botanical lotus blossom
 *  - `style = 'fantasy'`: oversized 1.9 m monumental fantasy lotus crown with radiant rose-magenta-gold tiers
 */
export function buildTropicLotus(
  seed: number,
  style: 'natural' | 'fantasy' = 'natural',
  lod: VegLOD = 'hero',
): THREE.BufferGeometry {
  const hero = lod === 'hero'
  const isFantasy = style === 'fantasy'
  const random = rng(seed * 8029 + (isFantasy ? 91 : 23))
  const out = new VegMeshOut(false)
  const S = isFantasy ? 1.0 : 0.34

  // Base calyx green-bronze sepals cradling the blossom on the waterline
  const sepals = hero ? 7 : 5
  for (let i = 0; i < sepals; i++) {
    const az = (i / sepals) * Math.PI * 2 + random() * 0.15
    addCuppedLotusPetal(
      out,
      v3(Math.cos(az) * 0.12 * S, 0.03 * S, Math.sin(az) * 0.12 * S),
      az,
      0.82 * S,
      0.42 * S,
      0.08,
      0.08 * S,
      0.35,
      [0.34, 0.62, 0.32],
      [0.52, 0.76, 0.36],
      (u, v) => tropicUV('lotusPetal', u, v),
      false,
      0,
      0,
    )
  }

  // Concentric staggered whorls of plump spoon-cupped translucent lotus petals
  const whorls = isFantasy
    ? hero
      ? [
          { n: 10, r0: 0.13, len: 1.06, w: 0.66, pitch: 0.22, cup: 0.18, reflex: 0.32, base: [1.06, 0.92, 0.96] as RGB, tip: [1.14, 0.44, 0.76] as RGB, g0: 0.18, g1: 0.1 },
          { n: 9, r0: 0.11, len: 0.95, w: 0.60, pitch: 0.52, cup: 0.22, reflex: 0.16, base: [1.1, 0.95, 0.88] as RGB, tip: [1.18, 0.56, 0.84] as RGB, g0: 0.28, g1: 0.16 },
          { n: 8, r0: 0.09, len: 0.82, w: 0.52, pitch: 0.84, cup: 0.23, reflex: 0.04, base: [1.18, 1.02, 0.76] as RGB, tip: [1.2, 0.74, 0.92] as RGB, g0: 0.45, g1: 0.22 },
          { n: 7, r0: 0.07, len: 0.66, w: 0.42, pitch: 1.12, cup: 0.20, reflex: -0.08, base: [1.26, 1.08, 0.66] as RGB, tip: [1.22, 0.92, 0.96] as RGB, g0: 0.65, g1: 0.32 },
        ]
      : [
          { n: 8, r0: 0.13, len: 1.02, w: 0.72, pitch: 0.24, cup: 0.18, reflex: 0.28, base: [1.06, 0.92, 0.96] as RGB, tip: [1.14, 0.44, 0.76] as RGB, g0: 0.2, g1: 0.1 },
          { n: 7, r0: 0.11, len: 0.86, w: 0.60, pitch: 0.66, cup: 0.22, reflex: 0.12, base: [1.14, 0.98, 0.8] as RGB, tip: [1.18, 0.68, 0.88] as RGB, g0: 0.4, g1: 0.2 },
          { n: 6, r0: 0.08, len: 0.64, w: 0.46, pitch: 1.06, cup: 0.18, reflex: -0.04, base: [1.22, 1.06, 0.68] as RGB, tip: [1.2, 0.9, 0.94] as RGB, g0: 0.6, g1: 0.3 },
        ]
    : hero
      ? [
          { n: 8, r0: 0.11, len: 0.94, w: 0.62, pitch: 0.34, cup: 0.18, reflex: 0.2, base: [1.06, 1.02, 0.96] as RGB, tip: [1.1, 0.72, 0.86] as RGB, g0: 0.08, g1: 0.04 },
          { n: 8, r0: 0.09, len: 0.86, w: 0.56, pitch: 0.66, cup: 0.21, reflex: 0.08, base: [1.08, 1.02, 0.94] as RGB, tip: [1.12, 0.78, 0.9] as RGB, g0: 0.14, g1: 0.06 },
          { n: 7, r0: 0.07, len: 0.74, w: 0.48, pitch: 0.96, cup: 0.22, reflex: -0.04, base: [1.12, 1.04, 0.86] as RGB, tip: [1.14, 0.86, 0.94] as RGB, g0: 0.22, g1: 0.1 },
          { n: 6, r0: 0.06, len: 0.58, w: 0.38, pitch: 1.22, cup: 0.18, reflex: -0.12, base: [1.16, 1.06, 0.78] as RGB, tip: [1.14, 0.94, 0.96] as RGB, g0: 0.32, g1: 0.14 },
        ]
      : [
          { n: 7, r0: 0.10, len: 0.92, w: 0.66, pitch: 0.38, cup: 0.18, reflex: 0.16, base: [1.06, 1.02, 0.96] as RGB, tip: [1.1, 0.74, 0.88] as RGB, g0: 0.1, g1: 0.04 },
          { n: 6, r0: 0.07, len: 0.72, w: 0.52, pitch: 0.88, cup: 0.21, reflex: 0.0, base: [1.12, 1.04, 0.84] as RGB, tip: [1.14, 0.88, 0.94] as RGB, g0: 0.24, g1: 0.1 },
        ]

  whorls.forEach((w, wi) => {
    const azOff = wi * 0.43 + random() * 0.25
    for (let i = 0; i < w.n; i++) {
      const az = azOff + (i / w.n) * Math.PI * 2 + (random() - 0.5) * 0.09
      const jitter = lerp(0.94, 1.06, random())
      addCuppedLotusPetal(
        out,
        v3(Math.cos(az) * w.r0 * S, (0.06 + wi * 0.025) * S, Math.sin(az) * w.r0 * S),
        az,
        w.len * S * jitter,
        w.w * S * jitter,
        w.pitch + (random() - 0.5) * 0.07,
        w.cup * S,
        w.reflex,
        w.base,
        w.tip,
        (u, v) => tropicUV('lotusPetal', u, v),
        hero,
        w.g0,
        w.g1,
      )
    }
  })

  // Sculpted golden seed receptacle (inverted flat-topped cone in the glowing heart)
  const podPts = [
    v3(0, 0.05 * S, 0),
    v3(0, 0.16 * S, 0),
    v3(0, 0.27 * S, 0),
    v3(0, 0.32 * S, 0),
  ]
  addLoftedTube(
    out,
    podPts,
    hero ? 14 : 9,
    t => lerp(0.08, 0.22, Math.pow(t, 0.7)) * S * (t > 0.92 ? 0.92 : 1.0),
    (u, v) => tropicUV('lotusCenter', 0.5 + Math.cos(u * Math.PI * 2) * 0.45 * v, 0.5 + Math.sin(u * Math.PI * 2) * 0.45 * v),
    {
      tintAt: t => mixRGB([0.95, 0.78, 0.26], [1.24, 1.08, 0.45], t),
      shadeAt: t => lerp(0.78, 1.08, t),
      swayAt: () => 0.45,
      glowAt: t => (isFantasy ? lerp(0.55, 1.0, t) : lerp(0.18, 0.45, t)),
      leaf: 0.6,
      capTip: true,
    },
  )

  // Halo of delicate curving golden stamen filaments around the receptacle
  const stamens = hero ? (isFantasy ? 28 : 18) : 10
  for (let i = 0; i < stamens; i++) {
    const az = (i / stamens) * Math.PI * 2 + random() * 0.14
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const r0 = lerp(0.18, 0.26, random()) * S
    const h = lerp(0.32, 0.48, random()) * S
    const stPts = [
      v3(dx * r0, 0.08 * S, dz * r0),
      v3(dx * (r0 + 0.09 * S), 0.08 * S + h * 0.55, dz * (r0 + 0.09 * S)),
      v3(dx * (r0 + 0.14 * S), 0.08 * S + h, dz * (r0 + 0.14 * S)),
    ]
    addLoftedTube(
      out,
      stPts,
      4,
      t => (t > 0.78 ? 0.022 : 0.011) * S,
      (u, v) => tropicUV('lotusCenter', 0.5 + u * 0.2, 0.5 + v * 0.2),
      {
        tintAt: t => mixRGB([1.05, 0.85, 0.3], [1.35, 1.18, 0.55], t),
        shadeAt: () => 1.05,
        swayAt: t => 0.5 + 0.65 * t,
        glowAt: t => (isFantasy ? lerp(0.45, 1.0, t) : lerp(0.15, 0.5, t)),
        leaf: 0.8,
        capTip: true,
      },
    )
  }

  return out.build(`tropic-lotus-${style}-${lod}`)
}
