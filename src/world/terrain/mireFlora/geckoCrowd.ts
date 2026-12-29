import * as T from 'three/webgpu'
import { isBelly, roles, type Pulse } from '../../../audio/geckoJam'
import { geckoResident } from './geckoWildlife'
import type { Circle } from './geckoSites'
import type { createMoss } from './geckoMoss'
import { incline, rear, rest, type Body } from './geckoPoses'
import { bearing, danceTime, secondsPerBeat, stride, visit, seats, type DanceTime } from './geckoDance'
import { company, fanCount, type Spot } from './geckoCompany'

type Moss = ReturnType<typeof createMoss>

export function invite(site: Circle, index: number, seed: number, mobile: boolean, moss: Moss, hanging: boolean) {
  const cushions = moss.centres.map(i=>moss.patches[i])
  return company(site,seed,index,cushions).filter(f=>f.id<fanCount(mobile) && !(hanging && f.id===10)).map(f=>{
    const x = site.x+f.x, z = site.z+f.z
    const resident = geckoResident(x,site.ground(x,z),z,f.size)
    return { ...f, resident, gap:0, feet:[ [0,0],[0,0],[0,0],[0,0] ] }
  })
}
type Guest = ReturnType<typeof invite>[number]
type Pose = (turn: number, feet: number[][], fade: number, sway: number, lift: number) => Body | undefined
const {sin,cos,PI} = Math
const up = new T.Vector3(0,1,0)

/** Move the planted body along its slope. A short answer only leans.
 * The forward shoulder is countered at the wrist just like the hip sway. */
export function takeSolo(body: Body, i: number, clock: DanceTime) {
  const { solo, cheer } = clock, lead = i===solo.i
  const turn = bearing(-seats[i].a-PI/2,seats[i],solo)
  const watching = Math.min(1,Math.hypot(seats[i].x-solo.x,seats[i].z-solo.z))
  const distance = Math.abs(solo.i-i)
  const neighbour = distance===1 || distance===roles.length-1
  const face = Math.sin(turn)*watching
  body.neck.rotation.y += .62*face
  body.skull.rotation.x = -.16*face
  body.sac.scale.multiplyScalar(1+.36*cheer)
  if (isBelly(roles[i])) {
    body.belly.scale.z += .39*cheer
    body.belly.scale.y += .12*cheer
  }
  if (!lead) {
    if (neighbour) {
      const lean = .073*solo.strength
      body.chest.position.x -= lean
      for (const l of body.legs) if (l.end>0) l.foot.position.x += lean
      incline(body,.14*solo.strength,.42*face*solo.strength)
    }
    return
  }
  const { walk, strength, bow } = solo
  const lean = .10*strength*(1-walk)
  const reach = .68
  body.root.translateX(reach*walk*body.root.scale.x)
  body.chest.position.x += lean
  body.neck.rotation.z += .13*strength-.47*bow-.17*solo.nod
  body.skull.rotation.x = .19*solo.nod
  body.sac.scale.multiplyScalar(1+.58*strength)
  body.belly.scale.z += .59*(1-body.root.userData.pressure)*strength
  body.root.userData.voice.w += 2*strength
  for (const leg of body.legs) {
    const step = stride(walk,leg.end*leg.side,2)
    leg.foot.position.x += step.delta*reach-(leg.end>0 ? lean : 0)
    leg.foot.position.y += .105*step.lift
  }
  incline(body,.56*strength-.21*bow,0)
}

type Visit = ReturnType<typeof visit>
function track(actor: Body, f: Guest, here: Visit, friend: Guest | undefined, clock: DanceTime, index: number) {
  // The foot stays on its last landing spot until the next diagonal step.
  const t = clock.beat*4, k = Math.floor(t), u = t-k
  const sample = (n: number) => visit(f,friend,danceTime(n*secondsPerBeat/4,-Infinity,index))
  const before = sample(k-1), anchor = sample(k), after = sample(k+1)
  const pad = (p: Visit, x:number,z:number) => ({
    x:p.x+f.size*(x*cos(p.yaw)+z*sin(p.yaw)),
    z:p.z+f.size*(z*cos(p.yaw)-x*sin(p.yaw)),
  })
  for (const {side,end,foot} of actor.legs) {
    const swing = (k%2===0)===(side*end>0)
    const x=end>0 ? .24 : -.39, z=side*.39
    const a=pad(swing ? before : anchor,x,z), b=pad(swing ? after : anchor,x,z), p=pad(here,x,z)
    const mix=u*u*(3-2*u)
    const dx=(a.x-p.x+mix*(b.x-a.x))/f.size, dz=(a.z-p.z+mix*(b.z-a.z))/f.size
    foot.position.x += dx*cos(here.yaw)-dz*sin(here.yaw)
    foot.position.z += dz*cos(here.yaw)+dx*sin(here.yaw)
    if (swing) foot.position.y += .085*sin(PI*u)**2
  }
}

