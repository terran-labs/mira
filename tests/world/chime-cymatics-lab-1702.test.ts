/**
 * Futuristic Sci-Fi Cymatics Lab + "Sand that listens" invariants (#1702).
 *
 * Covers:
 * 1. Intentional siting near the Fire keystone species home base (Chime Sanctuary) on Seed 504515
 *    and other Fire seeds, clear of terrain hazards, sanctuary approach, and space bases.
 * 2. Zero extra shaders/pipelines: every sanctuary and satellite lab rig mesh shares `look.plate`,
 *    indexed geometry, `['position', 'normal', 'uv']`, `receiveShadow = true`, and passes shader validation.
 * 3. "Sand that listens": deterministic RPM/throttle and horn frequency coupling that re-forms
 *    Chladni patterns smoothly across idle, low RPM, high RPM, and horn pulses, identically on
 *    every client in a room (including remote vehicle state and relayed horns).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Mesh, PerspectiveCamera, Scene } from 'three/webgpu'
import { wrapDistance } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { ChimePlates } from '../../src/world/chime/ChimePlates'
import {
  clearChimeHorns,
  frequencyTint,
  listenAtSite,
  recordChimeHorn,
  vehicleAcousticHz,
} from '../../src/world/chime/listen'
import { chimeSites, singerPlace } from '../../src/world/chime/sites'
import { setWorldPeople, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { validateShaderMesh } from '../lib/shaderScope'

const fireSettings = () => settingsForRecipe(PLANETS.find(p => p.id === 'volcanic')!)

afterEach(() => {
  clearChimeHorns()
  setWorldVehicles(() => [])
  setWorldPeople(() => [])
})

describe('Sci-Fi Cymatics Lab & Sand That Listens (#1702)', () => {
  it.each([504515, 982014, 7])('sites satellite cymatics arrays near the Chime Sanctuary on Fire seed %i', seed => {
    const data = generateTerrain(seed, fireSettings())
    const sites = chimeSites(data)
    const home = singerPlace(data)
    expect(home).toBeDefined()
    const sanctuary = sites[home!.site]
    expect(sanctuary?.sanctuary).toBeDefined()
    const satellites = sites.filter((_, i) => i !== home!.site)
    expect(satellites.length).toBeGreaterThan(0)
    // Every satellite cymatics array sits intentionally near the keystone species' sanctuary,
    // clear of the sanctuary court (52 m+) yet within the surrounding research campus (<= 245 m).
    for (const sat of satellites) {
      const dist = wrapDistance(sat.x, sat.z, sanctuary.x, sanctuary.z, data.size)
      expect(dist).toBeGreaterThanOrEqual(52)
      expect(dist).toBeLessThanOrEqual(245)
    }
  })

  it('builds sci-fi sanctuary and satellite lab rigs on the single shared plate shader with zero extra pipelines', () => {
    const data = generateTerrain(504515, fireSettings())
    const scene = new Scene(), camera = new PerspectiveCamera()
    const sanctuary = chimeSites(data).find(s => s.sanctuary)!
    camera.position.set(sanctuary.x, sanctuary.y + 8, sanctuary.z + 12)
    const game = { scene, camera, add() {}, remove() {} } as unknown as Game
    const plates = new ChimePlates(game, { data }, { roomTime: () => 12 })
    try {
      plates.update(0.02)
      const root = scene.getObjectByName('chime-plates')!
      const plateMesh = root.getObjectByName('chime-plate') as Mesh
      expect(plateMesh).toBeDefined()
      const courtStone = root.getObjectByName('chime-court-stone') as Mesh
      const courtBrass = root.getObjectByName('chime-court-brass') as Mesh
      const courtEmit = root.getObjectByName('chime-court-emitter') as Mesh
      const arrayChassis = root.getObjectByName('chime-array-chassis') as Mesh
      const arrayBrass = root.getObjectByName('chime-array-brass') as Mesh
      const arrayEmit = root.getObjectByName('chime-array-emitter') as Mesh
      const all = [plateMesh, courtStone, courtBrass, courtEmit, arrayChassis, arrayBrass, arrayEmit]
      for (const mesh of all) {
        expect(mesh, 'rig mesh exists').toBeDefined()
        expect(mesh.material).toBe(plateMesh.material)
        expect(mesh.receiveShadow).toBe(true)
        expect(mesh.geometry.index).not.toBeNull()
        expect(Object.keys(mesh.geometry.attributes)).toEqual(['position', 'normal', 'uv'])
        for (const attr of Object.values(mesh.geometry.attributes)) {
          expect(attr.array.every(Number.isFinite)).toBe(true)
        }
        expect(validateShaderMesh(mesh)).toEqual([])
      }
    } finally {
      plates.dispose()
    }
  })

  it('couples nearest vehicle engine RPM and local/remote horn pulses deterministically into Chladni modes', () => {
    const data = generateTerrain(504515, fireSettings())
    const sites = chimeSites(data)
    const targetIdx = sites.findIndex(s => !s.sanctuary)
    expect(targetIdx).toBeGreaterThanOrEqual(0)
    const site = sites[targetIdx]

    // Deterministic engine pitch increases monotonically with RPM/throttle and matches across clients.
    const lowCar: WorldPerson = { id: 10, vehicle: 'buggy', x: site.x + 6, y: site.y + 1, z: site.z, vx: 3, vz: 0, throttle: 0.15 }
    const highCar: WorldPerson = { id: 10, vehicle: 'buggy', x: site.x + 6, y: site.y + 1, z: site.z, vx: 22, vz: 0, throttle: 1.0 }
    const remoteCopy: WorldPerson = { ...highCar }
    expect(vehicleAcousticHz(highCar)).toBeGreaterThan(vehicleAcousticHz(lowCar))
    expect(vehicleAcousticHz(remoteCopy)).toBe(vehicleAcousticHz(highCar))
    expect(frequencyTint(vehicleAcousticHz(highCar))).toBeGreaterThan(frequencyTint(vehicleAcousticHz(lowCar)))

    // Two clients receiving vehicles in opposite list order agree on the exact same listening state.
    const farCar: WorldPerson = { id: 2, vehicle: 'tank', x: site.x + 18, y: site.y + 1, z: site.z, vx: 12, vz: 0, throttle: 0.8 }
    const a = listenAtSite(site, data.size, 20, [lowCar, farCar])
    const b = listenAtSite(site, data.size, 20, [farCar, lowCar])
    expect(a.active).toBe(true)
    expect(a.source).toBe('engine')
    expect(b.hz).toBe(a.hz)
    expect(b.tint).toBe(a.tint)

    // Live ChimePlates re-forms Chladni sand figure between low RPM, high RPM, and horn pulse.
    const scene = new Scene(), camera = new PerspectiveCamera()
    camera.position.set(site.x, site.y + 6, site.z + 10)
    const game = { scene, camera, add() {}, remove() {} } as unknown as Game
    let now = 30
    let activeCar: WorldPerson = lowCar
    setWorldVehicles(() => [activeCar])
    const plates = new ChimePlates(game, { data }, { roomTime: () => now })
    try {
      plates.update(0.05)
      now += 0.65
      plates.update(0.05)
      const masterPlate = plates['standing'].find(s => s.site === targetIdx && s.index === 3)!.plate
      const lowKey = masterPlate.figureKey
      expect(lowKey.length).toBeGreaterThan(0)
      expect(plates.listeningAt(targetIdx)?.source).toBe('engine')

      // Revving up shifts resonant frequency and writes a distinct Chladni pattern.
      activeCar = highCar
      now += 0.75
      plates.update(0.05)
      now += 0.75
      plates.update(0.05)
      const highKey = masterPlate.figureKey
      expect(highKey).not.toBe(lowKey)

      // A relayed horn pulse overrides engine RPM with a bright harmonic triad and high excitation.
      recordChimeHorn(now, { x: site.x + 8, y: site.y + 1, z: site.z }, 523.25)
      now += 0.75
      plates.update(0.05)
      const hornSignal = plates.listeningAt(targetIdx)
      expect(hornSignal?.source).toBe('horn')
      expect(hornSignal?.energy).toBeGreaterThan(0.8)
      const hornKey = masterPlate.figureKey
      expect(hornKey).not.toBe(highKey)
    } finally {
      plates.dispose()
    }
  })
})
