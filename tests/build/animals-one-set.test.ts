/**
 * One set of animals, whoever asks for them and when (#542).
 *
 * The bug this catches: somebody paints while the host moves the sea, or while the leads or the mushrooms change. Both have the
 * animals made again. The stroke's making began first and ended last, and put its set beside the other's, which nobody moved any
 * more: animals frozen in place until a reload.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { drain, type SliceStep } from '../../src/core/sliced'
import type { CastHandle } from '../../src/world/creatures/cast'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { changedGround, type GroundTiles } from '../../src/world/terrain/groundTiles'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { openGround } from './homeGround'

afterEach(() => setDayClock(() => Date.now() / 1000))

it('leaves one set when they are asked for again half way through a stroke', () => {
  setDayClock(() => 1_800_000_000)
  applyPlanet('badlands', 45190, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const plain = openGround(generateTerrain(45190, currentTerrainSettings())), scene = new THREE.Scene()
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
    game: { scene, camera: new THREE.PerspectiveCamera(), isPaused: false, worldInView: false, add() {}, remove() {} },
    marsRocks: { obstacles: () => [] }, grottos: { laid: () => [] }, glacialFlora: { *planSteps() { return [] } },
    leads: { plan: null }, faunaKeep: new Keepsakes(),
  }) as { data: TerrainData; sampler: HeightSampler; fauna?: CastHandle; refreshFauna(): void; faunaSteps(changed: GroundTiles | null): Generator<SliceStep, void> }
  const stand = (data: TerrainData) => { terrain.data = data; terrain.sampler = new HeightSampler(data) }
  stand(plain)
  terrain.refreshFauna()
  // A house where the first of them live has them made again.
  const { member } = terrain.fauna!.living[0], [{ x, z }] = [...(member.ways?.() ?? member.grounds?.() ?? [])]
  const built = openGround(generateTerrain(45190, currentTerrainSettings(), { scatterKeepOut: [{ x, z, x2: x, z2: z, r: 5 }] }))
  built.made = plain
  stand(built)
  let steps = 0
  const before = terrain.fauna!.living[0].member, stroke = terrain.faunaSteps(changedGround(plain, built))
  while (!stroke.next().done) steps++
  expect(terrain.fauna!.living[0].member, 'the stroke has them made again').not.toBe(before)
  const set = scene.children.length
  expect(set).toBeGreaterThan(0)
  expect(steps, 'pieces a stroke makes them in').toBeGreaterThan(4)
  for (const share of [0, .3, .6, .9]) {
    stand(plain)
    terrain.refreshFauna()
    stand(built)
    const late = terrain.faunaSteps(changedGround(plain, built))
    for (let i = 0; i <= steps * share; i++) late.next()
    terrain.refreshFauna()
    const now = terrain.fauna
    drain(late)
    expect(terrain.fauna, `those made last are the ones that live, ${share} of the way`).toBe(now)
    expect(scene.children.length, `things in the scene, ${share} of the way`).toBe(set)
  }
  terrain.fauna!.dispose()
  expect(scene.children.length, 'nobody left behind').toBe(0)
}, 60_000)
