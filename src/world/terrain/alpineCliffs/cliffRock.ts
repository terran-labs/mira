import type { BufferGeometry } from 'three/webgpu'
import { wrapDelta } from '../../../../shared/wrap'
import type { HeightSampler } from '../sampler'
import { SceneryOccupancy, type Footprint } from '../sceneryOccupancy'
import type { TerrainOutcropping } from '../TerrainOutcroppings'

/** Steps each way of the grid the shell's top is read on: under a metre each on a wall 60 m wide. */
const STEPS = 96
/** The widest question answered, metres: cliffs are found by the ground they stand on and this much round it. */
const ROOM = 8

interface Standing extends Footprint { cliff: TerrainOutcropping; cos: number; sin: number }

/**
 * Where the rock of Alpine's cliffs stands above the ground, for animals that plan a way on foot (#820).
 * TerrainOutcroppings.obstacles() gives a cliff one circle in its middle, small enough for a bot to drive
 * along the wall. It covers about a fifth of the rock, and a band of goats grazed inside the rest.
 *
 * Every cliff is the same shell, turned about the upright and scaled, so the top of the shell is read off
 * once on a grid, and each question is turned into the cliff's own frame. Rock that lies under the ground,
 * as most of a cliff's uphill side does, blocks nothing. Pass the finest shell: it is the same on every
 * device, so the animals of every player in a room walk the same way.
 *
 * No cliff tilts today, and a tilt would be ignored here.
 */
export class CliffRock {
  /** The highest rock at each grid point and the dip there (buttress.ts), in the shell's own units. */
  private readonly top = new Float32Array((STEPS + 1) ** 2).fill(-Infinity)
  private readonly dip = new Float32Array((STEPS + 1) ** 2)
  private readonly x0: number
  private readonly z0: number
  private readonly stepX: number
  private readonly stepZ: number
  private readonly near: SceneryOccupancy<Standing>

  constructor(readonly cliffs: readonly TerrainOutcropping[], shell: BufferGeometry, private readonly sampler: HeightSampler) {
    const at = shell.getAttribute('position'), cavity = shell.getAttribute('cliffCavity'), index = shell.index!
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, reach = 0
    for (let i = 0; i < at.count; i++) {
      const x = at.getX(i), z = at.getZ(i)
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z)
      reach = Math.max(reach, Math.hypot(x, z))
    }
    this.x0 = x0; this.z0 = z0
    const stepX = this.stepX = (x1 - x0) / STEPS, stepZ = this.stepZ = (z1 - z0) / STEPS
    for (let t = 0; t < index.count; t += 3) {
      const a = index.getX(t), b = index.getX(t + 1), c = index.getX(t + 2)
      const ax = at.getX(a), az = at.getZ(a), bx = at.getX(b) - ax, bz = at.getZ(b) - az, cx = at.getX(c) - ax, cz = at.getZ(c) - az
      const det = bx * cz - cx * bz
      if (Math.abs(det) < 1e-12) continue
      const i1 = Math.floor((ax + Math.max(0, bx, cx) - x0) / stepX), j1 = Math.floor((az + Math.max(0, bz, cz) - z0) / stepZ)
      for (let j = Math.ceil((az + Math.min(0, bz, cz) - z0) / stepZ); j <= j1; j++) {
        for (let i = Math.ceil((ax + Math.min(0, bx, cx) - x0) / stepX); i <= i1; i++) {
          const px = x0 + i * stepX - ax, pz = z0 + j * stepZ - az
          const u = (px * cz - cx * pz) / det, v = (bx * pz - px * bz) / det
          if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue
          const mix = (from: typeof at) => from.getY(a) + u * (from.getY(b) - from.getY(a)) + v * (from.getY(c) - from.getY(a))
          const k = j * (STEPS + 1) + i, y = mix(at)
          if (y > this.top[k]) { this.top[k] = y; this.dip[k] = mix(cavity) }
        }
      }
    }
    this.near = new SceneryOccupancy<Standing>(sampler.data.size)
    for (const cliff of cliffs) {
      this.near.register({
        x: cliff.x, z: cliff.z, radius: reach * Math.max(cliff.sx, cliff.sz), clearance: ROOM, category: 'cliff',
        cliff, cos: Math.cos(cliff.yaw), sin: Math.sin(cliff.yaw),
      })
    }
  }

  /** Whether a cliff's rock stands above the ground within `r` metres of a spot, `r` up to ROOM. */
  over(x: number, z: number, r: number): boolean {
    const { x0, z0, stepX, stepZ, top, dip, sampler } = this, { size } = sampler.data
    let ground: number | undefined
    for (const { cliff, cos, sin } of this.near.candidates(x, z)) {
      const { sx, sy, sz, dipCorrection = 0 } = cliff
      const dx = wrapDelta(cliff.x, x, size), dz = wrapDelta(cliff.z, z, size)
      const across = cos * dx - sin * dz, down = sin * dx + cos * dz
      const i0 = Math.max(0, Math.floor(((across - r) / sx - x0) / stepX)), i1 = Math.min(STEPS, Math.ceil(((across + r) / sx - x0) / stepX))
      const j0 = Math.max(0, Math.floor(((down - r) / sz - z0) / stepZ)), j1 = Math.min(STEPS, Math.ceil(((down + r) / sz - z0) / stepZ))
      if (i0 > i1 || j0 > j1) continue
      ground ??= sampler.heightAt(x, z)
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const k = j * (STEPS + 1) + i
        if (cliff.y + top[k] * sy + dip[k] * dipCorrection > ground) return true
      }
    }
    return false
  }
}
