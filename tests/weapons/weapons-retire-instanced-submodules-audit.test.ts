import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { packChargeAim } from '../../shared/chargeAim'
import type { Game } from '../../src/core/Game'
import { freeRetired, RETIRE_FRAMES } from '../../src/core/retire'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { castAim } from '../../src/weapons/aim'
import { BigRed } from '../../src/weapons/BigRed'
import { Blast, blastFalloff, blastPush } from '../../src/weapons/blast'
import { CordView } from '../../src/weapons/bungee/Bungee'
import { drapeCord } from '../../src/weapons/bungee/drape'
import { LooseCord } from '../../src/weapons/bungee/release'
import {
  cordGlow, cordPull, cordSag, createZorbMaglevState, predict, reducedMass, stepZorbMaglev, zorbShellPoint,
} from '../../src/weapons/bungee/rope'
import { chargeAperture, funnelAhead, funnelLength, funnelRadius } from '../../src/weapons/chargeField'
import { ChargeMotes } from '../../src/weapons/chargeMotes'
import { Fireworks } from '../../src/weapons/fireworks/Fireworks'
import { GroundGlow } from '../../src/weapons/fireworks/GroundGlow'
import { ImpactFx } from '../../src/weapons/impact/ImpactFx'
import { nearLens } from '../../src/weapons/impact/nearLens'
import { ScorchMarks } from '../../src/weapons/impact/ScorchMarks'
import { SparkBatch } from '../../src/weapons/impact/SparkBatch'
import { Lasers } from '../../src/weapons/Lasers'
import { CLOUD_ORBS, PesterCloud } from '../../src/weapons/pester/cloud'
import { Pesters } from '../../src/weapons/pester/Pesters'
import { steer } from '../../src/weapons/pester/steer'
import { PortalGun } from '../../src/weapons/portal/PortalGun'
import { ImpactPulses, RingEdges } from '../../src/weapons/pulse'
import { RemoteCharges } from '../../src/weapons/remoteCharges'
import {
  FIREWORK_SHAPES, fireworkShape, nearestOnSegment, skipOff, submergedAt, surfacedAt,
} from '../../src/weapons/thunderRules'
import { WaterComet } from '../../src/weapons/waterComet'
import { gustPush, holdAccel } from '../../src/weapons/yoink/hold'
import { Yoink } from '../../src/weapons/yoink/Yoink'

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

function makeFakeBody(handle: number, x = 0, y = 2, z = 0) {
  return {
    handle,
    translation: () => ({ x, y, z }),
    rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
    linvel: () => ({ x: 0, y: 0, z: 0 }),
    angvel: () => ({ x: 0, y: 0, z: 0 }),
    mass: () => 1000,
    applyImpulseAtPoint: vi.fn(),
    setAngvel: vi.fn(),
  } as any
}

