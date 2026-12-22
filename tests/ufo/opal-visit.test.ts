/**
 * The UFO Studies' opalescent shapes and their "See on a world" visit (#630). Bugs these catch: a
 * scripted flyby in an ordinary entry, a reload, a saved session or a shared link; a switch that
 * survives in the address; a flyby that appears before the player is in view, never leaves, or
 * outlives the visit it belongs to (leaving, a world switch); a failed build that breaks play; the
 * studies offering shapes the owner set aside; and a finish that cannot be built.
 */
import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { generateCraft, styleMaterials, CRAFT_TRIANGLE_BUDGET, OPAL_STYLE_IDS } from '../../src/world/ufo/craft'
import type { Craft } from '../../src/world/ufo/craft'
import {
  OPAL_FINISHES, OPAL_SHAPES, readUfoVisit, takeUfoVisit, ufoVisitValue,
} from '../../src/world/ufo/motion/opalVisitSwitch'
import {
  VISIT_APPROACH_S, VISIT_HOVER_DISTANCE, VISIT_PREPARE_S, VISIT_SETTLE_S, createOpalVisit, visitHover,
} from '../../src/world/ufo/motion/opalVisit'
import { planVisitFlight, sampleVisitFlight } from '../../src/world/ufo/motion/visitFlight'
import { nearestImage, wrapCoord } from '../../shared/wrap'
import { ACTIVE_CRAFT_CHOICE_IDS } from '../../src/world/ufo/motion/craftChoices'
import { readChoice } from '../../src/world/ufo/motion/controls'
import { isParallelRoom, parallelRoomName } from '../../src/net/parallel'
import { ufoVisitURL } from '../../src/dev/theLab/ufoStudiesVisit'
import { trackedAcrossWater, unsortedTransparent, waterSortOf } from '../../src/world/water/acrossSurface'

function address(href: string) {
  const replaced: { state: unknown; url: string }[] = []
  const state = { kept: true }
  return {
    loc: { href },
    hist: { state, replaceState: (s: unknown, _t: string, url?: string | URL | null) => { replaced.push({ state: s, url: String(url) }) } } as unknown as History,
    replaced, state,
  }
}

function replayValue(samples: number[][], age: number): number {
  const next = samples.findIndex(([time]) => time > age)
  if (next < 0) return samples[samples.length - 1][1]
  if (next === 0) return samples[0][1]
  const [from, start] = samples[next - 1]
  const [at, end] = samples[next]
  return THREE.MathUtils.lerp(start, end, (age - from) / (at - from))
}

describe('the one-shot ufo switch', () => {
  const room = parallelRoomName()
  const good = `http://mira.test/?world=alpine.42&room=${room}&vehicle=buggy&autoplay=1&ufo=pyramid.opal-facets#here`

  it('is taken out of the query and the address at once, keeping the rest and the history state', () => {
    const a = address(good)
    const query = new URL(good).searchParams
    const choice = takeUfoVisit(query, a.loc, a.hist)
    expect(choice?.shape.id).toBe('pyramid')
    expect(choice?.finish).toBe('opal-facets')
    expect(query.has('ufo')).toBe(false)
    expect(a.replaced).toEqual([{ state: a.state, url: `/?world=alpine.42&room=${room}&vehicle=buggy&autoplay=1#here` }])
  })

  it('is dropped harmlessly when it is not a deliberate playtest visit or not an allowed pair', () => {
    for (const href of [
      `http://mira.test/?room=${room}&ufo=pyramid.opal-facets`,
      'http://mira.test/?room=lobby&autoplay=1&ufo=pyramid.opal-facets',
      `http://mira.test/?room=${room}&autoplay=1&ufo=saucer.opal-facets`,
      `http://mira.test/?room=${room}&autoplay=1&ufo=triangle.obsidian-mirror`,
      `http://mira.test/?room=${room}&autoplay=1&ufo=triangle.opal-facets.x`,
      `http://mira.test/?room=${room}&autoplay=1&ufo=`,
    ]) {
      const a = address(href)
      const query = new URL(href).searchParams
      expect(takeUfoVisit(query, a.loc, a.hist), href).toBeNull()
      expect(query.has('ufo'), href).toBe(false)
      expect(a.replaced[0]?.url.includes('ufo='), href).toBe(false)
    }
  })

  it('leaves an ordinary address untouched', () => {
    const a = address('http://mira.test/?room=lobby&autoplay=1')
    expect(takeUfoVisit(new URLSearchParams('room=lobby&autoplay=1'), a.loc, a.hist)).toBeNull()
    expect(a.replaced).toEqual([])
  })

  it('is what the studies page writes, for every shape and finish', () => {
    for (const shape of OPAL_SHAPES) for (const finish of OPAL_FINISHES) {
      const url = ufoVisitURL(shape.id, finish, new URL('http://mira.test/lab.html?section=ufo%20studies&gfx=4'))
      expect(url.pathname).toBe('/')
      expect(url.searchParams.get('autoplay')).toBe('1')
      expect(isParallelRoom(url.searchParams.get('room') ?? '')).toBe(true)
      expect(url.searchParams.get('gfx')).toBe('4')
      expect(readUfoVisit(url.searchParams.get('ufo'))).toEqual({ shape, finish })
      const a = address(url.href)
      expect(takeUfoVisit(new URLSearchParams(url.search), a.loc, a.hist)).toEqual({ shape, finish })
      expect(ufoVisitValue(shape.id, finish)).toBe(url.searchParams.get('ufo'))
    }
  })
})

