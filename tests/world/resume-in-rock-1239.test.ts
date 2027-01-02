/**
 * A save that comes back where a meadow rock has grown (#1239). What a player would hit: they park
 * against a low old rock, reload into the new version, and come back inside the taller one. A rock's
 * collider is a hollow surface that does not push a vehicle out of its middle, so they have to break
 * out through the wall. And the other way about: a vehicle parked beside a rock or on top of one being
 * moved for no reason.
 *
 * Where stone stands is read from the physics engine's own rays against the rocks' own colliders,
 * not from the code that finds the way out.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Quaternion, Scene, Vector3 } from 'three/webgpu'
import { worldSeed } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { headingOf } from '../../src/core/worldEntry'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { composeBands } from '../../src/world/terrain/alpineCliffs/bands'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { generateTerrain } from '../../src/world/terrain/generate'
import { DEFAULT_OUTCROP_RECIPES, plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { clearOfRocks } from '../../src/world/terrain/rockClearance'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { hullOf } from '../../src/world/terrain/seaShaft'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'

/** The owner's world of 24 December 2026, and one of the first Alpine revision, whose lone rocks grow with #1169. */
const WORLDS = [{ seed: 853714, revision: 2 }, { seed: 349433, revision: 1 }]
const FACING = 0.7
/** A person's walking pace, m/s: a vehicle set down beside a rock settles on its springs and no more. */
const WALKING_PACE = 1.4

beforeAll(async () => {
  await initPhysics()
  // The resume listens on the page, and the physics engine reads the page's clock on every step.
  vi.stubGlobal('window', Object.assign(new EventTarget(), { performance })); vi.stubGlobal('document', new EventTarget())
})
afterAll(() => { vi.unstubAllGlobals(); applyPlanet('volcanic', 1, { nameSeed: 0 }) })

