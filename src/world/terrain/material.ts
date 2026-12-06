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
  Fn, If, atan, attribute, cameraPosition, color, cos, float, floor, inverseSqrt, max, min, mix, mx_noise_float,
  normalGeometry, normalView, positionView, positionWorld, select, sin, smoothstep, step, texture, time,
  uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { applyCurve } from '../curve'
import { paletteFor } from './palettes'
import { PAD_SURFACE_RADIUS, ROAD_WIDTH } from './roadConstants'
import type { Road } from './roads'
import { LOOK_ALPINE, terrainRoadStyle } from './settings'
import { defineParam, params } from '../../../shared/params'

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
// Re-centre in 16-texel (6.0 m) blocks: leaves >=90 m valid radius around the camera (shader samples <88 m)
// while cutting 1 MB DataTexture uploads and strip rasterization by >10x while driving.
const ROAD_TEX_HYSTERESIS = 16
const ROAD_TEX_MASK = ROAD_TEX_N - 1
const ROAD_FIELD_MAX_DIST = 14.0
const ROAD_ALONG_PERIOD = 16.0
const ROAD_CLEAR_U32 = new Uint32Array(new Uint8Array([255, 128, 128, 0]).buffer)[0]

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
  private readonly data32 = new Uint32Array(this.data.buffer)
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
        const dx = b.x - a.x, dz = b.z - a.z
        cumLen[s + 1] = cumLen[s] + Math.sqrt(dx * dx + dz * dz)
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
    const ix = Math.floor(x / ROAD_TEX_CELL) & ROAD_TEX_MASK
    const iz = Math.floor(z / ROAD_TEX_CELL) & ROAD_TEX_MASK
    return (this.data[(iz * ROAD_TEX_N + ix) * 4] / 255) * ROAD_FIELD_MAX_DIST
  }

  update(camX: number, camZ: number): void {
    const nx = Math.floor(camX / ROAD_TEX_CELL) - ROAD_TEX_N / 2
    const nz = Math.floor(camZ / ROAD_TEX_CELL) - ROAD_TEX_N / 2
    if (
      Number.isFinite(this.ox) && Number.isFinite(this.oz)
      && Math.abs(nx - this.ox) < ROAD_TEX_HYSTERESIS
      && Math.abs(nz - this.oz) < ROAD_TEX_HYSTERESIS
    ) return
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
    const d32 = this.data32
    const best = this.bestD2
    const spanX = ix1 - ix0 + 1
    if (spanX >= ROAD_TEX_N) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const row = (iz & ROAD_TEX_MASK) * ROAD_TEX_N
        best.fill(maxD2, row, row + ROAD_TEX_N)
        d32.fill(ROAD_CLEAR_U32, row, row + ROAD_TEX_N)
      }
    } else {
      const sx = ix0 & ROAD_TEX_MASK
      const firstLen = Math.min(spanX, ROAD_TEX_N - sx)
      const secondLen = spanX - firstLen
      for (let iz = iz0; iz <= iz1; iz++) {
        const row = (iz & ROAD_TEX_MASK) * ROAD_TEX_N
        best.fill(maxD2, row + sx, row + sx + firstLen)
        d32.fill(ROAD_CLEAR_U32, row + sx, row + sx + firstLen)
        if (secondLen > 0) {
          best.fill(maxD2, row, row + secondLen)
          d32.fill(ROAD_CLEAR_U32, row, row + secondLen)
        }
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
    const invSize = 1 / size
    const invCell = 1 / ROAD_TEX_CELL
    const invMaxDist255 = 255 / ROAD_FIELD_MAX_DIST

    for (let li = 0; li < this.slices.length; li++) {
      const slice = this.slices[li]
      const shiftX = size * Math.round((wcx - slice.cx) * invSize)
      const shiftZ = size * Math.round((wcz - slice.cz) * invSize)
      if (Math.abs(slice.cx + shiftX - wcx) > whx + slice.hx + ROAD_FIELD_MAX_DIST) continue
      if (Math.abs(slice.cz + shiftZ - wcz) > whz + slice.hz + ROAD_FIELD_MAX_DIST) continue

      const segs = slice.segs
      for (let si = 0; si < segs.length; si++) {
        const seg = segs[si]
        const ax = seg.ax + shiftX
        const az = seg.az + shiftZ
        const segDx = seg.dx
        const segDz = seg.dz
        const bx = ax + segDx
        const bz = az + segDz
        const sMinX = (ax < bx ? ax : bx) - ROAD_FIELD_MAX_DIST
        const sMaxX = (ax > bx ? ax : bx) + ROAD_FIELD_MAX_DIST
        const sMinZ = (az < bz ? az : bz) - ROAD_FIELD_MAX_DIST
        const sMaxZ = (az > bz ? az : bz) + ROAD_FIELD_MAX_DIST
        const tx0 = Math.max(ix0, Math.floor(sMinX * invCell))
        const tx1 = Math.min(ix1, Math.floor(sMaxX * invCell))
        const tz0 = Math.max(iz0, Math.floor(sMinZ * invCell))
        const tz1 = Math.min(iz1, Math.floor(sMaxZ * invCell))
        if (tx0 > tx1 || tz0 > tz1) continue
        const segInvLen2 = seg.invLen2
        const phase0 = seg.along0 * seg.phaseScale
        const phaseLen = seg.len * seg.phaseScale
        const segTier = seg.tier
        const pxStart = (tx0 + 0.5) * ROAD_TEX_CELL
        const dxInvLen2 = segDx * segInvLen2
        const tStep = ROAD_TEX_CELL * dxInvLen2
        const tX0 = (pxStart - ax) * dxInvLen2

        for (let iz = tz0; iz <= tz1; iz++) {
          const pzAz = (iz + 0.5) * ROAD_TEX_CELL - az
          let tRaw = tX0 + pzAz * segDz * segInvLen2
          let px = pxStart
          const row = (iz & ROAD_TEX_MASK) * ROAD_TEX_N
          for (let ix = tx0; ix <= tx1; ix++, px += ROAD_TEX_CELL, tRaw += tStep) {
            const t = tRaw < 0 ? 0 : tRaw > 1 ? 1 : tRaw
            const rx = ax + segDx * t - px
            const rz = segDz * t - pzAz
            const d2 = rx * rx + rz * rz
            const slot = row + (ix & ROAD_TEX_MASK)
            if (d2 >= best[slot]) continue
            best[slot] = d2
            const dist = Math.sqrt(d2)
            const theta = phase0 + t * phaseLen
            const o = slot * 4
            d[o] = (dist * invMaxDist255 + 0.5) | 0
            d[o + 1] = (128.5 + 127 * Math.cos(theta)) | 0
            d[o + 2] = (128.5 + 127 * Math.sin(theta)) | 0
            d[o + 3] = segTier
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
  readonly roadField: RoadField
  readonly coverShade: Parameters<TerrainMaterial['setCoverShade']>[0]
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
  /**
   * The ground's colour and roughness at a point that is not one of its own pixels (a plant's
   * root, issue #330), from one evaluation of the ground. The roughness is the natural ground's:
   * soil, rock, cliff and snow, without roads, sparkle or gloss.
   */
  groundSurface(at: GroundNode, normalY: GroundNode, rockMask: GroundNode): { col: GroundNode; roughness: GroundNode }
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

export function createTerrainMaterial(clipmap?: ReturnType<import('./clipmapField').ClipmapField['nodes']>, sharedRoadField?: RoadField): TerrainMaterial {
  const surfaceNormal = clipmap?.normal ?? normalGeometry
  const summit = uniform(200)
  const sea = uniform(0)
  const lake = uniform(new THREE.Vector4(0, 0, 0, -1000))
  const p = positionWorld
  const volcanicMask = attribute<'float'>('volcanic', 'float')
  const volcanic = clipmap?.volcanic ?? volcanicMask

  const roadField = sharedRoadField ?? new RoadField()
  const roadTexActive = uniform(0)
  const uWorldSize = uniform(2048)
  const uInvWorldSize = uniform(1 / 2048)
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
  const hasSeam = uniform(0)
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
    // Soil to cliff rock: the slope band widens about its old midpoint (0.27) and its edge wanders
    // with four octaves, so rock comes in as tongues and patches, not a contour line. The extra
    // wander needs some slope, so level ground never grows rock.
    const wander = rockOnly ? float(0) : huge.mul(0.05).add(big.mul(0.07)).add(grit.mul(0.035)).mul(uBlend).mul(smoothstep(0.02, 0.12, slope))
    const cliff = rockOnly ? float(1) : smoothstep(
      float(0.16).sub(uBlend.mul(0.08)), float(0.38).add(uBlend.mul(0.08)),
      slope.add(mid.mul(uBlend.mul(0.07).add(0.05))).add(wander),
    )
    let col: GroundNode
    if (rockOnly) {
      const strata = sin(at.y.mul(0.3).add(big.mul(7)).add(mid.mul(2.5))).mul(0.5).add(0.5)
      col = mix(pal.rockDark, pal.rockLight, strata.mul(0.22).add(mid.mul(0.45)).add(0.35))
    } else {
      const soil = mix(pal.groundDark, pal.groundLight, smoothstep(-1.1, 1.1, huge.mul(0.9).add(big.mul(0.45)).add(mid.mul(0.25))))
      // Skip cliff strata sin(), rock mix, and scree talus on ~75% of terrain pixels (flat/gentle ground).
      col = Fn(() => {
        const out = vec3(soil).toVar()
        const c = cliff.toVar()
        If(c.greaterThan(0.001), () => {
          const strata = sin(at.y.mul(0.3).add(big.mul(7)).add(mid.mul(2.5))).mul(0.5).add(0.5)
          const rock = mix(pal.rockDark, pal.rockLight, strata.mul(0.22).add(mid.mul(0.45)).add(0.35))
          const rockMix = mix(soil, rock, c)
          out.assign(rockMix)
          // Scree and talus only live in the cliff-foot transition band (0 < cliff < 1).
          const screeAmt = c.mul(float(1).sub(c)).mul(4).mul(uScree).mul(0.7)
          If(screeAmt.greaterThan(0.001), () => {
            const stones = smoothstep(-0.6, 0.7, grit.add(mid.mul(0.6)))
            const talus = mix(soil.mul(0.88), rock.mul(1.1), stones)
            out.assign(mix(rockMix, talus, screeAmt))
          })
        })
        return out
      })()
    }

    // Skip basalt rock blending on all non-volcanic worlds and off-volcano pixels (rockMask == 0).
    const preBasalt = col
    const basaltRes = Fn(() => {
      const c = vec3(preBasalt).toVar()
      const amt = float(0).toVar()
      const rm = rockMask.toVar()
      If(rm.greaterThan(0.0001), () => {
        const basalt = mix(pal.darkRockA, pal.darkRockB, smoothstep(-0.8, 0.8, big.mul(0.7).add(mid.mul(0.3))))
        // The basalt mask is one value per 4 m vertex: break its border up where it is neither 0 nor 1.
        const basaltEdge = rm.add(big.mul(0.4).add(mid.mul(0.3)).mul(uBlend).mul(rm.mul(float(1).sub(rm)).mul(4)))
        const clamped = basaltEdge.mul(float(0.5).add(smoothstep(0.03, 0.2, slope).mul(0.4))).clamp(0, 1)
        c.assign(mix(preBasalt, basalt, clamped))
        amt.assign(clamped)
      })
      return vec4(c, amt)
    })()
    col = basaltRes.xyz
    const rockAmount = basaltRes.w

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
      // Uniform-guard accent streak and shore-margin math when the active biome has no accent colour.
      const preAccent = col
      col = Fn(() => {
        const out = vec3(preAccent).toVar()
        If(accentMode.x.greaterThan(0.01).and(uAccent.greaterThan(0.001)), () => {
          const where = smoothstep(0.0, 0.45, slow.w)
          If(where.greaterThan(0.001), () => {
            const streak = float(0).toVar()
            const c = cliff.toVar()
            If(c.greaterThan(0.01).and(accentMode.y.lessThan(0.99)), () => {
              streak.assign(smoothstep(0.2, 0.65, mx_noise_float(vec3(at.x.mul(0.11), at.y.mul(0.015), at.z.mul(0.11)).add(9))).mul(c))
            })
            const margin = float(0).toVar()
            If(accentMode.y.greaterThan(0.01), () => {
              const up = at.y.sub(sea)
              margin.assign(smoothstep(1.5, 4, up).mul(smoothstep(16, 7, up)).mul(float(1).sub(c)).mul(smoothstep(-0.3, 0.3, mid)))
            })
            out.assign(mix(preAccent, accent, mix(streak, margin, accentMode.y).mul(where).mul(accentMode.x).mul(uAccent).mul(0.6)))
          })
        })
        return out
      })()
    }

    // Uniform-guard Alpine tundra zone so the other 8 biomes skip zone & tundra blends completely.
    const preAlpine = col
    const alpineRes = Fn(() => {
      const out = vec3(preAlpine).toVar()
      const z = float(0).toVar()
      If(alpine.greaterThan(0.5), () => {
        const zVal = smoothstep(snowLine.mul(0.45), snowLine.mul(0.9), at.y.add(big.mul(18)).add(huge.mul(30).add(mid.mul(5)).mul(uBlend)))
        z.assign(zVal)
        const tundra = mix(color(0x8a8452), color(0x6f6a5c), smoothstep(-0.4, 0.6, mid))
        out.assign(mix(preAlpine, tundra, zVal.mul(float(1).sub(cliff))))
      })
      return vec4(out, z)
    })()
    col = alpineRes.xyz
    const zone = alpineRes.w

    // Uniform-guard snow calculation on snowless worlds (snowLine = 1e6).
    const snow = Fn(() => {
      const s = float(0).toVar()
      If(snowLine.lessThan(10000), () => {
        s.assign(
          smoothstep(
            snowLine.sub(uBlend.mul(14)), snowLine.add(45).add(uBlend.mul(14)),
            at.y.add(big.mul(22)).add(mid.mul(6)).add(huge.mul(16).add(grit.mul(3)).mul(uBlend)),
          ).mul(smoothstep(0.5, 0.22, slope)),
        )
      })
      return s
    })()
    col = col.mul(float(1).sub(glow.mul(rockMask).mul(0.28)))
    col = mix(col, snowColour, snow)
    return { col, cliff, mid, big, zone, snow, rockAmount }
  }

  let base = ground(p, surfaceNormal.y, volcanic)
  const { cliff, mid, big, zone, snow: snowAmount, rockAmount } = base
  const aboveSea = p.y.sub(sea)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let coverShade: ((at: any, col: any) => any) | null = null

  const roadAttr = attribute<'float'>('road', 'float')
  const roadDistVtx = clipmap?.road ?? roadAttr
  const edge = ROAD_WIDTH / 2
  const roadFade = smoothstep(500, 280, camDist)
  const track = uniform(0)
  const wear = uniform(1)

  // High-resolution sub-metre RoadField lookup near camera, blending seamlessly into coarse vertex distance past 66..84 m.
  const roadSample = Fn(() => {
    // Past the road texture the direction is a fixed one, never (0.5, 0.5): that decodes to a zero
    // vector, atan(0, 0) is undefined, and on Apple GPUs it is NaN, which blackened all terrain
    // beyond 88 m. The direction's weight (alongValid) is 0 out there, so its value is never seen.
    const out = vec4(roadDistVtx.mul(1 / ROAD_FIELD_MAX_DIST).min(1), 1.0, 0.5, 0).toVar()
    const dCam = camDist.toVar()
    const pxz = vec2(p.x, p.z).toVar()
    // RoadField covers distances <= 14 m; vertex roadDist >= 22 m guarantees the fragment is off-road
    // even across LOD1 diagonals, letting ~85% of near terrain skip the 1 MB RoadField texture fetch.
    If(dCam.lessThan(88).and(roadTexActive.greaterThan(0.5)).and(roadDistVtx.lessThan(22)), () => {
      out.assign(texture(roadField.texture, pxz.mul(1 / ROAD_TEX_SPAN)).level(float(0)))
    })
    return out
  })()
  const texBlend = smoothstep(84, 66, camDist).mul(roadTexActive)
  const roadDist = mix(roadDistVtx, roadSample.r.mul(ROAD_FIELD_MAX_DIST), texBlend)

  // Analytic wrapped distance to the nearest spawn / materialization pad for circular staging surfaces (#169).
  // All pad terms multiply by roadFade (0 past 500 m), so distant terrain skips the pad check + sqrt.
  const padDist = Fn(() => {
    const out = float(1000).toVar()
    const dCam = camDist.toVar()
    If(dCam.lessThan(505).and(uPadCount.greaterThan(0.5)), () => {
      const p2 = vec2(p.x, p.z)
      let best2: GroundNode
      if (MAX_PADS === 1) {
        const d = p2.sub(padUniforms[0])
        const wd = d.sub(uWorldSize.mul(floor(d.mul(uInvWorldSize).add(0.5))))
        best2 = wd.dot(wd)
      } else {
        best2 = float(1e9)
        for (let k = 0; k < MAX_PADS; k++) {
          const d = p2.sub(padUniforms[k])
          const wd = d.sub(uWorldSize.mul(floor(d.mul(uInvWorldSize).add(0.5))))
          const d2 = wd.dot(wd)
          const activeD2 = mix(float(1e9), d2, step(float(k + 0.5), uPadCount))
          best2 = min(best2, activeD2)
        }
      }
      // Pad aprons/shoulders fade out within ~36 m (best2 < 1600); skip sqrt on ~99% of terrain pixels.
      If(best2.lessThan(1600), () => {
        out.assign(best2.sqrt())
      })
    })
    return out
  })()

  // Sci-fi composite road detail signals (strictly zero Mario Kart white stripes).
  const nearRoadFade = smoothstep(64, 16, camDist)

  // Circular staging apron around every materialization pad (explicitly NOT a road loop).
  // Pad aprons and shoulders vanish past ~36 m (padDist == 1000 on ~99% of terrain pixels);
  // skip all 9 smoothsteps and noise blends outside 50 m.
  const padSignals = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const dPad = padDist.toVar()
    If(dPad.lessThan(50), () => {
      const padRagged = dPad.add(big.mul(0.5).add(mid.mul(0.35)).add(fine.mul(0.12)).mul(uPadFeather))
      const padMade = smoothstep(
        uPadFeather.mul(0.55).add(PAD_SURFACE_RADIUS + 0.35), uPadFeather.mul(-0.45).add(PAD_SURFACE_RADIUS - 0.35), padRagged)
      const padWorn = smoothstep(
        uPadFeather.mul(0.7).add(PAD_SURFACE_RADIUS + 0.65), uPadFeather.mul(-0.5).add(PAD_SURFACE_RADIUS - 1.4),
        padRagged.add(mid.mul(0.35)).add(fine.mul(0.25)))
      const pMask = mix(padMade, padWorn, track).mul(roadFade)
      // Trodden dust and grit beyond the apron, patchy, gone a feather and a half past its edge.
      const pShoulder = smoothstep(uPadFeather.mul(1.5).add(PAD_SURFACE_RADIUS + 1), PAD_SURFACE_RADIUS - 2, padRagged)
        .mul(smoothstep(-0.45, 0.35, mid.add(fine.mul(0.5))).mul(0.45).add(0.55))
        .mul(uPadEdge.x).mul(roadFade).mul(0.6)
      // Subtle circular pad apron rim and architectural expansion ring (not a road loop).
      const pCollar = smoothstep(PAD_SURFACE_RADIUS - 1.3, PAD_SURFACE_RADIUS - 0.5, dPad)
        .mul(smoothstep(PAD_SURFACE_RADIUS + 0.4, PAD_SURFACE_RADIUS - 0.2, dPad)).mul(nearRoadFade).mul(uPadEdge.y)
      const pSeam = float(1).sub(smoothstep(0.025, 0.095, dPad.sub(10.8).abs())).mul(nearRoadFade)
      out.assign(vec4(pMask, pShoulder, pCollar, pSeam))
    })
    return out
  })()
  const padMask = padSignals.x
  const padShoulder = padSignals.y
  const padCollar = padSignals.z
  const padSeam = padSignals.w
  // Fade wheel ruts smoothly as roads enter the circular pad apron so no circular rut ring forms.
  const rutPadFade = select(padDist.lessThan(50), smoothstep(11.0, 17.5, padDist), float(1))

  // Skip all road mask smoothsteps, rut noise, and guide channels on ~88% of off-road terrain pixels (roadDist >= 8 m),
  // and uniform-branch made-road (track == 0) vs natural-track (track == 1) paths.
  const roadSignals = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const d = roadDist.toVar()
    const rf = roadFade.toVar()
    If(d.lessThan(8.0).and(rf.greaterThan(0.001)), () => {
      const fade = rutPadFade.toVar()
      If(track.lessThan(0.5), () => {
        const m = smoothstep(edge + 0.35, edge - 0.35, d)
        // Twin recessed composite guide tracks at +/-1.65 m with 0.5 m transverse anti-slip rib texture.
        const gChannel = smoothstep(0.65, 0.16, d.sub(1.65).abs()).mul(nearRoadFade).mul(fade)
        out.assign(vec4(m.mul(rf), m, float(0), gChannel))
      }).Else(() => {
        const ragged = d.add(mid.mul(1.2)).add(fine.mul(0.42))
        const worn = smoothstep(4.4, 1.6, ragged)
        const r = float(0).toVar()
        If(d.lessThan(3.2).and(fade.greaterThan(0.01)), () => {
          const wobble = mx_noise_float(p.mul(0.21)).mul(0.11)
          r.assign(smoothstep(0.62, 0.12, d.sub(1.3).add(wobble).abs()).mul(fade))
        })
        const crown = smoothstep(0.75, 0.2, d)
        const trackAmount = worn.mul(wear).mul(float(1).sub(crown.mul(0.55))).mul(0.82).max(r.mul(0.95)).mul(smoothstep(5.2, 3.6, ragged))
        out.assign(vec4(trackAmount.mul(rf), float(0), r, float(0)))
      })
    })
    return out
  })()
  const roadPaved = roadSignals.x
  const made = roadSignals.y
  const rut = roadSignals.z
  const guideChannel = roadSignals.w
  const paved = max(roadPaved, padMask)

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
  const ribWave = roadWave.y
  const shoulderBevelNode = () => smoothstep(4.15, 4.85, roadDist).mul(smoothstep(5.65, 5.05, roadDist)).mul(nearRoadFade)

  // Skip sun dot + snow shadow smoothstep on all snowless worlds and lowlands (snowAmount == 0).
  const snowShadowAmt = Fn(() => {
    const out = float(0).toVar()
    const s = snowAmount.toVar()
    If(s.greaterThan(0.001).and(sunDaylight.greaterThan(0.001)), () => {
      const snowAway = smoothstep(0.35, -0.18, surfaceNormal.dot(sunDir))
      out.assign(s.mul(float(1).sub(paved)).mul(snowAway).mul(sunDaylight))
    })
    return out
  })()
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
          c.assign(mix(before, bloom, patch.mul(petal).mul(nearGround).mul(open).mul(0.7)))
        })
      })
      return c
    })()
    if (coverShade) col = coverShade(p, col)
    col = mix(col, col.mul(vec3(0.76, 0.89, 1.16)), snowShadowAmt.mul(0.85))

    // Guard road & pad composite shading behind paved/padShoulder > 0.001 so ~92% of off-road
    // terrain pixels skip all 15 mix/smoothstep road evaluations every frame.
    const groundCol = col
    col = Fn(() => {
      const c = vec3(groundCol).toVar()
      const pAmt = paved.toVar()
      const shAmt = padShoulder.toVar()
      If(pAmt.greaterThan(0.001).or(shAmt.greaterThan(0.001)), () => {
        // Procedural road & pad aggregate base colour: dark slate-basalt composite on Alpine/made roads,
        // biome-matched compacted mineral earth/sand/ash/regolith on track worlds.
        const rawPacked = mix(pal.roadDark, pal.roadLight, smoothstep(-0.6, 0.6, mid.add(fine.mul(0.35))))
        const baseCol = mix(groundCol, mix(groundCol.mul(0.8), rawPacked, 0.45), shAmt)
        c.assign(baseCol)
        If(pAmt.greaterThan(0.001), () => {
          // Uniform-branch made-road (track == 0) vs natural-track (track == 1) shading to halve road ALU.
          const roadShade = vec3(0).toVar()
          If(track.lessThan(0.5), () => {
            const shoulderBevel = shoulderBevelNode()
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
            roadShade.assign(mix(madeDetailed, madePad, padMask))
          }).Else(() => {
            // Track worlds: compacted ground with crisp parallel wheel ruts + fine tread variation (zero diamonds).
            const compactedTrack = mix(baseCol.mul(0.64), rawPacked, 0.62)
            const cleatShade = mix(float(0.94), float(1.02), ribWave)
            const trackWithRuts = mix(compactedTrack, compactedTrack.mul(0.84).mul(cleatShade), rut.mul(0.75).mul(nearRoadFade))
            // Circular pad staging texture on natural/track worlds: compacted mineral aggregate matching the planet.
            const radialGrade = smoothstep(PAD_SURFACE_RADIUS, 7.0, padDist).mul(0.14).add(0.86)
            const wornPad = mix(baseCol.mul(0.58), rawPacked, 0.78).mul(radialGrade).mul(float(1).sub(padCollar.mul(0.08)))
            roadShade.assign(mix(trackWithRuts, wornPad, padMask))
          })
          c.assign(mix(baseCol, roadShade, pAmt.mul(mix(float(0.94), float(1), track))))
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

  // Skip crater lava-lake distance sqrt and facing dot on all water, ice, and dry worlds (glow == 0),
  // and pre-reject volcanic pixels outside the 2.6 * radius glow reach by squared distance.
  const lakeGlow = Fn(() => {
    const out = float(0).toVar()
    If(glow.greaterThan(0.001).and(lake.z.greaterThan(0.5)), () => {
      const toLake = vec2(lake.x.sub(p.x), lake.y.sub(p.z))
      const d2 = toLake.dot(toLake)
      const maxR = lake.z.mul(2.6)
      If(d2.lessThan(maxR.mul(maxR)), () => {
        const invLakeDist = inverseSqrt(max(d2, 1e-6))
        const lakeDist = d2.mul(invLakeDist)
        const facing = vec2(surfaceNormal.x, surfaceNormal.z).dot(toLake).mul(invLakeDist).max(0)
        const reach = smoothstep(maxR, lake.z.mul(0.9), lakeDist)
        const rise = smoothstep(lake.w.add(95), lake.w.add(4), p.y).mul(smoothstep(lake.w.sub(6), lake.w.add(1), p.y))
        out.assign(reach.mul(rise).mul(facing.mul(0.85).add(0.15)).mul(0.55))
      })
    })
    return out
  })()

  // Uniform-guard vein calculation on worlds with no glowing seam colour.
  const vein = Fn(() => {
    const out = float(0).toVar()
    If(hasSeam.greaterThan(0.5), () => {
      out.assign(
        smoothstep(0.014, 0.0, big.add(mid.mul(0.12)).abs())
          .mul(smoothstep(-0.25, 0.35, terrainMidSlow.y))
          .mul(float(1).sub(paved)),
      )
    })
    return out
  })()
  const snowSkyShadow = vec3(0.055, 0.125, 0.25).mul(snowShadowAmt).mul(0.45)
  material.emissiveNode = vec3(1.0, 0.2, 0.02).mul(shoreGlow.add(lakeGlow)).mul(glow).add(seam.mul(vein).mul(0.55)).add(snowSkyShadow)

  // Share one world-space pixel footprint between surface sparkle and normal-map resolution gating (1 sqrt instead of 2).
  const pDx = p.dFdx(), pDy = p.dFdy()
  const worldFootprint = max(pDx.dot(pDx), pDy.dot(pDy)).sqrt()
  const spark = Fn(() => {
    const s = float(0).toVar()
    const dCam = camDist.toVar()
    // Guard loose-surface mask, grain footprint, smoothstep, floor, and 3D Simplex noise to close pixels (< 35 m).
    If(uResponse.greaterThan(0.001).and(dCam.lessThan(35)), () => {
      const lse = max(snowAmount, accentMode.z.mul(float(1).sub(cliff)).mul(float(1).sub(rockAmount))).mul(float(1).sub(paved)).toVar()
      If(lse.greaterThan(0.001), () => {
        const grainVisibility = float(1).sub(smoothstep(0.25, 0.75, worldFootprint.mul(45)))
        const amount = lse.mul(grainVisibility).mul(smoothstep(35, 6, dCam)).mul(uResponse).toVar()
        If(amount.greaterThan(0.001), () => {
          const cellAt = p.mul(45).floor().mul(0.731)
          s.assign(smoothstep(0.42, 0.5, mx_noise_float(cellAt.add(0.37))).mul(amount))
        })
      })
    })
    return s
  })()

  const buildRoughness = () => {
    const plain = max(float(0.78), float(0.97).sub(cliff.mul(0.1)).sub(paved.mul(0.16).mul(float(1).sub(track))))
    if (!rich) return plain.sub(gloss)
    let zoned: GroundNode = mix(float(0.9), float(0.52), rockAmount).sub(smoothstep(12, 1, aboveSea).mul(glow).mul(0.12))
    zoned = mix(zoned, float(0.8), cliff.mul(float(1).sub(rockAmount)))
    zoned = mix(zoned, float(0.42), snowAmount.mul(float(1).sub(paved)))
    // Guard road roughness shaping behind paved > 0.001 so ~92% of off-road terrain skips it.
    const baseZoned = zoned
    zoned = Fn(() => {
      const z = baseZoned.toVar()
      const pAmt = paved.toVar()
      If(pAmt.greaterThan(0.001), () => {
        const roadBaseRough = float(0.74).add(roadProfile.z)
        const rutPolish = max(guideChannel.mul(float(1).sub(track)), rut.mul(track)).mul(0.14)
        const roadRough = max(float(0.34), roadBaseRough.sub(rutPolish).add(shoulderBevelNode().mul(0.14)))
        z.assign(mix(baseZoned, roadRough, pAmt))
      })
      return z
    })()
    return mix(mix(plain, zoned, uResponse), float(0.1), spark).sub(gloss).max(0.08)
  }

  const buildNormal = (richSurface: boolean) => Fn(() => {
    const dist = camDist.toVar()
    const footprint = worldFootprint.toVar()
    const resolved = (frequency: number) => float(1).sub(smoothstep(0.25, 0.75, footprint.mul(frequency)))
    const height = float(0).toVar()
    If(dist.lessThan(220), () => {
      const fade = smoothstep(220, 40, dist)
      // Damp natural macro lumpiness on made composite roads and staging pads so they read smooth and graded.
      const smoothRoadMask = max(made.mul(float(1).sub(track)), padMask.mul(float(1).sub(track).mul(0.6).add(0.35))).mul(roadFade)
      const lumpScale = float(1).sub(smoothRoadMask.mul(0.72))
      height.assign(mid.mul(0.5).mul(lumpScale).add(fine.mul(0.1).mul(resolved(0.7))).mul(fade))
    })
    if (richSurface) {
      const mid10 = mid.toVar()
      const pavedLocal = paved.toVar()
      If(dist.lessThan(60).and(uDetail.greaterThan(0)), () => {
        // Nest monotonic resolution octaves (3.1 < 8.7 < 23/m) so pixels past ~30 m skip
        // 8.7/m & 23/m smoothsteps + noises and past ~12 m skip 23/m noise.
        const close = float(0).toVar()
        const r31 = resolved(3.1).toVar()
        If(r31.greaterThan(0.001), () => {
          close.addAssign(mx_noise_float(p.mul(3.1)).mul(0.05).mul(r31))
          const r87 = resolved(8.7).toVar()
          If(r87.greaterThan(0.001), () => {
            close.addAssign(mx_noise_float(p.mul(8.7)).mul(0.02).mul(r87))
            const r23 = resolved(23).toVar()
            If(r23.greaterThan(0.001), () => { close.addAssign(mx_noise_float(p.mul(23)).mul(0.008).mul(r23)) })
          })
        })
        const ripple = float(0).toVar()
        const sandy = accentMode.z.mul(float(1).sub(cliff)).mul(float(1).sub(rockAmount)).mul(float(1).sub(pavedLocal)).toVar()
        If(sandy.greaterThan(0.001), () => {
          ripple.assign(sin(p.x.mul(9.2).add(p.z.mul(7.6)).add(mid10.mul(14)).add(mx_noise_float(p.mul(0.35)).mul(5))).mul(0.007).mul(sandy))
        })
        // Subtle road track grooves, expansion seams, and cleat impressions in surface normal;
        // skipped on >90% of off-road terrain pixels.
        const roadMicro = float(0).toVar()
        If(pavedLocal.greaterThan(0.001), () => {
          const rutRelief = mix(guideChannel, rut, track)
          const trackWeight = track
          roadMicro.assign(
            ribWave.sub(0.5).mul(0.032).mul(rutRelief).mul(mix(roadProfile.y, roadProfile.w, trackWeight)).mul(resolved(2.0))
              .sub(rutRelief.mul(trackWeight).mul(0.09).mul(resolved(0.9)))
              .sub(slabJoint.mul(0.045).mul(float(1).sub(trackWeight)).mul(resolved(1.2)))
              .sub(padSeam.mul(0.035).mul(float(1).sub(trackWeight)).mul(resolved(1.2)))
              .mul(pavedLocal),
          )
        })
        height.addAssign(close.add(ripple.mul(resolved(2))).add(roadMicro).mul(smoothstep(60, 6, dist)).mul(uDetail))
      })
    }
    const cliffAmount = cliff.mul(uCliffRelief).toVar()
    const bigN = big.toVar()
    const midN = mid.toVar()
    If(cliffAmount.greaterThan(0.01).and(dist.lessThan(380)), () => {
      const cliffFade = smoothstep(380, 60, dist)
      // Nest monotonic cliff resolution octaves (0.5 < 0.68 < 1.8/m) so far cliffs skip sin() and both noises.
      const rStrat = resolved(0.5).toVar()
      If(rStrat.greaterThan(0.001), () => {
        const cliffH = sin(p.y.mul(0.95).add(bigN.mul(5.5)).add(midN.mul(2.2))).mul(0.28).mul(rStrat).toVar()
        const rCrag = resolved(0.68).toVar()
        If(rCrag.greaterThan(0.001), () => {
          cliffH.addAssign(mx_noise_float(vec3(p.x.mul(0.32), p.y.mul(0.68), p.z.mul(0.32)).add(19)).mul(0.32).mul(rCrag))
          const rGrit = resolved(1.8).toVar()
          If(rGrit.greaterThan(0.001), () => {
            cliffH.addAssign(mx_noise_float(p.mul(1.8).add(43)).mul(0.08).mul(rGrit))
          })
        })
        height.addAssign(cliffH.mul(cliffAmount).mul(cliffFade).mul(2.4))
      })
    })
    const dH = vec2(height.dFdx(), height.dFdy()).mul(uRelief)
    const sx = positionView.dFdx()
    const sy = positionView.dFdy()
    const n = clipmap?.viewNormal ?? normalView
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
    const finalN = out.toVar()
    If(glint.greaterThan(0), () => {
      const cellAt = p.mul(45).floor().mul(0.731)
      const tilt = vec3(mx_noise_float(cellAt.add(5.1)), mx_noise_float(cellAt.add(11.7)), 0)
      finalN.assign(out.add(tilt.mul(glint).mul(0.7)).normalize())
    })
    return finalN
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
      base = ground(p, surfaceNormal.y, volcanic)
      material.colorNode = buildColour()
      material.roughnessNode = buildRoughness()
      material.normalNode = buildNormal(rich)
      surfaces.set(rich, snapshot())
    }
    material.needsUpdate = true
  }
  const stopMaterialSettings = params.onChange((id) => {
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
  if (clipmap) material.positionNode = clipmap.position
  material.name = 'terrain'
  applyCurve(material)

  let paletteTrack = 1
  const applyRoadStyle = () => {
    const style = terrainRoadStyle.value as number
    const t = style === 1 ? 0 : style === 2 ? Math.max(paletteTrack, 0.9) : paletteTrack
    track.value = t > 0 ? 1 : 0
    wear.value = t
  }
  const stopRoadStyle = params.onChange((id) => { if (id === terrainRoadStyle.def.id) applyRoadStyle() })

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
    material, roadField,
    get coverShade() { return coverShade },
    setSummit(height) {
      summit.value = Math.max(20, height)
    },
    setLook(look, lavaSea, lavaLake, snowHeight) {
      const c = paletteFor(look)
      for (const k in pal) pal[k as keyof typeof pal].value.setHex(c[k as keyof typeof pal])
      snowColour.value.setHex(c.snow)
      seam.value.setHex(c.seam)
      hasSeam.value = c.seam ? 1 : 0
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
    },
    setRoads(roads, worldSize, spawns = []) {
      const sz = Math.max(256, worldSize)
      uWorldSize.value = sz
      uInvWorldSize.value = 1 / sz
      const count = Math.min(MAX_PADS, spawns.length)
      uPadCount.value = count
      for (let i = 0; i < MAX_PADS; i++) {
        if (i < count) padUniforms[i].value.set(spawns[i].x, spawns[i].z)
        else padUniforms[i].value.set(1e6, 1e6)
      }
      if (!sharedRoadField) roadField.setRoads(roads, worldSize)
      roadTexActive.value = roads.length > 0 ? 1 : 0
      if (!sharedRoadField && count > 0) roadField.update(spawns[0].x, spawns[0].z)
    },
    updateRoadCamera(camX, camZ) {
      if (roadTexActive.value > 0) roadField.update(camX, camZ)
    },
    groundColour(at, normalY, rockMask, rockOnly) {
      return ground(at, normalY, rockMask, rockOnly).col
    },
    groundSurface(at, normalY, rockMask) {
      const g = ground(at, normalY, rockMask)
      // As buildRoughness zones natural ground: soil 0.9, basalt 0.52, cliff rock 0.8, snow 0.42.
      let roughness: GroundNode = mix(float(0.9), float(0.52), g.rockAmount)
      roughness = mix(roughness, float(0.8), g.cliff.mul(float(1).sub(g.rockAmount)))
      roughness = mix(roughness, float(0.42), g.snow)
      return { col: g.col, roughness }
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
      stopMaterialSettings()
      stopRoadStyle()
      if (!sharedRoadField) roadField.dispose()
      material.dispose()
    },
  }
}
