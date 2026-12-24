/**
 * Blocking invariants for #777 Orbit camera water-surface pitch clearance:
 * 1. Pitching the Orbit camera upward while floating on water (e.g. Hovercraft in Hover mode
 *    inside a coastal sea grotto admiring the Glow-Worm Sky ceiling, or a floating Buggy/Jet)
 *    keeps the lens cleanly above the water surface instead of dunking underwater.
 * 2. Hovercraft in Sub mode (`wingsOpen: true`) and genuinely submerged vehicles (e.g. Omega or
 *    Tank driving along a seabed) keep full underwater camera freedom.
 * 3. Free Roam camera keeps full underwater freedom regardless of vehicle altitude.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { Object3D, PerspectiveCamera } from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, allowsUnderwaterLens, type CameraVehicle } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

beforeEach(() => {
  for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
})

function seaHarness(kind: string, y: number, wingsOpen = false) {
  const camera = new PerspectiveCamera(80, 16 / 9, 0.1, 1000)
  const object = new Object3D()
  object.position.set(0, y, 0)
  const game = { camera, input: { suspended: false } } as unknown as Game
  const terrain = {
    heightAt: () => -6,
    liquidHeightAt: () => 0,
    liquidKindAt: () => 'water' as const,
    hasLava: () => false,
  } as unknown as Terrain
  const chase = new ChaseCamera(game, terrain)
  const vehicle = {
    object,
    kind,
    wingsOpen,
    camOffset: 3,
    body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }) },
  } as unknown as CameraVehicle
  chase.setVehicle(vehicle)
  return { camera, object, chase, vehicle, terrain }
}

describe('Orbit camera water-surface pitch clearance (#777)', () => {
  it('keeps the Orbit lens above water when pitching up on a floating Hovercraft in Hover mode', () => {
    const { camera, chase, terrain, object, vehicle } = seaHarness('hovercraft', 0.85, false)
    expect(allowsUnderwaterLens(terrain, object.position, vehicle, true)).toBe(false)
    chase.update(1 / 60)
    // Pitch up +28 deg to admire a sea-grotto ceiling or sky.
    const internal = chase as unknown as { pitch: number; shownPitch: number; lastManual: number; elapsed: number }
    internal.pitch = (28 * Math.PI) / 180
    internal.shownPitch = internal.pitch
    internal.lastManual = internal.elapsed
    for (let i = 0; i < 60; i++) chase.update(1 / 60)
    expect(camera.position.y).toBeGreaterThanOrEqual(1.15)
    // Paused orbit upward also stays above the water surface.
    chase.orbitWhilePaused(0, -120)
    expect(camera.position.y).toBeGreaterThanOrEqual(1.15)
    chase.dispose()
  })

  it('preserves full underwater Orbit viewing for Hovercraft Sub mode and submerged seabed vehicles', () => {
    // Hovercraft in Sub mode underwater.
    const sub = seaHarness('hovercraft', -4.0, true)
    expect(allowsUnderwaterLens(sub.terrain, sub.object.position, sub.vehicle, true)).toBe(true)
    sub.chase.update(1 / 60)
    const subInt = sub.chase as unknown as { pitch: number; shownPitch: number }
    subInt.pitch = (15 * Math.PI) / 180
    subInt.shownPitch = subInt.pitch
    for (let i = 0; i < 40; i++) sub.chase.update(1 / 60)
    expect(sub.camera.position.y).toBeLessThan(-1.0)
    sub.chase.dispose()

    // Omega driving along the seabed at y = -3.5 m.
    const omega = seaHarness('omega', -3.5, false)
    expect(allowsUnderwaterLens(omega.terrain, omega.object.position, omega.vehicle, true)).toBe(true)
    omega.chase.update(1 / 60)
    for (let i = 0; i < 40; i++) omega.chase.update(1 / 60)
    expect(omega.camera.position.y).toBeLessThan(-1.0)
    omega.chase.dispose()
  })

  it('keeps floating Buggy wave-trough bobbing above water while letting free Roam dive underwater', () => {
    const buggy = seaHarness('buggy', -0.15, false)
    // Minor wave trough (-0.15 m) stays above the -0.35 m submersion threshold.
    expect(allowsUnderwaterLens(buggy.terrain, buggy.object.position, buggy.vehicle, true)).toBe(false)
    buggy.chase.update(1 / 60)
    const buggyInt = buggy.chase as unknown as { pitch: number; shownPitch: number }
    buggyInt.pitch = (30 * Math.PI) / 180
    buggyInt.shownPitch = buggyInt.pitch
    for (let i = 0; i < 40; i++) buggy.chase.update(1 / 60)
    expect(buggy.camera.position.y).toBeGreaterThanOrEqual(1.15)

    // Switching to Roam mode lets the free camera dive underwater even when the vehicle floats.
    params.set('camera.mode', 4)
    buggy.camera.position.set(0, -3.0, 5)
    buggy.chase.update(1 / 60)
    expect(buggy.camera.position.y).toBeLessThan(-2.5)
    buggy.chase.dispose()
  })
})
