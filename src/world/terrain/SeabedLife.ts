/**
 * Shallow coastal seabed life (#20): low smooth cobbles, gently swaying seagrass meadows,
 * and GPU-animated swimming fish shoals in shallow and clear ocean waters.
 *
 * Pure procedural geometry and TSL shaders (zero shipped assets, zero Rapier colliders, zero birds).
 * Quality-gated by `water.seabedLife` (0 at Minimal and Low, scaling density up on Medium through
 * Cinematic). Bucketed into 8x8 spatial patches so instances wrap seamlessly across the torus seam.
 */
import * as THREE from 'three/webgpu'
import {
  attribute, cameraViewMatrix, cos, float, mx_noise_float, normalize, positionLocal, sin, time, vec2, vec3,
} from 'three/tsl'
import type { System } from '../../core/Game'
import { retire } from '../../core/retire'
import { wrapDelta } from '../../../shared/wrap'
import { applyCurve, overHorizon } from '../curve'
import { seaLevel, seaSettled } from '../seaLevel'
import { waterSeabedLife } from '../water/params'
import type { TerrainData } from './generate'
import { fbm, hash2, smoothstep, subSeed } from './noise'
import { HeightSampler } from './sampler'
import { seaFrozen } from './seaIce'
import { worldSeaKind } from './settings'
import { buildSunkenLayout } from './sunkenStructures'

const PATCHES = 8
const MAX_COBBLES = 1800
const MAX_SEAGRASS = 4200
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
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296

/**
 * Deterministic layout for shallow cobbles (`depth` 1.1..9.5 m), seagrass meadows
 * (`depth` 0.8..16 m), and submerged fish shoals (`depth >= 2.8 m`, never breaching air).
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
  if (data.settings.dry > 0 || seaKind !== 1 || frozen || !Number.isFinite(sea)) {
    return { cobbles, grass, fish }
  }

  const s = new HeightSampler(data)
  const wrecks = buildSunkenLayout(data, sea)
  const mon = data.monument
  const n = { x: 0, y: 0, z: 0 }
  const half = data.size / 2
  const spacing = Math.max(14, data.size / 140)
  const cells = Math.floor(data.size / spacing)
  const seed = subSeed(data.seed, 91)
  const meadowSeed = subSeed(data.seed, 92)
  const tropical = Math.round(data.settings.look) === 3
  const iceLook = Math.round(data.settings.look) === 4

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
      if (depth < 0.8 || depth > 16) continue
      const ny = s.normalAt(x, z, n).y
      if (1 - ny >= 0.45) continue
      if (!clearOfStructures(x, z, 0)) continue

      const patch = fbm(x * 0.015, z * 0.015, meadowSeed, 2)
      const grassRoll = r01(29)
      const cobbleRoll = r01(47)
      const grassChance = smoothstep(-0.18, 0.25, patch) * 0.72 * (iceLook ? 0.35 : 1) * smoothstep(0.8, 2.0, depth) * (1 - 0.55 * smoothstep(10, 16, depth))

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
        const cobbleChance = (0.14 + 0.34 * smoothstep(0.0, 0.35, -patch)) * smoothstep(9.5, 4.5, depth)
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
  }

  // Fish shoals: prioritize shallow-to-mid coastal lagoons (depth 2.4..14 m, overlapping seagrass), then fill out to 26 m.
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

  return { cobbles, grass, fish }
}

function pushTri(
  pos: number[], nor: number[], col: number[], surf: number[] | null,
  ax: number, ay: number, az: number, ca: [number, number, number], sa: [number, number],
  bx: number, by: number, bz: number, cb: [number, number, number], sb: [number, number],
  cx: number, cy: number, cz: number, cc: [number, number, number], sc: [number, number],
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
  if (surf) surf.push(sa[0], sa[1], sb[0], sb[1], sc[0], sc[1])
}

/** Smooth 3-stone low cobble cluster (< 0.42 m high before scale) with flat facets. */
function buildCobbleGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = []
  const cBase: [number, number, number] = [0.46, 0.45, 0.43]
  const cTop: [number, number, number] = [0.68, 0.65, 0.6]
  const addPebble = (ox: number, oz: number, rx: number, ry: number, rz: number, sides: number, twist: number) => {
    for (let i = 0; i < sides; i++) {
      const a0 = twist + (i / sides) * Math.PI * 2
      const a1 = twist + ((i + 1) / sides) * Math.PI * 2
      const midR0 = 0.72 + 0.18 * Math.sin(i * 2.1 + twist)
      const midR1 = 0.72 + 0.18 * Math.sin((i + 1) * 2.1 + twist)
      const b0x = ox + Math.cos(a0) * rx, b0z = oz + Math.sin(a0) * rz
      const b1x = ox + Math.cos(a1) * rx, b1z = oz + Math.sin(a1) * rz
      const m0x = ox + Math.cos(a0) * rx * midR0, m0z = oz + Math.sin(a0) * rz * midR0
      const m1x = ox + Math.cos(a1) * rx * midR1, m1z = oz + Math.sin(a1) * rz * midR1
      pushTri(pos, nor, col, null,
        b0x, -0.06, b0z, cBase, [0, 0],
        b1x, -0.06, b1z, cBase, [0, 0],
        m1x, ry * 0.72, m1z, cTop, [0, 0])
      pushTri(pos, nor, col, null,
        b0x, -0.06, b0z, cBase, [0, 0],
        m1x, ry * 0.72, m1z, cTop, [0, 0],
        m0x, ry * 0.72, m0z, cTop, [0, 0])
      pushTri(pos, nor, col, null,
        m0x, ry * 0.72, m0z, cTop, [0, 0],
        m1x, ry * 0.72, m1z, cTop, [0, 0],
        ox + rx * 0.08, ry, oz, cTop, [0, 0])
    }
  }
  addPebble(0, 0, 0.58, 0.38, 0.46, 5, 0.2)
  addPebble(0.46, 0.24, 0.28, 0.22, 0.24, 4, 1.1)
  addPebble(-0.36, 0.3, 0.24, 0.18, 0.21, 4, 2.3)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  return g
}

