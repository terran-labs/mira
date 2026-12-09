import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FIXED_DT, RAPIER } from '../../src/core/physics'
import { makeBed } from '../vehicles/harness'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Jet } from '../../src/vehicles/Jet'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { SpringFlora, mushroomShapes } from '../../src/world/terrain/springFlora'
import { buildGrottoContactShape, GROTTO_HEIGHT } from '../../src/world/terrain/grottoShapes'
import { type MushroomContact } from '../../src/world/terrain/mushroomContact'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { Lasers } from '../../src/weapons/Lasers'
import { Blast } from '../../src/weapons/blast'
import { Bungee } from '../../src/weapons/bungee/Bungee'
import { Yoink } from '../../src/weapons/yoink/Yoink'
import { floraWakeStrength, floraWeaponForce, mushroomSpringUpgrade } from '../../shared/previewParams'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import type { Terrain } from '../../src/world/Terrain'

function makeElder(scale = 3.2): MushroomContact {
  const { profile } = buildGrottoContactShape(0, 2, 1)
  return {
    profile,
    scale,
    height: scale * GROTTO_HEIGHT,
    stem: scale * profile.stemRadius,
    cap: scale * profile.capRadius,
    neckHeight: scale * profile.neck[1],
  }
}

const young: MushroomContact = { scale: 0.65, height: 1.95, stem: 0.18, cap: 0.75, neckHeight: 1.3 }
const mature: MushroomContact = { scale: 1.4, height: 4.2, stem: 0.4, cap: 1.6, neckHeight: 2.9 }

function attachFloraToTerrain(terrain: Terrain, flora: SpringFlora, onPulse?: () => void): void {
  terrain.hasFloraBody = (h) => flora.hasBody(h)
  terrain.impulseFloraByBody = (h, ix, iy, iz, hitY) => flora.impulseByBody(h, ix, iy, iz, hitY)
  terrain.floraLocalOffset = (h, wp, out) => flora.attachOffset(h, wp, out)
  terrain.floraAnchorWorld = (h, loc, out) => flora.anchorWorld(h, loc, out)
  terrain.blastFlora = (at, r, s) => { onPulse?.(); return flora.blast(at, r, s) }
  terrain.gustFlora = (o, d, r, c, s) => { onPulse?.(); return flora.gust(o, d, r, c, s) }
  terrain.pickFloraInCone = (o, d, r, c) => {
    const p = flora.pickInCone(o, d, r, c)
    return p ? { handle: p.handle, x: p.x, y: p.y, z: p.z, local: p.local } : null
  }
}

