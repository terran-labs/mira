/**
 * Shallow-to-mid seabed life (#20 + alien marine flora): low smooth cobbles, gently swaying
 * seagrass meadows, towering bioluminescent alien kelp forests, exotic spiral/fan seaweeds,
 * and GPU-animated swimming fish shoals in clear and murky ocean waters.
 *
 * Pure procedural geometry and TSL shaders (zero shipped assets, zero Rapier colliders, zero birds).
 * Quality-gated by `water.seabedLife` (0 at Minimal and Low, scaling density up on Medium through
 * Cinematic). Bucketed into 8x8 spatial patches so instances wrap seamlessly across the torus seam.
 */
import * as THREE from 'three/webgpu'
import {
  atan, attribute, cameraViewMatrix, cos, float, floor, max, min, mx_noise_float, normalize, positionLocal, renderGroup,
  sin, smoothstep, time, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import type { System } from '../../core/Game'
import { retire } from '../../core/retire'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree, overHorizon } from '../curve'
import { seaLevel, seaSettled } from '../seaLevel'
import { waterKelpGlow, waterSeabedLife } from '../water/params'
import { stoneLook } from './BenthicReef'
import { fungalGlow, nightBloomNode, nightVisNode, shoalGlow, stirBioWake, veinGlow, wakeFlare } from './bioGlow'
import type { TerrainData } from './generate'
import { fbm, hash2, smoothstep as smoothstepNum, subSeed } from './noise'
import { HeightSampler } from './sampler'
import { seaFrozen } from './seaIce'
import { worldSeaKind } from './settings'
import { buildSunkenLayout } from './sunkenStructures'

const PATCHES = 8
const MAX_COBBLES = 1800
const MAX_SEAGRASS = 4200
const MAX_KELP = 2200
const MAX_SEAWEED = 2400
const MAX_MUSHROOMS = 1800
const MAX_LANTERNS = 1600
const MAX_SHOALS = 22
const MAX_FISH_PER_SHOAL = 18

export interface SeabedCobbleItem {
  x: number
  y: number
  z: number
  yaw: number
  scaleXZ: number
  scaleY: number
  shade: number
}

export interface SeabedGrassItem {
  x: number
  y: number
  z: number
  yaw: number
  phase: number
  scale: number
  r: number
  g: number
  b: number
}

export interface SeabedKelpItem {
  x: number
  y: number
  z: number
  yaw: number
  phase: number
  height: number
  girth: number
  r: number
  g: number
  b: number
  glowR: number
  glowG: number
  glowB: number
}

export interface SeabedSeaweedItem {
  x: number
  y: number
  z: number
  yaw: number
  phase: number
  height: number
  scaleXZ: number
  r: number
  g: number
  b: number
  glowR: number
  glowG: number
  glowB: number
}

export interface SeabedFishItem {
  cx: number
  cy: number
  cz: number
  radius: number
  speed: number
  phase: number
  bobAmp: number
  scale: number
  r: number
  g: number
  b: number
}

