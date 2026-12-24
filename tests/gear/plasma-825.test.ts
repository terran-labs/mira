/**
 * Issue 825. The owner, 23 December 2026: "the bright flash inside the vehicle's cockpit every time
 * we fire a green plasma bolt feels unrealistic and visually annoying to me." Shots start at the
 * driver's eye, so the bug these catch is anything of a shot drawn inside the shooter's own hull,
 * on any vehicle; and a shader that does not build.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { mrt, vec4 } from 'three/tsl'
import type { Game } from '../../src/core/Game'
import { systemReportLines } from '../../src/core/diagnosticSystem'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { clearCockpit, setCockpit } from '../../src/gear/cockpit'
import { Lasers } from '../../src/gear/Lasers'
import type { PlasmaFx } from '../../src/gear/plasma/PlasmaFx'
import { PlasmaLights } from '../../src/gear/plasma/PlasmaLights'
import { PLASMA_CAPACITY, PlasmaVolumes } from '../../src/gear/plasma/PlasmaVolumes'
import { softParticles } from '../../src/fx/softDepth'
import { installKeepVelocity, keepVelocity, keepVelocityMissing } from '../../src/fx/post/keepVelocity'
import { clearOfEye, morphLightSeen, zorbCloseRide } from '../../src/vehicles/zorb'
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

  // The review of 8c4df162f: at speed the camera is metres behind a shot fired from its own seat,
  // which was then taken for someone else's, and the flash was back; and the driver caught up with the tail.
  // The review of 56ac6338e: Thunder is no faster than a Jet, so its own driver never saw it at all.
  for (const fps of [30, 60]) {
    for (const speed of [0, 45, 110, 200]) {
      for (const red of [false, true]) {
        it(`knows a ${red ? 'Thunder' : 'Tag'} shot from its own seat at ${speed} m/s and ${fps} fps, and draws it ahead of the hull, never in the cabin`, () => {
          vi.stubGlobal('window', { performance })
          vi.stubGlobal('document', { pointerLockElement: null })
          const world = createWorld(0), game = bare(world), nose = 5
          const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 0).setGravityScale(0))
          world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.7, 2), body)
          world.step()
          // It sinks a little as it goes, as a jet does off its nose line.
          let was = 0, is = 0
          const height = (z: number): number => 1 + z * 0.1
          const lasers = new Lasers(game, {
            bodyOf: () => body, judgedId: () => null, isVehicleBody: () => false, onHit: () => {}, seatedIn: () => true,
            centreOf: (_id, _alpha, out) => { out.set(0, 1, 0); return true },
            poseOf: (_id, alpha, at, turn) => { const z = was + (is - was) * alpha; at.set(0, height(z), z); turn.identity(); return true },
            noseOf: (_id, out) => { out.set(0, height(is), is - nose); return true },
          })
          const { plasma, fx } = lasers as unknown as { plasma: PlasmaFx; fx: { muzzle(...a: unknown[]): void } }
          const sparks = vi.spyOn(fx, 'muzzle')
          const tails = plasma.volumes.mesh.geometry.getAttribute('plasmaTail') as THREE.InterleavedBufferAttribute
          try {
            let acc = 0, id = 0
            const born: number[] = []
            for (let f = 0; f < fps; f++) {
              acc += 1 / fps
              while (acc >= FIXED_DT) {
                acc -= FIXED_DT; was = is; is -= speed * FIXED_DT
                body.setTranslation({ x: 0, y: height(is), z: is }, true)
                if (id < 4 && f % 5 === 0) born[id + 1] = f, lasers.spawn(1, { id: ++id, o: [0, height(is), is], d: [0, 0, -1], boost: 0, t: 0, ...(red ? { k: 'red' as const } : {}) })
                lasers.fixedUpdate(FIXED_DT)
              }
              const alpha = acc / FIXED_DT, bonnet = was + (is - was) * alpha - nose
              lasers.update(1 / fps, alpha)
              for (let i = 0; i < plasma.volumes.drawn; i++) expect(tails.getZ(i)).toBeLessThanOrEqual(bonnet + 1e-3)
              // Every shot is there to see, with some length to it, from a fifth of a second after it is fired.
              for (let k = 1; k <= id; k++) {
                if ((f - born[k]) / fps < 0.2 || !lasers.shotState(1, k)) continue
                const span = lasers.drawnSpan(1, k)
                expect(span, `shot ${k} is drawn`).not.toBeNull()
                expect(span!.tail.distanceTo(span!.head)).toBeGreaterThan(1)
              }
              game.camera.position.set(0, height(was), was + (is - was) * alpha)
            }
            expect(id).toBe(4)
            expect(sparks).not.toHaveBeenCalled()
          } finally { lasers.dispose(); world.free() }
        })
      }
    }
  }

  it('hits what is a metre ahead of the seat at full speed, however far ahead the bolt is drawn', () => {
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const world = createWorld(0), game = bare(world), hits: number[] = []
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 0).setGravityScale(0))
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.7, 0.5), body)
    const other = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, -1.5).setGravityScale(0))
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.7, 0.5), other)
    world.step()
    const lasers = new Lasers(game, {
      bodyOf: () => body, judgedId: (handle) => handle === other.handle ? 2 : null, isVehicleBody: () => true, seatedIn: () => true,
      onHit: (_shooter, _shot, victim) => { hits.push(victim) },
      poseOf: (_id, _alpha, at, turn) => { at.set(0, 1, 0); turn.identity(); return true },
    })
    try {
      for (const [i, kind] of [{}, { k: 'red' as const }].entries()) lasers.spawn(1, { id: i + 1, o: [0, 1, 0], d: [0, 0, -1], boost: 0, t: 0, ...kind })
      lasers.fixedUpdate(FIXED_DT)
      expect(hits).toEqual([2, 2])
    } finally { lasers.dispose(); world.free() }
  })

  it('draws a shot learnt of late from the hull it left, not from its driver\'s eye', () => {
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const world = createWorld(0), game = bare(world)
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 0).setGravityScale(0))
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.7, 3), body)
    world.step()
    setCockpit(body.handle, (out) => out.set(0, 0, 0))
    const lasers = new Lasers(game, { bodyOf: () => body, judgedId: () => null, isVehicleBody: () => false, onHit: () => {}, noseOf: (_id, out) => { out.set(0, 1, -4); return true } })
    try {
      lasers.spawn(1, { id: 1, o: [0, 1, 0], d: [0, 0, -1], boost: 0, t: 0 }, 0.3)
      lasers.update(FIXED_DT, 1)
      expect(-lasers.drawnSpan(1, 1)!.tail.z).toBeGreaterThanOrEqual(4 - 1e-3)
    } finally { lasers.dispose(); clearCockpit(body.handle); world.free() }
  })

  it('leaves the lighting of an impact to its ground disc when soft particles are off', () => {
    const lights = new PlasmaLights(bare()), was = softParticles.value
    try {
      expect(lights.active).toBe(true)
      params.set(softParticles.def.id, 0)
      expect(lights.active).toBe(false)
    } finally { params.set(softParticles.def.id, was); lights.dispose() }
  })

  it('blends the velocity of a material that keeps it, and of no other', () => {
    const own = new THREE.BlendMode(THREE.NoBlending), light = new THREE.MeshBasicNodeMaterial(), rock = new THREE.MeshBasicNodeMaterial()
    keepVelocity(light)
    for (const before of [undefined, own]) {
      const pass = { has: (name: string) => name === 'velocity', blendModes: { velocity: before } as Record<string, THREE.BlendMode | undefined> }
      const seen: unknown[] = []
      const utils = { createRenderPipeline: () => { seen.push(pass.blendModes.velocity?.blending) } } as unknown as Parameters<typeof installKeepVelocity>[0]
      installKeepVelocity(utils); installKeepVelocity(utils)
      for (const material of [rock, light, rock]) utils.createRenderPipeline({ material, context: { mrt: pass } }, null)
      expect(seen).toEqual([before?.blending, THREE.MaterialBlending, before?.blending])
      expect(pass.blendModes.velocity).toBe(before)
    }
  })

  it('finds the hook it needs in the three that ships, and says so once if it is gone', () => {
    const pass = mrt({ output: vec4(0), velocity: vec4(0) }), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const build = (pipelineUtils: unknown): unknown => {
      const light = new THREE.MeshBasicNodeMaterial()
      light.setup = () => {}
      keepVelocity(light)
      light.setup({ renderer: { backend: { isWebGPUBackend: true, pipelineUtils }, getMRT: () => pass } } as unknown as THREE.NodeBuilder)
      return light.mrtNode
    }
    const said = () => systemReportLines(null).some(line => line.startsWith('Plasma light:'))
    try {
      const { pipelineUtils } = new THREE.WebGPUBackend() as unknown as { pipelineUtils: { createRenderPipeline: unknown } }
      const before = pipelineUtils.createRenderPipeline
      expect(build(pipelineUtils)).not.toBeNull()
      expect(pipelineUtils.createRenderPipeline).not.toBe(before)
      // Three takes each target's blend from the pass by name, which is what the hook changes.
      const blend = new THREE.BlendMode(THREE.MaterialBlending)
      pass.blendModes.velocity = blend
      expect(pass.getBlendMode('velocity')).toBe(blend)
      expect([warn.mock.calls.length, keepVelocityMissing(), said()]).toEqual([0, false, false])

      expect([build({}), build({})]).toEqual([null, null])
      expect([warn.mock.calls.length, keepVelocityMissing(), said()]).toEqual([1, true, true])
    } finally { warn.mockRestore() }
  })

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
    const vehicle = new THREE.Object3D()
    shell.userData.zorbShield = { closing: true, seatRise: 0.5, owner: vehicle }
    camera.position.set(0, 12, 0); camera.updateMatrixWorld()
    expect(morphLightSeen(shell, camera)).toBe(1)
    // The driver's own eye keeps the slower rise once the shrinking shell has passed it.
    camera.userData.seat = vehicle
    expect(morphLightSeen(shell, camera)).toBe(0.5)
    camera.position.set(0, 0.8, 0); camera.updateMatrixWorld()
    expect(morphLightSeen(shell, camera)).toBeCloseTo(0.5 * zorbCloseRide.value, 6)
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
