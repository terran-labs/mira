import { expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import * as quality from '../../src/core/quality'
import { ALPINE_BIG_CAST } from '../../src/world/creatures/alpineBig'
import { planValley } from '../../src/world/creatures/alpineBig/plan'
import { bearPose, cubGround, elkPose, herdClock, newFrame } from '../../src/world/creatures/alpineBig/pose'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import * as day from '../../src/world/sky/dayCycle'
import { ALPINE_CROWN_RADIUS } from '../../src/world/terrain/alpineCanopy'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forEachWildlifeMark, wildlifeMarkSourceCount } from '../../src/world/wildlifeMarks'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

function habitat(seed: number) {
  const alpine = PLANETS.find(p => p.id === 'alpine')!
  const settings = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })
  const data = sharedTerrain(seed, settings)
  return { data, sampler: new HeightSampler(data) }
}

function finite(p: object) {
  for (const value of Object.values(p)) {
    if (typeof value === 'object') finite(value)
    if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Nonfinite pose')
  }
}

for (const seed of [373048, 1, 4242, 90210]) {
  it('keeps full walking and play cycles clear with planted feet on Alpine ' + seed, () => {
    const ctx = habitat(seed), { data, sampler } = ctx
    const v = planValley(ctx)
    expect(v.sites.bears, 'tree beside safe ground').toBeDefined()
    expect(v.sites.elk, 'meadow beside drinking water').toBeDefined()
    expect(planValley(ctx)).toEqual(v)
    const land = (x: number, z: number) => sampler.heightAt(x, z)
    const climb = cubGround(v, land), lakes = freshwaterLakesOf(data)
    const coord = (n: number) => Math.round((wrapCoord(n, data.size) + data.size * .5) / data.cell)
    function check(x: number, z: number) {
      const distance = (p: { x: number; z: number }) =>
        Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size))
      if (!(data.roadDist[coord(z) * data.resolution + coord(x)] > ROAD_FLAT_HALF)) throw Error('On road')
      for (const pad of data.layout.spawns) if (distance(pad) < 26) throw Error('On pad')
      for (const base of data.spaceBases ?? []) {
        if (distance(base) < Math.max(base.footprintRadius, base.gradeRadius ?? 0)) throw Error('Inside base')
      }
      for (const lake of lakes) if (distance(lake) < lake.radius && land(x, z) < lake.elevation - .28) throw Error('Deep water')
    }
    v.plan.groups.forEach((group, g) => group.members.forEach((member, i) => {
      const frames = [newFrame(), newFrame()]
      const bear = g === v.bears
      for (let k = 0; k <= group.cycle * 20; k++) {
        const f = frames[k % 2], t = k / 20
        if (bear) bearPose(v, i, t, i ? climb : land, f)
        else elkPose(v, i, t, herdClock(t, 12, 0), land, f)
        finite(f)
        const p = f.body, prev = frames[1 - k % 2].body
        check(p.x, p.z)
        if (k && Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z) > .3) {
          throw Error('Body jump at ' + [g, i, t, p.y, prev.y])
        }
        for (let n = 0; n < member.spec.species.legs.length; n++) {
          const foot = p.feet[n], last = prev.feet[n]
          check(foot.x, foot.z)
          if (k && foot.stance && last.stance && Math.hypot(foot.x - last.x, foot.y - last.y, foot.z - last.z) > .00001) {
            throw Error('Planted foot slid at ' + [g, i, t, n, foot.x, last.x])
          }
        }
      }
    }))
  })
}

for (const seed of [373048, 1, 4242, 90210]) {
  // Both faults were found in pictures: the family stood hidden under drooping fir boughs, and a
  // cub's front paws hung in the air while its mother leaned down to dig (#863).
  it('digs and plays under open sky with the cubs planted on her back on Alpine ' + seed, () => {
    const ctx = habitat(seed), { data } = ctx, v = planValley(ctx)
    const den = v.plan.groups[v.bears].stops[1]
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
      const d = Math.hypot(wrapDelta(den.x, data.trees[i], data.size), wrapDelta(den.z, data.trees[i + 2], data.size))
      if (d < data.trees[i + 3] * ALPINE_CROWN_RADIUS && v.sites.bears!.tree.x !== data.trees[i]) throw Error('Tree over the bears')
    }
    const land = (x: number, z: number) => ctx.sampler.heightAt(x, z), climb = cubGround(v, land)
    const mother = newFrame(), cub = newFrame()
    let stood = 0
    for (const i of [1, 2]) for (let k = 0; k < 139 * 10; k++) {
      const t = k / 10
      bearPose(v, i, t, climb, cub)
      if (cub.climb < 1 || cub.body.moving) continue
      bearPose(v, 0, t, land, mother)
      const m = mother.body
      for (const foot of cub.body.feet) {
        const ahead = (foot.x - m.x) * m.hx + (foot.z - m.z) * m.hz
        if (!foot.stance || Math.abs(ahead) > .4) continue
        // The hips' height, the trunk's tilt and the depth of her back above them.
        const back = m.y + .67 + ahead * Math.tan(m.pitch) + .28
        if (Math.abs(foot.y - back) > .06) throw Error('Paw off her back by ' + (foot.y - back).toFixed(3) + ' at ' + t)
        stood++
      }
    }
    expect(stood).toBeGreaterThan(100)
  })
}

