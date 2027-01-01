import { rng } from '../noise'
import { roles } from '../../../audio/geckoJam'
import type { Circle } from './geckoSites'

export type Spot = { x: number; z: number }
export const fanCount = (mobile: boolean) => mobile ? 11 : 17
export const bandSize = (i: number) => roles[i]==='low' ? 1.22 : roles[i]==='middle' ? 1.04 : roles[i]==='high' ? .84 : .94
export function bandSeat(i: number) {
  const a = 2*Math.PI*i/roles.length
  return { x:1.48*Math.sin(a), z:-1.48*Math.cos(a), a }
}

// The same two arcs seat the audience before and during the first dance.
export function audienceAngle(k: number, n: number) {
  const half = Math.ceil(n/2)
  return k<half ? -2.41+2.03*k/Math.max(1,half-1) : .38+2.03*(k-half)/Math.max(1,n-half-1)
}
export const audienceRadius = (i: number) => 2.69+.14*Math.sin(i*4)

const bunches = [3,3,3,2,3,3]
const dyes = [
  [1,1,1], [1.35,.84,2.95], [6.6,1.23,.44], [9,.68,.45],
  [.54,1.34,1.28], [5.4,.61,2.76], [2.85,1.35,.56],
]
export function coat(i: number, shade = 1) {
  const [r,g,b] = dyes[i % dyes.length]
  return {x:r*shade,y:g*shade,z:b*shade}
}

export interface Fan extends Spot {
  id: number; group: number; rank: number; size: number; colour: ReturnType<typeof coat>
  friends: number[]; favourite: number; style: number; phase: number
  approach: Spot; yaw: number; cushion: Spot
}
const distance = (a: Spot,b: Spot) => Math.hypot(a.x-b.x,a.z-b.z)
const seats = roles.map((_,i) => bandSeat(i))
const golden = Math.PI*(3-Math.sqrt(5))

/** Search in little families around the four large cushions. A cramped bank
 * can lose a family. Never move the first ones to accommodate a later one.
 * Test the walk in and the room for the curl behind each body. */
export function company(site: Circle, seed: number, index: number, patches: readonly Spot[]) {
  const random = rng(seed ^ Math.imul(index+1,0x82f63b78))
  const fans: Fan[] = []
  const dye = Math.floor(random()*dyes.length)
  const offset = Math.floor(random()*4)
  const free = (p: Spot, r: number) => (!site.canStand || site.canStand(site.x+p.x,site.z+p.z,r))
  let first = 0
  for (const [group,n] of bunches.entries()) {
    const start = fans.length
    const seedSeat = patches[(group+offset)%4]
    const base = Math.atan2(seedSeat.z,seedSeat.x)+(group<4 ? 0 : 1)
    const phase = random()*Math.PI*2
    for (let rank=0;rank<n;rank++) {
      const id = first+rank
      const size = id===0 ? .91 : id===1 || id===7 || id===13 ? .39 : .55+random()*.19
      const style = Math.floor(random()*4)
      const lead = fans[start]
      for (let t=0;t<96;t++) {
        const a = base+(rank===1 ? 1.32 : rank===2 ? -1.32 : 0)+t*golden
        const r = lead ? .84+.23*random()+.34*(t/96) : (id===6 ? 2.69 : 2.91)+.17*random()+.013*t
        const x = (lead?.x ?? 0)+r*Math.cos(a), z = (lead?.z ?? 0)+r*Math.sin(a)
        const d = Math.hypot(x,z)
        if (d<2.53 || d>5.1) continue
        const place = {x,z}
        if (fans.some(f=>distance(place,f)<.73*(size+f.size))) continue
        if (seats.some((s,i)=>distance(place,s)<.99*bandSize(i)+.63*size)) continue
        const yaw = Math.atan2(z,-x)+(random()-.5)*.57
        const approach = {x:-Math.cos(yaw)*size,z:Math.sin(yaw)*size}
        // Leave each neighbour's tail room for its curl. Check the
        // approach as well, so a latecomer never walks through a friend.
        if (fans.some(f=>{
          const dx=x-f.x, dz=z-f.z
          return Math.hypot(dx+.78*approach.x,dz+.78*approach.z)<.53*size+.58*f.size ||
            Math.hypot(dx-.78*f.approach.x,dz-.78*f.approach.z)<.58*size+.53*f.size
        })) continue
        if (!free(place,.9*size) || !free({x:x+approach.x,z:z+approach.z},.65*size)) continue
        let favourite = Math.floor(random()*roles.length)
        if (id===3) for (const [i,s] of seats.entries()) {
          if (distance(s,place)<distance(seats[favourite],place)) favourite = i
        }
        fans.push({ id,group,rank,size,x,z,approach,yaw,style,phase:phase+rank*.31,
          favourite,cushion:seedSeat,friends:[],colour:coat(dye+id,.86+random()*.32) })
        break
      }
    }
    if (fans.length===start+1) fans.pop()
    for (const fan of fans.slice(start)) fan.friends = fans.slice(start).filter(f=>f!==fan).map(f=>f.id)
    first += n
  }
  return fans
}