interface IndexedBase {
  pos: Float32Array
  nor: Float32Array
  col: Float32Array
  surf: Float32Array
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
  // Dorsal fin
  pushTri(pos, nor, col, surf,
    0, 0.12, 0.06, fin, bodySurf(0.06, 0.12),
    0, 0.22, -0.1, fin, bodySurf(-0.1, 0.28),
    0, 0.06, -0.18, fin, bodySurf(-0.18, 0.38))
  // Forked tail fin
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

interface PatchEntry {
  mesh: THREE.Mesh
  fullCount: number
  isCobble: boolean
}

export class SeabedLife implements System {
  private readonly group = new THREE.Group()
  private readonly cobbleGeo = buildCobbleGeometry()
  private readonly grassBase = buildSeagrassBase()
  private readonly fishBase = buildFishBase()
  private readonly cobbleMat: THREE.MeshStandardNodeMaterial
  private readonly grassMat: THREE.MeshStandardNodeMaterial
  private readonly fishMat: THREE.MeshStandardNodeMaterial
  private patches: PatchEntry[] = []
  private built = false
  private builtSea = NaN
  private builtSeaKind = -1
  private builtFrozen = false
  private drawDistance = 240
  cobbleCount = 0
  grassCount = 0
  fishCount = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'seabed-life'

    const cobbleMat = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.04 })
    const mottle = mx_noise_float(positionLocal.mul(2.1)).mul(0.14).add(1)
    cobbleMat.colorNode = vec3(mottle)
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
    grassMat.positionNode = vec3(gOrig.x.add(rx).add(sway), gOrig.y.add(ly), gOrig.z.add(rz).add(swayZ))
    const gnAttr = attribute('normal', 'vec3')
    const gNrx = gnAttr.x.mul(cy).sub(gnAttr.z.mul(sy))
    const gNrz = gnAttr.x.mul(sy).add(gnAttr.z.mul(cy))
    grassMat.normalNode = normalize(cameraViewMatrix.transformDirection(vec3(gNrx, gnAttr.y, gNrz)))
    grassMat.colorNode = attribute('color', 'vec3').mul(attribute('grassTint', 'vec3'))
    applyCurve(grassMat)
    this.grassMat = grassMat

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
    // right = up x fwd = (fwdZ, 0, -fwdX)
    const rightX = fwdZ, rightZ = fwdX.negate()
    const wiggle = sin(time.mul(9.5).add(fOrbit.z).sub(fSurf.y.mul(5.0))).mul(fSurf.x).mul(0.14)
    const flx = positionLocal.x.add(wiggle).mul(fTint.w)
    const fly = positionLocal.y.mul(fTint.w)
    const flz = positionLocal.z.mul(fTint.w)
    const wx = rightX.mul(flx).add(fwdX.mul(flz))
    const wz = rightZ.mul(flx).add(fwdZ.mul(flz))
    const bob = sin(time.mul(1.9).add(fOrbit.z.mul(2.3))).mul(fOrbit.w)
    fishMat.positionNode = vec3(fCenter.x.add(orbX).add(wx), fCenter.y.add(bob).add(fly), fCenter.z.add(orbZ).add(wz))
    const fnAttr = attribute('normal', 'vec3')
    const fnx = rightX.mul(fnAttr.x).add(fwdX.mul(fnAttr.z))
    const fnz = rightZ.mul(fnAttr.x).add(fwdZ.mul(fnAttr.z))
    fishMat.normalNode = normalize(cameraViewMatrix.transformDirection(vec3(fnx, fnAttr.y, fnz)))
    fishMat.colorNode = attribute('color', 'vec3').mul(vec3(fTint.x, fTint.y, fTint.z))
    applyCurve(fishMat)
    this.fishMat = fishMat

    scene.add(this.group)
    this.rebuild()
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
    this.fishCount = 0
  }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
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
    this.fishCount = layout.fish.length
    if (!this.cobbleCount && !this.grassCount && !this.fishCount) {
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

    // 3. Fish shoals (InstancedBufferGeometry per patch)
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

    this.update()
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    const seen = new Set<string>()
    for (const entry of this.patches) {
      if (seen.has(entry.mesh.name)) continue
      seen.add(entry.mesh.name)
      yield entry.mesh
      if (seen.size === 3) break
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
    this.fishMat.dispose()
  }
}
