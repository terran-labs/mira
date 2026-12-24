import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { AbyssalField, type FaunaStimulus, type FaunaWater } from '../../src/world/water/AbyssalFauna'
import { BubbleField, UnderwaterBubbles } from '../../src/world/water/bubbles'
import { Clipmap } from '../../src/world/water/clipmap'
import { WaterfallMist } from '../../src/world/water/mist'
import { Motes } from '../../src/world/water/motes'
import { Waterline } from '../../src/world/water/waterline'
import { WhaleSharkBodies } from '../../src/world/water/whaleSharks/bodies'
import { newPose } from '../../src/world/water/whaleSharks/pose'

const deepWater: FaunaWater = {
  heightAt: () => -30,
  liquidKindAt: () => 'water',
  liquidHeightAt: () => 0,
  liquidLevelAt: () => 0,
}

describe('water subsystems non-finite and boundary edge audit', () => {
  it('keeps AbyssalField time and outputs finite across NaN dt, eye, and stimuli', () => {
    const field = new AbyssalField(deepWater, 880)
    field.advanceEmpty(NaN)
    field.advanceEmpty(Infinity)
    expect(field.isWindowKnownEmpty({ x: NaN, z: 0 }, 880)).toBe(false)

    const badStim: FaunaStimulus = {
      x: NaN, y: 0, z: Infinity,
      vx: NaN, vy: 0, vz: 0,
      fx: 0, fy: 0, fz: -1,
      beam: 1, radius: 3,
    }
    const goodStim: FaunaStimulus = {
      x: 0, y: -12, z: 0,
      vx: 2, vy: 0, vz: 0,
      fx: 0, fy: 0, fz: -1,
      beam: 0, radius: 2.2,
    }

    field.step(NaN, { x: 0, y: -12, z: 0 }, [badStim, goodStim], 1)
    field.step(0.016, { x: NaN, y: -12, z: 0 }, [goodStim], 1)
    field.step(0.016, { x: 0, y: -12, z: 0 }, [badStim, goodStim], 1)

    expect(field.jellyCount + field.mantaCount).toBeGreaterThan(0)
    for (let i = 0; i < field.jellyCount; i++) {
      for (let k = 0; k < 4; k++) {
        expect(Number.isFinite(field.jellyAt[i * 4 + k])).toBe(true)
        expect(Number.isFinite(field.jellyPose[i * 4 + k])).toBe(true)
        expect(Number.isFinite(field.jellyTint[i * 4 + k])).toBe(true)
      }
    }
    for (let i = 0; i < field.mantaCount; i++) {
      for (let k = 0; k < 4; k++) {
        expect(Number.isFinite(field.mantaAt[i * 4 + k])).toBe(true)
        expect(Number.isFinite(field.mantaPose[i * 4 + k])).toBe(true)
        expect(Number.isFinite(field.mantaTint[i * 4 + k])).toBe(true)
      }
    }
  })

  it('guards Clipmap.update against non-finite coordinates so ring geometries never become undefined', () => {
    const mat = new THREE.MeshBasicNodeMaterial()
    const clip = new Clipmap({ base: 1, levels: 3, cells: 16 }, mat)
    try {
      const before = clip.update(10, -20, 0)
      expect(Number.isFinite(before.x + before.z)).toBe(true)

      const after = clip.update(NaN, Infinity, 0)
      expect(Number.isFinite(after.x + after.z)).toBe(true)
      for (const child of clip.group.children) {
        const mesh = child as THREE.Mesh
        expect(mesh.geometry).toBeDefined()
        expect(Number.isFinite(mesh.position.x + mesh.position.y + mesh.position.z)).toBe(true)
      }
    } finally {
      clip.dispose()
      mat.dispose()
    }
  })

  it('guards BubbleField.step and UnderwaterBubbles.fissures against non-finite eye and zero tile size', () => {
    const field = new BubbleField()
    field.emit(0, -5, 0, 5, 0.5, deepWater, 32)
    expect(field.particles.length).toBeGreaterThan(0)
    field.step(0.016, { x: NaN, y: -5, z: 0 }, deepWater, 32, true, false, 0)
    field.step(0.016, { x: 0, y: -5, z: 0 }, deepWater, 32, true, false, 0)
    for (const p of field.particles) {
      expect(Number.isFinite(p.x + p.y + p.z)).toBe(true)
    }

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, -5, 0)
    const bubbles = new UnderwaterBubbles(scene, {
      ...deepWater,
      size: 0,
      wrapSize: 0,
      thermalVentSites: () => [{ x: 2, y: -10, z: 2, height: 1, radius: 1, strength: 1 }],
    } as unknown as ConstructorParameters<typeof UnderwaterBubbles>[1], camera)
    try {
      bubbles.fissures(0.2)
      for (const p of bubbles.field.particles) {
        expect(Number.isFinite(p.x + p.y + p.z)).toBe(true)
      }
    } finally {
      bubbles.dispose()
    }
  })

  it('keeps Waterline, Motes, and WaterfallMist uniforms finite on NaN inputs', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1.5, 0.1, 100)
    camera.position.set(0, 0.02, 0)
    camera.updateMatrixWorld()

    const waterline = new Waterline(scene)
    const motes = new Motes(scene)
    const mist = new WaterfallMist(scene)
    try {
      waterline.update(camera, 0, 'water', new THREE.Color(0.2, 0.5, 0.6), NaN, NaN, NaN, Infinity)
      expect(waterline.mesh.visible).toBe(false)
      waterline.update(camera, 0, 'water', new THREE.Color(0.2, 0.5, 0.6), 0.016, 1, NaN, Infinity)
      expect(Number.isFinite(waterline.mesh.position.x + waterline.mesh.position.y + waterline.mesh.position.z)).toBe(true)

      motes.update('water', NaN, new THREE.Color(0.2, 0.5, 0.6), NaN)
      expect(motes.count).toBe(0)

      mist.set([{ x: 0, y: 0, z: 0, height: 10 }], 2048)
      mist.update(NaN, 0, 0, 0, NaN)
      expect(scene.getObjectByName('waterfall-mist')).toBeDefined()
    } finally {
      waterline.dispose()
      motes.dispose()
      mist.clear()
    }
  })

  it('rejects non-finite poses in WhaleSharkBodies.place before touching Rapier', () => {
    const createRigidBody = vi.fn()
    const fakeWorld = { createRigidBody, removeCollider: vi.fn(), removeRigidBody: vi.fn() } as unknown as ConstructorParameters<typeof WhaleSharkBodies>[0]
    const bodies = new WhaleSharkBodies(fakeWorld, 4)
    const pose = newPose()
    pose.x = NaN
    expect(bodies.place({ family: 0, member: 0, adult: true, length: 12 }, pose)).toBe(false)
    expect(createRigidBody).not.toHaveBeenCalled()
    expect(bodies.placed).toBe(0)
    bodies.dispose()
  })
})
