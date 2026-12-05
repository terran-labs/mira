/**
 * Terrain shading in TSL: zero binary assets, everything from world position, the vertex normal,
 * a per-vertex volcanic mask, and a rolling high-resolution procedural RoadField DataTexture.
 *
 *  - dusty red-orange / tropical / alpine / badlands / lunar / obsidian ground by biome palette
 *  - banded rock on steep slopes and basalt on volcano flanks
 *  - crisp sci-fi composite roads (zero painted stripes) and parallel wheel tracks (zero grid diamonds)
 *  - circular biome-matched textured staging surfaces around every materialization pad
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, atan, attribute, cameraPosition, color, cos, float, floor, max, min, mix, mod as wrap, mx_noise_float,
  normalGeometry, normalView, positionView, positionWorld, select, sin, smoothstep, step, texture, time,
  uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { applyCurve } from '../curve'
import { paletteFor } from './palettes'
import { PAD_SURFACE_RADIUS, ROAD_WIDTH } from './roadConstants'
import type { Road } from './roads'
import { LOOK_ALPINE, terrainRoadStyle } from './settings'
import { defineParam, params } from '../../../shared/params'
import { alpineRoadLook } from '../../../shared/previewParams'

const R = { group: 'Terrain', scope: 'client', default: 1, min: 0, max: 1, step: 0.01 } as const
/** Centimetre to decimetre grain in the normal near the camera, gone by 60 m; ripples on sand. */
export const terrainDetailNormal = defineParam({ ...R, id: 'terrain.detailNormal', label: 'Ground: close-up grain' })
/** Roughness by zone (rock, ash, road) and glitter on sand and snow. Half by default since 30 November 2026. */
export const terrainSurfaceResponse = defineParam({ ...R, default: 0.5, id: 'terrain.surfaceResponse', label: 'Ground: surface response and glitter' })
/** Hue and value drift every few hundred metres. */
export const terrainMacroColour = defineParam({ ...R, id: 'terrain.macroColour', label: 'Ground: large colour variation' })
/** One accent colour per planet, used sparingly. */
export const terrainAccent = defineParam({ ...R, id: 'terrain.accent', label: 'Ground: accent colour' })
export const terrainRelief = defineParam({ ...R, id: 'terrain.relief', label: 'Ground: relief strength', default: 0.2 })
export const terrainCliffRelief = defineParam({ ...R, id: 'terrain.cliffRelief', label: 'Ground: cliff rock relief', default: 0.35 })
/**
 * How wide and how broken the borders between ground zones are (#254): soil to cliff rock, shore to
 * inland ground, basalt to soil, meadow to tundra to snow. 0 is the tight single band each had
 * before; 1 is the widest. The midpoint of every band stays where it was, so the CPU's reading of
 * the surface (surface.ts) still names the same ground.
 */
export const terrainBlendWidth = defineParam({ ...R, default: 0.6, id: 'terrain.blendWidth', label: 'Ground: zone transition width' })
/** Loose stones and bare soil in the band where soil gives way to cliff rock. 0 for none. */
export const terrainScree = defineParam({ ...R, default: 0.5, id: 'terrain.scree', label: 'Ground: scree at cliff feet' })
/** Metres the pad's staging apron takes to fade into the ground, with a ragged edge. 0 is the old crisp ring. */
export const terrainPadFeather = defineParam({ ...R, default: 5, max: 10, step: 0.1, id: 'terrain.padFeather', label: 'Ground: pad apron feather (m)' })
/** Trodden dust and grit thinning outward beyond the pad's apron. 0 for none. */
export const terrainPadShoulder = defineParam({ ...R, default: 0.5, id: 'terrain.padShoulder', label: 'Ground: pad dust shoulder' })
const RICH = [terrainDetailNormal, terrainSurfaceResponse, terrainMacroColour, terrainAccent]

const MAX_PADS = 1
const ROAD_TEX_N = 512
const ROAD_TEX_CELL = 0.375
const ROAD_TEX_SPAN = ROAD_TEX_N * ROAD_TEX_CELL // 192 m toroidal window (96 m radius)
const ROAD_FIELD_MAX_DIST = 14.0
const ROAD_ALONG_PERIOD = 16.0

const mod = (a: number, n: number): number => ((a % n) + n) % n

interface RoadSegment {
  ax: number
  az: number
  dx: number
  dz: number
  invLen2: number
  len: number
  along0: number
  phaseScale: number
  tier: number
}

interface RoadSlice {
  cx: number
  cz: number
  hx: number
  hz: number
  segs: RoadSegment[]
}

/**
 * Rolling high-resolution toroidal DataTexture around the camera storing exact sub-metre
 * distance to the nearest road centreline (R), seamless longitudinal phase (G=cos, B=sin),
 * and road tier (A). Eliminates 4 m triangle-grid interpolation artifacts (hollow diamonds)
 * on parallel tracks and supports fine sci-fi road ribbing in any direction.
 */
export class RoadField {
  readonly data = new Uint8Array(ROAD_TEX_N * ROAD_TEX_N * 4)
  readonly texture = new THREE.DataTexture(this.data, ROAD_TEX_N, ROAD_TEX_N, THREE.RGBAFormat, THREE.UnsignedByteType)
  private readonly bestD2 = new Float32Array(ROAD_TEX_N * ROAD_TEX_N)
  private slices: RoadSlice[] = []
  private worldSize = 2048
  private ox = NaN
  private oz = NaN

  constructor() {
    const t = this.texture
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.magFilter = t.minFilter = THREE.LinearFilter
    t.generateMipmaps = false
    this.clearAll()
    t.needsUpdate = true
  }

  private clearAll(): void {
    const maxD2 = ROAD_FIELD_MAX_DIST * ROAD_FIELD_MAX_DIST
    this.bestD2.fill(maxD2)
    const d = this.data
    for (let i = 0; i < ROAD_TEX_N * ROAD_TEX_N; i++) {
      const o = i * 4
      d[o] = 255
      d[o + 1] = 128
      d[o + 2] = 128
      d[o + 3] = 0
    }
  }

  setRoads(roads: readonly Road[], worldSize: number): void {
    this.worldSize = Math.max(256, worldSize)
    const slices: RoadSlice[] = []
    for (const road of roads) {
      const pts = road.points
      const segCount = road.closed ? pts.length : pts.length - 1
      if (segCount <= 0) continue

      const cumLen = new Float64Array(segCount + 1)
      for (let s = 0; s < segCount; s++) {
        const a = pts[s]
        const b = pts[(s + 1) % pts.length]
        cumLen[s + 1] = cumLen[s] + Math.hypot(b.x - a.x, b.z - a.z)
      }
      const totalLen = cumLen[segCount]
      const closedCycles = Math.max(1, Math.round(totalLen / ROAD_ALONG_PERIOD))
      const phaseScale = road.closed && totalLen > 1
        ? (Math.PI * 2 * closedCycles) / totalLen
        : (Math.PI * 2) / ROAD_ALONG_PERIOD
      const tier = road.kind === 'hill' ? 180 : 255

      for (let start = 0; start < segCount; start += 16) {
        const end = Math.min(segCount, start + 16)
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
        const segs: RoadSegment[] = []
        for (let s = start; s < end; s++) {
          const a = pts[s]
          const b = pts[(s + 1) % pts.length]
          const dx = b.x - a.x
          const dz = b.z - a.z
          const len2 = dx * dx + dz * dz
          if (len2 < 1e-6) continue
          const len = Math.sqrt(len2)
          if (a.x < minX) minX = a.x
          if (a.x > maxX) maxX = a.x
          if (b.x < minX) minX = b.x
          if (b.x > maxX) maxX = b.x
          if (a.z < minZ) minZ = a.z
          if (a.z > maxZ) maxZ = a.z
          if (b.z < minZ) minZ = b.z
          if (b.z > maxZ) maxZ = b.z
          segs.push({ ax: a.x, az: a.z, dx, dz, invLen2: 1 / len2, len, along0: cumLen[s], phaseScale, tier })
        }
        if (segs.length > 0) {
          slices.push({
            cx: (minX + maxX) * 0.5,
            cz: (minZ + maxZ) * 0.5,
            hx: (maxX - minX) * 0.5,
            hz: (maxZ - minZ) * 0.5,
            segs,
          })
        }
      }
    }
    this.slices = slices
    this.ox = NaN
    this.oz = NaN
  }

  /** Sample the rasterized distance stored at world `(x, z)` inside the current window. For tests. */
  distAt(x: number, z: number): number {
    const ix = mod(Math.floor(x / ROAD_TEX_CELL), ROAD_TEX_N)
    const iz = mod(Math.floor(z / ROAD_TEX_CELL), ROAD_TEX_N)
    return (this.data[(iz * ROAD_TEX_N + ix) * 4] / 255) * ROAD_FIELD_MAX_DIST
  }

