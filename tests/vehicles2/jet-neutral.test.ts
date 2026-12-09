import { beforeAll, describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { submergedThrusters } from '../../src/vehicles/thrusterOutlets'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Jet, jetHoverHold, jetNeutralThrottle } from '../../src/vehicles/Jet'
import { params } from '../../shared/params'
import { harness } from './harness'

beforeAll(initPhysics)
describe('human neutral flight throttle',()=>{
 const setup=(height=100)=>{
  const h=harness(),v=new Jet(h.game,h.terrain,new Vector3(0,height,0))
  v.isLocal=true;h.game.input.state.special=true
  const keys=new Set<string>();h.game.input.held=code=>keys.has(code)
  return {...h,v,keys,close(){v.dispose();h.world.free()}}
 }
 it('resolves half throttle into replicated input without changing raw intent',()=>{
  const h=setup()
  try{
   expect(jetNeutralThrottle.value).toBe(.5);h.step(h.v,30)
   expect(h.v.getState().input.z).toBe(.5);expect(h.game.input.state.z).toBe(0)
   expect(h.v.body.linvel().z).toBeLessThan(-1)
   // The plume eases to the throttle (jet.plumeEase): let it settle.
   for(let i=0;i<120;i++)h.v.update(1/60,1)
   const plume=h.v.object.getObjectByName('jet-plume')!.userData.plume
   expect(plume.x).toBeCloseTo(.65,2);expect(plume.y).toBeCloseTo(.9,2)
  }finally{h.close()}
 })
 it('keeps E and Q momentary and opposing keys neutral',()=>{
  const h=setup()
  try{
   h.keys.add('KeyE');h.step(h.v);expect(h.v.input.z).toBe(1)
   h.keys.clear();h.step(h.v);expect(h.v.input.z).toBe(.5)
   // Half a second on, so the next E is not a double tap (that latches full throttle).
   h.step(h.v,30)
   h.keys.add('KeyQ');h.step(h.v);expect(h.v.input.z).toBe(-1)
   h.keys.add('KeyE');h.step(h.v);expect(h.v.input.z).toBe(0)
   h.keys.clear();h.game.input.state.z=.25;h.step(h.v);expect(h.v.input.z).toBe(.25)
  }finally{h.close()}
 })
 it('does not propel a resting flight-mode spawn',()=>{
  const h=setup(1.3)
  try{h.step(h.v,180);expect(h.v.input.z).toBe(0);expect(Math.abs(h.v.body.translation().z)).toBeLessThan(.05)}finally{h.close()}
 })
 it.each(['autopilot','materializing'] as const)('does not fill an intentional zero during %s',flag=>{
  const h=setup()
  try{h.v.object.userData[flag]=true;h.step(h.v);expect(h.v.input.z).toBe(0)}finally{h.close()}
 })
 it('leaves hover, brakes, settle and Zorb free of neutral flight thrust',()=>{
  const h=setup()
  try{
   // In hover, hands-off thrust is the weight balance (corrected for tilt), never the flight
   // neutral throttle: with the jet level it sits just at half.
   const hold=jetHoverHold.value;jetHoverHold.value=0
   try{h.game.input.state.special=false;h.step(h.v);expect(h.v.input.z).toBeGreaterThanOrEqual(.5);expect(h.v.input.z).toBeLessThan(.6)}finally{jetHoverHold.value=hold}
   h.game.input.state.special=true;h.game.input.state.brakes=true;h.step(h.v);expect(h.v.input.z).toBe(0)
   h.game.input.state.brakes=false;h.v.releaseHoverHold();h.step(h.v);expect(h.v.input.z).toBe(0)
   h.game.input.state.zorb=true;h.step(h.v);expect(h.v.input.z).toBe(0)
  }finally{h.close()}
 })
 it('preserves bot zero and consumes the same resolved throttle on a remote copy',()=>{
  const h=setup()
  try{
   h.v.isLocal=false;h.v.input.special=true;h.step(h.v);expect(h.v.input.z).toBe(0)
   h.v.input.z=.5;h.step(h.v,30);expect(h.v.input.z).toBe(.5);expect(h.v.body.linvel().z).toBeLessThan(-1)
  }finally{h.close()}
 })
 it('releases settle suppression on deliberate flight thrust, then returns to half',()=>{
  const h=setup()
  try{
   h.v.releaseHoverHold();h.step(h.v);expect(h.v.input.z).toBe(0)
   h.keys.add('KeyE');h.step(h.v);expect(h.v.input.z).toBe(1)
   h.keys.clear();h.step(h.v);expect(h.v.input.z).toBe(.5)
  }finally{h.close()}
 })
 it('uses the registry value and permits disabling assistance',()=>{
  const h=setup(),original=jetNeutralThrottle.value
  try{
   jetNeutralThrottle.value=.3;h.step(h.v);expect(h.v.input.z).toBe(.3)
   jetNeutralThrottle.value=0;h.step(h.v);expect(h.v.input.z).toBe(0)
  }finally{jetNeutralThrottle.value=original;h.close()}
 })
})

