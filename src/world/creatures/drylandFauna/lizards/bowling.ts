import { hash2 } from '../../../terrain/noise'
import { ease } from './motion'

export function rack(i:number) {
  const row=Math.floor((Math.sqrt(8*(i-1)+1)-1)/2)
  return {u:.91+row*.19,v:-2+.219*(i-1-row*(row+1)/2-row*.5)}
}

function body(u:number,v:number,ball=false) {
  return {u,v,du:0,dv:0,hit:-1,fall:0,yaw:0,r:ball ? .125 : .088,m:ball ? 5 : 1,removed:false}
}
export type Stone=ReturnType<typeof body>

// A toppling stack projects a capsule onto the sand. Resolve contacts
// between the nearest points on both spines, including the moving tip.
function contact(a:Stone,b:Stone,t:number) {
  const al=.079*a.fall, bl=.079*b.fall
  const ax=Math.cos(a.yaw),az=-Math.sin(a.yaw),bx=Math.cos(b.yaw),bz=-Math.sin(b.yaw)
  const dx=b.u-a.u,dz=b.v-a.v
  const alongA=dx*ax+dz*az, alongB=dx*bx+dz*bz, dot=ax*bx+az*bz
  const limit=(x:number,l:number)=>Math.max(-l,Math.min(l,x))
  let u=limit((alongA-dot*alongB)/Math.max(.000001,1-dot*dot),al)
  const v=limit(u*dot-alongB,bl)
  u=limit(alongA+dot*v,al)
  const x=dx+v*bx-u*ax,z=dz+v*bz-u*az
  const d=Math.hypot(x,z), overlap=a.r+b.r-d
  if (overlap<=0 || !d) return false
  const n=x/d,k=z/d, share=1/(1/a.m+1/b.m)
  a.u-=n*overlap*share/a.m; a.v-=k*overlap*share/a.m
  b.u+=n*overlap*share/b.m; b.v+=k*overlap*share/b.m
  const speed=(a.du-b.du)*n+(a.dv-b.dv)*k
  if (speed>0) {
    const impulse=1.74*speed*share
    a.du-=n*impulse/a.m; a.dv-=k*impulse/a.m
    b.du+=n*impulse/b.m; b.dv+=k*impulse/b.m
  }
  if (a.hit<0) { a.hit=t; a.yaw=-Math.atan2(-k,-n) }
  if (b.hit<0) { b.hit=t; b.yaw=-Math.atan2(k,n) }
  return true
}

function roll(aim:number,left?:Stone[]) {
  const ball=body(-1.55,-2,true)
  ball.du=3.3
  ball.dv=aim*ball.du/2.46
  const bodies=[ball]
  for (let i=1;i<=6;i++) {
    const p=rack(i), pin=body(p.u,p.v)
    pin.removed=!!left && left[i].hit>=0
    bodies.push(pin)
  }
  const frames:Stone[][]=[]
  for (let tick=0;tick<=240;tick++) {
    const t=tick/120
    for (const b of bodies) {
      b.u+=b.du/120; b.v+=b.dv/120
      if (b===ball && b.hit<0 && b.u>=1.81) { b.du=0; b.dv=0 }
      // Drag grows in the sand at the lip. Keep even the widest
      // scatter on top of the stone where a lizard can retrieve it.
      if (b.u>2.12) { b.u=2.12; b.du=Math.min(0,-b.du*.24) }
      if (b.v< -2.66) { b.v=-2.66; b.dv=Math.max(0,-b.dv*.24) }
      if (b.hit>=0) {
        b.du*=.976; b.dv*=.976
        if (b!==ball) b.fall=ease((t-b.hit)*4)
      }
    }
    if (t>.61) for (let pass=0;pass<4;pass++) {
      let touched=false
      for (let i=0;i<6;i++) for (let j=i+1;j<=6;j++) {
        const a=bodies[i],b=bodies[j]
        if (!a.removed && !b.removed && contact(a,b,t)) touched=true
      }
      if (!touched) break
    }
    if (tick%2===0) frames.push(bodies.map(b=>({...b})))
  }
  return frames
}

/** Resolve the two balls once, on demand, even on a late join. The
 * second roll aims at the stacks left standing after the first roll. */
export function bowling(seed:number) {
  let key=NaN
  let rolls:Stone[][][]=[]
  const fresh=[body(-1.55,-2,true),...Array.from({length:6},(_,i)=>{
    const p=rack(i+1)
    return body(p.u,p.v)
  })]
  return (cycle:number,second:boolean,t:number)=>{
    if (t<0) return fresh
    if (cycle!==key) {
      key=cycle
      const bits=hash2(seed,cycle,1389)
      const sign=bits&1 ? 1 : -1
      const aim=sign*[0,.016,.074,.13,.19,.265,.34,.49][(bits>>>1)%8]
      const first=roll(aim), end=first[120]
      const standing=end.slice(1).filter(p=>p.hit<0)
      // Aim through the closest remaining stack. Correct for the longer
      // diagonal to the back row when only one corner is left.
      const target=standing[0]
      const follow=target ? (target.v+2)*2.46/(target.u+1.55) : -sign*.16
      const second=roll(follow,end)
      // Keep the actual scatter from the first ball, even on a strike.
      // A fallen stack no longer blocks the second ball.
      for (const frame of second) for (let i=1;i<=6;i++)
        if (frame[i].removed) frame[i]=end[i]
      rolls=[first,second]
    }
    return rolls[Number(second)][Math.round(Math.min(2,t)*60)]
  }
}
