import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { freeRetired, RETIRE_FRAMES, retiredCounts } from '../../src/core/retire'
import { ImpactFx } from '../../src/weapons/impact/ImpactFx'
import { ScorchMarks } from '../../src/weapons/impact/ScorchMarks'
import { SparkBatch } from '../../src/weapons/impact/SparkBatch'
import { Fireworks } from '../../src/weapons/fireworks/Fireworks'
import { PortalGun } from '../../src/weapons/portal/PortalGun'
import { GearRack } from '../../src/weapons/Gear'
import { Lasers } from '../../src/weapons/Lasers'
import { Yoink } from '../../src/weapons/yoink/Yoink'
import { Pesters } from '../../src/weapons/pester/Pesters'
import { BigRed } from '../../src/weapons/BigRed'
import { ringEdges } from '../../src/weapons/pulse'
import { bungeeAllowed } from '../../src/weapons/bungee/params'
import { params } from '../../shared/params'

function makeFakeGame(): Game {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
  camera.position.set(0, 5, 15)
  camera.updateMatrixWorld()
  const systems: unknown[] = []
  return {
    scene,
    camera,
    time: 10,
    renderer: { toneMappingExposure: 1, domElement: { height: 720, clientHeight: 720 }, getPixelRatio: () => 1 },
    input: { state: { fire: false, brakes: false }, suspended: false, typing: false, onClear: () => () => {} },
    world: { castRay: () => null, castRayAndGetNormal: () => null, getRigidBody: () => null },
    add(sys: unknown) { systems.push(sys) },
    remove(sys: unknown) { const i = systems.indexOf(sys); if (i >= 0) systems.splice(i, 1) },
  } as unknown as Game
}

function flushRetire(): void {
  const dummyRenderer = {}
  for (let i = 0; i <= RETIRE_FRAMES + 1; i++) freeRetired(dummyRenderer)
}