  update(camX: number, camZ: number): void {
    const nx = Math.floor(camX / ROAD_TEX_CELL) - ROAD_TEX_N / 2
    const nz = Math.floor(camZ / ROAD_TEX_CELL) - ROAD_TEX_N / 2
    if (nx === this.ox && nz === this.oz) return
    const dx = nx - this.ox
    const dz = nz - this.oz
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.abs(dx) >= ROAD_TEX_N || Math.abs(dz) >= ROAD_TEX_N) {
      this.stampRect(nx, nz, nx + ROAD_TEX_N - 1, nz + ROAD_TEX_N - 1)
    } else {
      if (dx > 0) this.stampRect(this.ox + ROAD_TEX_N, nz, nx + ROAD_TEX_N - 1, nz + ROAD_TEX_N - 1)
      else if (dx < 0) this.stampRect(nx, nz, this.ox - 1, nz + ROAD_TEX_N - 1)
      const rx0 = Math.max(nx, this.ox)
      const rx1 = Math.min(nx + ROAD_TEX_N - 1, this.ox + ROAD_TEX_N - 1)
      if (rx0 <= rx1) {
        if (dz > 0) this.stampRect(rx0, this.oz + ROAD_TEX_N, rx1, nz + ROAD_TEX_N - 1)
        else if (dz < 0) this.stampRect(rx0, nz, rx1, this.oz - 1)
      }
    }
    this.ox = nx
    this.oz = nz
    this.texture.needsUpdate = true
  }

  private stampRect(ix0: number, iz0: number, ix1: number, iz1: number): void {
    const maxD2 = ROAD_FIELD_MAX_DIST * ROAD_FIELD_MAX_DIST
    const d = this.data
    const best = this.bestD2
    for (let iz = iz0; iz <= iz1; iz++) {
      const row = mod(iz, ROAD_TEX_N) * ROAD_TEX_N
      for (let ix = ix0; ix <= ix1; ix++) {
        const slot = row + mod(ix, ROAD_TEX_N)
        best[slot] = maxD2
        const o = slot * 4
        d[o] = 255
        d[o + 1] = 128
        d[o + 2] = 128
        d[o + 3] = 0
      }
    }
    if (!this.slices.length) return

    const wx0 = ix0 * ROAD_TEX_CELL
    const wx1 = (ix1 + 1) * ROAD_TEX_CELL
    const wz0 = iz0 * ROAD_TEX_CELL
    const wz1 = (iz1 + 1) * ROAD_TEX_CELL
    const wcx = (wx0 + wx1) * 0.5
    const wcz = (wz0 + wz1) * 0.5
    const whx = (wx1 - wx0) * 0.5
    const whz = (wz1 - wz0) * 0.5
    const size = this.worldSize

    for (const slice of this.slices) {
      const shiftX = size * Math.round((wcx - slice.cx) / size)
      const shiftZ = size * Math.round((wcz - slice.cz) / size)
      if (Math.abs(slice.cx + shiftX - wcx) > whx + slice.hx + ROAD_FIELD_MAX_DIST) continue
      if (Math.abs(slice.cz + shiftZ - wcz) > whz + slice.hz + ROAD_FIELD_MAX_DIST) continue

      for (const seg of slice.segs) {
        const ax = seg.ax + shiftX
        const az = seg.az + shiftZ
        const bx = ax + seg.dx
        const bz = az + seg.dz
        const sMinX = (ax < bx ? ax : bx) - ROAD_FIELD_MAX_DIST
        const sMaxX = (ax > bx ? ax : bx) + ROAD_FIELD_MAX_DIST
        const sMinZ = (az < bz ? az : bz) - ROAD_FIELD_MAX_DIST
        const sMaxZ = (az > bz ? az : bz) + ROAD_FIELD_MAX_DIST
        const tx0 = Math.max(ix0, Math.floor(sMinX / ROAD_TEX_CELL))
        const tx1 = Math.min(ix1, Math.floor(sMaxX / ROAD_TEX_CELL))
        const tz0 = Math.max(iz0, Math.floor(sMinZ / ROAD_TEX_CELL))
        const tz1 = Math.min(iz1, Math.floor(sMaxZ / ROAD_TEX_CELL))
        if (tx0 > tx1 || tz0 > tz1) continue

        for (let iz = tz0; iz <= tz1; iz++) {
          const pz = (iz + 0.5) * ROAD_TEX_CELL
          const row = mod(iz, ROAD_TEX_N) * ROAD_TEX_N
          for (let ix = tx0; ix <= tx1; ix++) {
            const px = (ix + 0.5) * ROAD_TEX_CELL
            let t = ((px - ax) * seg.dx + (pz - az) * seg.dz) * seg.invLen2
            if (t < 0) t = 0
            else if (t > 1) t = 1
            const rx = ax + seg.dx * t - px
            const rz = az + seg.dz * t - pz
            const d2 = rx * rx + rz * rz
            const slot = row + mod(ix, ROAD_TEX_N)
            if (d2 >= best[slot]) continue
            best[slot] = d2
            const dist = Math.sqrt(d2)
            const theta = (seg.along0 + t * seg.len) * seg.phaseScale
            const o = slot * 4
            d[o] = Math.round((dist / ROAD_FIELD_MAX_DIST) * 255)
            d[o + 1] = Math.round(128 + 127 * Math.cos(theta))
            d[o + 2] = Math.round(128 + 127 * Math.sin(theta))
            d[o + 3] = seg.tier
          }
        }
      }
    }
  }

  dispose(): void {
    this.texture.dispose()
  }
}

export interface TerrainMaterial {
  material: THREE.MeshStandardNodeMaterial
  setSummit(height: number): void
  setSea(level: number): void
  setSun(dir: THREE.Vector3, daylight: number): void
  setLook(look: number, lavaSea: boolean, lavaLake: boolean, snowHeight: number): void
  setLake(x: number, z: number, radius: number, surface: number): void
  /** Register road splines and spawn/materialization pad centres for crisp close-up road/pad rendering. */
  setRoads(roads: readonly Road[], worldSize: number, spawns?: readonly { x: number; z: number }[]): void
  /** Update the rolling high-resolution RoadField around the active camera position. */
  updateRoadCamera(camX: number, camZ: number): void
  groundColour(at: GroundNode, normalY: GroundNode, rockMask: GroundNode, rockOnly?: boolean): GroundNode
  setCoverShade(fn: ((at: GroundNode, col: GroundNode) => GroundNode) | null): void
  setDetail(share: number): void
  drawCoveredMinimal(draw: () => void): void
  dispose(): void
}

export function groundTier(share: number): 0 | 1 | 2 {
  return share >= 0.9 ? 2 : share >= 0.6 ? 1 : 0
}

