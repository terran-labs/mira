import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoxGeometry, BufferAttribute, CustomBlending, Group, InstancedMesh, Matrix4, Mesh, MeshBasicNodeMaterial, OneFactor, SphereGeometry } from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js'
import { params } from '../../shared/params'
import { RideVehicleLook, RideVisibilityPreference, featureEdges, markRideInterior, rideCentreClear, rideEdgeClear, rideVehicleVisibility, rideVisibilityMix } from '../../src/vehicles/effects/rideVisibility'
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
    // The vehicle's whole wire: one geometry drawn twice (halo, line), on the vehicle itself.
    const wires = () => object.children.filter((o): o is LineSegments2 => o instanceof LineSegments2)
    const scans = () => source.children.filter(o => o.userData.arrival)
    const depth = () => source.children.find(o => (o as Mesh).material && ((o as Mesh).material as MeshBasicNodeMaterial).colorWrite === false) as Mesh | undefined

    look.apply(75)
    expect(source.material).not.toBe(material)
    expect(source.material.transparent).toBe(true)
    expect(remote.material).toBe(material)
    expect(material.transparent).toBe(false)
    expect(hidden.visible).toBe(false)
    expect(rideAuthoredMaterials.get(source)).toBe(material)
    expect(scans()).toHaveLength(0)
    // Two draws for the whole vehicle, however many parts and instances it has.
    expect(wires()).toHaveLength(2)
    expect(wires()[0].geometry).toBe(wires()[1].geometry)
    expect(wires().every(w => !w.visible)).toBe(true)
    // Bug: the far side showing through. A depth-only copy draws just before the faded surface.
    expect(depth()?.visible).toBe(true)
    expect((depth()!.material as MeshBasicNodeMaterial).depthWrite).toBe(true)

    look.apply(50)
    expect(source.layers.mask).not.toBe(0)
    expect(wires().every(w => !w.visible)).toBe(true)

    look.apply(25)
    expect(wires().every(w => w.visible)).toBe(true)
    // The second instance's edges are written where that instance is (3 m along x).
    const ends = (wires()[0].geometry.attributes.instanceStart as unknown as { data: { array: Float32Array } }).data.array
    // A box has 12 edges: instance 1 is segments 12 to 23, six floats each (start, end).
    const meanX = () => { let xs = 0; for (let i = 12 * 6; i < 24 * 6; i += 3) xs += ends[i]; return xs / 24 }
    expect(meanX()).toBeCloseTo(3, 5)
    // A part that moves is rewritten where it now is.
    source.setMatrixAt(1, new Matrix4().makeTranslation(5, 0, 0)); look.apply(25)
    expect(meanX()).toBeCloseTo(5, 5)
    expect(scans()).toHaveLength(0)

    // Bug: fittings other systems draw on the vehicle (its physical headlamps) left solid in a faded
    // view. They read the solid share the look publishes, and it is gone once the look is off.
    expect(object.userData.rideSolid).toBeCloseTo(.25, 9)
    look.apply(0)
    expect(source.layers.mask).toBe(0)
    expect(wires().every(w => !w.visible)).toBe(true)
    expect(depth()?.visible).toBe(false)

    look.restore()
    expect(object.userData.rideSolid).toBeUndefined()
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
    expect(object.children.some(o => o instanceof LineSegments2)).toBe(false)
    expect(remote.material).toBe(material)
    look.dispose()
    geometry.dispose()
    material.dispose()
  })

  // Bug: the cabin's seats and dash drawn as wire ("ultra clean" is the owner's phrase).
  it('draws no wire on the cabin, a separate part or a merged surface', () => {
    const shell = new MeshBasicNodeMaterial(), seat = new MeshBasicNodeMaterial()
    const body = new Mesh(new BoxGeometry(), shell), cabin = new Mesh(new BoxGeometry(), seat)
    const object = new Group().add(body, cabin)
    markRideInterior(object, m => m === seat)
    expect(cabin.userData.rideInterior).toBe(true)
    const look = new RideVehicleLook()
    look.select({ object, colors: { accent: 0xffffff, body: 0 } })
    look.apply(25)
    const line = object.children.find((o): o is LineSegments2 => o instanceof LineSegments2)!
    // Only the shell's 12 box edges: the cabin box adds none.
    expect((line.geometry.attributes.instanceStart as unknown as { count: number }).count).toBe(12)
    // Bug: from the seat the cabin's depth hid the shell's outline. A cabin part writes no depth.
    const depthOf = (m: Mesh) => m.children.find(o => (o as Mesh).material && ((o as Mesh).material as MeshBasicNodeMaterial).colorWrite === false) as Mesh | undefined
    expect(depthOf(body)).toBeDefined()
    expect(depthOf(cabin)).toBeUndefined()
    look.dispose()
    // A merged body: its cabin surface (surfaceId 1) draws no edges.
    const merged = new BoxGeometry().toNonIndexed()
    const ids = new Float32Array(merged.attributes.position.count)
    for (let i = 0; i < ids.length; i++) ids[i] = i < ids.length / 2 ? 0 : 1
    merged.setAttribute('surfaceId', new BufferAttribute(ids, 1))
    const full = featureEdges(merged.clone())!.count
    merged.userData.rideInteriorSurfaces = new Set([1])
    expect(featureEdges(merged)!.count).toBeLessThan(full)
    // ...and its depth copy discards the cabin surface.
    const mergedMesh = new Mesh(merged, new MeshBasicNodeMaterial())
    const look2 = new RideVehicleLook()
    look2.select({ object: new Group().add(mergedMesh), colors: { accent: 0xffffff, body: 0 } })
    look2.apply(50)
    const mergedDepth = depthOf(mergedMesh)!.material as MeshBasicNodeMaterial
    expect(mergedDepth.alphaTest).toBe(.5)
    expect(mergedDepth.opacityNode).toBeTruthy()
    look2.dispose()
  })

  // Bug: a part that writes its own output (the jet's thruster plumes) staying solid.
  it('fades a material that writes its own output', () => {
    const plume = new MeshBasicNodeMaterial({ transparent: true })
    // Premultiplied, as the jet's plumes: the colour is added whatever the alpha, so it must be scaled too.
    plume.blending = CustomBlending; plume.blendSrc = OneFactor
    plume.outputNode = vec4(1, 1, 1, 1)
    const mesh = new Mesh(new BoxGeometry(), plume)
    const look = new RideVehicleLook()
    look.select({ object: new Group().add(mesh), colors: { accent: 0xffffff, body: 0 } })
    look.apply(50)
    const fade = mesh.material as MeshBasicNodeMaterial
    expect(fade).not.toBe(plume)
    expect(fade.outputNode).not.toBe(plume.outputNode)
    look.dispose()
  })
})
