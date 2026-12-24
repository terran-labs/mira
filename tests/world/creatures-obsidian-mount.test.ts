/**
 * Issue 863, the Emberling pack as it is drawn. What a player would see as a bug: animals that
 * keep moving in a paused game or an Ultra Shot, a pack that costs more than its budget, a world
 * left holding animals after it is torn down, or a pack that walks over to a visitor and never
 * goes back to its round.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { disturbanceListeners } from '../../src/world/disturbance'
import { wildlifeSourceCount, forEachWildlife } from '../../src/world/wildlifeRegistry'
import { newCreaturePose } from '../../src/world/creatures/pose'
import { OBSIDIAN_COUNTRY_CAST, createObsidianFauna } from '../../src/world/creatures/obsidianFauna'
import { RECIPE_IDS } from '../../shared/recipes'
import { emberlingPose, newEmberlingFrame } from '../../src/world/creatures/obsidianFauna/pack'
import { LAVA_FREEBOARD } from '../../src/world/creatures/obsidianFauna/species'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
const START = 1_800_000_000
const obsidian = PLANETS.find(recipe => recipe.id === 'obsidian')!

afterEach(() => setDayClock(() => Date.now() / 1000))

// Whether the ground at a seed's longest lookout leaves room for a walk-over is the world's
// business; that the walk-over exists at all is ours.
const walkOvers: string[] = []
afterAll(() => expect(walkOvers.filter(result => result === 'came').length, `walk-overs seen: ${walkOvers.join('; ')}`).toBeGreaterThanOrEqual(2))

/** The world is built with the room clock already at `at`, so the pack starts on that moment. */
function build(seed: number, at = START) {
  const data = sharedTerrain(seed, settingsForRecipe(obsidian)), sampler = new HeightSampler(data)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const game = { scene, camera, isPaused: false }
  const clock = { now: at }
  setDayClock(() => clock.now)
  const fauna = createObsidianFauna({ data, game: game as unknown as Game, sampler, liquidHeightAt: () => 0 })
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const lava = (x: number, z: number) => !(ground(x, z) > Math.max(0, lavaSurfaceAt(data.lava, x, z, -Infinity)) + LAVA_FREEBOARD * .5)
  const roots = () => scene.getObjectByName('Obsidian wildlife')!.children.filter(node => node.name.includes('Emberling') && !(node as THREE.Mesh).isMesh)
  /** Every bone matrix of every animal, as drawn. */
  const drawn = () => {
    scene.updateMatrixWorld(true)
    const out: number[] = []
    for (const mesh of scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]) {
      if (mesh.name === 'Wildlife warm-up') continue
      for (const bone of mesh.skeleton.bones) out.push(...bone.matrixWorld.elements)
    }
    return out
  }
  return { data, scene, camera, game, clock, fauna, ground, lava, roots, drawn }
}

