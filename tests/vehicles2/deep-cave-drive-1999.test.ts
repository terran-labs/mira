/**
 * The great cave of #1999 driven by real vehicles on its own collider: in from the sink, along the gallery, down the ramp, round the
 * hall and out again; off the land into the open shaft; and off the ledge badly, at every pace and angle. The prototype first had
 * holes in the ledge's face, because the mesher dropped all rock below a place's highest floor: cars slipped into the rock there and
 * the ground guard carried one up through 60 m of hill. So no run may need the guard, and no bad jump may hold a car for good.
 */
import * as THREE from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { Input } from '../../src/core/Input'
import { GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import { type CaveFrame, floorAt, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { layTrial } from '../../src/world/terrain/caves/deep/deepPlacement'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { harness } from './harness'

beforeAll(initPhysics)

type Line = [s: number, t: number][]

/** A cave that runs south, as the mouths of the new Fire land do. Null: the trial's own, which runs east. */
const SOUTH: CaveFrame = { x: 560, z: 540, dirX: 0, dirZ: 1 }

function ride(kind: VehicleKind, config: number, mouth: CaveFrame | null) {
  applyPlanet('volcanic', 255104, { nameSeed: 1 })
  const data = generateTerrain(255104, { ...currentTerrainSettings(), caves: 1, landlocked: 1, deepCave: mouth ? 0 : 1 })
  if (mouth) layTrial(data, mouth)
  sealSeam(data)
  applyRealHoleOpenings(data)
  const ground = new HeightSampler(data), c = data.caverns!.find(k => k.deep)!, plan = c.deep!, h = harness(9.81, false)
  createTerrainColliders(h.world, data, c.centreX, c.centreZ)
  const { collider } = buildCavernVolume(data, c, 1)
  h.world.createCollider(RAPIER.ColliderDesc.trimesh(collider.vertices, collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setTranslation(c.centreX, 0, c.centreZ))
  Object.assign(h.terrain, {
    size: data.size,
    heightAt: (x: number, z: number) => ground.heightAt(x, z),
    supportBelow: (x: number, y: number, z: number) => supportBelowAt(data, x, y, z, ground.heightAt(x, z)).y,
    guardSupport: (x: number, y: number, z: number) => supportBelowAt(data, x, y, z, ground.heightAt(x, z), true),
    normalAt: (x: number, z: number, out: THREE.Vector3) => ground.normalAt(x, z, out),
    liquidHeightAt: () => -Infinity, liquidKindAt: () => null,
  })
  const place = (s: number, t: number, y: number) => { const { x, z } = toWorld(c, s, t, { x: 0, z: 0 }); return new THREE.Vector3(x, y, z) }
  const input = new Input(new EventTarget() as unknown as Window), game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0
  const v = createVehicle(h.game, h.terrain, kind, place(-20, 0, c.y + 2), 0, config, false)
  v.isLocal = true
  /** Its heading in the cave's own frame: 0 along t, a quarter turn along s. */
  const forward = () => { const q = v.body.rotation(), x = -2 * (q.x * q.z + q.w * q.y), z = -(1 - 2 * (q.x * q.x + q.y * q.y)); return Math.atan2(x * c.dirX + z * c.dirZ, z * c.dirX - x * c.dirZ) }
  const zero = forward()
  const at = () => { const p = v.body.translation(); return { ...toLocal(c, p.x, p.z, { s: 0, t: 0 }), y: p.y } }
  const speed = () => { const q = v.body.linvel(); return Math.hypot(q.x, q.y, q.z) }
  const step = (n = 1) => { for (let i = 0; i < n; i++) { h.step(v); game.time += 1 / 50 } }
  const put = (s: number, t: number, heading: number, y = floorAt(c, s, t) + 1.2) => {
    input.state.x = input.state.y = 0
    v.teleport(place(s, t, y), heading - zero)
    v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  }
  /** Follows corners at a careful pace. The corner it came to, and how often it was under the floor. */
  const follow = (line: Line, pace: number): { left: number; under: number } => {
    let i = 0, under = 0
    for (let n = 0; n < 60 * 50; n++) {
      const p = at()
      while (i < line.length && Math.hypot(line[i][0] - p.s, line[i][1] - p.t) < 8) i++
      if (i >= line.length) break
      const turn = Math.atan2(line[i][0] - p.s, line[i][1] - p.t) - forward(), on = v.wheelsGrounded > 0, sp = speed()
      input.state.x = on ? Math.max(-1, Math.min(1, -2.5 * Math.atan2(Math.sin(turn), Math.cos(turn)))) : 0
      input.state.y = !on ? 0 : sp < pace ? 1 : sp > pace * 1.35 ? -0.5 : 0
      step()
      const q = at()
      if (q.s > 4 && q.y < floorAt(c, q.s, q.t) - 1) under++
    }
    input.state.x = input.state.y = 0
    return { left: line.length - i, under }
  }
  const way = (name: string): Line => plan.ways.find(w => w.name === name)!.nodes.filter((_, i, all) => i % 3 === 0 || i === all.length - 1).map(n => [n.s, n.t])
  /** The furthest it gets from where it stands in six seconds of one pedal. */
  const gets = (pedal: number) => {
    const from = at(); let far = 0
    for (let i = 0; i < 300; i++) { input.state.y = pedal; step(); const p = at(); far = Math.max(far, Math.hypot(p.s - from.s, p.t - from.t)) }
    input.state.y = 0
    return far
  }
  /** Sent off the way it points at this pace. */
  const send = (pace: number) => { const f = forward(), ds = pace * Math.sin(f), dt = pace * Math.cos(f); v.body.setLinvel({ x: ds * c.dirX - dt * c.dirZ, y: 0, z: ds * c.dirZ + dt * c.dirX }, true) }
  return { c, plan, v, input, at, step, put, follow, way, gets, send }
}

describe('the great cave of 255104', () => {
  // The widest thing a player drives, and a small light one.
  for (const [kind, config, name, mouth] of [['cyber', 3, 'Leviathan', null], ['buggy', 0, 'Buggy', SOUTH]] as const) {
    it(`lets a ${name} in, round its hall and out, and out of its shaft`, () => {
      const r = ride(kind, config, mouth), gallery = r.way('gallery'), ramp = r.way('ramp of water'), round = r.way('round of water').slice(0, -1), door = r.way('door of the still pool')
      r.put(-22, 0, Math.PI / 2); r.step(60)
      const runs = {
        gallery: r.follow(gallery, 10), ramp: r.follow([[116, -44], ...ramp.slice(1)], 8),
        round: r.follow([[222, -52], ...round], 12),
        'ramp up': (r.put(216, -66, -Math.PI / 2), r.step(60), r.follow([...ramp].reverse(), 9)),
        out: r.follow([[116, -40], ...[...gallery].reverse(), [-20, 0]], 10),
        // To the place beside the still pool, through its deepest part and out again by the way it came.
        still: (r.put(150, -28, -Math.PI / 4), r.step(60), r.follow([...door, [115, 28], [122, 36], [132, 36], ...[...door].reverse(), [150, -28]], 8)),
        // Off the land into the open shaft, onto the bed of the pool, and up its beach.
        shaft: (r.put(r.c.skylights![0].s - 2, r.c.skylights![0].t, Math.PI / 2, r.c.skylights![0].rimY + 3), r.step(600), r.follow([[190, -38], [176, -36], [160, -36], [145, -36]], 9)),
      }
      for (const [what, run] of Object.entries(runs)) expect(run, what).toEqual({ left: 0, under: 0 })
      expect(r.v.groundGuardHits).toBe(0)
    }, 60_000)

    it(`holds no ${name} that leaves the ledge badly`, () => {
      const r = ride(kind, config, mouth), held: string[] = []
      for (const pace of [2, 4, 6, 8, 10, 12, 15, 30]) for (const turn of pace > 15 ? [0] : [0, 0.5, -0.5]) {
        r.put(117, -37 + 3 * Math.sign(turn), Math.atan2(Math.cos(turn), Math.sin(turn))); r.step(40)
        r.send(pace)
        for (let i = 0; i < 500; i++) {
          const p = r.at(), q = r.v.body.linvel()
          r.input.state.y = p.s < 128 && p.y > r.c.y - 7 && Math.hypot(q.x, q.z) < pace ? 0.6 : 0
          r.step()
        }
        if (r.gets(1) < 5 && r.gets(-1) < 5) held.push(`${pace} m/s, turned ${turn}: ${JSON.stringify(r.at())}`)
      }
      expect(held).toEqual([])
      expect(r.v.groundGuardHits).toBe(0)
    }, 60_000)
  }
})
