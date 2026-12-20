import * as T from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { initPhysics } from '../../src/core/physics'
import { Omega } from '../../src/vehicles/omega/Omega'
import {
  addOmegaInstrumentGeometry, OMEGA_INSTRUMENT_TRIANGLES, OmegaInstruments, omegaInstrumentReading,
} from '../../src/vehicles/omega/omegaInstruments'
import { mergeStatic, mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { stockDraws } from '../../src/vehicles/skins/stockDraws'
import { IMPERIAL, METRIC } from '../../src/ui/units'
import { harness } from './harness'

function dashboard() {
  const screen = new T.MeshStandardMaterial(), matte = new T.MeshStandardMaterial()
  const base = new T.Group(), node = new T.Group()
  const stock = () => stockDraws(base, node, 'body', { screen, matte }, () => {
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.Float32BufferAttribute([
      -0.573, 0.481, -0.491, -0.327, 0.481, -0.491,
      -0.573, 0.389, -0.468, -0.327, 0.389, -0.468,
    ], 3))
    geometry.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2))
    geometry.setIndex([0, 2, 3, 0, 3, 1])
    geometry.computeVertexNormals()
    const fascia = new T.Group()
    fascia.add(new T.Mesh(geometry, screen))
    const finishInstruments = addOmegaInstrumentGeometry(fascia, screen, matte)!
    mergeStatic(fascia, true)
    finishInstruments(fascia)
    return fascia
  })
  return { stock, screen, matte }
}

describe('Omega instrument strip', () => {
  it('clears the previous wheel drive reading when Zorb takes over', async () => {
    await initPhysics()
    const h = harness()
    const omega = new Omega(h.game, h.terrain, new T.Vector3(0, 2, 0), 0, 0)
    try {
      omega.isLocal = false
      omega['instrumentDrive'] = 0.5
      omega.input.zorb = true
      h.step(omega)
      expect(omega.zorbed).toBe(true)
      expect(omega['instrumentDrive']).toBe(0)
    } finally {
      omega.dispose()
      h.world.free()
    }
  })

  it('matches HUD units and quantizes a bounded drive reading', () => {
    expect(omegaInstrumentReading(20, 0.546, METRIC)).toEqual({ speed: 72, drive: 55, imperial: false })
    expect(omegaInstrumentReading(-20, 1.4, IMPERIAL)).toEqual({ speed: 45, drive: 100, imperial: true })
    expect(omegaInstrumentReading(NaN, NaN, METRIC)).toEqual({ speed: 0, drive: 0, imperial: false })
  })

  it('stays in the hull draw and gives cached mounts independent updates', () => {
    const { stock, screen, matte } = dashboard()
    const a = stock(), b = stock()
    expect(a.children).toHaveLength(1)
    expect(b.children).toHaveLength(1)
    const aMesh = a.children[0] as T.Mesh, bMesh = b.children[0] as T.Mesh
    expect(aMesh.geometry).toBe(bMesh.geometry)
    expect(mergedSurfaces.get(aMesh.material as T.Material)).toEqual([matte, screen])
    expect(aMesh.geometry.getAttribute('position').count / 3).toBe(2 + OMEGA_INSTRUMENT_TRIANGLES)
    expect(OMEGA_INSTRUMENT_TRIANGLES).toBeLessThanOrEqual(100)

    const aDisplay = OmegaInstruments.mount(a)!
    const bDisplay = OmegaInstruments.mount(b)!
    const aPosition = aMesh.geometry.getAttribute('position') as T.BufferAttribute
    const bPosition = bMesh.geometry.getAttribute('position') as T.BufferAttribute
    const initialB = bPosition.array.slice()
    aPosition.clearUpdateRanges()

    aDisplay.update(20, 0.5, METRIC)
    expect(aPosition.array.slice(0, 18)).toEqual(initialB.slice(0, 18))
    expect(aPosition.array).not.toEqual(initialB)
    expect(bPosition.array).toEqual(initialB)
    expect(aPosition.updateRanges).toEqual([{ start: 18, count: OMEGA_INSTRUMENT_TRIANGLES * 9 }])
    const version = aPosition.version
    aDisplay.update(20.01, 0.501, METRIC)
    expect(aPosition.version).toBe(version)

    bDisplay.update(20, 0.5, METRIC)
    expect(bPosition.array).toEqual(aPosition.array)
    bDisplay.update(20, 0.5, IMPERIAL)
    expect(bPosition.array).not.toEqual(aPosition.array)
  })

  it('leaves the legacy screen material intact if there is no exported quad', () => {
    const screen = new T.MeshStandardMaterial(), matte = new T.MeshStandardMaterial()
    const fascia = new T.Group()
    const legacy = new T.Mesh(new T.BoxGeometry(), screen)
    fascia.add(legacy)
    expect(addOmegaInstrumentGeometry(fascia, screen, matte)).toBeUndefined()
    expect(fascia.children).toEqual([legacy])
    expect(legacy.material).toBe(screen)
  })
})
