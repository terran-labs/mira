/**
 * The Energy Grapple's bumper winch (issue 452; src/weapons/nose.ts, Vehicle.noseLocal). Bugs
 * these catch: the cord leaving the driver's seat instead of the nose; a nose that is not the
 * front of the vehicle; the pull whipping a light craft round its own middle; the Zorb wobbling
 * on its cord; the room refusing a hook or a tie because the nose is ahead of the vehicle's
 * centre; and other gear moving from the cockpit with it.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Jet } from '../../src/vehicles/Jet'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Tank } from '../../src/vehicles/Tank'
import { Vehicle } from '../../src/vehicles/Vehicle'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Rey } from '../../src/vehicles/rey/Rey'
import { cordPull, type CordTuning } from '../../src/weapons/bungee/rope'
import { HITCH_FALLBACK, NOSE_FALLBACK, NOSE_LEVER, noseWorld, pointVelocity, pullPoint, towHitchWorld } from '../../src/weapons/nose'

const root = resolve(import.meta.dirname, '../..')
/** A vehicle's nose or rear tow hitch in its own frame, read off the class without building the vehicle. */
const noseOf = (kind: { prototype: { noseLocal(out: THREE.Vector3): THREE.Vector3 } }, self: object = {}) => kind.prototype.noseLocal.call(self, new THREE.Vector3())
const hitchOf = (kind: { prototype: { towHitchLocal(out: THREE.Vector3): THREE.Vector3 } }, self: object = {}) => kind.prototype.towHitchLocal.call(self, new THREE.Vector3())