describe('the flyby', () => {
  const choice = { shape: OPAL_SHAPES[0], finish: OPAL_SHAPES[0].finish }
  function fakeCraft() {
    const object = new THREE.Group()
    let disposed = false, presence = -1, glow = 0
    const craft = { object, setPresence: (p: number, _d: number, g: number) => { presence = p; glow = g }, update() {}, dispose: () => { disposed = true } } as unknown as Craft
    return { craft, object, get disposed() { return disposed }, get presence() { return presence }, get glow() { return glow } }
  }
  function world() {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, 5, 10)
    camera.lookAt(0, 0, -100)
    camera.updateMatrixWorld()
    const player = new THREE.Object3D()
    scene.add(player)
    return { scene, camera, player }
  }

  it('waits for the player to be in view and materialized, enters unseen, flies into view, pauses and leaves', () => {
    const w = world()
    const fake = fakeCraft()
    let ready = false
    const controller = new AbortController()
    const visit = createOpalVisit({ game: { scene: w.scene, camera: w.camera } as never, terrain: { heightAt: () => 0 }, player: () => w.player, ready: () => ready, choice, signal: controller.signal, build: () => fake.craft })
    for (let i = 0; i < 300; i++) visit.update!(1 / 60, 0)
    expect(fake.object.parent).toBeNull()
    ready = true
    for (let i = 0; i < Math.ceil((VISIT_SETTLE_S + 0.1) * 60); i++) visit.update!(1 / 60, 0)
    expect(fake.object.parent).toBe(w.scene)
    expect(fake.presence).toBe(0)
    // Flight: track its closest approach and whether it is ever in front of the camera.
    let closest = Infinity, seenAhead = false, seconds = 0
    const toCraft = new THREE.Vector3(), forward = new THREE.Vector3()
    w.camera.getWorldDirection(forward)
    while (fake.object.parent && seconds < 240) {
      visit.update!(1 / 30, 0)
      seconds += 1 / 30
      if (seconds < VISIT_PREPARE_S) continue
      const d = Math.hypot(fake.object.position.x, fake.object.position.z)
      closest = Math.min(closest, d)
      toCraft.copy(fake.object.position).sub(w.camera.position).normalize()
      if (toCraft.dot(forward) > 0.8 && d < VISIT_HOVER_DISTANCE * 1.5) seenAhead = true
    }
    expect(seenAhead).toBe(true)
    expect(closest).toBeLessThan(VISIT_HOVER_DISTANCE * 1.3)
    // It leaves, and takes itself out of the scene.
    expect(fake.object.parent).toBeNull()
    expect(fake.disposed).toBe(true)
  })

  it('is gone at once when its visit is cancelled, before or during the flight, and never appears afterwards', () => {
    const w = world()
    const before = fakeCraft()
    const early = new AbortController()
    const v1 = createOpalVisit({ game: { scene: w.scene, camera: w.camera } as never, terrain: { heightAt: () => 0 }, player: () => w.player, ready: () => true, choice, signal: early.signal, build: () => before.craft })
    early.abort()
    for (let i = 0; i < 600; i++) v1.update!(1 / 60, 0)
    expect(before.object.parent).toBeNull()

    const during = fakeCraft()
    const late = new AbortController()
    const v2 = createOpalVisit({ game: { scene: w.scene, camera: w.camera } as never, terrain: { heightAt: () => 0 }, player: () => w.player, ready: () => true, choice, signal: late.signal, build: () => during.craft })
    for (let i = 0; i < 400; i++) v2.update!(1 / 60, 0)
    expect(during.object.parent).toBe(w.scene)
    late.abort()
    expect(during.object.parent).toBeNull()
    expect(during.disposed).toBe(true)
  })

  it('leaves play as it was when the craft cannot be built', () => {
    const w = world()
    const visit = createOpalVisit({ game: { scene: w.scene, camera: w.camera } as never, terrain: { heightAt: () => 0 }, player: () => w.player, ready: () => true, choice, signal: new AbortController().signal, build: () => { throw new Error('no craft') } })
    expect(() => { for (let i = 0; i < 300; i++) visit.update!(1 / 60, 0) }).not.toThrow()
    expect(w.scene.children.filter(c => c.name === 'ufo-studies-visit')).toEqual([])
  })

  it.each([
    { title: 'a driver who turns and pulls away after calling', speed: 20, startsDriving: 8, lateral: -7 },
    { title: 'a hovercraft already cruising at 100 m/s', speed: 100, startsDriving: 0, lateral: 0 },
  ])('greets $title across a world seam', ({ speed, startsDriving, lateral }) => {
    const w = world(), fake = fakeCraft()
    const size = 1024, dt = 0.25
    let x = 485, z = 0, elapsed = 0, crossedSeam = false, greetedAfterCrossing = false
    let previousX = x, previousYaw: number | undefined
    const visit = createOpalVisit({
      game: w, terrain: { heightAt: () => 0, wrapSize: size },
      player: () => w.player, ready: () => true, choice,
      signal: new AbortController().signal, build: () => fake.craft,
    })
    while (elapsed < 65 && !fake.disposed) {
      elapsed += dt
      if (elapsed > startsDriving) { x += speed * dt; z += lateral * dt }
      w.player.position.set(wrapCoord(x, size), 0, z)
      crossedSeam ||= previousX > 0 && w.player.position.x < 0
      previousX = w.player.position.x
      w.camera.position.copy(w.player.position).add(new THREE.Vector3(-10, 5, 5))
      w.camera.lookAt(w.player.position.x + 80, 0, z - 30)
      visit.update!(dt, 0)
      if (fake.presence > 0.5) {
        const yaw = fake.object.rotation.y
        if (previousYaw !== undefined) expect(Math.abs(yaw - previousYaw)).toBeLessThan(0.5)
        previousYaw = yaw
      } else {
        previousYaw = undefined
      }
      if (fake.presence > 0.5 && fake.glow > 0.35 && crossedSeam) {
        const dx = nearestImage(fake.object.position.x, w.player.position.x, size) - w.player.position.x
        if (Math.hypot(dx, fake.object.position.z - z) < VISIT_HOVER_DISTANCE * 1.7) greetedAfterCrossing = true
      }
    }
    expect(greetedAfterCrossing).toBe(true)
    expect(fake.disposed).toBe(true)
  })

  it('settles into the chase view of a slow coasting caller after the view turns', () => {
    const w = world(), fake = fakeCraft()
    const dt = 0.1
    let closestLitBearing = -1
    const view = new THREE.Vector3(), bearing = new THREE.Vector3()
    const visit = createOpalVisit({
      game: w, terrain: { heightAt: () => 0 }, player: () => w.player, ready: () => true,
      choice, signal: new AbortController().signal, build: () => fake.craft,
    })
    for (let elapsed = dt; elapsed < 40 && !fake.disposed; elapsed += dt) {
      w.player.position.x = 22 * (1 - Math.exp(-elapsed / 7))
      const turn = Math.min(0.8, Math.max(0, (elapsed - 6) / 6))
      view.set(-Math.sin(turn), 0, -Math.cos(turn))
      w.camera.position.copy(w.player.position).addScaledVector(view, -8).setY(5)
      w.camera.lookAt(w.player.position.clone().addScaledVector(view, 100).setY(5))
      const before = w.camera.quaternion.clone()
      visit.update!(dt, 0)
      expect(w.camera.quaternion.angleTo(before)).toBeLessThan(0.001)
      if (fake.glow > 0.1 && fake.presence > 0.8) {
        bearing.copy(fake.object.position).sub(w.camera.position).setY(0).normalize()
        closestLitBearing = Math.max(closestLitBearing, bearing.dot(view))
      }
    }
    expect(closestLitBearing).toBeGreaterThan(0.96)
  })

  it.each([
    {
      title: 'the Alpine phone chase reversal',
      // Replay headings in degrees, unwrapped through each chase turn.
      headings: [[0, 150], [8, 166], [10.86, 339.6], [12.5, 338.5], [13.08, 451.1], [13.96, 514.6], [15, 517.6]],
    },
    {
      title: 'the Alpine desktop chase reversal',
      headings: [[0, 150], [8, 163], [10.9, 334.2], [13.14, 333.5], [13.9, 186.4], [14.78, 154.7], [16, 153]],
    },
    {
      title: 'the prolonged desktop reverse coast',
      headings: [[0, 150.3], [8.02, 161.4], [10.06, 346.6], [13, 344.3], [14.04, 345.1],
        [14.58, 359.2], [15.06, 467.5], [15.6, 514.5], [16.58, 522.5], [19.74, 522.6]],
      coast: [[0, 0], [8.02, 7.9], [10.06, 16.2], [12.02, 22], [14.04, 26.2],
        [16.58, 29.3], [18.04, 29.9], [19.74, 29.7]],
    },
    {
      title: 'a late reversal after the craft has already committed to its approach',
      headings: [[0, 150], [14, 150], [14.6, 330]],
    },
  ])('greets a coasting driver through $title', ({ headings, coast }) => {
    const w = world(), fake = fakeCraft()
    const dt = 0.1
    const direction = new THREE.Vector3(), toCraft = new THREE.Vector3()
    let litInFront = false
    let hiddenRelocations = 0
    const previousCraft = new THREE.Vector3()
    const visit = createOpalVisit({
      game: w, terrain: { heightAt: () => 0 }, player: () => w.player, ready: () => true,
      choice, signal: new AbortController().signal, build: () => fake.craft,
    })
    for (let elapsed = dt; elapsed < 60 && !fake.disposed; elapsed += dt) {
      const age = Math.max(0, elapsed - VISIT_SETTLE_S)
      const bearing = THREE.MathUtils.degToRad(replayValue(headings, age))
      direction.set(Math.cos(bearing), 0, Math.sin(bearing))
      const travel = coast ? replayValue(coast, age) : 29 * (1 - Math.exp(-Math.max(0, age - 4) / 7))
      w.player.position.set(travel, 0, -travel * 0.28)
      w.camera.position.copy(w.player.position).addScaledVector(direction, -8).setY(5)
      w.camera.lookAt(w.player.position.clone().addScaledVector(direction, 100).setY(5))
      visit.update!(dt, 0)
      if (age > 4 && fake.object.position.distanceTo(previousCraft) > 100) {
        hiddenRelocations++
        expect(age).toBeGreaterThanOrEqual(VISIT_PREPARE_S + VISIT_APPROACH_S)
        expect(fake.presence).toBe(0)
      }
      previousCraft.copy(fake.object.position)
      if (age > headings[headings.length - 1][0] && fake.glow > 0.05 && fake.presence > 0.8) {
        toCraft.copy(fake.object.position).sub(w.camera.position).setY(0).normalize()
        litInFront ||= direction.dot(toCraft) > 0.94
      }
    }
    expect(litInFront).toBe(true)
    expect(hiddenRelocations).toBeLessThanOrEqual(1)
    expect(fake.disposed).toBe(true)
  })

  it('chooses a lower greeting pose when a ridge makes the centered standoff too high', () => {
    const w = world(), fake = fakeCraft()
    w.camera.aspect = 0.5
    w.camera.updateProjectionMatrix()
    const crest = 92
    const visit = createOpalVisit({
      game: w, terrain: { heightAt: (_x, z) => z >= -148 && z <= -142 ? crest : 0 },
      player: () => w.player, ready: () => true, choice, signal: new AbortController().signal,
      build: () => fake.craft,
    })
    let lowestLitPose = Infinity
    for (let elapsed = 0; elapsed < 40; elapsed += 0.1) {
      visit.update!(0.1, 0)
      if (fake.presence > 0.8 && fake.glow > 0.08) lowestLitPose = Math.min(lowestLitPose, fake.object.position.y)
    }
    expect(lowestLitPose).toBeLessThan(crest)
  })

  it('plans an approach, a pause and a departure, pausing in front of the player above the ground', () => {
    const hover = visitHover(new THREE.Vector3(10, 3, 20), new THREE.Vector3(0, 0, -1), () => 7, 21)
    expect(Math.hypot(hover.x - 10, hover.z - 20)).toBeCloseTo(VISIT_HOVER_DISTANCE, 5)
    expect(hover.z).toBeLessThan(20)
    expect(hover.y).toBeGreaterThan(7 + 21)
    // Approaches and leaves on opposite sides of the observer's view.
    const local = { x: hover.x - 10, y: hover.y - 1, z: hover.z - 20, yaw: hover.yaw }
    const plan = planVisitFlight({ heightAt: () => 7 }, local, 21, 1)
    const at = (t: number) => { const p = sampleVisitFlight(plan, t, { x: 0, z: 0, speed: 0 }); return { d: Math.hypot(p.x, p.z), x: p.x, z: p.z } }
    expect(at(0).d).toBeGreaterThan(VISIT_HOVER_DISTANCE * 4)
    expect(at(plan.approach).d).toBeCloseTo(VISIT_HOVER_DISTANCE, 0)
    expect(at(plan.approach + plan.pause / 2).d).toBeCloseTo(VISIT_HOVER_DISTANCE, 0)
    expect(at(plan.total).d).toBeGreaterThan(VISIT_HOVER_DISTANCE * 4)
    expect(at(plan.total).x * at(0).x).toBeLessThan(0)
    expect(plan.depart).toBeGreaterThan(plan.approach)
  })
})