export interface SeabedLifeLayout {
  cobbles: SeabedCobbleItem[]
  grass: SeabedGrassItem[]
  fish: SeabedFishItem[]
  kelp: SeabedKelpItem[]
  seaweed: SeabedSeaweedItem[]
  mushrooms: SeabedSeaweedItem[]
  lanterns: SeabedSeaweedItem[]
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296

function kelpPalette(look: number, t: number, accentPick: number): {
  r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
} {
  if (look === 3) {
    // Archipelago: emerald and turquoise ribbons with aqua or coral-gold bladders.
    const warmBulb = accentPick > 0.72
    return {
      r: 0.14 + 0.16 * t,
      g: 0.62 + 0.24 * t,
      b: 0.54 + 0.20 * (1 - t),
      glowR: warmBulb ? 1.0 : 0.24,
      glowG: warmBulb ? 0.72 : 1.0,
      glowB: warmBulb ? 0.28 : 0.88,
    }
  }
  if (look === 8) {
    // Mire: alien plum-violet and chartreuse stalks with electric lime-mint bladders.
    return {
      r: 0.36 + 0.18 * t,
      g: 0.34 + 0.26 * (1 - t),
      b: 0.48 + 0.22 * t,
      glowR: accentPick > 0.65 ? 0.82 : 0.45,
      glowG: 1.0,
      glowB: accentPick > 0.65 ? 0.28 : 0.48,
    }
  }
  if (look === 6 || look === 1) {
    // Badlands and Desert: copper-crimson and ochre kelp with amber or sea-cyan bulbs.
    const cyanBulb = accentPick > 0.68
    return {
      r: 0.64 + 0.24 * t,
      g: 0.30 + 0.20 * (1 - t),
      b: 0.16 + 0.14 * t,
      glowR: cyanBulb ? 0.26 : 1.0,
      glowG: cyanBulb ? 0.94 : 0.66,
      glowB: cyanBulb ? 0.86 : 0.22,
    }
  }
  if (look === 2) {
    // Alpine cold seas: deep jade-spruce ribbons with glacial cyan glow.
    return {
      r: 0.16 + 0.12 * t,
      g: 0.50 + 0.20 * t,
      b: 0.36 + 0.14 * (1 - t),
      glowR: accentPick > 0.7 ? 0.52 : 0.36,
      glowG: 0.96,
      glowB: 1.0,
    }
  }
  if (look === 4) {
    // Ice Moon open water: frost-silver jade ribbons with diamond-cyan bladders.
    return {
      r: 0.26 + 0.14 * t,
      g: 0.62 + 0.22 * t,
      b: 0.68 + 0.20 * (1 - t),
      glowR: 0.56,
      glowG: 0.98,
      glowB: 1.0,
    }
  }
  if (look === 0 || look === 5 || look === 7) {
    // Obsidian / Volcanic / Moon water: dark indigo ribbons with magenta or electric-cyan bladders.
    const mag = accentPick > 0.55
    return {
      r: 0.28 + 0.18 * t,
      g: 0.24 + 0.18 * (1 - t),
      b: 0.48 + 0.24 * t,
      glowR: mag ? 1.0 : 0.34,
      glowG: mag ? 0.38 : 0.96,
      glowB: mag ? 0.88 : 1.0,
    }
  }
  return {
    r: 0.18 + 0.14 * t,
    g: 0.56 + 0.22 * t,
    b: 0.48 + 0.20 * (1 - t),
    glowR: 0.3,
    glowG: 0.95,
    glowB: 0.92,
  }
}

function seaweedPalette(look: number, t: number, huePick: number): {
  r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
} {
  if (look === 3) {
    // Vivid reef bed: magenta fans, violet ribbons, saffron curls.
    if (huePick < 0.36) return { r: 0.86, g: 0.32 + 0.16 * t, b: 0.64, glowR: 1.0, glowG: 0.54, glowB: 0.82 }
    if (huePick < 0.70) return { r: 0.38, g: 0.82, b: 0.76 + 0.16 * t, glowR: 0.35, glowG: 1.0, glowB: 0.92 }
    return { r: 0.92, g: 0.68 + 0.14 * t, b: 0.28, glowR: 1.0, glowG: 0.86, glowB: 0.35 }
  }
  if (look === 8) {
    // Bioluminescent swamp growth.
    if (huePick < 0.5) return { r: 0.56, g: 0.32, b: 0.78 + 0.14 * t, glowR: 0.76, glowG: 0.52, glowB: 1.0 }
    return { r: 0.34, g: 0.78 + 0.14 * t, b: 0.42, glowR: 0.52, glowG: 1.0, glowB: 0.55 }
  }
  if (look === 2 || look === 4) {
    // Cold glacial ribbons & sapphire-mint lace fans.
    if (huePick < 0.5) return { r: 0.26, g: 0.66 + 0.18 * t, b: 0.86, glowR: 0.48, glowG: 0.94, glowB: 1.0 }
    return { r: 0.34, g: 0.84, b: 0.72 + 0.18 * t, glowR: 0.44, glowG: 1.0, glowB: 0.88 }
  }
  if (look === 6 || look === 1) {
    if (huePick < 0.5) return { r: 0.88, g: 0.38 + 0.14 * t, b: 0.34, glowR: 1.0, glowG: 0.56, glowB: 0.3 }
    return { r: 0.28, g: 0.74, b: 0.66 + 0.14 * t, glowR: 0.36, glowG: 1.0, glowB: 0.88 }
  }
  if (look === 0 || look === 5 || look === 7) {
    if (huePick < 0.5) return { r: 0.78, g: 0.28, b: 0.76 + 0.16 * t, glowR: 1.0, glowG: 0.42, glowB: 0.92 }
    return { r: 0.24, g: 0.68 + 0.16 * t, b: 0.88, glowR: 0.34, glowG: 0.96, glowB: 1.0 }
  }
  return {
    r: 0.30 + 0.22 * huePick,
    g: 0.68 + 0.20 * t,
    b: 0.58 + 0.24 * (1 - huePick),
    glowR: 0.34 + 0.3 * huePick,
    glowG: 0.95,
    glowB: 0.9,
  }
}

function mushroomPalette(look: number, t: number, huePick: number): {
  r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
} {
  if (look === 8) {
    if (huePick < 0.55) return { r: 0.48, g: 0.26 + 0.14 * t, b: 0.82, glowR: 0.62, glowG: 1.0, glowB: 0.36 }
    return { r: 0.24, g: 0.64 + 0.2 * t, b: 0.58, glowR: 0.38, glowG: 1.0, glowB: 0.84 }
  }
  if (look === 3) {
    if (huePick < 0.5) return { r: 0.26, g: 0.76 + 0.14 * t, b: 0.84, glowR: 0.36, glowG: 1.0, glowB: 0.96 }
    return { r: 0.88, g: 0.38 + 0.16 * t, b: 0.74, glowR: 1.0, glowG: 0.52, glowB: 0.88 }
  }
  if (look === 2 || look === 4) {
    return { r: 0.32, g: 0.68 + 0.18 * t, b: 0.92, glowR: huePick > 0.5 ? 0.54 : 0.4, glowG: 0.98, glowB: 1.0 }
  }
  if (look === 6 || look === 1) {
    if (huePick < 0.55) return { r: 0.86, g: 0.42 + 0.18 * t, b: 0.24, glowR: 1.0, glowG: 0.78, glowB: 0.32 }
    return { r: 0.28, g: 0.74 + 0.16 * t, b: 0.72, glowR: 0.38, glowG: 1.0, glowB: 0.9 }
  }
  return { r: 0.66, g: 0.28 + 0.16 * t, b: 0.86, glowR: 1.0, glowG: 0.48, glowB: 0.94 }
}

function lanternPalette(look: number, t: number, huePick: number): {
  r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
} {
  if (look === 8) {
    if (huePick < 0.5) return { r: 0.44, g: 0.86, b: 0.56 + 0.18 * t, glowR: 0.58, glowG: 1.0, glowB: 0.46 }
    return { r: 0.72, g: 0.42, b: 0.94 + 0.06 * t, glowR: 0.88, glowG: 0.54, glowB: 1.0 }
  }
  if (look === 3) {
    if (huePick < 0.45) return { r: 0.34, g: 0.92, b: 0.88 + 0.12 * t, glowR: 0.36, glowG: 1.0, glowB: 0.96 }
    if (huePick < 0.78) return { r: 0.96, g: 0.48 + 0.18 * t, b: 0.76, glowR: 1.0, glowG: 0.64, glowB: 0.88 }
    return { r: 0.96, g: 0.82 + 0.12 * t, b: 0.42, glowR: 1.0, glowG: 0.9, glowB: 0.45 }
  }
  if (look === 2 || look === 4) {
    return { r: 0.42, g: 0.86 + 0.1 * t, b: 1.0, glowR: 0.56, glowG: 0.96, glowB: 1.0 }
  }
  if (look === 6 || look === 1) {
    if (huePick < 0.6) return { r: 0.94, g: 0.64 + 0.16 * t, b: 0.28, glowR: 1.0, glowG: 0.82, glowB: 0.38 }
    return { r: 0.36, g: 0.88, b: 0.82 + 0.12 * t, glowR: 0.44, glowG: 1.0, glowB: 0.94 }
  }
  return { r: 0.78, g: 0.36 + 0.2 * t, b: 0.94, glowR: 0.96, glowG: 0.46, glowB: 1.0 }
}

/**
 * Deterministic layout for shallow cobbles (`depth` 1.1..9.5 m), seagrass meadows
 * (`depth` 0.8..16 m), towering alien kelp forests (`depth` 3.2..34 m), exotic seaweeds
 * (`depth` 1.2..24 m), and submerged fish shoals (`depth >= 2.4 m`).
 * Empty on dry, lava, or frozen seas.
 */
export function buildSeabedLifeLayout(
  data: TerrainData,
  sea: number,
  seaKind: number,
  frozen: boolean,
): SeabedLifeLayout {
  const cobbles: SeabedCobbleItem[] = []
  const grass: SeabedGrassItem[] = []
  const fish: SeabedFishItem[] = []
  const kelp: SeabedKelpItem[] = []
  const seaweed: SeabedSeaweedItem[] = []
  const mushrooms: SeabedSeaweedItem[] = []
  const lanterns: SeabedSeaweedItem[] = []
  if (data.settings.dry > 0 || seaKind !== 1 || frozen || !Number.isFinite(sea)) {
    return { cobbles, grass, fish, kelp, seaweed, mushrooms, lanterns }
  }

  const s = new HeightSampler(data)
  const wrecks = buildSunkenLayout(data, sea)
  const mon = data.monument
  const n = { x: 0, y: 0, z: 0 }
  const half = data.size / 2
  const spacing = Math.max(11, data.size / 170)
  const cells = Math.floor(data.size / spacing)
  const seed = subSeed(data.seed, 91)
  const meadowSeed = subSeed(data.seed, 92)
  const kelpSeed = subSeed(data.seed, 94)
  const weedSeed = subSeed(data.seed, 95)
  const mushSeed = subSeed(data.seed, 96)
  const lanternSeed = subSeed(data.seed, 97)
  const look = Math.round(data.settings.look)
  const tropical = look === 3
  const iceLook = look === 4

  const clearOfStructures = (x: number, z: number, extra: number): boolean => {
    if (mon) {
      const dx = wrapDelta(x, mon.x, data.size)
      const dz = wrapDelta(z, mon.z, data.size)
      const r = mon.radius + 4 + extra
      if (dx * dx + dz * dz < r * r) return false
    }
    for (const w of wrecks) {
      const dx = wrapDelta(x, w.x, data.size)
      const dz = wrapDelta(z, w.z, data.size)
      const r = w.radius + 2 + extra
      if (dx * dx + dz * dz < r * r) return false
    }
    return true
  }

  for (let cz = 0; cz < cells; cz++) {
    for (let cx = 0; cx < cells; cx++) {
      const r01 = (k: number) => unit(hash2(cx, cz, seed + k))
      const x = -half + (cx + 0.12 + 0.76 * r01(0)) * spacing
      const z = -half + (cz + 0.12 + 0.76 * r01(13)) * spacing
      const y = s.heightAt(x, z)
      const depth = sea - y
      if (depth < 0.8 || depth > 34) continue
      const ny = s.normalAt(x, z, n).y
      if (1 - ny >= 0.5) continue
      if (!clearOfStructures(x, z, 0)) continue

      const slopeDiff = 1 - ny
      const patch = fbm(x * 0.015, z * 0.015, meadowSeed, 2)

      // Shallow seagrass and cobbles (up to 16 m depth, gentler slope < 0.45)
      if (depth <= 16 && slopeDiff < 0.45) {
        const grassRoll = r01(29)
        const cobbleRoll = r01(47)
        const grassChance = smoothstepNum(-0.18, 0.25, patch) * 0.72 * (iceLook ? 0.35 : 1) * smoothstepNum(0.8, 2.0, depth) * (1 - 0.55 * smoothstepNum(10, 16, depth))

        if (grass.length < MAX_SEAGRASS && grassRoll < grassChance) {
          const tintShift = r01(61)
          const baseBright = 0.78 + 0.36 * r01(73)
          grass.push({
            x,
            y,
            z,
            yaw: r01(83) * Math.PI * 2,
            phase: r01(97) * Math.PI * 2,
            scale: 0.85 + 0.95 * r01(101),
            r: baseBright * (tropical ? 0.85 + 0.2 * tintShift : 0.75 + 0.15 * tintShift),
            g: baseBright * (0.95 + 0.2 * tintShift),
            b: baseBright * (tropical ? 0.85 + 0.25 * (1 - tintShift) : 0.8 + 0.18 * (1 - tintShift)),
          })
        }

        if (cobbles.length < MAX_COBBLES && depth >= 1.1 && depth <= 9.5) {
          const cobbleChance = (0.14 + 0.34 * smoothstepNum(0.0, 0.35, -patch)) * smoothstepNum(9.5, 4.5, depth)
          if (cobbleRoll < cobbleChance) {
            cobbles.push({
              x,
              y,
              z,
              yaw: r01(113) * Math.PI * 2,
              scaleXZ: 0.65 + 0.9 * r01(127),
              scaleY: 0.5 + 0.55 * r01(139),
              shade: 0.74 + 0.36 * r01(151),
            })
          }
        }
      }

      // Exotic alien seaweeds (spiraling whips and scalloped lace fans, depth 1.2..24 m)
      if (seaweed.length < MAX_SEAWEED && depth >= 1.2 && depth <= 24 && slopeDiff < 0.48) {
        const weedGrove = fbm(x * 0.013, z * 0.013, weedSeed, 2)
        const weedChance = smoothstepNum(-0.22, 0.28, weedGrove) * 0.56 * (iceLook ? 0.4 : 1) * smoothstepNum(1.2, 2.6, depth) * (1 - 0.5 * smoothstepNum(16, 24, depth))
        if (r01(163) < weedChance) {
          const height = Math.min(depth - 0.6, 1.15 + 2.45 * r01(179))
          if (height >= 0.65) {
            const pal = seaweedPalette(look, r01(191), r01(197))
            seaweed.push({
              x,
              y,
              z,
              yaw: r01(211) * Math.PI * 2,
              phase: r01(223) * Math.PI * 2,
              height,
              scaleXZ: 0.8 + 0.85 * r01(229),
              ...pal,
            })
          }
        }
      }

      // Towering alien kelp forests (ribbon stipes with glowing bladders, depth 3.2..34 m)
      if (kelp.length < MAX_KELP && depth >= 3.2 && depth <= 34) {
        const grove = fbm(x * 0.0085, z * 0.0085, kelpSeed, 2)
        const kelpChance = smoothstepNum(-0.24, 0.16, grove) * 0.78 * (iceLook ? 0.35 : 1) * smoothstepNum(3.2, 6.0, depth) * (1 - 0.4 * smoothstepNum(24, 34, depth))
        if (r01(241) < kelpChance) {
          const kx = wrapCoord(x + (r01(251) - 0.5) * spacing * 0.45, data.size)
          const kz = wrapCoord(z + (r01(257) - 0.5) * spacing * 0.45, data.size)
          const ky = s.heightAt(kx, kz)
          const kDepth = sea - ky
          if (kDepth >= 3.2 && kDepth <= 34 && clearOfStructures(kx, kz, 1)) {
            const groveWeight = smoothstepNum(-0.18, 0.32, grove)
            const rawH = 4.2 + 12.6 * (0.35 + 0.65 * groveWeight) * r01(269)
            const height = Math.min(kDepth - 1.35, rawH)
            if (height >= 2.1) {
              const pal = kelpPalette(look, r01(277), r01(283))
              kelp.push({
                x: kx,
                y: ky,
                z: kz,
                yaw: r01(293) * Math.PI * 2,
                phase: r01(307) * Math.PI * 2,
                height,
                girth: 0.78 + 0.78 * r01(313),
                ...pal,
              })
            }
          }
        }
      }

      // Glowing sea-mushroom carpets (dense on Mire & Alpine shelves, reef pockets elsewhere)
      if (mushrooms.length < MAX_MUSHROOMS && depth >= 1.0 && depth <= 28 && slopeDiff < 0.45) {
        const mushScale = look === 8 ? 1.55 : look === 2 ? 1.15 : iceLook ? 0.25 : 0.82
        const mushPatch = fbm(x * 0.014, z * 0.014, mushSeed, 2)
        const mushChance = Math.min(0.92, smoothstepNum(-0.22, 0.24, mushPatch) * 0.52 * mushScale * smoothstepNum(1.0, 2.4, depth) * (1 - 0.4 * smoothstepNum(18, 28, depth)))
        if (r01(327) < mushChance) {
          const height = Math.min(depth - 0.65, 0.75 + 2.65 * r01(331))
          if (height >= 0.65) {
            const pal = mushroomPalette(look, r01(353), r01(359))
            mushrooms.push({
              x,
              y,
              z,
              yaw: r01(337) * Math.PI * 2,
              phase: r01(341) * Math.PI * 2,
              height,
              scaleXZ: 0.85 + 0.9 * r01(347),
              ...pal,
            })
          }
        }
      }

      // Luminous sea-pen & pearl-lantern plumes (depth 1.4..30 m)
      if (lanterns.length < MAX_LANTERNS && depth >= 1.4 && depth <= 30 && slopeDiff < 0.48) {
        const lanScale = look === 3 ? 1.25 : look === 8 ? 1.3 : iceLook ? 0.3 : 0.95
        const lanPatch = fbm(x * 0.012 + 19, z * 0.012 - 11, lanternSeed, 2)
        const lanChance = Math.min(0.9, smoothstepNum(-0.2, 0.28, lanPatch) * 0.44 * lanScale * smoothstepNum(1.4, 3.2, depth) * (1 - 0.4 * smoothstepNum(20, 30, depth)))
        if (r01(367) < lanChance) {
          const height = Math.min(depth - 0.7, 0.95 + 3.25 * r01(373))
          if (height >= 0.85) {
            const pal = lanternPalette(look, r01(397), r01(401))
            lanterns.push({
              x,
              y,
              z,
              yaw: r01(379) * Math.PI * 2,
              phase: r01(383) * Math.PI * 2,
              height,
              scaleXZ: 0.82 + 0.85 * r01(389),
              ...pal,
            })
          }
        }
      }
    }
  }

  // Fish shoals: prioritize shallow-to-mid coastal lagoons (depth 2.4..14 m, overlapping seagrass/kelp), then fill out to 26 m.
  const shoalSeed = subSeed(data.seed, 93)
  const shoals: { x: number; y: number; z: number; depth: number; r: number }[] = []
  const minDistSq = 85 * 85
  for (const [dMin, dMax] of [[2.4, 14], [14, 26]] as const) {
    for (let i = 0; i < 420 && shoals.length < MAX_SHOALS; i++) {
      const r01 = (k: number) => unit(hash2(i, k + (dMin > 10 ? 17 : 0), shoalSeed))
      const x = -half + (0.08 + 0.84 * r01(0)) * data.size
      const z = -half + (0.08 + 0.84 * r01(1)) * data.size
      const bedY = s.heightAt(x, z)
      const depth = sea - bedY
      if (depth < dMin || depth > dMax) continue
      if (!clearOfStructures(x, z, 6)) continue
      const orbitR = 1.9 + 2.4 * r01(2)
      let safe = true
      let worstBed = bedY
      for (const [ox, oz] of [[orbitR, 0], [-orbitR, 0], [0, orbitR], [0, -orbitR]] as const) {
        const h = s.heightAt(x + ox, z + oz)
        if (sea - h < 2.0) { safe = false; break }
        if (h > worstBed) worstBed = h
      }
      if (!safe) continue
      let spaced = true
      for (const prev of shoals) {
        const dx = wrapDelta(x, prev.x, data.size)
        const dz = wrapDelta(z, prev.z, data.size)
        if (dx * dx + dz * dz < minDistSq) { spaced = false; break }
      }
      if (!spaced) continue
      const hover = 1.1 + Math.min(3.1, (sea - worstBed - 2.0) * (0.3 + 0.65 * r01(3)))
      const cy = Math.min(sea - 1.15, worstBed + hover)
      if (cy > sea - 0.95) continue
      shoals.push({ x, y: cy, z, depth: sea - worstBed, r: orbitR })
    }
  }

  for (let si = 0; si < shoals.length; si++) {
    const sh = shoals[si]
    const dir = si % 2 === 0 ? 1 : -1
    const count = 14 + Math.round(4 * unit(hash2(si, 7, shoalSeed)))
    const nFish = Math.min(MAX_FISH_PER_SHOAL, count)
    const maxHeadroomUp = Math.max(0.1, (sea - 0.9 - sh.y) * 0.65)
    const maxClearDown = Math.max(0.1, (sh.y - (sea - sh.depth) - 0.5) * 0.65)
    const safeVert = Math.min(0.45, maxHeadroomUp, maxClearDown)
    for (let fi = 0; fi < nFish; fi++) {
      const r01 = (k: number) => unit(hash2(si * 31 + fi, k, shoalSeed + 99))
      const angle = (fi / nFish) * Math.PI * 2 + (r01(0) - 0.5) * 0.55
      const ringScale = 0.62 + 0.65 * r01(1)
      const cyOff = (r01(2) - 0.5) * 2 * safeVert * 0.55
      const cy = Math.min(sea - 0.95, Math.max(sea - sh.depth + 0.6, sh.y + cyOff))
      const bobAmp = Math.min(0.28, Math.max(0.04, (sea - 0.9 - cy) * 0.5))
      const hue = r01(3)
      const rCol = tropical ? (hue < 0.35 ? 1.0 : hue < 0.7 ? 0.55 : 0.92) : 0.72 + 0.22 * hue
      const gCol = tropical ? (hue < 0.35 ? 0.72 : hue < 0.7 ? 0.95 : 0.9) : 0.85 + 0.14 * hue
      const bCol = tropical ? (hue < 0.35 ? 0.28 : hue < 0.7 ? 1.0 : 0.5) : 0.98
      fish.push({
        cx: sh.x,
        cy,
        cz: sh.z,
        radius: sh.r * ringScale,
        speed: dir * (0.45 + 0.42 * r01(4)),
        phase: angle,
        bobAmp,
        scale: 0.95 + 0.65 * r01(5),
        r: rCol,
        g: gCol,
        b: bCol,
      })
    }
  }

  return { cobbles, grass, fish, kelp, seaweed, mushrooms, lanterns }
}

function pushTri(
  pos: number[], nor: number[], col: number[], surf: number[] | null,
  ax: number, ay: number, az: number, ca: [number, number, number], sa: readonly number[],
  bx: number, by: number, bz: number, cb: [number, number, number], sb: readonly number[],
  cx: number, cy: number, cz: number, cc: [number, number, number], sc: readonly number[],
): void {
  const ux = bx - ax, uy = by - ay, uz = bz - az
  const vx = cx - ax, vy = cy - ay, vz = cz - az
  let nx = uy * vz - uz * vy
  let ny = uz * vx - ux * vz
  let nz = ux * vy - uy * vx
  const len = Math.hypot(nx, ny, nz) || 1
  nx /= len; ny /= len; nz /= len
  pos.push(ax, ay, az, bx, by, bz, cx, cy, cz)
  nor.push(nx, ny, nz, nx, ny, nz, nx, ny, nz)
  col.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2], cc[0], cc[1], cc[2])
  if (surf) for (const s of [sa, sb, sc]) {
    surf.push(...s)
    // A plant's three floats get a fourth, read by its glow (`FLORA_SURF`): 0 unless given.
    if (s.length === 3) surf.push(0)
  }
}

