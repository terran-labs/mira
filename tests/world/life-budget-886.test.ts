/**
 * Issue 886, one shared life budget. What a player would see as a bug:
 *   - with the setting off, any animal drawn differently from before;
 *   - with it on, animals costing more than the level allows, an animal beside the player losing
 *     detail, an animal flickering between two levels, or an animal vanishing for a bad number.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { lifeBudgetDraws, lifeBudgetOn, lifeBudgetTriangles, lifeKeepNear, lifeKeepNearMetres } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { createCast, lifeShadowPasses } from '../../src/world/creatures/cast'
import { LIFE_HIDDEN, LifeBudget, setWorldLifeBudget, type LifeBudgetLimits } from '../../src/world/creatures/lifeBudget'
import { createTropicSeaFauna } from '../../src/world/creatures/seaFauna'
import { podCentreAt, podPassAt } from '../../src/world/creatures/swim/pose'
import { ALPINE_FAUNA_RECIPE } from '../../src/world/creatures/worldFauna'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { setVehicleDeflector, setWorldVehicles } from '../../src/world/people'
import { SUN_SHADOW_LEVELS } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SpaceCrabs } from '../../src/world/terrain/SpaceCrabs'

afterEach(() => {
  setDayClock(() => Date.now() / 1000)
  params.set(lifeBudgetOn.def.id, false)
  params.set(lifeBudgetTriangles.def.id, lifeBudgetTriangles.def.default)
  params.set(lifeBudgetDraws.def.id, lifeBudgetDraws.def.default)
  params.set(lifeKeepNear.def.id, lifeKeepNear.def.default)
  params.set(lifeKeepNearMetres.def.id, lifeKeepNearMetres.def.default)
  setWorldVehicles(() => [])
  setVehicleDeflector(() => false)
  setWorldLifeBudget(undefined)
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

/** A seeded stream, so a failing scene can be drawn again. */
function stream(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 }
}

const TRIANGLES = [1200, 400, 90], DRAWS = [2, 1, 1]
const limits = (triangles: number, draws: number, more: Partial<LifeBudgetLimits> = {}): LifeBudgetLimits =>
  ({ triangles, draws, slack: 0.85, keepNear: 6, keepNearMetres: 4, ...more })

interface Herd { budget: LifeBudget; ids: number[]; x: number[]; z: number[]; want: number[] }

/** Animals scattered on a plain, each asking for the level its distance would get from a family. */
function herd(seed: number, count: number): Herd {
  const random = stream(seed), budget = new LifeBudget(), ids: number[] = [], x: number[] = [], z: number[] = []
  for (let i = 0; i < count; i++) {
    ids.push(budget.enrol(TRIANGLES, DRAWS, 0.3 + random() * 1.2, [TRIANGLES[0], 0, 0], [1, 0, 0]))
    x.push((random() - .5) * 300); z.push((random() - .5) * 300)
  }
  return { budget, ids, x, z, want: ids.map(() => 0) }
}

function ask(h: Herd, eyeX: number, eyeZ: number): void {
  for (let i = 0; i < h.ids.length; i++) {
    const d2 = (h.x[i] - eyeX) ** 2 + (h.z[i] - eyeZ) ** 2
    h.want[i] = d2 > 70 * 70 ? 2 : d2 > 22 * 22 ? 1 : 0
    h.budget.ask(h.ids[i], h.x[i], 0, h.z[i], d2, h.want[i])
  }
}