describe('the nose tip', () => {
  it('is the front of each vehicle, on its centre line', () => {
    expect(noseOf(MiraBuggy).toArray()).toEqual([0, 0.28, -1.96])
    expect(noseOf(Hovercraft).toArray()).toEqual([0, 0.10, -2.04])
    expect(noseOf(Tank).toArray()).toEqual([0, 0.355, -3.79])
    expect(noseOf(Cyber, { config: CYBER_CONFIG.standard }).toArray()).toEqual([0, 0.14, -2.80])
    expect(noseOf(Cyber, { config: CYBER_CONFIG.leviathan }).toArray()).toEqual([0, 0.14, -3.02])
    expect(noseOf(Omega).toArray()).toEqual([0, -0.26, -2.48])
    // Rey is a humanoid Space Gecko: chest grapple tip sits ahead of Rey's -0.20 m front face (#663).
    const reyNose = noseOf(Rey)
    expect(reyNose.toArray()).toEqual([0, 0.34, -0.42])
    expect(reyNose.x).toBe(0)
    expect(reyNose.z).toBeLessThan(-0.2)
    // The Jet's nose scales with its airframe: about (0, -0.017, -3.02) at a 6 m jet.
    const jet = noseOf(Jet, { size: 0.863 })
    expect(jet.x).toBe(0)
    expect(jet.y).toBeCloseTo(-0.0173, 3)
    expect(jet.z).toBeCloseTo(-3.02, 2)
    expect(noseOf(Jet, { size: 2 }).z).toBeCloseTo(-7, 9)
    // Before its size is set a Jet still answers, finite.
    for (const v of noseOf(Jet, {}).toArray()) expect(Number.isFinite(v)).toBe(true)
    expect(noseOf(Vehicle as never).toArray()).toEqual([...NOSE_FALLBACK])
    // Forward of the driver in every one (the body frame's forward is -Z), and never off to a side.
    for (const nose of [
      noseOf(MiraBuggy), noseOf(Hovercraft), noseOf(Tank), jet,
      noseOf(Cyber, { config: CYBER_CONFIG.standard }), noseOf(Cyber, { config: CYBER_CONFIG.leviathan }),
      noseOf(Omega), noseOf(Vehicle as never),
    ]) { expect(nose.z).toBeLessThan(-1.8); expect(nose.x).toBe(0) }
  })

  it('defines a rear tow-hitch receiver behind the centre on every vehicle (#475)', () => {
    expect(hitchOf(MiraBuggy).toArray()).toEqual([0, 0.30, 1.96])
    expect(hitchOf(Hovercraft).toArray()).toEqual([0, 0.25, 2.05])
    expect(hitchOf(Tank).toArray()).toEqual([0, 0.355, 3.79])
    expect(hitchOf(Cyber, { config: CYBER_CONFIG.standard }).toArray()).toEqual([0, -0.025, 2.75])
    expect(hitchOf(Cyber, { config: CYBER_CONFIG.leviathan }).toArray()).toEqual([0, -0.05, 3.88])
    expect(hitchOf(Omega, { craft: { rear: 2.5 } }).toArray()).toEqual([0, -0.34, 2.54])
    expect(hitchOf(Omega, { craft: { rear: 3.8 } }).toArray()).toEqual([0, -0.34, 3.84])
    const reyHitch = hitchOf(Rey)
    expect(reyHitch.toArray()).toEqual([0, 0.25, 0.42])
    expect(reyHitch.x).toBe(0)
    expect(reyHitch.z).toBeGreaterThan(0.2)
    const jetHitch = hitchOf(Jet, { size: 0.863 })
    expect(jetHitch.x).toBe(0)
    expect(jetHitch.z).toBeCloseTo(3.1 * 0.863, 3)
    expect(hitchOf(Vehicle as never).toArray()).toEqual([...HITCH_FALLBACK])
    for (const h of [
      hitchOf(MiraBuggy), hitchOf(Hovercraft), hitchOf(Tank), jetHitch,
      hitchOf(Cyber, { config: CYBER_CONFIG.standard }), hitchOf(Cyber, { config: CYBER_CONFIG.leviathan }),
      hitchOf(Omega, { craft: { rear: 2.5 } }), hitchOf(Omega, { craft: { rear: 3.8 } }),
      hitchOf(Vehicle as never),
    ]) { expect(h.z).toBeGreaterThan(1.8); expect(h.x).toBe(0) }

    const body = (t: [number, number, number], q: THREE.Quaternion) => ({ translation: () => ({ x: t[0], y: t[1], z: t[2] }), rotation: () => ({ x: q.x, y: q.y, z: q.z, w: q.w }) })
    const turned = towHitchWorld({ body: body([10, 2, -5], new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)), towHitchLocal: out => out.set(0, -0.08, 2.87) }, new THREE.Vector3())
    expect(turned.x).toBeCloseTo(10 + 2.87, 9)
    expect(turned.y).toBeCloseTo(1.92, 9)
    expect(turned.z).toBeCloseTo(-5, 9)
    expect(towHitchWorld({ body: body([0, 0, 0], new THREE.Quaternion()) }, new THREE.Vector3()).toArray()).toEqual([...HITCH_FALLBACK])
  })

  it('is carried into the world by the body\'s own pose', () => {
    const body = (t: [number, number, number], q: THREE.Quaternion) => ({ translation: () => ({ x: t[0], y: t[1], z: t[2] }), rotation: () => ({ x: q.x, y: q.y, z: q.z, w: q.w }) })
    const local = (out: THREE.Vector3) => out.set(0, 0.28, -1.96)
    // Facing -Z at the origin: the nose is where the frame says.
    expect(noseWorld({ body: body([0, 0, 0], new THREE.Quaternion()), noseLocal: local }, new THREE.Vector3()).toArray()).toEqual([0, 0.28, -1.96])
    // Turned a quarter left about the vertical and moved: the nose swings round with it.
    const turned = noseWorld({ body: body([10, 2, -5], new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)), noseLocal: local }, new THREE.Vector3())
    expect(turned.x).toBeCloseTo(10 - 1.96, 9)
    expect(turned.y).toBeCloseTo(2.28, 9)
    expect(turned.z).toBeCloseTo(-5, 9)
    // The same as three's own rotation, at any pose.
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -1.1, 0.25))
    const want = new THREE.Vector3(0, 0.28, -1.96).applyQuaternion(q).add(new THREE.Vector3(3, 4, 5))
    const got = noseWorld({ body: body([3, 4, 5], q), noseLocal: local }, new THREE.Vector3())
    expect(got.distanceTo(want)).toBeLessThan(1e-9)
    // A body with no nose of its own gets the fallback.
    expect(noseWorld({ body: body([0, 0, 0], new THREE.Quaternion()) }, new THREE.Vector3()).toArray()).toEqual([...NOSE_FALLBACK])
  })
})