/**
 * Four floats a vertex of kelp, seaweed, plume and mushroom (`floraSurf`). The first two are
 * every plant's: 0..1 up the plant (how far it sways) and its stalk's phase, radians. The last
 * two are read by the plant's glow (bioGlow.ts):
 *   kelp, seaweed, plume   how much it can glow, and -1..1 across the blade (2 on a droplet)
 *   mushroom               its zone (`FungalInputs.zone`); a mushroom also carries `floraCap`,
 *                          two floats: the vertex's place in its cap's plane, the stem at 0, 0
 */
const FLORA_SURF = 4
type Surf3 = readonly [number, number, number]
/** `s` at `across` its blade. */
const acr = (s: Surf3, across: number): [number, number, number, number] => [s[0], s[1], s[2], across]
/** A droplet (a float pod, a pearl, a spore nodule): this at its two points, the lower value round its girth. */
const DROPLET = 2
const DROPLET_GIRTH = 1.6

function addBulbOctahedron(
  pos: number[], nor: number[], col: number[], surf: number[],
  cx: number, cy: number, cz: number, rx: number, ry: number, rz: number,
  heightNorm: number, phase: number, glowWeight = 1.0,
): void {
  const bulbColor: [number, number, number] = [0.9, 0.94, 0.94]
  // Brightest at its two points, dimmer round its girth (`VeinInputs.across`).
  const bulbSurf = [heightNorm, phase, glowWeight, DROPLET] as const
  const girthSurf = [heightNorm, phase, glowWeight, DROPLET_GIRTH] as const
  const top: [number, number, number] = [cx, cy + ry, cz]
  const bot: [number, number, number] = [cx, cy - ry, cz]
  const ring: [number, number, number][] = [
    [cx + rx, cy, cz],
    [cx, cy, cz + rz],
    [cx - rx, cy, cz],
    [cx, cy, cz - rz],
  ]
  for (let i = 0; i < 4; i++) {
    const a = ring[i], b = ring[(i + 1) % 4]
    pushTri(pos, nor, col, surf, a[0], a[1], a[2], bulbColor, girthSurf, b[0], b[1], b[2], bulbColor, girthSurf, top[0], top[1], top[2], bulbColor, bulbSurf)
    pushTri(pos, nor, col, surf, b[0], b[1], b[2], bulbColor, girthSurf, a[0], a[1], a[2], bulbColor, girthSurf, bot[0], bot[1], bot[2], bulbColor, bulbSurf)
  }
}

/**
 * A low cluster of four water-worn cobbles (under 0.42 m high before scale), one welded skin
 * each with smooth normals: no facet anywhere. Every stone is a three-axis pebble, its long,
 * middle and short axes all different, fuller at one end than the other, lying at its own
 * angle and sunk a third into the bed so it cannot float on a slope. Each has its own cast of
 * colour, paler on top where the light and the silt reach it.
 */
function buildCobbleGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], index: number[] = []
  const next = (() => { let state = 0x51ed270b; return () => ((state = hash2(state, 0x9e37, 77)) >>> 0) / 4294967296 })()
  /**
   * One pebble centred `oy` above the bed. `a`, `b`, `c` are its half-axes (long, up, across),
   * `yaw` turns it on the bed, `lean` tips its long axis, and `tone` is its own colour.
   */
  const addPebble = (ox: number, oy: number, oz: number, a: number, b: number, c: number, yaw: number, lean: number, tone: readonly [number, number, number], rings: number, seg: number): void => {
    const first = pos.length / 3
    const egg = 0.1 + 0.2 * next(), flat = 0.3 * next(), p1 = next() * Math.PI * 2, p2 = next() * Math.PI * 2, p3 = next() * Math.PI * 2
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cl = Math.cos(lean), sl = Math.sin(lean)
    const place = (ux: number, uy: number, uz: number): void => {
      // Unit ball to pebble: broad low lobes (never a crease), an egg's bias along the long
      // axis, and a flatter underside, then the three axes, the lean and the turn.
      const lobes = 1 + 0.07 * Math.sin(2.3 * ux + 1.7 * uz + p1) + 0.06 * Math.sin(2.9 * uy - 1.9 * ux + p2) + 0.045 * Math.sin(3.4 * uz + 2.2 * uy + p3)
      let x = ux * lobes * a * (1 + egg * ux), y = uy * lobes * b * (uy < 0 ? 1 - flat * 0.5 : 1), z = uz * lobes * c * (1 - egg * 0.5 * ux)
      const lx = x * cl - y * sl
      y = x * sl + y * cl
      x = lx
      pos.push(ox + x * cy + z * sy, oy + y, oz - x * sy + z * cy)
      // Pale and dry on top, dark and damp where it meets the bed.
      const lit = Math.max(0, Math.min(1, 0.5 + 0.62 * (y / b)))
      const k = 0.3 + 0.4 * lit
      col.push(tone[0] * k, tone[1] * k, tone[2] * k)
    }
    place(0, -1, 0)
    for (let i = 1; i < rings; i++) {
      const th = (i / rings) * Math.PI
      for (let k = 0; k < seg; k++) {
        const ph = (k / seg) * Math.PI * 2
        place(Math.sin(th) * Math.cos(ph), -Math.cos(th), Math.sin(th) * Math.sin(ph))
      }
    }
    place(0, 1, 0)
    const ring = (i: number, k: number): number => first + 1 + (i - 1) * seg + (k % seg)
    const last = first + 1 + (rings - 1) * seg
    for (let k = 0; k < seg; k++) {
      index.push(first, ring(1, k), ring(1, k + 1))
      for (let i = 1; i < rings - 1; i++) {
        index.push(ring(i, k), ring(i + 1, k), ring(i + 1, k + 1))
        index.push(ring(i, k), ring(i + 1, k + 1), ring(i, k + 1))
      }
      index.push(ring(rings - 1, k), last, ring(rings - 1, k + 1))
    }
  }
  // Grey gritstone, a warm buff, a cool slate and a dark basalt: a beach is never one stone.
  addPebble(0, 0.1, 0, 0.6, 0.29, 0.44, 0.2, 0.1, [0.5, 0.48, 0.45], 10, 18)
  addPebble(0.5, 0.05, 0.3, 0.33, 0.19, 0.25, 1.3, -0.16, [0.58, 0.5, 0.4], 7, 12)
  addPebble(-0.4, 0.04, 0.34, 0.28, 0.15, 0.21, 2.5, 0.2, [0.4, 0.44, 0.49], 7, 12)
  addPebble(-0.12, 0.02, -0.5, 0.21, 0.11, 0.15, 0.8, -0.08, [0.31, 0.31, 0.32], 6, 10)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setIndex(index)
  // Every stone is one closed welded skin, so the normals are smooth all the way round.
  g.computeVertexNormals()
  return g
}

interface IndexedBase {
  pos: Float32Array
  nor: Float32Array
  col: Float32Array
  surf: Float32Array
  /**
   * Mushrooms only: `surf` holds six floats a vertex, the four of FLORA_SURF and then the two of
   * `floraCap`, and is bound as one interleaved buffer. A plant already uses 8 vertex buffers,
   * all WebGPU allows: a ninth and the pipeline is refused and the plant is not drawn.
   */
  capInSurf?: boolean
}

