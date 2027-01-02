import { expect, it } from 'vitest'
import { Vector3 as V } from 'three/webgpu'
import { bank, RADIUS, walkingStudy, type Study } from '../../src/world/creatures/harvestman/walk'
import { chooseLimbPole } from '../../src/world/creatures/rig'

const a=new V(),b=new V(),d=new V(),delta=new V()
const clamp=(x:number)=>Math.min(1,Math.max(0,x))
/** True closest separation, including a crossing between the ends of two segments. */
function apart(p:V,q:V,r:V,s:V){
  a.subVectors(q,p); b.subVectors(s,r); d.subVectors(p,r)
  const aa=a.lengthSq(),bb=b.lengthSq(),ab=a.dot(b),ad=a.dot(d),bd=b.dot(d)
  const det=aa*bb-ab*ab
  let u=det>1e-14 ? clamp((ab*bd-bb*ad)/det) : 0
  const v=clamp((ab*u+bd)/bb)
  u=clamp((ab*v-ad)/aa)
  return delta.copy(d).addScaledVector(a,u).addScaledVector(b,-v).length()
}
const matrices=(s:Study,t:number)=>{
  s.at(t)
  return [s.body,...s.limbs.flatMap(l=>[l.upper,l.lower,l.foot])].flatMap(b=>b.matrixWorld.elements)
}

it('bends above a blocked knee, and refuses a wall or an unreachable or coincident target',()=>{
  const leg={upper:1,lower:1,fore:false},hip=new V(),toe=new V(1,0,0),pole=new V(0,1,0)
  expect(chooseLimbPole(leg,hip,toe,pole,k=>k.z-.18)).toBe(true)
  expect(pole.z*Math.sqrt(.75)).toBeGreaterThanOrEqual(.18)
  expect(chooseLimbPole(leg,hip,toe,pole,()=>-1)).toBe(false)
  expect(chooseLimbPole(leg,hip,hip,pole,()=>1)).toBe(false)
  expect(chooseLimbPole(leg,hip,new V(3,0,0),pole,()=>1)).toBe(false)
  expect(chooseLimbPole(leg,hip,toe,toe.clone(),k=>Number.isFinite(k.y)?1:-1)).toBe(true)
})

it('does not step into a gap, a cliff or a parked vehicle',()=>{
  for(const s of [walkingStudy(4,bank,{x:0,z:1,radius:1.3}),
    walkingStudy(4,x=>Math.abs(x)<.42 ? -Infinity : 0),
    walkingStudy(4,x=>x<0 ? 0 : 2)]){
    expect(s.clear).toBe(false)
    const start=matrices(s,0)
    expect(matrices(s,8)).toEqual(start)
    expect(start.every(Number.isFinite)).toBe(true)
  }
})

it.each([3,4] as const)('puts %i pairs back on the same spots after a pause and a cold join',pairs=>{
  const s=walkingStudy(pairs)
  for(const t of [0,4.57,9.31,17.485,21.7,32.9,s.duration-.001]){
    const late=walkingStudy(pairs)
    const first=matrices(late,t)
    expect(first.every(Number.isFinite)).toBe(true)
    for(let j=1;j<25;j++)s.at(t-.4+j*.016)
    const then=matrices(s,t)
    expect(then).toEqual(first)
    expect(matrices(s,t)).toEqual(then)
  }
})

it.each([3,4] as const)('keeps %i pairs apart, in reach and planted across the root and both turns',pairs=>{
  const s=walkingStudy(pairs), pos=()=>new V(), prev=s.limbs.map(pos), previous=s.limbs.map(()=>false)
  expect(s.clear).toBe(true)
  const bones=s.limbs.map(()=>[pos(),pos(),pos()]),rear=new V(),nose=new V(),along=new V()
  let slip=0, gap=Infinity, trunk=Infinity, miss=0, under=0, floating=0, rejected=0, least=8, step=0
  let samples=0
  for(let k=0;k<=Math.ceil(s.duration*60);k++){
    const p=s.at(k/60)
    samples++
    least=Math.min(least,p.feet.reduce((sum,f)=>sum+f.stance,0))
    miss=Math.max(miss,s.residual)
    rejected+=s.blockedLegs
    rear.set(-.105,0,0).applyMatrix4(s.body.matrixWorld)
    nose.set(.105,0,0).applyMatrix4(s.body.matrixWorld)
    for(let i=0;i<s.limbs.length;i++){
      const limb=s.limbs[i], [h,m,f]=bones[i]
      h.setFromMatrixPosition(limb.upper.matrixWorld)
      if(k)step=Math.max(step,m.distanceTo(along.setFromMatrixPosition(limb.lower.matrixWorld)))
      m.setFromMatrixPosition(limb.lower.matrixWorld)
      f.setFromMatrixPosition(limb.foot.matrixWorld)
      for(let part=0;part<2;part++){
        const start=bones[i][part], end=bones[i][part+1]
        trunk=Math.min(trunk,apart(start,end,rear,nose)-.205-RADIUS)
        for(let j=0;j<i;j++)for(let b=0;b<2;b++)
          gap=Math.min(gap,apart(start,end,bones[j][b],bones[j][b+1])-2*RADIUS)
        for(let j=0;j<=20;j++){
          along.lerpVectors(start,end,j/20)
          under=Math.max(under,bank(along.x,along.z)-along.y)
        }
      }
      if(p.feet[i].stance){
        if(previous[i])slip=Math.max(slip,prev[i].distanceTo(f))
        floating=Math.max(floating,Math.abs(f.y-bank(f.x,f.z)))
      }
      previous[i]=!!p.feet[i].stance
      prev[i].copy(f)
    }
  }
  console.log('ROOT',JSON.stringify({pairs,samples,gap,trunk,slip,miss,floating,under,least,step,rejected}))
  expect(gap).toBeGreaterThan(0)
  expect(trunk).toBeGreaterThan(0)
  expect(least).toBeGreaterThanOrEqual(3)
  expect(miss).toBeLessThan(1e-6)
  expect(floating).toBeLessThan(1e-6)
  expect(slip).toBeLessThan(1e-6)
  expect(under).toBeLessThan(1e-6)
  expect(rejected).toBe(0)
  expect(step).toBeLessThan(.06)
})