describe('the shared life budget', () => {
  it('gives every animal exactly what its family asked while the asks fit', () => {
    const h = herd(11, 120)
    ask(h, 0, 0)
    const stats = h.budget.resolve(undefined, limits(1e9, 1e9))
    for (let i = 0; i < h.ids.length; i++) expect(h.budget.granted(h.ids[i])).toBe(h.want[i])
    expect(stats.stepped + stats.hidden).toBe(0)
    expect(stats.triangles).toBe(stats.askedTriangles)
  })

  it('never spends more than the budget, beyond what the animals beside the camera cost', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const h = herd(seed, 40 + seed * 20), random = stream(seed * 97)
      h.budget.shadowPasses = seed % 4
      for (let frame = 0; frame < 30; frame++) {
        const eyeX = (random() - .5) * 200, eyeZ = (random() - .5) * 200
        const cap = limits(2000 + random() * 60000, 4 + random() * 60)
        ask(h, eyeX, eyeZ)
        const stats = h.budget.resolve(undefined, cap)
        expect(stats.triangles, `seed ${seed} frame ${frame}`).toBeLessThanOrEqual(Math.max(cap.triangles, stats.protectedTriangles))
        expect(stats.draws, `seed ${seed} frame ${frame}`).toBeLessThanOrEqual(Math.max(cap.draws, stats.protectedDraws))
        for (let i = 0; i < h.ids.length; i++) {
          const given = h.budget.granted(h.ids[i])
          // Never better than asked, and always one of the built levels or hidden.
          expect(given).toBeGreaterThanOrEqual(h.want[i])
          expect(given).toBeLessThanOrEqual(LIFE_HIDDEN)
        }
      }
    }
  })

  it('always gives the nearest animal, and any animal beside the camera, the level it asked for', () => {
    for (let seed = 1; seed <= 8; seed++) {
      const h = herd(seed, 200)
      ask(h, 0, 0)
      // A budget far too small for anything.
      h.budget.resolve(undefined, limits(100, 1))
      let nearest = 0, best = Infinity
      for (let i = 0; i < h.ids.length; i++) {
        const d2 = h.x[i] ** 2 + h.z[i] ** 2
        if (d2 < best) { best = d2; nearest = i }
        if (d2 < 4 * 4) expect(h.budget.granted(h.ids[i]), 'within the kept metres').toBe(h.want[i])
      }
      expect(h.budget.granted(h.ids[nearest])).toBe(h.want[nearest])
    }
  })

  it('keeps an animal beside any hull at its ask, with the camera somewhere else', () => {
    const h = herd(3, 200)
    // The animal farthest from the camera, and a hull three metres from it.
    let far = 0
    for (let i = 0; i < h.ids.length; i++) if (h.x[i] ** 2 + h.z[i] ** 2 > h.x[far] ** 2 + h.z[far] ** 2) far = i
    const starved = limits(100, 1)
    for (let frame = 0; frame < 3; frame++) { ask(h, 0, 0); h.budget.resolve(undefined, starved) }
    expect(h.budget.granted(h.ids[far]), 'hidden while no hull is near').toBe(LIFE_HIDDEN)
    h.budget.hulls = [{ x: h.x[far] + 3, y: 0, z: h.z[far], radius: 1.5 }]
    ask(h, 0, 0); h.budget.resolve(undefined, starved)
    expect(h.budget.granted(h.ids[far])).toBe(h.want[far])
    // And across the map's edge, the short way round.
    h.budget.wrap = 2048
    h.budget.hulls = [{ x: h.x[far] + 3 - 2048, y: 0, z: h.z[far] + 2048 }]
    for (let frame = 0; frame < 3; frame++) { ask(h, 0, 0); h.budget.resolve(undefined, starved) }
    expect(h.budget.granted(h.ids[far])).toBe(h.want[far])
    h.budget.hulls = []
    // Its hold on the ring lapses a frame after the hull has gone.
    for (let frame = 0; frame < 3; frame++) { ask(h, 0, 0); h.budget.resolve(undefined, starved) }
    expect(h.budget.granted(h.ids[far])).toBe(LIFE_HIDDEN)
  })

  it('does not flip an animal between levels while the camera sways across a line', () => {
    const h = herd(5, 160), cap = limits(30000, 40)
    const last: number[] = []
    let changes = 0
    for (let frame = 0; frame < 240; frame++) {
      // Half a metre either way, every frame: across whatever lines lie there.
      ask(h, frame % 2 ? 0.5 : -0.5, 0)
      h.budget.resolve(undefined, cap)
      for (let i = 0; i < h.ids.length; i++) {
        const given = h.budget.granted(h.ids[i])
        // A family's own switch is the family's; only a change the budget made counts.
        if (frame > 1 && given !== last[i] && given !== h.want[i]) changes++
        if (frame > 1 && given !== last[i] && last[i] > h.want[i] && given === h.want[i]) changes++
        last[i] = given
      }
    }
    expect(changes).toBe(0)
  })

  it('answers with finite totals and built levels whatever numbers it is handed', () => {
    const budget = new LifeBudget()
    const ids = [
      budget.enrol([NaN, Infinity, -4], [NaN, 1, 1], NaN),
      budget.enrol(TRIANGLES, DRAWS, 0),
      budget.enrol(TRIANGLES, DRAWS, Infinity),
      budget.enrol(TRIANGLES, DRAWS, 1),
    ]
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(NaN, 0, 0)
    for (const cap of [limits(NaN, NaN), limits(0, 0), limits(-5, Infinity), limits(5000, 8, { slack: NaN, keepNear: NaN, keepNearMetres: NaN })]) {
      budget.ask(ids[0], NaN, NaN, NaN, NaN, NaN)
      budget.ask(ids[1], 1, 2, 3, Infinity, 9)
      budget.ask(ids[2], 1, 2, 3, -1, -3)
      budget.ask(ids[3], 4, 0, 4, 32, 1)
      budget.ask(-1, 0, 0, 0, 1, 0)
      budget.ask(99, 0, 0, 0, 1, 0)
      const stats = budget.resolve(camera, cap)
      for (const value of Object.values(stats)) expect(Number.isFinite(value)).toBe(true)
      for (const id of ids) expect([0, 1, 2, LIFE_HIDDEN]).toContain(budget.granted(id))
    }
    expect(budget.granted(-1)).toBe(-1)
  })

  it('counts at least as many shadow passes as the sun draws at any shadow level', () => {
    for (const table of Object.values(SUN_SHADOW_LEVELS)) {
      for (const [level, [cascades]] of Object.entries(table)) expect(lifeShadowPasses(Number(level))).toBeGreaterThanOrEqual(cascades)
    }
    expect(lifeShadowPasses(0)).toBe(0)
  })
})

