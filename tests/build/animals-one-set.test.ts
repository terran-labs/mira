/**
 * One set of animals, whoever asks for them and when (#542).
 *
 * The bugs this catches: somebody paints while the host moves the sea, or while the leads or the mushrooms change. Both have the
 * animals made again. The stroke's making began first and ended last, and put its set beside the other's, which nobody moved any
 * more: animals frozen in place until a reload. And somebody cuts a tree and takes that back at once: the animals already asked
 * lived on as if it were gone, on other rounds than whoever came later saw.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { drain, type SliceStep } from '../../src/core/sliced'
import type { CastHandle, CastMember } from '../../src/world/creatures/cast'
import type { DrylandsHandle } from '../../src/world/creatures/drylandFauna'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { changedGround, GroundTiles } from '../../src/world/terrain/groundTiles'
import { LavaBankField } from '../../src/world/terrain/lavaBanks'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { openGround } from './homeGround'

const SEED = 5
afterEach(() => setDayClock(() => Date.now() / 1000))

/** The terrain with nothing but its animals in it. */
function animalsOf(data: TerrainData) {
  const scene = new THREE.Scene()
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
    game: { scene, camera: new THREE.PerspectiveCamera(), isPaused: false, worldInView: false, add() {}, remove() {} },
    marsRocks: { obstacles: () => [] }, grottos: { laid: () => [] }, glacialFlora: { *planSteps() { return [] } },
    volcanics: { banks: new LavaBankField() }, leads: { plan: null }, faunaKeep: new Keepsakes(),
  }) as { data: TerrainData; sampler: HeightSampler; fauna?: CastHandle; refreshFauna(): void; faunaSteps(changed: GroundTiles | null): Generator<SliceStep, void> }
  const stand = (now: TerrainData) => { terrain.data = now; terrain.sampler = new HeightSampler(now) }
  stand(data)
  terrain.refreshFauna()
  return { scene, terrain, stand }
}

function desert(): TerrainData {
  setDayClock(() => 1_800_000_000)
  applyPlanet('badlands', SEED, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  return openGround(generateTerrain(SEED, currentTerrainSettings()))
}

it('leaves one set when they are asked for again half way through a stroke', () => {
  const plain = desert(), { scene, terrain, stand } = animalsOf(plain)
  // A house where the prairie dogs live has them made again.
  const { x, z } = (terrain.fauna!.living[0].member as unknown as DrylandsHandle).site!
  const built = openGround(generateTerrain(SEED, currentTerrainSettings(), { scatterKeepOut: [{ x, z, x2: x, z2: z, r: 5 }] }))
  built.made = plain
  stand(built)
  let steps = 0
  const before = terrain.fauna!.living[0].member, stroke = terrain.faunaSteps(changedGround(plain, built))
  while (!stroke.next().done) steps++
  expect(terrain.fauna!.living[0].member, 'the stroke has them made again').not.toBe(before)
  const set = scene.children.length
  expect(set).toBeGreaterThan(0)
  expect(steps, 'pieces a stroke makes them in').toBeGreaterThan(1)
  for (let at = 1; at <= steps; at++) {
    stand(plain)
    terrain.refreshFauna()
    stand(built)
    const late = terrain.faunaSteps(changedGround(plain, built))
    for (let i = 0; i < at; i++) late.next()
    terrain.refreshFauna()
    const now = terrain.fauna
    drain(late)
    expect(terrain.fauna, `those made last are the ones that live, ${at} pieces in`).toBe(now)
    expect(scene.children.length, `things in the scene, ${at} pieces in`).toBe(set)
  }
  terrain.fauna!.dispose()
  expect(scene.children.length, 'nobody left behind').toBe(0)
}, 60_000)

it('counts a tree that was cut and came back before all of them had been asked', () => {
  const plain = desert(), tree = (x: number) => ({ ...plain, treePlan: undefined, trees: Float32Array.from({ length: TREE_STRIDE }, (_, i) => [x, 0, 300][i] ?? 1) })
  const stood = tree(300), cut = tree(400), { terrain, stand } = animalsOf(stood), there = new GroundTiles(plain.size)
  there.mark(300, 300)
  const said: boolean[] = [], [{ member }] = terrain.fauna!.living as readonly { member: CastMember }[]
  member.stays = function* (_ctx, _spared, untouched) { said.push(untouched(there)); yield; return true }
  const nothing = () => new GroundTiles(plain.size), ask = () => terrain.faunaSteps(nothing())
  stand(cut)
  const first = ask()
  while (!said.length) first.next()
  // Taken back before the first of them had answered.
  first.return()
  stand(stood)
  drain(ask())
  drain(ask())
  expect(said, 'untouched: once it is cut, once it is back, and when no more has happened').toEqual([false, false, true])
  terrain.fauna!.dispose()
}, 60_000)

// The bug this catches: an animal that planned again and lives on had looked at other ground than before, which was on nobody's list.
// Dug up later, that ground left it on a round that whoever came later did not see.
it('notices a stroke on ground it looked at only when it was asked whether it stays', () => {
  const plain = desert(), { terrain } = animalsOf(plain), [one] = terrain.fauna!.living as readonly { member: CastMember; asked?: GroundTiles }[]
  const x = [...Array(28)].map((_, i) => i * 70 - 950).find(at => !one.asked!.touches(at, 600, 100))!
  expect(x, 'ground it never looked at').toBeDefined()
  const said: boolean[] = [], dug = new GroundTiles(plain.size)
  dug.mark(x, 600)
  one.member.stays = (ctx, spared) => { said.push(spared()); ctx.sampler.heightAt(x, 600); return true }
  drain(terrain.faunaSteps(new GroundTiles(plain.size)))
  drain(terrain.faunaSteps(dug))
  expect(said, 'spared: before anything happened, and once that ground was dug up').toEqual([true, false])
  terrain.fauna!.dispose()
}, 60_000)
