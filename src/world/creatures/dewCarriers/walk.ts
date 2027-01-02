import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { smooth, type Ground } from '../worldFauna/sculpt'
import { ARRIVE, LEAVE, type Morning } from './day'
import { playerHands, standing } from './drumming'
import { COUNT, FOOT, type Dune } from './dune'
import { NOTICE } from './guide'
import type { Trace } from './motion'
import { crossing, procession } from './trail'

const speed = .33
const { abs,cos,sin,hypot,min,max,PI } = Math

/** Ease into and out of a constant pace without ever changing a
 * multiplier on absolute room time. The return follows the same path. */
function along(t: number, length: number) {
  const end = length/speed+1
  if (t<=0) return 0
  if (t>=end) return length
  if (t<1) return speed*t*t*.5
  if (end-t<1) return length-speed*(end-t)**2*.5
  return speed*(t-.5)
}

function travel(since: number) {
  return since<0 ? -since-ARRIVE : since-LEAVE
}

function clearance(car: WorldPerson) {
  return max(car.hull || car.radius || 2,hypot(car.long??0,car.beam??0))+.85
}

export function walkingLine(site: Dune, seed: number, size: number, ground: Ground) {
  const tracks = procession(site,seed)
  let elapsed = 0, rate = 0, at = 0, downbeat = -Infinity
  const { dx,dz,hand=1 } = site
  const crestHeight = ground(site.x,site.z)
  // Compute a fixed detour once per parked hull. It is known for the
  // entire step, including a visitor joining on the bend.
  const parked: {x:number; z:number; nx:number; nz:number; shift:number; radius:number}[] = []
  let count = 0
  function lanes(cars: readonly WorldPerson[]) {
    count = 0
    for (const car of cars) {
      if (hypot(car.vx??0,car.vz??0)>.6) continue
      const radius = clearance(car)
      const x = wrapDelta(site.x,car.x,size), z = wrapDelta(site.z,car.z,size)
      if (hypot(x,z)>radius+26 || abs(car.y-crestHeight)>radius+6) continue
      const down = x*dx+z*dz
      const nx = down<2.4 ? dx : -dz, nz = down<2.4 ? dz : dx
      // Move the circle together so two neighbours cannot be pressed
      // into each other at the edge of a vehicle.
      const circle = smooth(down,FOOT-6,FOOT-2)
      const centre = down<2.4 ? 0 : hand*crossing(down)*(1-circle)
      const across = x*nx+z*nz-centre
      const shift = max(0,radius+.48+1.48*circle-abs(across))*(across>0 ? -1 : 1)
      if (!shift) continue
      const gap = parked[count++] ??= { x:0,z:0,nx:0,nz:0,radius:0,shift:0 }
      gap.x = x+site.x
      gap.z = z+site.z
      gap.nx = nx
      gap.nz = nz
      gap.shift = shift
      gap.radius = radius
    }
  }
  function bow(out: Trace) {
    for (let i=0; i<count; i++) {
      const g = parked[i]
      const d = abs((out.x-g.x)*g.nz-(out.z-g.z)*g.nx)
      const shift = g.shift*(1-smooth(d,g.radius,g.radius+6))
      out.x += g.nx*shift
      out.z += g.nz*shift
    }
  }
  const line = tracks.map((track,i) => {
    const { crest,rest,scale,phase } = track
    const seat = (i*3 + (seed>>>0))%COUNT
    const playing = playerHands(i)
    const length = rest-crest
    const start = i*.58 + phase*.4
    const end = start+length/speed+1
    function route(since: number, out: Trace) {
      const time = travel(since)
      const stand = 1-smooth(time,start-3,start)
      const seated = smooth(time,end,end+2.7)
      track.place(crest+along(time-start,length),stand,seated,out)
      if (since<0) out.angle -= hand*PI*(1-stand-seated)
    }

    function settle(time: number, since: number) {
      const quiet = (time+seat*18)%(COUNT*18)
      return smooth(travel(since),87,94)*smooth(quiet,0,4)*(1-smooth(quiet,45,49))*(1-standing(i,time-downbeat))
    }

    let shiftX = 0, shiftZ = 0, vx = 0, vz = 0, sidestep = 0
    let parkedX = 0, parkedZ = 0, distance = NOTICE, turn = 0
    let seeded = false, carry = 0
    const member = { x:0, y:0, z:0, angle:0, scale, phase, raised:0, look:0, lift:0, rest:0, path, hands:playing.hands,
      seed(x: number, z: number, age: number) {
        shiftX = x
        shiftZ = z
        seeded = true
        carry = max(0, min(1, age))
      },
      offset() {
        return { x:shiftX, z:shiftZ, active:hypot(shiftX-parkedX,shiftZ-parkedZ)>.005 || hypot(vx,vz)>.005 }
      },
      update(dt: number, cars: readonly WorldPerson[]) {
        route(elapsed,member)
        const { x:baseX,z:baseZ } = member
        bow(member)
        parkedX = member.x-baseX
        parkedZ = member.z-baseZ
        let sx = parkedX, sz = parkedZ
        for (const car of cars) {
          const x = wrapDelta(baseX,car.x,size), z = wrapDelta(baseZ,car.z,size)
          const d = hypot(x,z)
          const radius = clearance(car)
          if (d>radius+13 || abs(car.y-crestHeight)>radius+6) continue
          const vx = car.vx??0, vz = car.vz??0, pace = hypot(vx,vz)
          if (pace<=.6) continue
          const nx = -vz/pace, nz = vx/pace
          const along = x*nz-z*nx
          const ahead = max(0,along,-along-6*pace)
          const across = nx*x+nz*z
          const ease = 1-smooth(ahead,radius,radius+6)
          // Open an aisle. Taking every neighbour to the exact edge
          // of the lane would put several pairs of feet on one spot.
          const width = (car.beam || car.radius || 2)+.64
          let give = width*(1-smooth(abs(across),.45,.45+7*width))
          // At the crest a broad sideways shove can send the last walker
          // over the lip. Open just enough space for each neighbour between
          // this carrier and the lane, leaving the outer feet on firm sand.
          const normal = hand*(nz*dx-nx*dz)
          if (abs(normal)>.7 && travel(elapsed)<start) {
            let inside = 0
            for (const other of tracks) {
              const offset = (other.crest-crest)*normal
              if (offset*across>0 && abs(offset)<abs(across)) inside++
            }
            const room = max(0,width+.64*inside-abs(across))
            const onCrest = smooth(abs(normal),.7,.95)*smooth(start-travel(elapsed),0,3)
            give += (room-give)*onCrest
          }
          const shift = give*ease*(across>0 ? -1 : 1)
          sx += nx*shift
          sz += nz*shift
        }
        // A moving visitor may change course. Walk into the new gap.
        // First placement, including a late join beside a parked car,
        // already accounts for the space it occupies. When a late joiner
        // carries the room's current sidesteps (#1968), start from those
        // and advance by the short age of the snapshot instead of jumping
        // straight to the far side of the gap.
        const mx = sx-shiftX, mz = sz-shiftZ
        const dist = hypot(mx,mz)
        const step = dt<0 ? (seeded ? carry : -1) : dt
        seeded = false
        const k = step<0 ? 1 : step===0 ? 0 : min(1,.44*step/max(.001,dist))
        shiftX += mx*k
        shiftZ += mz*k
        const pace = step>0 && k<1 ? k/step : (step===0 && dist>.001 ? .44/dist : 0)
        vx = mx*pace
        vz = mz*pace
        // Count the distance actually walked into the gap, including
        // the last fraction of a step. A fixed detour is part of the path.
        if (dt>0 && (k<1 || !(parkedX || parkedZ))) sidestep += hypot(mx,mz)*k
        member.raised = 1-smooth(travel(elapsed),start-6,start-3)
        // Two or three neighbours take their weight off their feet.
        // Everybody rises before the first one turns for the climb.
        member.rest = settle(at,elapsed)
        playing.play(at-downbeat)
        // The current route is already known. Only sample it again for
        // the earlier and later footprints requested by the rig.
        member.x = baseX+shiftX
        member.z = baseZ+shiftZ
        member.y = ground(member.x,member.z)+.28*scale
        // Use the actual place after making room. A car behind a shell
        // is better seen by the neighbour facing it across the circle.
        distance = NOTICE
        for (const car of cars) {
          const x = wrapDelta(member.x,car.x,size), z = wrapDelta(member.z,car.z,size)
          const d = hypot(x,z)
          if (d>=distance || abs(car.y-member.y)>4) continue
          const c = cos(member.angle), s = sin(member.angle)
          const yaw = Math.atan2(z*c-x*s,x*c+z*s)
          if (abs(yaw)>2.24) continue
          distance = d
          turn = max(-.85,min(.85,yaw))
        }
        return playing.attention()>.5 ? NOTICE : distance
      },
      watch(rank: number, dt: number) {
        // Neighbours take turns watching for a few seconds. Room time
        // keeps the handover the same for someone who just arrived.
        const t = (at+rank*4.5)%9
        const attention = rank<2 ? smooth(t,0,1.15)*(1-smooth(t,4.1,5.6))*(1-smooth(distance,5.5,NOTICE)) : 0
        const glance = .12*sin(at*.84+phase*17)+.045*cos(at*1.7+i)
        const ease = dt<0 ? 1 : 1-Math.exp(-dt*3.8)
        member.lift += (attention-member.lift)*ease
        member.look += (glance+(turn-glance)*attention-member.look)*ease
      },
    }
    function path(time: number, out: Trace, footprint = false) {
      const ahead = time-at
      const since = elapsed+ahead*rate
      route(since,out)
      out.tuck = settle(time,since)
      bow(out)
      // Only the body's weight shift needs instantaneous velocity.
      // Projecting it into a footprint reverses the lead in one frame
      // when a driver steers across the file or comes to a stop.
      if (footprint) {
        out.sidestep = sidestep
        out.offset = hypot(shiftX-parkedX,shiftZ-parkedZ)
      }
      out.x += shiftX+(footprint ? 0 : vx*ahead)-parkedX
      out.z += shiftZ+(footprint ? 0 : vz*ahead)-parkedZ
    }
    return member
  })
  return { line,
    adopt(shifts: readonly number[], age = 0) {
      if (shifts.length < COUNT * 2) return
      for (let i = 0; i < COUNT; i++) line[i].seed(shifts[i * 2], shifts[i * 2 + 1], age)
    },
    sidesteps(out: number[] = new Array<number>(COUNT * 2)) {
      let active = false
      for (let i = 0; i < COUNT; i++) {
        const s = line[i].offset()
        out[i * 2] = s.x
        out[i * 2 + 1] = s.z
        if (s.active) active = true
      }
      return { active, shifts: out }
    },
    hasMovingVehicle(cars: readonly WorldPerson[], owns: (id: number) => boolean) {
      for (const car of cars) {
        if (!owns(car.id)) continue
        if (hypot(car.vx ?? 0, car.vz ?? 0) <= .6) continue
        const radius = clearance(car)
        if (abs(car.y - crestHeight) > radius + 6) continue
        const x = wrapDelta(site.x, car.x, size), z = wrapDelta(site.z, car.z, size)
        if (hypot(x, z) <= radius + 32) return true
      }
      return false
    },
    update(now: number, morning: Morning, dt: number, cars: readonly WorldPerson[], start = -Infinity) {
      downbeat = start
      elapsed = morning.since
      rate = morning.rate
      at = now
      lanes(cars)
      let nearest = NOTICE, next = NOTICE
      let first, second
      for (const m of line) {
        const d = m.update(dt,cars)
        if (d<nearest) {
          next = nearest
          second = first
          nearest = d
          first = m
        } else if (d<next) {
          next = d
          second = m
        }
      }
      for (const m of line) m.watch(m===first ? 0 : m===second ? 1 : 2,dt)
    },
    activity() {
      if (line.every(m=>m.raised>.98)) return 'Catching dew'
      if (travel(elapsed)>87) return 'Resting'
      return elapsed<0 ? 'Climbing the dune' : 'Walking down'
    },
  }
}