/** Eight radiating curved seagrass blades (~24 triangles total) rooted at -0.08 m. */
function buildSeagrassBase(): IndexedBase {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], surf: number[] = []
  const c0: [number, number, number] = [0.09, 0.26, 0.14]
  const c1: [number, number, number] = [0.16, 0.48, 0.26]
  const c2: [number, number, number] = [0.28, 0.68, 0.44]
  const BLADES = 8
  for (let i = 0; i < BLADES; i++) {
    const a = (i / BLADES) * Math.PI * 2 + (i % 2) * 0.22
    const dx = Math.cos(a), dz = Math.sin(a)
    const tx = -dz, tz = dx
    const r0 = 0.06 + (i % 3) * 0.03
    const h = 0.85 + 0.3 * ((i * 37) % 5) / 4
    const lean = 0.14 + 0.12 * ((i * 19) % 4) / 3
    const w0 = 0.065, w1 = 0.045
    const ox = dx * r0, oz = dz * r0
    const mx = ox + dx * (lean * 0.45), my = h * 0.52, mz = oz + dz * (lean * 0.45)
    const px = ox + dx * lean, py = h, pz = oz + dz * lean
    const ph = (i / BLADES) * Math.PI * 2
    pushTri(pos, nor, col, surf,
      ox - tx * w0, -0.08, oz - tz * w0, c0, [0, ph],
      ox + tx * w0, -0.08, oz + tz * w0, c0, [0, ph],
      mx + tx * w1, my, mz + tz * w1, c1, [0.5, ph])
    pushTri(pos, nor, col, surf,
      ox - tx * w0, -0.08, oz - tz * w0, c0, [0, ph],
      mx + tx * w1, my, mz + tz * w1, c1, [0.5, ph],
      mx - tx * w1, my, mz - tz * w1, c1, [0.5, ph])
    pushTri(pos, nor, col, surf,
      mx - tx * w1, my, mz - tz * w1, c1, [0.5, ph],
      mx + tx * w1, my, mz + tz * w1, c1, [0.5, ph],
      px, py, pz, c2, [1, ph])
  }
  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    col: new Float32Array(col),
    surf: new Float32Array(surf),
  }
}

/**
 * Giant alien kelp cluster in unit height (0..1 before `height` scale) rooted at -0.18.
 * Features 4 undulating ruffled ribbon stipes, broad sweeping horizontal fronds, and plump
 * bioluminescent pneumatocyst float pods. `surf` holds (normalizedHeight, stalkPhase, glowMask).
 */
function buildKelpBase(): IndexedBase {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], surf: number[] = []
  const cRoot: [number, number, number] = [0.24, 0.28, 0.24]
  const cMid: [number, number, number] = [0.72, 0.90, 0.80]
  const cTip: [number, number, number] = [0.96, 1.0, 0.94]

  // Splayed holdfast roots gripping sloped seabeds cleanly.
  for (let r = 0; r < 6; r++) {
    const a = (r / 6) * Math.PI * 2 + 0.25
    const dx = Math.cos(a), dz = Math.sin(a)
    const tx = -dz, tz = dx
    pushTri(pos, nor, col, surf,
      dx * 0.52 - tx * 0.11, -0.18, dz * 0.52 - tz * 0.11, cRoot, [0, r, 0],
      dx * 0.52 + tx * 0.11, -0.18, dz * 0.52 + tz * 0.11, cRoot, [0, r, 0],
      0, 0.05, 0, cMid, [0.05, r, 0])
  }

  const stipeHeights = [1.0, 0.84, 0.68, 0.54]
  const stipeAngles = [0.1, 1.7, 3.25, 4.85]
  const SEGS = 6
  for (let si = 0; si < stipeHeights.length; si++) {
    const maxH = stipeHeights[si]
    const baseAngle = stipeAngles[si]
    const phase = si * 1.65
    const ox = Math.cos(baseAngle) * (si === 0 ? 0.08 : 0.26)
    const oz = Math.sin(baseAngle) * (si === 0 ? 0.08 : 0.26)
    const leanR = si === 0 ? 0.22 : 0.48
    const rings: { lx: number; lz: number; rx: number; rz: number; cx: number; y: number; cz: number; col: [number, number, number]; s: [number, number, number] }[] = []

    for (let k = 0; k <= SEGS; k++) {
      const f = k / SEGS
      const y = -0.12 + f * (maxH + 0.12)
      const normY = Math.max(0, Math.min(1, y))
      const spiral = Math.sin(f * Math.PI * 1.6 + phase) * 0.15
      const cx = ox + Math.cos(baseAngle + f * 0.9) * leanR * f + Math.cos(baseAngle + 1.57) * spiral
      const cz = oz + Math.sin(baseAngle + f * 0.9) * leanR * f + Math.sin(baseAngle + 1.57) * spiral
      const twist = baseAngle + f * 2.3
      const ruffle = 1 + 0.22 * Math.sin(f * Math.PI * 4 + phase)
      const hw = (0.14 + 0.11 * Math.sin(f * Math.PI * 0.85)) * (1 - 0.3 * f) * ruffle
      const vx = Math.cos(twist) * hw
      const vz = Math.sin(twist) * hw
      const cSeg: [number, number, number] = f < 0.35 ? cRoot : f < 0.78 ? cMid : cTip
      const glow = 0.1 + 0.22 * f
      rings.push({ lx: cx - vx, lz: cz - vz, rx: cx + vx, rz: cz + vz, cx, y, cz, col: cSeg, s: [normY, phase, glow] })
    }

    for (let k = 0; k < SEGS; k++) {
      const a = rings[k], b = rings[k + 1]
      // The vein runs up the middle of the ribbon: its edges are -1 and 1 across.
      pushTri(pos, nor, col, surf, a.lx, a.y, a.lz, a.col, acr(a.s, -1), a.rx, a.y, a.rz, a.col, acr(a.s, 1), b.rx, b.y, b.rz, b.col, acr(b.s, 1))
      pushTri(pos, nor, col, surf, a.lx, a.y, a.lz, a.col, acr(a.s, -1), b.rx, b.y, b.rz, b.col, acr(b.s, 1), b.lx, b.y, b.lz, b.col, acr(b.s, -1))

      // Broad undulating side leaf fronds flaring horizontally into the current.
      if (k >= 1 && k <= 5) {
        const node = b
        const dirSign = (k + si) % 2 === 0 ? 1 : -1
        const frondAngle = baseAngle + k * 0.92 + dirSign * 0.85
        const fx = Math.cos(frondAngle), fz = Math.sin(frondAngle)
        const sx = -fz, sz = fx
        const len = 0.78 + 0.26 * (1 - k / SEGS)
        const my = node.y + 0.015
        const mx = node.cx + fx * len * 0.5
        const mz = node.cz + fz * len * 0.5
        const txTip = node.cx + fx * len
        const tyTip = node.y + 0.032
        const tzTip = node.cz + fz * len
        const fw = 0.22
        const sBase: [number, number, number] = [node.s[0], phase + 0.4, 0.05]
        const sMid: [number, number, number] = [Math.min(1, node.s[0] + 0.03), phase + 0.4, 0.14]
        const sTip: [number, number, number] = [Math.min(1, node.s[0] + 0.06), phase + 0.4, 0.34]
        pushTri(pos, nor, col, surf,
          node.cx - sx * 0.07, node.y - 0.008, node.cz - sz * 0.07, cMid, acr(sBase, -1),
          node.cx + sx * 0.07, node.y + 0.008, node.cz + sz * 0.07, cMid, acr(sBase, 1),
          mx + sx * fw, my + 0.005, mz + sz * fw, cTip, acr(sMid, 1))
        pushTri(pos, nor, col, surf,
          node.cx - sx * 0.07, node.y - 0.008, node.cz - sz * 0.07, cMid, acr(sBase, -1),
          mx + sx * fw, my + 0.005, mz + sz * fw, cTip, acr(sMid, 1),
          mx - sx * fw, my - 0.005, mz - sz * fw, cTip, acr(sMid, -1))
        pushTri(pos, nor, col, surf,
          mx - sx * fw, my - 0.005, mz - sz * fw, cTip, acr(sMid, -1),
          mx + sx * fw, my + 0.005, mz + sz * fw, cTip, acr(sMid, 1),
          txTip, tyTip, tzTip, cTip, sTip)

        // Plump pneumatocyst float pod proportioned for vertical height scaling (`ry = 0.018..0.022`).
        if (k === 2 || k === 4) {
          addBulbOctahedron(pos, nor, col, surf,
            node.cx + fx * 0.22, node.y + 0.014, node.cz + fz * 0.22,
            0.16, 0.02, 0.16, node.s[0], phase + k * 0.6, 0.92)
        }
      }
    }
    const crown = rings[SEGS]
    addBulbOctahedron(pos, nor, col, surf,
      crown.cx, crown.y + 0.012, crown.cz, 0.21, 0.024, 0.21, crown.s[0], phase + 1.4, 1.0)
  }

  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    col: new Float32Array(col),
    surf: new Float32Array(surf),
  }
}

/**
 * Exotic coral-bed seaweed clump: spiraling corkscrew whip tendrils + scalloped lace fan blades
 * in unit height (0..1 before `height` scale). `surf` holds (normalizedHeight, frondPhase, glowMask).
 */
function buildSeaweedBase(): IndexedBase {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], surf: number[] = []
  const cDark: [number, number, number] = [0.22, 0.24, 0.26]
  const cMid: [number, number, number] = [0.58, 0.66, 0.65]
  const cLight: [number, number, number] = [0.78, 0.84, 0.82]

  // 3 spiraling whip tendrils tipped with glowing spore nodules.
  const WHIPS = 3
  const SEGS = 5
  for (let w = 0; w < WHIPS; w++) {
    const a0 = (w / WHIPS) * Math.PI * 2 + 0.4
    const hCap = w === 0 ? 1.0 : w === 1 ? 0.84 : 0.72
    const ph = w * 2.09
    let px = Math.cos(a0) * 0.08, pz = Math.sin(a0) * 0.08, py = -0.1
    for (let k = 1; k <= SEGS; k++) {
      const f = k / SEGS
      const ang = a0 + f * 3.1
      const rad = 0.08 + 0.2 * Math.sin(f * Math.PI)
      const nx = Math.cos(ang) * rad
      const nz = Math.sin(ang) * rad
      const ny = -0.1 + f * (hCap + 0.1)
      const tx = -Math.sin(ang), tz = Math.cos(ang)
      const w0 = 0.065 * (1 - 0.55 * ((k - 1) / SEGS))
      const w1 = 0.065 * (1 - 0.55 * f)
      const s0: [number, number, number] = [Math.max(0, py), ph, k === 1 ? 0 : 0.06 + 0.3 * ((k - 1) / SEGS)]
      const s1: [number, number, number] = [Math.max(0, Math.min(1, ny)), ph, 0.06 + 0.3 * f]
      const c0 = k <= 2 ? cDark : cMid
      const c1 = k === SEGS ? cLight : cMid
      pushTri(pos, nor, col, surf,
        px - tx * w0, py, pz - tz * w0, c0, acr(s0, -1),
        px + tx * w0, py, pz + tz * w0, c0, acr(s0, 1),
        nx + tx * w1, ny, nz + tz * w1, c1, acr(s1, 1))
      pushTri(pos, nor, col, surf,
        px - tx * w0, py, pz - tz * w0, c0, acr(s0, -1),
        nx + tx * w1, ny, nz + tz * w1, c1, acr(s1, 1),
        nx - tx * w1, ny, nz - tz * w1, c1, acr(s1, -1))
      px = nx; py = ny; pz = nz
    }
    addBulbOctahedron(pos, nor, col, surf, px, py + 0.015, pz, 0.08, 0.045, 0.08, hCap, ph + 0.9, 0.72)
  }

  // 5 radiating scalloped lace-fan blades arcing around the base.
  const FANS = 5
  for (let i = 0; i < FANS; i++) {
    const a = (i / FANS) * Math.PI * 2 + 0.18
    const dx = Math.cos(a), dz = Math.sin(a)
    const tx = -dz, tz = dx
    const ph = 1.2 + i * 1.25
    const hFan = 0.48 + (i % 3) * 0.1
    const reach = 0.42 + (i % 2) * 0.1
    const wMid = 0.15, wTop = 0.21
    const p0: [number, number, number] = [dx * 0.05, -0.1, dz * 0.05]
    const p1L: [number, number, number] = [dx * reach * 0.55 - tx * wMid, hFan * 0.52, dz * reach * 0.55 - tz * wMid]
    const p1R: [number, number, number] = [dx * reach * 0.55 + tx * wMid, hFan * 0.52, dz * reach * 0.55 + tz * wMid]
    const p2L: [number, number, number] = [dx * reach * 0.9 - tx * wTop, hFan * 0.9, dz * reach * 0.9 - tz * wTop]
    const p2C: [number, number, number] = [dx * reach * 1.05, hFan, dz * reach * 1.05]
    const p2R: [number, number, number] = [dx * reach * 0.9 + tx * wTop, hFan * 0.9, dz * reach * 0.9 + tz * wTop]
    const s0: [number, number, number] = [0, ph, 0]
    const s1: [number, number, number] = [hFan * 0.52, ph, 0.14]
    const s2: [number, number, number] = [hFan, ph, 0.34]
    // The blade's edges are -1 and 1 across, its middle 0: the vein runs from the foot to the tip.
    const L1 = acr(s1, -1), R1 = acr(s1, 1), L2 = acr(s2, -1), C2 = acr(s2, 0), R2 = acr(s2, 1)
    pushTri(pos, nor, col, surf, p0[0], p0[1], p0[2], cDark, s0, p1R[0], p1R[1], p1R[2], cMid, R1, p1L[0], p1L[1], p1L[2], cMid, L1)
    pushTri(pos, nor, col, surf, p1L[0], p1L[1], p1L[2], cMid, L1, p1R[0], p1R[1], p1R[2], cMid, R1, p2C[0], p2C[1], p2C[2], cLight, C2)
    pushTri(pos, nor, col, surf, p1L[0], p1L[1], p1L[2], cMid, L1, p2C[0], p2C[1], p2C[2], cLight, C2, p2L[0], p2L[1], p2L[2], cLight, L2)
    pushTri(pos, nor, col, surf, p1R[0], p1R[1], p1R[2], cMid, R1, p2R[0], p2R[1], p2R[2], cLight, R2, p2C[0], p2C[1], p2C[2], cLight, C2)
  }

  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    col: new Float32Array(col),
    surf: new Float32Array(surf),
  }
}

