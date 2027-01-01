import { Matrix4, Vector3, Vector4 } from 'three/webgpu'
import { afterAll, expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { roles } from '../../src/audio/geckoJam'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { socialSteps } from '../../src/world/terrain/mireFlora/geckoDance'
import { fanCount } from '../../src/world/terrain/mireFlora/geckoCompany'
import { geckoPalette, sculptGecko } from '../../src/world/terrain/mireFlora/geckoModel'
import { neutral } from '../../src/world/terrain/mireFlora/geckoPoses'
import { slidePoint, socialCues, socialShow, stairPoint, type SocialArgs } from '../../src/world/terrain/mireFlora/geckoSocial'

const palette = geckoPalette(true), batch = new FaunaBatch()
const cast = Array.from({length:roles.length+fanCount(true)},()=>{
  const body = drain(batch.alikeSteps(sculptGecko,()=>sculptGecko({mobile:true,batch,palette,random:()=>.5})))
  body.root.userData.dye = new Vector3()
  body.root.userData.voice = new Vector4()
  return body
})
afterAll(()=>{ batch.dispose(); palette.dispose() })

const perches = [
  { point:new Vector3(0,4,0),normal:new Vector3(0,-1,0) },
  { point:new Vector3(5,2,1),normal:new Vector3(-1,0,0) },
]

function clock(beat:number) {
  const dj = Math.floor(beat/96)%5, elapsed = beat%96, remaining = 96-elapsed
  return { beat,elapsed,remaining,dj,next:(dj+1)%5,mix:Math.max(0,1-remaining/16) }
}

function play(beat:number,strength=0,rests:SocialArgs['perches']=perches,base=0) {
  socialShow({ steps:socialSteps(), clock:clock(beat), count:cast.length, player:{ x:1,z:1,strength }, perches:rests, ground:()=>base,
    draw(i,m) {
      const body = cast[i]
      neutral(body)
      m.decompose(body.root.position,body.root.quaternion,body.root.scale)
      return body
    },
  })
}

function pad(i:number,side:number,end=1) {
  return cast[i].legs.find(l=>l.side===side && l.end===end)!.foot.getWorldPosition(new Vector3())
}

it('gives every dancer one finite placement through the whole rotation on either screen',()=>{
  for (const mobile of [false,true]) {
    const count = roles.length+fanCount(mobile)
    const positions = Array.from({length:count},()=>new Matrix4())
    let all = true
    for (let t=0;t<=480;t+=.25) {
      let drawn = 0
      socialShow({ steps:socialSteps(), clock:clock(t), count, player:{ x:0,z:0,strength:1 },perches,ground:()=>0,
        draw(i,m) {
          all &&= i===drawn++ && m.elements.every(Number.isFinite) && m.determinant()>0
          if (t===0) positions[i].copy(m)
          if (t===480) expect(m.elements).toEqual(positions[i].elements)
          return undefined
        },
      })
      all &&= drawn===count
    }
    expect(all).toBe(true)
  }
})

it('passes the mixer palm to palm across sizes and follows the stage all the way down',()=>{
  for (let i=0;i<5;i++) {
    const next = (i+1)%5
    play(i*96+socialCues.tap)
    expect(pad(i,1).distanceTo(pad(next,-1))).toBeLessThan(.05)
    play(i*96+socialCues.tailTap)
    const tip = (j:number) => cast[j].tail[3].getWorldPosition(new Vector3())
    expect(tip(i).distanceTo(tip(next))).toBeLessThan(.05)
    play(i*96+socialCues.climb)
    const p = cast[next].root.position
    expect(p.y).toBeGreaterThan(stairPoint(0).y)
    expect(p.y).toBeLessThan(stairPoint(1).y)
    play(i*96+socialCues.splash)
    expect(cast[i].root.position.distanceTo(slidePoint(1))).toBeLessThan(1e-5)
  }
})

it('keeps hands joined in the spin and under the lifted partner, then plants the handstand',()=>{
  for (const t of [socialCues.palms,4,5]) {
    play(t)
    for (const side of [-1,1]) expect(pad(5,side).distanceTo(pad(6,-side))).toBeLessThan(.05)
  }
  play(socialCues.lift)
  for (const side of [-1,1]) expect(pad(5,side).distanceTo(pad(6,side,-1))).toBeLessThan(.05)
  play(socialCues.handstand)
  const a = pad(6,1)
  expect(a.y).toBeLessThan(.05)
  expect(pad(6,1,-1).y).toBeGreaterThan(a.y)
  play(socialCues.handstand+.25)
  expect(pad(6,1).distanceTo(a)).toBeLessThan(1e-5)
})

it('keeps every foot continuous when the next DJ takes over, including the last to the first',()=>{
  const feet = () => cast.flatMap(body=>body.legs.map(l=>l.foot.getWorldPosition(new Vector3())))
  for (let t=96;t<=480;t+=96) {
    play(t-1e-6)
    const from = feet()
    play(t)
    for (const [i,p] of feet().entries()) expect(p.distanceTo(from[i]),'foot '+i+' at '+t).toBeLessThan(.001)
  }
})

it('answers the player without moving the center pair',()=>{
  play(2)
  const glance = cast[7].neck.quaternion.clone(), solo = pad(5,1)
  play(2,1)
  expect(cast[7].neck.quaternion.angleTo(glance)).toBeGreaterThan(0)
  expect(pad(5,1)).toEqual(solo)
})

it('takes diagonal steps on walls and ceilings with the other two pads stuck to the rock',()=>{
  for (const [i,{point,normal}] of perches.entries()) {
    const actor = cast[cast.length-perches.length+i]
    const feet = () => actor.legs.map(l=>l.foot.getWorldPosition(new Vector3()))
    const touching = (p:Vector3) => Math.abs(p.dot(normal)-point.dot(normal)-.026*actor.root.scale.x)<1e-8
    play(0)
    let last = feet(), moved = false, stepped = false
    for (let k=1;k<=256;k++) {
      play(k/32)
      const offset = actor.root.position.clone().sub(point)
      expect(offset.dot(normal)).toBeCloseTo(0)
      moved ||= normal.y===0 ? offset.y>0 && offset.z!==0 : offset.lengthSq()>0
      const now = feet()
      const stuck = now.filter(touching)
      expect(stuck.length).toBeGreaterThanOrEqual(2)
      now.forEach((p,j)=>{
        if (touching(p) && touching(last[j])) expect(p.distanceTo(last[j])).toBeLessThan(1e-6)
      })
      stepped ||= stuck.length===2
      last = now
    }
    expect(moved && stepped).toBe(true)
    expect(new Vector3(0,1,0).applyQuaternion(actor.root.quaternion).dot(normal)).toBeCloseTo(1)
  }
})

it('plants the soles on the moving contact points of a curved wall',()=>{
  const height = (z:number)=>5+.25*z*z
  const wall = {
    point:new Vector3(5,2,0),normal:new Vector3(-1,0,0),
    project(p:Vector3,n?:Vector3) {
      p.x=height(p.z)
      n?.set(-1,0,.5*p.z).normalize()
      return true
    },
  }
  const actor = cast[cast.length-1]
  for (let k=0;k<64;k++) {
    play(k/8,0,[wall])
    let planted=0
    for (const {foot} of actor.legs) {
      const sole=foot.localToWorld(new Vector3(0,-.026,0))
      if (Math.abs(sole.x-height(sole.z))>1e-6) continue
      const outward=new Vector3(-1,0,.5*sole.z).normalize()
      expect(new Vector3(0,1,0).transformDirection(foot.matrixWorld).dot(outward)).toBeCloseTo(1)
      planted++
    }
    expect(planted).toBeGreaterThanOrEqual(2)
  }
})

it('plants the incoming DJ on the same slope as the stair mesh',()=>{
  const base=.2
  for (const beat of [82.5,83,83.5,84]) {
    play(beat,0,perches,base)
    const actor=cast[1]
    for (const leg of actor.legs) {
      const p=leg.foot.getWorldPosition(new Vector3())
      const s=(p.x-p.z+.8)/4.2
      if (s<=0 || s>=1) continue
      const rise=stairPoint(Math.ceil(s*8)/8).y+base*(1-s)
      expect(p.y-.026*actor.root.scale.x).toBeCloseTo(rise)
    }
  }
})

it('keeps a climber off an unsupported ledge even if the centre ray hits',()=>{
  const ledge={
    point:new Vector3(5,2,0),normal:new Vector3(-1,0,0),
    project(p:Vector3) { return Math.abs(p.z)<.06 },
  }
  play(0,0,[ledge])
  const last=cast[cast.length-1].root.position
  expect(last.y).toBeCloseTo(0)
  expect(last.x).toBeLessThan(ledge.point.x)
})