interface Shown { name: string; visible: boolean; shadow: boolean }

/** The Alpine valley animals through the cast, walked past by a camera; what was drawn each frame. */
function alpineRun(configure: () => void): { frames: Shown[][]; asked: { triangles: number; draws: number }[]; spent: { triangles: number; draws: number; kept: { triangles: number; draws: number } }[] } {
  applyPlanet('alpine', 894493, { nameSeed: 1, fresh: true })
  configure()
  const data = generateTerrain(894493, currentTerrainSettings()), sampler = new HeightSampler(data)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  setDayClock(() => 1_800_000_000)
  const cast = createCast({ data, game: { scene, camera, isPaused: false } as unknown as Game, sampler, liquidHeightAt: () => -80 }, [ALPINE_FAUNA_RECIPE])!
  const frames: Shown[][] = [], asked: { triangles: number; draws: number }[] = [], spent: { triangles: number; draws: number; kept: { triangles: number; draws: number } }[] = []
  try {
    const meshes = (scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]).filter(mesh => mesh.name !== 'Wildlife warm-up')
    const home = scene.getObjectByName('Mule deer doe')!.getWorldPosition(new THREE.Vector3())
    let seconds = 0
    for (let step = 0; step < 40; step++) {
      // In from sixty metres to beside the deer and out the other side.
      camera.position.set(home.x + 60 - step * 3, home.y + 3, home.z + 4)
      camera.lookAt(home)
      cast.update(seconds += .1)
      scene.updateMatrixWorld()
      frames.push(meshes.map(mesh => {
        let seen = mesh.visible
        for (let node = mesh.parent; seen && node; node = node.parent) seen = node.visible
        return { name: mesh.name, visible: seen, shadow: mesh.castShadow }
      }))
      let triangles = 0, draws = 0
      for (const mesh of meshes) {
        let seen = mesh.visible
        for (let node = mesh.parent; seen && node; node = node.parent) seen = node.visible
        if (!seen) continue
        const passes = 1 + (mesh.castShadow ? cast.budget.shadowPasses : 0)
        triangles += mesh.geometry.index!.count / 3 * passes
        draws += passes
      }
      const s = cast.budget.stats
      asked.push({ triangles: s.askedTriangles, draws: s.askedDraws })
      spent.push({ triangles, draws, kept: { triangles: s.protectedTriangles, draws: s.protectedDraws } })
    }
  } finally {
    cast.dispose()
  }
  return { frames, asked, spent }
}

describe('the Alpine animals under the shared life budget', () => {
  it('draws exactly as before with the setting off, and with it on while the asks fit', () => {
    const off = alpineRun(() => params.set(lifeBudgetOn.def.id, false))
    expect(off.frames.some(frame => frame.some(mesh => mesh.visible)), 'some animal is drawn').toBe(true)
    const roomy = alpineRun(() => {
      params.set(lifeBudgetOn.def.id, true)
      params.set(lifeBudgetTriangles.def.id, lifeBudgetTriangles.def.max!)
      params.set(lifeBudgetDraws.def.id, lifeBudgetDraws.def.max!)
    })
    // The same level of the same animal in every frame. Shadows are the one thing the budget
    // changes while it does not bind: only near coats cast.
    expect(roomy.frames.map(frame => frame.map(mesh => `${mesh.name}:${mesh.visible}`))).toEqual(off.frames.map(frame => frame.map(mesh => `${mesh.name}:${mesh.visible}`)))
    for (const frame of roomy.frames) for (const mesh of frame) if (mesh.shadow) expect(mesh.name).toMatch(/, near coat$/)
  })

  it('keeps what is drawn inside a budget that binds, shadows counted', () => {
    const triangles = 6000, draws = 6
    const tight = alpineRun(() => {
      params.set(lifeBudgetOn.def.id, true)
      params.set(lifeBudgetTriangles.def.id, triangles)
      params.set(lifeBudgetDraws.def.id, draws)
    })
    expect(tight.asked.some(a => a.triangles > triangles || a.draws > draws), 'the budget binds somewhere on the walk').toBe(true)
    tight.spent.forEach((frame, i) => {
      expect(frame.triangles, `frame ${i}`).toBeLessThanOrEqual(Math.max(triangles, frame.kept.triangles))
      expect(frame.draws, `frame ${i}`).toBeLessThanOrEqual(Math.max(draws, frame.kept.draws))
    })
  })
})