/** Streamlined dart fish oriented with nose at +Z and forked tail at -Z (~19 triangles). */
function buildFishBase(): IndexedBase {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], surf: number[] = []
  const top: [number, number, number] = [0.28, 0.62, 0.85]
  const side: [number, number, number] = [0.76, 0.88, 0.96]
  const belly: [number, number, number] = [0.92, 0.95, 0.98]
  const fin: [number, number, number] = [0.46, 0.78, 0.92]
  const bodySurf = (z: number, w: number): [number, number] => [w, (0.42 - z) / 0.94]

  const nose: [number, number, number] = [0, 0, 0.42]
  const midRing: [[number, number, number], [number, number, number]][] = [
    [[0, 0.13, 0.08], top],
    [[0.085, 0, 0.08], side],
    [[0, -0.11, 0.08], belly],
    [[-0.085, 0, 0.08], side],
  ]
  const rearRing: [[number, number, number], [number, number, number]][] = [
    [[0, 0.045, -0.28], top],
    [[0.025, 0, -0.28], side],
    [[0, -0.04, -0.28], belly],
    [[-0.025, 0, -0.28], side],
  ]
  const tailBase: [number, number, number] = [0, 0, -0.3]

  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4
    const [ma, ca] = midRing[i]
    const [mb, cb] = midRing[j]
    const [ra, rca] = rearRing[i]
    const [rb, rcb] = rearRing[j]
    pushTri(pos, nor, col, surf,
      nose[0], nose[1], nose[2], side, bodySurf(nose[2], 0),
      mb[0], mb[1], mb[2], cb, bodySurf(mb[2], 0.1),
      ma[0], ma[1], ma[2], ca, bodySurf(ma[2], 0.1))
    pushTri(pos, nor, col, surf,
      ma[0], ma[1], ma[2], ca, bodySurf(ma[2], 0.1),
      mb[0], mb[1], mb[2], cb, bodySurf(mb[2], 0.1),
      rb[0], rb[1], rb[2], rcb, bodySurf(rb[2], 0.55))
    pushTri(pos, nor, col, surf,
      ma[0], ma[1], ma[2], ca, bodySurf(ma[2], 0.1),
      rb[0], rb[1], rb[2], rcb, bodySurf(rb[2], 0.55),
      ra[0], ra[1], ra[2], rca, bodySurf(ra[2], 0.55))
    pushTri(pos, nor, col, surf,
      ra[0], ra[1], ra[2], rca, bodySurf(ra[2], 0.55),
      rb[0], rb[1], rb[2], rcb, bodySurf(rb[2], 0.55),
      tailBase[0], tailBase[1], tailBase[2], top, bodySurf(tailBase[2], 0.6))
  }
  pushTri(pos, nor, col, surf,
    0, 0.12, 0.06, fin, bodySurf(0.06, 0.12),
    0, 0.22, -0.1, fin, bodySurf(-0.1, 0.28),
    0, 0.06, -0.18, fin, bodySurf(-0.18, 0.38))
  pushTri(pos, nor, col, surf,
    0, 0.03, -0.28, fin, bodySurf(-0.28, 0.58),
    0, 0.14, -0.52, fin, bodySurf(-0.52, 1.0),
    0, 0, -0.42, fin, bodySurf(-0.42, 0.85))
  pushTri(pos, nor, col, surf,
    0, 0, -0.42, fin, bodySurf(-0.42, 0.85),
    0, -0.14, -0.52, fin, bodySurf(-0.52, 1.0),
    0, -0.03, -0.28, fin, bodySurf(-0.28, 0.58))

  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    col: new Float32Array(col),
    surf: new Float32Array(surf),
  }
}

/**
 * Bioluminescent sea-mushroom cluster (3 curved stalks topped by fluted gill skirts and spotted caps)
 * in unit height (0..1 before `height` scale). Each vertex carries its zone (`FLORA_SURF`) and
 * its place in the cap's plane, from which the glow draws gills, rim and freckles.
 */
function buildMushroomFloraBase(): IndexedBase {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], surf: number[] = []
  const cStemBase: [number, number, number] = [0.24, 0.25, 0.30]
  const cStemTop: [number, number, number] = [0.56, 0.62, 0.68]
  const cGill: [number, number, number] = [0.92, 0.96, 0.98]
  const cCapEdge: [number, number, number] = [0.68, 0.74, 0.80]
  const cCapCrown: [number, number, number] = [0.46, 0.50, 0.56]

  const specs = [
    { ox: 0.0, oz: 0.0, leanX: 0.05, leanZ: 0.02, h: 1.0, r: 0.40, phase: 0.0 },
    { ox: 0.28, oz: 0.16, leanX: 0.16, leanZ: 0.09, h: 0.72, r: 0.28, phase: 2.1 },
    { ox: -0.24, oz: 0.20, leanX: -0.14, leanZ: 0.10, h: 0.52, r: 0.22, phase: 4.3 },
  ] as const

  const STEM_SEGS = 4
  const SLICES = 8
  for (const sp of specs) {
    const stemTopY = sp.h * 0.78
    const rimY = sp.h * 0.76
    const midY = sp.h * 0.91
    const apexY = sp.h
    const topX = sp.ox + sp.leanX
    const topZ = sp.oz + sp.leanZ

    // Curved tapered stem from root (-0.12) to cap center.
    let prevX: number = sp.ox, prevY = -0.12, prevZ: number = sp.oz
    let prevR = sp.r * 0.26
    for (let k = 1; k <= STEM_SEGS; k++) {
      const f = k / STEM_SEGS
      const f0 = (k - 1) / STEM_SEGS
      const curX = sp.ox + sp.leanX * Math.sin(f * Math.PI * 0.5)
      const curZ = sp.oz + sp.leanZ * Math.sin(f * Math.PI * 0.5)
      const curY = -0.12 + f * (stemTopY + 0.12)
      const curR = sp.r * (0.26 - 0.11 * Math.sin(f * Math.PI * 0.75))
      const u0 = Math.max(0, prevY), u1 = Math.max(0, Math.min(1, curY))
      const c0 = k <= 2 ? cStemBase : cStemTop
      const c1 = cStemTop
      // Zone 0 at the foot, rising short of the gills' 1.
      const s0 = [u0, sp.phase, 0.65 * f0 * f0, 0, 0, 0] as const
      const s1 = [u1, sp.phase, 0.65 * f * f, 0, 0, 0] as const
      for (let i = 0; i < SLICES; i++) {
        const a0 = (i / SLICES) * Math.PI * 2
        const a1 = ((i + 1) / SLICES) * Math.PI * 2
        const ax0 = prevX + Math.cos(a0) * prevR, az0 = prevZ + Math.sin(a0) * prevR
        const ax1 = prevX + Math.cos(a1) * prevR, az1 = prevZ + Math.sin(a1) * prevR
        const bx0 = curX + Math.cos(a0) * curR, bz0 = curZ + Math.sin(a0) * curR
        const bx1 = curX + Math.cos(a1) * curR, bz1 = curZ + Math.sin(a1) * curR
        pushTri(pos, nor, col, surf, ax0, prevY, az0, c0, s0, bx1, curY, bz1, c1, s1, ax1, prevY, az1, c0, s0)
        pushTri(pos, nor, col, surf, ax0, prevY, az0, c0, s0, bx0, curY, bz0, c1, s1, bx1, curY, bz1, c1, s1)
      }
      prevX = curX; prevY = curY; prevZ = curZ; prevR = curR
    }

    // Fluted glowing underside gills + domed spotted cap.
    const neckR = sp.r * 0.20
    const midR = sp.r * 0.64
    for (let i = 0; i < SLICES; i++) {
      const a0 = (i / SLICES) * Math.PI * 2
      const a1 = ((i + 1) / SLICES) * Math.PI * 2
      const fl0 = 1 + 0.08 * Math.sin(i * 3.0)
      const fl1 = 1 + 0.08 * Math.sin((i + 1) * 3.0)
      const n0x = topX + Math.cos(a0) * neckR, n0z = topZ + Math.sin(a0) * neckR
      const n1x = topX + Math.cos(a1) * neckR, n1z = topZ + Math.sin(a1) * neckR
      const r0x = topX + Math.cos(a0) * sp.r * fl0, r0z = topZ + Math.sin(a0) * sp.r * fl0
      const r1x = topX + Math.cos(a1) * sp.r * fl1, r1z = topZ + Math.sin(a1) * sp.r * fl1
      const m0x = topX + Math.cos(a0) * midR, m0z = topZ + Math.sin(a0) * midR
      const m1x = topX + Math.cos(a1) * midR, m1z = topZ + Math.sin(a1) * midR

      // Six floats: the four of FLORA_SURF, then the vertex's place in the cap's plane (`capInSurf`).
      // Gills run from zone 1 at the stem to 2 at the cap's edge; the top from 3 at the rim to 5 at the crown.
      const at = (x: number, y: number, z: number, zone: number) => [y / sp.h, sp.phase, zone, 0, x - topX, z - topZ] as const
      const sgN0 = at(n0x, stemTopY, n0z, 1), sgN1 = at(n1x, stemTopY, n1z, 1)
      const sgR0 = at(r0x, rimY, r0z, 2), sgR1 = at(r1x, rimY, r1z, 2)
      const scR0 = at(r0x, rimY, r0z, 3), scR1 = at(r1x, rimY, r1z, 3)
      const scM0 = at(m0x, midY, m0z, 4), scM1 = at(m1x, midY, m1z, 4)
      const scTop = at(topX, apexY, topZ, 5)

      // Underside gill skirt (facing outward/downward).
      pushTri(pos, nor, col, surf, n0x, stemTopY, n0z, cGill, sgN0, r1x, rimY, r1z, cGill, sgR1, n1x, stemTopY, n1z, cGill, sgN1)
      pushTri(pos, nor, col, surf, n0x, stemTopY, n0z, cGill, sgN0, r0x, rimY, r0z, cGill, sgR0, r1x, rimY, r1z, cGill, sgR1)
      // Upper domed cap body & crown.
      pushTri(pos, nor, col, surf, r0x, rimY, r0z, cCapEdge, scR0, m1x, midY, m1z, cCapEdge, scM1, r1x, rimY, r1z, cCapEdge, scR1)
      pushTri(pos, nor, col, surf, r0x, rimY, r0z, cCapEdge, scR0, m0x, midY, m0z, cCapEdge, scM0, m1x, midY, m1z, cCapEdge, scM1)
      pushTri(pos, nor, col, surf, m0x, midY, m0z, cCapCrown, scM0, topX, apexY, topZ, cCapCrown, scTop, m1x, midY, m1z, cCapCrown, scM1)
    }
  }

  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    col: new Float32Array(col),
    surf: new Float32Array(surf),
    capInSurf: true,
  }
}