describe.each(SEEDS)('the Emberling pack drawn on the old Obsidian look, seed %i', seed => {
  it('is offered only to worlds with obsidian country, within its budgets, and leaves nothing behind', () => {
    const sources = wildlifeSourceCount(), listeners = disturbanceListeners()
    const { data, scene, camera, fauna, roots, clock } = build(seed)
    try {
      // Obsidian is a region of Fire (#1093): offered on Fire and on the old look, nowhere else.
      expect(OBSIDIAN_COUNTRY_CAST.matches(data)).toBe(true)
      expect(OBSIDIAN_COUNTRY_CAST.matches({ settings: { ...data.settings, look: RECIPE_IDS.indexOf('volcanic') } })).toBe(true)
      expect(OBSIDIAN_COUNTRY_CAST.matches({ settings: { ...data.settings, look: RECIPE_IDS.indexOf('alpine') } })).toBe(false)
      expect(fauna.emberlings, 'a pack').toBeDefined()
      const animals = roots()
      expect(animals.length).toBe(5)
      // Per animal, by level: the part contract's budgets (small animal far level under 400).
      expect(fauna.triangles.emberling[0], 'near triangles each').toBeLessThanOrEqual(6000)
      expect(fauna.triangles.emberling[1], 'middle triangles each').toBeLessThanOrEqual(1500)
      expect(fauna.triangles.emberling[2], 'far triangles each').toBeLessThanOrEqual(400)
      expect(fauna.triangles.emberling[2], 'far triangles each').toBeGreaterThan(0)
      // A Glasswing is a large animal seen mostly from far off.
      expect(fauna.triangles.glasswing[0], 'Glasswing near triangles').toBeLessThanOrEqual(7000)
      expect(fauna.triangles.glasswing[1], 'Glasswing middle triangles').toBeLessThanOrEqual(2000)
      expect(fauna.triangles.glasswing[2], 'Glasswing far triangles').toBeLessThanOrEqual(500)
      expect(fauna.triangles.glasswing[2], 'Glasswing far triangles').toBeGreaterThan(0)
      // Standing in the middle of the pack, the five are at most two draws each.
      camera.position.copy(animals[0].position).add(new THREE.Vector3(0, 1, 2))
      fauna.update(1); clock.now += .1; fauna.update(1.1)
      const visible = (scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]).filter(mesh => mesh.visible)
      expect(visible.length, 'draws').toBeGreaterThan(0)
      // Five Emberlings at two draws each close up, three Glasswings at one or two.
      expect(visible.length, 'draws').toBeLessThanOrEqual(16)
      let seen = 0
      forEachWildlife((x, y, z) => { if (Number.isFinite(x + y + z)) seen++ })
      expect(seen, 'animals the bots are told of').toBe(8)
      expect(wildlifeSourceCount()).toBe(sources + 1)
    } finally { fauna.dispose() }
    expect(wildlifeSourceCount(), 'wildlife sources after dispose').toBe(sources)
    expect(disturbanceListeners(), 'listeners after dispose').toBe(listeners)
    expect(scene.getObjectByName('Obsidian wildlife'), 'scene after dispose').toBeUndefined()
    expect(scene.getObjectsByProperty('isSkinnedMesh', true).length, 'meshes after dispose').toBe(0)
  })

  it('holds perfectly still while the game is paused or the clock is stopped', () => {
    const { camera, game, clock, fauna, roots, drawn } = build(seed)
    try {
      camera.position.copy(roots()[0].position).add(new THREE.Vector3(3, 1.5, 3))
      let seconds = 1
      for (let i = 0; i < 20; i++) { fauna.update(seconds += .05); clock.now += .05 }
      const before = drawn()
      for (const value of before) if (!Number.isFinite(value)) throw Error(`Non-finite bone matrix, seed ${seed}`)
      // An Ultra Shot redraw: game time stands still while the room clock runs on.
      for (let i = 0; i < 5; i++) { clock.now += 1.7; fauna.update(seconds) }
      expect(drawn(), 'clock stopped').toEqual(before)
      game.isPaused = true
      for (let i = 0; i < 5; i++) { clock.now += 1.7; fauna.update(seconds += .05) }
      expect(drawn(), 'paused').toEqual(before)
      game.isPaused = false
      for (let i = 0; i < 3; i++) { fauna.update(seconds += .05); clock.now += .05 }
      expect(drawn(), 'moving again').not.toEqual(before)
    } finally { fauna.dispose() }
  })

  it('walks over to a parked visitor in file and is back on its round before the pack moves on', () => {
    const probe = build(seed)
    const pack = probe.fauna.emberlings!
    probe.fauna.dispose()
    const group = pack.plan.groups[0]
    // A moment when all five have just settled at a lookout with time in hand.
    const poses = group.members.map(() => newCreaturePose(2)), frame = newEmberlingFrame()
    let t0 = Number.NaN, spare = Infinity
    for (let t = START; t < START + group.cycle && Number.isNaN(t0); t += .5) {
      let ready = true
      for (let m = 0; m < poses.length && ready; m++) {
        emberlingPose(pack, m, t, probe.ground, poses[m], frame)
        ready = !poses[m].moving && poses[m].look > .99 && poses[m].until > 24
      }
      if (ready) { t0 = t; spare = Math.min(...poses.map(pose => pose.until)) }
    }
    // A round with no lookout long enough has no walk-over to check.
    if (Number.isNaN(t0)) return
    const leader = { x: poses[0].x, z: poses[0].z }
    let came = false
    const tried: string[] = []
    for (let turn = 0; turn < 8 && !came; turn++) {
      const world = build(seed, t0)
      try {
        const a = turn * Math.PI / 4
        const guest = new THREE.Vector3(leader.x + 8 * Math.cos(a), 0, leader.z + 8 * Math.sin(a))
        guest.y = world.ground(guest.x, guest.z) + 1.4
        world.camera.position.copy(guest)
        const animals = world.roots()
        let seconds = 1
        const step = () => { world.fauna.update(seconds += .1); world.clock.now += .1 }
        step()
        const seats = animals.map(node => node.position.clone())
        const nearest = animals.map(node => Math.hypot(node.position.x - guest.x, node.position.z - guest.z))
        const first = nearest.slice()
        for (let i = 0; i < Math.floor((spare - 1.2) / .1); i++) {
          step()
          for (const [m, node] of animals.entries()) {
            const p = node.position
            if (!Number.isFinite(p.x + p.y + p.z)) throw Error(`Non-finite visitor, member ${m}, seed ${seed}`)
            if (world.lava(p.x, p.z)) throw Error(`A visiting Emberling stands in lava, member ${m}, seed ${seed}`)
            const d = Math.hypot(p.x - guest.x, p.z - guest.z)
            // Curious, never crowding: it stops well short of the visitor.
            if (d < 1.5) throw Error(`Member ${m} came within ${d.toFixed(2)} m of the visitor, seed ${seed}`)
            nearest[m] = Math.min(nearest[m], d)
          }
        }
        came = nearest.every((d, m) => d < first[m] - .4)
        tried.push(String(world.scene.getObjectByName('Obsidian wildlife')!.userData.walkOver ?? 'never asked'))
        if (!came) continue
        // Just before the pack steps off, every one of them is standing exactly where it was.
        for (const [m, node] of animals.entries()) {
          expect(Math.hypot(node.position.x - seats[m].x, node.position.z - seats[m].z), `member ${m} back on its seat`).toBeLessThan(.05)
        }
      } finally { world.fauna.dispose() }
    }
    walkOvers.push(came ? 'came' : `seed ${seed}: ${tried.join(' | ')}`)
  })
})