describe('where the grapple leaves from and is tied', () => {
  const bungee = readFileSync(resolve(root, 'src/weapons/bungee/Bungee.ts'), 'utf8')
  it('fires, aims its reticle, measures and draws from the nose for static/flora and auto-attaches to the rear tow hitch for vehicles (#475)', () => {
    // Launch and the reticle hand the aim the nose as its origin.
    expect(bungee.match(/aimFrom\([^\n]*noseWorld\(me, this\.noseAim\)\)/g)?.length).toBe(2)
    // The owner's end of the cord in the simulation goes through ownerEnd (never bodyCom directly).
    expect(bungee).not.toMatch(/this\.span\(c, bodyCom\(/)
    expect(bungee.match(/this\.ownerEnd\(/g)?.length).toBeGreaterThanOrEqual(5)
    // Vehicle tows auto-attach to the rear tow-hitch receiver (towHitchWorld / drawnTowHitch); static/flora stay on the front nose.
    expect(bungee).toMatch(/return toVehicle \? towHitchWorld\(vehicle, out\) : noseWorld\(vehicle, out\)/)
    expect(bungee.match(/this\.hitchOwner\(owner, this\.drawA, (c|l)\.to !== null/g)?.length).toBeGreaterThanOrEqual(2)

  })
  it('leaves the cockpit to the gear that fires from it', () => {
    // The cockpit muzzle is untouched, and the bot's other gear still aims from it.
    const cockpit = readFileSync(resolve(root, 'src/weapons/cockpit.ts'), 'utf8')
    expect(cockpit).not.toMatch(/from '\.\/nose'/)
    expect(cockpit).not.toMatch(/noseWorld|noseLocal/)
    const gear = readFileSync(resolve(root, 'src/weapons/BotGear.ts'), 'utf8')
    expect(gear).toMatch(/bungee \? noseWorld\(this\.vehicle, this\.aimFromScratch\) : muzzleWorld\(/)
    // Only the grapple passes aimFrom an origin of its own.
    const aim = readFileSync(resolve(root, 'src/weapons/aim.ts'), 'utf8')
    expect(aim).toMatch(/const o = origin \? origin\.clone\(\) : muzzleWorld\(/)
  })
  it('is within what the room allows of a hook and a tie', () => {
    const room = readFileSync(resolve(root, 'server/room.ts'), 'utf8')
    // A hook must leave within 8 m of the sender, an anchor within the cord's reach plus 10 m: both from the
    // sender's centre. The farthest nose from a centre is the Tank's, and a 12 m Jet's.
    const hook = Number(room.match(/this\.dist\(cord\.o, st\.p\) > (\d+) \+ leewaySpeed/)?.[1])
    const slack = Number(room.match(/bungeeSnap\.def\) \+ (\d+)\n/)?.[1])
    const farthest = Math.max(noseOf(Tank).length(), noseOf(Jet, { size: 1.8 }).length(), noseOf(MiraBuggy).length(), noseOf(Hovercraft).length())
    expect(hook).toBeGreaterThan(farthest + 1)
    expect(slack).toBeGreaterThan(farthest + 1)
  })
})

describe('the winch\'s pull', () => {
  it('acts part of the way out to the nose, and its damping sees the nose\'s own speed', () => {
    const com = { x: 0, y: 0, z: 0 }, nose = { x: 0, y: 0.2, z: -2 }
    expect(pullPoint(com, nose, 0, { x: 9, y: 9, z: 9 })).toEqual(com)
    expect(pullPoint(com, nose, 1, { x: 9, y: 9, z: 9 })).toEqual(nose)
    const at = pullPoint(com, nose, NOSE_LEVER, { x: 0, y: 0, z: 0 })
    expect(at.z).toBeCloseTo(-2 * NOSE_LEVER, 12)
    expect(NOSE_LEVER).toBeGreaterThan(0.2)
    expect(NOSE_LEVER).toBeLessThan(0.6)
    for (const wild of [NaN, Infinity, -3, 7]) { const p = pullPoint(com, nose, wild, { x: 0, y: 0, z: 0 }); expect(p.z).toBeLessThanOrEqual(0); expect(p.z).toBeGreaterThanOrEqual(-2) }
    // A body spinning about the vertical with its centre still: the nose is moving sideways, the centre is not.
    const v = pointVelocity({ x: 0, y: 0, z: 0 }, { x: 0, y: 2, z: 0 }, com, nose, { x: 0, y: 0, z: 0 })
    expect(v.x).toBeCloseTo(-4, 12)
    expect(v.z).toBeCloseTo(0, 12)
    // No spin: the centre's own velocity.
    expect(pointVelocity({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: 0 }, com, nose, { x: 0, y: 0, z: 0 })).toEqual({ x: 1, y: 2, z: 3 })
  })

  /**
   * A vehicle on flat ground, tied to a post off to its side, winched in: its place, heading and
   * spin over ten seconds, with the pull acting `lever` of the way to the nose and the cord's
   * damping seeing either the nose's velocity or only the centre's. Flat-ground yaw only: enough
   * to show the whip.
   */
  function winch(mass: number, length: number, lever: number, dampAtNose: boolean) {
    const tuning: CordTuning = { omega: 3, zeta: 1, maxAccel: 30 }
    const dt = 1 / 60, nose = length / 2, inertia = mass * length * length / 12
    let x = 0, z = 0, heading = 0, vx = 0, vz = 0, spin = 0, fastest = 0, flips = 0, lastSign = 0
    const post = { x: 14, z: -3 }
    for (let t = 0; t < 10; t += dt) {
      // Heading 0 faces -Z; the nose is `nose` metres ahead.
      const fx = -Math.sin(heading), fz = -Math.cos(heading)
      const nx = x + fx * nose, nz = z + fz * nose
      const ex = dampAtNose ? nx : x, ez = dampAtNose ? nz : z
      const dx = post.x - nx, dz = post.z - nz, len = Math.hypot(dx, dz) || 1, ux = dx / len, uz = dz / len
      // The end's velocity: the centre's, plus the spin's share at the nose.
      const evx = vx + (dampAtNose ? spin * (nz - z) : 0), evz = vz - (dampAtNose ? spin * (nx - x) : 0)
      void ex; void ez
      const rate = -(ux * evx + uz * evz)
      const f = cordPull(len, 4, rate, mass, tuning)
      const px = x + fx * nose * lever, pz = z + fz * nose * lever
      vx += ux * f / mass * dt; vz += uz * f / mass * dt
      // Torque about the vertical from a force at (px, pz): r cross F.
      spin += ((pz - z) * ux * f - (px - x) * uz * f) / inertia * dt
      // The ground: tyres or a skirt resist sliding and turning a little.
      vx *= 1 - 1.2 * dt; vz *= 1 - 1.2 * dt; spin *= 1 - 1.5 * dt
      x += vx * dt; z += vz * dt; heading += spin * dt
      fastest = Math.max(fastest, Math.abs(spin))
      const sign = Math.sign(spin)
      if (sign !== 0 && lastSign !== 0 && sign !== lastSign && Math.abs(spin) > 0.3) flips++
      if (sign !== 0) lastSign = sign
      for (const v of [x, z, heading, vx, vz, spin]) if (!Number.isFinite(v)) throw new Error(`non-finite at ${t.toFixed(2)} s`)
    }
    return { fastest, flips, spin: Math.abs(spin), reached: Math.hypot(post.x - x, post.z - z) }
  }

  it('turns the vehicle to its load without whipping it, light craft included', () => {
    // A 12 kg hovercraft, a 200 kg jet, a one tonne buggy and a heavy tank.
    for (const [name, mass, length] of [['hovercraft', 12, 4], ['jet', 200, 6], ['buggy', 1000, 3.9], ['tank', 4000, 7.5]] as const) {
      const ours = winch(mass, length, NOSE_LEVER, true)
      console.log(`${name}: fastest spin ${ours.fastest.toFixed(2)} rad/s, reversals ${ours.flips}, spin at 10 s ${ours.spin.toFixed(3)} rad/s, ${ours.reached.toFixed(1)} m from the post`)
      // It was winched in toward the post, and has stopped turning by the end.
      expect(ours.reached, name).toBeLessThan(9)
      expect(ours.spin, name).toBeLessThan(0.2)
      // No whip: under one full turn a second at its fastest, and it does not swing back and forth.
      expect(ours.fastest, name).toBeLessThan(6.3)
      expect(ours.flips, name).toBeLessThanOrEqual(2)
      // Tied at the very nose with the damping blind to the spin, the same craft spins harder.
      const whipped = winch(mass, length, 1, false)
      expect(ours.fastest, name).toBeLessThanOrEqual(whipped.fastest + 1e-9)
    }
  })

  it('attaches to the outer Zorb sphere shell with maglev leveling (#515)', () => {
    const bungee = readFileSync(resolve(root, 'src/weapons/bungee/Bungee.ts'), 'utf8')
    // In the ball the owner's end projects onto the outer Zorb shell facing the anchor (falling back to COM),
    // skips nose pointVelocity, and applies the pull at the outer shell point with maglev leveling.
    expect(bungee).toMatch(/zorbShellPoint\(out, toward, vehicle\.zorb\.radius, out\)/)
    expect(bungee).toMatch(/if \(!shell && !jetTow\) pointVelocity\(/)
    expect(bungee).toMatch(/if \(owner\.zorbed\) owner\.body\.applyImpulseAtPoint\(this\.impulseScratch, e\.a, true\)/)
    // With no arm the winch turns nothing.
    const still = winch(200, 6, 0, false)
    expect(still.fastest).toBe(0)
  })
})
