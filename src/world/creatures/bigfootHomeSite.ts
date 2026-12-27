/** A home belongs to the stand. Nothing here depends on the time, camera or graphics level. */
import type { Giant } from './bigfootGrove'
import type { BigfootTrail } from './bigfootTrail'
import type { CreaturePath } from './plan'

type Point = { x: number; z: number }
type Position = Point & { y: number }
export type HomeDisc = Point & { radius: number; low?: boolean }
export type Facing = Position & { dx: number; dz: number }
export interface BigfootHomeSite {
  hollow?: Facing & { tree: Giant }
  log: Facing
  stand: Position
  pond?: Position & { radius: number }
  plants: Facing[]
  solids: HomeDisc[]
}

const gap = (a: Point, b: Point) => Math.hypot(a.x-b.x, a.z-b.z)
const step = (p: Point, dx: number, dz: number, along: number, side = 0) =>
  ({ x: p.x + dx*along - dz*side, z: p.z + dz*along + dx*side })
const disc = (p: Point, radius: number, low = true): HomeDisc => ({ x: p.x, z: p.z, radius, low })

/** Test the whole walk. Samples in the middle of a long straight are as
 * important as its ends. The half sample of slack covers a curved step. */
function besidePath(path: CreaturePath, p: HomeDisc, room: number) {
  const stride = Math.max(1, Math.floor(.45/path.ds))
  const r2 = (room + p.radius + stride*path.ds/2)**2
  for (let i = 0; i < path.n; i += stride) {
    if ((path.x[i]-p.x)**2 + (path.z[i]-p.z)**2 < r2) return false
  }
  return (path.x[path.n-1]-p.x)**2 + (path.z[path.n-1]-p.z)**2 >= r2
}

/** Use the ground under the rim as well as the middle. The horizontal
 * water must clear the uphill bank without a dam on the downhill side. */
function levels(p: Point, r: number, ground: (x: number, z: number) => number) {
  let high = ground(p.x,p.z), low = high
  for (let i = 0; i < 32; i++) {
    const a = i*Math.PI/16
    for (const f of [1, .67, .33]) {
      const y = ground(p.x + f*r*Math.cos(a), p.z + f*r*Math.sin(a))
      low = Math.min(low,y)
      high = Math.max(high,y)
    }
  }
  return { high, rise: high-low }
}

export function* bigfootHomeSite(trail: BigfootTrail): Generator<void, BigfootHomeSite | undefined> {
  const { world, group, member } = trail, { ground } = world
  const paths = trail.redwoods ? trail.paths : member.legs.map(l => l.path)
  const home = group.stops[0], room = member.spec.species.radius
  const seated = (p: Point): Position => ({ x:p.x, z:p.z, y:ground(p.x,p.z) })
  const solids: HomeDisc[] = []
  const clear = (p: HomeDisc) => (world.clear?.(p.x,p.z,p.radius) ?? true)
    && solids.every(q => gap(p,q) > p.radius + q.radius)
    && paths.every(path => besidePath(path,p,room))

  // The existing living stem is the back wall. Two great roots reach
  // around the bed, opening towards the place where he already rests.
  function* door() {
    for (const tree of trail.redwoods ?? []) {
      const d = gap(home,tree)
      if (d > 22) break
      const facing = Math.atan2(home.z-tree.z,home.x-tree.x)
      // Tuck the back of the bed between the buttresses. A footpath
      // beside one jamb need not rule out the whole tree.
      for (const turn of [0,1,-1,2,-2,3,-3,4,-4]) {
        yield
        const a = facing + turn*Math.PI/16, dx = Math.cos(a), dz = Math.sin(a)
        const foot = step(tree,dx,dz,tree.radius+1.18)
        const cheeks = [-1.32,-.66,0,.66,1.32].map(side => disc(step(foot,dx,dz,0,side),.74,false))
        if (!cheeks.every(clear)) continue
        const floor = levels(foot,1.85,ground)
        if (floor.rise > 1.1) continue
        solids.push(...cheeks)
        return { ...foot, y: floor.high+.06, dx, dz, tree }
      }
    }
  }
  const hollow = yield* door()

  // Rest and patrol stops first. If the trees enclose both, try beside
  // the existing route. Always leave him the drum, even without a pool.
  function* banks() {
    yield home
    yield group.stops[1]
    for (const path of paths) {
      for (let i=0; i<path.n; i+=Math.ceil(2/path.ds)) {
        const p = { x:path.x[i], z:path.z[i] }
        if (gap(p,home) < 32) yield p
      }
    }
  }
  type Bank = Pick<BigfootHomeSite, 'log' | 'pond' | 'stand'> & { feet: HomeDisc[]; score: number }
  function* drum() {
    let best: Bank | undefined
    for (const stand of banks()) {
      const walk = gap(home,stand)
      if (best && walk > best.score) continue
      for (let i=0; i<32; i++) {
        if (i%4 === 0) yield
        const a = i*Math.PI/16, dx = Math.cos(a), dz = Math.sin(a)
        const log = { ...seated(step(stand,dx,dz,1.73)), dx, dz }
        const feet = [-1.12,-.56,0,.56,1.12].map(side => disc(step(log,dx,dz,0,side),.61))
        if (!feet.every(clear)) continue
        const ends = feet.map(p => ground(p.x,p.z))
        if (Math.max(...ends) - Math.min(...ends) > .52) continue
        if (!best) best = { log, feet, stand:seated(stand), score:Infinity }
        for (const radius of [4.2, 3.35, 2.5, 1.8]) {
          const cost = walk + (4.2-radius)*9
          if (cost >= best.score) break
          // The bank can curve round either broken end of the log.
          for (const side of [0,1.9,-1.9,3.8,-3.8]) {
            const p = step(log,dx,dz,radius+1.46,side), rim = disc(p,radius+.76)
            if (!clear(rim)) continue
            const { high, rise } = levels(p,radius,ground)
            if (rise > .88) continue
            const score = cost + rise*5 + Math.abs(side)*.65
            if (score >= best.score) continue
            best = { log, stand:seated(stand), feet:[...feet,rim], pond:{ ...p, y:high+.11, radius }, score }
          }
        }
      }
    }
    return best
  }
  const bank = yield* drum()
  if (!bank) return
  solids.push(...bank.feet)
  // Plant from the path, one long arm to either side of a footfall.
  const plants: Facing[] = []
  for (const path of paths) {
    for (let i=path.n-1; i>=0 && plants.length<3; i-=Math.ceil(.75/path.ds)) {
      yield
      for (const sign of [1,-1]) {
        const dx = sign*path.hz[i], dz = -sign*path.hx[i]
        const p = step({ x:path.x[i], z:path.z[i] },dx,dz,1.62)
        const roots = disc(p,.5)
        if (!clear(roots) || plants.some(q => gap(p,q)<4)) continue
        if (levels(p,.45,ground).rise > .28) continue
        plants.push({ ...seated(p), dx, dz })
        solids.push(roots)
        break
      }
    }
  }
  // The clocked walks were checked above. Apply the same test to all
  // future walks off the route, including a visit proposed by a peer.
  const grid = group.grid
  if (grid) {
    const terrain = grid.clearPath
    grid.clearPath = (path,r) => (terrain?.(path,r) ?? true) && solids.every(p => besidePath(path,p,r))
  }
  return { hollow, log:bank.log, stand:bank.stand, pond:bank.pond, plants, solids }
}
