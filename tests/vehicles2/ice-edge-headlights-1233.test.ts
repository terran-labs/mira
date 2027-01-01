/**
 * Headlights at the edge of Glacial's sea ice (#1233). Bugs these catch:
 *   - a pale corner of light over the open water beside the ice (the owner: no lit patch on the water, #277),
 *     because the sheet of light was laid on the ice at one corner of a square and on the sea's bed at the next;
 *   - the ice between a car and the edge left dark, because the sheet had already dipped under it;
 *   - a hovercraft over the open water lighting nothing on the ice it is coming to;
 *   - a diver's lamps lighting the ice overhead and never the bed.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { seaLeadRagged } from '../../shared/seaLeadParams'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { LampIces } from '../../src/world/terrain/lampIce'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { GroundPools, ICE_CLEAR, ICE_SOFT } from '../../src/vehicles/effects/pools'
import { sharedTerrain } from '../world/sharedTerrain'

const pose = LAMP_POSES.buggy

afterEach(() => { params.set(seaLeadRagged.def.id, seaLeadRagged.def.default); applyPlanet('volcanic', 1); snapSeaLevel() })

/** Glacial's ice, sea and bed, and the places where a lead's edge crosses the line out from its middle. */
function glacial(seed: number, ragged: number) {
  applyPlanet('ice', seed)
  params.set(seaLeadRagged.def.id, ragged)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), leads = new LeadKeeper()
  leads.sync(data, 1, true)
  const plan = leads.plan, level = seaLevel()
  const bed = (x: number, z: number) => sampler.heightAt(x, z)
  const ices = new LampIces({ seaLeads: () => plan, iceSurfaceLevel: level, renderHeightAt: bed })
  // The ground as the effects ask for it: the ice where there is ice, and the bed in a lead.
  const top = (x: number, z: number) => Math.max(bed(x, z), level)
  const ground = (x: number, z: number) => leadEdgeAt(plan, x, z) < 0 ? bed(x, z) : top(x, z)
  const edges: { x: number; z: number; outX: number; outZ: number }[] = []
  for (let c = 0; c < plan.count; c += 7) {
    const [ax, az, bx, bz] = plan.caps.subarray(c * 5, c * 5 + 4), long = Math.hypot(bx - ax, bz - az)
    const outX = long > 1 ? -(bz - az) / long : 1, outZ = long > 1 ? (bx - ax) / long : 0
    for (let d = 0; d < 200; d += 0.25) {
      const x = (ax + bx) / 2 + outX * d, z = (az + bz) / 2 + outZ * d
      if (leadEdgeAt(plan, x, z) < 0) continue
      // Room for a car on this side: the next lead is well away.
      if (leadEdgeAt(plan, x + outX * 12, z + outZ * 12) > 4.5) edges.push({ x, z, outX, outZ })
      break
    }
  }
  return { data, plan, level, bed, top, ground, ices, edges }
}

/** Lay one lamp's pool, `height` over the ice, facing (dirX, dirZ), and visit points all over it with the light each lets through. */
function lay(world: ReturnType<typeof glacial>, x: number, z: number, height: number, dirX: number, dirZ: number,
  visit: (x: number, y: number, z: number, light: number, away: number) => void, withIce = true) {
  const pools = new GroundPools(2), object = new T.Object3D(), { ices, data } = world
  object.position.set(x, world.level + height - pose.y, z)
  object.rotation.y = Math.atan2(-dirX, -dirZ)
  object.updateMatrixWorld(true)
  try {
    pools.update([{ object, pose, size: 1, strength: 1 }], object.position, world.top, (_x, _z, out) => { out.r = out.g = out.b = 0.5 }, data.cell, -data.size / 2,
      world.ground, undefined, withIce ? (lx, ly, lz, reach) => ices.find(lx, ly, lz, reach) : undefined)
    if (!pools.drawn) return
    const g = pools.mesh.geometry, at = g.getAttribute('position'), strength = g.getAttribute('poolStrength'), edge = g.getAttribute('poolEdge'), index = g.index!, n = 8
    for (let k = 0; k < g.drawRange.count; k += 3) {
      const [a, b, c] = [index.getX(k), index.getX(k + 1), index.getX(k + 2)]
      for (let i = 0; i < n; i++) for (let j = 0; i + j < n; j++) {
        const u = (i + 1 / 3) / n, v = (j + 1 / 3) / n, w = 1 - u - v
        const mix = (f: (i: number) => number) => f(a) * w + f(b) * u + f(c) * v
        const px = mix((q) => at.getX(q)), py = mix((q) => at.getY(q)), pz = mix((q) => at.getZ(q))
        // The shader's own rule (poolMaterial): nothing past the edge, and nothing past the lamp's reach.
        const share = Math.min(1, Math.max(0, (mix((q) => edge.getX(q)) - ICE_CLEAR) / ICE_SOFT))
        const away = Math.hypot(px - x, py - (world.level + height), pz - z)
        if (away < pose.reach) visit(px, py, pz, mix((q) => strength.getX(q)) * share, away)
      }
    }
  } finally { pools.dispose() }
}

