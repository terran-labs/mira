import * as THREE from 'three/webgpu'
import {
  CLEAR_LANE_HALF,
  CLEAR_LANE_TOP,
  FLOOR_LIFT,
  type CavernPlacement,
  clearLaneDistance,
  floorAt,
  springBed,
  toLocal,
  tunnelEndS,
} from '../cavernShape'
import type { HeightSampler } from '../../sampler'
import type { FindGeometryData } from '../caveFinds'

export interface RGB {
  r: number
  g: number
  b: number
}

export const WONDER_MODE_STONE = 0

/** Horizontal extent of an attached skirt in the cave's local metres. */
export interface HangingRoot { x: number; z: number; radius: number }

export type WonderLod = 0 | 1 | 2

export interface BiomeWonderPalette {
  /** Dry matte speleothem / travertine stone colour. */
  stone: RGB
  /** Wet dripstone / mineral-stained stone accent colour. */
  wetStone: RGB
  /** True on ice caves where ceiling drip formations read as crystalline icicles. */
  icySpeleothems: boolean
}

function hex(h: number): RGB {
  const c = new THREE.Color(h)
  return { r: c.r, g: c.g, b: c.b }
}

export function lerpRGB(a: RGB, b: RGB, t: number): RGB {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  }
}

export function scaleRGB(a: RGB, k: number): RGB {
  return { r: a.r * k, g: a.g * k, b: a.b * k }
}

/** Per-biome wonder palettes keyed by `terrain.settings.look` (0..9). */
const BIOME_PALETTES: Record<number, BiomeWonderPalette> = {
  0: {
    stone: hex(0x2c2624),
    wetStone: hex(0x877062),
    icySpeleothems: false,
  },
  1: {
    stone: hex(0x6e553e),
    wetStone: hex(0x8a6b4c),
    icySpeleothems: false,
  },
  2: {
    stone: hex(0x5a5d58),
    wetStone: hex(0xb6aa92),
    icySpeleothems: false,
  },
  3: {
    stone: hex(0x686352),
    wetStone: hex(0x847b64),
    icySpeleothems: false,
  },
  4: {
    stone: hex(0x6c8ca8),
    wetStone: hex(0x98c4e4),
    icySpeleothems: true,
  },
  5: {
    stone: hex(0x22202c),
    wetStone: hex(0x3c3450),
    icySpeleothems: false,
  },
  6: {
    stone: hex(0x664132),
    wetStone: hex(0x855540),
    icySpeleothems: false,
  },
  7: {
    stone: hex(0x5e646e),
    wetStone: hex(0x767e8a),
    icySpeleothems: false,
  },
  8: {
    stone: hex(0x3b4438),
    wetStone: hex(0x4e5c48),
    icySpeleothems: false,
  },
  9: {
    stone: hex(0x6e4332),
    wetStone: hex(0x8a5640),
    icySpeleothems: false,
  },
}

export function paletteForCavern(look: number, _c: CavernPlacement): BiomeWonderPalette {
  const base = BIOME_PALETTES[look] ?? BIOME_PALETTES[2]
  return base
}

export interface WonderCheckpoint {
  pos: number
  col: number
  att: number
  idx: number
}

/**
 * Reusable indexed mesh builder for cavern wonders with atomic checkpoint/rollback so every
 * candidate formation can be verified vertex-by-vertex against `#705` clear lanes before committing.
 */
export class WonderBuilder {
  readonly rockData: number[] = []
  readonly fill: number[] = []
  readonly mouth: number[] = []
  readonly roots: number[] = []
  readonly hangingRoots: HangingRoot[] = []
  readonly pos: number[] = []
  readonly col: number[] = []
  readonly att: number[] = []
  readonly idx: number[] = []

  checkpoint(): WonderCheckpoint {
    return {
      pos: this.pos.length,
      col: this.col.length,
      att: this.att.length,
      idx: this.idx.length,
    }
  }

  rollback(cp: WonderCheckpoint): void {
    this.rockData.length = cp.att
    this.fill.length = this.mouth.length = cp.pos / 3
    while (this.roots.length && this.roots[this.roots.length - 5] >= cp.pos) this.roots.length -= 5
    this.pos.length = cp.pos
    this.col.length = cp.col
    this.att.length = cp.att
    this.idx.length = cp.idx
  }

  vertex(
    x: number, y: number, z: number,
    c: RGB,
    mode: number, inner: number, sparkle: number, phase: number,
  ): number {
    this.pos.push(x, y, z)
    this.col.push(c.r, c.g, c.b)
    this.att.push(mode, inner, sparkle, phase)
    return this.pos.length / 3 - 1
  }