function gameAt(x: number) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  camera.position.x = x
  const systems = new Set<{ precompileMeshes(): Iterable<THREE.Mesh> }>()
  return { scene, camera, isPaused: false, systems, add: systems.add.bind(systems), remove: systems.delete.bind(systems) }
}

it('takes the herd to the lake at dusk and keeps the calves on the meadow across the day boundary', () => {
  const ctx = habitat(373048), v = planValley(ctx)
  const land = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const f = newFrame(), next = newFrame()
  for (const duration of [360, 1020]) {
    const dusk = day.cyclePhaseFromSolarHour(18)
    const clock = (seconds: number) => herdClock(seconds, day.solarHourFromCyclePhase(dusk + seconds / duration), duration)
    for (let i = 0; i < v.plan.groups[v.elk].members.length; i++) {
      elkPose(v, i, 20, clock(20), land, f)
      expect(f.body.drink).toBeGreaterThan(0)
      elkPose(v, i, -61.001, clock(-61.001), land, f)
      elkPose(v, i, -60.999, clock(-60.999), land, next)
      expect(Math.hypot(f.body.x - next.body.x, f.body.z - next.body.z)).toBeLessThan(.02)
    }
  }
})

// Check real skinned vertices, independently of the boxes used by the runtime.
function enclosed(top: THREE.Object3D, root: THREE.Object3D) {
  const { offsetX, offsetY, rx, ry, rz } = root.userData.shieldBounds
  const local = root.matrixWorld.clone().invert(), p = new THREE.Vector3()
  let vertices = 0
  for (const node of top.children) {
    const mesh = node as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh || !mesh.name.startsWith(root.name + ',')) continue
    const { position, skinIndex } = mesh.geometry.attributes
    const transforms = mesh.skeleton.bones.map(b => local.clone().multiply(b.matrixWorld))
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(transforms[skinIndex.getX(i)]).multiplyScalar(root.scale.x)
      const q = ((p.x - offsetX) / rx) ** 2 + ((p.y - offsetY) / ry) ** 2 + (p.z / rz) ** 2
      if (!(q <= 1)) throw Error('Exposed ' + mesh.name)
    }
    vertices += position.count
  }
  expect(vertices).toBeGreaterThan(0)
}

it('keeps identical plans and positions across profiles, warms, pauses and releases every registration', () => {
  let t = 0
  const ctx = habitat(373048), a = gameAt(0), b = gameAt(700)
  const count = wildlifeSourceCount(), marks = wildlifeMarkSourceCount()
  expect(ALPINE_BIG_CAST.matches(ctx.data)).toBe(true)
  const profile = vi.spyOn(quality, 'resolvedQualityProfile')
  vi.spyOn(day, 'dayNow').mockImplementation(() => t)
  vi.spyOn(day, 'effectiveDayLength').mockReturnValue(0)
  const mount = (game: typeof a) => ALPINE_BIG_CAST.create({ ...ctx, game: game as unknown as Game, liquidHeightAt: () => -Infinity })
  const handles: ReturnType<typeof mount>[] = []
  try {
    profile.mockReturnValue('desktop')
    const desktop = mount(a)
    handles.push(desktop)
    profile.mockReturnValue('mobile')
    const phone = mount(b)
    handles.push(phone)
    expect(phone.valley).toEqual(desktop.valley)
    expect([...a.systems].flatMap(w => [...w.precompileMeshes()]).length).toBeGreaterThan(0)
    const kinds = new Set<string>()
    forEachWildlifeMark(mark => kinds.add(mark.kind))
    expect(kinds.has('bear') && kinds.has('elk')).toBe(true)
    const top = a.scene.getObjectByName('Alpine bears and elk')!
    let step = 0
    for (const [g, group] of desktop.valley.plan.groups.entries()) {
      for (let tick = 0; tick < group.cycle; tick += 2) {
        t = tick - group.phase
        const { x, z } = group.stops[0]
        a.camera.position.set(x, ctx.sampler.heightAt(x, z) + 2, z)
        desktop.update(++step)
        phone.update(step)
        expect(phone.frames).toEqual(desktop.frames)
        const roots = top.children.filter(o => o.userData.shieldBounds && o.name.startsWith(g === desktop.valley.bears ? 'Black bear' : 'Elk'))
        expect(roots.length).toBe(group.members.length)
        for (const root of roots) {
          expect(root.visible).toBe(true)
          enclosed(top, root)
        }
      }
    }
    const frozen = structuredClone(desktop.frames)
    t += 10
    desktop.update(step)
    expect(desktop.frames).toEqual(frozen)
    a.isPaused = true
    desktop.update(step + 1)
    expect(desktop.frames).toEqual(frozen)
  } finally {
    for (const h of handles) { h.dispose(); h.dispose() }
    vi.restoreAllMocks()
  }
  for (const game of [a, b]) {
    expect(game.scene.children).toHaveLength(0)
    expect(game.systems.size).toBe(0)
  }
  expect(wildlifeSourceCount()).toBe(count)
  expect(wildlifeMarkSourceCount()).toBe(marks)
})
