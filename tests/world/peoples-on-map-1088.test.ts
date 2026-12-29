import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { mountChime } from '../../src/world/creatures/obsidianFauna/chimeSite'
import { createGardener } from '../../src/world/creatures/waft/garden'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { creatureFinds, searchFinds } from '../../src/world/guide/worldIndex'
import { setWorldVehicles } from '../../src/world/people'
import * as sky from '../../src/world/sky/dayCycle'
import { sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { LOOK_MIRE } from '../../src/world/terrain/SucculentGroves'
import { forEachWildlifeMark, wildlifeMarkSourceCount, type WildlifeMark } from '../../src/world/wildlifeMarks'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'

const size = 1024

function family(kind: 'chime' | 'waft', game: WorldFaunaContext['game']) {
  const ground = { heightAt: () => .2 }
  if (kind === 'chime') {
    const home = { x: 0, y: .2, z: 0, yaw: 0, site: 0 }
    const actor = mountChime(game, ground, size, home)
    setWorldVehicles(() => [{ id: 8, x: 0, y: 1, z: 10, vx: 0, vz: -2 }])
    return { actor, root: actor.singer!.bones.root, times: [0, 6] }
  }
  const data = { seed: 42, size, settings: { look: LOOK_MIRE }, roads: [],
    layout: { spawns: [{ x: 0, z: 0 }], volcano: { x: 0, z: 400 } }, lava: { lake: null, pools: [], rivers: [] } }
  const plants = [-3, 3].map((x, variant) => ({ x, y: .2, z: 0, scale: .49, tone: .5, variant, yaw: .9 }))
  const sites = [{ x: 0, z: 0, style: 0, species: 1, plants }]
  const actor = createGardener({ game, data, sampler: { data, ...ground, note() {} }, liquidHeightAt: () => -.2,
    garden: { layout: () => sites, tend() {}, lantern() {} } } as unknown as WorldFaunaContext)
  const { phase, cycle } = actor.route!.group
  return { actor, root: actor.root!, times: [4 - phase, 4 - phase + cycle / 2] }
}

it.each([
  ['chime', 'singer', 'fire-chime'],
  ['waft', 'mushroom', 'waft'],
] as const)('keeps one %s mark on the moving body by day and night and finds it in Search', (kind, word, id) => {
  const before = wildlifeMarkSourceCount()
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), add() {}, remove() {} } as unknown as WorldFaunaContext['game']
  const { actor, root, times } = family(kind, game)
  const clock = vi.spyOn(sky, 'dayNow')
  const hour = sunTimeOfDay.value, length = sunDayLength.value, range = faunaRange.value
  function marks() {
    const found: WildlifeMark[] = []
    forEachWildlifeMark(m => { if (m.kind === kind) found.push({ ...m }) })
    return found
  }
  try {
    params.set(sunDayLength.def.id, 0)
    for (const [index, t] of times.entries()) {
      params.set(sunTimeOfDay.def.id, index ? 0 : 12)
      clock.mockReturnValue(t)
      // Ask while the camera is far away, then compare to the same instant up close.
      game.camera.position.z = 400
      actor.update(t)
      const points = marks()
      expect(points).toHaveLength(1)
      game.camera.position.z = 10
      actor.update(t)
      const body = root.getWorldPosition(new Vector3())
      expect(Math.hypot(body.x - points[0].x, body.z - points[0].z)).toBeLessThan(1)
      const finds = creatureFinds([forEachWildlife], body, size)
      for (const query of [kind, word]) {
        const result = searchFinds(finds, query, body, size)[0]
        expect(result.live).toBe(id)
        expect(Math.hypot(body.x - result.x, body.z - result.z)).toBeLessThan(1)
      }
    }
    params.set(faunaRange.def.id, 0)
    expect(marks()).toHaveLength(0)
  } finally {
    clock.mockRestore()
    setWorldVehicles(() => [])
    params.set(faunaRange.def.id, range)
    params.set(sunTimeOfDay.def.id, hour)
    params.set(sunDayLength.def.id, length)
    actor.dispose()
  }
  expect(wildlifeMarkSourceCount()).toBe(before)
})
