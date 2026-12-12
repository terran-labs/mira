import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoxGeometry, Group, InstancedMesh, Mesh, MeshBasicNodeMaterial } from 'three/webgpu'
import { params } from '../../shared/params'
import { RideVehicleLook, RideVisibilityPreference, rideVehicleVisibility, rideVisibilityMix } from '../../src/vehicles/effects/rideVisibility'
import { rideAuthoredMaterials } from '../../src/vehicles/effects/arrivalLook'
import { MovingBatch } from '../../src/vehicles/jetgen/MovingBatch'

const id = rideVehicleVisibility.def.id

afterEach(() => {
  vi.unstubAllGlobals()
  params.set(id, 100)
})

describe('ride vehicle visibility', () => {
  it('blends solid to X-ray to clear at the requested anchors', () => {
    expect(rideVisibilityMix(100)).toEqual({ solid: 1, xray: 0 })
    expect(rideVisibilityMix(75)).toEqual({ solid: .5, xray: .5 })
    expect(rideVisibilityMix(50)).toEqual({ solid: 0, xray: 1 })
    expect(rideVisibilityMix(25)).toEqual({ solid: 0, xray: .5 })
    expect(rideVisibilityMix(0)).toEqual({ solid: 0, xray: 0 })
    expect(rideVehicleVisibility.def.betaDefault).toBeUndefined()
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

  it('keeps newly deployed gear and independent copies visible in Ride X-ray', () => {
    const handle = new Mesh(new BoxGeometry(), new MeshBasicNodeMaterial())
    const gear = new Group().add(handle)
    const batch = new MovingBatch(gear, [handle], 'gear')
    const copy = handle.clone()
    gear.add(copy)
    gear.visible = false
    const look = new RideVehicleLook()
    try {
      look.select({ object: new Group().add(gear), colors: { accent: 0xffffff, body: 0xffffff } })
      look.apply(50)
      gear.visible = copy.visible = true
      for (const mesh of [batch.mesh, copy]) {
        expect(mesh.visible).toBe(true)
        expect(mesh.layers.mask).toBe(0)
        expect(mesh.children.some(child => child.userData.arrival && child.visible)).toBe(true)
      }
    } finally {
      look.dispose()
      batch.dispose()
      handle.geometry.dispose()
      handle.material.dispose()
    }
  })

  it('restores old materials without touching remote instances or pre-hidden parts', () => {
    const material = new MeshBasicNodeMaterial()
    const geometry = new BoxGeometry()
    const source = new InstancedMesh(geometry, material, 2)
    const remote = new Mesh(geometry, material)
    const hidden = new Mesh(geometry, material)
    hidden.visible = false
    const object = new Group().add(source, hidden)
    const look = new RideVehicleLook()
    const colors = { accent: 0x9bcaff, body: 0x112231 }
    look.select({ object, colors })
    look.apply(75)
    expect(source.material).not.toBe(material)
    expect(source.material.transparent).toBe(true)
    expect(remote.material).toBe(material)
    expect(material.transparent).toBe(false)
    expect(hidden.visible).toBe(false)
    const ghost = source.children.find(o => o.userData.arrival)
    expect(ghost).toBeInstanceOf(InstancedMesh)
    expect(rideAuthoredMaterials.get(source)).toBe(material)
    look.apply(50)
    expect(source.layers.mask).toBe(0)
    expect(ghost?.visible).toBe(true)
    look.apply(0)
    expect(ghost?.visible).toBe(false)
    expect(source.layers.mask).toBe(0)
    look.restore()
    expect(source.material).toBe(material)
    expect(source.layers.mask).toBe(1)
    expect(hidden.visible).toBe(false)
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