/** A TSL node. Left loose because TSL's own node types do not compose across calls. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type GroundNode = any

export function createTerrainMaterial(): TerrainMaterial {
  const summit = uniform(200)
  const sea = uniform(0)
  const lake = uniform(new THREE.Vector4(0, 0, 0, -1000))
  const p = positionWorld
  const volcanic = attribute<'float'>('volcanic', 'float')

  const roadField = new RoadField()
  const roadTexActive = uniform(0)
  const uWorldSize = uniform(2048)
  const uPadCount = uniform(0)
  const padUniforms = Array.from({ length: MAX_PADS }, () => uniform(new THREE.Vector2(1e6, 1e6)))

  const camDist = p.sub(cameraPosition).length()
  // ~1.5 m micro-grain falls below a pixel past ~150 m; fade out and skip 3D Simplex noise past 220 m.
  const fineFade = smoothstep(220, 140, camDist)
  const fine = Fn(() => {
    const out = float(0).toVar()
    const w = fineFade.toVar()
    If(w.greaterThan(0.001), () => {
      out.assign(mx_noise_float(p.mul(0.7)).mul(w))
    })
    return out
  })()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const slowNoise = (at: any) => vec4(
    mx_noise_float(at.mul(0.0025)), mx_noise_float(at.mul(0.0019).add(31)),
    mx_noise_float(at.mul(0.0041).add(77)), mx_noise_float(at.mul(0.006).add(3)),
  )
  const terrainSlow = slowNoise(p).toVarying()
  // Pack 83 m macro noise (0.012) and 250 m vein mask (0.004) in one vertex varying so
  // 100% of terrain fragments skip a full 3D Simplex noise evaluation.
  const terrainMidSlow = vec2(mx_noise_float(p.mul(0.012)), mx_noise_float(p.mul(0.004).add(17))).toVarying()

  const U = (hex: number) => uniform(new THREE.Color(hex))
  const pal = {
    groundDark: U(0), groundLight: U(0), rockDark: U(0), rockLight: U(0),
    darkRockA: U(0), darkRockB: U(0), shore: U(0), roadDark: U(0), roadLight: U(0), roadLine: U(0),
  }
  const glow = uniform(1)
  const snowLine = uniform(1e6)
  const alpine = uniform(0)
  const snowColour = U(0xeef2f6)
  const sunDir = uniform(new THREE.Vector3(0.4, 0.5, 0.7))
  const sunDaylight = uniform(1)
  const gloss = uniform(0)
  const seam = U(0)
  // Per-biome sci-fi road & pad tuning:
  // x: slate cool tint blend (Alpine engineered basalt-slate composite)
  // y: composite rib/joint detail weight
  // z: road/pad roughness offset
  // w: cleat/tread depth on tracks
  const roadProfile = uniform(new THREE.Vector4(0, 0.5, 0, 0.5))

  let tier: 0 | 1 | 2 = 2
  const near = () => (tier >= 2 ? 1 : 0)
  const colour = () => (tier >= 1 ? 1 : 0)
  const effective = () => [
    terrainDetailNormal.value * near(), terrainSurfaceResponse.value * near(),
    terrainMacroColour.value * colour(), terrainAccent.value * colour(),
  ]
  let rich = effective().some((v) => v > 0)
  const uDetail = uniform(terrainDetailNormal.value)
  const uResponse = uniform(terrainSurfaceResponse.value)
  const uMacro = uniform(terrainMacroColour.value)
  const uAccent = uniform(terrainAccent.value)
  const uRelief = uniform(terrainRelief.value)
  const uCliffRelief = uniform(terrainCliffRelief.value)
  // Blend widths are uniforms: moving a slider never compiles a shader.
  const uBlend = uniform(terrainBlendWidth.value)
  const uScree = uniform(terrainScree.value)
  const uPadFeather = uniform(terrainPadFeather.value)
  // x: shoulder strength (none while the feather is 0), y: how much of the crisp rim collar is left.
  const uPadEdge = uniform(new THREE.Vector2(0, 1))
  const applyPadEdge = () => {
    const f = terrainPadFeather.value
    uPadFeather.value = f
    uPadEdge.value.set(terrainPadShoulder.value * Math.min(1, f), 1 - Math.min(1, f / 3))
  }
  applyPadEdge()
  const accent = U(0)
  const accentMode = uniform(new THREE.Vector3(0, 0, 0))

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ground = (at: any, normalY: any, rockMask: any, rockOnly = false) => {
    const slow = at === p ? terrainSlow : slowNoise(at)
    const huge = slow.x
    const big = at === p ? terrainMidSlow.x : mx_noise_float(at.mul(0.012))
    const mid = mx_noise_float(at.mul(0.09))
    const slope = float(1).sub(normalY)
    // ~1.5 m grain; the terrain's own pixels already have it.
    const grit = at === p ? fine : mx_noise_float(at.mul(0.7))
    let col = mix(pal.groundDark, pal.groundLight, smoothstep(-1.1, 1.1, huge.mul(0.9).add(big.mul(0.45)).add(mid.mul(0.25))))

    const strata = sin(at.y.mul(0.3).add(big.mul(7)).add(mid.mul(2.5))).mul(0.5).add(0.5)
    const rock = mix(pal.rockDark, pal.rockLight, strata.mul(0.22).add(mid.mul(0.45)).add(0.35))
    // Soil to cliff rock: the slope band widens about its old midpoint (0.27) and its edge wanders
    // with four octaves, so rock comes in as tongues and patches, not a contour line. The extra
    // wander needs some slope, so level ground never grows rock.
    const wander = huge.mul(0.05).add(big.mul(0.07)).add(grit.mul(0.035)).mul(uBlend).mul(smoothstep(0.02, 0.12, slope))
    const cliff = rockOnly ? float(1) : smoothstep(
      float(0.16).sub(uBlend.mul(0.08)), float(0.38).add(uBlend.mul(0.08)),
      slope.add(mid.mul(uBlend.mul(0.07).add(0.05))).add(wander),
    )
    const soil = col
    col = mix(col, rock, cliff)
    if (!rockOnly) {
      // Scree and talus where the two meet: pale broken stone lying on darker bare soil.
      // A soft mottle: a hard threshold here reads as camouflage spots from above.
      const stones = smoothstep(-0.6, 0.7, grit.add(mid.mul(0.6)))
      const talus = mix(soil.mul(0.88), rock.mul(1.1), stones)
      col = mix(col, talus, cliff.mul(float(1).sub(cliff)).mul(4).mul(uScree).mul(0.7))
    }

    const basalt = mix(pal.darkRockA, pal.darkRockB, smoothstep(-0.8, 0.8, big.mul(0.7).add(mid.mul(0.3))))
    // The basalt mask is one value per 4 m vertex: break its border up where it is neither 0 nor 1.
    const basaltEdge = rockMask.add(big.mul(0.4).add(mid.mul(0.3)).mul(uBlend).mul(rockMask.mul(float(1).sub(rockMask)).mul(4)))
    const basaltAmount = basaltEdge.mul(float(0.5).add(smoothstep(0.03, 0.2, slope).mul(0.4)))
    col = mix(col, basalt, basaltAmount.clamp(0, 1))

    // Shore to inland ground: a taller band whose top edge drifts by metres, so the beach ends in
    // tongues and patches of strand, not along one height.
    const strand = at.y.sub(sea).add(big.mul(3.5).add(mid.mul(1.6)).add(grit.mul(0.5)).mul(uBlend))
    const shoreAmt = rockOnly
      ? smoothstep(5, 0, at.y.sub(sea)).mul(0.4)
      : smoothstep(float(8).add(uBlend.mul(5)), float(2).sub(uBlend), strand).mul(0.9)
    col = mix(col, pal.shore, shoreAmt)

    if (rich) {
      const m1 = slow.y
      const m2 = slow.z
      const warm = m2.mul(0.07).mul(uMacro)
      col = col.mul(m1.mul(0.1).mul(uMacro).add(1)).mul(vec3(float(1).add(warm), 1, float(1).sub(warm)))
      const where = smoothstep(0.0, 0.45, slow.w)
      const streak = Fn(() => {
        const s = float(0).toVar()
        const c = cliff.toVar()
        const w = where.toVar()
        If(c.greaterThan(0.01).and(w.greaterThan(0.01)).and(accentMode.x.greaterThan(0.01)).and(accentMode.y.lessThan(0.99)), () => {
          s.assign(smoothstep(0.2, 0.65, mx_noise_float(vec3(at.x.mul(0.11), at.y.mul(0.015), at.z.mul(0.11)).add(9))).mul(c))
        })
        return s
      })()
      const up = at.y.sub(sea)
      const margin = smoothstep(1.5, 4, up).mul(smoothstep(16, 7, up)).mul(float(1).sub(cliff)).mul(smoothstep(-0.3, 0.3, mid))
      col = mix(col, accent, mix(streak, margin, accentMode.y).mul(where).mul(accentMode.x).mul(uAccent).mul(0.6))
    }

    const zone = smoothstep(snowLine.mul(0.45), snowLine.mul(0.9), at.y.add(big.mul(18)).add(huge.mul(30).add(mid.mul(5)).mul(uBlend)))
    const tundra = mix(color(0x8a8452), color(0x6f6a5c), smoothstep(-0.4, 0.6, mid))
    col = mix(col, tundra, zone.mul(float(1).sub(cliff)).mul(alpine))

    const snow = smoothstep(
      snowLine.sub(uBlend.mul(14)), snowLine.add(45).add(uBlend.mul(14)),
      at.y.add(big.mul(22)).add(mid.mul(6)).add(huge.mul(16).add(grit.mul(3)).mul(uBlend)),
    )
      .mul(smoothstep(0.5, 0.22, slope))
    col = col.mul(float(1).sub(glow.mul(rockMask).mul(0.28)))
    col = mix(col, snowColour, snow)
    return { col, cliff, mid, big, zone, snow, rockAmount: basaltAmount.clamp(0, 1) }
  }

  let base = ground(p, normalGeometry.y, volcanic)
  const { cliff, mid, big, zone, snow: snowAmount, rockAmount } = base
  const aboveSea = p.y.sub(sea)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let coverShade: ((at: any, col: any) => any) | null = null

  const roadDistVtx = attribute<'float'>('road', 'float')
  const edge = ROAD_WIDTH / 2
  const roadFade = smoothstep(500, 280, camDist)
  const track = uniform(0)
  const wear = uniform(1)

  // High-resolution sub-metre RoadField lookup near camera, blending seamlessly into coarse vertex distance past 66..84 m.
  const roadSample = Fn(() => {
    // Past the road texture the direction is a fixed one, never (0.5, 0.5): that decodes to a zero
    // vector, atan(0, 0) is undefined, and on Apple GPUs it is NaN, which blackened all terrain
    // beyond 88 m. The direction's weight (alongValid) is 0 out there, so its value is never seen.
    const out = vec4(roadDistVtx.div(ROAD_FIELD_MAX_DIST).min(1), 1.0, 0.5, 0).toVar()
    const dCam = camDist.toVar()
    const pxz = vec2(p.x, p.z).toVar()
    If(dCam.lessThan(88).and(roadTexActive.greaterThan(0.5)), () => {
      out.assign(texture(roadField.texture, pxz.div(ROAD_TEX_SPAN)).level(float(0)))
    })
    return out
  })()
  const texBlend = smoothstep(84, 66, camDist).mul(roadTexActive)
  const roadDist = mix(roadDistVtx, roadSample.r.mul(ROAD_FIELD_MAX_DIST), texBlend)

  // Analytic wrapped distance to the nearest spawn / materialization pad for circular staging surfaces (#169).
  // All pad terms multiply by roadFade (0 past 500 m), so distant terrain skips the MAX_PADS loop + sqrt.
  const padDist = Fn(() => {
    const out = float(1000).toVar()
    const dCam = camDist.toVar()
    If(dCam.lessThan(505).and(uPadCount.greaterThan(0.5)), () => {
      const p2 = vec2(p.x, p.z)
      const best2 = float(1e9).toVar()
      for (let k = 0; k < MAX_PADS; k++) {
        const d = p2.sub(padUniforms[k])
        const wd = d.sub(uWorldSize.mul(floor(d.div(uWorldSize).add(0.5))))
        const d2 = wd.dot(wd)
        const activeD2 = mix(float(1e9), d2, step(float(k + 0.5), uPadCount))
        best2.assign(min(best2, activeD2))
      }
      out.assign(best2.sqrt())
    })
    return out
  })()

  // Circular staging apron around every materialization pad (explicitly NOT a road loop).
  // Its edge feathers over `terrain.padFeather` metres and wanders by a share of that (#254), so the
  // apron thins into the ground instead of ending on a ring. Road edges are not touched.
  const padRagged = padDist.add(big.mul(0.5).add(mid.mul(0.35)).add(fine.mul(0.12)).mul(uPadFeather))
  const padMade = smoothstep(
    uPadFeather.mul(0.55).add(PAD_SURFACE_RADIUS + 0.35), uPadFeather.mul(-0.45).add(PAD_SURFACE_RADIUS - 0.35), padRagged)
  const padWorn = smoothstep(
    uPadFeather.mul(0.7).add(PAD_SURFACE_RADIUS + 0.65), uPadFeather.mul(-0.5).add(PAD_SURFACE_RADIUS - 1.4),
    padRagged.add(mid.mul(0.35)).add(fine.mul(0.25)))
  const padMask = mix(padMade, padWorn, track).mul(roadFade)
  // Trodden dust and grit beyond the apron, patchy, gone a feather and a half past its edge.
  const padShoulder = smoothstep(uPadFeather.mul(1.5).add(PAD_SURFACE_RADIUS + 1), PAD_SURFACE_RADIUS - 2, padRagged)
    .mul(smoothstep(-0.45, 0.35, mid.add(fine.mul(0.5))).mul(0.45).add(0.55))
    .mul(uPadEdge.x).mul(roadFade).mul(0.6)
  // Fade wheel ruts smoothly as roads enter the circular pad apron so no circular rut ring forms.
  const rutPadFade = smoothstep(11.0, 17.5, padDist)

  const made = smoothstep(edge + 0.35, edge - 0.35, roadDist)
  const ragged = roadDist.add(mid.mul(1.2)).add(fine.mul(0.42))
  const worn = smoothstep(4.4, 1.6, ragged)
  const rut = Fn(() => {
    const r = float(0).toVar()
    const d = roadDist.toVar()
    const fade = rutPadFade.toVar()
    If(d.lessThan(3.2).and(fade.greaterThan(0.01)), () => {
      const wobble = mx_noise_float(p.mul(0.21)).mul(0.11)
      r.assign(smoothstep(0.62, 0.12, d.sub(1.3).add(wobble).abs()).mul(fade))
    })
    return r
  })()
  const crown = smoothstep(0.75, 0.2, roadDist)
  const trackAmount = worn.mul(wear).mul(float(1).sub(crown.mul(0.55))).mul(0.82).max(rut.mul(0.95)).mul(smoothstep(5.2, 3.6, ragged))
  const roadPaved = mix(made, trackAmount, track).mul(roadFade)
  const paved = max(roadPaved, padMask)

  // Sci-fi composite road detail signals (strictly zero Mario Kart white stripes).
  const nearRoadFade = smoothstep(64, 16, camDist)
  // Guard alongVec.length(), atan2, sin (8 m joints), and cos (0.5 m ribs) to road pixels within 64 m (~97% of terrain skips all 4).
  const roadWave = Fn(() => {
    const out = vec2(0, 0.5).toVar()
    const dCam = camDist.toVar()
    const dRoad = roadDist.toVar()
    If(dCam.lessThan(66).and(dRoad.lessThan(6.0)).and(roadTexActive.greaterThan(0.5)), () => {
      const alongVec = vec2(roadSample.g, roadSample.b).mul(2).sub(1)
      const alongValid = smoothstep(0.28, 0.75, alongVec.length()).mul(texBlend)
      const theta = atan(alongVec.y, alongVec.x)
      const joint = float(1).sub(smoothstep(0.02, 0.095, sin(theta).abs())).mul(alongValid).mul(nearRoadFade)
      const rib = cos(theta.mul(32)).mul(0.5).add(0.5)
      out.assign(vec2(joint, rib))
    })
    return out
  })()
  const slabJoint = roadWave.x
  // Twin recessed composite guide tracks at +/-1.65 m with 0.5 m transverse anti-slip rib texture.
  const guideChannel = smoothstep(0.65, 0.16, roadDist.sub(1.65).abs()).mul(nearRoadFade).mul(rutPadFade)
  const ribWave = roadWave.y
  const shoulderBevel = smoothstep(4.15, 4.85, roadDist).mul(smoothstep(5.65, 5.05, roadDist)).mul(nearRoadFade)
  // Subtle circular pad apron rim and architectural expansion ring (not a road loop).
  const padCollar = smoothstep(PAD_SURFACE_RADIUS - 1.3, PAD_SURFACE_RADIUS - 0.5, padDist)
    .mul(smoothstep(PAD_SURFACE_RADIUS + 0.4, PAD_SURFACE_RADIUS - 0.2, padDist)).mul(nearRoadFade).mul(uPadEdge.y)
  const padSeam = float(1).sub(smoothstep(0.025, 0.095, padDist.sub(10.8).abs())).mul(nearRoadFade)

  // Share one world-space pixel footprint between surface sparkle, normal-map resolution gating and
  // the road looks' pattern filtering (1 sqrt instead of 3).
  const pDx = p.dFdx(), pDy = p.dFdy()
  const worldFootprint = max(pDx.dot(pDx), pDy.dot(pDy)).sqrt()

  // ---- Alpine road looks (#319, `terrain.alpineRoadLook`) ----------------------------------------
  // Three ways to draw Alpine's made road, picked by one uniform so that switching builds nothing:
  // 1 a fitted granite and slate causeway, 2 hexagonal basalt decking with a mineral kerb, 3 a
  // crushed-granite pass with bedrock showing through. Every term sits behind `uLookOn` and the
  // road's reach, so ground away from a road pays one comparison, and with the look at 0 the road
  // is the slate composite exactly as before.
  //
  // What can be seen from where decides how each is built. The road's direction comes from the
  // RoadField texture, which ends 88 m from the camera, and past it the distance to the road is one
  // value per 4 m vertex: true at the road's edge, wrong within a few metres of its centreline. So
  // whatever must read from a hillside or a jet (stones, panels, bedrock, kerbs, verges, drifted
  // snow) is laid out in world space or keyed to the edge, and only what is seen from the driving
  // seat (kerb joints, wheel troughs, ruts, markers) uses the direction or the centreline.
  const uLook = uniform(0)
  const uLookOn = uniform(0)
  const uLegacyDetail = uniform(1)
  const uLookSmooth = uniform(1)
  /** The composite road's share: all of it with no look, only the pad apron under one. */
  const legacyPaved = mix(paved, padMask, uLookOn)
  const LOOK_REACH = edge + 4
  const FLAG = 1.45 // m, causeway flagstone spacing
  const COBBLE = 0.32 // m, the pass's loose stone spacing
  const HEX = 2.8 // m, decking panel across flats
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hash2 = (g: any) => sin(vec2(g.dot(vec2(127.1, 311.7)), g.dot(vec2(269.5, 183.3)))).mul(43758.5453).fract()
  /** 1 while a pattern of this size (m) covers a few pixels, 0 once it is under about one. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const seen = (foot: any, size: number) => float(1).sub(smoothstep(size * 0.22, size * 0.6, foot))

  /**
   * Jittered cells of `size` metres at `at`. x: distance to the nearest point, y: distance from the
   * border with the next nearest (both in metres), z: the cell's own random number. Call inside Fn.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cells = (at: any, size: number) => {
    const cellAt = at.div(size)
    const cell = floor(cellAt)
    const fr = cellAt.sub(cell)
    const f1 = float(9).toVar()
    const f2 = float(9).toVar()
    const id = float(0).toVar()
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const h = hash2(cell.add(vec2(i, j))).toVar()
      const r = vec2(i, j).add(h.mul(0.76).add(0.12)).sub(fr)
      const d2 = r.dot(r).toVar()
      f2.assign(min(f2, max(f1, d2)))
      id.assign(select(d2.lessThan(f1), h.x, id))
      f1.assign(min(f1, d2))
    }
    const near = f1.sqrt()
    return vec3(near.mul(size), f2.sqrt().sub(near).mul(size), id)
  }

  /** x: angle along the road (16 m a turn), y: its weight. Within 64 m of the camera only. */
  const roadAlong = Fn(() => {
    const out = vec2(0, 0).toVar()
    const dCam = camDist.toVar()
    const dRoad = roadDist.toVar()
    const sample = roadSample.toVar()
    const blend = texBlend.toVar()
    If(uLookOn.greaterThan(0.5).and(dCam.lessThan(66)).and(dRoad.lessThan(LOOK_REACH)).and(roadTexActive.greaterThan(0.5)), () => {
      const alongVec = vec2(sample.g, sample.b).mul(2).sub(1)
      out.assign(vec2(atan(alongVec.y, alongVec.x), smoothstep(0.28, 0.75, alongVec.length()).mul(blend).mul(smoothstep(64, 44, dCam))))
    })
    return out
  })()

  /**
   * The pattern. x: tone (which stone, panel or bedrock), y: joint, crack or recess, z: how much
   * of the pixel is road surface, w: the kerb (1, 2) or the wheel ruts (3).
   */
  const lookPat = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const d = roadDist.toVar()
    const dCam = camDist.toVar()
    const foot = worldFootprint.toVar()
    const q = vec2(p.x, p.z).toVar()
    const m = mid.toVar()
    const f = fine.toVar()
    const bg = big.toVar()
    const along = roadAlong.toVar()
    const nearTex = texBlend.toVar()
    const rutFade = rutPadFade.toVar()
    const keep = roadFade.mul(float(1).sub(padMask)).toVar()
    If(uLookOn.greaterThan(0.5).and(d.lessThan(LOOK_REACH)).and(dCam.lessThan(505)), () => {
      If(uLook.lessThan(1.5), () => {
        // 1 Causeway: irregular fitted flagstones, nearest and second-nearest of 9 jittered points.
        const flag = cells(q, FLAG).toVar()
        const gap = flag.y
        const id = flag.z
        const jointW = max(float(0.06), foot.mul(0.9))
        const stones = seen(foot, FLAG)
        // 1 in the joint itself, falling through 0.35 across each stone's worn shoulder.
        const joint = max(
          float(1).sub(smoothstep(jointW.mul(0.35), jointW.mul(1.5), gap)),
          float(1).sub(smoothstep(0.0, 0.34, gap)).mul(0.35),
        ).mul(stones)
        // A course of kerb stones along each edge, a metre long, with one seam inside it.
        const kerb = smoothstep(edge - 1.12, edge - 1.0, d).mul(smoothstep(edge + 0.12, edge - 0.04, d))
        const kerbJoint = float(1).sub(smoothstep(0.03, 0.14, sin(along.x.mul(8)).abs())).mul(along.y)
        const kerbSeam = float(1).sub(smoothstep(0.02, 0.07, d.sub(edge - 1.06).abs())).mul(seen(foot, 0.5))
        out.assign(vec4(
          mix(float(0.38), id, stones),
          max(mix(joint, kerbJoint, kerb), kerbSeam),
          smoothstep(edge + 0.14, edge - 0.14, d),
          kerb,
        ))
      }).ElseIf(uLook.lessThan(2.5), () => {
        // 2 Decking: hexagonal basalt panels, a brushed mineral kerb, wheel troughs near the camera.
        const s = vec2(1, 1.7320508)
        const h = q.div(HEX)
        const a = wrap(h, s).sub(s.mul(0.5))
        const b = wrap(h.sub(s.mul(0.5)), s).sub(s.mul(0.5))
        const g = select(a.dot(a).lessThan(b.dot(b)), a, b).toVar()
        const tone = hash2(floor(h.sub(g).mul(2).add(0.5))).x
        const gAbs: GroundNode = g.abs()
        const gap = float(0.5).sub(max(gAbs.x, gAbs.dot(s.mul(0.5)))).mul(HEX)
        const jointW = max(float(0.07), foot.mul(0.85))
        const panels = seen(foot, HEX)
        const joint = float(1).sub(smoothstep(jointW.mul(0.4), jointW.mul(1.4), gap)).mul(panels)
        const kerb = smoothstep(edge - 1.0, edge - 0.9, d).mul(smoothstep(edge - 0.2, edge - 0.3, d))
        const kerbSeam = float(1).sub(smoothstep(0.015, 0.05, d.sub(edge - 0.95).abs())).mul(seen(foot, 0.4))
        out.assign(vec4(
          mix(float(0.45), tone, panels),
          max(joint.mul(float(1).sub(kerb)), kerbSeam),
          smoothstep(edge + 0.1, edge - 0.1, d),
          kerb,
        ))
      }).Else(() => {
        // 3 Pass: compacted gravel with a ragged edge, worn through to pale bedrock in places, and
        // loose stones: a few bedded in the road, many thrown to its shoulders.
        const slabNoise = mx_noise_float(vec3(q.x.mul(0.11), q.y.mul(0.11), 55.5))
        const slab = smoothstep(0.05, 0.5, slabNoise.add(bg.mul(0.3)).add(m.mul(0.2)))
        const shoulder = smoothstep(edge - 3.2, edge - 0.6, d.add(m)).mul(smoothstep(edge + 3.6, edge + 1.0, d.add(m.mul(0.8))))
        const cob = cells(q, COBBLE).toVar()
        // Which cells hold a stone, and how big: more and bigger on the shoulders.
        const holds = step(mix(float(0.93), float(0.52), shoulder), cob.z)
        // Broken stone is angular: the cell itself, set back from its borders by a varying margin.
        const margin = cob.z.mul(7.3).fract().mul(0.07).add(0.035)
        const edgeW = max(float(0.015), foot.mul(0.7))
        const stone = smoothstep(margin, margin.add(edgeW), cob.y).mul(holds).mul(seen(foot, COBBLE * 0.7))
        const ruts = smoothstep(0.7, 0.25, d.sub(1.55).add(m.mul(0.12)).abs()).mul(nearTex).mul(rutFade)
        out.assign(vec4(
          slab,
          stone.mul(cob.z.mul(3.7).fract().mul(0.5).add(0.5)),
          smoothstep(edge + 0.7, edge - 2.1, d.add(m.mul(1.9)).add(f.mul(0.55))),
          ruts.mul(float(1).sub(slab.mul(0.6))),
        ))
      })
      out.z.mulAssign(keep)
    })
    return out
  })()

  /**
   * x: roughness of the road surface, y: snow lying on it or its verge, z: light from the decking's
   * kerb markers, w: the verge beside the road (1, 3) or the decking's wheel troughs (2).
   */
  const lookAux = Fn(() => {
    const out = vec4(0.8, 0, 0, 0).toVar()
    const d = roadDist.toVar()
    const dCam = camDist.toVar()
    const pat = lookPat.toVar()
    const m = mid.toVar()
    const f = fine.toVar()
    const bg = big.toVar()
    const sn = snowAmount.toVar()
    const along = roadAlong.toVar()
    const nearTex = texBlend.toVar()
    const rutFade = rutPadFade.toVar()
    const foot = worldFootprint.toVar()
    const keep = roadFade.mul(float(1).sub(padMask)).toVar()
    If(uLookOn.greaterThan(0.5).and(d.lessThan(LOOK_REACH)).and(dCam.lessThan(505)), () => {
      // Stone holds damp in patches a few tens of metres across: that is what catches the sun.
      const damp = smoothstep(-0.1, 0.5, bg.add(m.mul(0.35)))
      If(uLook.lessThan(1.5), () => {
        const slate = step(0.74, pat.x)
        const stone = mix(float(0.86), float(0.9), slate).sub(damp.mul(0.08))
        const rough = mix(mix(stone, float(0.78), pat.w), float(0.96), smoothstep(0.4, 0.8, pat.y))
        // Snow drifts in from the shoulders, lies in the joints and dusts the crown.
        const drift = smoothstep(edge - 2.6, edge + 0.2, d.add(m.mul(1.5)).add(f.mul(0.4)))
        const snow = sn.mul(max(drift, max(smoothstep(0.5, 0.9, pat.y).mul(0.8), smoothstep(0.05, 0.6, m).mul(0.42))))
        const verge = smoothstep(edge + 2.6, edge + 0.1, d.add(m.mul(0.9)).add(f.mul(0.3))).mul(float(1).sub(pat.z))
        out.assign(vec4(rough, smoothstep(0.3, 0.7, snow), 0, verge))
      }).ElseIf(uLook.lessThan(2.5), () => {
        const trough = smoothstep(0.66, 0.34, d.sub(1.65).abs()).mul(nearTex).mul(rutFade)
        const polished = smoothstep(0.7, 0.86, pat.x)
        const panel = mix(float(0.62), float(0.3), polished).sub(damp.mul(0.12))
        const rough = mix(mix(mix(panel, float(0.72), trough), float(0.28), pat.w), float(0.9), pat.y)
        // The deck sheds its snow, joints included (white joints read as painted lines): it banks
        // against the kerb only.
        const drift = smoothstep(edge - 1.5, edge + 0.2, d.add(m.mul(0.9)))
        const snow = smoothstep(0.3, 0.7, sn.mul(drift))
        // A flush lozenge in the kerb every 8 m.
        const marker = float(1).sub(smoothstep(0.035, 0.06, sin(along.x).abs())).mul(along.y)
          .mul(smoothstep(0.1, 0.06, d.sub(edge - 0.6).abs())).mul(seen(foot, 0.3))
        out.assign(vec4(rough, snow, marker.mul(float(1).sub(snow)), trough))
      }).Else(() => {
        const rough = mix(mix(mix(float(0.94), float(0.84), pat.w), float(0.66).sub(damp.mul(0.14)), pat.x), float(0.72), step(0.01, pat.y))
        // Snow lies on the crown and shoulders; wheels keep the ruts clear and wind the bedrock.
        const lie = smoothstep(-0.25, 0.45, m.add(f.mul(0.4))).mul(0.5).add(0.3).sub(pat.x.mul(0.2))
        const shoulder = smoothstep(edge - 2.6, edge + 0.6, d.add(m))
        const snow = smoothstep(0.3, 0.7, sn.mul(max(lie, shoulder)).mul(float(1).sub(pat.w.mul(0.9))).mul(float(1).sub(pat.y.mul(0.5))))
        // Bare trodden soil under the loose stone, to both sides.
        const scree = smoothstep(edge - 3.0, edge - 0.8, d.add(m)).mul(smoothstep(edge + 3.4, edge + 0.9, d.add(m.mul(0.8))))
        out.assign(vec4(rough, snow, 0, scree))
      })
      out.y.mulAssign(keep)
      out.z.mulAssign(keep)
      out.w.mulAssign(keep)
    })
    return out
  })()

  /** The ground's colour `c` with the look's road, verge and snow laid over it. Call inside a guard. */
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const lookColour = (c: any, pat: any, aux: any, lk: any, d: any, m: any, f: any, meadowAmt: any, zoneAmt: any, rib: any, foot: any, nearTex: any) => {
    const outCol = vec3(c).toVar()
    const grainTone = smoothstep(-0.5, 0.5, f.mul(0.8).add(m.mul(0.45)))
    // Grain a hand across, only where a pixel can show it.
    const grit = float(0).toVar()
    const gritSeen = seen(foot, 0.3).toVar()
    If(gritSeen.greaterThan(0.01), () => { grit.assign(mx_noise_float(p.mul(5.5)).mul(gritSeen)) })
    const moss = mix(color(0x34401f), color(0x4c552b), smoothstep(-0.3, 0.4, m))
    If(lk.lessThan(1.5), () => {
      const within = pat.x.mul(7.31).fract()
      const warm = pat.x.mul(13.7).fract()
      // Mostly granite in a narrow run of warm greys; about one stone in four a darker slate.
      const granite = mix(mix(color(0x57534c), color(0x7b766c), within), color(0x74695a), warm.mul(0.35))
      const slate = mix(color(0x3d3833), color(0x514a42), within)
      // Lichen and weather: blotches a metre across that ignore the joints, and grain within them.
      const blotch = smoothstep(-0.45, 0.55, m.mul(0.7).add(f.mul(0.9)))
      const stone = mix(granite, slate, step(0.74, pat.x)).mul(blotch.mul(0.42).add(0.76)).mul(grit.mul(0.16).add(1)).toVar()
      // Each stone is worn round at its shoulder: darker toward the joint.
      stone.assign(stone.mul(float(1).sub(pat.y.div(0.35).min(1).mul(0.2))))
      stone.assign(mix(stone, mix(color(0x716d64), color(0x959085), grainTone).mul(grit.mul(0.09).add(1)), pat.w.mul(float(1).sub(pat.y.mul(0.5)))))
      // Moss works in from the verge across the outer stones, in meadow only.
      const creep = meadowAmt.mul(smoothstep(edge - 2.4, edge - 0.2, d.add(m.mul(1.3)))).mul(smoothstep(-0.1, 0.5, f.add(m.mul(0.5)).add(grit.mul(0.5)))).mul(0.55)
      stone.assign(mix(stone, moss, creep))
      const jointCol = mix(color(0x1d1b18), moss.mul(0.75), meadowAmt.mul(0.7))
      stone.assign(mix(stone, jointCol, smoothstep(0.4, 0.8, pat.y).mul(0.9)))
      const gravel = mix(color(0x4a453c), color(0x756f62), grainTone).mul(grit.mul(0.2).add(1))
      const vergeCol = mix(gravel, moss, meadowAmt.mul(smoothstep(-0.25, 0.45, m.add(f.mul(0.3)))))
      outCol.assign(mix(outCol, vergeCol, aux.w.mul(0.8)))
      outCol.assign(mix(outCol, stone, pat.z))
    }).ElseIf(lk.lessThan(2.5), () => {
      const basalt = mix(color(0x191c20), color(0x2b3036), pat.x)
      const panel = mix(basalt, color(0x232b35), smoothstep(0.7, 0.86, pat.x)).mul(grainTone.mul(0.1).add(0.95)).mul(grit.mul(0.07).add(1)).toVar()
      // Wheel troughs: recessed, ribbed across the road.
      panel.assign(panel.mul(mix(float(1), mix(float(0.74), float(0.92), rib), aux.w)))
      panel.assign(panel.mul(float(1).sub(pat.y.mul(0.55))))
      // The kerb is brushed along the road: fine lines that follow its edge.
      const brushed = sin(d.mul(70).add(m.mul(2))).mul(0.5).add(0.5).mul(seen(foot, 0.12))
      const kerbCol = mix(color(0x595d63), color(0x87898b), brushed.mul(0.5).add(0.25))
      panel.assign(mix(panel, kerbCol, pat.w.mul(float(1).sub(pat.y.mul(0.6)))))
      // Markers: dark glass by day, lit by the emissive term after dark.
      panel.assign(mix(panel, mix(color(0x2e2110), color(0x101f2e), zoneAmt), aux.z.mul(0.85)))
      // The deck's outer chamfer seats into the ground with a line of shade.
      outCol.assign(outCol.mul(float(1).sub(smoothstep(edge + 1.0, edge, d).mul(float(1).sub(pat.z)).mul(0.3))))
      outCol.assign(mix(outCol, panel, pat.z))
    }).Else(() => {
      // Crushed granite: two tones of fines with paler pebbles standing out of them.
      const gravel = mix(color(0x564f42), color(0x7c7462), grainTone).mul(grit.mul(0.2).add(1))
        .add(smoothstep(0.25, 0.5, grit).mul(0.035))
      // Where traffic has worn through: paler, smoother bedrock with no hard outline.
      const bedrock = mix(color(0x6d6960), color(0x8d897e), smoothstep(-0.4, 0.4, m)).mul(grit.mul(0.07).add(1))
      const surface = mix(gravel, bedrock, pat.x.mul(0.85)).toVar()
      surface.assign(surface.mul(float(1).sub(pat.w.mul(0.3))))
      // A strip of turf between the ruts, in meadow.
      const crown = smoothstep(0.85, 0.3, d.add(m.mul(0.25))).mul(nearTex).mul(meadowAmt).mul(float(1).sub(pat.x))
        .mul(smoothstep(-0.35, 0.25, m.add(f.mul(0.6)).add(grit.mul(0.6))))
      surface.assign(mix(surface, outCol.mul(0.9), crown.mul(0.75)))
      const soil = mix(outCol, color(0x4b4439), aux.w.mul(0.55).mul(float(1).sub(pat.z)))
      const withRoad = mix(soil, surface, pat.z)
      // Loose stones, each its own shade, lit from above and shaded at the foot.
      const has = step(0.01, pat.y)
      const stoneCol = mix(color(0x4c483f), color(0x77726a), pat.y).mul(grit.mul(0.1).add(1))
      // Too far to count stones: the shoulders keep their paler cast.
      const farCast = aux.w.mul(float(1).sub(seen(foot, COBBLE * 0.7))).mul(0.3)
      outCol.assign(mix(mix(withRoad, color(0x8a857a), farCast), stoneCol, has.mul(smoothstep(0.0, 0.3, pat.y))))
    })
    return mix(outCol, snowColour, aux.y)
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */

  const snowAway = smoothstep(0.35, -0.18, normalGeometry.dot(sunDir))
  const buildColour = () => {
    let col = base.col
    const before = col
    const meadow = float(1).sub(zone).mul(float(1).sub(cliff))
    col = Fn(() => {
      const c = vec3(before).toVar()
      const open = meadow.toVar()
      If(alpine.greaterThan(0.5).and(camDist.lessThan(160)).and(open.greaterThan(0.01)), () => {
        const patch = smoothstep(0.25, 0.6, mx_noise_float(p.mul(0.021).add(40)))
        // Skip petal and bloom 3D Simplex noises on ~75% of Alpine meadow pixels outside wildflower patches.
        If(patch.greaterThan(0.001), () => {
          const petal = smoothstep(0.35, 0.75, mx_noise_float(p.mul(1.9)))
          const bloom = mix(color(0xe8c93a), color(0xb06ad0), smoothstep(-0.2, 0.2, mx_noise_float(p.mul(0.008).add(90))))
          const nearGround = smoothstep(160, 30, camDist)
          c.assign(mix(c, bloom, patch.mul(petal).mul(nearGround).mul(open).mul(0.7)))
        })
      })
      return c
    })()
    if (coverShade) col = coverShade(p, col)
    col = mix(col, col.mul(vec3(0.76, 0.89, 1.16)), snowAmount.mul(float(1).sub(paved)).mul(snowAway).mul(sunDaylight).mul(0.85))

    // Guard road & pad composite shading behind paved/padShoulder > 0.001 so ~92% of off-road
    // terrain pixels skip all 15 mix/smoothstep road evaluations every frame.
    const groundCol = col
    col = Fn(() => {
      const c = vec3(groundCol).toVar()
      const pAmt = legacyPaved.toVar()
      const shAmt = padShoulder.toVar()
      const pat = lookPat.toVar()
      const aux = lookAux.toVar()
      const lookAmt = max(pat.z, max(aux.y, aux.w)).toVar()
      const lk = uLook.toVar()
      const lD = roadDist.toVar()
      const lM = mid.toVar()
      const lF = fine.toVar()
      const lMeadow = meadow.toVar()
      const lZone = zone.toVar()
      const lRib = ribWave.toVar()
      const lFoot = worldFootprint.toVar()
      const lNear = texBlend.toVar()
      If(pAmt.greaterThan(0.001).or(shAmt.greaterThan(0.001)).or(lookAmt.greaterThan(0.001)), () => {
        // Procedural road & pad aggregate base colour: dark slate-basalt composite on Alpine/made roads,
        // biome-matched compacted mineral earth/sand/ash/regolith on track worlds.
        const rawPacked = mix(pal.roadDark, pal.roadLight, smoothstep(-0.6, 0.6, mid.add(fine.mul(0.35))))
        c.assign(mix(c, mix(c.mul(0.8), rawPacked, 0.45), shAmt))
        If(pAmt.greaterThan(0.001), () => {
          const slateComposite = mix(color(0x282d34), color(0x414752), smoothstep(-0.55, 0.55, mid.mul(0.6).add(fine.mul(0.55))))
          const madeSurface = mix(rawPacked, slateComposite, roadProfile.x)
          // Subtle sci-fi infrastructure detail on made roads (zero white edge stripes).
          const ribTint = mix(float(0.84), float(0.95), ribWave)
          let madeDetailed = mix(madeSurface, madeSurface.mul(ribTint), guideChannel.mul(roadProfile.y))
          madeDetailed = madeDetailed.mul(float(1).sub(slabJoint.mul(0.22).mul(roadProfile.y)))
          madeDetailed = madeDetailed.mul(float(1).sub(shoulderBevel.mul(0.18)))
          // Circular pad staging texture on made-road worlds: clean composite apron + subtle collar/seam.
          const madePad = madeSurface
            .mul(float(1).sub(padCollar.mul(0.15)))
            .mul(float(1).sub(padSeam.mul(0.16).mul(roadProfile.y)))
          const madeFinal = mix(madeDetailed, madePad, padMask)

          // Track worlds: compacted ground with crisp parallel wheel ruts + fine tread variation (zero diamonds).
          const compactedTrack = mix(c.mul(0.64), rawPacked, 0.62)
          const cleatShade = mix(float(0.94), float(1.02), ribWave)
          const trackWithRuts = mix(compactedTrack, compactedTrack.mul(0.84).mul(cleatShade), rut.mul(0.75).mul(nearRoadFade))
          // Circular pad staging texture on natural/track worlds: compacted mineral aggregate matching the planet.
          const radialGrade = smoothstep(PAD_SURFACE_RADIUS, 7.0, padDist).mul(0.14).add(0.86)
          const wornPad = mix(c.mul(0.58), rawPacked, 0.78).mul(radialGrade).mul(float(1).sub(padCollar.mul(0.08)))
          const trackFinal = mix(trackWithRuts, wornPad, padMask)

          const roadShade = mix(madeFinal, trackFinal, track)
          c.assign(mix(c, roadShade, pAmt.mul(mix(float(0.94), float(1), track))))
        })
        If(lookAmt.greaterThan(0.001), () => {
          c.assign(lookColour(c, pat, aux, lk, lD, lM, lF, lMeadow, lZone, lRib, lFoot, lNear))
        })
      })
      return c
    })()

    // Fine mineral grit across ground, roads, and pads so close surfaces never look like flat paint.
    return col.mul(fine.mul(0.08).add(0.96))
  }

  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 })
  material.colorNode = buildColour()

  const shoreGlow = Fn(() => {
    const out = float(0).toVar()
    const h = aboveSea.toVar()
    If(glow.greaterThan(0.001).and(h.lessThan(3.0)), () => {
      const cracks = float(0).toVar()
      If(h.lessThan(1.2), () => {
        cracks.assign(smoothstep(0.62, 0.85, mx_noise_float(vec3(p.x.mul(0.55), p.z.mul(0.55), time.mul(0.15))).mul(0.5).add(0.5)))
      })
      const shoreS = smoothstep(3, -1.5, h)
      out.assign(
        shoreS.mul(shoreS).mul(0.55)
          .add(smoothstep(1.2, -0.2, h).mul(cracks).mul(1.4))
          .mul(sin(time.mul(0.9).add(p.x.mul(0.13)).add(p.z.mul(0.11))).mul(0.12).add(0.95)),
      )
    })
    return out
  })()

  // Skip crater lava-lake distance sqrt and facing dot on all water, ice, and dry worlds (glow == 0).
  const lakeGlow = Fn(() => {
    const out = float(0).toVar()
    If(glow.greaterThan(0.001).and(lake.z.greaterThan(0.5)), () => {
      const toLake = vec2(lake.x.sub(p.x), lake.y.sub(p.z))
      const lakeDist = toLake.length()
      const facing = vec2(normalGeometry.x, normalGeometry.z).dot(toLake.div(lakeDist.max(0.001))).max(0)
      const reach = smoothstep(lake.z.mul(2.6), lake.z.mul(0.9), lakeDist)
      const rise = smoothstep(lake.w.add(95), lake.w.add(4), p.y).mul(smoothstep(lake.w.sub(6), lake.w.add(1), p.y))
      out.assign(reach.mul(rise).mul(facing.mul(0.85).add(0.15)).mul(0.55))
    })
    return out
  })()

  const vein = smoothstep(0.014, 0.0, big.add(mid.mul(0.12)).abs())
    .mul(smoothstep(-0.25, 0.35, terrainMidSlow.y))
    .mul(float(1).sub(paved))
  const snowSkyShadow = vec3(0.055, 0.125, 0.25).mul(snowAmount).mul(float(1).sub(paved)).mul(snowAway).mul(sunDaylight).mul(0.45)
  material.emissiveNode = vec3(1.0, 0.2, 0.02).mul(shoreGlow.add(lakeGlow)).mul(glow).add(seam.mul(vein).mul(0.55)).add(snowSkyShadow)
    .add(mix(vec3(1.0, 0.56, 0.16), vec3(0.4, 0.78, 1.0), zone).mul(lookAux.z).mul(float(1).sub(sunDaylight)).mul(0.22))

  const grainFootprint = worldFootprint.mul(45)
  const grainVisibility = float(1).sub(smoothstep(0.25, 0.75, grainFootprint))
  const grain = p.mul(45).floor().mul(0.731)
  const loose = max(snowAmount, accentMode.z.mul(float(1).sub(cliff)).mul(float(1).sub(rockAmount))).mul(float(1).sub(paved))
  const spark = Fn(() => {
    const s = float(0).toVar()
    const amount = loose.mul(grainVisibility).mul(smoothstep(35, 6, camDist)).mul(uResponse).toVar()
    const cellAt = grain.toVar()
    If(amount.greaterThan(0), () => {
      s.assign(smoothstep(0.42, 0.5, mx_noise_float(cellAt.add(0.37))).mul(amount))
    })
    return s
  })()

  const buildRoughness = () => {
    const plain = max(float(0.78), float(0.97).sub(cliff.mul(0.1)).sub(paved.mul(0.16).mul(float(1).sub(track))))
    if (!rich) return plain.sub(gloss)
    let zoned = mix(float(0.9), float(0.52), rockAmount).sub(smoothstep(12, 1, aboveSea).mul(glow).mul(0.12))
    zoned = mix(zoned, float(0.8), cliff.mul(float(1).sub(rockAmount)))
    zoned = mix(zoned, float(0.42), snowAmount.mul(float(1).sub(paved)))
    const roadBaseRough = float(0.74).add(roadProfile.z)
    const rutPolish = max(guideChannel.mul(float(1).sub(track)), rut.mul(track)).mul(0.14)
    const roadRough = max(float(0.34), roadBaseRough.sub(rutPolish).add(shoulderBevel.mul(0.14)))
    zoned = mix(zoned, roadRough, legacyPaved)
    zoned = mix(zoned, lookAux.x, lookPat.z)
    zoned = mix(zoned, float(0.42), lookAux.y)
    return mix(mix(plain, zoned, uResponse), float(0.1), spark).sub(gloss).max(0.08)
  }

  const buildNormal = (richSurface: boolean) => Fn(() => {
    const dist = camDist.toVar()
    const fade = smoothstep(220, 40, dist)
    const footprint = worldFootprint.toVar()
    const resolved = (frequency: number) => float(1).sub(smoothstep(0.25, 0.75, footprint.mul(frequency)))
    // Damp natural macro lumpiness on made composite roads and staging pads so they read smooth and graded.
    const smoothRoadMask = max(made.mul(float(1).sub(track)), padMask.mul(float(1).sub(track).mul(0.6).add(0.35))).mul(roadFade)
    const lumpScale = float(1).sub(smoothRoadMask.mul(0.72).mul(uLookSmooth))
    const height = mid.mul(0.5).mul(lumpScale).add(fine.mul(0.1).mul(resolved(0.7))).mul(fade).toVar()
    if (richSurface) {
      const mid10 = mid.toVar()
      const sandy = accentMode.z.mul(float(1).sub(cliff)).mul(float(1).sub(rockAmount)).mul(float(1).sub(paved)).toVar()
      const pavedLocal = paved.toVar()
      const rutRelief = mix(guideChannel, rut, track).toVar()
      const ribRelief = ribWave.toVar()
      const jointRelief = slabJoint.toVar()
      const seamRelief = padSeam.toVar()
      const trackWeight = track.toVar()
      const cleatWeight = roadProfile.w.toVar()
      const compositeWeight = roadProfile.y.toVar()
      const lookRecess = lookPat.y.mul(mix(lookPat.z, float(-1.6), step(2.5, uLook))).mul(float(1).sub(lookAux.y)).toVar()
      If(dist.lessThan(60).and(uDetail.greaterThan(0)), () => {
        // Guard high-frequency 3D Simplex noise octaves on their screen-footprint resolution weight
        // so pixels past ~12 m skip 23/m noise and past ~30 m skip 8.7/m noise.
        const close = float(0).toVar()
        const r31 = resolved(3.1).toVar()
        If(r31.greaterThan(0.001), () => { close.addAssign(mx_noise_float(p.mul(3.1)).mul(0.05).mul(r31)) })
        const r87 = resolved(8.7).toVar()
        If(r87.greaterThan(0.001), () => { close.addAssign(mx_noise_float(p.mul(8.7)).mul(0.02).mul(r87)) })
        const r23 = resolved(23).toVar()
        If(r23.greaterThan(0.001), () => { close.addAssign(mx_noise_float(p.mul(23)).mul(0.008).mul(r23)) })
        const ripple = float(0).toVar()
        If(sandy.greaterThan(0.001), () => {
          ripple.assign(sin(p.x.mul(9.2).add(p.z.mul(7.6)).add(mid10.mul(14)).add(mx_noise_float(p.mul(0.35)).mul(5))).mul(0.007).mul(sandy))
        })
        // Subtle road track grooves, expansion seams, and cleat impressions in surface normal.
        const roadMicro = ribRelief.sub(0.5).mul(0.032).mul(rutRelief).mul(mix(compositeWeight, cleatWeight, trackWeight)).mul(resolved(2.0))
          .sub(rutRelief.mul(trackWeight).mul(0.09).mul(resolved(0.9)))
          .sub(jointRelief.mul(0.045).mul(float(1).sub(trackWeight)).mul(resolved(1.2)))
          .sub(seamRelief.mul(0.035).mul(float(1).sub(trackWeight)).mul(resolved(1.2)))
          .mul(pavedLocal).mul(uLegacyDetail)
          .sub(lookRecess.mul(0.05).mul(resolved(1.2)))
        height.addAssign(close.add(ripple.mul(resolved(2))).add(roadMicro).mul(smoothstep(60, 6, dist)).mul(uDetail))
      })
    }
    const cliffAmount = cliff.mul(uCliffRelief).toVar()
    const cliffFade = smoothstep(380, 60, dist).toVar()
    const bigN = big.toVar()
    const midN = mid.toVar()
    If(cliffAmount.greaterThan(0.01).and(dist.lessThan(380)), () => {
      const cliffH = sin(p.y.mul(0.95).add(bigN.mul(5.5)).add(midN.mul(2.2))).mul(0.28).mul(resolved(0.5)).toVar()
      const rCrag = resolved(0.68).toVar()
      If(rCrag.greaterThan(0.001), () => {
        cliffH.addAssign(mx_noise_float(vec3(p.x.mul(0.32), p.y.mul(0.68), p.z.mul(0.32)).add(19)).mul(0.32).mul(rCrag))
      })
      const rGrit = resolved(1.8).toVar()
      If(rGrit.greaterThan(0.001), () => {
        cliffH.addAssign(mx_noise_float(p.mul(1.8).add(43)).mul(0.08).mul(rGrit))
      })
      height.addAssign(cliffH.mul(cliffAmount).mul(cliffFade).mul(2.4))
    })
    const dH = vec2(height.dFdx(), height.dFdy()).mul(uRelief)
    const sx = positionView.dFdx()
    const sy = positionView.dFdy()
    const n = normalView
    const out = n.toVar()
    // Derivatives run unconditionally for uniform 2x2 quad evaluation; skip Mikkelsen cross/normalize on flat/distant ground.
    If(dH.x.abs().add(dH.y.abs()).greaterThan(1e-6), () => {
      const r1 = sy.cross(n)
      const r2 = n.cross(sx)
      const det = sx.dot(r1)
      const grad = det.sign().mul(r1.mul(dH.x).add(r2.mul(dH.y)))
      out.assign(det.abs().mul(n).sub(grad).normalize())
    })
    if (!richSurface) return out
    const glint = spark.toVar()
    const cellAt = grain.toVar()
    If(glint.greaterThan(0), () => {
      const tilt = vec3(mx_noise_float(cellAt.add(5.1)), mx_noise_float(cellAt.add(11.7)), 0)
      out.assign(out.add(tilt.mul(glint).mul(0.7)).normalize())
    })
    return out
  })()

  material.roughnessNode = buildRoughness()
  material.normalNode = buildNormal(rich)
  const snapshot = () => ({ base, colorNode: material.colorNode, normalNode: material.normalNode, roughnessNode: material.roughnessNode })
  const surfaces = new Map([[rich, snapshot()]])
  const rebuild = () => {
    const saved = surfaces.get(rich)
    if (saved) {
      base = saved.base
      material.colorNode = saved.colorNode
      material.roughnessNode = saved.roughnessNode
      material.normalNode = saved.normalNode
    } else {
      base = ground(p, normalGeometry.y, volcanic)
      material.colorNode = buildColour()
      material.roughnessNode = buildRoughness()
      material.normalNode = buildNormal(rich)
      surfaces.set(rich, snapshot())
    }
    material.needsUpdate = true
  }
  params.onChange((id) => {
    if (id === terrainRelief.def.id) { uRelief.value = terrainRelief.value; return }
    if (id === terrainCliffRelief.def.id) { uCliffRelief.value = terrainCliffRelief.value; return }
    if (id === terrainBlendWidth.def.id) { uBlend.value = terrainBlendWidth.value; return }
    if (id === terrainScree.def.id) { uScree.value = terrainScree.value; return }
    if (id === terrainPadFeather.def.id || id === terrainPadShoulder.def.id) { applyPadEdge(); return }
    if (RICH.some((r) => r.def.id === id)) applyRich()
  })
  function applyRich(): void {
    const [d, r, m, a] = effective()
    uDetail.value = d
    uResponse.value = r
    uMacro.value = m
    uAccent.value = a
    const on = d > 0 || r > 0 || m > 0 || a > 0
    if (on !== rich) { rich = on; rebuild() }
  }
  material.name = 'terrain'
  applyCurve(material)

  let paletteTrack = 1
  const applyRoadStyle = () => {
    const style = terrainRoadStyle.value as number
    const t = style === 1 ? 0 : style === 2 ? Math.max(paletteTrack, 0.9) : paletteTrack
    track.value = t > 0 ? 1 : 0
    wear.value = t
  }
  // A look applies to Alpine's made roads only. One uniform picks it, so a change builds nothing.
  let isAlpine = false
  const applyRoadLook = () => {
    const look = isAlpine && track.value === 0 ? Math.round(alpineRoadLook.value) : 0
    uLook.value = look
    uLookOn.value = look > 0 ? 1 : 0
    // The composite's guide-channel ribs stay under the decking's wheel troughs only.
    uLegacyDetail.value = look === 0 || look === 2 ? 1 : 0
    // Gravel keeps the ground's own lumps; fitted stone and decking are graded smooth.
    uLookSmooth.value = look === 3 ? 0.25 : 1
  }
  params.onChange((id) => {
    if (id === terrainRoadStyle.def.id) { applyRoadStyle(); applyRoadLook() }
    if (id === alpineRoadLook.def.id) applyRoadLook()
  })

  const ROAD_PROFILES: readonly [number, number, number, number][] = [
    [0.15, 0.45, 0.04, 0.55], // 0 Volcanic: compacted ash/basalt grit
    [0.05, 0.35, 0.12, 0.5],  // 1 Desert: dry packed sand/sandstone gravel
    [0.82, 0.85, -0.1, 0.35], // 2 Alpine: weathered basalt-slate composite, zero stripes
    [0.05, 0.35, 0.08, 0.55], // 3 Archipelago: warm compacted earth/coral tracks
    [0.45, 0.65, -0.26, 0.7], // 4 Ice: wind-packed blue-grey glacier cleats
    [0.6, 0.7, -0.22, 0.6],   // 5 Obsidian: scoured volcanic glass tracks
    [0.12, 0.4, 0.06, 0.55],  // 6 Badlands: compacted red-clay aggregate
    [0.35, 0.6, 0.08, 0.85],  // 7 Moon: pressed regolith rover treads
    [0.05, 0.3, -0.2, 0.6],   // 8 Swamp: damp dark compacted mud tracks
  ]

  return {
    material,
    setSummit(height) {
      summit.value = Math.max(20, height)
    },
    setLook(look, lavaSea, lavaLake, snowHeight) {
      const c = paletteFor(look)
      for (const k in pal) pal[k as keyof typeof pal].value.setHex(c[k as keyof typeof pal])
      snowColour.value.setHex(c.snow)
      seam.value.setHex(c.seam)
      accent.value.setHex(c.accent)
      paletteTrack = c.track
      applyRoadStyle()
      accentMode.value.set(c.accent ? 1 : 0, c.accentShore, c.sparkle)
      gloss.value = c.gloss
      const prof = ROAD_PROFILES[look] ?? ROAD_PROFILES[0]
      roadProfile.value.set(prof[0], prof[1], prof[2], prof[3])
      if (lavaSea) pal.shore.value.setHex(0x140a08)
      glow.value = lavaSea || lavaLake ? 1 : 0
      snowLine.value = snowHeight
      alpine.value = look === LOOK_ALPINE ? 1 : 0
      isAlpine = look === LOOK_ALPINE
      applyRoadLook()
    },
    setRoads(roads, worldSize, spawns = []) {
      uWorldSize.value = Math.max(256, worldSize)
      const count = Math.min(MAX_PADS, spawns.length)
      uPadCount.value = count
      for (let i = 0; i < MAX_PADS; i++) {
        if (i < count) padUniforms[i].value.set(spawns[i].x, spawns[i].z)
        else padUniforms[i].value.set(1e6, 1e6)
      }
      roadField.setRoads(roads, worldSize)
      roadTexActive.value = roads.length > 0 ? 1 : 0
      if (count > 0) roadField.update(spawns[0].x, spawns[0].z)
    },
    updateRoadCamera(camX, camZ) {
      if (roadTexActive.value > 0) roadField.update(camX, camZ)
    },
    groundColour(at, normalY, rockMask, rockOnly) {
      return ground(at, normalY, rockMask, rockOnly).col
    },
    setDetail(share) {
      const next = groundTier(share)
      if (next === tier) return
      tier = next
      applyRich()
    },
    drawCoveredMinimal(draw) {
      const previous = tier
      tier = 0
      try { applyRich(); draw() }
      finally { tier = previous; applyRich() }
    },
    setCoverShade(fn) {
      coverShade = fn
      surfaces.clear()
      material.colorNode = buildColour()
      surfaces.set(rich, snapshot())
      material.needsUpdate = true
    },
    setLake(x, z, radius, surface) {
      lake.value.set(x, z, radius, surface)
    },
    setSea(level) {
      sea.value = level
    },
    setSun(dir, daylight) {
      sunDir.value.copy(dir).normalize()
      sunDaylight.value = daylight
    },
    dispose() {
      roadField.dispose()
      material.dispose()
    },
  }
}
