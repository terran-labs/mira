// The landmark's chorus (#939) in the system that draws it. The bug this catches: the setting that
// turns the chorus on being ignored, so that every room gets it, or no room does.
import { afterEach, beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { landmarkChorus } from '../../shared/previewParams'
import { createWorld, initPhysics } from '../../src/core/physics'
import { setWorldPeople } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { landmarkResonance } from '../../src/world/terrain/landmarkResonance'
import { Monument } from '../../src/world/terrain/MonumentSystem'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

beforeAll(initPhysics)
afterEach(() => {
  landmarkChorus.value = landmarkChorus.def.default
  setWorldPeople(() => [])
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

it('answers two people only while the world has the chorus on', () => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  const data = generateTerrain(1, currentTerrainSettings())
  sealSeam(data)
  const m = data.monument!, camera = new THREE.PerspectiveCamera()
  camera.position.set(m.x + 200, m.y + 20, m.z)
  const monument = new Monument(new THREE.Scene(), createWorld(9.81), new HeightSampler(data), camera)
  const light = (monument as unknown as { fxColor: { value: THREE.Color } }).fxColor.value
  setWorldPeople(() => [{ id: 1, x: m.x + 3, y: m.y, z: m.z }, { id: 2, x: m.x, y: m.y, z: m.z - 6 }])
  const motes = () => ((monument as unknown as { fxMesh: THREE.Mesh }).fxMesh.geometry as THREE.InstancedBufferGeometry).instanceCount
  const run = (on: number) => { landmarkChorus.value = on; for (let i = 0; i < 1200; i++) monument.update(1 / 60); return { gathered: landmarkResonance.gathered, chorus: landmarkResonance.chorus, light: light.r + light.g + light.b, motes: motes() } }
  const off = run(0), on = run(1)
  expect(off).toMatchObject({ gathered: 0, chorus: 1 })
  expect(on).toMatchObject({ gathered: 2, chorus: 2 })
  expect(on.light).toBeGreaterThan(off.light)
  expect(on.motes).toBeGreaterThan(off.motes)
  // Turned off again, it lets the voice and the light go.
  expect(run(0)).toEqual(off)
  monument.dispose()
}, 60_000)