describe('weapons GPU disposal, retire(), and world-switch reset lifecycle', () => {
  it('ScorchMarks.clear() hides and expires all written scorch slots', () => {
    const scorch = new ScorchMarks()
    scorch.emit(new THREE.Vector3(1, 0, 2), new THREE.Vector3(0, 1, 0), 2, 10, new THREE.Color(1, 0.5, 0), 0.8, 0.25)
    expect(scorch.mesh.visible).toBe(true)
    expect(scorch.mesh.count).toBe(1)

    scorch.clear()
    expect(scorch.mesh.visible).toBe(false)
    expect(scorch.mesh.count).toBe(0)
    expect(scorch.beyond.count).toBe(0)
    const state = scorch.mesh.geometry.getAttribute('scorchState') as THREE.InstancedBufferAttribute
    expect(state.getX(0)).toBeLessThan(-1000)

    const disposed = vi.fn()
    scorch.mesh.addEventListener('dispose', disposed)
    scorch.dispose()
    expect(disposed).toHaveBeenCalledTimes(1)
  })

  it('SparkBatch.clear() hides and expires slots and dispose() disposes mesh even while material is shared', () => {
    const a = new SparkBatch(16, 'spark-a')
    const b = new SparkBatch(16, 'spark-b')
    a.emit(
      { x: 0, y: 1, z: 0 },
      { x: 2, y: 3, z: 0 },
      { life: 2, width: 0.05, drag: 1, gravity: 1, streak: 0.04, normal: { x: 0, y: 1, z: 0 }, bounce: 0.2 },
      new THREE.Color(1, 1, 1),
    )
    expect(a.mesh.visible).toBe(true)
    expect(a.emitted).toBe(1)

    a.clear()
    expect(a.mesh.visible).toBe(false)
    expect(a.emitted).toBe(0)
    expect(a.mesh.geometry.instanceCount).toBe(1)
    const settings = a.mesh.geometry.getAttribute('sparkSettings') as THREE.InstancedBufferAttribute
    expect(settings.getX(0)).toBeLessThan(-1000)

    const onDispose = vi.fn()
    a.mesh.addEventListener('dispose', onDispose)
    a.dispose()
    expect(onDispose).toHaveBeenCalledTimes(1)
    b.dispose()
  })

  it('ImpactFx.reset() clears scorches, sparks, flash, debris, and ground light', () => {
    const game = makeFakeGame()
    const fx = new ImpactFx(game, () => ({ surfaceAt: () => 'rock' } as any))
    fx.impact(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, -1, 0),
      false,
      new THREE.Color(0.2, 2.5, 0.2),
      true,
    )
    const priv = fx as unknown as {
      sparks: SparkBatch
      scorch: ScorchMarks
      flash: { mesh: THREE.Mesh; clock: { value: number } }
      debris: { mesh: THREE.Mesh; clock: { value: number } }
      light: { active: number }
    }
    expect(priv.sparks.mesh.visible).toBe(true)
    expect(priv.scorch.mesh.visible).toBe(true)
    expect(priv.flash.mesh.visible).toBe(true)
    expect(priv.light.active).toBeGreaterThan(0)

    const beforeClock = priv.flash.clock.value
    fx.reset()

    expect(priv.sparks.mesh.visible).toBe(false)
    expect(priv.sparks.emitted).toBe(0)
    expect(priv.scorch.mesh.visible).toBe(false)
    expect(priv.scorch.mesh.count).toBe(0)
    expect(priv.flash.mesh.visible).toBe(false)
    expect(priv.debris.mesh.visible).toBe(false)
    expect(priv.flash.clock.value).toBeGreaterThan(beforeClock + 5)
    expect(priv.debris.clock.value).toBe(priv.flash.clock.value)
    expect(priv.light.active).toBe(0)

    fx.dispose()
  })

  it('Fireworks.reset() clears stars, dayStars, flash, smoke, and alive bursts', () => {
    const game = makeFakeGame()
    const fw = new Fireworks(game)
    fw.burst({
      at: new THREE.Vector3(0, 20, 0),
      climb: 15,
      ground: 0,
      colors: [new THREE.Color(1, 0.2, 0.2), new THREE.Color(0.2, 0.6, 1)],
      seed: 12345,
    })
    expect(fw.alive).toBe(1)

    const priv = fw as unknown as {
      stars: SparkBatch
      dayStars: SparkBatch
      flash: { mesh: THREE.Mesh; clock: { value: number } }
      smoke: { mesh: THREE.Mesh; clock: { value: number } }
    }
    expect(priv.stars.mesh.visible).toBe(true)
    expect(priv.dayStars.mesh.visible).toBe(true)

    fw.reset()
    expect(fw.alive).toBe(0)
    expect(priv.stars.mesh.visible).toBe(false)
    expect(priv.stars.emitted).toBe(0)
    expect(priv.dayStars.mesh.visible).toBe(false)
    expect(priv.dayStars.emitted).toBe(0)
    expect(priv.flash.mesh.visible).toBe(false)
    expect(priv.smoke.mesh.visible).toBe(false)

    fw.dispose()
  })

  it('PortalGun.clearAll() clears active portal sparks and dispose() is idempotent', () => {
    const game = makeFakeGame()
    const pg = new PortalGun(game, {
      self: () => 1,
      localVehicle: () => undefined,
      inHand: () => true,
      terrain: () => ({ heightAt: () => 0 } as any),
      wrapSize: () => 2048,
    })
    pg.applyRemote(1, { slot: 0, p: [0, 2, -10], n: [0, 0, 1], up: [0, 1, 0] })
    const priv = pg as unknown as { sparks: SparkBatch; pairs: Map<number, unknown> }
    expect(priv.sparks.emitted).toBeGreaterThan(0)
    expect(priv.sparks.mesh.visible).toBe(true)

    pg.clearAll()
    expect(priv.pairs.size).toBe(0)
    expect(priv.sparks.emitted).toBe(0)
    expect(priv.sparks.mesh.visible).toBe(false)

    pg.dispose()
    expect(() => pg.dispose()).not.toThrow()
  })

  it('GearRack.dispose() removes keydown and param subscriptions cleanly', () => {
    const game = makeFakeGame()
    const listeners = new Map<string, Set<EventListener>>()
    const fakeWindow = {
      addEventListener(type: string, fn: EventListener) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener(type: string, fn: EventListener) {
        listeners.get(type)?.delete(fn)
      },
    } as unknown as Window

    const rack = new GearRack(game, fakeWindow)
    expect(listeners.get('keydown')?.size).toBe(1)

    const onChange = vi.fn()
    rack.onChange(onChange)
    rack.select('bungee')
    expect(rack.current).toBe('bungee')

    rack.dispose()
    expect(listeners.get('keydown')?.size).toBe(0)

    const prev = bungeeAllowed.value
    try {
      params.set(bungeeAllowed.def.id, false)
      expect(onChange).toHaveBeenCalledTimes(1)
    } finally {
      params.set(bungeeAllowed.def.id, prev)
    }
    expect(() => rack.dispose()).not.toThrow()
  })

  it('Lasers retires removed transient shot and glow meshes and clears state on reset()', () => {
    flushRetire()
    const game = makeFakeGame()
    const lasers = new Lasers(game, {
      bodyOf: () => undefined,
      judgedId: () => null,
      isVehicleBody: () => false,
      onHit: () => {},
      centreOf: (_id, _alpha, out) => { out.set(0, 1, 0); return true },
    })

    lasers.spawn(1, { id: 7, o: [0, 2, 0], d: [0, 0, -1], boost: 0, t: 10 }, 0)
    expect(lasers.count).toBe(1)

    const shotMesh = (lasers as unknown as { shots: { mesh: THREE.Group }[] }).shots[0].mesh
    const childDisposed = vi.fn()
    shotMesh.children[0].addEventListener('dispose', childDisposed)

    lasers.reset()
    expect(lasers.count).toBe(0)
    expect(retiredCounts().pending).toBeGreaterThan(0)

    flushRetire()
    expect(childDisposed).toHaveBeenCalledTimes(1)

    lasers.dispose()
    flushRetire()
  })

  it('Yoink retires LiftField near + beyond meshes on carry end and commits cleared wave edges', () => {
    flushRetire()
    const game = makeFakeGame()
    const v1 = { body: { handle: 1, translation: () => ({ x: 0, y: 1, z: 0 }), linvel: () => ({ x: 0, y: 0, z: 0 }), rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }), mass: () => 500, angvel: () => ({ x: 0, y: 0, z: 0 }), applyImpulse: () => {}, setLinvel: () => {}, setAngvel: () => {} } as any, object: new THREE.Object3D() }
    const v2 = { body: { handle: 2, translation: () => ({ x: 0, y: 1, z: -8 }), linvel: () => ({ x: 0, y: 0, z: 0 }), rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }), mass: () => 500, angvel: () => ({ x: 0, y: 0, z: 0 }), applyImpulse: () => {}, setLinvel: () => {}, setAngvel: () => {} } as any, object: new THREE.Object3D() }
    const vehicles = new Map([[1, v1], [2, v2]])
    const yoink = new Yoink(game, {
      self: () => 1,
      vehicleOf: (id) => vehicles.get(id),
      vehicleIds: () => [1, 2],
      owns: () => true,
      lagOf: () => 0,
      wrapSize: () => 2048,
      inHand: () => true,
    })

    yoink.applyRemote(2, { s: 'grab', to: 1 })
    const carry = (yoink as unknown as { carries: Map<number, { field: THREE.Mesh }> }).carries.get(1)!
    const nearMesh = carry.field
    const beyondMesh = nearMesh.userData.beyondMesh as THREE.Mesh
    const nearDisposed = vi.fn()
    const beyondDisposed = vi.fn()
    nearMesh.addEventListener('dispose', nearDisposed)
    beyondMesh.addEventListener('dispose', beyondDisposed)

    yoink.reset()
    flushRetire()
    expect(nearDisposed).toHaveBeenCalledTimes(1)
    expect(beyondDisposed).toHaveBeenCalledTimes(1)

    yoink.dispose()
    flushRetire()
  })

  it('Pesters.dispose() clears its RingEdges outline slots while another user holds RingEdges', () => {
    const game = makeFakeGame()
    const holder = ringEdges(game)
    const pesters = new Pesters(game, {
      self: () => 1,
      bodyOf: () => undefined,
      vehicleIds: () => [],
      judges: () => false,
      heightAt: () => 0,
      wrapSize: () => 2048,
      inHand: () => true,
      launch: () => {},
      onCatch: () => {},
    })

    pesters.spawn(1, { id: 1, o: [0, 3, 0], d: [0, 0, -1], boost: 0, t: 10, k: 'pester' }, 0)
    pesters.update(0.016, 1)
    expect(holder.look.mesh.visible).toBe(true)

    pesters.dispose()
    expect(holder.look.mesh.visible).toBe(false)
    holder.release()
  })

  it('BigRed.dispose() retires its glow mesh when BigRedLook is still shared by another instance', () => {
    flushRetire()
    const game = makeFakeGame()
    const hooks = {
      body: () => undefined,
      object: () => undefined,
      inHand: () => true,
      fire: () => {},
    }
    const playerRed = new BigRed(game, hooks)
    const botRed = new BigRed(game, { ...hooks, control: () => ({ fire: false, direction: [0, 0, -1] }) })

    const glow = (botRed as unknown as { glow: THREE.Mesh }).glow
    const onDispose = vi.fn()
    glow.addEventListener('dispose', onDispose)

    botRed.dispose()
    flushRetire()
    expect(onDispose).toHaveBeenCalledTimes(1)

    playerRed.dispose()
    flushRetire()
  })
})