/**
 * Luminous sea-pen & pearl-lantern plume clump (3 gracefully arcing feathery stalks carrying
 * pearl lantern bulbs) in unit height (0..1 before `height` scale). A pulse climbs each stalk's
 * vein and the pearls answer it as it passes (`veinGlow`, chorus).
 */
function buildLanternPlumeBase(): IndexedBase {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], surf: number[] = []
  const cBase: [number, number, number] = [0.22, 0.28, 0.34]
  const cMid: [number, number, number] = [0.68, 0.84, 0.88]
  const cTip: [number, number, number] = [0.96, 1.0, 0.98]

  const heights = [1.0, 0.8, 0.62]
  const angles = [0.2, 2.3, 4.4]
  const SEGS = 6

  for (let pi = 0; pi < heights.length; pi++) {
    const hCap = heights[pi]
    const ang = angles[pi]
    const phase = pi * 2.1
    const dx = Math.cos(ang), dz = Math.sin(ang)
    const sx = -dz, sz = dx
    const ox = dx * (pi === 0 ? 0.06 : 0.18)
    const oz = dz * (pi === 0 ? 0.06 : 0.18)
    const lean = pi === 0 ? 0.24 : 0.42

    let px = ox, py = -0.12, pz = oz
    for (let k = 1; k <= SEGS; k++) {
      const f = k / SEGS
      const f0 = (k - 1) / SEGS
      const nx = ox + dx * lean * Math.sin(f * Math.PI * 0.72) + sx * Math.sin(f * 3.1 + phase) * 0.06
      const nz = oz + dz * lean * Math.sin(f * Math.PI * 0.72) + sz * Math.sin(f * 3.1 + phase) * 0.06
      const ny = -0.12 + f * (hCap + 0.12)
      const w0 = 0.055 * (1 - 0.5 * f0)
      const w1 = 0.055 * (1 - 0.5 * f)
      const s0: [number, number, number] = [Math.max(0, py), phase + f0 * 3.6, 0.08 + f0 * 0.3]
      const s1: [number, number, number] = [Math.max(0, Math.min(1, ny)), phase + f * 3.6, 0.12 + f * 0.38]
      const c0 = k <= 2 ? cBase : cMid
      const c1 = k >= 5 ? cTip : cMid
      pushTri(pos, nor, col, surf,
        px - sx * w0, py, pz - sz * w0, c0, acr(s0, -1),
        px + sx * w0, py, pz + sz * w0, c0, acr(s0, 1),
        nx + sx * w1, ny, nz + sz * w1, c1, acr(s1, 1))
      pushTri(pos, nor, col, surf,
        px - sx * w0, py, pz - sz * w0, c0, acr(s0, -1),
        nx + sx * w1, ny, nz + sz * w1, c1, acr(s1, 1),
        nx - sx * w1, ny, nz - sz * w1, c1, acr(s1, -1))

      // Paired glowing pinnate feather barbs & hanging pearl lantern bulbs.
      if (k >= 2 && k <= 5) {
        const reach = 0.22 + 0.14 * Math.sin(f * Math.PI)
        const sTip: [number, number, number] = [Math.min(1, Math.max(0, ny + 0.04)), phase + f * 3.8 + 0.5, 0.65]
        for (const sideSign of [-1, 1] as const) {
          const bx = nx + sx * reach * sideSign + dx * 0.08
          const bz = nz + sz * reach * sideSign + dz * 0.08
          const by = ny + 0.045
          pushTri(pos, nor, col, surf,
            nx, ny - 0.03, nz, cMid, acr(s1, -1),
            nx, ny + 0.03, nz, cTip, acr(s1, 1),
            bx, by, bz, cTip, sTip)
          if ((k + (sideSign > 0 ? 1 : 0)) % 2 === 0) {
            addBulbOctahedron(pos, nor, col, surf, bx, by - 0.015, bz, 0.068, 0.036, 0.068, sTip[0], sTip[1] + 0.4, 0.96)
          }
        }
      }
      px = nx; py = ny; pz = nz
    }
    addBulbOctahedron(pos, nor, col, surf, px, py + 0.012, pz, 0.095, 0.045, 0.095, hCap, phase + 4.4, 1.0)
  }

  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    col: new Float32Array(col),
    surf: new Float32Array(surf),
  }
}

/** Gills round a seabed mushroom's cap: three to each of its eight facets. */
const MUSHROOM_LAMELLAE = 24

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
/** What a plant's glow is built from (`createFloraMaterial`). */
interface FloraGlowParts {
  /** The plant's own glow colour. */
  color: N
  /** `floraSurf`: see FLORA_SURF. */
  surf: N
  /** Radians: this plant's own phase. */
  plant: N
  /** The angle its sway is at. */
  sway: N
  /** 0..1.25: how stirred the water round it is by a vehicle's wake. */
  flare: N
}

interface PatchEntry {
  mesh: THREE.Mesh
  fullCount: number
  isCobble: boolean
}

export class SeabedLife implements System {
  private readonly group = new THREE.Group()
  private readonly cobbleGeo = buildCobbleGeometry()
  private readonly grassBase = buildSeagrassBase()
  private readonly kelpBase = buildKelpBase()
  private readonly seaweedBase = buildSeaweedBase()
  private readonly mushroomBase = buildMushroomFloraBase()
  private readonly lanternBase = buildLanternPlumeBase()
  private readonly fishBase = buildFishBase()
  private readonly cobbleMat: THREE.MeshStandardNodeMaterial
  private readonly grassMat: THREE.MeshStandardNodeMaterial
  private readonly kelpMat: THREE.MeshStandardNodeMaterial
  private readonly seaweedMat: THREE.MeshStandardNodeMaterial
  private readonly mushroomMat: THREE.MeshStandardNodeMaterial
  private readonly lanternMat: THREE.MeshStandardNodeMaterial
  private readonly fishMat: THREE.MeshStandardNodeMaterial
  private readonly vehicleVec = new THREE.Vector4(1e6, 1e6, 1e6, 0)
  private worldSizeVal = 2048
  private patches: PatchEntry[] = []
  private built = false
  private builtSea = NaN
  private builtSeaKind = -1
  private builtFrozen = false
  private drawDistance = 240
  cobbleCount = 0
  grassCount = 0
  kelpCount = 0
  seaweedCount = 0
  mushroomCount = 0
  lanternCount = 0
  fishCount = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'seabed-life'

