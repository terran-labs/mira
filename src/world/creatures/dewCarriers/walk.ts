import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { smooth, type Ground } from '../worldFauna/sculpt'
import type { Morning } from './day'
import { FOOT, type Dune } from './dune'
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

export function walkingLine(site: Dune, seed: number, size: number, ground: Ground) {
  const tracks = procession(site,seed)
  let elapsed = 0, rate = 0, at = 0
  const { dx,dz } = site
  const crestHeight = ground(site.x,site.z)
  const line = tracks.map((track,i) => {
    const { crest,rest,scale,phase } = track
    const length = rest-crest
    const start = 22 + i*.58 + phase*.4
    const end = start+length/speed+1
    function route(since: number, out: Trace) {
      const time = abs(since)
      const stand = 1-smooth(time,start-3,start)
      const seated = smooth(time,end,end+2.7)
      track.place(crest+along(time-start,length),stand,seated,out)
      if (since<0) out.angle -= PI*(1-stand-seated)
    }

    const p = { x:0, z:0, angle:0 }
    const member = { ...p, y:0, scale, phase, raised:0, look:0, path,
      shiftX:0, shiftZ:0, vx:0, vz:0,
      update(dt: number, cars: readonly WorldPerson[]) {
        route(elapsed,p)
        const glance = .12*sin(at*.84+phase*17)+.045*cos(at*1.7+i)
        let look = glance, nearest = NOTICE, sx = 0, sz = 0
        for (const car of cars) {
          const x = wrapDelta(p.x,car.x,size), z = wrapDelta(p.z,car.z,size)
          const d = hypot(x,z)
          const radius = max(car.hull || car.radius || 2,hypot(car.long??0,car.beam??0))+.85
          if (d>radius+13 || abs(car.y-crestHeight)>radius+6) continue
          if (d<nearest) {
            nearest = d
            const side = z*cos(p.angle)-x*sin(p.angle)
            look = glance + .39*side/max(1,d)*(1-smooth(d,3,NOTICE))
          }
          // Leave a lane beside the projected hull. A parked car bows
          // the file on the same side for every walker, on both trips.
          const vx = car.vx??0, vz = car.vz??0, pace = hypot(vx,vz)
          let nx: number, nz: number, lead = 0
          if (pace>.6) {
            nx = -vz/pace
            nz = vx/pace
            lead = max(0,min(4,-(x*vx+z*vz)/(pace*pace)))
          } else {
            const down = wrapDelta(site.x,car.x,size)*dx + wrapDelta(site.z,car.z,size)*dz
            const cross = down<2.4
            nx = cross ? dx : -dz
            nz = cross ? dz : dx
          }
          const ahead = abs((x+lead*vx)*nz-(z+lead*vz)*nx)
          const ease = 1-smooth(ahead,radius,radius+6)
          let across = nx*x+nz*z, margin = .48
          if (pace<=.6) {
            // Move the resting circle as a whole. Pushing each member
            // to the nearest edge of a car would stack them there.
            const u = wrapDelta(site.x,car.x,size), v = wrapDelta(site.z,car.z,size)
            const down = u*dx+v*dz
            const circle = smooth(down,FOOT-6,FOOT-2)
            const centre = down<2.4 ? 0 : crossing(down)*(1-circle)
            across = u*nx+v*nz-centre
            margin += 1.48*circle
          }
          const shift = max(0,radius+margin-abs(across))*ease*(across>0 ? -1 : 1)
          sx += nx*shift
          sz += nz*shift
        }
        // A moving visitor may change course. Walk into the new gap.
        // First placement, including a late join beside a parked car,
        // already accounts for the space it occupies.
        const mx = sx-member.shiftX, mz = sz-member.shiftZ
        const k = dt<0 ? 1 : min(1,.44*dt/max(.001,hypot(mx,mz)))
        member.shiftX += mx*k
        member.shiftZ += mz*k
        member.vx = dt>0 ? mx*k/dt : 0
        member.vz = dt>0 ? mz*k/dt : 0
        member.look += (look-member.look)*(dt<0 ? 1 : 1-Math.exp(-dt*3.8))
        member.raised = 1-smooth(abs(elapsed),start-6,start-3)
        path(at,member)
        member.y = ground(member.x,member.z)+.28*scale
      },
    }
    function path(time: number, out: Trace) {
      const ahead = time-at
      route(elapsed+ahead*rate,out)
      out.x += member.shiftX+member.vx*ahead
      out.z += member.shiftZ+member.vz*ahead
    }
    return member
  })
  return { line,
    update(now: number, morning: Morning, dt: number, cars: readonly WorldPerson[]) {
      elapsed = morning.since
      rate = morning.rate
      at = now
      for (const m of line) m.update(dt,cars)
    },
    activity() {
      if (line.every(m=>m.raised>.98)) return 'Catching dew'
      if (abs(elapsed)>101) return 'Resting'
      return elapsed<0 ? 'Climbing the dune' : 'Walking down'
    },
  }
}