describe('the beach crabs under the shared life budget', () => {
  /** Twenty frames of crabs beside the camera; the instances written to the two draws each frame. */
  function crabRun(budget: LifeBudget | undefined, on: boolean): number[][] {
    params.set(lifeBudgetOn.def.id, on)
    setWorldLifeBudget(budget)
    // The archipelago the crabs' own test uses (space-crabs-707): more than twenty-four crabs.
    applyPlanet('archipelago', 7, { nameSeed: 1 })
    snapSeaLevel()
    const data = generateTerrain(7, currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    let clock = 120
    const crabs = new SpaceCrabs(
      { scene, camera, isPaused: false } as unknown as Game,
      {
        data, size: data.size,
        heightAt: (x, z) => sampler.heightAt(x, z),
        normalAt: (x, z, out = new THREE.Vector3()) => { sampler.normalAt(x, z, out); return out },
      },
      { fillVehicles: () => {}, roomTime: () => clock },
    )
    const out: number[][] = []
    try {
      expect(crabs.crabs.length, 'the world has crabs').toBeGreaterThan(0)
      const first = crabs.crabs[0]
      camera.position.set(first.x + 5, first.y + 2, first.z + 5)
      for (let frame = 0; frame < 20; frame++) {
        clock += 0.05
        crabs.update(0.05)
        budget?.resolve(camera)
        const row: number[] = []
        for (const mesh of crabs.meshes) {
          const count = mesh.geometry.instanceCount as number
          row.push(count, ...Array.from((mesh.geometry.getAttribute('crabAt').array as Float32Array).subarray(0, count * 4)))
        }
        out.push(row)
      }
    } finally {
      crabs.dispose()
    }
    return out
  }

  it('draws exactly as before with the setting off, and with it on while the asks fit', () => {
    const before = crabRun(undefined, false)
    // Count, then four numbers per crab, for the near draw and then the far one: a crab is drawn.
    for (const row of before) expect(row.length, 'at least one crab is drawn in every frame').toBeGreaterThan(2)
    expect(crabRun(new LifeBudget(), false)).toEqual(before)
    params.set(lifeBudgetTriangles.def.id, lifeBudgetTriangles.def.max!)
    expect(crabRun(new LifeBudget(), true)).toEqual(before)
  })
})

describe('what a family hangs on an animal follows what the budget draws', () => {
  /**
   * The lagoon's pod, the camera over its middle, at a second when the pod is handing its strand of
   * seaweed from one dolphin to the next. `starved` turns the budget on with room for the nearest
   * animal alone, so every other animal is hidden by it. Then a hull reaches the farthest dolphin.
   */
  function run(starved: boolean) {
    applyPlanet('archipelago', 4242)
    snapSeaLevel()
    params.set(lifeBudgetOn.def.id, starved)
    if (starved) {
      params.set(lifeBudgetTriangles.def.id, lifeBudgetTriangles.def.min!)
      params.set(lifeBudgetDraws.def.id, lifeBudgetDraws.def.min!)
      params.set(lifeKeepNear.def.id, 0)
      params.set(lifeKeepNearMetres.def.id, 0)
    }
    const data = generateTerrain(4242, currentTerrainSettings())
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const budget = new LifeBudget()
    budget.eye = camera.position
    setWorldLifeBudget(budget)
    let room = 700000
    setDayClock(() => room)
    const family = createTropicSeaFauna({ data, game: { scene, camera, isPaused: false } as unknown as Game })
    let seconds = 20
    const step = (): void => {
      room += 0.05
      family.update(seconds += 0.05)
      if (budget.active) budget.resolve(camera)
    }
    const turned: number[] = []
    try {
      const plan = family.plan()
      // The first second, from here on, a little way into a hand-over.
      let found = false
      for (let t = room; t < room + 4000 && !found; t += 0.25) {
        const pass = podPassAt(plan.dolphins, t)
        if (pass && pass.u > 0.2 && pass.u < 0.4) { room = t; found = true }
      }
      expect(found, 'the pod hands its strand over at some second').toBe(true)
      const centre = { x: 0, z: 0 }
      podCentreAt(plan.dolphins, room, centre)
      camera.position.set(centre.x, plan.sea.sea + 2, centre.z)
      camera.updateMatrixWorld(true)
      step(); step(); step()
      const dolphins: THREE.Object3D[] = []
      for (let m = 0; m < 12; m++) { const d = scene.getObjectByName(`Spinner dolphin ${m}`); if (d) dolphins.push(d) }
      /** True when the family shows the animal and none of its meshes is drawn: hidden by the budget. */
      const hidden = (root: THREE.Object3D): boolean => {
        if (!root.visible) return false
        for (const mesh of root.parent!.children) if (mesh.name.startsWith(`${root.name}, `) && mesh.visible) return false
        return true
      }
      const shown = dolphins.filter(d => d.visible)
      expect(shown.length, 'dolphins in range').toBeGreaterThan(1)
      const strandShown = scene.getObjectByName('Seaweed strand')!.visible
      // The dolphin farthest from the camera: never the protected nearest animal.
      let victim = shown[0]
      for (const d of shown) if (d.position.distanceToSquared(camera.position) > victim.position.distanceToSquared(camera.position)) victim = d
      const victimHidden = hidden(victim)
      const at = victim.position.clone()
      setVehicleDeflector(id => { turned.push(id); return true })
      setWorldVehicles(() => [{ id: 9, x: at.x - 0.4, y: at.y, z: at.z, vx: 12, vy: 0, vz: 0, radius: 1.5 }])
      step()
      let fields = 0
      scene.traverse(o => { if (o.name === 'creature-zorb-shield' && o.visible) fields++ })
      return { victimHidden, strandShown, turned: turned.includes(9), fields, hiddenDolphins: shown.filter(hidden).length, shown: shown.length }
    } finally {
      family.dispose()
    }
  }

  it('with the setting off the strand is handed over and a hull reaching a dolphin is turned aside, as before', () => {
    const off = run(false)
    expect(off.hiddenDolphins).toBe(0)
    expect(off.strandShown).toBe(true)
    expect(off.turned).toBe(true)
  })

  it('an animal the budget hid raises no field, and no strand is handed between hidden dolphins', () => {
    const on = run(true)
    // Room for one animal: at most one dolphin is drawn, so the hand-over has a hidden end.
    expect(on.hiddenDolphins).toBeGreaterThanOrEqual(on.shown - 1)
    expect(on.victimHidden, 'the farthest dolphin is hidden by the budget').toBe(true)
    expect(on.strandShown).toBe(false)
    expect(on.turned, 'nothing turns a hull aside round an animal that is not drawn').toBe(false)
    expect(on.fields).toBe(0)
  })
})

it('lays a shade under the animals the budget draws, and none where it hid one', () => {
  const top = new THREE.Group(), budget = new LifeBudget(), roots: THREE.Group[] = []
  setWorldLifeBudget(budget)
  const batch = new FaunaBatch()
  for (let i = 0; i < 6; i++) {
    const root = new THREE.Group(), body = new THREE.Object3D()
    root.position.set(4 + 5 * i, 0, 0)
    root.add(body); top.add(root); roots.push(root)
    const box = new THREE.BoxGeometry(1, 1, 1).translate(0, .5, 0)
    box.setAttribute('color', box.attributes.position.clone())
    batch.add(body, false, [box, box, box])
  }
  const coat = new THREE.MeshBasicMaterial()
  batch.build(top, coat, coat, false, () => 0)
  params.set(lifeBudgetOn.def.id, true)
  budget.eye = new THREE.Vector3()
  batch.sync()
  budget.resolve(undefined, limits(20, 2, { keepNear: 0, keepNearMetres: 0 }))
  const shade = top.children.find((o): o is THREE.InstancedMesh => o instanceof THREE.InstancedMesh)!
  const laid = (i: number) => { const m = new THREE.Matrix4(); shade.getMatrixAt(i, m); return m.determinant() !== 0 }
  const drawn = roots.map(root => batch.drawn(root) !== LIFE_HIDDEN)
  expect(drawn).toContain(true)
  expect(drawn).toContain(false)
  expect(roots.map((_, i) => laid(i))).toEqual(drawn)
  batch.dispose()
  coat.dispose()
})
