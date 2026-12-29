/**
 * Whale shark curious greeting, turnaround tow invitation, fluid arched breaching leaps,
 * and airborne hovercraft tow launch (issue #1150).
 *
 * Invariants held:
 * 1. Tow invitation gate: a player cannot grapple-tow an uninvited adult; approaching in open
 *    ocean triggers approach -> greet (nod/nudge) -> turnaround (smooth flip + tail-flick splash)
 *    -> invite, which unlocks the grapple tow and presents the HUD invite flag.
 * 2. Fluid arched breach: scheduled and towed breaches carry strong forward momentum across
 *    takeoff, apex, and angled nose-first entry (never a vertical submarine-missile rise/drop),
 *    flex the spine into a convex whale arch, roll onto the flank, and fire cascading multi-point
 *    generic water splashes (`bodySplash` + `bodyFoam`).
 * 3. Exhilarating physics tow launch: once hooked on, the shark accelerates briskly and executes
 *    an arched breach that launches a real Rapier Hovercraft airborne strictly through Bungee cord
 *    physics, keeping every transform finite and upright/recoverable.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Bungee, type BungeeMovers } from '../../src/gear/bungee/Bungee'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { setBodySplash } from '../../src/world/water/splash'
import { WhaleSharks, sharkKey } from '../../src/world/water/whaleSharks/WhaleSharks'
import { whaleSharkOfBody } from '../../src/world/water/whaleSharks/bodies'
import { WhaleSharkInteraction } from '../../src/world/water/whaleSharks/interaction'
import { DEFAULT_PLAN_OPTIONS, type WhaleSharkPlan } from '../../src/world/water/whaleSharks/plan'
import { bodyPointOf, newPose, whaleSharkPose } from '../../src/world/water/whaleSharks/pose'
import { clearLeap, SharkTraffic } from '../../src/world/water/whaleSharks/traffic'
import { planWorldWhaleSharks } from '../../src/world/water/whaleSharks/world'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { harness } from '../vehicles2/harness'
import { sharedTerrain } from '../world/sharedTerrain'

beforeAll(initPhysics)

let cachedPlan: WhaleSharkPlan | null = null
function archipelagoPlan(): WhaleSharkPlan {
  if (!cachedPlan) {
    applyPlanet('archipelago', 7)
    snapSeaLevel()
    const data = sharedTerrain(7, currentTerrainSettings())
    const sea = { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() }
    cachedPlan = planWorldWhaleSharks(data, sea, DEFAULT_PLAN_OPTIONS)
  }
  return cachedPlan
}

afterEach(() => {
  vi.unstubAllGlobals()
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

describe('whale shark curious greeting and turnaround tow invitation (#1150)', () => {
  it('progresses through approach -> greet (nod) -> turnaround (flip + tail flick) -> invite and gates hooking', () => {
    const plan = archipelagoPlan()
    const fi = 0
    const mi = plan.families[fi].members.findIndex(m => m.adult)
    expect(mi).toBeGreaterThanOrEqual(0)

    const interaction = new WhaleSharkInteraction()
    const base = whaleSharkPose(plan, fi, mi, 100, newPose())
    // Place player 35 m ahead of the adult whale shark on the ocean surface.
    const player = {
      x: base.x + Math.sin(base.yaw) * 35,
      y: plan.sea + 0.5,
      z: base.z + Math.cos(base.yaw) * 35,
    }

    // Before greeting: cannot hook.
    expect(interaction.mayPlayerHook(fi, mi)).toBe(false)

    const stagesSeen = new Set<string>()
    let maxAbsNod = 0
    let maxAbsTailFlick = 0
    let maxAbsBankTurn = 0
    let tailFlickSplashes = 0
    let yawAtGreetEnd = 0
    let yawAtInviteStart = 0
    let hookedBeforeInvite = false
    const pose = newPose()
    const flex = { arch: 0, nod: 0, tailFlick: 0, inviteGlow: 0 }

    let t = 100
    for (let i = 0; i < 50 * 14; i++) {
      interaction.step(plan, t, FIXED_DT, player)
      const snap = interaction.snapshot()
      stagesSeen.add(snap.stage)
      if (snap.stage === 'approach' || snap.stage === 'greet') {
        if (interaction.mayPlayerHook(fi, mi)) hookedBeforeInvite = true
      }
      if (snap.stage === 'greet') {
        maxAbsNod = Math.max(maxAbsNod, Math.abs(snap.nod))
        if (interaction.applyPose(fi, mi, pose, flex)) yawAtGreetEnd = pose.yaw
      }
      if (snap.stage === 'turnaround') {
        maxAbsTailFlick = Math.max(maxAbsTailFlick, Math.abs(snap.tailFlick))
        if (interaction.applyPose(fi, mi, pose, flex)) maxAbsBankTurn = Math.max(maxAbsBankTurn, Math.abs(pose.bank))
        for (const ev of interaction.events) if (ev.kind === 'tailFlick') tailFlickSplashes++
      }
      if (snap.stage === 'invite' && yawAtInviteStart === 0) {
        if (interaction.applyPose(fi, mi, pose, flex)) yawAtInviteStart = pose.yaw
      }
      if (interaction.applyPose(fi, mi, pose, flex)) {
        const vals = [pose.x, pose.y, pose.z, pose.vx, pose.vy, pose.vz, pose.yaw, pose.pitch, pose.bank, pose.arch, flex.nod, flex.tailFlick, flex.inviteGlow]
        expect(vals.every(Number.isFinite)).toBe(true)
      }
      t += FIXED_DT
      if (snap.stage === 'invite' && snap.stageTime > 1.0) break
    }

    expect(hookedBeforeInvite).toBe(false)
    expect(stagesSeen.has('approach')).toBe(true)
    expect(stagesSeen.has('greet')).toBe(true)
    expect(stagesSeen.has('turnaround')).toBe(true)
    expect(stagesSeen.has('invite')).toBe(true)
    // Readable welcoming nod, banking turnaround flip (> 90 deg), and crisp tail-flick splash.
    expect(maxAbsNod).toBeGreaterThan(0.45)
    expect(maxAbsBankTurn).toBeGreaterThan(0.18)
    expect(maxAbsTailFlick).toBeGreaterThan(0.5)
    expect(tailFlickSplashes).toBeGreaterThanOrEqual(1)
    let yawDiff = (yawAtInviteStart - yawAtGreetEnd) % (Math.PI * 2)
    if (yawDiff > Math.PI) yawDiff -= Math.PI * 2
    if (yawDiff < -Math.PI) yawDiff += Math.PI * 2
    expect(Math.abs(yawDiff)).toBeGreaterThan(1.5)
    // Once invited, player is welcome to hook on.
    expect(interaction.mayPlayerHook(fi, mi)).toBe(true)
    expect(interaction.inviting).toBe(true)
  })
})

describe('whale sharks make room for vehicles (#1426)', () => {
  it('clears a submarine on both screens after a one second clock correction', () => {
    // Isolate the detour from the itinerary clock. Both screens see
    // the same swimming line while one clock estimate is corrected.
    const plan = archipelagoPlan(), member = plan.families[0].members[0]
    const leg = plan.families[0].legs.filter(l => l.kind === 'travel').sort((a, b) => b.length - a.length)[0]
    const start = leg.start + leg.duration * .5 - plan.families[0].phase
    const free = (s: number) => whaleSharkPose(plan, 0, 0, start + s, newPose())
    const onRoute = free(3), y = onRoute.y, radius = 2.5
    const hull = { id: 8, radius, y, x: onRoute.x - radius * Math.cos(onRoute.yaw),
      z: onRoute.z + radius * Math.sin(onRoute.yaw) }
    const cars: (typeof hull)[] = []
    const returning = new SharkTraffic(() => cars), fresh = new SharkTraffic(() => cars)
    const clock = 1_800_000_000
    // Enclose the spine capsules from nose to tail, including the
    // intervals when the shark's centre is past the submarine.
    const gap = (p: typeof onRoute) => {
      const b = bodyPointOf(p, hull.x, hull.y, hull.z, plan.size)
      return Math.hypot(b.side, b.up, Math.max(0, Math.abs(b.along) - .5 * member.length)) - radius - .12 * member.length
    }
    let last = free(-1 / 60), peak = 0, mismatch = 0, clearance = Infinity
    returning.bend(plan, member, clock + 1, last, false, false)
    cars.push(hull)
    for (let i = 0; i <= 360; i++) {
      const s = i / 60, p = free(s)
      returning.bend(plan, member, clock + s, p, false, false)
      clearance = Math.min(clearance, gap(p))
      peak = Math.max(peak, Math.hypot(wrapDelta(last.x, p.x, plan.size), p.y - last.y, wrapDelta(last.z, p.z, plan.size)))
      if (i % 2 === 0) {
        const q = free(s)
        fresh.bend(plan, member, clock + s, q, false, false)
        clearance = Math.min(clearance, gap(q))
        if (s >= 1) mismatch = Math.max(mismatch, Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z))
      }
      last = p
    }
    expect(peak).toBeLessThanOrEqual(.5)
    expect(mismatch).toBeLessThan(.001)
    expect(clearance).toBeGreaterThan(0)
  })

  it('starts a dodge from the clear stroke, with the same centre on the map, cord and skin', () => {
    const plan = archipelagoPlan(), family = plan.families[0]
    const leg = family.legs.filter(l => l.kind === 'travel').sort((a, b) => b.length - a.length)[0]
    const t = leg.start + leg.duration * .5 - family.phase
    const free = whaleSharkPose(plan, 0, 0, t, newPose())
    const cars: { id: number; x: number; y: number; z: number; radius: number }[] = []
    const h = harness(9.81, false)
    const sharks = new WhaleSharks(h.game.scene, {
      game: h.game, plan: () => plan, roomTime: () => t, vehicles: () => cars,
      eye: v => v.set(free.x, free.y, free.z), people: () => [], towed: () => false, quiet: () => true,
    }, h.world)
    const anchor = new THREE.Vector3(), velocity = new THREE.Vector3()
    try {
      sharks.update(0)
      cars.push({ id: 8, x: free.x, y: free.y, z: free.z, radius: 2.5 })
      sharks.fixedUpdate(FIXED_DT)
      const body = sharks.encounterPose(0, 0, newPose())!
      const dist = Math.hypot(body.x - free.x, body.y - free.y, body.z - free.z)
      expect(dist).toBeLessThanOrEqual(free.speed * FIXED_DT + .5)
      // The full lateral turn clears the hull, but the first step
      // does not. Use the water below the *actual* lateral step.
      expect(body.y).toBeLessThan(whaleSharkPose(plan, 0, 0, t + FIXED_DT, newPose()).y)
      sharks.update(0)
      const map = sharks.mapPositions(0)[0]
      expect(sharks.anchorAt(sharkKey(0, 0), [0, 0, 0], anchor, velocity)).toBe(true)
      expect(anchor.toArray()).toEqual([body.x, body.y, body.z])
      expect([map.x, map.y, map.z]).toEqual(anchor.toArray())
      const collider = new THREE.Vector3(Infinity, 0, 0)
      h.world.forEachRigidBody(b => {
        const ref = whaleSharkOfBody(b.handle)
        if (ref?.family === 0 && ref.member === 0) {
          const pos = b.nextTranslation()
          collider.set(pos.x, pos.y, pos.z)
        }
      })
      expect(collider.distanceTo(anchor)).toBeLessThan(.001)
      const skin = new THREE.Vector3()
      let nearest = Infinity
      for (const mesh of sharks.meshes) {
        const at = mesh.geometry.getAttribute('sharkAt')
        if (!at) continue
        for (let i = 0; i < (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount; i++) {
          nearest = Math.min(nearest, skin.set(at.getX(i), at.getY(i), at.getZ(i)).distanceTo(anchor))
        }
      }
      expect(nearest).toBeLessThan(.001)
      sharks.holdClock(t + FIXED_DT / 2)
      sharks.update(0)
      const earlier = sharks.mapPositions(0)[0]
      expect(Math.hypot(earlier.x - body.x, earlier.y - body.y, earlier.z - body.z))
        .toBeLessThanOrEqual(free.speed * FIXED_DT / 2 + .5)
    } finally {
      sharks.dispose()
      h.world.free()
    }
  })

  it('climbs out of a dive before the bed rises, even when the hull leaves at the cell boundary', () => {
    const depth = new Float32Array(64).fill(40)
    const plan = { ...archipelagoPlan(), size: 256, grid: { n: 8, cell: 32, depth, safe: new Uint8Array(64).fill(1) } }
    const m = plan.families[0].members[0], y = plan.sea - 5
    const half = .12 * m.length
    depth.fill(5 + half + 1.2, 32)
    const cars = [{ id: 9, x: 16 + .35 * (3 + .27 * m.length), y, z: -6, radius: 2.5 }]
    const traffic = new SharkTraffic(() => cars)
    let previous = y, deepest = 0, gap = Infinity, jump = 0
    for (let i = -90; i <= 20; i++) {
      if (i === 0) cars.length = 0
      const p = { ...newPose(), x: 16, y, z: i * plan.cruise / 30, vz: plan.cruise }
      traffic.bend(plan, m, i / 30, p, false, false)
      deepest = Math.max(deepest, y - p.y)
      gap = Math.min(gap, p.y - half - (plan.sea - depth[p.z < 0 ? 24 : 32]))
      if (i > -90) jump = Math.max(jump, Math.abs(p.y - previous))
      previous = p.y
    }
    expect(deepest).toBeGreaterThan(half)
    expect(gap).toBeGreaterThanOrEqual(1)
    expect(jump).toBeLessThanOrEqual(.5)
  })

  it('turns back from a shallow corner without snapping sideways to the cell edge', () => {
    const depth = new Float32Array(64).fill(40)
    const plan = { ...archipelagoPlan(), size: 256, grid: { n: 8, cell: 32, depth, safe: new Uint8Array(64).fill(1) } }
    const m = plan.families[0].members[0], y = plan.sea - 7
    depth[4 * 8 + 4] = 7 + .12 * m.length // The route is 1 m west of this corner.
    const traffic = new SharkTraffic(() => [{ id: 8, x: -1, y, z: 0, radius: 2.5 }])
    const step = plan.cruise * FIXED_DT
    let last = 0, peak = 0
    for (let i = -1; i <= Math.ceil(m.length / step); i++) {
      const p = { ...newPose(), x: -1, y, z: i * step, vz: plan.cruise }
      traffic.bend(plan, m, i * FIXED_DT, p, false, false)
      if (i < 0) expect(p.x).toBeGreaterThan(3)
      else peak = Math.max(peak, Math.abs(p.x - last))
      last = p.x
    }
    expect(peak).toBeLessThanOrEqual(step + 1e-8)
    expect(last).toBeLessThan(0)
  })

  it('passes a stopped submarine on one curve, including for a second observer arriving beside it', () => {
    const plan = archipelagoPlan(), family = plan.families[0], m = family.members[0]
    const road = family.legs.filter(l => l.kind === 'travel').sort((a, b) => b.length - a.length)[0]
    const centre = road.start + road.duration * .5 - family.phase
    const at = (s: number) => whaleSharkPose(plan, 0, 0, centre + s, newPose())
    const free = at(0), sub = { id: 1, x: free.x, y: free.y, z: free.z, radius: 2.5 }
    const far = { ...sub, id: 2, x: sub.x + 200 }
    const a = new SharkTraffic(() => [sub, far]), b = new SharkTraffic(() => [far, sub])
    const gap = (p: typeof free, q: typeof free) => Math.hypot(
      wrapDelta(p.x, q.x, plan.size), p.y - q.y, wrapDelta(p.z, q.z, plan.size))
    let last = at(-10), nearest = Infinity, jump = 0, disagreement = 0
    for (let j = -300; j <= 300; j++) {
      const s = j / 30, t = centre + s, p = at(s), speed = p.speed
      a.bend(plan, m, t, p, false, false)
      nearest = Math.min(nearest, gap(p, free))
      jump = Math.max(jump, gap(p, last) - speed / 30)
      if (j >= -60 && j % 2 === 0) {
        const second = at(s)
        b.bend(plan, m, t, second, false, false)
        if (j >= -30) disagreement = Math.max(disagreement, gap(p, second))
      }
      last = p
    }
    expect(nearest).toBeGreaterThan(sub.radius + .12 * m.length)
    expect(jump).toBeLessThanOrEqual(.5)
    expect(disagreement).toBeLessThan(.001)
    expect(gap(last, at(10))).toBeLessThan(.001)
  })

  it('keeps an occupied leap underwater through entry, without changing the clear itinerary', () => {
    const plan = archipelagoPlan()
    const family = plan.families.find(f => f.events.some(e => e.mood === 'breach'))!
    const event = family.events.find(e => e.mood === 'breach')!
    const start = event.start - family.phase
    const at = (u: number, traffic?: SharkTraffic) => whaleSharkPose(plan, family.index, event.member,
      start + u * event.duration, newPose(), null, traffic)
    const landing = at(.72)
    const boat = { id: 7, x: landing.x, y: plan.sea, z: landing.z, radius: 2.5 }
    const boats: (typeof boat)[] = []
    const pass = new SharkTraffic(() => boats)
    expect(at(.01, pass).mood).toBe('breach')
    boats.push(boat)
    expect(at(.16, pass).mood).not.toBe('breach')
    boats.length = 0
    expect(at(.46, pass).y).toBeLessThan(plan.sea)
    expect(at(.46, new SharkTraffic(() => []))).toEqual(at(.46))
    expect(at(.46).y).toBeGreaterThan(plan.sea)
  })

  it('checks moving boats between launch and landing and leaves the rider attached', () => {
    const plan = archipelagoPlan(), y = plan.sea
    const start = { x: 0, y, z: 0 }, end = { x: 80, y, z: 0 }
    const boat = { id: 5, x: 40, y, z: 24, vz: -12, radius: 2 }
    const length = plan.families[0].members[0].length
    expect(clearLeap(plan, [boat], length, start, end, 0, 4)).toBe(false)
    expect(clearLeap(plan, [boat], length, start, end, 0, 4, boat.id)).toBe(true)
  })
})

describe('fluid arched whale-style breach and cascading water splashes (#1150)', () => {
  it('arcs forward cleanly over the crest with convex spine flex instead of a vertical rise-and-drop', () => {
    const plan = archipelagoPlan()
    const pose = newPose()
    let checked = 0
    for (let fi = 0; fi < plan.families.length; fi++) {
      const fam = plan.families[fi]
      for (const e of fam.events) {
        if (e.mood !== 'breach') continue
        checked++
        const len = fam.members[e.member].length
        let maxPitch = -Infinity, minPitch = Infinity, maxArch = -Infinity, maxAirHv = 0, minAirHv = Infinity
        let topY = -Infinity
        for (let k = 0; k * 0.05 <= e.duration; k++) {
          const t = e.start - fam.phase + k * 0.05
          whaleSharkPose(plan, fi, e.member, t, pose)
          expect([pose.x, pose.y, pose.z, pose.vx, pose.vy, pose.vz, pose.pitch, pose.bank, pose.arch].every(Number.isFinite)).toBe(true)
          topY = Math.max(topY, pose.y)
          maxPitch = Math.max(maxPitch, pose.pitch)
          minPitch = Math.min(minPitch, pose.pitch)
          maxArch = Math.max(maxArch, pose.arch)
          if (pose.y > plan.sea) {
            const hv = Math.hypot(pose.vx, pose.vz)
            maxAirHv = Math.max(maxAirHv, hv)
            minAirHv = Math.min(minAirHv, hv)
          }
        }
        // Clears the sea cleanly, pitches up and dives back down along an arched curve (never a 77 deg vertical missile).
        expect(topY - plan.sea).toBeGreaterThan(0.35 * len)
        expect(maxPitch).toBeGreaterThan(0.45)
        expect(maxPitch).toBeLessThan(1.15)
        expect(minPitch).toBeLessThan(-0.35)
        // Sustained forward horizontal momentum all the way over the airborne arc.
        expect(maxAirHv).toBeGreaterThan(6.5)
        expect(minAirHv).toBeGreaterThan(3.5)
        // Visible convex dorsal whale-arch flex over the crest.
        expect(maxArch).toBeGreaterThan(0.6)
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('emits cascading multi-point bodySplash and bodyFoam bursts across breakout and entry', () => {
    const plan = archipelagoPlan()
    let breachFam = -1, breachEvent: (typeof plan.families)[0]['events'][0] | null = null
    for (let fi = 0; fi < plan.families.length && !breachEvent; fi++) {
      const ev = plan.families[fi].events.find(e => e.mood === 'breach')
      if (ev) { breachFam = fi; breachEvent = ev }
    }
    expect(breachEvent).not.toBeNull()
    const fam = plan.families[breachFam]
    const base = whaleSharkPose(plan, breachFam, breachEvent!.member, breachEvent!.start - fam.phase + 3, newPose())
    const game = {}
    let splashes = 0, foams = 0
    setBodySplash(game, () => { splashes++ }, () => { foams++ })
    let roomT = breachEvent!.start - fam.phase
    const scene = new THREE.Scene()
    const sharks = new WhaleSharks(scene, {
      plan: () => plan,
      roomTime: () => roomT,
      eye: out => out.set(base.x, plan.sea + 4, base.z),
      people: () => [],
      towed: () => false,
      game,
    }, null)
    try {
      for (let i = 0; i <= 110; i++) {
        roomT = breachEvent!.start - fam.phase + i * 0.1
        sharks.update(0.1)
      }
      // At least 4 multi-point splashes (breakout + plunge cascade) plus aerated surface boil foam.
      expect(splashes).toBeGreaterThanOrEqual(4)
      expect(foams).toBeGreaterThanOrEqual(6)
    } finally {
      sharks.dispose()
      setBodySplash(game, null)
    }
  })
})

describe('exhilarating hovercraft tow acceleration and airborne breach launch (#1150)', () => {
  it('refuses grapple before invite, then accelerates briskly and launches a real Hovercraft airborne during a towed breach', ({ onTestFinished }) => {
    for (const key of ['bungee.allowed', 'bungee.vehicles']) {
      const before = params.get(key)!.value
      onTestFinished(() => { params.set(key, before) })
      params.set(key, true)
    }
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })

    const plan = archipelagoPlan()
    const fi = 0
    const mi = plan.families[fi].members.findIndex(m => m.adult)
    const startT = 120
    const base = whaleSharkPose(plan, fi, mi, startT, newPose())

    // Real Rapier ocean water harness with a real Hovercraft.
    const h = harness(9.81, false)
    Object.assign(h.terrain, {
      size: plan.size,
      heightAt: () => plan.sea - 45,
      liquidKindAt: () => 'water',
      liquidHeightAt: () => plan.sea,
    })
    const craftPos = new THREE.Vector3(base.x + Math.sin(base.yaw) * 26, plan.sea + 1.4, base.z + Math.cos(base.yaw) * 26)
    const craft = new Hovercraft(h.game, h.terrain, craftPos, 0)
    craft.isLocal = true
    const game = Object.assign(h.game, {
      camera: new THREE.PerspectiveCamera(),
      canvas: {},
      time: 0,
      renderer: { toneMappingExposure: 1 },
    }) as unknown as Game

    let roomT = startT
    let isTowed = false
    const sharks = new WhaleSharks(h.game.scene, {
      plan: () => plan,
      roomTime: () => roomT,
      eye: out => {
        const p = craft.body.translation()
        return out.set(p.x, p.y, p.z)
      },
      people: () => {
        const p = craft.body.translation()
        return [{ id: 1, x: p.x, y: p.y, z: p.z }]
      },
      selfId: () => 1,
      vehicles: () => {
        const p = craft.body.translation(), v = craft.body.linvel()
        return [{ id: 1, x: p.x, y: p.y, z: p.z, vx: v.x, vy: v.y, vz: v.z, ...craft.standingPlan() }]
      },
      towed: () => isTowed,
      game,
    }, h.world)

    const movers: BungeeMovers = {
      refuses: handle => !sharks.mayPlayerHook(handle),
      catch: (handle, at) => (sharks.mayPlayerHook(handle) ? sharks.catchAt(handle, at) : null),
      anchor: (key, local, pos, vel) => sharks.anchorAt(key, local, pos, vel),
      held: (key, on) => {
        isTowed = on
        sharks.setHooked(Math.floor(key / 64), key % 64, on)
      },
    }
    const grapple = new Bungee(game, {
      self: () => 1,
      vehicleOf: id => (id === 1 ? craft : undefined),
      idOfBody: handle => (handle === craft.body.handle ? 1 : null),
      owns: () => true,
      lagOf: () => 0,
      wrapSize: () => plan.size,
      now: () => game.time,
      inHand: () => true,
      movers: () => movers,
    }, { addEventListener() {} } as unknown as Window)

    const stepAll = () => {
      sharks.update(FIXED_DT)
      grapple.fixedUpdate(FIXED_DT)
      craft.fixedUpdate(FIXED_DT)
      sharks.fixedUpdate(FIXED_DT)
      h.world.step()
      craft.postPhysics(FIXED_DT)
      roomT += FIXED_DT
      game.time += FIXED_DT
    }

    try {
      // Prime physics & trigger greeting explicitly on (fi, mi).
      sharks.update(0)
      sharks.fixedUpdate(FIXED_DT)
      h.world.step()
      expect(sharks.triggerGreeting(fi, mi)).toBe(true)

      // Attempt firing grapple immediately during approach: must be refused (passes through cleanly).
      const sharkNow = sharks.encounterPose(fi, mi, newPose())!
      const p0 = craft.body.translation()
      expect(grapple.launch([sharkNow.x - p0.x, sharkNow.y - p0.y, sharkNow.z - p0.z])).toBe(true)
      for (let i = 0; i < 40; i++) stepAll()
      expect(grapple.attached).toBe(false)
      if (grapple.mine) grapple.letGo('released')

      // Advance until the shark completes greeting nod + turnaround tail flick and invites tow.
      for (let i = 0; i < 50 * 12 && !sharks.inviteActive; i++) stepAll()
      expect(sharks.inviteActive).toBe(true)
      expect(sharks.interactionState().stage).toMatch(/turnaround|invite/)

      // Fire grapple straight at the inviting shark: must latch cleanly!
      const invPose = sharks.encounterPose(fi, mi, newPose())!
      const cp = craft.body.translation()
      expect(grapple.launch([invPose.x - cp.x, invPose.y - cp.y, invPose.z - cp.z])).toBe(true)
      for (let i = 0; i < 80 && !grapple.attached; i++) stepAll()
      expect(grapple.attached).toBe(true)
      expect(grapple.mine?.mover?.key).toBe(sharkKey(fi, mi))
      expect(sharks.interactionState().towing).toBe(true)

      // Ride the exhilarating tow acceleration and first arched breaching leap (~11 s).
      let maxSharkSpeed = 0
      let maxCraftY = -Infinity
      let maxCraftSpeed = 0
      let sawBreach = false
      for (let i = 0; i < 50 * 11; i++) {
        stepAll()
        const snap = sharks.interactionState()
        maxSharkSpeed = Math.max(maxSharkSpeed, snap.speed)
        if (snap.breaching) sawBreach = true
        const p = craft.body.translation(), v = craft.body.linvel(), q = craft.body.rotation()
        expect([p.x, p.y, p.z, v.x, v.y, v.z, q.x, q.y, q.z, q.w].every(Number.isFinite)).toBe(true)
        maxCraftY = Math.max(maxCraftY, p.y)
        maxCraftSpeed = Math.max(maxCraftSpeed, Math.hypot(v.x, v.y, v.z))
      }

      // Fast exhilarating tow (> 14 m/s, never zipping > 30 m/s), breached at least once, and physically launched the hovercraft airborne!
      expect(maxSharkSpeed).toBeGreaterThan(14)
      expect(maxSharkSpeed).toBeLessThan(30)
      expect(sawBreach).toBe(true)
      expect(maxCraftY - plan.sea).toBeGreaterThan(2.5)
      expect(maxCraftSpeed).toBeGreaterThan(12)
      expect(maxCraftSpeed).toBeLessThan(150)

      // Releasing transitions smoothly through return (swimming <= 18 m/s, never zipping) back to idle.
      grapple.letGo('released')
      expect(sharks.interactionState().stage).toBe('return')
      let maxReturnSpeed = 0
      for (let i = 0; i < 50 * 28 && sharks.interactionState().stage !== 'idle'; i++) {
        stepAll()
        maxReturnSpeed = Math.max(maxReturnSpeed, sharks.interactionState().speed)
      }
      expect(maxReturnSpeed).toBeLessThan(18)
      expect(sharks.interactionState().stage).toBe('idle')
    } finally {
      grapple.dispose()
      sharks.dispose()
      h.world.free()
    }
  })
})
