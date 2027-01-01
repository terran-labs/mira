import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { ItMarker, buildItMarkerGeometry } from '../../src/net/ItMarker'
import { BEAM_HALF_WIDTH } from '../../src/world/markers/glyphs'
import type { Game } from '../../src/core/Game'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import {
  itMarkerTarget, itMarkerVisible, localMarkerLift,
  LOCAL_LIFT_MAX, LOCAL_LIFT_MIN, LOCAL_MIN_CAMERA_DISTANCE, LOCAL_SCREEN_FRACTION,
} from '../../src/net/itMarkerRules'

const me = { name: 'me' }, them = { name: 'them' }
const vehicles = new Map<number, typeof me>([[1, me], [2, them]])
const vehicleOf = (id: number) => vehicles.get(id)

describe('it marker visibility', () => {
  it('shows over the local player when they are it, seen from the chase camera', () => {
    const target = itMarkerTarget(true, 1, vehicleOf)
    expect(target).toBe(me)
    expect(itMarkerVisible(target, me, 9.4)).toBe(true)
  })
  it('hides the local marker when the camera is inside the car (first person)', () => {
    expect(itMarkerVisible(me, me, 0)).toBe(false)
    expect(itMarkerVisible(me, me, LOCAL_MIN_CAMERA_DISTANCE - 0.01)).toBe(false)
  })
  it('shows over a remote player who is it, near or far', () => {
    const target = itMarkerTarget(true, 2, vehicleOf)
    expect(target).toBe(them)
    expect(itMarkerVisible(target, me, 0)).toBe(true)
    expect(itMarkerVisible(target, me, 5000)).toBe(true)
  })
  it('shows nothing when nobody is it, or it is someone we have no vehicle for', () => {
    expect(itMarkerTarget(true, 0, vehicleOf)).toBeNull()
    expect(itMarkerTarget(true, 99, vehicleOf)).toBeNull()
    expect(itMarkerVisible(null, me, 9)).toBe(false)
  })
  it('shows nothing in a mode without tag (king of the hill)', () => {
    expect(itMarkerTarget(false, 1, vehicleOf)).toBeNull()
    expect(itMarkerTarget(false, 2, vehicleOf)).toBeNull()
  })
})

describe('local marker placement', () => {
  // Default chase camera: 3 m clearance plus 6.25 m arm, raised by 0.15 of that.
  const arm = 3 + 6.25, rise = arm * 0.15

  it('sits the set fraction of the half field of view above the camera horizon', () => {
    const lift = localMarkerLift(arm, rise, 80)
    const angle = Math.atan2(lift - rise, arm)
    expect(angle).toBeCloseTo((40 * Math.PI / 180) * LOCAL_SCREEN_FRACTION, 6)
    // Clear of the car (about 1.5 m tall) and well inside the top of the view.
    expect(lift).toBeGreaterThan(4)
    const ndcY = Math.tan(angle) / Math.tan(40 * Math.PI / 180)
    expect(ndcY).toBeGreaterThan(0.3)
    expect(ndcY).toBeLessThan(0.6)
  })
  it('never floats lower than a remote marker nor higher than the cap', () => {
    expect(localMarkerLift(0, 0.95, 80)).toBe(LOCAL_LIFT_MIN)
    expect(localMarkerLift(500, 50, 80)).toBe(LOCAL_LIFT_MAX)
    expect(localMarkerLift(Number.NaN, 1, 80)).toBe(LOCAL_LIFT_MIN)
  })
  it('rises with camera distance and a wider field of view', () => {
    expect(localMarkerLift(12, rise, 80)).toBeGreaterThan(localMarkerLift(9, rise, 80))
    expect(localMarkerLift(9, rise, 100)).toBeGreaterThan(localMarkerLift(9, rise, 60))
  })
})

describe('it marker geometry', () => {
  it('keeps a distant beam wider than a pixel without stretching the diamond or the shaft', () => {
    const camera = new THREE.PerspectiveCamera(80, 390 / 844)
    const renderer = { domElement: { height: 844 }, getPixelRatio: () => 1 }
    const marker = new ItMarker({ scene: new THREE.Scene(), camera, renderer } as unknown as Game)
    marker.target = { kind: 'buggy', object: new THREE.Group(), zorb: { active: false } } as unknown as Vehicle
    try {
      for (const distance of [120, 42, 8]) {
        camera.position.z = distance
        marker.update(1 / 60)
        const width = 2 * (BEAM_HALF_WIDTH + marker.mesh.beamSpread)
        const pixels = width * renderer.domElement.height * camera.projectionMatrix.elements[5] / (2 * distance)
        expect(pixels).toBeGreaterThan(1)
        expect(marker.mesh.scale.toArray()).toEqual([1, 1, 1])
      }
      expect(marker.mesh.beamSpread).toBe(0)
    } finally { marker.dispose() }
  })

  const g = buildItMarkerGeometry()
  it('leaves daylight between the emblem and the fading ends of the filament', () => {
    const profile = g.getAttribute('optics'), p = g.getAttribute('position')
    let top = -Infinity
    const beam = new Map<number, number>()
    for (let i = 0; i < p.count; i++) {
      if (profile.getZ(i) === 0) top = Math.max(top, p.getY(i))
      else beam.set(p.getY(i), profile.getY(i))
    }
    const heights = [...beam.keys()].sort((a, b) => a - b)
    const alpha = heights.map(h => beam.get(h)!)
    const peak = Math.max(...alpha)
    expect(heights[0]).toBeGreaterThan(top)
    expect(alpha[0]).toBe(0)
    expect(alpha.at(-1)).toBe(0)
    expect(peak).toBeGreaterThan(0)
    expect(peak).toBeLessThan(1) // even the brightest section must let the sky show through
    for (let i = alpha.indexOf(peak) + 1; i < alpha.length; i++) expect(alpha[i]).toBeLessThanOrEqual(alpha[i - 1])
    g.dispose()
  })
})

describe('it marker precompile contract (#408)', () => {
  it('exposes its hidden mesh for startup and quality precompilation', () => {
    const scene = new THREE.Scene()
    const marker = new ItMarker({ scene } as unknown as Game)
    expect(marker.mesh.visible).toBe(false)
    expect([...marker.precompileMeshes()]).toEqual([marker.mesh])
    expect([...marker.precompileQualityMeshes()]).toEqual([marker.mesh])
    marker.dispose()
  })
})