describe('the visit holds automatic cruising only while its craft is here', () => {
  const choice = { shape: OPAL_SHAPES[2], finish: OPAL_SHAPES[2].finish }
  const scene = () => {
    const sc = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), player = new THREE.Object3D()
    camera.lookAt(0, 0, -1); camera.updateMatrixWorld(); sc.add(player)
    return { sc, camera, player }
  }
  const craft = () => ({ object: new THREE.Group(), setPresence() {}, update() {}, dispose() {} }) as unknown as Craft
  function run(o: { ready?: () => boolean; build?: () => Craft; steps?: number; abortAt?: number }) {
    const w = scene(), holds: boolean[] = [], ends: number[] = []
    const controller = new AbortController()
    const visit = createOpalVisit({
      game: { scene: w.sc, camera: w.camera } as never, terrain: { heightAt: () => 0 }, player: () => w.player,
      ready: o.ready ?? (() => true), choice, signal: controller.signal, build: o.build ?? craft,
      hold: on => holds.push(on), onEnd: () => ends.push(1),
    })
    const steps = o.steps ?? 60 * 240
    for (let i = 0; i < steps; i++) {
      if (i === o.abortAt) controller.abort()
      visit.update!(1 / 60, 0)
    }
    return { holds, ends, visit, controller, w }
  }

  it('holds from placement to departure and lets go once, ending once', () => {
    const r = run({})
    expect(r.holds).toEqual([true, false])
    expect(r.ends).toEqual([1])
  })

  it('lets go at once when the visit is cancelled mid-flight', () => {
    const r = run({ abortAt: 60 * 10 })
    expect(r.holds).toEqual([true, false])
    expect(r.ends).toEqual([1])
  })

  it('never holds for a player who never becomes ready, or a craft that cannot be built', () => {
    expect(run({ ready: () => false, steps: 60 * 60 }).holds).toEqual([])
    const failed = run({ build: () => { throw new Error('no craft') } })
    expect(failed.holds).toEqual([])
    expect(failed.ends).toEqual([1])
  })

  it('lets go when it is disposed', () => {
    const r = run({ steps: 60 * 6 })
    expect(r.holds).toEqual([true])
    r.visit.dispose!()
    expect(r.holds).toEqual([true, false])
  })

  it('registers visiting craft transparent halos/veils with water sorting and unregisters on dispose', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 4000)
    const player = new THREE.Object3D()
    const abort = new AbortController()
    const visit = createOpalVisit({
      game: { scene, camera },
      terrain: { heightAt: () => 0 },
      player: () => player,
      ready: () => true,
      choice: { shape: OPAL_SHAPES[0], finish: OPAL_SHAPES[0].finish },
      signal: abort.signal,
    })
    for (let i = 0; i < 120; i++) visit.update!(1 / 60, 0)
    const ufo = scene.getObjectByName('ufo-studies-visit')
    expect(ufo).toBeDefined()
    expect(trackedAcrossWater().get(ufo!)).toBe('above')
    expect(unsortedTransparent(scene)).toEqual([])
    const halos: THREE.Mesh[] = []
    ufo!.traverse(o => {
      const m = o as THREE.Mesh
      if (m.isMesh && (m.material as THREE.Material)?.transparent) halos.push(m)
    })
    expect(halos.length).toBeGreaterThan(0)
    for (const h of halos) expect(waterSortOf(h)).toBe('tracked')
    visit.dispose!()
    expect(trackedAcrossWater().has(ufo!)).toBe(false)
    expect(scene.getObjectByName('ufo-studies-visit')).toBeUndefined()
  })
})