describe('submerged hover belly pads', () => {
  it('sheds bubbles only from pads steering, righting or changing depth', () => {
    const prevSub = params.get('jet.subMode')!.value
    params.set('jet.subMode', 0)
    const h = harness()
    Object.assign(h.terrain, { liquidKindAt: () => 'water', liquidHeightAt: () => 50 })
    const jet = new Jet(h.game, h.terrain, new Vector3(0, 20, 0))
    try {
      const emitters = (pitch = 0, roll = 0, yaw = 0, lift = 0) => {
        Object.assign(jet.input, { y: pitch, x: roll, w: yaw, z: lift })
        for (let i = 0; i < 60; i++) jet.update(1 / 60, 1)
        const pads: string[] = []
        for (const source of submergedThrusters) source.forEachOutlet((x, _y, z, _dx, dy) => {
          if (dy < -.5) pads.push(z < 0 ? 'nose' : x > 0 ? 'right' : 'left')
        })
        return pads
      }
      expect(emitters()).toEqual([])
      expect(emitters(-1)).toEqual(['nose'])
      expect(emitters(1)).toEqual(['right', 'left'])
      expect(emitters(0, 1)).toEqual(['left'])
      expect(emitters(0, 0, -1)).toEqual(['right'])
      for (const lift of [1, -1]) expect(emitters(0, 0, 0, lift)).toEqual(['nose', 'right', 'left'])
      expect(emitters()).toEqual([])
      const rollAxis = new Vector3(0, 0, 1)
      jet.body.setRotation(new Quaternion().setFromAxisAngle(rollAxis, 1e-6), true)
      jet.postPhysics(1 / 60)
      expect(emitters()).toEqual([])
      jet.body.setRotation(new Quaternion().setFromAxisAngle(rollAxis, .25), true)
      jet.postPhysics(1 / 60)
      expect(emitters()).toEqual(['left'])
    } finally { jet.dispose(); h.world.free(); params.set('jet.subMode', prevSub) }
  })
})

describe('throttle latch by double tap', ()=>{
 // Owner, 30 November 2026: E twice holds full throttle, Q twice holds idle, one tap lets go.
 const setup=()=>{
  const h=harness(),v=new Jet(h.game,h.terrain,new Vector3(0,100,0))
  const target = new EventTarget(), input = new Input(target as Window)
  Object.assign(h.game, { input })
  v.isLocal = true
  input.pressSpecial()
  let timeMs = 0
  const step = (frames = 1) => {
   for (let i = 0; i < frames; i++) {
    input.poll()
    h.step(v)
    timeMs += FIXED_DT * 1000
   }
  }
  const key = (type: string, code: string) => {
   const event = Object.assign(new Event(type), { code })
   Object.defineProperty(event, 'timeStamp', { value: timeMs })
   target.dispatchEvent(event)
  }
  const tap = (code: string) => { key('keydown', code); step(2); key('keyup', code); step(2) }
  return {v,input,step,tap,close(){v.dispose();h.world.free()}}
 }
 it('E twice holds full throttle; a single tap lets go back to neutral',()=>{
  const h=setup()
  try{
   h.tap('KeyE');h.tap('KeyE');h.step(30);expect(h.v.input.z).toBe(1)
   h.step(60);h.tap('KeyE');h.step(5);expect(h.v.input.z).toBe(.5)
  }finally{h.close()}
 })
 it('Q twice holds idle, a real zero rather than neutral',()=>{
  const h=setup()
  try{
   h.tap('KeyQ');h.tap('KeyQ');h.step(30);expect(h.v.input.z).toBe(0)
   h.step(60);h.tap('KeyQ');h.step(5);expect(h.v.input.z).toBe(.5)
  }finally{h.close()}
 })
 it('two slow taps do not latch',()=>{
  const h=setup()
  try{ h.tap('KeyE');h.step(60);h.tap('KeyE');h.step(5);expect(h.v.input.z).toBe(.5) }finally{h.close()}
 })
 it('clears latch and tap state across hover/suspend/teleport and preserves external yaw',()=>{
  const h=setup()
  try{
   // First tap right before hover toggle must not latch on the first flight press later.
   h.tap('KeyE');h.input.pressSpecial();h.step(5)
   h.input.pressSpecial();h.step(2)
   h.tap('KeyE');expect(h.v.throttleLatchState).toBeNull()
   // Wait past the double-tap window before testing the two-tap latch cleanly.
   h.step(30)
   // Latch full throttle, verify external yaw w is preserved, then brakes/suspended clear it.
   h.tap('KeyE');h.tap('KeyE');h.step(5)
   expect(h.v.throttleLatchState).toBe(1)
   h.input.external.w=.6;h.step(2);expect(h.v.input.w).toBeCloseTo(.6,3);expect(h.v.input.z).toBe(1)
   h.input.external.w=0;h.input.external.brakes=true;h.step(2);expect(h.v.throttleLatchState).toBeNull()
   h.input.external.brakes=false;h.tap('KeyE');h.tap('KeyE');h.step(2);expect(h.v.throttleLatchState).toBe(1)
   h.input.suspended=true;h.step(2);expect(h.v.throttleLatchState).toBeNull()
   h.input.suspended=false;h.tap('KeyE');h.tap('KeyE');h.step(2);expect(h.v.throttleLatchState).toBe(1)
   h.v.teleport(new Vector3(0,100,0));expect(h.v.throttleLatchState).toBeNull()
  }finally{h.close()}
 })
 it('does not wipe local full hover throttle when tilted hands-off hold previously saturated at 1',()=>{
  const h=setup()
  try{
   h.input.pressSpecial()
   // Tilt ~65 deg so hands-off hover hold would reach 1.0, then command local full throttle (touch/gamepad/R).
   h.v.body.setRotation({x:.54,y:0,z:0,w:.84},true)
   h.step(2)
   h.input.external.z=1;h.step(5)
   expect(h.v.input.z).toBe(1)
  }finally{h.close()}
 })
})