describe('weapons WebGPU retire(), acrossWater cleanup, pool caps, and non-finite hardening', () => {
  it('CordView.dispose() detaches group and retires child ribbon meshes', () => {
    flushRetire()
    const parent = new THREE.Group()
    const mat = new THREE.MeshBasicMaterial()
    const cord = new CordView([mat], [0.2])
    parent.add(cord.group)
    const mesh = cord.group.children[0] as THREE.Mesh
    const onDispose = vi.fn()
    mesh.addEventListener('dispose', onDispose)

    cord.dispose()
    expect(cord.group.parent).toBeNull()
    // Deferred via retire() so WebGPU does not destroy in-flight bindings on the same frame
    expect(onDispose).toHaveBeenCalledTimes(0)
    flushRetire()
    expect(onDispose).toHaveBeenCalledTimes(1)
    mat.dispose()
  })

  it('YoinkLook.dispose() unregisters gust wave meshes from acrossSurface and Yoink bounds hostile remote carries', () => {
    const game = makeFakeGame()
    const trackedBefore = trackedAcrossWater().size
    const vehicles = new Map<number, { body: any; object: THREE.Object3D }>()
    for (let i = 1; i <= 40; i++) {
      const obj = new THREE.Object3D()
      obj.position.set(i * 3, 2, 0)
      vehicles.set(i, { body: makeFakeBody(i, i * 3, 2, 0), object: obj })
    }
    const yoink = new Yoink(game, {
      self: () => 1,
      vehicleOf: (id) => vehicles.get(id),
      vehicleIds: () => Array.from(vehicles.keys()),
      owns: (id) => id === 1,
      lagOf: () => 0,
      wrapSize: () => 2048,
      inHand: () => true,
    })

    // Non-finite sender / target ids are rejected cleanly
    yoink.applyRemote(Number.NaN, { s: 'grab', to: 2 })
    yoink.applyRemote(2, { s: 'grab', to: Number.NaN })
    expect(yoink.holderOf(2)).toBeNull()

    // Flood 40 unique remote carries: bounded to 32 active entries
    for (let i = 2; i <= 40; i++) {
      yoink.applyRemote(i + 100, { s: 'grab', to: i })
    }
    const carries = (yoink as unknown as { carries: Map<number, unknown> }).carries
    expect(carries.size).toBeLessThanOrEqual(32)

    // Non-finite dt does not poison wave age or throw
    yoink.update(Number.NaN)
    yoink.update(-1)

    yoink.dispose()
    expect(trackedAcrossWater().size).toBe(trackedBefore)
  })

  it('PortalGun retires dynamic remote portal meshes cleanly, bounds hostile pairs to 32, and ignores non-finite dt', () => {
    flushRetire()
    const game = makeFakeGame()
    const pg = new PortalGun(game, {
      self: () => 1,
      localVehicle: () => undefined,
      terrain: () => ({ heightAt: () => 0 }) as any,
      wrapSize: () => 2048,
      inHand: () => false,
    })

    // First portal uses the pooled warm mesh; a second owner on slot 0 allocates a dynamic mesh
    pg.applyRemote(2, { slot: 0, p: [10, 5, 10], n: [0, 0, 1], up: [0, 1, 0] })
    pg.applyRemote(3, { slot: 0, p: [40, 5, 10], n: [0, 0, 1], up: [0, 1, 0] })
    const pairs = (pg as unknown as { pairs: Map<number, { a: { mesh: THREE.Mesh; pooled: boolean } | null; b: { mesh: THREE.Mesh; pooled: boolean } | null }> }).pairs
    const remoteMesh = pairs.get(3)?.a?.mesh
    expect(remoteMesh).toBeDefined()
    expect(pairs.get(3)?.a?.pooled).toBe(false)
    const onDispose = vi.fn()
    remoteMesh!.addEventListener('dispose', onDispose)

    pg.applyRemote(3, { slot: 'clear' })
    // Retired instead of synchronous mid-play dispose
    expect(onDispose).toHaveBeenCalledTimes(0)
    flushRetire()
    expect(onDispose).toHaveBeenCalledTimes(1)

    // Non-finite owner id ignored; hostile flood of 45 owners capped at 32
    pg.applyRemote(Number.NaN, { slot: 0, p: [0, 5, 0], n: [0, 0, 1], up: [0, 1, 0] })
    for (let owner = 10; owner < 55; owner++) {
      pg.applyRemote(owner, { slot: 0, p: [owner * 5, 5, 0], n: [0, 0, 1], up: [0, 1, 0] })
    }
    expect(pairs.size).toBeLessThanOrEqual(32)

    // Non-finite dt keeps time uniform finite
    const uTime = (pg as unknown as { uTime: { value: number } }).uTime
    pg.update(0.016)
    const before = uTime.value
    pg.update(Number.NaN)
    pg.update(-5)
    expect(Number.isFinite(uTime.value)).toBe(true)
    expect(uTime.value).toBe(before)

    pg.dispose()
    flushRetire()
  })

  it('RemoteCharges rejects non-finite ids/packets and caps live map to 64', () => {
    const game = makeFakeGame()
    const rc = new RemoteCharges(game, { vehicleOf: () => undefined })
    const packed = packChargeAim(0.5, [0, 0, -1])

    rc.apply(Number.NaN, packed)
    rc.apply(1, Number.NaN)
    expect(rc.chargeOf(1)).toBe(-1)

    for (let id = 1; id <= 80; id++) {
      rc.apply(id, packed)
    }
    const live = (rc as unknown as { live: Map<number, unknown> }).live
    expect(live.size).toBeLessThanOrEqual(64)
    rc.dispose()
  })

  it('Lasers caps live projectiles at 96 and survives non-finite dt/alpha', () => {
    flushRetire()
    const game = makeFakeGame()
    const lasers = new Lasers(game, {
      bodyOf: () => undefined,
      judgedId: () => null,
      isVehicleBody: () => false,
      onHit: () => {},
    })
    for (let i = 0; i < 120; i++) {
      lasers.spawn(i, {
        id: i,
        o: [i, 10, 0],
        d: [0, 0, -1],
        boost: 0,
        t: 0,
      })
    }
    const shots = (lasers as unknown as { shots: unknown[] }).shots
    expect(shots.length).toBeLessThanOrEqual(96)

    lasers.fixedUpdate(Number.NaN)
    lasers.fixedUpdate(-1)
    lasers.update(Number.NaN, Number.NaN)
    lasers.update(-0.5, Number.POSITIVE_INFINITY)
    lasers.dispose()
    flushRetire()
  })

  it('Pesters caps total live orbs at 64 and survives non-finite dt/alpha', () => {
    const game = makeFakeGame()
    const pesters = new Pesters(game, {
      self: () => 1,
      bodyOf: () => undefined,
      vehicleIds: () => [],
      judges: () => false,
      heightAt: () => 0,
      wrapSize: () => 2048,
      inHand: () => false,
      launch: () => {},
      onCatch: () => {},
    })
    for (let i = 0; i < 90; i++) {
      pesters.spawn(i + 1, {
        id: i,
        k: 'pester',
        o: [i * 2, 5, 0],
        d: [0, 0, -1],
        boost: 0,
        t: 0,
      })
    }
    const orbs = (pesters as unknown as { orbs: unknown[] }).orbs
    expect(orbs.length).toBeLessThanOrEqual(64)

    pesters.fixedUpdate(Number.NaN)
    pesters.update(Number.NaN, Number.NaN)
    pesters.dispose()
  })

  it('guards non-finite inputs and div-by-zero across weapon math and FX submodules', () => {
    const game = makeFakeGame()

    // aim.ts
    expect(castAim(game, new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), 50)).toBeNull()
    expect(castAim(game, new THREE.Vector3(Number.NaN, 1, 0), new THREE.Vector3(0, 0, -1), 50)).toBeNull()
    expect(castAim(game, new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1), Number.NaN)).toBeNull()

    // BigRed.ts
    const bigRed = new BigRed(game, {
      body: () => undefined,
      object: () => undefined,
      inHand: () => false,
      fire: () => {},
    })
    bigRed.fixedUpdate(Number.NaN)
    bigRed.fixedUpdate(-1)
    expect(bigRed.charge).toBe(-1)
    bigRed.dispose()

    // chargeField.ts
    expect(Number.isFinite(funnelLength(Number.NaN, Number.NaN))).toBe(true)
    expect(Number.isFinite(funnelRadius(Number.NaN, Number.NaN, Number.NaN, Number.NaN))).toBe(true)
    expect(chargeAperture(Number.NaN, Number.NaN)).toEqual({ aperture: 1, coreScale: 1 })
    expect(Number.isFinite(funnelAhead(Number.NaN, Number.NaN))).toBe(true)

    // chargeMotes.ts
    const moteMat = new THREE.MeshBasicMaterial()
    const motes = new ChargeMotes(game, moteMat)
    motes.update(new THREE.Vector3(Number.NaN, 0, 0), 0.5, Number.NaN)
    expect(motes.mesh.visible).toBe(false)
    motes.dispose()
    moteMat.dispose()

    // pulse.ts
    const edges = new RingEdges(game)
    edges.set(0, new THREE.Matrix4(), Number.NaN, Number.NaN, Number.NaN)
    edges.dispose()
    const pulses = new ImpactPulses(game)
    pulses.emit(new THREE.Vector3(Number.NaN, 0, 0), new THREE.Vector3(0, 0, 0), {
      radius: 0,
      seconds: 0,
      color: new THREE.Color(1, 1, 1),
    })
    pulses.update(Number.NaN)
    expect(pulses.active).toBe(0)
    pulses.dispose()

    // waterComet.ts
    const comet = new WaterComet()
    const cometMesh = comet.createMesh()
    comet.setSize(cometMesh, 1, 0)
    expect(Number.isFinite(cometMesh.userData.cometCapStretch)).toBe(true)
    expect(Number.isFinite(cometMesh.boundingSphere.radius)).toBe(true)
    comet.dispose()

    // bungee/rope.ts
    const tune = { omega: 2, zeta: 1, maxAccel: 20 }
    expect(reducedMass(Number.NaN, 100)).toBe(0)
    expect(reducedMass(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(0)
    expect(cordPull(10, 5, Number.NaN, 100, tune)).toBe(0)
    expect(cordSag(Number.NaN, 10)).toBe(0)
    expect(cordGlow(Number.NaN, 100, tune)).toBe(0)
    expect(predict(Number.NaN, 10, 0.1)).toBe(0)
    expect(predict(5, Number.NaN, 0.1)).toBe(5)
    const shell = zorbShellPoint({ x: 1, y: 2, z: 3 }, { x: Number.NaN, y: 2, z: 3 }, 2, { x: 0, y: 0, z: 0 })
    expect(shell).toEqual({ x: 1, y: 2, z: 3 })
    const maglev = createZorbMaglevState()
    const outTorque = { x: 1, y: 1, z: 1 }
    const stepped = stepZorbMaglev(
      { x: 0, y: 0, z: 0, w: 1 },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      Number.NaN,
      9.81,
      0,
      maglev,
      { kp: 2, kd: 1, bankGain: 0.2, maxBankRad: 0.4, groundScale: 0.2 },
      outTorque,
    )
    expect(stepped).toBe(false)
    expect(outTorque).toEqual({ x: 0, y: 0, z: 0 })

    // bungee/release.ts
    const loose = new LooseCord(
      [new THREE.Vector3(0, 2, 0), new THREE.Vector3(2, 2, 0), new THREE.Vector3(4, 2, 0)],
      'released',
      0,
      [1, 1, 1],
      0,
    )
    expect(loose.fade).toBe(0)
    loose.step(Number.POSITIVE_INFINITY, new THREE.Vector3(Number.NaN, 0, 0), null, () => Number.NaN)
    expect(loose.pos.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))).toBe(true)

    // bungee/drape.ts
    const pts = [
      { x: 0, y: 2, z: 0 },
      { x: 2, y: 1, z: 0 },
      { x: 4, y: 2, z: 0 },
    ]
    drapeCord(pts, pts.length, { heightAt: () => Number.NaN, cellSize: () => 0, origin: () => Number.NaN })
    expect(pts.every((p) => Number.isFinite(p.y))).toBe(true)

    // fireworks/GroundGlow.ts & Fireworks.ts
    const glow = new GroundGlow(game)
    glow.build(1)
    glow.emit(Number.NaN, 0, 0, 5, new THREE.Color(1, 1, 1), 0, Number.NaN)
    glow.update(Number.NaN)
    glow.dispose()
    const fw = new Fireworks(game)
    fw.update(Number.NaN)
    fw.dispose()

    // impact/ImpactFx.ts, ScorchMarks.ts, SparkBatch.ts, nearLens.ts
    const impactFx = new ImpactFx(game, () => ({ surfaceAt: () => 'rock' }) as any)
    impactFx.update(Number.NaN)
    impactFx.dispose()
    const scorch = new ScorchMarks()
    scorch.emit(new THREE.Vector3(Number.NaN, 0, 0), new THREE.Vector3(0, 0, 0), 0, 0, new THREE.Color(1, 1, 1), 0.5, 0)
    expect(scorch.mesh.count).toBe(0)
    scorch.dispose()
    const sparks = new SparkBatch(8, 'nan-test')
    sparks.emit(
      { x: Number.NaN, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      { life: 0, width: 0.1, drag: 1, gravity: 1, streak: 0.05, normal: { x: 0, y: 1, z: 0 }, bounce: 0.2 },
      new THREE.Color(1, 1, 1),
    )
    expect(sparks.emitted).toBe(0)
    sparks.dispose()
    expect(nearLens(Number.NaN, 0)).toBe(1)

    // pester/cloud.ts & steer.ts
    const cloud = new PesterCloud()
    cloud.free(-1)
    cloud.free(CLOUD_ORBS + 5)
    cloud.set(CLOUD_ORBS + 5, 0, 0, 0, 0, 0, 0, 1, 0)
    cloud.set(0, Number.NaN, 0, 0, Number.NaN, 0, 0, Number.NaN, Number.NaN)
    cloud.dispose()
    const vel: [number, number, number] = [Number.NaN, 0, 0]
    steer(vel, [10, 0, 0], 10, 2, -1)
    expect(vel.every(Number.isFinite)).toBe(true)

    // yoink/hold.ts
    expect(holdAccel([Number.NaN, 0, 0], [0, 0, 0], [1, 0, 0], [0, 0, 0], { omega: 3, zeta: 1, maxAccel: 20, gravity: 9.81 })).toEqual([0, 0, 0])
    expect(gustPush([0, 0, -1], 1, 0, 10)).toBeNull()
    expect(gustPush([0, 0, -1], Number.NaN, 10, 10)).toBeNull()

    // blast.ts
    expect(blastFalloff(Number.NaN, 10)).toBe(0)
    expect(blastPush([Number.NaN, 0, 0], { radius: 10, push: 10, lift: 0.5 })).toBeNull()
    const blast = new Blast(game, { vehicleIds: () => [], bodyOf: () => undefined, owns: () => true, wrapSize: () => 2048 })
    blast.at('tag', { x: Number.NaN, y: 0, z: 0 })
    expect(blast.stats.blasts).toBe(0)

    // thunderRules.ts
    expect(skipOff([Number.NaN, -1, 0], [0, 1, 0], { left: 1, maxAngle: 45, keep: 0.9, bounce: 0.8 })).toBeNull()
    const seg = nearestOnSegment([0, 0, 0], [0, 0, 0], [Number.NaN, 0, 0])
    expect(seg.point).toEqual([0, 0, 0])
    expect(FIREWORK_SHAPES).toContain(fireworkShape(-1))
    expect(FIREWORK_SHAPES).toContain(fireworkShape(Number.NaN))
    expect(submergedAt([0, 0, 0], [10, 0, 0], () => 1, 0)).toBe(0)
    expect(submergedAt([0, 0, 0], [10, 0, 0], () => 1, Number.POSITIVE_INFINITY)).toBe(0)
    expect(surfacedAt([0, 5, 0], [10, 5, 0], () => 1, Number.NaN)).toBe(0)
  })
})
