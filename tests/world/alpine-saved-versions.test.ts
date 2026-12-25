/**
 * A vehicle saved on an Alpine world from before Sierra reloads on the ground, whatever has
 * become of the ground under it.
 *
 * Bug this catches: a change to terrain code moves the ground of a saved world, and a vehicle
 * parked there reloads buried in rock, or is left hanging and dropped through the world, or is
 * sent to a spawn pad. Better terrain reaches worlds already saved (the owner, 24 December 2026,
 * #1054), so the ground under a saved vehicle may rise or fall, and what must stay true is the
 * reload: the vehicle resumes at the same x and z, on the ground or on the liquid now over it,
 * never under either, and it is on the ground a few seconds later with every value finite
 * (src/core/resume.ts; #968 holds the same for every vehicle kind on a flat floor in
 * tests/vehicles2/no-reset.test.ts).
 *
 * This file used to pin a checksum of the whole height field for seeds 1 and 373048 at relief
 * 0 to 3. A checksum fails on every change to old ground, the wanted ones with the faults: the
 * monument approach's junction fix (#1060) moved the ground beside the network road at the
 * approach's mouth on six of the eight, by design. So the checksums are gone and the reload is
 * held where that ground moved and at the places a player parks.
 *
 * Worlds: seeds 1 and 373048 at relief 0 to 3, the eight worlds and settings the checksums were
 * taken on: every relief a world was saved on before relief 4, today's Sierra. Relief 3 is the
 * earlier Sierra landscape (glacialBasin.ts: isSierra is true of relief 3 and 4). On these
 * settings it has no roads and no monument (printed on 24 December 2026), so on its two worlds
 * only the arrival pad's edge and the flooded hollow are held.
 *
 * The old ground itself is not kept anywhere to load. Today's ground taken as having moved 3 m
 * either way under the saved vehicle stands in for it: what the reload must survive is a
 * difference between the saved height and the ground now there, whichever of the two moved.
 * "Never falling" is read as: on the ground four seconds after the reload, with no rescue net
 * fired and no spawn pad asked for.
 *
 * Three things can lift a vehicle saved under today's ground, and only the first is the reload
 * doing its job:
 *  1. The re-seat (src/core/resume.ts, groundRoseOver and reseatPosition): the same x and z on
 *     the surface now there, at the vehicle's rest height, upright and still. This is what the
 *     test holds, by "not under the ground" and "seated on the surface that rose over it".
 *  2. The ground guard (src/vehicles/Vehicle.ts, guardGround), which runs after every step and
 *     says nothing: it puts a body whose centre is under the ground back with its centre 0.35 m
 *     over it. Without the re-seat it still acts, so the vehicle is not left 3 m down; it is
 *     left sunk to its belly, its wheels' rest line 0.34 m under the ground for the Buggy. The
 *     test reads that as a fault. Shown on 24 December 2026 by making groundRoseOver return
 *     false in a scratch copy: all eight worlds failed, first with "the arrival pad's edge,
 *     saved 3 m under it: resumed 0.34 m under the ground".
 *  3. The underground rescue (Vehicle.ts, the local safety net): a centre over half a metre
 *     under the ground with no collider below it is thrown 3 m over the ground and logged. Any
 *     rescue is a fault here, by "a rescue net fired".
 *
 * Places on each: the arrival pad's edge, the middle of the climbing road, the junction of the
 * monument's road and 8 m up that road from it, and a hollow taken as flooded 2 m deep (the
 * liquid's surface is then the seat).
 *
 * And the places the roads' rebuilding moved (#1009, 24 December 2026). The outer roads are now
 * planned from the ground and the monument's road is routed over it, so on a saved world the
 * monument stands about a kilometre from where it stood and the old roads are gone. A player may
 * have saved anywhere on what was there, so on the six worlds that had a monument a vehicle is
 * also saved at the old monument site, at the middle of the old straight approach, at the middle
 * of an old outer approach (OLD_PLACES: no code can compute these any more), and inside the new
 * monument's footprint, read from the world. That last one is saved on the ground the monument
 * now stands on: this test's world is the height field alone and has no monument stone in it.
 * What a vehicle resumed inside a solid does is a separate rule (a re-seat that counts the solid
 * as ground, #830) and is not held here. At each place a Buggy is saved
 * three ways: resting on today's ground; 3 m under it (the ground has since risen); and 3 m over
 * it (the ground has since fallen). Each is reloaded through the game's own resume.
 *
 * Those worlds had no space base, so none is built here (`spaceBases: 0`, #1119): a base grades
 * the ground it stands on, and these places are read on the ground without one.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { worldSeed } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { onRescue, type RescueCause } from '../../src/core/rescueLog'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { createVehicle } from '../../src/vehicles'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { harness } from '../vehicles2/harness'

beforeAll(async () => {
  await initPhysics()
  // Rapier reads its clock from the global object, which it looks for once, at its first step, and
  // takes `window` where there is one. Each test below stands a bare EventTarget in for `window`
  // (the resume session listens on it), so a first step taken after that finds a global with no
  // `performance` and the step traps ("RuntimeError: unreachable"). One step of an empty world
  // here settles the lookup on the real global first, as the earlier tests of
  // tests/vehicles2/no-reset.test.ts happen to do for its resume test.
  harness(9.81, false)
})
afterEach(() => { vi.unstubAllGlobals() })

const SAVED: ReadonlyArray<[seed: number, relief: number]> = [[1, 0], [1, 1], [1, 2], [1, 3], [373048, 0], [373048, 1], [373048, 2], [373048, 3]]
/** How far the ground is taken to have risen or fallen under a saved vehicle, metres. */
const MOVED = 3
/** Depth of the hollow taken as flooded, metres. */
const FLOOD = 2