it.for(WORLDS)('sets a vehicle saved where a meadow rock now stands down beside it, able to drive off, and moves no other: seed $seed, revision $revision', { timeout: 240_000 }, ({ seed, revision }, { skip }) => {
  applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
  snapSeaLevel()
  const data = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: revision }), sampler = new HeightSampler(data)
  const over = (k: { x: number; z: number; topY: number }) => k.topY - sampler.heightAt(k.x, k.z)
  const knobs = composeBands(sampler, plantAlpineOutcroppings(data, sampler)).filter(it => it.variant).sort((a, b) => over(b) - over(a))
  if (revision === 1 && !knobs.length) skip('the oldest Alpine worlds have no meadow rocks until #1169')
  expect(knobs.length, 'meadow rocks on this world').toBeGreaterThan(0)

  // The tallest.
  for (const knob of knobs.slice(0, 1)) {
    const name = `the rock at (${knob.x.toFixed(0)}, ${knob.z.toFixed(0)})`
    const sim = createWorld(9.81), scene = new Scene()
    const ground = createTerrainCollider(sim, data, knob.x, knob.z)
    const rocks = new TerrainOutcroppings(scene, sim, sampler, new PerspectiveCamera(), DEFAULT_OUTCROP_RECIPES, true)
    rocks.syncColliders(knob.x, knob.z)
    /** A pool two metres deep and six across, once there is one. */
    let pool: { x: number; z: number } | undefined
    // As ProceduralTerrain answers them.
    const terrain = {
      size: data.size, wrapSize: data.size,
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      liquidHeightAt: (x: number, z: number) => pool && Math.hypot(x - pool.x, z - pool.z) < 3 ? sampler.heightAt(x, z) + 2 : -Infinity,
      normalAt: (x: number, z: number, out: Vector3) => sampler.normalAt(x, z, out),
      spawnPoint: () => ({ position: new Vector3(knob.x, knob.topY + 5, knob.z), heading: 0 }),
      staticObstacles: () => rocks.obstacles(),
      rocksNear: (x: number, z: number, reach: number) => rocks.rocksNear(x, z, reach),
      dispose() {},
    } as unknown as Terrain
    const game = { world: sim, scene, tick: 0, input: { state: emptyInput() } } as unknown as Game
    const buggy = new MiraBuggy(game, terrain, new Vector3(knob.x, knob.topY + 40, knob.z), 0)
    const hull = hullOf(buggy.body), rest = buggy.restHeight(), upright = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), FACING)
    const step = () => { buggy.fixedUpdate(FIXED_DT); sim.step(); buggy.postPhysics(FIXED_DT) }
    step()
    /**
     * How far stone stands over the ground at (x, z), metres; under 0 where there is none. The highest
     * of three rays a centimetre or two apart: a rock's mesh has a seam running straight downhill from
     * its middle, and one ray along it can slip between two triangles.
     */
    const stone = (x: number, z: number) => {
      const from = knob.topY + 60
      let top = -Infinity
      for (const [dx, dz] of [[0, 0], [0.013, 0.007], [-0.008, 0.011]]) {
        const hit = sim.castRay(new RAPIER.Ray({ x: x + dx, y: from, z: z + dz }, { x: 0, y: -1, z: 0 }), 400, true,
          undefined, undefined, undefined, undefined, collider => collider.handle !== ground.handle && collider.parent() === null)
        if (hit) top = Math.max(top, from - hit.timeOfImpact)
      }
      return top - sampler.heightAt(x, z)
    }
    /** The most stone standing anywhere under the upright hull at (x, z). */
    const under = (x: number, z: number) => {
      const fx = -Math.sin(FACING), fz = -Math.cos(FACING)
      let most = -Infinity
      for (let u = -1; u <= 1; u += 0.1) for (let v = -1; v <= 1; v += 0.1) {
        most = Math.max(most, stone(x + fx * hull.halfLength * u - fz * hull.halfWidth * v, z + fz * hull.halfLength * u + fx * hull.halfWidth * v))
      }
      return most
    }
    const resume = (p: number[], q: { x: number; y: number; z: number; w: number } = upright, v = [0, 0, 0], w = [0, 0, 0]) => {
      const saved: ResumeSnapshot = {
        version: 1, savedAt: Date.now(), room: 'lobby', seed: worldSeed.value, wasHost: true, world: {}, kind: 'buggy',
        colors: { body: '#123456', accent: '#abcdef' }, p, q: [q.x, q.y, q.z, q.w], v, w,
        wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
      }
      const session = new ResumeSession({ game, terrain, player: buggy, room: 'lobby', saved, storage: { setItem: () => {} }, toast: () => {} })
      try { expect(session.restoreOnEntry(true), `${name}: resumed`).toBe(true) } finally { session.dispose() }
      return { ...buggy.body.translation() }
    }
    /** Hold the pedal: the farthest it gets and the fastest it goes. */
    const run = (seconds: number, pedal: number) => {
      const from = buggy.body.translation()
      let fastest = 0, farthest = 0
      for (let i = 0; i < Math.round(seconds / FIXED_DT); i++) {
        // A local vehicle takes its pedals from the page's input on every step.
        game.input.state.y = pedal
        step()
        const p = buggy.body.translation(), v = buggy.body.linvel()
        expect(Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)).toBe(true)
        fastest = Math.max(fastest, Math.hypot(v.x, v.y, v.z)); farthest = Math.max(farthest, Math.hypot(p.x - from.x, p.z - from.z))
      }
      game.input.state.y = 0
      return { fastest, farthest }
    }
    try {
      const down = [Math.sin(knob.yaw), Math.cos(knob.yaw)]
      let side = 0
      while (stone(knob.x + down[0] * (side + 0.25), knob.z + down[1] * (side + 0.25)) > rest + 0.3) side += 0.25
      // On the ground under its middle, on the low heap that used to stand there, and downhill as
      // near the new rock's face as a vehicle's middle can be and still be inside it.
      for (const [spot, out, heap] of [['its middle', 0, 0], ['the top of the old heap', 0, 1], ['just inside its face', side, 0]] as const) {
        const x = knob.x + down[0] * out, z = knob.z + down[1] * out, y = sampler.heightAt(x, z) + rest + heap
        expect(stone(x, z), `${name}, ${spot}: the saved spot is inside it`).toBeGreaterThan(rest + heap)
        const began = performance.now(), put = resume([x, y, z]), took = performance.now() - began, move = Math.hypot(put.x - x, put.z - z)
        console.info(`[1239] ${name}, ${spot}: moved ${move.toFixed(2)} m in ${took.toFixed(0)} ms, most stone under the hull ${under(put.x, put.z).toFixed(2)} m over the ground`)
        expect(under(put.x, put.z), `${name}, ${spot}: set down with no stone under it`).toBeLessThan(0.1)
        expect(put.y - sampler.heightAt(put.x, put.z), `${name}, ${spot}: on the ground`).toBeCloseTo(rest, 3)
        expect(headingOf(buggy.body.rotation()), `${name}, ${spot}: facing the same way`).toBeCloseTo(FACING, 4)

        const idle = run(4, 0), r = { ...buggy.body.rotation() }, slope = sampler.normalAt(put.x, put.z, new Vector3())
        const up = new Vector3(0, 1, 0).applyQuaternion(new Quaternion(r.x, r.y, r.z, r.w)).dot(slope)
        console.info(`[1239] ${name}, ${spot}: over 4 s fastest ${idle.fastest.toFixed(2)} m/s, farthest ${idle.farthest.toFixed(2)} m, up ${up.toFixed(3)} to the slope`)
        expect(idle.fastest, `${name}, ${spot}: never faster than walking pace`).toBeLessThan(WALKING_PACE)
        expect(up, `${name}, ${spot}: on its wheels`).toBeGreaterThan(0.9)

        // Where it now stands is outside the rock: saved again there, moving, it comes back exactly.
        const at = buggy.body.translation(), p = [at.x, at.y, at.z], v = [3, 1, -2], w = [0, 0.5, 0]
        const back = resume(p, r, v, w), speed = buggy.body.linvel()
        expect([back.x, back.y, back.z], `${name}, ${spot}: beside the rock it comes back exactly`).toEqual(p)
        expect([speed.x, speed.y, speed.z]).toEqual(v)

        resume(p, r)
        const forward = run(3, 1)
        resume(p, r)
        const back3 = run(3, -1)
        console.info(`[1239] ${name}, ${spot}: drives ${forward.farthest.toFixed(1)} m forward or ${back3.farthest.toFixed(1)} m back in 3 s`)
        expect(Math.max(forward.farthest, back3.farthest), `${name}, ${spot}: drives off`).toBeGreaterThan(2 * hull.halfLength)
      }

      // Parked on top of the rock, and close against it with its middle just clear: neither is moved.
      const top = sampler.heightAt(knob.x, knob.z) + stone(knob.x, knob.z)
      let edge = 0
      while (stone(knob.x + down[0] * edge, knob.z + down[1] * edge) > 0) edge += 0.25
      const ex = knob.x + down[0] * edge, ez = knob.z + down[1] * edge
      console.info(`[1239] ${name}: a middle is inside it to ${side.toFixed(2)} m downhill, and its foot is at ${edge.toFixed(2)} m`)
      for (const [where, p] of [['on top', [knob.x, top + rest, knob.z]], ['against its foot', [ex, sampler.heightAt(ex, ez) + rest, ez]]] as [string, number[]][]) {
        const back = resume(p)
        expect([back.x, back.y, back.z], `${name}: ${where} it comes back exactly`).toEqual(p.map(Math.fround))
      }

      // Water where it was first set down: it is put on dry land instead.
      const parked = [knob.x, sampler.heightAt(knob.x, knob.z) + rest, knob.z], first = resume(parked)
      pool = { x: first.x, z: first.z }
      const second = resume(parked)
      pool = undefined
      console.info(`[1239] ${name}: with a pool there, moved ${Math.hypot(second.x - knob.x, second.z - knob.z).toFixed(2)} m`)
      expect(Math.hypot(second.x - first.x, second.z - first.z), `${name}: out of the pool`).toBeGreaterThanOrEqual(3)
      expect(under(second.x, second.z), `${name}: and still with no stone under it`).toBeLessThan(0.1)

      // In a cave under the rock: the shell is open at its buried foot, and the vehicle is not in it.
      expect(clearOfRocks(buggy.body, terrain, { x: knob.x, y: sampler.heightAt(knob.x, knob.z) - 3, z: knob.z }, FACING, (x, z) => ({ x, y: 0, z })),
        `${name}: a vehicle under the ground stays there`).toBeNull()
    } finally {
      buggy.dispose()
      sim.free()
    }
  }
})
