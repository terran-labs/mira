import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoxGeometry, Group, InstancedMesh, LineSegments, Matrix4, Mesh, MeshBasicNodeMaterial, SphereGeometry } from 'three/webgpu'
import { params } from '../../shared/params'
import { RideVehicleLook, RideVisibilityPreference, featureEdges, rideCentreClear, rideEdgeClear, rideVehicleVisibility, rideVisibilityMix } from '../../src/vehicles/effects/rideVisibility'
import { rideAuthoredMaterials } from '../../src/vehicles/effects/arrivalLook'

const id = rideVehicleVisibility.def.id

afterEach(() => {
  vi.unstubAllGlobals()
  params.set(id, 100)
  params.set(rideCentreClear.def.id, 0)
  params.set(rideEdgeClear.def.id, 0)
})

describe('ride vehicle visibility (issue 653)', () => {
  // The owner, 12 December 2026: first the solid surface fades, then below 50% a clean wireframe,
  // never the materialization scan. Bugs: a scan or X-ray look in ride view, a wire above 50%,
  // anything drawn at 0, an uneven fade.
  it('fades the solid evenly and brings in the wire only below 50%', () => {
    expect(rideVisibilityMix(100)).toEqual({ solid: 1, wire: 0 })
    for (let p = 100; p >= 0; p -= 5) {
      const { solid, wire } = rideVisibilityMix(p)
      expect(solid).toBeCloseTo(p / 100, 9)
      if (p >= 50 || p === 0) expect(wire, `wire at ${p}%`).toBe(0)
      else expect(wire, `wire at ${p}%`).toBeGreaterThan(0)
    }
    expect(Object.keys(rideVisibilityMix(25))).toEqual(['solid', 'wire'])
    expect(rideVehicleVisibility.def.betaDefault).toBeUndefined()
    // Production keeps the frame-wide look until the owner signs off.
    expect(rideCentreClear.def.default).toBe(0)
    expect(rideEdgeClear.def.default).toBe(0)
  })

  // Bug: a wire drawn along every triangle (noise) or along the seams of a smooth surface.
  it('draws only feature edges and boundaries', () => {
    const box = featureEdges(new BoxGeometry())
    expect(box?.count).toBe(24)
    expect(featureEdges(new SphereGeometry(1, 32, 16))).toBeNull()
  })

  it('remembers each vehicle across swaps and a fresh preference instance', () => {
    const entries = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
    })
    const prefs = new RideVisibilityPreference()
    prefs.select('buggy')
    expect(rideVehicleVisibility.value).toBe(100)
    params.set(id, 25)
    prefs.select('jet')
    expect(rideVehicleVisibility.value).toBe(100)
    params.set(id, 75)
    prefs.select('buggy')
    expect(rideVehicleVisibility.value).toBe(25)
    prefs.dispose()
    const reloaded = new RideVisibilityPreference()
    reloaded.select('jet')
    expect(rideVehicleVisibility.value).toBe(75)
    reloaded.dispose()
  })

  it('fades, wires and restores without a scan look, and leaves remote and pre-hidden parts alone', () => {
    const material = new MeshBasicNodeMaterial()
    const geometry = new BoxGeometry()
    const source = new InstancedMesh(geometry, material, 2)
    source.setMatrixAt(1, new Matrix4().makeTranslation(3, 0, 0))
    const remote = new Mesh(geometry, material)
    const hidden = new Mesh(geometry, material)
    hidden.visible = false
    const object = new Group().add(source, hidden)
    const look = new RideVehicleLook()
    const colors = { accent: 0x9bcaff, body: 0x112231 }
    look.select({ object, colors })
    const wires = () => source.children.filter((o): o is LineSegments => o instanceof LineSegments)
    const scans = () => source.children.filter(o => o.userData.arrival)

    look.apply(75)
    expect(source.material).not.toBe(material)
    expect(source.material.transparent).toBe(true)
    expect(remote.material).toBe(material)
    expect(material.transparent).toBe(false)
    expect(hidden.visible).toBe(false)
    expect(rideAuthoredMaterials.get(source)).toBe(material)
    expect(scans()).toHaveLength(0)
    expect(wires()).toHaveLength(2)
    expect(wires().every(w => !w.visible)).toBe(true)

    look.apply(50)
    expect(source.layers.mask).not.toBe(0)
    expect(wires().every(w => !w.visible)).toBe(true)

    look.apply(25)
    expect(wires().every(w => w.visible)).toBe(true)
    expect(wires()[1].matrix.elements[12]).toBe(3)
    expect(scans()).toHaveLength(0)

    look.apply(0)
    expect(source.layers.mask).toBe(0)
    expect(wires().every(w => !w.visible)).toBe(true)

    look.restore()
    expect(source.material).toBe(material)
    expect(source.layers.mask).toBe(1)
    expect(hidden.visible).toBe(false)

    // Full visibility with the vignette off draws the vehicle as authored; with it on, it fades.
    look.apply(100)
    expect(source.material).toBe(material)
    params.set(rideCentreClear.def.id, 60)
    look.apply(100)
    expect(source.material).not.toBe(material)
    params.set(rideCentreClear.def.id, 0)
    look.apply(100)
    expect(source.material).toBe(material)

    look.apply(25)
    look.select({ object: new Group().add(remote), colors })
    expect(source.material).toBe(material)
    expect(source.children).toHaveLength(0)
    expect(remote.material).toBe(material)
    look.dispose()
    geometry.dispose()
    material.dispose()
  })
})
