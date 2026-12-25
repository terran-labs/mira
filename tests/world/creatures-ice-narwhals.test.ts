/**
 * Narwhals in the open leads (#1019).
 *
 * Bugs these catch: a narwhal, its tusk or its tail inside the ice; one passing through the shelf or
 * the bed; a pod squeezed into water too narrow or shallow for it; a jump at a change of act; two
 * players seeing different pods; a round that misses the moments the captures look for.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { PerspectiveCamera, Scene } from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { applyPlanet } from '../../src/world/planets'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { leadEdgeAt, leadPlanOf, planLeads } from '../../src/world/terrain/seaLeads'
import { seaLeadCount, seaLeadLength, seaLeadPools, seaLeadShelf, seaLeadWidth } from '../../shared/seaLeadParams'
import { createIceFauna, iceWorldOf } from '../../src/world/creatures/iceFauna'
import { NARWHAL_MIN_DEPTH, NARWHAL_MIN_OPEN, leadDepthAt, narwhalAt, narwhalBreath, nextNarwhalBlow, planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { newBody, newWhalePose } from '../../src/world/creatures/iceFauna/pose'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
/** A clock time at `u` seconds into the pod's round. */
const BASE = 1_800_000_000
/** The room clock time near BASE at which the pod is `u` seconds into its round (narwhalAt wraps t + offset by the period). */
const clockAt = (pod: { offset: number; period: number }, u: number) => BASE - (((BASE + pod.offset) % pod.period) + pod.period) % pod.period + u
/** Body centre to tusk tip and to the fluke notch at scale 1, metres (the model's half extents). */
const TUSK = 3.8, TAIL = 2.1

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function glacial(seed: number, widths = 1) {
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const sea = seaLevel()
  const leads = planLeads(data, sea, { leads: seaLeadCount.value, pools: seaLeadPools.value, width: seaLeadWidth.value * widths, length: seaLeadLength.value, shelf: seaLeadShelf.value })
  return { data, sea, leads, world: iceWorldOf(data, sampler, sea, undefined, leads) }
}

