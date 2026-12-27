import { afterEach, beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, FIXED_DT, initPhysics } from '../../src/core/physics'
import { createWorldEntry, seatAfterRebuild } from '../../src/core/worldEntry'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { decodeWorld } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { centreline, FLOOR_LIFT, floorAt, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  snapSeaLevel()
})

function tunnel(t: ProceduralTerrain) {
  for (const c of t.data.caverns ?? []) {
    const s = c.length / 2
    const { x, z } = toWorld(c, s, centreline(c, s), { x: 0, z: 0 })
    const y = floorAt(c, s) + FLOOR_LIFT
    if (t.heightAt(x, z) > y + 5 && t.isInsideEnclosureAt(x, y + 1, z) &&
        Math.abs(t.supportBelow(x, y + 1, z) - y) < 0.1) return { x, y, z }
  }
  throw Error('Expected a roofed Alpine tunnel')
}

// Both sliders rebuild the whole world. Calling the seating function after the fact would
// miss the bug where it saw the previous cliff, long before the new collider was built.
it('keeps a Buggy on a rising Alpine shelf and preserves cave floor and lake surface poses (#1102)', async () => {
  decodeWorld('alpine.373048~terrain.alpineRevision=2')
  const game = {
    scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), world: createWorld(9.81),
    canvas: {}, input: { state: emptyInput() }, renderer: { toneMappingExposure: 1, backend: {} },
    time: 0, tick: 0, coveredIdle: false, worldDrawDue: () => false,
    add: (system: System) => system, remove: (system: System) => system.dispose?.(),
  } as unknown as Game
  const t = new ProceduralTerrain(game, 373048)
  const vehicles: MiraBuggy[] = []
  const park = (x: number, y: number, z: number) => {
    const buggy = new MiraBuggy(game, t, new THREE.Vector3(x, y, z))
    buggy.teleport(new THREE.Vector3(x, y + buggy.restHeight(), z), -Math.PI / 2)
    vehicles.push(buggy)
    return buggy
  }
  const entered = createWorldEntry()
  t.onRegenerate(() => {
    expect(entered()).toBe(false)
    for (const v of vehicles) seatAfterRebuild(v, t, false, 0)
  })
  try {
    const x = -171, z = 330
    const top = () => Math.max(...t.rocksNear(x, z, 0).map(r => r.topAt(x, z)))
    const initial = top()
    expect(initial).toBeGreaterThan(t.heightAt(x, z) + 5)
    const cliff = park(x, initial, z)
    cliff.isLocal = true
    const c = tunnel(t)
    const cave = park(c.x, c.y, c.z)
    // The rebuild must preserve the floating pose. Waves move the body on subsequent physics steps.
    const lake = t.data.inlandLakes!.find(l => t.liquidLevelAt(l.x, l.z) > t.heightAt(l.x, l.z) + 1)!
    const surface = () => Math.max(t.heightAt(lake.x, lake.z), t.liquidLevelAt(lake.x, lake.z))
    const floating = park(lake.x, surface(), lake.z)
    const version = t.version
    params.set('terrain.treeCover', 0.69)
    await Promise.resolve()
    await t.whenReady()
    expect(t.version).toBe(version + 1)
    expect(cliff.body.translation().y).toBeCloseTo(initial + cliff.restHeight(), 3)
    const inside = cave.body.translation()
    expect(t.isInsideEnclosureAt(inside.x, inside.y, inside.z)).toBe(true)
    expect(inside.y).toBeCloseTo(t.supportBelow(inside.x, inside.y, inside.z) + cave.restHeight(), 3)
    expect(floating.body.translation().y).toBeCloseTo(surface() + floating.restHeight(), 3)

    params.set('terrain.roughness', 0.54)
    await Promise.resolve()
    await t.whenReady()
    expect(t.version).toBe(version + 2)
    const raised = top(), at = cliff.body.translation()
    expect(raised).toBeGreaterThan(initial + cliff.restHeight())
    expect([at.x, at.z]).toEqual([x, z])
    expect(at.y).toBeCloseTo(raised + cliff.restHeight(), 3)
    t.outcroppings.syncColliders(x, z)
    game.input.state.brakes = true
    for (let i = 0; i < 120; i++) {
      cliff.fixedUpdate(FIXED_DT)
      game.world.step()
      cliff.postPhysics(FIXED_DT)
    }
    const settled = cliff.body.translation()
    expect(settled.y).toBeGreaterThan(raised)
    expect(t.rocksNear(settled.x, settled.z, 0).some(r => r.holds(settled.x, settled.y, settled.z))).toBe(false)
  } finally {
    for (const v of vehicles) v.dispose()
    t.dispose()
    game.world.free()
  }
}, 60_000)
