/**
 * Issue 825. The owner, 23 December 2026: "the bright flash inside the vehicle's cockpit every time
 * we fire a green plasma bolt feels unrealistic and visually annoying to me." Shots start at the
 * driver's eye, so the bug these catch is anything of a shot drawn inside the shooter's own hull,
 * on any vehicle; and a shader that does not build.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { Lasers } from '../../src/gear/Lasers'
import type { PlasmaFx } from '../../src/gear/plasma/PlasmaFx'
import { PlasmaLights } from '../../src/gear/plasma/PlasmaLights'
import { PLASMA_CAPACITY, PlasmaVolumes } from '../../src/gear/plasma/PlasmaVolumes'
import { clearOfEye } from '../../src/vehicles/zorb'
import { validateShaderMesh } from '../lib/shaderScope'

beforeAll(initPhysics)
afterEach(() => vi.unstubAllGlobals())

const bare = (world?: RAPIER.World) => ({ world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: {}, time: 0, renderer: { toneMappingExposure: 1 } }) as unknown as Game

describe('gear plasma (#825)', () => {
  // Half length of the hull ahead of the eye: about a hovercraft, a jet and Omega.
  for (const [half, nose] of [[2, 2], [1.2, 3.5], [3.8, 3.8]]) {
    for (const red of [false, true]) {
      it(`draws nothing of a ${red ? 'Thunder' : 'Tag'} shot inside a hull ${half} m deep with its nose ${nose} m ahead`, () => {
        vi.stubGlobal('window', { performance })
        vi.stubGlobal('document', { pointerLockElement: null })
        const world = createWorld(0), game = bare(world)
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 0).setGravityScale(0))
        world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.7, half), body)
        world.step()
        game.camera.position.set(0, 4, 9)
        const lasers = new Lasers(game, {
          bodyOf: () => body, judgedId: () => null, isVehicleBody: () => false, onHit: () => {},
          centreOf: (_id, _alpha, out) => { out.set(0, 1, 0); return true },
          poseOf: (_id, _alpha, at, turn) => { at.set(0, 1, 0); turn.identity(); return true },
          noseOf: (_id, out) => { out.set(0, 1, -nose); return true },
        })
        const { plasma } = lasers as unknown as { plasma: PlasmaFx }
        const records = plasma.volumes.mesh.geometry.getAttribute('plasmaTail') as THREE.InterleavedBufferAttribute
        const heads = plasma.volumes.mesh.geometry.getAttribute('plasmaHead') as THREE.InterleavedBufferAttribute
        const hull = Math.max(half, nose)
        try {
          lasers.spawn(1, { id: 1, o: [0, 1, 0], d: [0, 0, -1], boost: 0, t: 0, ...(red ? { k: 'red' as const } : {}) })
          // The simulated shot is untouched: it still starts where it was fired.
          expect(lasers.shotState(1, 1)!.pos.toArray()).toEqual([0, 1, 0])
          let seen = 0
          for (let f = 0; f < 12; f++) {
            lasers.fixedUpdate(FIXED_DT)
            lasers.update(FIXED_DT, 1)
            for (let i = 0; i < plasma.volumes.drawn; i++) {
              seen++
              expect(-records.getZ(i)).toBeGreaterThanOrEqual(hull - 1e-3)
              expect(-heads.getZ(i)).toBeGreaterThanOrEqual(hull - 1e-3)
            }
          }
          expect(seen).toBeGreaterThan(0)
        } finally { lasers.dispose(); world.free() }
      })
    }
  }

  it('builds its shaders', () => {
    const game = bare()
    const volumes = new PlasmaVolumes(game), lights = new PlasmaLights(game)
    try {
      expect(validateShaderMesh(volumes.mesh)).toEqual([])
      expect(lights.mesh).not.toBeNull()
      expect(validateShaderMesh(lights.mesh!)).toEqual([])
    } finally { volumes.dispose(); lights.dispose() }
  })

  it('hides the Zorb shell as it sweeps past the driver\'s eye, and only then', () => {
    const shell = new THREE.Object3D(), camera = new THREE.PerspectiveCamera()
    const seen = (radius: number, eye: number, inside?: number): number => {
      shell.scale.setScalar(radius); shell.updateMatrixWorld()
      camera.position.set(0, eye, 0); camera.updateMatrixWorld()
      return clearOfEye(shell, camera, inside)
    }
    expect(seen(0.8, 0.8)).toBe(0)
    expect(seen(3, 0.8)).toBe(1)
    expect(seen(3, 12)).toBe(1)
    // A close is held down from inside, and unchanged for anyone watching from outside.
    expect(seen(3, 0.8, 0.35)).toBeCloseTo(0.35, 6)
    expect(seen(3, 12, 0.35)).toBe(1)
  })

  it('drops a volume with a bad number and never overruns its pool', () => {
    const volumes = new PlasmaVolumes(bare())
    const v = { a: new THREE.Vector3(), b: new THREE.Vector3(0, 0, 1), radius: 1, kind: 0 as const, color: new THREE.Color(1, 1, 1), strength: 1, seed: 0, time: 0, wear: 0, floor: 0 }
    volumes.begin()
    volumes.add({ ...v, a: new THREE.Vector3(NaN, 0, 0) })
    expect(volumes.drawn).toBe(0)
    for (let i = 0; i < PLASMA_CAPACITY + 20; i++) volumes.add(v)
    expect(volumes.drawn).toBe(PLASMA_CAPACITY)
    volumes.dispose()
  })
})