describe('the flight has no jumps', () => {
  it('meets the pause and leaves it without a step in height or position', () => {
    for (const shape of OPAL_SHAPES) {
      const plan = planVisitFlight({ heightAt: () => 0 }, { x: 0, y: 30, z: -58, yaw: Math.PI }, shape.visitScale / 2, 1)
      for (const edge of [plan.approach, plan.approach + plan.pause]) {
        const reaction = { x: 15, z: -11, speed: 22 }
        const a = sampleVisitFlight(plan, edge - 1e-3, reaction), b = sampleVisitFlight(plan, edge + 1e-3, reaction)
        const yawDifference = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw))
        expect(Math.abs(yawDifference)).toBeLessThan(0.02)
        expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), `${shape.id} at ${edge}`).toBeLessThan(0.02)
      }
    }
  })
})

describe('the studies\' three shapes and their finishes', () => {
  it('offers only the triangle, the pyramid and the boomerang, and opens an old choice on the triangle', () => {
    expect([...ACTIVE_CRAFT_CHOICE_IDS]).toEqual(['triangle', 'pyramid', 'boomerang'])
    expect(OPAL_SHAPES.map(s => s.id)).toEqual(['triangle', 'pyramid', 'boomerang'])
    expect(readChoice(new URLSearchParams('u.craft=saucer'), 'u.craft', ACTIVE_CRAFT_CHOICE_IDS, 'triangle')).toBe('triangle')
  })

  it('builds every shape in every opalescent finish within the triangle budget', () => {
    expect([...OPAL_FINISHES]).toEqual([...OPAL_STYLE_IDS])
    for (const finish of OPAL_FINISHES) {
      const m = styleMaterials(finish)
      expect(m.hull.name).toContain('opal')
      for (const shape of OPAL_SHAPES) {
        const craft = generateCraft({ classId: shape.classId, form: shape.form, seed: shape.seed, scale: shape.visitScale, style: finish, lod: 0 })
        expect(craft.style).toBe(finish)
        expect(craft.triangles).toBeLessThanOrEqual(CRAFT_TRIANGLE_BUDGET[0])
        craft.dispose()
      }
    }
  })
})