interface Place { name: string; x: number; z: number; flooded?: boolean }

/**
 * Where the monument, the middle of its straight approach and the middle of an outer approach
 * stood on these worlds before the roads were rebuilt, x and z. Printed by
 * tools/saved-world-old-places.ts at commit 607626107, the last that could build both; that tool
 * went with the code it read. Relief 0, 1 and 2 share a seed's places. Relief 3 had no roads and
 * no monument.
 */
const OLD_PLACES: Readonly<Record<number, { site: [number, number]; approach: [number, number]; outer: [number, number] }>> = {
  1: { site: [571.9, -244.1], approach: [544.6, -216.6], outer: [314.9, -729.3] },
  373048: { site: [-682.8, -679.9], approach: [-602.9, -596.8], outer: [505.9, -274.4] },
}

/** The places a vehicle is saved at on one world. */
function places(data: TerrainData, ground: HeightSampler, seed: number): Place[] {
  const out: Place[] = []
  const pad = data.layout.spawns[0]
  if (pad) out.push({ name: 'the arrival pad\'s edge', x: pad.x + 12, z: pad.z })
  const climb = data.roads.find(road => road.kind === 'volcano')
  if (climb) { const p = climb.points[climb.points.length >> 1]; out.push({ name: 'the middle of the climbing road', x: p.x, z: p.z }) }
  const approach = data.monumentRoad && data.monumentRoad.road >= 0 ? data.roads[data.monumentRoad.road] : undefined
  if (approach && approach.points.length > 3) {
    const [a, , b] = approach.points
    out.push({ name: 'the junction of the monument\'s road', x: a.x, z: a.z }, { name: '8 m up the monument\'s road', x: b.x, z: b.z })
  }
  // What stood here before the roads were rebuilt, on the worlds that have a monument.
  const old = data.monument ? OLD_PLACES[seed] : undefined
  if (old && data.monument) {
    out.push(
      { name: 'the old monument site', x: old.site[0], z: old.site[1] },
      { name: 'the middle of the old straight approach', x: old.approach[0], z: old.approach[1] },
      { name: 'the middle of an old outer approach', x: old.outer[0], z: old.outer[1] },
      { name: 'inside the new monument\'s footprint (its ground: no stone in this world)', x: data.monument.x + data.monument.radius * 0.5, z: data.monument.z },
    )
  }
  // The lowest of a ring of points round the pad stands for a hollow that has since flooded.
  if (pad) {
    let low: Place | null = null, lowY = Infinity
    for (let k = 0; k < 16; k++) {
      const x = pad.x + Math.cos(k * Math.PI / 8) * 90, z = pad.z + Math.sin(k * Math.PI / 8) * 90, y = ground.heightAt(x, z)
      if (y < lowY) { lowY = y; low = { name: 'a hollow since flooded', x, z, flooded: true } }
    }
    if (low) out.push(low)
  }
  return out
}