  data(): FindGeometryData {
    // Share the normals across a rib, including the wrap at the last longitudinal edge.
    const geo = new THREE.BufferGeometry()
    const positions = new Float32Array(this.pos)
    const indices = new Uint32Array(this.idx)
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setIndex(new THREE.BufferAttribute(indices, 1))
    geo.computeVertexNormals()
    const normals = geo.getAttribute('normal').array as Float32Array
    for (let i = 0; i < this.roots.length; i += 5) {
      const k = this.roots[i], t = this.roots[i + 4]
      const x = normals[k] * (1 - t) + this.roots[i + 1] * t
      const y = normals[k + 1] * (1 - t) + this.roots[i + 2] * t
      const z = normals[k + 2] * (1 - t) + this.roots[i + 3] * t
      const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1)
      normals[k] = x * scale
      normals[k + 1] = y * scale
      normals[k + 2] = z * scale
    }
    return {
      positions,
      normals,
      colors: new Float32Array(this.col),
      attrs: new Float32Array(this.att),
      indices,
      triangles: this.idx.length / 3,
    }
  }
}

const _loc = { s: 0, t: 0 }

/** The heightfield of a cut tunnel is the intact hill overhead. Its rock
 * floor meets the exterior at the mouth, where the lower surface wins. */
export function laneFloor(c: CavernPlacement, x: number, z: number, planned: number, terrain: number): number {
  const surface = c.realHole ? Math.min(terrain, springBed(c, x, z, planned + FLOOR_LIFT)) : terrain
  return Math.max(planned, surface)
}

/**
 * Strict `#705` vertex-level clear-lane and turnaround-room check for cavern interior wonders.
 * Returns true if ANY vertex from `startFloatIndex` onward intrudes into:
 *  - the main bore or any side branch clear lane (`CLEAR_LANE_HALF + extraMargin`) between
 *    the underbody and the roof, including the planned floor's relief allowance,
 *  - a dead-end chamber's turnaround room (handled inside `clearLaneDistance`), or
 *  - a cavern's recessed magma pool.
 */
export function verticesReachClearLane(
  c: CavernPlacement,
  pos: readonly number[],
  startFloatIndex: number,
  extraSideMargin = 0.45,
  ground?: HeightSampler,
): boolean {
  return laneScale(c, pos, startFloatIndex, extraSideMargin, ground) === 0
}

/** Keep the roof seam fixed and lift both lobes together. The horizontal
 * footprint stays put, so the tightest vertex sets the scale in one pass. */
export function fitHangingStone(
  c: CavernPlacement, pos: number[], start: number, ground: HeightSampler,
  anchorY: (i: number) => number,
): boolean {
  const scale = laneScale(c, pos, start, 0.45, ground, anchorY)
  if (scale < 1 / 3) return false
  if (scale < 1) for (let i = start; i < pos.length; i += 3) {
    const y = pos[i + 1]
    pos[i + 1] = y + Math.max(0, anchorY(i) - y) * (1 - scale)
  }
  return true
}

function laneScale(
  c: CavernPlacement, pos: readonly number[], startFloatIndex: number, extraSideMargin: number,
  ground?: HeightSampler, anchorY?: (i: number) => number,
): number {
  let scale = 1
  const endS = tunnelEndS(c)
  const laneHalf = CLEAR_LANE_HALF + extraSideMargin
  const mp = c.magmaPool
  const mpR = mp ? mp.radius + 1.8 : 0
  const mpRSq = mpR * mpR
  for (let i = startFloatIndex; i < pos.length; i += 3) {
    const wx = pos[i] + c.centreX
    const wy = pos[i + 1]
    const wz = pos[i + 2] + c.centreZ
    if (mp) {
      const mdx = wx - mp.x, mdz = wz - mp.z
      if (mdx * mdx + mdz * mdz < mpRSq) return 0
    }
    toLocal(c, wx, wz, _loc)
    const sc = _loc.s < -c.apron ? -c.apron : _loc.s > endS ? endS : _loc.s
    const planned = floorAt(c, sc, _loc.t)
    if (!anchorY && wy < planned + 0.32) continue
    // The original 45 cm allowance already covers the rock floor's lift.
    // A carved shoulder can rise farther into the lane (#1383, Alpine 7).
    const limit = planned + CLEAR_LANE_TOP + 0.45
    const floor = ground ? laneFloor(c, wx, wz, planned, ground.heightAt(wx, wz)) : planned
    if (wy > limit && wy > floor + CLEAR_LANE_TOP) continue
    if (clearLaneDistance(c, _loc.s, _loc.t) >= laneHalf) continue
    // Do not revive sites already excluded by the original placement rule.
    if (!anchorY || wy <= limit) return 0
    // Allow for rounding when the mesh is packed into floats.
    const top = floor + CLEAR_LANE_TOP + 0.001
    const roof = anchorY(i)
    if (roof <= top) return 0
    scale = Math.min(scale, (roof - top) / (roof - wy))
  }
  return scale
}