/** The batch has room for one party. Crowd slots are lent to climbers beyond it. */
export function crowdPlayers(moss: Moss, root: T.Matrix4) {
  const tilt = new T.Quaternion(), normal = new T.Vector3(), point = new T.Vector3()
  const scale = new T.Vector3(), frame = new T.Matrix4()
  const nose = new T.Vector3(.514,.010,0), axis = nose.clone().normalize()
  const left = new T.Vector3(), right = new T.Vector3(), aim = new T.Quaternion()
  // The larger friend may be standing on a cushion. Share a point between
  // the necks in proportion to their reach, then bow down or reach up to it.
  function nuzzle(a: Body,b: Body,weight: number) {
    a.neck.getWorldPosition(left)
    b.neck.getWorldPosition(right)
    left.lerp(right,a.root.scale.x/(a.root.scale.x+b.root.scale.x))
    for (const body of [a,b]) {
      const reach = body.chest.worldToLocal(right.copy(left)).sub(body.neck.position)
      const stretch = T.MathUtils.clamp(reach.length()-nose.length(),-.055,.084)
      body.neck.position.addScaledVector(reach.normalize(),stretch*weight)
      body.neck.quaternion.slerp(aim.setFromUnitVectors(axis,reach),weight)
      body.skull.rotation.z *= 1-weight
      body.skull.rotation.x *= 1-weight
    }
  }
  function place(site: Circle, origin: T.Vector3, fan: Guest, x: number, z: number, yaw: number) {
    const {size,feet} = fan
    const floor = (u: number,v: number) => site.ground(site.x+u,site.z+v)+moss.cushionHeight(u,v)
    const h = floor(x,z), w = .35*size
    normal.set(floor(x-w,z)-floor(x+w,z),2*w,floor(x,z-w)-floor(x,z+w)).normalize()
    tilt.setFromUnitVectors(up,normal)
    root.makeRotationY(yaw).premultiply(frame.makeRotationFromQuaternion(tilt)).scale(scale.setScalar(size))
    let k=0
    for (const side of [-1,1]) for (const end of [-1,1]) {
      point.set(end>0 ? .24 : -.39,0,side*.39).applyMatrix4(root)
      const dy = (floor(x+point.x,z+point.z)-h-point.y)*normal.y/size
      feet[k][0] = feet[k][1] = T.MathUtils.clamp(dy,-.24,.16)
      k++
    }
    root.setPosition(origin.x+x,h,origin.z+z)
    fan.resident.root.position.set(site.x+x,h,site.z+z)
    fan.resident.root.rotation.y = yaw
  }
  function play(site: Circle, origin: T.Vector3, fans: Guest[], pose: Pose, fade: number,
    clock: DanceTime, pulse: Pulse, index: number, car: Spot, dt: number) {
    const {beat,follow} = clock
    let back: Body | undefined, greeter: Body | undefined
    for (const f of fans) {
      const friend = fans.find(p=>p.id===f.friends[0])
      const path = visit(f,friend,clock)
      const {yaw,ride,petal,dance,bob,greet,up:standing,lean} = path
      const visitor = 1-T.MathUtils.smoothstep(Math.hypot(car.x-f.x,car.z-f.z),1.4,4.6)
      const cross = car.x*f.z-car.z*f.x
      const gap = visitor*(cross>0 ? 1 : -1)*.43
      f.gap = T.MathUtils.damp(f.gap,gap,4,dt)
      const d = Math.hypot(f.x,f.z)
      const x = path.x-f.z*f.gap/d, z = path.z+f.x*f.gap/d
      place(site,origin,f,x,z,yaw)
      const wave = clock.reply-.25*f.group-.11*f.rank
      const welcome = wave>0 && wave<1 ? sin(PI*wave)**2 : 0
      // Only the bunch behind the answering belly gives the big downbeat.
      const side = Math.max(0,(f.x*follow.x+f.z*follow.z)/(d*1.48))
      const answer = side**3*follow.strength
      const affinity = f.favourite===follow.i ? 1 : .82
      const phase = PI*beat+f.phase
      const sway = (1-standing)*dance*((f.style===0 ? .58 : .28)*sin(phase)+.65*path.copy*sin(PI*beat))
      const nod = (.5-.5*cos((f.style===1 ? PI : 2*PI)*beat+f.style*.19))*bob
      const lift = .015+.042*nod+.074*answer*affinity*bob+.078*welcome+.024*visitor
      const towards = (1-visitor)*sin(bearing(yaw,path,follow))+visitor*sin(bearing(yaw,path,car))
      const turn = (.85*towards+.44*path.look)*(1-greet)*(1-ride)*(1-petal)*(f.id===8 ? .12 : 1)
      const actor = pose(turn,f.feet,fade,sway,lift)
      if (!actor) break
      const body = actor.root
      body.userData.dye.copy(f.colour)
      body.userData.iris = f.id+index
      actor.neck.rotation.z += .25*nod+.18*welcome+.24*visitor+.14*greet-.18*(1-path.tap)
      actor.skull.rotation.x = (.3*visitor+.17*greet)*Math.sign(cross)
      actor.skull.rotation.z += .14*answer*bob-(f.id===8 ? .26 : 0)
      if (f.style===2) actor.skull.rotation.x += .28*nod
      if (f.style===3 && f.id!==0) body.position.y += .062*f.size*dance*nod**4*(1-standing)
      actor.sac.scale.setScalar(1+.31*welcome+.07*sin(phase))
      actor.petal.scale.setScalar(Math.max(.001,Math.min(1,petal*5)))
      actor.petal.rotation.x = sin(phase)*.26
      for (const [j,tail] of actor.tail.entries()) {
        // Unwind the baked curl gradually from the base towards the tip.
        const shape = f.id%4
        if (shape===1) tail.rotation.y += [0,.18,.62,.77][j]
        if (shape===2) tail.rotation.y -= .23
        tail.rotation.z = shape===3 ? -.27 : shape===0 ? -.045 : -.12
        tail.rotation.z -= .045*sin(phase-.5*j)*dance
        tail.rotation.y += .12*path.copy*dance*sin(PI*beat-.42*j)
      }
      if (path.outside || greet || ride || petal || lean || (clock.share && (f.id===6 || f.id===7))) {
        track(actor,f,path,friend,clock,index)
      } else for (const l of actor.legs) {
        l.foot.position.y += .084*(1-standing)*path.tap*Math.max(0,sin(phase)*l.side*l.end)**3
      }
      if (f.id===8 || f.id===2) rest(actor,f.id===8,beat)
      else if (standing) rear(actor,standing,beat)
      else if (lean && friend) {
        const sign = Math.sign(sin(bearing(yaw,f,friend)))
        incline(actor,.12*lean,.24*lean*sign)
        actor.neck.rotation.set(-.44*lean*sign,.17*lean*sign,.08)
      } else if (!greet && !ride && !petal) incline(actor,0,.27*towards*dance)
      if (f.rank===0) greeter = actor
      if (greet && f.rank===1 && greeter && friend?.rank===0) nuzzle(greeter,actor,T.MathUtils.smoothstep(greet,.56,1))
      if (f.id===0) back = actor
      if (ride && back) {
        point.set(-.10,.325+.014*pulse.bass,0).multiply(back.root.scale).applyQuaternion(back.root.quaternion).add(back.root.position)
        point.y += (back.hips.position.y-.159)*back.root.scale.x
        body.position.x += (point.x-body.position.x)*ride
        body.position.z += (point.z-body.position.z)*ride
        body.position.y += (point.y-body.position.y)*Math.min(1,ride*1.7)
        body.position.y += .11*sin(PI*ride)
        body.quaternion.slerp(back.root.quaternion,ride)
        f.resident.root.position.set(site.x+body.position.x-origin.x,body.position.y,site.z+body.position.z-origin.z)
      }
    }
  }
  return { play }
}