describe('a vehicle saved on an Alpine world from before Sierra reloads on the ground', () => {
  let approaches = 0
  it.each(SAVED)('seed %i relief %i', (seed, relief) => {
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const data = generateTerrain(seed, { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: relief, spaceBases: 0 })
    sealSeam(data)
    const ground = new HeightSampler(data)
    if (data.monumentRoad && data.monumentRoad.road >= 0) approaches++
    const faults: string[] = []
    for (const place of places(data, ground, seed)) {
      const floor = ground.heightAt(place.x, place.z)
      const liquid = place.flooded ? floor + FLOOD : -Infinity
      const surface = Math.max(floor, liquid)
      for (const [state, lift] of [['resting on today\'s ground', 0], [`saved ${MOVED} m under it`, -MOVED], [`saved ${MOVED} m over it`, MOVED]] as const) {
        const where = `seed ${seed} relief ${relief}, ${place.name}, ${state}`
        const h = harness(9.81, false)
        createTerrainCollider(h.world, data, place.x, place.z)
        const terrain = h.terrain as unknown as Record<string, unknown>
        terrain.size = data.size
        terrain.heightAt = (x: number, z: number) => ground.heightAt(x, z)
        terrain.normalAt = (x: number, z: number, out: THREE.Vector3) => ground.normalAt(x, z, out)
        terrain.liquidHeightAt = (x: number, z: number) => place.flooded && Math.hypot(x - place.x, z - place.z) < 40 ? liquid : -Infinity
        terrain.liquidKindAt = (x: number, z: number) => place.flooded && Math.hypot(x - place.x, z - place.z) < 40 ? 'water' : null
        // No pad: from here on, asking for one is the bug.
        const padAsked = vi.fn(() => ({ position: new THREE.Vector3(0, 2, 0), heading: 0 }))
        terrain.spawnPoint = padAsked; terrain.materializationPoint = padAsked
        const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(place.x, surface + 2, place.z))
        v.isLocal = true
        const rest = v.restHeight()
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.7)
        const saved: ResumeSnapshot = {
          version: 1, savedAt: Date.now(), room: 'lobby', seed: worldSeed.value, wasHost: true, world: {}, kind: 'buggy',
          colors: { body: '#123456', accent: '#abcdef' }, p: [place.x, surface + rest + lift, place.z], q: [q.x, q.y, q.z, q.w], v: [0, 0, 0], w: [0, 0, 0],
          wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
        }
        const session = new ResumeSession({ game: h.game as unknown as Game, terrain: h.terrain, player: v, room: 'lobby', saved, storage: { setItem: () => {} }, toast: () => {} })
        const rescues: RescueCause[] = [], off = onRescue(cause => rescues.push(cause))
        try {
          if (!session.restoreOnEntry(true)) { faults.push(`${where}: the reload did not resume the saved spot`); continue }
          const at = v.body.translation()
          if (![at.x, at.y, at.z].every(Number.isFinite)) { faults.push(`${where}: resumed at a position that is not a number`); continue }
          if (Math.hypot(at.x - place.x, at.z - place.z) > 0.01) faults.push(`${where}: resumed ${Math.hypot(at.x - place.x, at.z - place.z).toFixed(2)} m from where it was saved`)
          if (at.y - rest < surface - 0.05) faults.push(`${where}: resumed ${(surface - (at.y - rest)).toFixed(2)} m under the ${place.flooded ? 'liquid\'s surface' : 'ground'}`)
          if (lift < 0 && Math.abs(at.y - rest - surface) > 0.05) faults.push(`${where}: not seated on the surface that rose over it (${(at.y - rest - surface).toFixed(2)} m off)`)
          for (let i = 0; i < 200; i++) h.step(v)
          const after = v.body.translation(), vel = v.body.linvel(), r = v.body.rotation()
          if (![after.x, after.y, after.z, vel.x, vel.y, vel.z, r.x, r.y, r.z, r.w].every(Number.isFinite)) { faults.push(`${where}: a value that is not a number four seconds on`); continue }
          if (rescues.length) faults.push(`${where}: a rescue net fired (${rescues.join(', ')})`)
          if (padAsked.mock.calls.length) faults.push(`${where}: sent to a spawn pad`)
          // Four seconds on it is on the ground it stands over: not under it, and not still in the air.
          // (A flooded hollow is the liquid's to float or sink it in; only the reload's seat is held there.)
          if (!place.flooded) {
            const over = after.y - rest - ground.heightAt(after.x, after.z)
            if (over < -0.5) faults.push(`${where}: ${(-over).toFixed(2)} m under the ground four seconds on`)
            if (over > 1.5) faults.push(`${where}: still ${over.toFixed(2)} m over the ground four seconds on`)
          }
        } finally { off(); session.dispose(); h.world.free() }
      }
    }
    expect(faults, faults.join('\n')).toEqual([])
  }, 120_000)

  it('the worlds hold a monument road, so its junction is among the places', () => {
    expect(approaches).toBeGreaterThan(0)
  })
})
