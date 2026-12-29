/**
 * The hovercraft's repulsor pads (Hovercraft.ts): what must stay true however they are tuned.
 * Handling (pitch, rocking, climbing, the cliff) is measured in tools/handling-report.ts.
 *
 * Bugs caught: a craft that sinks through the ground or a liquid; non-finite poses; brakes that
 * drive it backward; and a height hold or lift from anywhere but the pads (the owner, issue 98:
 * "not by magically floating its center point a fixed distance above whatever terrain").
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { initPhysics, RAPIER, GROUP_ALL, GROUP_TERRAIN, groups } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { hoverStrafeThrust } from '../../shared/previewParams'
import { Hovercraft, hoverBrakeTurnBoost, hoverPadRange, hoverReverseSpeed, hoverTopSpeedParam, hoverTurnRate } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'
import { buildArchitectureShape } from '../../src/world/terrain/architectureShapes'
import { monumentColliderDesc } from '../../src/world/terrain/MonumentSystem'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const upOf = (v: Hovercraft) => new T.Vector3(0, 1, 0).applyQuaternion(new T.Quaternion().copy(v.body.rotation())).y
const pitchDeg = (v: Hovercraft) => Math.asin(T.MathUtils.clamp(new T.Vector3(0, 0, -1).applyQuaternion(new T.Quaternion().copy(v.body.rotation())).y, -1, 1)) * T.MathUtils.RAD2DEG
const rollDeg = (v: Hovercraft) => Math.asin(T.MathUtils.clamp(new T.Vector3(1, 0, 0).applyQuaternion(new T.Quaternion().copy(v.body.rotation())).y, -1, 1)) * T.MathUtils.RAD2DEG
const finite = (v: Hovercraft) => { const p = v.body.translation(), w = v.body.angvel(); return [p.x, p.y, p.z, w.x, w.y, w.z].every(Number.isFinite) }

describe('hovercraft lateral thrust', () => {
  it.each([
    ['left from rest', ['KeyQ'], -1, 0, 'hull'],
    ['right from rest', ['KeyE'], 1, 0, 'hull'],
    ['forward-left', ['KeyW', 'KeyQ'], -1, 1, 'hull'],
    ['reverse-right', ['KeyS', 'KeyE'], 1, -1, 'hull'],
    ['opposed keys', ['KeyQ', 'KeyE'], 0, 0, 'hull'],
    ['left with active mouse look', ['KeyQ'], 0, -1, 'view'],
    ['right with active mouse look', ['KeyE'], 0, 1, 'view'],
    ['forward-left with active mouse look', ['KeyW', 'KeyQ'], -1, 1, 'angled'],
    ['reverse-right with active mouse look', ['KeyS', 'KeyE'], 1, -1, 'angled'],
    ['yawed view without mouse activity', ['KeyE'], 1, 0, 'inactive'],
    ['vertical mouse view', ['KeyE'], 1, 0, 'vertical'],
  ] as const)('%s keeps a separate, hold-to-move lateral axis', (_, keys, side, drive, view) => {
    const h = harness()
    const target = new EventTarget()
    const input = new Input(target as Window)
    const camera = new T.PerspectiveCamera()
    camera.rotation.set(view === 'vertical' ? Math.PI / 2 : 0, view === 'angled' ? Math.PI / 6 : Math.PI / 2, 0, 'YXZ')
    camera.userData.mouseLookActive = view === 'view' || view === 'angled' || view === 'vertical'
    Object.assign(h.game, { input, camera })
    const vehicle = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0))
    const step = (frames: number) => {
      for (let i = 0; i < frames; i++) { input.poll(); h.step(vehicle) }
    }
    const key = (code: string, pressed: boolean) => target.dispatchEvent(Object.assign(new Event(pressed ? 'keydown' : 'keyup'), { code }))
    try {
      hoverStrafeThrust.value = hoverStrafeThrust.def.default
      input.hoverStrafeEnabled = true
      step(60)
      for (const code of keys) key(code, true)
      step(60)
      const velocity = vehicle.body.linvel()
      if (side) expect(velocity.x * side).toBeGreaterThan(0)
      else expect(velocity.x).toBeCloseTo(0)
      if (drive) expect(-velocity.z * drive).toBeGreaterThan(0)
      else expect(velocity.z).toBeCloseTo(0)
      for (const code of keys) key(code, false)
      step(60)
      if (keys.length === 1) {
        const released = vehicle.body.linvel()
        expect(Math.hypot(released.x, released.z)).toBeLessThan(Math.hypot(velocity.x, velocity.z))
      }
      expect(input.hoverStrafeAxis).toBe(0)
      expect(vehicle.throttleLatchState).toBeNull()
    } finally { vehicle.dispose(); h.world.free() }
  })

  it('damps fore/aft drift only during mouse strafe', () => {
    const drive = (mouseLookActive: boolean) => {
      const h = harness()
      const target = new EventTarget()
      const input = new Input(target as Window)
      const camera = new T.PerspectiveCamera()
      camera.userData.mouseLookActive = mouseLookActive
      Object.assign(h.game, { input, camera })
      const vehicle = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0))
      try {
        hoverStrafeThrust.value = hoverStrafeThrust.def.default
        input.hoverStrafeEnabled = true
        h.step(vehicle, 60)
        vehicle.body.setLinvel({ x: 0, y: 0, z: -4 }, true)
        target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyE' }))
        input.poll()
        h.step(vehicle, 50)
        const { x, z } = vehicle.body.linvel()
        expect(x).toBeGreaterThan(0)
        return Math.abs(z)
      } finally { vehicle.dispose(); h.world.free() }
    }
    expect(drive(true)).toBeLessThan(drive(false))
  })
})

describe('hovercraft repulsor pads', () => {
  it.each([['launch-ramp',70],['spine-ramp',40],['split-kickers',100]] as const)('clears a generated %s at %i m/s', (kind,speed) => {
    const h=harness()
    const site={kind,seed:1,scale:1,look:0,radius:20,x:0,y:0,z:0,dirX:0,dirZ:1}
    const shape=buildArchitectureShape(site)
    for(const spec of [...shape.colliders,...shape.fitted]){
      h.world.createCollider(monumentColliderDesc(spec,site,0).desc)
    }
    const x=kind==='split-kickers'?-5.8:0
    const exit=kind==='split-kickers'?3:22
    const v=new Hovercraft(h.game,h.terrain,new T.Vector3(x,2,-29),Math.PI)
    v.isLocal=false
    h.step(v,150)
    v.body.setLinvel({x:0,y:0,z:speed},true)
    v.input.y=1
    let touched=false
    for(let i=0;i<100 && v.body.translation().z<exit;i++){
      h.step(v)
      const hull=v.body.collider(0)
      h.world.contactPairsWith(hull,c=>h.world.contactPair(hull,c,manifold=>{
        if(manifold.numSolverContacts()>0)touched=true
      }))
    }
    expect(touched).toBe(false)
    expect(v.body.translation().z).toBeGreaterThanOrEqual(exit)
    expect(v.body.linvel().y).toBeGreaterThan(0)
    v.dispose(); h.world.free()
  })

  it('rides an elevated ramp on its pads and leaves the lip airborne', () => {
    const h = harness()
    const angle = .12, half = 18
    const rotation = new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),angle)
    const center = new T.Vector3(0,-.25,-half).applyQuaternion(rotation)
    const ramp = h.world.createCollider(RAPIER.ColliderDesc.cuboid(5,.25,half)
      .setTranslation(center.x,center.y,center.z).setRotation(rotation)
      .setCollisionGroups(groups(GROUP_TERRAIN,GROUP_ALL)))
    const v = new Hovercraft(h.game,h.terrain,new T.Vector3(0,2,8))
    v.isLocal = false
    h.step(v,150)
    v.body.setLinvel({x:0,y:0,z:-45},true)
    v.input.y = 1
    let lifted = false, touched = false, launched = false
    for(let i=0;i<100;i++){
      h.step(v)
      h.world.contactPair(v.body.collider(0),ramp,manifold => {
        if(manifold.numSolverContacts()>0) touched=true
      })
      const p=v.body.translation()
      if(-p.z>half && -p.z<1.8*half && v.padForces[0]>0 && pitchDeg(v)>0) lifted=true
      if(-p.z>2*half+3){
        launched=v.wheelsGrounded===0 && p.y>2*half*Math.sin(angle) && v.body.linvel().y>0
        break
      }
    }
    expect(lifted).toBe(true)
    expect(touched).toBe(false)
    expect(launched).toBe(true)
    expect(-v.body.linvel().z).toBeGreaterThan(45*Math.cos(angle)*.9)
    v.dispose(); h.world.free()
  })

  it.each(['ground','water','air'])('tracks the configured turn rates and brakes straight over %s', surface => {
    // Cliff stunts use roll control in free fall. This scenario exercises ordinary yaw.
    if (surface === 'air') params.set('hover.stunts', 0)
    const h=harness()
    if(surface==='water')h.terrain.liquidHeightAt=()=>4
    const height=surface==='air'?1000:surface==='water'?6:2
    const v=new Hovercraft(h.game,h.terrain,new T.Vector3(0,height,0))
    v.isLocal=false
    h.step(v,150)
    const yawRate=()=>new T.Vector3(0,1,0).applyQuaternion(new T.Quaternion().copy(v.body.rotation())).dot(v.body.angvel())
    v.body.setLinvel({x:0,y:0,z:-10},true)
    v.input.brakes=true
    h.step(v,50)
    expect(yawRate()).toBeCloseTo(0,3)
    v.input.x=1
    for(const brakes of [false,true]){
      v.input.brakes=brakes
      h.step(v,150)
      const target=hoverTurnRate.value*T.MathUtils.DEG2RAD*(brakes?hoverBrakeTurnBoost.value:1)
      expect(-yawRate()).toBeCloseTo(target,1)
    }
    v.dispose(); h.world.free()
  })
  it('rests upright on all four pads with its hull clear of the ground', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0)); v.isLocal = false
    h.step(v, 300)
    expect(v.padForces.every(f => f > 0)).toBe(true)
    expect(upOf(v)).toBeGreaterThan(.99)
    const s = v.body.linvel(); expect(Math.hypot(s.x, s.y, s.z)).toBeLessThan(.1)
    // The hull's floor is above the ground: the pads carry it, not the collider.
    expect(v.body.translation().y).toBeGreaterThan(.5)
    v.dispose(); h.world.free()
  })

  it('has nothing holding it up out of the pads\' range: it falls freely', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 100, 0)); v.isLocal = false
    h.step(v, 50)
    expect(v.padForces.every(f => f === 0)).toBe(true)
    // One second of free fall, less a little air drag.
    expect(v.body.linvel().y).toBeLessThan(-9)
    v.dispose(); h.world.free()
  })

  it('pushes harder at the pads nearer the ground', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0)); v.isLocal = false
    // Ground rising toward the nose (forward is -Z).
    h.terrain.heightAt = (_x, z) => -z * .15
    v.body.setRotation(new T.Quaternion(), true)
    h.step(v)
    const [frontRight, frontLeft, rearRight, rearLeft] = v.padForces
    expect(frontRight).toBeGreaterThan(rearRight); expect(frontLeft).toBeGreaterThan(rearLeft)
    v.dispose(); h.world.free()
  })

  it('brakes never drive it backward', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0)); v.isLocal = false
    h.step(v, 100); v.input.brakes = true; h.step(v, 150)
    const s = v.body.linvel(); expect(Math.hypot(s.x, s.z)).toBeLessThan(.5)
    v.dispose(); h.world.free()
  })

  it.each(['water', 'lava'] as const)('keeps the pads on %s under a cave roof', kind => {
    const h = harness(9.81, false)
    h.terrain.heightAt = () => 40
    h.terrain.supportBelow = () => -10
    h.terrain.liquidKindAt = () => kind
    h.terrain.liquidHeightAt = () => 0
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0))
    v.isLocal = false
    v.input.y = 1
    try {
      h.step(v, 150)
      const p = v.body.translation()
      expect(p.z).toBeLessThan(0)
      expect(p.y).toBeGreaterThan(0)
      expect(p.y).toBeLessThan(hoverPadRange.value)
      expect(v.wheelsGrounded).toBeGreaterThan(0)
    } finally {
      v.dispose()
      h.world.free()
    }
  })

  it('rides over deep liquid on its pads, its hull clear of the surface', () => {
    params.set('hover.stunts', 1)
    const h = harness(9.81, false); h.terrain.heightAt = () => -30; h.terrain.liquidHeightAt = () => 5
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 7, 0)); v.isLocal = false
    for (let i = 0; i < 500; i++) { h.step(v); expect(v.body.translation().y).toBeGreaterThan(5) }
    expect(finite(v)).toBe(true); expect(upOf(v)).toBeGreaterThan(.99)
    v.dispose(); h.world.free()
  })

  it('at its top speed over rolling ground it stays upright and on its pads', () => {
    // The owner, issue 98: it must hold together at its top speed, not porpoise or launch on bumps.
    params.set('hover.stunts', 1)
    const h = harness(9.81, false)
    h.terrain.heightAt = (x, z) => .6 + .35 * Math.sin(x / 1.7) * Math.sin(z / 2.3) + .25 * Math.sin(z / 1.9 + x / 3.1)
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 4, 0)); v.isLocal = false
    h.step(v, 100); v.input.y = 1
    v.body.setLinvel({ x: 0, y: 0, z: -hoverTopSpeedParam.value }, true)
    for (let i = 0; i < 500; i++) {
      h.step(v)
      const p = v.body.translation()
      expect(upOf(v)).toBeGreaterThan(.7)
      expect(p.y - h.terrain.heightAt(p.x, p.z)).toBeLessThan(hoverPadRange.value)
    }
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })

  it('driven off a 30 m cliff, stays finite and never goes under the ground', () => {
    const h = harness(), edge = -40, drop = 30
    h.terrain.heightAt = (_x, z) => (z > edge ? drop : 0)
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(200, drop / 2, 200).setTranslation(0, drop / 2, edge + 200).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))); h.world.step()
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, drop + 3, edge + 60)); v.isLocal = false
    v.input.y = 1
    for (let i = 0; i < 1000; i++) {
      if (v.body.translation().z < edge) v.input.y = 0
      h.step(v)
      const p = v.body.translation()
      expect(p.y).toBeGreaterThan(h.terrain.heightAt(p.x, p.z) - .3)
    }
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })

  it('surfacing from deep water climbs cleanly without launching metres into the air', () => {
    params.set('hover.stunts', 1)
    // The pads' own climb. With sub mode on, a craft this deep turns into the sub instead (#716,
    // tests/vehicles2/hover-sub-grace-716.test.ts).
    params.set('hover.subMode', 0)
    const h = harness(9.81, false)
    h.terrain.heightAt = () => -20; h.terrain.liquidHeightAt = () => 5; h.terrain.liquidKindAt = () => 'water'
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, -7, 0)); v.isLocal = false
    let maxY = -Infinity
    for (let i = 0; i < 600; i++) {
      h.step(v)
      maxY = Math.max(maxY, v.body.translation().y)
    }
    expect(finite(v)).toBe(true)
    expect(upOf(v)).toBeGreaterThan(.95)
    expect(v.body.translation().y).toBeGreaterThan(5)
    expect(maxY).toBeLessThan(5 + hoverPadRange.value + 1.5)
    v.dispose(); h.world.free()
  })

  it('precision reverse tilts nose up and reaches smooth controlled reverse speed', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0)); v.isLocal = false
    h.step(v, 180)
    v.input.y = -1; v.input.brakes = false
    let maxPitch = -Infinity, maxBack = 0
    for (let i = 0; i < 300; i++) {
      h.step(v)
      maxPitch = Math.max(maxPitch, pitchDeg(v))
      maxBack = Math.max(maxBack, v.body.linvel().z)
    }
    const backSpeed = v.body.linvel().z
    expect(maxPitch).toBeGreaterThan(8)
    expect(backSpeed).toBeGreaterThanOrEqual(6)
    expect(backSpeed).toBeLessThanOrEqual(15)
    expect(maxBack).toBeLessThan(hoverReverseSpeed.value + 2)
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })

  it('high-speed drive over bumpy crest terrain avoids forward cartwheeling while keeping pitch and roll motion', () => {
    params.set('hover.stunts', 1)
    const h = harness(9.81, false)
    h.terrain.heightAt = (x, z) => 1.8 * Math.exp(-(((z + 50) / 8) ** 2)) + .45 * Math.sin(z / 3.1) + .35 * Math.sin((x + .9) / 2.1) * Math.cos(z / 2.7)
    h.terrain.normalAt = (x, z, out) => {
      const e = .25, c = h.terrain.heightAt(x, z)
      return out.set(c - h.terrain.heightAt(x + e, z), e, c - h.terrain.heightAt(x, z + e)).normalize()
    }
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 4, 0)); v.isLocal = false
    h.step(v, 120)
    v.input.y = 1
    v.body.setLinvel({ x: 0, y: 0, z: -hoverTopSpeedParam.value * .85 }, true)
    let minUp = 1, minPitch = Infinity, maxPitch = -Infinity, minRoll = Infinity, maxRoll = -Infinity
    for (let i = 0; i < 400; i++) {
      h.step(v)
      minUp = Math.min(minUp, upOf(v))
      const p = pitchDeg(v), r = rollDeg(v)
      minPitch = Math.min(minPitch, p); maxPitch = Math.max(maxPitch, p)
      minRoll = Math.min(minRoll, r); maxRoll = Math.max(maxRoll, r)
    }
    expect(minUp).toBeGreaterThan(.35)
    expect(maxPitch - minPitch).toBeGreaterThan(2)
    expect(maxRoll - minRoll).toBeGreaterThan(.5)
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })

  it('mid-air steering turns yaw cleanly', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 80, 0)); v.isLocal = false
    v.input.x = 1
    h.step(v, 60)
    expect(v.padForces.every(f => f === 0)).toBe(true)
    expect(v.body.angvel().y).toBeLessThan(-.5)
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })

  it.each([0, 18])('held pitch flips off a cliff and recovers before touching a %i degree slope', degrees => {
    params.set('hover.stunts', 1)
    const h = harness(9.81, false), edge = 0, drop = 42, angle = degrees * T.MathUtils.DEG2RAD, slope = Math.tan(angle)
    h.terrain.heightAt = (x, z) => (z > edge ? drop : x * slope)
    h.terrain.normalAt = (x, z, out) => {
      const e = .25, c = h.terrain.heightAt(x, z)
      return out.set(c - h.terrain.heightAt(x + e, z), e, c - h.terrain.heightAt(x, z + e)).normalize()
    }
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(200, drop / 2, 200).setTranslation(0, drop / 2, edge + 200).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(300, 1, 300)
      .setTranslation(Math.sin(angle), -Math.cos(angle), edge - 250)
      .setRotation(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), angle))
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.step()
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, drop + 2.5, edge + 25)); v.isLocal = false
    h.step(v, 80)
    v.input.y = 1
    for (let i = 0; i < 300 && v.body.translation().z > edge; i++) h.step(v)
    v.input.y = 1
    v.body.setLinvel({ x: 0, y: 0, z: -22 }, true)
    const slopeNormal = new T.Vector3(-Math.sin(angle), Math.cos(angle), 0)
    const upVec = new T.Vector3()
    let minUp = 1, touchdownAlign = 0, airPitch = 0
    const right = new T.Vector3(), rotation = new T.Quaternion()
    for (let i = 0; i < 400; i++) {
      h.step(v)
      upVec.set(0, 1, 0).applyQuaternion(new T.Quaternion().copy(v.body.rotation()))
      if (!v.wheelsGrounded && v.body.translation().y - h.terrain.heightAt(v.body.translation().x, v.body.translation().z) > 12) {
        right.set(1, 0, 0).applyQuaternion(rotation.copy(v.body.rotation()))
        airPitch += right.dot(v.body.angvel()) * h.world.timestep
      }
      minUp = Math.min(minUp, upVec.y)
      if (airPitch < -Math.PI && v.wheelsGrounded > 0 && touchdownAlign === 0) touchdownAlign = upVec.dot(slopeNormal)
      if (v.wheelsGrounded >= 3 && i > 180) break
    }
    upVec.set(0, 1, 0).applyQuaternion(new T.Quaternion().copy(v.body.rotation()))
    expect(airPitch).toBeLessThan(-Math.PI)
    expect(minUp).toBeLessThan(-.95)
    expect(touchdownAlign).toBeGreaterThan(.85)
    expect(upVec.dot(slopeNormal)).toBeGreaterThan(.85)
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })
})
