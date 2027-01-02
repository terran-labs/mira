/** Look back from Spoketown for a safe landing on the canyon floor or rim (#1806). */
import { MAX_WORLD_VEHICLES } from '../../../shared/params'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { drain } from '../../core/sliced'
import { laneDrives } from '../architecture/siteFootprint'
import { curveParam } from '../curveParam'
import { CHASE_STAND } from '../../core/chaseStand'
import { destinations } from '../riftTraffic/sites'
import type { Point } from '../riftTraffic/tracks'
import { length2D } from './noise'
import { slotsWithin } from './arrivalSlots'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { lavaSurfaceAt } from './lava'
import { layMarsSites } from './marsSites'
import { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'
import { hasMarsOceans } from './settings'
import { HUMAN_CLEAR_RADIUS, SPAWN_CLEARANCE, type SpawnSpot } from './spawn'

export type RiftStart = SpawnSpot & { axis: number; beside: { x: number; z: number }[] }

// The triangular grid has a 7/3 m pitch. Its squared distances are whole
// multiples of 1/9 m². Recover that integer after rotation and wrapping so
// different trig rounding cannot move a driver to a different row.
export function riftSlotsOverlap(dx: number, dz: number): boolean {
  return Math.floor(9 * (dx * dx + dz * dz) + .5) < 9 * HUMAN_CLEAR_RADIUS ** 2
}

type View = Point & { dx: number; dz: number; d: number; score: number; turn: number }
type Height = (x: number, z: number) => number

// Same tyre footprint as standsLevel. Compare squared slopes so the
// admission of a seat never depends on an engine's rounding of hypot.
function level(h: Height, x: number, z: number, y: number) {
  const a = h(x + 1,z) - y, b = h(x,z + 1) - y
  if (a*a+b*b > .01) return false
  const l = h(x-3,z), r = h(x+3,z), f = h(x,z-3), t = h(x,z+3)
  const low = Math.min(y,l,r,f,t), high = Math.max(y,l,r,f,t)
  if (high - low >= .4) return false
  const nw = h(x-2,z-2), ne = h(x+2,z-2), sw = h(x-2,z+2), se = h(x+2,z+2)
  return Math.max(high,nw,ne,sw,se) - Math.min(low,nw,ne,sw,se) < .4
}

export function riftLanding(data: TerrainData, sea: number) {
  return surveyRift(data, sea).next().value?.start
}

export function* surveyRift(data: TerrainData, sea: number) {
  if (!hasMarsOceans(data.settings) || data.shaped || data.built?.length) return
  const { size } = data, ground = new HeightSampler(data)
  const h = (x: number, z: number) => ground.heightAt(x,z)
  const busy = structuralOccupancy({...data, spaceBases: []})
  const rocks = (data.settings.marsButtes ?? 1) > 0 ? drain(layMarsSites(data, ground)) : []
  const stones = [...rocks, ...data.marsRocks ?? []]
  for (const r of stones) busy.register({ category: 'stone', x: r.x, z: r.z, radius: r.radius, clearance: 0 })
  // Alternative junctions share route cells and terrace vertices. Only
  // the reservations on the original ground can be reused. The driver's
  // seats and the temporary grade are checked separately on every pass.
  const cells = size / 4
  const tested = new Uint8Array(cells * cells)
  function blocked(x: number, z: number, r: number, site = false, fill = false) {
    x = wrapCoord(x, size)
    z = wrapCoord(z, size)
    if (!site && size % 8 === 0 && x % 4 === 0 && z % 4 === 0 && (r===1 || r===9 || r===12)) {
      const index = (x+size/2)/4 + (z+size/2)/4 * cells
      // Two bits per query: blocked, free, or neither if untested.
      const bit = r===1 ? (fill ? 4 : 1) : r===9 ? 16 : 64
      if (!(tested[index] & (bit*3))) tested[index] |= probe(x,z,r,site,fill) ? bit : bit*2
      return !!(tested[index] & bit)
    }
    return probe(x,z,r,site,fill)
  }
  function probe(x:number,z:number,r:number,site:boolean,fill:boolean) {
    return busy.overlaps(x,z,r,0,site) || nearCavern(data,x,z,r) ||
      h(x,z) < lavaSurfaceAt(data.lava,x,z,fill ? -Infinity : sea) + (site ? 5 : 1)
  }

  const inv = 2 * Math.sqrt(Math.PI) * curveParam.value / size
  // Compare apparent slopes from the chase camera on the curved planet.
  // Short arcs only. Expand the radial drop and horizontal run directly,
  // so candidate ordering uses only operations shared across engines.
  function slope(eye: number, d: number, height: number) {
    const t = d * inv, q = t*t, scale = 1 + height * inv
    const drop = scale * d * t * (.5 - q / 24 + q*q / 720)
    return (height - eye - drop) / (scale * d * (1 - q / 6 + q*q / 120))
  }

  // Test the nearest outer rail, including its bank and a little headroom.
  // A resting 80 degree chase view pitched down 11 degrees leaves 27
  // degrees above the horizon after the two degree framing allowance.
  // Use 26 here to cover the slight yaw and the rounded camera setback.
  function framed(eye: number, d: number, base: number, rise = 126) {
    return slope(eye, d + CHASE_STAND.behind - 105, base + 12 + rise + 8) < .48773258856586144
  }

  function opening(read: Height, p: View, town: Point, surveyStride = 0) {
    const {x,z,dx,dz,d} = p
    const eye = read(x,z) + CHASE_STAND.up, run = d + CHASE_STAND.behind
    const offset = p.turn * CHASE_STAND.behind
    const cx = x - dx * CHASE_STAND.behind + offset * dz
    const cz = z - dz * CHASE_STAND.behind - offset * dx
    // Aim below the crown and into the upper turn on each side of it.
    const top = read(town.x,town.z) + 84
    let gap = 1
    for (const side of [0,-54,54]) {
      const across = side + offset
      const len = length2D(run, across), u = (run*dx - across*dz)/len, v = (run*dz + across*dx)/len
      const target = slope(eye,len,top)
      for (let i = 2; i < len; i += surveyStride || 2) {
        const wall = slope(eye,i,read(cx+u*i,cz+v*i))
        if (wall >= target) return 0
        gap = Math.min(gap,target-wall)
      }
      // Rock occlusion is a veto, never part of the score. Only trace
      // those rays once this landing has risen to the top of the list.
      if (surveyStride) continue
      for (const rock of stones) {
        const a = wrapDelta(cx,rock.x,size), b = wrapDelta(cz,rock.z,size), along = a*u+b*v
        if (along <= 0 || along >= len || Math.abs(a*v-b*u) > rock.radius) continue
        if (slope(eye,Math.max(1,along-rock.radius),'topY' in rock ? rock.topY : rock.y+rock.sy) >= target) return 0
      }
    }
    return gap
  }

  // A drum is about 150 m from the hub. Probe the near shoulders at
  // mid-wall height, without asking the town to build every possible house.
  function homes(p: View, base: number) {
    const eye=h(p.x,p.z)+CHASE_STAND.up
    let count=0
    for (const side of [-80,80]) {
      const run=p.d-125, len=length2D(run,side)
      const u=(run*p.dx-side*p.dz)/len, v=(run*p.dz+side*p.dx)/len
      const angle=slope(eye,len,base+12)
      let i=8
      for (;i<len;i+=8) if(slope(eye,i,h(p.x+u*i,p.z+v*i))>=angle)break
      if(i>=len)count++
    }
    return count
  }

  function flank(p: View, sign: number) {
    let peak = 0
    const eye = h(p.x,p.z) + CHASE_STAND.up
    for (const side of [.35,.65,1]) {
      const n = length2D(1,side), u = (p.dx-sign*side*p.dz)/n, v = (p.dz+sign*side*p.dx)/n
      for (let i=32; i<=140; i+=8) peak = Math.max(peak,slope(eye,i,h(p.x+u*i,p.z+v*i)))
    }
    return Math.min(peak,.8)
  }

  const slots = slotsWithin(3*48).map(p => ({ x: p.x/3, z: p.z/3 })).filter(p => !riftSlotsOverlap(p.x,p.z))
  function places(p: View) {
    const beside: Point[] = [], centre = h(p.x,p.z)
    for (const offset of slots) {
      const u = -offset.x*p.dz - offset.z*p.dx, v = -offset.z*p.dz + offset.x*p.dx, d = length2D(u,v)
      if (!beside.length && d < 8.08) continue
      const x = wrapCoord(p.x+u,size), z = wrapCoord(p.z+v,size), y = h(x,z)
      if (Math.abs(y-centre) > Math.max(1.5,d/8) || !level(h,x,z,y)
        || beside.some(q => riftSlotsOverlap(wrapDelta(q.x,x,size),wrapDelta(q.z,z,size)))
        || blocked(x,z,8,true) || !laneDrives(h,p,-u/d,-v/d,d)) continue
      beside.push({ x,z })
      if (beside.length === MAX_WORLD_VEHICLES-1) return beside
    }
  }

  // Estimate the work along the straight route from the junction. Keep
  // the best view on a surveyed road. Else favour low, dry passes where
  // the two lanes can fan out without doubling back through the seats.
  function roadCost(p: View, port: Point, span: number) {
    const { x,z,dx,dz } = p
    const turn = (wrapDelta(x,port.x,size)*dx + wrapDelta(z,port.z,size)*dz)/span
    const mx = x+dx*80, mz = z+dz*80
    const u = wrapDelta(mx,port.x,size), v = wrapDelta(mz,port.z,size)
    const run = length2D(u,v)
    let cost = run/300 + Math.abs(turn-.1), last = h(mx,mz)
    for (let l=32; l<run; l+=32) {
      const height = h(mx+u*l/run,mz+v*l/run)
      cost += Math.abs(height-last)*.025 + (height<=sea ? 1 : 0)
      last = height
    }
    return cost
  }

  // Neighbouring exits often repeat a failed pass over the same ridge.
  // Try direct approaches in other valleys before grading all the bends.
  const reserved = (x: number,z: number,r: number) => blocked(x,z,r,true)
  // Different grids can return nearly the same crossing. Once a cut
  // fails at the wheels or the seats, survey a different corridor.
  // The final fine search still considers every candidate.
  const cuts: { start: Point; town: Point; port: Point }[] = []
  const nearby = (a: Point, b: Point) =>
    length2D(wrapDelta(a.x,b.x,size),wrapDelta(a.z,b.z,size)) < 64
  // A finer survey revisits many of the same footprints on unchanged ground.
  const clearance=new Uint8Array((Math.floor(size/4)+1)**2)
  for (const step of [24,48,16,40,28,20,36,4]) {
    // Try independent shelves before probing every four metres. On
    // both final grids the common eight metre stride can miss the only
    // usable approach, even where the town and port already fit.
    const thorough = step === 36 || step === 4
    let attempts = 0
    const surveyStride = step === 24 || step === 48 || step === 16 ? 2 : 8
    for (const destination of destinations(data,ground,reserved,step,clearance)) {
      const {town,ports,surveyed} = destination
      const approach = 'approach' in destination ? destination.approach : undefined
      const choices: (View & {port:Point})[] = []
      const base=h(town.x,town.z)
      const reach=step===24 ? 336 : 376
      const stride=thorough ? 4 : 8
      const u = approach ? wrapDelta(approach.x,town.x,size) : undefined
      const v = approach ? wrapDelta(approach.z,town.z,size) : undefined
      for (let i = u ?? -reach; i <= (u ?? reach); i += stride) for (let j = v ?? -reach; j <= (v ?? reach); j += stride) {
        const d = length2D(i,j)
        if (d < 244 || d > reach) continue
        const x = wrapCoord(town.x-i,size), z = wrapCoord(town.z-j,size), y = h(x,z)
        if (y <= sea+.5 || !framed(y+CHASE_STAND.up,d,base) || !level(h,x,z,y) || blocked(x,z,8,true)) continue
        const dx = i/d, dz = j/d, p = { x,z,dx,dz,d,score:0,turn:0 }
        if (!laneDrives(h,p,-dx,-dz,56)) continue
        // On the coarse pass try the next valley before accepting a
        // skyline with both residential shoulders behind the ground.
        const homesInView = homes(p,base)
        if (step === 24 && !surveyed && !homesInView) continue
        const gap = opening(h,p,town,surveyStride)
        if (!gap) continue
        const left = flank(p,-1), right = flank(p,1)
        // One multiplayer heading for both screens. Keep the road and
        // parking axis unchanged, but steer 4.5 degrees to the open side.
        p.turn = (left<right ? -1 : 1) * .07845909572784494
        // The opening clock is local afternoon. Favour a view away from
        // the western sun when the walls and clearance are comparable.
        const glare = Math.max(0,-dx-.85)
        p.score = 2*Math.min(left,right) + Math.max(left,right) + 3*Math.min(gap,.16) + .34*homesInView - Math.abs(d-300)*.002 - glare
        for (const port of ports) {
          const a=wrapDelta(x,port.x,size), b=wrapDelta(z,port.z,size), span=length2D(a,b)
          if (span<400 || span>1200) continue
          const cost = surveyed ? 0 : roadCost(p,port,span)
          choices.push({ ...p, port, score: p.score-cost })
        }
      }
      choices.sort((a,b) => b.score-a.score)
      let longDetour = false
      const tried: typeof choices = []
      for (const p of choices) {
        const { x,z,dx,dz } = p
        // Moving one cell rarely changes the pass the road must take.
        if (tried.some(q => thorough ? length2D(p.x-q.x,p.z-q.z)<24 && nearby(p.port,q.port) : nearby(p,q))) continue
        if (!thorough && cuts.some(q => nearby(p,q.start) && nearby(town,q.town) && nearby(p.port,q.port))) continue
        let clear = true
        for (let l = -10; l <= 56; l += 2) {
          if (blocked(x+l*dx,z+l*dz,2)) { clear = false; break }
        }
        // Recheck the same axis used for ranking. The final heading is
        // checked separately against the graded ground in valid().
        if (!clear || !opening(h,{...p,turn:0},town)) continue
        const port = p.port
        const beside = places(p)
        if (!beside) continue
        const approaches = thorough ? 4 : surveyed ? 2 : 1
        // Convert to an angle only for the spawn pose. The route and the
        // parking grid use the surveyed direction, never its round trip.
        const facing = (turn:number) => ({
          x: dx*.996917333733128 - dz*turn, z: dz*.996917333733128 + dx*turn,
        })
        const safe = (v:Point) => {
          if (!laneDrives(h,p,-v.x,-v.z,45)) return false
          for (let l=-10; l<=48; l+=2) if (blocked(x+l*v.x,z+l*v.z,2)) return false
          return true
        }
        let view=facing(p.turn)
        if (!safe(view)) {
          p.turn=-p.turn
          view=facing(p.turn)
          if (!safe(view)) continue
        }
        const heading = Math.atan2(-view.x,-view.z)
        const start: RiftStart = { x,z,y:h(x,z)+SPAWN_CLEARANCE,heading,axis:Math.atan2(-dx,-dz),beside }
        const seats = [p,...beside]
        const valid = (check: HeightSampler, rise?:number) => {
          // Keep looking nearby on short dry passes. A deficit of three
          // costs as much as 900 m of level road in the survey above.
          longDetour = p.score < -3
          const read = (a: number,b: number) => check.heightAt(a,b)
          return framed(read(x,z)+CHASE_STAND.up,p.d,read(town.x,town.z),rise) &&
            laneDrives(read,p,-view.x,-view.z,45) && laneDrives(read,p,-dx,-dz,45) && opening(read,p,town) > 0 &&
            seats.every(q => read(q.x,q.z) === h(q.x,q.z) && level(read,q.x,q.z,h(q.x,q.z)))
        }
        // Keep four degrees clear above the bank in the resting chase
        // camera. Project onto the yawed view and compare with tan(25°).
        const inFrame=(a:number,y:number,b:number)=>{
          const u=wrapDelta(x,a,size)+view.x*CHASE_STAND.behind
          const v=wrapDelta(z,b,size)+view.z*CHASE_STAND.behind
          const distance=length2D(u,v)
          return slope(h(x,z)+CHASE_STAND.up,distance,y)*distance < .46630765815*(view.x*u+view.z*v)
        }
        const site = { start,dx,dz,town,port,rocks,blocked,valid,inFrame,approaches,shortExit:step===48,graded:false }
        yield site
        if (site.graded && !thorough) cuts.push({start,town,port})
        attempts++
        tried.push(p)
        if (tried.length === (thorough ? 12 : approaches)) break
      }
      // If a long graded road spoils the view or seats, change valleys
      // before cutting another approach on the same pass.
      if (!thorough && ((step===24 && longDetour) || attempts>=5)) break
    }
  }
}