describe('headlights at the edge of the sea ice', () => {
  it.each([[14, 1, 0], [1, 1, 0], [14, 0, 1]])('seed %i, raggedness %f, %i worlds over: light the ice up to its edge and no open water', (seed, ragged, over) => {
    const world = glacial(seed, ragged)
    expect(world.edges.length).toBeGreaterThan(3)
    let hung = 0, wet = 0, dipped = 0, dark = 0
    for (const e of world.edges) for (const back of [3, 9]) for (const turn of [0, 0.9, Math.PI / 2]) {
      // From the ice, facing the water straight on, at a slant and along the edge.
      const cos = Math.cos(turn), sin = Math.sin(turn), dx = -e.outX * cos + e.outZ * sin, dz = -e.outZ * cos - e.outX * sin
      const x = e.x + e.outX * back + over * world.data.size, z = e.z + e.outZ * back
      let onIce = 0
      lay(world, x, z, pose.restHeight, dx, dz, (px, py, pz, light) => {
        const truth = leadEdgeAt(world.plan, px, pz)
        if (light > 0) truth < 0 ? wet++ : onIce++
        // The ice is lit right up to its edge only if the sheet has not dipped under it by then.
        if (truth > 0 && py < world.level - 0.01) dipped++
      })
      if (onIce === 0) dark++
      lay(world, x, z, pose.restHeight, dx, dz, (px, _py, pz, light) => { if (light > 0 && leadEdgeAt(world.plan, px, pz) < -0.5) hung++ }, false)
    }
    expect(wet, 'lit places over open water').toBe(0)
    expect(dipped, 'places where the sheet is under the ice').toBe(0)
    expect(dark, 'lamps that light no ice').toBe(0)
    expect(hung, 'without the edge, light hangs over the water: this test can see the fault').toBeGreaterThan(0)
  })

  it('light the ice from a craft over the open water', () => {
    const world = glacial(14, 1)
    let lit = 0, wet = 0
    for (const e of world.edges) lay(world, e.x - e.outX * 4, e.z - e.outZ * 4, pose.restHeight, e.outX, e.outZ, (px, _py, pz, light) => {
      if (light > 0) leadEdgeAt(world.plan, px, pz) < 0 ? wet++ : lit++
    })
    expect(wet).toBe(0)
    expect(lit).toBeGreaterThan(0)
  })

  it('light the bed, and never the ice overhead, from under it', () => {
    const world = glacial(14, 1), e = world.edges[0]
    for (const side of [-6, 6]) {
      const x = e.x + e.outX * side, z = e.z + e.outZ * side, down = world.bed(x, z) + 2 - world.level
      let lit = 0, off = 0
      lay(world, x, z, down, e.outX, e.outZ, (px, py, pz, light) => { if (light > 0) { lit++; off = Math.max(off, Math.abs(py - world.bed(px, pz))) } })
      expect(lit).toBeGreaterThan(0)
      expect(off).toBeLessThan(1.5)
    }
  })

  it('are left as they were far from any edge, and on a sea that is open or wholly frozen', () => {
    const { ices, plan, level, bed } = glacial(14, 1)
    let far: [number, number] | null = null
    for (let x = -1000; x < 1000 && !far; x += 50) for (let z = -1000; z < 1000 && !far; z += 50) if (ices.find(x, level + 1, z, pose.reach) === null) far = [x, z]
    expect(far).not.toBeNull()
    expect(leadEdgeAt(plan, far![0], far![1])).toBeGreaterThan(5)
    const open = new LampIces({ seaLeads: () => plan, iceSurfaceLevel: -Infinity, renderHeightAt: bed })
    const whole = new LampIces({ seaLeads: () => ({ ...plan, count: 0 }), iceSurfaceLevel: level, renderHeightAt: bed })
    const on = [plan.caps[0], level + 1, plan.caps[1], pose.reach] as const
    expect(ices.find(...on)).not.toBeNull()
    expect(open.find(...on)).toBeNull()
    expect(whole.find(...on)).toBeNull()
  })
})