describe('the narwhal pod lives in water that fits it', () => {
  it('finds the pod beyond the horizon and drops it when the lead closes', () => {
    const { data, leads } = glacial(373048, 2.5)
    const camera = new PerspectiveCamera()
    camera.position.y = 10000
    const game = { scene: new Scene(), camera } as unknown as Game
    const count = () => {
      let found = 0
      forEachWildlife((x, y, z, _r, _b, id) => {
        if (id === 'narwhals' && Number.isFinite(x + y + z)) found++
      })
      return found
    }
    setSeaLeads(true, (x, z) => leadEdgeAt(leads, x, z), null, leads)
    const fauna = createIceFauna({ game, data, sampler: new HeightSampler(data) })
    try {
      expect(count()).toBe(4)
      fauna.update(1)
      expect(fauna.animals().some(a => a.shown)).toBe(false)
      expect(count()).toBe(4)
      // The pod is met where it shows itself, never three metres down or under the ice: at a breath, or at the crossing of tusks.
      const meeting = fauna.nextNarwhalMeeting(BASE)!
      for (const t of [BASE, BASE + 100, BASE + 731, meeting.t - 30]) {
        const at = fauna.whereabouts('narwhal', t)!
        expect(leadEdgeAt(leads, at.x, at.z), `at ${t - BASE}`).toBeLessThan(0)
        expect(at.y, `at ${t - BASE}`).toBeGreaterThan(leads.sea - 1)
      }
      expect(fauna.whereabouts('narwhal', meeting.t - 30)).toMatchObject({ x: meeting.x, z: meeting.z })
      setSeaLeads(false, () => Infinity, null)
      expect(count()).toBe(0)
      expect(fauna.whereabouts('narwhal', BASE)).toBeUndefined()
    } finally {
      fauna.dispose()
      setSeaLeads(false, () => Infinity, null)
    }
  })

  it('on every seed has either a whole pod or none, and wider leads give it a home', () => {
    for (const seed of SEEDS) {
      const { data, leads, world } = glacial(seed)
      const pod = planNarwhals(world, leads, data.cell)
      if (pod) expect(pod.members.length).toBe(4)
    }
    // Wider leads (the giant cracks to come) only add homes.
    const wide = glacial(373048, 2.5)
    expect(planNarwhals(wide.world, wide.leads, wide.data.cell)).not.toBeNull()
  })

  it.each(SEEDS)('seed %i: body, tusk and tail stay in open water, clear of the shelf and the bed, through a whole round', seed => {
    const { data, sea, leads, world } = glacial(seed, 2.5)
    const pod = planNarwhals(world, leads, data.cell)
    if (!pod) return
    const b = newBody(), p = newWhalePose()
    const acts = new Set<string>()
    for (let m = 0; m < pod.members.length; m++) {
      const s = pod.members[m].scale
      let px = NaN, pz = NaN, pyaw = NaN
      const step = 0.1
      for (let t = 0; t < pod.period; t += step) {
        narwhalAt(pod, m, leads, world, data.cell, 1_800_000_000 + t, b, p)
        expect([b.x, b.y, b.z, b.yaw, b.pitch, ...Object.values(p)].every(Number.isFinite)).toBe(true)
        acts.add(b.act)
        // Heading in the horizontal plane: yaw 0 faces +X.
        const hx = Math.cos(b.yaw), hz = -Math.sin(b.yaw), flat = Math.cos(b.pitch)
        for (const reach of [0, TUSK * s * flat, -TAIL * s * flat]) {
          expect(leadEdgeAt(leads, b.x + hx * reach, b.z + hz * reach)).toBeLessThan(-1)
        }
        // Above the shelving ice and the bed under it, and never far out of the water.
        const depth = leadDepthAt(leads, world, b.x, b.z, data.cell)
        expect(b.y - (sea - depth)).toBeGreaterThanOrEqual(1.5 - 1e-6)
        expect(b.y).toBeLessThan(sea)
        // What a 1.5 m/s animal can do: no faster than 3 m/s (the outer lane round a turn, a slow
        // drift to the circle) and no quicker turn than 1.2 rad/s.
        if (Number.isFinite(px)) {
          expect(Math.hypot(b.x - px, b.z - pz), `member ${m} at ${t.toFixed(1)} (${b.act})`).toBeLessThan(3 * step)
          expect(Math.abs(Math.atan2(Math.sin(b.yaw - pyaw), Math.cos(b.yaw - pyaw))), `turn, member ${m} at ${t.toFixed(1)} (${b.act})`).toBeLessThan(1.2 * step)
        }
        px = b.x; pz = b.z; pyaw = b.yaw
      }
    }
    for (const act of ['travel', 'breathe', 'rest', 'tusk']) expect(acts.has(act)).toBe(true)
  })

  it('at an ice edge comes up one after another, twelve seconds apart, lies still for it and never through another', () => {
    // A lead of the usual size with a bend in it, all its ice flat enough to stand on.
    const caps: number[] = [], at = (i: number) => [i * 110 / 6 - 55, 10 * Math.sin(i * 1.1)]
    for (let i = 0; i < 6; i++) caps.push(...at(i), ...at(i + 1), 25 + i % 3)
    const leads = { ...leadPlanOf(caps, 10, 800, 0), shapes: Int32Array.from([0, 6]) }, ice = .15
    const world = { seed: 1, size: 800, ice, ground: (x: number, z: number) => leadEdgeAt(leads, x, z) < 0 ? -30 : ice }
    const pod = planNarwhals(world, leads, 2)!
    expect(pod.edge).not.toBeNull()
    const all = pod.members.map(() => newBody()), poses = pod.members.map(() => newWhalePose())
    const place = (t: number) => { for (let m = 0; m < 4; m++) narwhalAt(pod, m, leads, world, 2, t, all[m], poses[m]) }
    const rest = (t: number) => { const u = (((t + pod.offset) % pod.period) + pod.period) % pod.period; return u > pod.out - 2 && u < pod.out + pod.rest + 2 }
    let turns = 0, blows = 0
    for (let t = BASE; t < BASE + pod.period;) {
      const blow = nextNarwhalBlow(pod, t), next = nextNarwhalBlow(pod, blow.t + .01)
      expect(next.t - blow.t).toBeLessThan(52)
      if (blow.t >= BASE + pod.period) break
      if (!rest(blow.t)) {
        blows++
        place(blow.t)
        expect(all[blow.m].act).toBe('breathe')
        expect(poses[blow.m].blowhole).toBeGreaterThan(.5)
        expect(all[blow.m].y).toBeGreaterThan(-.6)
        const { x, z } = all[blow.m]
        // The others lie close by, the calf comes up a beat after its mother.
        for (const b of all) expect(Math.hypot(b.x - x, b.z - z)).toBeLessThan(4.5)
        if (blow.m === 0) expect(narwhalBreath(pod, 0, blow.t) - narwhalBreath(pod, 3, blow.t)).toBeCloseTo(.8, 5)
        place(blow.t + 1)
        expect(Math.hypot(all[blow.m].x - x, all[blow.m].z - z)).toBeLessThan(.4)
        if (next.t - blow.t < 13) { turns++; expect(next.t - blow.t).toBeCloseTo(12, 5); expect(next.m).toBe((blow.m + 1) % 3) }
      }
      t = blow.t + .01
    }
    // Two rounds of three at every place.
    expect(turns).toBe(blows / 6 * 5)
    // Nobody slides with a still tail, and no adult swims through another.
    const was = all.map(() => ({ x: NaN, z: NaN })), step = .25
    for (let t = BASE; t < BASE + pod.period; t += step) {
      place(t)
      if (rest(t)) { for (const w of was) w.x = NaN; continue }
      for (let m = 0; m < 4; m++) {
        const speed = Math.hypot(all[m].x - was[m].x, all[m].z - was[m].z) / step
        if (all[m].act !== 'breathe' && poses[m].stroke < .2) expect(speed, `member ${m} at ${t - BASE}`).not.toBeGreaterThan(.5)
        was[m].x = all[m].x; was[m].z = all[m].z
      }
      for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) for (let a = -1.5; a <= 1.5; a += .5) for (let b = -1.5; b <= 1.5; b += .5) {
        const p = all[i], q = all[j]
        expect(Math.hypot(p.x + Math.cos(p.yaw) * a - q.x - Math.cos(q.yaw) * b, p.y - q.y, p.z - Math.sin(p.yaw) * a - q.z + Math.sin(q.yaw) * b), `${i} and ${j} at ${t - BASE}`).toBeGreaterThan(.5)
      }
    }
  })

  it('in the middle of a lead breathes abreast with the calf a beat behind and the blowholes clear of the sea', () => {
    const { data, sea, leads, world: open } = glacial(373048, 2.5)
    // Nowhere beside it for a vehicle to stand, so it has no shore.
    const world = { ...open, clear: () => false }
    const pod = planNarwhals(world, leads, data.cell)!
    expect(pod.edge).toBeNull()
    const mother = pod.members[0]
    const b = [newBody(),newBody(),newBody()], p = [newWhalePose(),newWhalePose(),newWhalePose()]
    // Pick an actual breath outside the stop, even if the first one falls in the greeting.
    let together = false
    const start = clockAt(pod,0)
    for (let t = start - (start + mother.breathPhase) % mother.breathEvery; t < start + 3 * pod.period; t += mother.breathEvery) {
      const sample = (dt: number) => {
        for (const [i,m] of [0,1,3].entries()) narwhalAt(pod,m,leads,world,data.cell,t+dt,b[i],p[i])
      }
      sample(3.4)
      if (b[0].act !== 'breathe') continue
      expect(Math.hypot(b[0].x-b[1].x,b[0].z-b[1].z)).toBeLessThan(3)
      expect(Math.cos(b[0].yaw-b[1].yaw)).toBeGreaterThan(.98)
      for (const i of [0,1]) {
        expect(p[i].blowhole).toBeGreaterThan(.5)
        expect(p[i].flipperL).toBeGreaterThan(.5)
        expect(p[i].flipperR).toBeGreaterThan(.5)
        const y = b[i].y + pod.members[i].scale * (1.12*Math.sin(b[i].pitch)+.36*Math.cos(b[i].pitch))
        expect(y).toBeGreaterThan(sea)
      }
      expect(p[2].blowhole).toBe(0)
      sample(4)
      if (b[0].act !== 'breathe') continue
      expect(p[2].blowhole).toBeGreaterThan(.5)
      expect(Math.hypot(b[0].x-b[2].x,b[0].z-b[2].z)).toBeLessThan(3)
      together = true
      break
    }
    expect(together).toBe(true)
  })

  it('greets: at the middle of the tusking the two tusks pass within 0.15 m, and no body comes within a body width of another', () => {
    const { data, leads, world } = glacial(373048, 2.5)
    const pod = planNarwhals(world, leads, data.cell)
    if (!pod) return
    // The middle of the greeting: 23 s into the rest (at rest between the two approaches).
    const t = clockAt(pod, pod.out + 23)
    const bodies = pod.members.map((_, m) => { const b = newBody(), p = newWhalePose(); narwhalAt(pod, m, leads, world, data.cell, t, b, p); return b })
    expect(bodies[0].act).toBe('tusk')
    expect(bodies[1].act).toBe('tusk')
    const tusk = (b: typeof bodies[0], s: number, lx: number) => {
      // Root frame point (lx, 0.017, -0.09) at scale s, turned by pitch about the root's z, then by yaw.
      const x1 = lx * Math.cos(b.pitch) - 0.017 * Math.sin(b.pitch), y1 = lx * Math.sin(b.pitch) + 0.017 * Math.cos(b.pitch), z1 = -0.09
      return [b.x + (x1 * Math.cos(b.yaw) + z1 * Math.sin(b.yaw)) * s, b.y + y1 * s, b.z + (-x1 * Math.sin(b.yaw) + z1 * Math.cos(b.yaw)) * s]
    }
    let closest = Infinity
    for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) {
      const a = tusk(bodies[0], pod.members[0].scale, 1.56 + 2.11 * i / 40), c = tusk(bodies[1], pod.members[1].scale, 1.56 + 2.11 * j / 40)
      closest = Math.min(closest, Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]))
    }
    expect(closest).toBeLessThan(0.15)
    // Both eyes soften and the shafts rest against one another instead of jabbing through.
    expect(closest).toBeGreaterThan(.025)
    for (const i of [0,1]) {
      const held = newBody(), pose = newWhalePose()
      narwhalAt(pod,i,leads,world,data.cell,t+.5,held,pose)
      expect(pose.blink).toBeGreaterThan(.25)
      expect(pose.blink).toBeLessThan(.75)
      expect(Math.hypot(held.x-bodies[i].x,held.y-bodies[i].y,held.z-bodies[i].z)).toBeLessThan(.01)
    }
    for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
      expect(Math.hypot(bodies[i].x - bodies[j].x, bodies[i].z - bodies[j].z)).toBeGreaterThan(2.1)
    }
  })

  it('never takes a run narrower or shallower than the pod needs, and plans the same pod twice', () => {
    const { data, leads, world } = glacial(373048, 2.5)
    const pod = planNarwhals(world, leads, data.cell)
    if (!pod) return
    // By its own line in the middle of the lead; along a shore it lies nearer the ice.
    const middle = planNarwhals({ ...world, clear: () => false }, leads, data.cell)!
    for (let i = 0; i < pod.line.length / 2; i++) expect(leadEdgeAt(leads, pod.line[i * 2], pod.line[i * 2 + 1])).toBeLessThan(-11)
    for (let i = 0; i < middle.line.length / 2; i++) {
      const x = middle.line[i * 2], z = middle.line[i * 2 + 1]
      expect(leadEdgeAt(leads, x, z)).toBeLessThan(-(NARWHAL_MIN_OPEN + leads.shelf) + 1e-6)
      expect(leadDepthAt(leads, world, x, z, data.cell)).toBeGreaterThan(NARWHAL_MIN_DEPTH - 1)
    }
    const again = glacial(373048, 2.5)
    expect(JSON.stringify(planNarwhals(again.world, again.leads, again.data.cell))).toBe(JSON.stringify(pod))
  })

  it('has no pod with no leads', () => {
    const { data, sea, world } = glacial(373048)
    const none = planLeads(data, sea, { leads: 0, pools: 0, width: 18, length: 240, shelf: 10 })
    expect(planNarwhals(world, none, data.cell)).toBeNull()
  })
})
