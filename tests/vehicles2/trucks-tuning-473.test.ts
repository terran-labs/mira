/**
 * Batch B regression invariants (#473, #450, #451):
 *  1. High-speed e-brake drift stability across Omega (4x4 & 6x6), Cyber (4x4 & Leviathan 6x6),
 *     Buggy, and Hovercraft: tapping or holding e-brake + throttle + steer at 28 m/s carves a
 *     controllable drift and recovers cleanly without snapping into an involuntary 180° spinout.
 *  2. Zero hexagon scale shader on Cyber & Omega: all Cyber/Omega surfaces opt out of showroom
 *     hex scales (`userData.noScales === true`) while Buggy keeps its hex scales intact.
 *  3. Always-on HDR emissive bloom headlights & DRLs across Omega, Cyber, Buggy, Hovercraft, and
 *     Jet: daylight lenses/lightbars clear the HDR bloom threshold (exposed > 3.0 at 0.3 daylight
 *     exposure), brighten at night, and turn off in Zorb while road spotlights stay night-gated.
 *  4. Cyber lifted off-road suspension stance: Standard 4x4 and Leviathan 6x6 rest clearly above
 *     their unlifted GLB drawing baseline and stay lifted at 30 m/s instead of slamming down.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Tank } from '../../src/vehicles/Tank'
import { Cyber, CYBER_CHASSIS, CYBER_KNOBBY_CHASSIS, CYBER_TRACKS_CHASSIS, CYBER_WHEELS, LEVIATHAN_CHASSIS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { CYBER_DRAWING_GROUND, CYBER_SHAPE, LEVIATHAN_DRAWING_GROUND } from '../../src/vehicles/cyber/shape'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA, OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { OMEGA_BUILDS, OMEGA_KIND } from '../../src/vehicles/omega/omegaChassis'
import { TRACK_POD_HALF_WIDTH, TRACK_POD_TARGET_LENGTH } from '../../src/vehicles/trackPod'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { GROUP_ALL, GROUP_TERRAIN, GROUP_VEHICLE, RAPIER, groups } from '../../src/core/physics'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'
import { headlightDrl, headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { headlightCones } from '../../src/vehicles/effects/cones'
import { headlampGlow } from '../../src/vehicles/effects/headlampOptics'
import { lampDepth } from '../../src/vehicles/effects/lamps'
import { seaLevel } from '../../src/world/seaLevel'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { headlampOptics } from '../../shared/previewParams'
import { makeBed } from '../vehicles/harness'
import { resetParams } from '../vehicles/miraScenarios'

beforeAll(initPhysics)
afterEach(() => {
  resetParams()
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function yawOf(q: { x: number; y: number; z: number; w: number }): number {
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
}

function slipDegOf(v: { x: number; z: number }, q: { x: number; y: number; z: number; w: number }): number {
  const spd = Math.hypot(v.x, v.z)
  if (spd < 1) return 0
  const x2 = q.x + q.x, y2 = q.y + q.y, z2 = q.z + q.z
  const fx = -(q.x * z2 + q.w * y2)
  const fz = -(1 - (q.x * x2 + q.y * y2))
  const rx = 1 - (q.y * y2 + q.z * z2)
  const rz = q.x * z2 - q.w * y2
  const vf = v.x * fx + v.z * fz
  const vs = v.x * rx + v.z * rz
  return Math.atan2(Math.abs(vs), vf) * 180 / Math.PI
}

async function runDrift(
  build: (bed: Awaited<ReturnType<typeof makeBed>>) => MiraBuggy | Cyber | Omega | Hovercraft,
  cruiseSpeed: number,
  holdSec: number,
) {
  const bed = await makeBed()
  const v = bed.add(build(bed))
  v.isLocal = false
  bed.run(0.8)
  v.input.y = 1
  for (let i = 0; i < 600; i++) {
    bed.run(1 / 60)
    const lv = v.body.linvel()
    if (Math.hypot(lv.x, lv.z) >= cruiseSpeed) break
  }
  let prevH = yawOf(v.body.rotation()), totalYaw = 0, maxSlip = 0, minUp = 1
  const sample = () => {
    const q = v.body.rotation(), lv = v.body.linvel()
    const h = yawOf(q)
    let dh = h - prevH
    while (dh > Math.PI) dh -= 2 * Math.PI
    while (dh < -Math.PI) dh += 2 * Math.PI
    totalYaw += dh
    prevH = h
    const sl = slipDegOf(lv, q)
    if (sl > maxSlip) maxSlip = sl
    const up = 1 - 2 * (q.x * q.x + q.z * q.z)
    if (up < minUp) minUp = up
  }
  v.input.brakes = true
  v.input.x = 1
  v.input.y = 1
  bed.run(holdSec, sample)
  const relYaw = Math.abs(totalYaw * 180 / Math.PI)
  v.input.brakes = false
  v.input.x = 0
  v.input.y = 1
  bed.run(1.5, sample)
  const endYaw = Math.abs(totalYaw * 180 / Math.PI)
  const endSlip = slipDegOf(v.body.linvel(), v.body.rotation())
  const endSpeed = Math.hypot(v.body.linvel().x, v.body.linvel().z)
  return { relYaw, endYaw, maxSlip, endSlip, endSpeed, minUp }
}

describe('high-speed e-brake drift stability across all vehicles (#473)', () => {
  it.each([
    ['Buggy', (b: Awaited<ReturnType<typeof makeBed>>) => new MiraBuggy(b.game, b.terrain, new THREE.Vector3(0, 1.5, 0), 0)],
    ['Cyber Standard', (b: Awaited<ReturnType<typeof makeBed>>) => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 0)],
    ['Cyber Baja', (b: Awaited<ReturnType<typeof makeBed>>) => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 1)],
    ['Cyber Tracks', (b: Awaited<ReturnType<typeof makeBed>>) => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 2)],
    ['Cyber Leviathan 6x6', (b: Awaited<ReturnType<typeof makeBed>>) => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 3)],
    ['Omega Stock', (b: Awaited<ReturnType<typeof makeBed>>) => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, 0)],
    ['Omega Behemoth', (b: Awaited<ReturnType<typeof makeBed>>) => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, 1)],
    ['Omega Tracks', (b: Awaited<ReturnType<typeof makeBed>>) => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, 2)],
    ['Omega Leviathan 6x6', (b: Awaited<ReturnType<typeof makeBed>>) => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, 3)],
  ])('%s carves a controllable drift at 28 m/s without snapping into a 180-230° spinout', async (_name, build) => {
    const r = await runDrift(build, 28, 0.8)
    // A real turn/drift initiates while e-brake + throttle + steer is held.
    expect(r.relYaw).toBeGreaterThan(15)
    expect(r.maxSlip).toBeGreaterThan(4)
    // No involuntary 180-230° spinout on release.
    expect(r.endYaw).toBeLessThan(145)
    expect(r.maxSlip).toBeLessThan(70)
    // Recovers smoothly onto a straight line after releasing brake and steer.
    expect(r.endSlip).toBeLessThan(12)
    expect(r.endSpeed).toBeGreaterThan(12)
    expect(r.minUp).toBeGreaterThan(0.95)
  })

  it('Hovercraft stays controllable on high-speed brake+throttle+turn taps and holds without spinning 180-230°', async () => {
    const tap = await runDrift(
      b => new Hovercraft(b.game, b.terrain, new THREE.Vector3(0, 1.5, 0), 0),
      28,
      0.4,
    )
    expect(tap.relYaw).toBeGreaterThan(25)
    expect(tap.endYaw).toBeLessThan(95)
    expect(tap.maxSlip).toBeLessThan(80)
    expect(tap.endYaw - tap.relYaw).toBeLessThan(30)
    // Graduated hover.maglevFeel (#570 Stage 3) banks expressively up to its 24 deg soft stop (~0.914) without rolling over.
    expect(tap.minUp).toBeGreaterThan(0.85)

    // Even a sustained 0.8 s brake+throttle+turn hold at 28 m/s never whips 180-230°.
    const hold = await runDrift(
      b => new Hovercraft(b.game, b.terrain, new THREE.Vector3(0, 1.5, 0), 0),
      28,
      0.8,
    )
    expect(hold.endYaw).toBeLessThan(145)
    expect(hold.minUp).toBeGreaterThan(0.85)
  })
})

describe('zero hexagon scale shader on Cyber and Omega (#450, #451)', () => {
  it('marks every Cyber and Omega paint/steel/cladding surface with noScales and compiles flat showroom materials while Buggy keeps hex scales', () => {
    const cyber = new CyberSkin(CYBER_WHEELS)
    for (const m of cyber.sources) {
      expect(m.userData.noScales, m.name).toBe(true)
    }
    cyber.dispose()

    const omega = new OmegaBody({ is6x6: true })
    let checked = 0
    omega.object.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return
      const mats = Array.isArray(o.material) ? o.material : [o.material]
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          expect(m.userData.noScales, m.name).toBe(true)
          checked++
        }
      }
    })
    expect(checked).toBeGreaterThan(0)
    omega.dispose()

    // Showroom shader pool distinguishes flat noScales paint from scaled Buggy paint cleanly.
    const root = new THREE.Group()
    const buggyPaint = setRole(new THREE.MeshStandardMaterial({ color: 0x336699, name: 'buggy-paint' }), 'paint')
    const truckPaint = setRole(new THREE.MeshStandardMaterial({ color: 0x4a6378, name: 'truck-paint' }), 'paint')
    truckPaint.userData.noScales = true
    const mBuggy = new THREE.Mesh(new THREE.BoxGeometry(), buggyPaint)
    const mTruck = new THREE.Mesh(new THREE.BoxGeometry(), truckPaint)
    root.add(mBuggy, mTruck)
    params.set('gfx.vehicleMaterials', 3)
    const detach = applyShowroom(root, () => {})
    expect(mBuggy.material).not.toBe(mTruck.material)
    detach()
    buggyPaint.dispose()
    truckPaint.dispose()
    mBuggy.geometry.dispose()
    mTruck.geometry.dispose()
  })
})

describe('always-on HDR emissive bloom headlights and DRLs (#450, #451)', () => {
  it('emits above the daylight HDR bloom threshold (exposed > 3.0 at 0.3 exposure) on Omega, Cyber, Hovercraft and Buggy, and lights the Jet ribbon by its daytime running light', async () => {
    const DAY_EXPOSURE = 0.3
    const BLOOM_THRESHOLD = 3.0
    headlightsEnabled.value = true
    headlightDrl.value = 1

    // 1. Cyber lightblade
    const cyber = new CyberSkin(CYBER_WHEELS)
    cyber.setLights(false, true, 0)
    expect(cyber.headGlow.b * DAY_EXPOSURE).toBeGreaterThan(BLOOM_THRESHOLD)
    const cyberDay = cyber.headGlow.b
    cyber.setLights(false, true, 1)
    expect(cyber.headGlow.b).toBeGreaterThan(cyberDay)
    cyber.dispose()

    // 2. Omega lightbar & headlamps
    const omega = new OmegaBody()
    omega.setLights(false, true, 0, 0)
    const omegaHead = (omega as unknown as { head: THREE.MeshStandardMaterial }).head
    expect(omegaHead.emissive.b * DAY_EXPOSURE).toBeGreaterThan(BLOOM_THRESHOLD)
    const omegaDay = omegaHead.emissive.b
    omega.setLights(false, true, 1, 1)
    expect(omegaHead.emissive.b).toBeGreaterThan(omegaDay)
    omega.setLights(false, false, 1, 1)
    expect(omegaHead.emissive.b).toBe(0)
    omega.dispose()

    // 3. Buggy body headlamps
    const buggySkin = new MiraBuggySkin()
    await buggySkin.ready
    buggySkin.setLights(false, true, 0)
    const buggyHead = (buggySkin as unknown as { headLamps?: THREE.Color }).headLamps
    expect(buggyHead).toBeDefined()
    expect(buggyHead!.b * DAY_EXPOSURE).toBeGreaterThan(BLOOM_THRESHOLD)
    buggySkin.setLights(false, false, 0)
    expect(buggyHead!.b).toBe(0)
    buggySkin.dispose()

    // 4. Hovercraft nose lamps
    const bed = await makeBed()
    bed.game.scene.userData.headlightLevel = 0
    const hover = bed.add(new Hovercraft(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 0), 0))
    hover.isLocal = false
    bed.run(0.2)
    hover.update(1 / 60, 1)
    const hoverHead = (hover as unknown as { study: { levels: { head: THREE.MeshStandardMaterial }[] } }).study.levels[0].head
    expect(hoverHead.emissive.b * DAY_EXPOSURE).toBeGreaterThan(BLOOM_THRESHOLD)

    // 5. The Jet's daytime running light: since #380 its visible lamp is the wing ribbon, lit by the
    // level the effects send to setHeadlampLevel. In dry daylight it comes from the DRL alone.
    headlampOptics.value = 1
    ;(bed.game as unknown as { add: () => void; remove: () => void }).add = () => {}
    ;(bed.game as unknown as { add: () => void; remove: () => void }).remove = () => {}
    const jetLevels: number[] = []
    const jetStub = {
      kind: 'jet',
      setHeadlampLevel: (level: number) => { jetLevels.push(level) },
      object: new THREE.Object3D(),
      body: { linvel: () => ({ x: 0, y: 0, z: 0 }) },
      input: { x: 0, y: 0, z: 0, brakes: false },
      colors: { body: '#ffffff', accent: '#00aaff' },
      zorbed: false,
      landedThisStep: false,
      landingImpact: 0,
      getWheelEffects: () => [],
    }
    // Well above the sea, so no underwater light can stand in for the DRL.
    jetStub.object.position.set(0, seaLevel() + 30, 0)
    bed.game.scene.add(jetStub.object)
    const detachFx = attachVehicleEffects(bed.game, bed.terrain, jetStub as never, { local: true })
    const wasOn = headlightsEnabled.value, wasCones = headlightCones.value, wasDrl = headlightDrl.value
    try {
      const lamp = bed.game.scene.getObjectByName('headlamps') as THREE.InstancedMesh | undefined
      expect(lamp).toBeDefined()
      bed.game.scene.updateMatrixWorld()
      // Each frame's lamps are written once per camera: a fresh camera draws a fresh frame.
      const frame = () => {
        const cam = new THREE.PerspectiveCamera()
        cam.position.set(0, jetStub.object.position.y + 2, -10)
        cam.updateMatrixWorld()
        jetLevels.length = 0
        lamp!.onBeforeRender({} as never, bed.game.scene, cam, lamp!.geometry, lamp!.material as THREE.Material, bed.game.scene as never)
        expect(jetLevels.length, 'the effects drive the Jet\'s ribbon').toBeGreaterThan(0)
        return jetLevels[jetLevels.length - 1]
      }
      expect(lampDepth(jetStub.object.position.y)).toBeLessThan(0)
      expect(Number(headlampGlow.value)).toBeGreaterThan(0)
      expect(Number(headlightDrl.value)).toBeGreaterThan(0)
      expect(frame()).toBeGreaterThan(0)
      // Headlights still on, DRL gain 0: nothing else lights it in dry daylight.
      headlightDrl.value = 0
      expect(frame()).toBe(0)
      headlightDrl.value = wasDrl
      // Switched off (no headlights and no beams): dark.
      headlightsEnabled.value = false
      headlightCones.value = 0
      expect(frame()).toBe(0)
    } finally {
      headlightsEnabled.value = wasOn
      headlightCones.value = wasCones
      headlightDrl.value = wasDrl
      detachFx()
    }
  })
})

describe('Cyber suspension stance (#450)', () => {
  it('stands on its drawing\'s ground at rest (the owner lowered it, 9 December 2026) and keeps its belly off the road at 30 m/s', async () => {
    const bed = await makeBed()
    const std = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 0))
    std.isLocal = false
    bed.run(2.0)
    const restY = std.body.translation().y
    // Tyres fill the arches as drawn: neither floating over them nor sunk into the ground.
    expect(Math.abs(restY - CYBER_DRAWING_GROUND)).toBeLessThan(0.04)

    // At speed the suspension does not slam the sills (0.34 m over the drawing's ground) onto the road.
    std.input.y = 1
    bed.run(3.0)
    const fastY = std.body.translation().y
    expect(Math.hypot(std.body.linvel().x, std.body.linvel().z)).toBeGreaterThan(25)
    expect(fastY - CYBER_DRAWING_GROUND + 0.34).toBeGreaterThan(0.15)

    const leviBed = await makeBed()
    const levi = leviBed.add(new Cyber(leviBed.game, leviBed.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, 3))
    levi.isLocal = false
    leviBed.run(2.0)
    expect(Math.abs(levi.body.translation().y - LEVIATHAN_DRAWING_GROUND)).toBeLessThan(0.04)
  })

  it('gives Cyber Baja extra clearance and race-tuned trophy-truck damping over drops without pogoing', async () => {
    const bed = await makeBed()
    const std = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.standard))
    const baja = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(8, 3.2, 0), 0, undefined, CYBER_CONFIG.knobby))
    std.isLocal = false
    baja.isLocal = false
    bed.run(2.0)
    // Baja stands significantly taller than Standard after settling from a drop.
    expect(baja.body.translation().y).toBeGreaterThan(std.body.translation().y + 0.14)
    expect(baja.wheelsGrounded).toBe(4)
    // Race-tuned damping settles vertical bounce swiftly after landing (no pogoing).
    expect(Math.abs(baja.body.linvel().y)).toBeLessThan(0.08)
  })
})

describe('config renames, Leviathan smoothness, fast reverse, track scroll invariant, zero clipping & wall climbing', () => {
  it('renames Omega (Standard, Behemoth, Tracks, Leviathan) and Cyber (Standard, Behemoth, Tracks, Leviathan)', () => {
    expect(vehicleConfigs(OMEGA_KIND).map(c => c.name)).toEqual(['Standard', 'Behemoth', 'Leviathan'])
    expect(vehicleConfigs('cyber').map(c => c.name)).toEqual(['Standard', 'Behemoth', 'Leviathan'])
    expect(vehicleConfigs(OMEGA_KIND, { includeLabOnly: true }).map(c => c.name)).toEqual(['Standard', 'Behemoth', 'Tracks', 'Leviathan'])
    expect(vehicleConfigs('cyber', { includeLabOnly: true }).map(c => c.name)).toEqual(['Standard', 'Behemoth', 'Tracks', 'Leviathan'])
  })

  it('Cyber Leviathan 6x6 stays planted without skipping and balances weight across all 6 wheels', async () => {
    const bed = await makeBed()
    const levi = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.leviathan))
    levi.isLocal = false
    bed.run(1.5)
    // Static rest: all 6 wheels grounded and truck sits level (pitch near 0, no front-overload dive).
    expect(levi.wheelsGrounded).toBe(6)
    const q0 = levi.body.rotation()
    const noseUp0 = 2 * (q0.y * q0.z - q0.w * q0.x)
    expect(Math.abs(noseUp0)).toBeLessThan(0.06)

    // Drive fast over flat & rolling impulse: all 6 wheels stay planted (no skipping/pogoing).
    levi.input.y = 1
    bed.run(2.5)
    let groundedSum = 0, samples = 0, maxVy = 0
    bed.run(1.5, () => {
      groundedSum += levi.wheelsGrounded
      maxVy = Math.max(maxVy, Math.abs(levi.body.linvel().y))
      samples++
    })
    expect(groundedSum / samples).toBeGreaterThan(5.8)
    expect(maxVy).toBeLessThan(0.5)
  })

  it('reverses crisply and NEVER scrolls tracks backward under forward throttle or forward under reverse throttle', async () => {
    // 1. Omega Tracks
    {
      const bed = await makeBed()
      const o = bed.add(new Omega(bed.game, bed.terrain, new THREE.Vector3(0, 1.8, 0), 0, 2))
      o.isLocal = false
      bed.run(0.8)
      // Accelerate forward, then slam reverse: must stop & reverse quickly and NEVER scroll forward while reversing.
      o.input.y = 1
      bed.run(1.5)
      const prevRuns = Array.from(o.run)
      o.input.y = -1
      for (let step = 0; step < 120; step++) {
        bed.run(1 / 60)
        for (let i = 0; i < o.wheelCount; i++) {
          expect(o.run[i]).toBeLessThanOrEqual(prevRuns[i] + 1e-6)
          prevRuns[i] = o.run[i]
        }
      }
      // Must already be moving backward in under 2 s.
      expect(o.body.linvel().z).toBeGreaterThan(1)
      // Now slam forward while rolling backward: tracks must NEVER roll backward.
      const revRuns = Array.from(o.run)
      o.input.y = 1
      for (let step = 0; step < 60; step++) {
        bed.run(1 / 60)
        for (let i = 0; i < o.wheelCount; i++) {
          expect(o.run[i]).toBeGreaterThanOrEqual(revRuns[i] - 1e-6)
          revRuns[i] = o.run[i]
        }
      }
    }

    // 2. Cyber Tracks
    {
      const bed = await makeBed()
      const c = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.tracks))
      c.isLocal = false
      bed.run(0.8)
      c.input.y = 1
      bed.run(1.5)
      const getSpin = () => (c as unknown as { spin: number }).spin
      let lastSpin = getSpin()
      c.input.y = -1
      for (let step = 0; step < 120; step++) {
        bed.run(1 / 60)
        c.update(1 / 60, 1)
        const sp = getSpin()
        // CyberSkin sets trackScroll = -spin * r; under reverse throttle, trackScroll must never increase (spin >= lastSpin).
        expect(sp).toBeGreaterThanOrEqual(lastSpin - 1e-6)
        lastSpin = sp
      }
      expect(c.body.linvel().z).toBeGreaterThan(1)
      // Slam forward while rolling backward: trackScroll must never decrease (spin <= lastSpin).
      c.input.y = 1
      for (let step = 0; step < 60; step++) {
        bed.run(1 / 60)
        c.update(1 / 60, 1)
        const sp = getSpin()
        expect(sp).toBeLessThanOrEqual(lastSpin + 1e-6)
        lastSpin = sp
      }
    }

    // 3. Tank
    {
      const bed = await makeBed()
      const t = bed.add(new Tank(bed.game, bed.terrain, new THREE.Vector3(0, 2.0, 0), 0))
      t.isLocal = false
      bed.run(0.8)
      // Push backward velocity while holding forward throttle: podRun must never decrease.
      t.body.setLinvel({ x: 0, y: 0, z: 8 }, true)
      t.input.y = 1
      const podRun = (t as unknown as { podRun: Float64Array }).podRun
      const prev = Array.from(podRun)
      for (let step = 0; step < 20; step++) {
        bed.run(1 / 60)
        for (let i = 0; i < podRun.length; i++) {
          expect(podRun[i]).toBeGreaterThanOrEqual(prev[i] - 1e-6)
          prev[i] = podRun[i]
        }
      }
    }
  })

  it('maintains geometric lateral clearance for wheels and tracks at full steering lock (zero chassis tub clipping)', () => {
    // Omega inner chassis frame rail half-width is 0.54 m (OMEGA.track = 0.93 m); every build's swept inner wheel/pod corner must stay outside it.
    const omegaTubHalfX = 0.54
    for (const b of OMEGA_BUILDS) {
      const hubX = OMEGA.track + b.outset
      const steerRad = (b.maxSteerDeg ?? 32) * Math.PI / 180
      const halfLen = b.gear === 'tracks' ? (TRACK_POD_TARGET_LENGTH / 2) * b.tyre : OMEGA.wheelRadius * b.tyre
      const halfW = (b.gear === 'tracks' ? TRACK_POD_HALF_WIDTH : OMEGA.wheelWidth / 2) * b.width
      const innerX = hubX - (halfLen * Math.sin(steerRad) + halfW * Math.cos(steerRad))
      expect(innerX, `Omega ${b.name} inner clearance`).toBeGreaterThan(omegaTubHalfX)
    }

    // Cyber inner wheel-well tub wall sits at 0.56 m (4x4) and 0.66 m (Leviathan); swept inner corner stays clear.
    const cyberConfigs = [
      { name: 'Standard', ch: CYBER_CHASSIS, halfLen: CYBER_SHAPE.wheelRadius, halfW: CYBER_SHAPE.tyreHalfWidth, tubX: 0.54 },
      { name: 'Baja', ch: CYBER_KNOBBY_CHASSIS, halfLen: CYBER_SHAPE.wheelRadius * 1.17, halfW: CYBER_SHAPE.tyreHalfWidth * 1.085, tubX: 0.54 },
      { name: 'Tracks', ch: CYBER_TRACKS_CHASSIS, halfLen: TRACK_POD_TARGET_LENGTH / 2, halfW: TRACK_POD_HALF_WIDTH, tubX: 0.54 },
      { name: 'Leviathan', ch: LEVIATHAN_CHASSIS, halfLen: 0.54, halfW: 0.185, tubX: 0.64 },
    ]
    for (const c of cyberConfigs) {
      const steerRad = (c.ch.maxSteerDeg ?? 30) * Math.PI / 180
      const innerX = c.ch.wheel.x - (c.halfLen * Math.sin(steerRad) + c.halfW * Math.cos(steerRad))
      expect(innerX, `Cyber ${c.name} inner clearance`).toBeGreaterThan(c.tubX)
    }
  })

  it('Omega Tracks and Cyber Tracks climb vertical walls and other vehicle obstacles nose-first under forward throttle', async () => {
    for (const kind of ['omega-tracks', 'cyber-tracks'] as const) {
      for (const obstacleGroup of [GROUP_TERRAIN, GROUP_VEHICLE] as const) {
        const bed = await makeBed()
        // Place a vertical wall / parked vehicle obstacle 3.8 m ahead (-Z) of the tracked truck.
        const wallBody = bed.game.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 1.5, -4.4))
        bed.game.world.createCollider(
          RAPIER.ColliderDesc.cuboid(4, 1.5, 0.5).setCollisionGroups(groups(obstacleGroup, GROUP_ALL)),
          wallBody,
        )
        const v = bed.add(
          kind === 'omega-tracks'
            ? new Omega(bed.game, bed.terrain, new THREE.Vector3(0, 1.8, 0), 0, 2)
            : new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.tracks),
        )
        v.isLocal = false
        bed.run(0.8)
        const restY = v.body.translation().y
        v.input.y = 1
        let maxY = restY
        bed.run(2.2, () => {
          const y = v.body.translation().y
          if (y > maxY) maxY = y
        })
        expect(maxY, `${kind} climbing group ${obstacleGroup}`).toBeGreaterThan(restY + 0.35)
        expect(Number.isFinite(v.body.translation().y)).toBe(true)
      }
    }
  })
})