describe('Universal mushroom & land flora spring physics (#464)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('Hovercraft Zorb ram at 60 m/s visibly bends the largest scale=3.2 elder without rebound cancellation', async () => {
    const bed = await makeBed()
    const world = bed.game.world
    const flora = new SpringFlora(world, 1024)
    const oldUpgrade = mushroomSpringUpgrade.value
    const elder = makeElder(3.2)
    let peakBend = 0
    let lastBend = 0
    let bendAtImpact = 0
    let peakAfterRebound = 0
    let rebounded = false
    const hover = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, 2.5, 0), 0))
    hover.isLocal = false
    hover.input.zorb = true
    try {
      mushroomSpringUpgrade.value = 1
      flora.register({
        x: 0, y: 0, z: -18, yaw: 0, radius: elder.height + elder.cap,
        mushroom: elder, visible: () => true,
        shapes: () => mushroomShapes(elder.height, elder.stem, elder.cap),
        draw(q) {
          lastBend = 2 * Math.acos(Math.min(1, Math.max(-1, q.w)))
          peakBend = Math.max(peakBend, lastBend)
          if (rebounded) peakAfterRebound = Math.max(peakAfterRebound, lastBend)
        },
      })
      // Let Zorb morph in and settle on flat ground.
      bed.run(0.5, () => flora.step(hover.body, FIXED_DT))
      expect(hover.zorbed).toBe(true)

      // Ram straight into the elder at 60 m/s.
      hover.body.setLinvel({ x: 0, y: 0, z: -60 }, true)
      bed.run(1.5, () => {
        flora.step(hover.body, FIXED_DT)
        const v = hover.body.linvel()
        const p = hover.body.translation()
        expect([p.x, p.y, p.z, v.x, v.y, v.z].every(Number.isFinite)).toBe(true)
        if (!rebounded && lastBend > 0.01 && v.z > 0) {
          rebounded = true
          bendAtImpact = lastBend
        }
      })

      // Previously ~0.025 rad (~1.4 deg); now a 60 m/s Zorb ram bends even a scale=3.2 elder deeply (> 20 deg).
      expect(peakBend).toBeGreaterThan(0.35)
      // Rebound must not cancel the bend: the elder keeps swinging deeper after Zorb bounces back.
      if (rebounded) expect(peakAfterRebound).toBeGreaterThan(bendAtImpact)

      // Move vehicle away and verify organic spring-back recovery.
      hover.body.setTranslation({ x: 0, y: 2.5, z: 20 }, true)
      hover.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      bed.run(4, () => flora.step(hover.body, FIXED_DT))
      expect(lastBend).toBeLessThan(0.08)
    } finally {
      mushroomSpringUpgrade.value = oldUpgrade
      flora.dispose()
      hover.dispose()
      world.free()
    }
  })

  it('bots and other vehicles passed via extraBodies bend mushrooms while the player sits parked', async () => {
    const bed = await makeBed()
    const world = bed.game.world
    const flora = new SpringFlora(world, 1024)
    const oldUpgrade = mushroomSpringUpgrade.value
    const player = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(25, 1.5, 0), 0))
    const bot = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 0), 0))
    player.isLocal = false
    bot.isLocal = false
    let peakBend = 0
    try {
      mushroomSpringUpgrade.value = 1
      flora.register({
        x: 0.1, y: 0, z: -8, yaw: 0, radius: mature.height + mature.cap,
        mushroom: mature, visible: () => true,
        shapes: () => mushroomShapes(mature.height, mature.stem, mature.cap),
        draw(q) { peakBend = Math.max(peakBend, 2 * Math.acos(Math.min(1, Math.max(-1, q.w)))) },
      })
      bed.run(0.4, () => flora.step(player.body, FIXED_DT, [bot.body]))
      bot.body.setLinvel({ x: 0, y: 0, z: -22 }, true)
      bed.run(1.2, () => flora.step(player.body, FIXED_DT, [bot.body]))
      expect(peakBend).toBeGreaterThan(0.25)
    } finally {
      mushroomSpringUpgrade.value = oldUpgrade
      flora.dispose()
      player.dispose()
      bot.dispose()
      world.free()
    }
  })

  it('Plasma Tag lasers bend targeted mushrooms leveraged by hit height and Plasma Thunder blasts ripple surrounding flora & ground cover', async () => {
    const bed = await makeBed()
    const world = bed.game.world
    const flora = new SpringFlora(world, 1024)
    const oldUpgrade = mushroomSpringUpgrade.value
    const oldWeapon = floraWeaponForce.value
    const buggy = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 10), 0))
    buggy.isLocal = false

    let capPeak = 0
    let rootPeak = 0
    let blastPeak = 0
    let pulses = 0

    // Real GroundCover instance to verify pulse() works with zero errors and no DynamicDrawUsage.
    const data = sharedTerrain(1, currentTerrainSettings(), { resolution: 33 })
    const cover = new GroundCover(bed.game.scene, new HeightSampler(data), new THREE.PerspectiveCamera())
    ;(bed.game as { camera: THREE.Camera }).camera = new THREE.PerspectiveCamera()

    try {
      mushroomSpringUpgrade.value = 1
      floraWeaponForce.value = 1
      attachFloraToTerrain(bed.terrain, flora, () => {
        pulses++
        cover.pulse(0, -10, 14, 1.1)
      })

      const mCap = makeElder(1.6)
      const mRoot = makeElder(1.6)
      const mSide = makeElder(1.8)
      flora.register({
        x: 0, y: 0, z: -10, yaw: 0, radius: mCap.height + mCap.cap,
        mushroom: mCap, visible: () => true, shapes: () => [],
        draw(q) { capPeak = Math.max(capPeak, 2 * Math.acos(Math.min(1, Math.max(-1, q.w)))) },
      })
      flora.register({
        x: 12, y: 0, z: -10, yaw: 0, radius: mRoot.height + mRoot.cap,
        mushroom: mRoot, visible: () => true, shapes: () => [],
        draw(q) { rootPeak = Math.max(rootPeak, 2 * Math.acos(Math.min(1, Math.max(-1, q.w)))) },
      })
      flora.register({
        x: -7, y: 0, z: -10, yaw: 0, radius: mSide.height + mSide.cap,
        mushroom: mSide, visible: () => true, shapes: () => [],
        draw(q) { blastPeak = Math.max(blastPeak, 2 * Math.acos(Math.min(1, Math.max(-1, q.w)))) },
      })

      bed.run(0.1, () => flora.step(buggy.body, FIXED_DT))

      const blast = new Blast(bed.game, {
        vehicleIds: () => [1],
        bodyOf: () => buggy.body,
        owns: () => true,
        wrapSize: () => 1024,
        onFloraBlast: (at, radius, strength) => { bed.terrain.blastFlora?.(at, radius, strength) },
      })
      const lasers = new Lasers(bed.game, {
        bodyOf: (id) => (id === 1 ? buggy.body : undefined),
        judgedId: () => null,
        isVehicleBody: () => false,
        isFloraBody: (h) => bed.terrain.hasFloraBody?.(h) ?? false,
        onHit: () => {},
        onImpact: (at, red, share) => blast.at(red ? 'thunder' : 'tag', at, share),
        onWorldHit: (h, at, dir, red) => {
          const s = red ? 34 : 18
          bed.terrain.impulseFloraByBody?.(h, dir.x * s, dir.y * s, dir.z * s, at.y)
        },
        terrain: () => bed.terrain,
      })

      // Direct Tag laser shot high on cap vs low near root.
      lasers.spawn(1, { id: 1, o: [0, mCap.height * 0.88, 2], d: [0, 0, -1], boost: 0, t: bed.game.time })
      lasers.spawn(1, { id: 2, o: [12, 0.7, 2], d: [0, 0, -1], boost: 0, t: bed.game.time })
      bed.run(0.6, () => {
        lasers.fixedUpdate(FIXED_DT)
        flora.step(buggy.body, FIXED_DT)
      })
      expect(capPeak).toBeGreaterThan(0.15)
      expect(rootPeak).toBeGreaterThan(0.05)
      expect(capPeak).toBeGreaterThan(rootPeak)

      // Plasma Thunder radial blast next to mSide bends it outward and triggers GroundCover pulse.
      expect(blastPeak).toBeLessThan(0.05)
      blast.at('thunder', { x: -2, y: 1, z: -10 }, 1)
      bed.run(0.6, () => {
        flora.step(buggy.body, FIXED_DT)
        cover.update(FIXED_DT)
      })
      expect(blastPeak).toBeGreaterThan(0.2)
      expect(pulses).toBeGreaterThan(0)

      lasers.dispose()
    } finally {
      mushroomSpringUpgrade.value = oldUpgrade
      floraWeaponForce.value = oldWeapon
      cover.dispose()
      flora.dispose()
      buggy.dispose()
      world.free()
    }
  })

  it('Bungee grapple from a high-speed Jet flyby bends an elder mushroom, tracks its bent anchor, and lets it spring back on release', async () => {
    const bed = await makeBed()
    const world = bed.game.world
    const flora = new SpringFlora(world, 1024)
    const oldUpgrade = mushroomSpringUpgrade.value
    const jet = bed.add(new Jet(bed.game, bed.terrain, new THREE.Vector3(0, 10, 12)))
    jet.isLocal = false
    const elder = makeElder(2.6)
    let peakBend = 0
    let lastBend = 0
    let floraHandle = -1

    try {
      mushroomSpringUpgrade.value = 1
      attachFloraToTerrain(bed.terrain, flora)
      flora.register({
        x: 0, y: 0, z: -12, yaw: 0, radius: elder.height + elder.cap,
        mushroom: elder, visible: () => true, shapes: () => [],
        draw(q) {
          lastBend = 2 * Math.acos(Math.min(1, Math.max(-1, q.w)))
          peakBend = Math.max(peakBend, lastBend)
        },
      })
      bed.run(0.1, () => flora.step(jet.body, FIXED_DT))

      // Discover the active flora handle so we can verify anchor motion too.
      world.forEachCollider((c) => {
        const p = c.parent()
        if (p && flora.hasBody(p.handle)) floraHandle = p.handle
      })
      expect(floraHandle).toBeGreaterThanOrEqual(0)

      vi.stubGlobal('window', { performance })
      vi.stubGlobal('document', { pointerLockElement: null })
      const aimDir = new THREE.Vector3(0, elder.height * 0.8 - 10, -24).normalize()
      const bungee = new Bungee(bed.game, {
        terrain: () => bed.terrain,
        control: () => ({ fire: false, direction: [aimDir.x, aimDir.y, aimDir.z] }),
        self: () => 1,
        vehicleOf: (id) => (id === 1 ? jet : undefined),
        idOfBody: (h) => (h === jet.body.handle ? 1 : null),
        owns: () => true,
        lagOf: () => 0,
        wrapSize: () => 1024,
        now: () => bed.game.time,
        inHand: () => true,
      }, { addEventListener() {}, removeEventListener() {} } as unknown as Window)

      const restAnchor = new THREE.Vector3()
      const localCap = { x: 0, y: elder.height * 0.85, z: 0 }
      expect(flora.anchorWorld(floraHandle, localCap, restAnchor)).toBe(true)

      expect(bungee.launch([aimDir.x, aimDir.y, aimDir.z])).toBe(true)
      // Let hook fly and attach to the elder mushroom.
      bed.run(0.5, () => {
        jet.body.setTranslation({ x: 0, y: 10, z: 12 }, true)
        jet.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        bungee.fixedUpdate(FIXED_DT)
        flora.step(jet.body, FIXED_DT)
      })
      expect(bungee.stats.attachedGround).toBe(1)

      // Jet flies past at high speed, pulling the grappled mushroom sideways & forward!
      let maxAnchorShift = 0
      const liveAnchor = new THREE.Vector3()
      jet.body.setLinvel({ x: 55, y: 2, z: 15 }, true)
      bed.run(0.9, () => {
        bungee.fixedUpdate(FIXED_DT)
        flora.step(jet.body, FIXED_DT)
        if (flora.anchorWorld(floraHandle, localCap, liveAnchor)) {
          maxAnchorShift = Math.max(maxAnchorShift, liveAnchor.distanceTo(restAnchor))
        }
      })

      expect(peakBend).toBeGreaterThan(0.3)
      expect(maxAnchorShift).toBeGreaterThan(1.0)

      // Release the cord and verify the mushroom springs back organically.
      bungee.letGo('released')
      jet.body.setTranslation({ x: 0, y: 12, z: 25 }, true)
      jet.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      bed.run(4.0, () => {
        bungee.fixedUpdate(FIXED_DT)
        flora.step(jet.body, FIXED_DT)
      })
      expect(lastBend).toBeLessThan(0.08)

      bungee.dispose()
    } finally {
      mushroomSpringUpgrade.value = oldUpgrade
      flora.dispose()
      jet.dispose()
      world.free()
    }
  })

  it('Bungee can also hook a yielding young mushroom cap sensor', async () => {
    const bed = await makeBed()
    const world = bed.game.world
    const flora = new SpringFlora(world, 1024)
    const oldUpgrade = mushroomSpringUpgrade.value
    const buggy = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 6), 0))
    buggy.isLocal = false
    try {
      mushroomSpringUpgrade.value = 1
      attachFloraToTerrain(bed.terrain, flora)
      flora.register({
        x: 0, y: 0, z: -4, yaw: 0, radius: young.height + young.cap,
        mushroom: young, visible: () => true, shapes: () => [], draw() {},
      })
      bed.run(0.1, () => flora.step(buggy.body, FIXED_DT))
      vi.stubGlobal('window', { performance })
      vi.stubGlobal('document', { pointerLockElement: null })
      const dir = new THREE.Vector3(0, -0.02, -1).normalize()
      const bungee = new Bungee(bed.game, {
        terrain: () => bed.terrain,
        control: () => ({ fire: false, direction: [dir.x, dir.y, dir.z] }),
        self: () => 1,
        vehicleOf: (id) => (id === 1 ? buggy : undefined),
        idOfBody: (h) => (h === buggy.body.handle ? 1 : null),
        owns: () => true,
        lagOf: () => 0,
        wrapSize: () => 1024,
        now: () => bed.game.time,
        inHand: () => true,
      }, { addEventListener() {}, removeEventListener() {} } as unknown as Window)
      expect(bungee.launch([dir.x, dir.y, dir.z])).toBe(true)
      bed.run(0.4, () => {
        bungee.fixedUpdate(FIXED_DT)
        flora.step(buggy.body, FIXED_DT)
      })
      expect(bungee.stats.attachedGround).toBe(1)
      bungee.dispose()
    } finally {
      mushroomSpringUpgrade.value = oldUpgrade
      flora.dispose()
      buggy.dispose()
      world.free()
    }
  })

  it('Yoink grabs and wobbles mushrooms in cone when no vehicle is present, flings on release, and gusts whip nearby flora', async () => {
    const bed = await makeBed()
    const world = bed.game.world
    const flora = new SpringFlora(world, 1024)
    const oldUpgrade = mushroomSpringUpgrade.value
    const buggy = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 6), 0))
    buggy.isLocal = false
    let peakGrabBend = 0
    let peakGustBend = 0
    let lastBend = 0
    let aimDir: [number, number, number] = [0, 0.08, -1]

    try {
      mushroomSpringUpgrade.value = 1
      attachFloraToTerrain(bed.terrain, flora)
      flora.register({
        x: 0, y: 0, z: -6, yaw: 0, radius: mature.height + mature.cap,
        mushroom: mature, visible: () => true, shapes: () => [],
        draw(q) {
          lastBend = 2 * Math.acos(Math.min(1, Math.max(-1, q.w)))
          peakGrabBend = Math.max(peakGrabBend, lastBend)
        },
      })
      flora.register({
        x: 7, y: 0, z: -2, yaw: 0, radius: mature.height + mature.cap,
        mushroom: mature, visible: () => true, shapes: () => [],
        draw(q) { peakGustBend = Math.max(peakGustBend, 2 * Math.acos(Math.min(1, Math.max(-1, q.w)))) },
      })
      bed.run(0.1, () => flora.step(buggy.body, FIXED_DT))

      const yoink = new Yoink(bed.game, {
        terrain: () => bed.terrain,
        control: () => ({ fire: false, direction: aimDir }),
        self: () => 1,
        vehicleOf: (id) => (id === 1 ? buggy : undefined),
        vehicleIds: () => [1],
        owns: () => true,
        lagOf: () => 0,
        wrapSize: () => 1024,
        inHand: () => true,
      })

      // Grab the mushroom directly ahead.
      expect(yoink.press()).toBe('grab')
      expect(yoink.holdingFlora).toBe(true)

      // Sweep aim to the right so Yoink physically yanks and bends the mushroom sideways.
      aimDir = [0.65, 0.15, -0.75]
      bed.run(0.6, () => {
        yoink.fixedUpdate(FIXED_DT)
        yoink.update(FIXED_DT)
        flora.step(buggy.body, FIXED_DT)
      })
      expect(peakGrabBend).toBeGreaterThan(0.2)

      // Release flings the mushroom and lets it spring back cleanly.
      yoink.release()
      expect(yoink.holdingFlora).toBe(false)
      expect(yoink.stats.flings).toBe(1)

      bed.run(3.0, () => {
        yoink.fixedUpdate(FIXED_DT)
        flora.step(buggy.body, FIXED_DT)
      })
      expect(lastBend).toBeLessThan(0.08)

      // Aim at ~72 deg from -Z: ~31 deg off side mushroom (outside 25 deg grab cone, inside 50 deg gust cone) -> gust whips it!
      aimDir = [0.95, 0, -0.31]
      bed.run(0.8, () => flora.step(buggy.body, FIXED_DT)) // clear cooldown
      const action = yoink.press()
      expect(action).toBe('gust')
      bed.run(0.5, () => flora.step(buggy.body, FIXED_DT))
      expect(peakGustBend).toBeGreaterThan(0.15)

      yoink.dispose()
    } finally {
      mushroomSpringUpgrade.value = oldUpgrade
      flora.dispose()
      buggy.dispose()
      world.free()
    }
  })

  it('high-speed flyby wake sways nearby mushrooms without disturbing the vehicle velocity', async () => {
    const bed = await makeBed()
    const world = bed.game.world
    const flora = new SpringFlora(world, 1024)
    const oldUpgrade = mushroomSpringUpgrade.value
    const oldWake = floraWakeStrength.value
    let peakWakeBend = 0
    const flyer = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(6, 3, 20).setGravityScale(0))
    world.createCollider(RAPIER.ColliderDesc.ball(0.8), flyer)

    try {
      mushroomSpringUpgrade.value = 1
      floraWakeStrength.value = 1
      flora.register({
        x: 0, y: 0, z: 0, yaw: 0, radius: mature.height + mature.cap,
        mushroom: mature, visible: () => true, shapes: () => [],
        draw(q) { peakWakeBend = Math.max(peakWakeBend, 2 * Math.acos(Math.min(1, Math.max(-1, q.w)))) },
      })
      flyer.setLinvel({ x: 0, y: 0, z: -65 }, true)
      bed.run(0.8, () => flora.step(flyer, FIXED_DT))

      // Wake visibly sways the mushroom passed 6 m away while vehicle velocity is untouched.
      expect(peakWakeBend).toBeGreaterThan(0.08)
      const v = flyer.linvel()
      expect(Math.abs(v.x)).toBeLessThan(0.01)
      expect(Math.abs(v.y)).toBeLessThan(0.01)
      expect(Math.abs(v.z + 65)).toBeLessThan(0.5)
    } finally {
      mushroomSpringUpgrade.value = oldUpgrade
      floraWakeStrength.value = oldWake
      flora.dispose()
      world.free()
    }
  })

  it('ProceduralTerrain forwards blasts, gusts, and point impulses to seabed seaWake once without double-stamping benthic (#464 + #465)', () => {
    const calls = {
      seabedBlast: 0, seabedGust: 0, seabedImpulse: 0,
      benthicBlast: 0, benthicGust: 0, benthicImpulse: 0,
      coverPulse: 0,
    }
    const stub = Object.assign(Object.create(ProceduralTerrain.prototype), {
      grottos: { blastFlora: () => 1, gustFlora: () => 1 },
      trees: { blastFlora: () => 0, gustFlora: () => 0 },
      cover: { pulse: () => { calls.coverPulse++ } },
      seabed: {
        applyRadialBlast: () => { calls.seabedBlast++ },
        applyConeGust: () => { calls.seabedGust++ },
        impulseAt: () => { calls.seabedImpulse++ },
      },
      benthic: {
        applyRadialBlast: () => { calls.benthicBlast++ },
        applyConeGust: () => { calls.benthicGust++ },
        impulseAt: () => { calls.benthicImpulse++ },
      },
    }) as ProceduralTerrain

    stub.blastFlora({ x: 0, y: -3, z: 0 }, 12, 16)
    stub.gustFlora({ x: 0, y: -3, z: 0 }, { x: 0, y: 0, z: -1 }, 18, 0.7, 14)
    stub.impulseFloraAt({ x: 0, y: -3, z: 0 }, { x: 1, y: 0, z: 0 }, 1.2)

    expect(calls.seabedBlast).toBe(1)
    expect(calls.seabedGust).toBe(1)
    expect(calls.seabedImpulse).toBe(1)
    expect(calls.benthicBlast).toBe(0)
    expect(calls.benthicGust).toBe(0)
    expect(calls.benthicImpulse).toBe(0)
    expect(calls.coverPulse).toBe(2)
  })
})