    const worldSizeU = uniform(2048).setGroup(renderGroup).onRenderUpdate(() => this.worldSizeVal)
    const kelpGlowU = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(2, waterKelpGlow.value)))
    const vehiclePosU = uniform(this.vehicleVec).setGroup(renderGroup).onRenderUpdate(() => this.vehicleVec)

    // The reef's stone at a pebble's size: fine grain, faint bedding, a damp patina and a
    // dusting of silt, from where each cobble lies (`stoneLook`). The stone paints its own
    // vertex colour, so the material does not multiply it in again.
    const cobbleMat = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.86, metalness: 0.03 })
    const pebble = stoneLook(positionLocal, { scale: 3.2, relief: 0.7, bedding: 0.3, silt: 0.3 })
    // Each cobble in a cluster is a different rock: break the colour up at the scale of a stone.
    const variety = mx_noise_float(positionLocal.mul(1.9).add(41)).mul(0.14).add(1)
    cobbleMat.colorNode = pebble.paint(attribute('color', 'vec3').mul(variety))
    cobbleMat.roughnessNode = pebble.roughness.sub(0.06)
    cobbleMat.normalNode = pebble.normal()
    applyCurve(cobbleMat)
    this.cobbleMat = cobbleMat

    const grassMat = new THREE.MeshStandardNodeMaterial({
      vertexColors: false, roughness: 0.72, metalness: 0.02, side: THREE.DoubleSide,
    })
    const gOrig = attribute('grassOrigin', 'vec4')
    const gSpin = attribute('grassSpin', 'vec2')
    const gSurf = attribute('surf', 'vec2')
    const cy = cos(gSpin.x), sy = sin(gSpin.x)
    const lx = positionLocal.x.mul(gOrig.w), ly = positionLocal.y.mul(gOrig.w), lz = positionLocal.z.mul(gOrig.w)
    const rx = lx.mul(cy).sub(lz.mul(sy))
    const rz = lx.mul(sy).add(lz.mul(cy))
    const swayAngle = time.mul(1.45).add(gSpin.y).add(ly.mul(1.8)).add(gSurf.y)
    const sway = sin(swayAngle).mul(gSurf.x).mul(gSurf.x).mul(0.28).mul(gOrig.w)
    const swayZ = cos(swayAngle.mul(0.73).add(1.1)).mul(gSurf.x).mul(gSurf.x).mul(0.14).mul(gOrig.w)
    const grassPos = vec3(gOrig.x.add(rx).add(sway), gOrig.y.add(ly), gOrig.z.add(rz).add(swayZ))
    grassMat.positionNode = grassPos
    const gnAttr = attribute('normal', 'vec3')
    const gNrx = gnAttr.x.mul(cy).sub(gnAttr.z.mul(sy))
    const gNrz = gnAttr.x.mul(sy).add(gnAttr.z.mul(cy))
    grassMat.normalNode = normalize(cameraViewMatrix.transformDirection(vec3(gNrx, gnAttr.y, gNrz)))
    grassMat.colorNode = attribute('color', 'vec3').mul(attribute('grassTint', 'vec3'))
    // Grass carries no vein: a droplet of light at the tip of a blade, on about a third of the
    // tufts, glinting as the blade swings. Driving through a meadow lights every tip near the wake.
    // One varying of three floats, as for the plants below.
    const grassBio = vec3(
      swayAngle.mul(2).add(gSurf.y.mul(2.3)),
      smoothstep(0.62, 0.72, gSpin.y.mul(3.7).fract()),
      wakeFlare(vec3(gOrig.x, gOrig.y, gOrig.z)),
    ).toVarying('vGrassBio')
    const tuftLit = grassBio.y, grassFlare = grassBio.z
    const tipDrop = smoothstep(0.8, 1.0, gSurf.x)
    const glint = sin(grassBio.x).mul(0.5).add(0.5)
    grassMat.emissiveNode = attribute('grassTint', 'vec3').mul(vec3(0.28, 0.92, 0.86))
      .mul(tipDrop)
      .mul(tuftLit.mul(nightVisNode).mul(glint.mul(glint).mul(0.7).add(0.25)).mul(0.5).add(grassFlare.mul(0.9)))
      .mul(nightBloomNode)
      .mul(kelpGlowU)
    applyCurve(grassMat)
    this.grassMat = grassMat

    const createFloraMaterial = (
      swaySpeed: number,
      swayAmp: number,
      waveTravel: number,
      roughness: number,
      glow: (p: FloraGlowParts) => N,
    ) => {
      const mat = new THREE.MeshStandardNodeMaterial({
        vertexColors: false, roughness, metalness: 0.04, side: THREE.DoubleSide,
      })
      const fOrig = attribute('floraOrigin', 'vec4') // x, y, z, height
      const fSpin = attribute('floraSpin', 'vec4')   // yaw, phase, xzScale, unused
      const fSurf = attribute('floraSurf', 'vec4')   // see FLORA_SURF
      const cyF = cos(fSpin.x), syF = sin(fSpin.x)
      const sx = positionLocal.x.mul(fSpin.z)
      const syL = positionLocal.y.mul(fOrig.w)
      const sz = positionLocal.z.mul(fSpin.z)
      const rxF = sx.mul(cyF).sub(sz.mul(syF))
      const rzF = sx.mul(syF).add(sz.mul(cyF))

      const u = fSurf.x.clamp(0.0, 1.0)
      const u2 = u.mul(u)
      const phase = time.mul(swaySpeed).add(fSpin.y).add(fOrig.x.mul(0.05)).add(fOrig.z.mul(0.04)).sub(u.mul(waveTravel)).add(fSurf.y)
      const amp = fOrig.w.mul(swayAmp).add(fSpin.z.mul(0.16)).mul(u2)
      const swayX = sin(phase).mul(amp)
      const swayZ = cos(phase.mul(0.76).add(1.3)).mul(amp).mul(0.68)

      // Smooth torus-wrapped radial vehicle parting wake + living bioluminescent wake flare.
      const rawDx = fOrig.x.sub(vehiclePosU.x)
      const rawDz = fOrig.z.sub(vehiclePosU.z)
      const dx = rawDx.sub(floor(rawDx.div(worldSizeU).add(0.5)).mul(worldSizeU))
      const dz = rawDz.sub(floor(rawDz.div(worldSizeU).add(0.5)).mul(worldSizeU))
      const hDist = dx.mul(dx).add(dz.mul(dz)).sqrt()
      const dy = vehiclePosU.y.sub(fOrig.y.add(fOrig.w.mul(0.5))).abs()
      const inVert = smoothstep(fOrig.w.mul(0.65).add(4.0), fOrig.w.mul(0.32), dy)
      const inHoriz = smoothstep(float(8.0), float(1.3), hDist)
      const push = inHoriz.mul(inVert).mul(vehiclePosU.w).mul(u)
      const safeD = max(hDist, 0.25)
      const pushX = dx.div(safeD).mul(push).mul(2.1)
      const pushZ = dz.div(safeD).mul(push).mul(2.1)

      const totX = swayX.add(pushX)
      const totZ = swayZ.add(pushZ)
      const dropY = min(fOrig.w.mul(0.16), totX.mul(totX).add(totZ.mul(totZ)).div(fOrig.w.mul(2.4).add(0.8)))

      const floraPos = vec3(fOrig.x.add(rxF).add(totX), fOrig.y.add(syL).sub(dropY), fOrig.z.add(rzF).add(totZ))
      mat.positionNode = floraPos
      const fnAttr = attribute('normal', 'vec3')
      const fnrx = fnAttr.x.mul(cyF).sub(fnAttr.z.mul(syF))
      const fnrz = fnAttr.x.mul(syF).add(fnAttr.z.mul(cyF))
      mat.normalNode = normalize(cameraViewMatrix.transformDirection(vec3(fnrx, fnAttr.y, fnrz)))
      mat.colorNode = attribute('color', 'vec3').mul(attribute('floraTint', 'vec3'))
      // What the glow needs of the instance goes to the pixel as one varying of three floats,
      // not a varying for each instance attribute the pixel would otherwise read.
      const carried = vec3(phase, fSpin.y, wakeFlare(vec3(fOrig.x, fOrig.y.add(fOrig.w.mul(0.5)), fOrig.z))).toVarying('vFloraBio')
      mat.emissiveNode = glow({
        color: attribute('floraGlow', 'vec3'),
        surf: fSurf,
        sway: carried.x,
        plant: carried.y,
        flare: carried.z,
      }).mul(kelpGlowU)
      applyCurve(mat)
      return mat
    }

    // Kelp: a midrib with nodes, and float pods that glint as the fronds swing.
    this.kelpMat = createFloraMaterial(1.05, 0.14, 3.6, 0.62, p => veinGlow({
      color: p.color, u: p.surf.x, across: p.surf.w, mask: p.surf.z, phase: p.surf.y, plant: p.plant, sway: p.sway, flare: p.flare,
      ribs: 1, nodes: 5,
    }).mul(0.7))
    // Seaweed: a midrib up each whip and lace blade, spore nodules on the whips.
    this.seaweedMat = createFloraMaterial(1.65, 0.22, 2.2, 0.56, p => veinGlow({
      color: p.color, u: p.surf.x, across: p.surf.w, mask: p.surf.z, phase: p.surf.y, plant: p.plant, sway: p.sway, flare: p.flare,
      ribs: 1, nodes: 4,
    }).mul(0.7))
    // Mushrooms: gills, a thin rim and a few faint freckles round the shoulder of each cap.
    this.mushroomMat = createFloraMaterial(0.72, 0.055, 1.1, 0.48, p => {
      const zone = p.surf.z, cap = attribute('floraCap', 'vec2')
      const freckles = smoothstep(0.82, 0.98, sin(atan(cap.y, cap.x.add(1e-5)).mul(5).add(p.surf.y.mul(5))).mul(0.5).add(0.5))
        .mul(float(1).sub(zone.sub(4).abs().mul(1.6).clamp(0, 1)))
      return fungalGlow({
        color: p.color, zone, capX: cap.x, capZ: cap.y, phase: p.plant.add(p.surf.y), spots: freckles, lamellae: MUSHROOM_LAMELLAE, flare: p.flare,
      }).mul(0.9)
    })
    // Plumes: the pearls answer the pulse that climbs the stalk, one after another.
    this.lanternMat = createFloraMaterial(1.42, 0.19, 2.8, 0.42, p => veinGlow({
      color: p.color, u: p.surf.x, across: p.surf.w, mask: p.surf.z, phase: p.surf.y, plant: p.plant, sway: p.sway, flare: p.flare,
      ribs: 1, nodes: 6, chorus: 1,
    }).mul(0.7))

    const fishMat = new THREE.MeshStandardNodeMaterial({
      vertexColors: false, roughness: 0.28, metalness: 0.16, side: THREE.DoubleSide,
    })
    const fCenter = attribute('shoalCenter', 'vec3')
    const fOrbit = attribute('fishOrbit', 'vec4') // radius, speed, phase, bobAmp
    const fTint = attribute('fishTint', 'vec4') // r, g, b, scale
    const fSurf = attribute('surf', 'vec2')
    const theta = fOrbit.z.add(time.mul(fOrbit.y))
    const orbX = cos(theta).mul(fOrbit.x)
    const orbZ = sin(theta).mul(fOrbit.x).mul(0.75)
    const vx = sin(theta).negate().mul(fOrbit.y).mul(fOrbit.x)
    const vz = cos(theta).mul(fOrbit.y).mul(fOrbit.x).mul(0.75)
    const spd = vx.mul(vx).add(vz.mul(vz)).sqrt().max(1e-4)
    const fwdX = vx.div(spd), fwdZ = vz.div(spd)
    const rightX = fwdZ, rightZ = fwdX.negate()
    const wiggle = sin(time.mul(9.5).add(fOrbit.z).sub(fSurf.y.mul(5.0))).mul(fSurf.x).mul(0.14)
    const flx = positionLocal.x.add(wiggle).mul(fTint.w)
    const fly = positionLocal.y.mul(fTint.w)
    const flz = positionLocal.z.mul(fTint.w)
    const wx = rightX.mul(flx).add(fwdX.mul(flz))
    const wz = rightZ.mul(flx).add(fwdZ.mul(flz))
    const bob = sin(time.mul(1.9).add(fOrbit.z.mul(2.3))).mul(fOrbit.w)
    const fishPos = vec3(fCenter.x.add(orbX).add(wx), fCenter.y.add(bob).add(fly), fCenter.z.add(orbZ).add(wz))
    fishMat.positionNode = fishPos
    const fnAttr = attribute('normal', 'vec3')
    const fnx = rightX.mul(fnAttr.x).add(fwdX.mul(fnAttr.z))
    const fnz = rightZ.mul(fnAttr.x).add(fwdZ.mul(fnAttr.z))
    fishMat.normalNode = normalize(cameraViewMatrix.transformDirection(vec3(fnx, fnAttr.y, fnz)))
    fishMat.colorNode = attribute('color', 'vec3').mul(vec3(fTint.x, fTint.y, fTint.z))
    fishMat.emissiveNode = shoalGlow(vec3(fTint.x, fTint.y, fTint.z), fSurf.y, fOrbit.z).mul(kelpGlowU)
    applyCurve(fishMat)
    this.fishMat = fishMat

    scene.add(this.group)
    this.rebuild()
  }

  /** Update the canonical tile coordinates of the active player vehicle for interactive parting swish. */
  setVehicle(x: number, y: number, z: number, speed = 0): void {
    const push = 0.85 + Math.min(0.65, speed * 0.03)
    this.vehicleVec.set(x, y, z, push)
    // The same vehicle stirs the light of everything on the bed: plants here, the reef and the wrecks.
    stirBioWake(x, y, z, speed, this.worldSizeVal)
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = Math.max(80, Math.min(240, metres))
  }

  private clear(): void {
    for (const p of this.patches) {
      this.group.remove(p.mesh)
      if (!p.isCobble) p.mesh.geometry.dispose()
      p.mesh.dispose()
      retire(p.mesh)
    }
    this.patches = []
    this.cobbleCount = 0
    this.grassCount = 0
    this.kelpCount = 0
    this.seaweedCount = 0
    this.mushroomCount = 0
    this.lanternCount = 0
    this.fishCount = 0
  }

  private buildFloraPatches<T extends {
    x: number; y: number; z: number; yaw: number; phase: number; height: number;
    r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
  }>(
    items: readonly T[],
    base: IndexedBase,
    mat: THREE.MeshStandardNodeMaterial,
    name: string,
    xzScaleOf: (item: T) => number,
    patchIdx: (x: number, z: number) => number,
    padBox: number,
  ): void {
    if (!items.length) return
    const buckets: T[][] = Array.from({ length: PATCHES * PATCHES }, () => [])
    for (const item of items) buckets[patchIdx(item.x, item.z)].push(item)
    const p = new THREE.Vector3()
    for (const list of buckets) {
      if (!list.length) continue
      const geom = new THREE.InstancedBufferGeometry()
      geom.setAttribute('position', new THREE.BufferAttribute(base.pos, 3))
      geom.setAttribute('normal', new THREE.BufferAttribute(base.nor, 3))
      geom.setAttribute('color', new THREE.BufferAttribute(base.col, 3))
      if (base.capInSurf) {
        const both = new THREE.InterleavedBuffer(base.surf, FLORA_SURF + 2)
        geom.setAttribute('floraSurf', new THREE.InterleavedBufferAttribute(both, FLORA_SURF, 0))
        geom.setAttribute('floraCap', new THREE.InterleavedBufferAttribute(both, 2, FLORA_SURF))
      } else {
        geom.setAttribute('floraSurf', new THREE.BufferAttribute(base.surf, FLORA_SURF))
      }
      geom.instanceCount = list.length

      const origins = new Float32Array(list.length * 4)
      const spins = new Float32Array(list.length * 4)
      const tints = new Float32Array(list.length * 3)
      const glows = new Float32Array(list.length * 3)
      const box = new THREE.Box3()
      list.forEach((item, idx) => {
        origins[idx * 4] = item.x
        origins[idx * 4 + 1] = item.y
        origins[idx * 4 + 2] = item.z
        origins[idx * 4 + 3] = item.height
        spins[idx * 4] = item.yaw
        spins[idx * 4 + 1] = item.phase
        spins[idx * 4 + 2] = xzScaleOf(item)
        spins[idx * 4 + 3] = 0
        tints[idx * 3] = item.r
        tints[idx * 3 + 1] = item.g
        tints[idx * 3 + 2] = item.b
        glows[idx * 3] = item.glowR
        glows[idx * 3 + 1] = item.glowG
        glows[idx * 3 + 2] = item.glowB
        box.expandByPoint(p.set(item.x, item.y, item.z))
        box.expandByPoint(p.set(item.x, item.y + item.height, item.z))
      })
      box.expandByScalar(padBox)
      geom.setAttribute('floraOrigin', new THREE.InstancedBufferAttribute(origins, 4))
      geom.setAttribute('floraSpin', new THREE.InstancedBufferAttribute(spins, 4))
      geom.setAttribute('floraTint', new THREE.InstancedBufferAttribute(tints, 3))
      geom.setAttribute('floraGlow', new THREE.InstancedBufferAttribute(glows, 3))
      geom.boundingBox = box
      geom.boundingSphere = box.getBoundingSphere(new THREE.Sphere())

      const mesh = new THREE.Mesh(geom, mat)
      mesh.frustumCulled = false
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      mesh.name = name
      this.patches.push({ mesh, fullCount: list.length, isCobble: false })
      this.group.add(mesh)
    }
  }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    this.worldSizeVal = data.size
    const sea = seaLevel()
    const seaKind = worldSeaKind.value as number
    const frozen = seaFrozen()
    this.built = true
    this.builtSea = sea
    this.builtSeaKind = seaKind
    this.builtFrozen = frozen

    const layout = buildSeabedLifeLayout(data, sea, seaKind, frozen)
    this.cobbleCount = layout.cobbles.length
    this.grassCount = layout.grass.length
    this.kelpCount = layout.kelp.length
    this.seaweedCount = layout.seaweed.length
    this.mushroomCount = layout.mushrooms.length
    this.lanternCount = layout.lanterns.length
    this.fishCount = layout.fish.length
    if (!this.cobbleCount && !this.grassCount && !this.kelpCount && !this.seaweedCount && !this.mushroomCount && !this.lanternCount && !this.fishCount) {
      this.group.visible = false
      return
    }

    const half = data.size / 2
    const cell = data.size / PATCHES
    const patchIdx = (x: number, z: number) => {
      const px = Math.min(PATCHES - 1, Math.max(0, Math.floor((x + half) / cell)))
      const pz = Math.min(PATCHES - 1, Math.max(0, Math.floor((z + half) / cell)))
      return pz * PATCHES + px
    }

    // 1. Cobbles (InstancedMesh)
    const cobbleBuckets: SeabedCobbleItem[][] = Array.from({ length: PATCHES * PATCHES }, () => [])
    for (const c of layout.cobbles) cobbleBuckets[patchIdx(c.x, c.z)].push(c)
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const up = new THREE.Vector3(0, 1, 0)
    const p = new THREE.Vector3()
    const sc = new THREE.Vector3()
    const tint = new THREE.Color()
    for (const list of cobbleBuckets) {
      if (!list.length) continue
      const mesh = new THREE.InstancedMesh(this.cobbleGeo, this.cobbleMat, list.length)
      const box = new THREE.Box3()
      list.forEach((c, idx) => {
        q.setFromAxisAngle(up, c.yaw)
        m.compose(p.set(c.x, c.y, c.z), q, sc.set(c.scaleXZ, c.scaleY, c.scaleXZ))
        mesh.setMatrixAt(idx, m)
        mesh.setColorAt(idx, tint.setRGB(c.shade, c.shade * 0.98, c.shade * 0.94))
        box.expandByPoint(p.set(c.x, c.y, c.z))
      })
      box.expandByScalar(12)
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.boundingBox = box
      mesh.boundingSphere = box.getBoundingSphere(new THREE.Sphere())
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      mesh.name = 'seabed-cobbles'
      this.patches.push({ mesh, fullCount: list.length, isCobble: true })
      this.group.add(mesh)
    }

    // 2. Seagrass meadows (InstancedBufferGeometry)
    const grassBuckets: SeabedGrassItem[][] = Array.from({ length: PATCHES * PATCHES }, () => [])
    for (const g of layout.grass) grassBuckets[patchIdx(g.x, g.z)].push(g)
    for (const list of grassBuckets) {
      if (!list.length) continue
      const geom = new THREE.InstancedBufferGeometry()
      geom.setAttribute('position', new THREE.BufferAttribute(this.grassBase.pos, 3))
      geom.setAttribute('normal', new THREE.BufferAttribute(this.grassBase.nor, 3))
      geom.setAttribute('color', new THREE.BufferAttribute(this.grassBase.col, 3))
      geom.setAttribute('surf', new THREE.BufferAttribute(this.grassBase.surf, 2))
      geom.instanceCount = list.length

      const origins = new Float32Array(list.length * 4)
      const spins = new Float32Array(list.length * 2)
      const tints = new Float32Array(list.length * 3)
      const box = new THREE.Box3()
      list.forEach((g, idx) => {
        origins[idx * 4] = g.x
        origins[idx * 4 + 1] = g.y
        origins[idx * 4 + 2] = g.z
        origins[idx * 4 + 3] = g.scale
        spins[idx * 2] = g.yaw
        spins[idx * 2 + 1] = g.phase
        tints[idx * 3] = g.r
        tints[idx * 3 + 1] = g.g
        tints[idx * 3 + 2] = g.b
        box.expandByPoint(p.set(g.x, g.y, g.z))
      })
      box.expandByScalar(12)
      geom.setAttribute('grassOrigin', new THREE.InstancedBufferAttribute(origins, 4))
      geom.setAttribute('grassSpin', new THREE.InstancedBufferAttribute(spins, 2))
      geom.setAttribute('grassTint', new THREE.InstancedBufferAttribute(tints, 3))
      geom.boundingBox = box
      geom.boundingSphere = box.getBoundingSphere(new THREE.Sphere())

      const mesh = new THREE.Mesh(geom, this.grassMat)
      mesh.frustumCulled = false
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      mesh.name = 'seabed-grass'
      this.patches.push({ mesh, fullCount: list.length, isCobble: false })
      this.group.add(mesh)
    }

    // 3. Alien kelp forests, exotic seaweeds, glowing sea-mushrooms, and lantern plumes (InstancedBufferGeometry per patch)
    this.buildFloraPatches(layout.kelp, this.kelpBase, this.kelpMat, 'seabed-kelp', item => item.girth, patchIdx, 14)
    this.buildFloraPatches(layout.seaweed, this.seaweedBase, this.seaweedMat, 'seabed-seaweed', item => item.scaleXZ, patchIdx, 10)
    this.buildFloraPatches(layout.mushrooms, this.mushroomBase, this.mushroomMat, 'seabed-mushrooms', item => item.scaleXZ, patchIdx, 8)
    this.buildFloraPatches(layout.lanterns, this.lanternBase, this.lanternMat, 'seabed-lanterns', item => item.scaleXZ, patchIdx, 9)

    // 4. Fish shoals (InstancedBufferGeometry per patch)
    const fishBuckets: SeabedFishItem[][] = Array.from({ length: PATCHES * PATCHES }, () => [])
    for (const f of layout.fish) fishBuckets[patchIdx(f.cx, f.cz)].push(f)
    for (const list of fishBuckets) {
      if (!list.length) continue
      const geom = new THREE.InstancedBufferGeometry()
      geom.setAttribute('position', new THREE.BufferAttribute(this.fishBase.pos, 3))
      geom.setAttribute('normal', new THREE.BufferAttribute(this.fishBase.nor, 3))
      geom.setAttribute('color', new THREE.BufferAttribute(this.fishBase.col, 3))
      geom.setAttribute('surf', new THREE.BufferAttribute(this.fishBase.surf, 2))
      geom.instanceCount = list.length

      const centers = new Float32Array(list.length * 3)
      const orbits = new Float32Array(list.length * 4)
      const tints = new Float32Array(list.length * 4)
      const box = new THREE.Box3()
      list.forEach((f, idx) => {
        centers[idx * 3] = f.cx
        centers[idx * 3 + 1] = f.cy
        centers[idx * 3 + 2] = f.cz
        orbits[idx * 4] = f.radius
        orbits[idx * 4 + 1] = f.speed
        orbits[idx * 4 + 2] = f.phase
        orbits[idx * 4 + 3] = f.bobAmp
        tints[idx * 4] = f.r
        tints[idx * 4 + 1] = f.g
        tints[idx * 4 + 2] = f.b
        tints[idx * 4 + 3] = f.scale
        box.expandByPoint(p.set(f.cx, f.cy, f.cz))
      })
      box.expandByScalar(16)
      geom.setAttribute('shoalCenter', new THREE.InstancedBufferAttribute(centers, 3))
      geom.setAttribute('fishOrbit', new THREE.InstancedBufferAttribute(orbits, 4))
      geom.setAttribute('fishTint', new THREE.InstancedBufferAttribute(tints, 4))
      geom.boundingBox = box
      geom.boundingSphere = box.getBoundingSphere(new THREE.Sphere())

      const mesh = new THREE.Mesh(geom, this.fishMat)
      mesh.frustumCulled = false
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      mesh.name = 'seabed-fish'
      this.patches.push({ mesh, fullCount: list.length, isCobble: false })
      this.group.add(mesh)
    }

    markStaticCurveTree(this.group)
    this.update()
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    const seen = new Set<string>()
    for (const entry of this.patches) {
      if (seen.has(entry.mesh.name)) continue
      seen.add(entry.mesh.name)
      yield entry.mesh
      if (seen.size === 7) break
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(): void {
    const sea = seaLevel()
    const seaKind = worldSeaKind.value as number
    const frozen = seaFrozen()
    if (!this.built || seaKind !== this.builtSeaKind || frozen !== this.builtFrozen || (sea !== this.builtSea && seaSettled())) {
      this.rebuild()
      return
    }
    const density = Math.max(0, Math.min(1, waterSeabedLife.value))
    if (!(density > 0) || !this.patches.length) {
      this.group.visible = false
      return
    }
    this.group.visible = true
    const c = this.camera?.position
    const size = this.sampler.data.size
    for (const entry of this.patches) {
      const shown = Math.max(0, Math.round(entry.fullCount * density))
      if (entry.isCobble) {
        (entry.mesh as THREE.InstancedMesh).count = shown
      } else {
        (entry.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = shown
      }
      if (shown <= 0) {
        entry.mesh.visible = false
        continue
      }
      if (!c) {
        entry.mesh.visible = true
        continue
      }
      const s = entry.isCobble ? (entry.mesh as THREE.InstancedMesh).boundingSphere! : entry.mesh.geometry.boundingSphere!
      const ox = size * Math.round((c.x - s.center.x) / size)
      const oz = size * Math.round((c.z - s.center.z) / size)
      if (ox !== entry.mesh.position.x || oz !== entry.mesh.position.z) {
        entry.mesh.position.set(ox, 0, oz)
        entry.mesh.updateMatrix()
      }
      const dx = s.center.x + ox - c.x, dy = s.center.y - c.y, dz = s.center.z + oz - c.z
      entry.mesh.visible = Math.sqrt(dx * dx + dy * dy + dz * dz) - s.radius < this.drawDistance &&
        !overHorizon(s.center.x + ox, s.center.z + oz, s.radius, s.center.y + s.radius)
    }
  }

  dispose(): void {
    this.clear()
    this.scene.remove(this.group)
    this.cobbleGeo.dispose()
    this.cobbleMat.dispose()
    this.grassMat.dispose()
    this.kelpMat.dispose()
    this.seaweedMat.dispose()
    this.mushroomMat.dispose()
    this.lanternMat.dispose()
    this.fishMat.dispose()
  }
}
