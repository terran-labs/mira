/** A home belongs to the stand. Nothing here depends on the time, camera or graphics level. */
import { wrapDelta } from '../../../shared/wrap'
import { SPECIES, TREE_STRIDE } from '../terrain/forest'
import { freshwaterLakesOf } from '../terrain/forestLayout'
import { stemCircle, stems } from '../terrain/forestWood'
import type { TerrainData } from '../terrain/generate'
import { hash2 } from '../terrain/noise'
import type { Giant } from './bigfootGrove'
import { crownRadius, type BigfootTrail } from './bigfootTrail'
import type { CreatureLeg, CreaturePath } from './plan'
import { homeWalk, shelfPosition } from './bigfootHomeWalk'

type RoundTrip = readonly [CreatureLeg,CreatureLeg]

type Point = { x: number; z: number }
type Position = Point & { y: number }
export type HomeDisc = Point & { radius: number; low?: boolean }
export type Facing = Position & { dx: number; dz: number }
/** Half the solid doorway. Keep its full width clear until the back of
 * even a seven metre truck has passed the threshold. */
export const DOOR_HALF_WIDTH = 1.78
const EXIT_LENGTH = 8
export interface BigfootHomeSite {
  hollow?: Facing & { tree: Giant; skirt: HomeDisc; cheeks: HomeDisc[]; approach: Position }
  shelfWalk?: RoundTrip
  logWalk?: RoundTrip
  log: Facing
  stand: Position
  shore?: Position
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

/** The outline of a lake is only a search bound. Use the first submerged
 * ground inside it. Along a stream check the drawn water against the bed. */
function* shoreBy(tree: Point, data: TerrainData, ground: (x:number,z:number)=>number,
  waterAt?: (x:number,z:number)=>number) {
  let best: Position | undefined, reach = 40
  const local = (p: Point) => ({
    x:tree.x+wrapDelta(tree.x,p.x,data.size), z:tree.z+wrapDelta(tree.z,p.z,data.size),
  })
  for (const lake of freshwaterLakesOf(data)) {
    const centre = local(lake)
    if (gap(tree,centre)>reach+lake.radius) continue
    const face = Math.atan2(centre.z-tree.z,centre.x-tree.x)
    for (let i=-6;i<=6;i++) {
      const a = face+i*Math.PI/14
      for (let d=3; d<=reach; d++) {
        const p = step(tree,Math.cos(a),Math.sin(a),d)
        if (gap(p,centre)>=lake.radius || ground(p.x,p.z)>=lake.elevation-.1) continue
        best = { ...p,y:lake.elevation }
        reach = d
        break
      }
      yield
    }
  }
  if (waterAt) for (const river of data.lava.rivers) {
    for (let i=0;i<river.points.length;i++) {
      if (i%128===0) yield
      const p = local(river.points[i]), d = gap(p,tree)
      if (d>reach) continue
      const y = waterAt(p.x,p.z)
      if (!(y>ground(p.x,p.z)+.04)) continue
      best = { ...p,y }
      reach = d
    }
  }
  return best
}

// A trunk can miss the drive by metres and still put a bough across the
// windscreen. Gather the whole low canopy once, including wrapped neighbours.
function* nearCrowns({ trees, treeOriginalSlots, size, seed }: TerrainData, home: Point) {
  const crowns: HomeDisc[] = []
  for (let i=0;i<trees.length;i+=TREE_STRIDE) {
    if (i%(512*TREE_STRIDE)===0) yield
    const x = wrapDelta(home.x,trees[i],size), z = wrapDelta(home.z,trees[i+2],size)
    if (x*x+z*z>72*72) continue
    const kind = trees[i+4], scale = trees[i+3]
    const slot = treeOriginalSlots?.[i/TREE_STRIDE] ?? i/TREE_STRIDE
    const girth = stems[kind] ? stemCircle(kind,scale,hash2(slot,7,seed),true).girth : scale
    // The grown redwoods carry their boughs above the six metre clearance.
    const radius = kind===SPECIES.redwood ? 3.1*girth
      : kind===SPECIES.redwoodLog ? 8.3*scale : kind===SPECIES.redwoodStump ? 3*scale
      : kind===SPECIES.aspen ? 4.4*girth : crownRadius(kind,girth)
    crowns.push(disc({ x:home.x+x,z:home.z+z },radius))
  }
  return crowns
}

function* sightline(tree: Giant, door: Position, angle: number, crowns: HomeDisc[], ground: (x:number,z:number)=>number) {
  let best: Position | undefined, score = -Infinity
  // Try head on, then alternate left and right. A wider detour has to
  // earn its place by keeping more of the doorway in view.
  for (let ray=0;ray<=52;ray++) {
    if (ray%8===0) yield
    const i = ray%2===0 ? ray/2 : -(ray+1)/2
    const a = angle+i*Math.PI/72, dx = Math.cos(a), dz = Math.sin(a)
    let margin = 3
    for (const c of crowns) {
      if (Math.abs(tree.x-c.x)<.01 && Math.abs(tree.z-c.z)<.01) continue
      const x = c.x-door.x, z = c.z-door.z
      const t = Math.max(0,Math.min(25,x*dx+z*dz))
      margin = Math.min(margin,Math.hypot(x-t*dx,z-t*dz)-c.radius)
      if (margin<=0) break
    }
    const rank = margin-.065*Math.abs(i)
    if (margin<=0 || rank<=score) continue
    const end = step(door,dx,dz,25), y = ground(end.x,end.z)
    let clear = true
    for (let d=1;d<25;d++) {
      const p = step(door,dx,dz,d)
      if (ground(p.x,p.z)>door.y+(y-door.y)*d/25+1.38) { clear = false; break }
    }
    if (clear) { best = { ...end,y }; score = rank }
  }
  return best
}

export function* bigfootHomeSite(trail: BigfootTrail, data: TerrainData, waterAt?: (x:number,z:number)=>number): Generator<void, BigfootHomeSite | undefined> {
  const { world, group, member } = trail, { ground } = world
  const paths = trail.redwoods ? [...trail.paths] : member.legs.map(l => l.path)
  const home = group.stops[0], room = member.spec.species.radius
  const seated = (p: Point): Position => ({ x:p.x, z:p.z, y:ground(p.x,p.z) })
  const solids: HomeDisc[] = []
  const clear = (p: HomeDisc) => (world.clear?.(p.x,p.z,p.radius) ?? true)
    && solids.every(q => gap(p,q) > p.radius + q.radius)
    && paths.every(path => besidePath(path,p,room))

  // Do not move a planted tree or any part of his walk. The wider foot
  // belongs to the existing trunk, so test it against the paths separately.
  function* door() {
    let dry: {hollow:NonNullable<BigfootHomeSite['hollow']>; shelfWalk:RoundTrip} | undefined
    const crowns = trail.redwoods ? yield* nearCrowns(data,home) : []
    for (const tree of trail.redwoods ?? []) {
      if (gap(home,tree)>22) break
      const facing = Math.atan2(home.z-tree.z,home.x-tree.x)
      for (const turn of [0,1,-1,2,-2,3,-3,4,-4]) {
        yield
        const a = facing + turn*Math.PI/16, dx = Math.cos(a), dz = Math.sin(a)
        const foot = step(tree,dx,dz,tree.radius+1.18)
        const cheeks = [-1.32,-.66,0,.66,1.32].map(side => disc(step(foot,dx,dz,0,side),.74,false))
        if (!cheeks.every(clear)) continue
        const skirt = disc(step(tree,dx,dz,1),2.56,false)
        if (!paths.every(path=>besidePath(path,skirt,room))) continue
        const floor = levels(foot,1.85,ground)
        if (floor.rise > 1.1) continue
        const threshold = seated(foot)
        const approach = yield* sightline(tree,threshold,a,crowns,ground)
        if (!approach) continue
        const place = { ...threshold, dx, dz, tree, skirt, cheeks, approach }
        // A view of the door is no guarantee of a way in. Check the
        // return on foot before committing to this side of the tree.
        const shelf = shelfPosition(place)
        const shelfWalk = yield* homeWalk(trail,{ hollow:place, solids:[...cheeks,skirt] },shelf,true)
        if (!shelfWalk || shelfWalk[0].path.length > 2*gap(home,shelf)) continue
        const shore = yield* shoreBy(tree,data,ground,waterAt)
        if (shore) return { hollow:place, shelfWalk, shore }
        dry ??= { hollow:place, shelfWalk }
        break
      }
    }
    if (dry) return { ...dry, shore:undefined }
    const shore = yield* shoreBy(home,data,ground,waterAt)
    return { hollow:undefined, shelfWalk:undefined, shore }
  }
  let { hollow, shore, shelfWalk } = yield* door()
  if (hollow) solids.push(...hollow.cheeks,hollow.skirt)
  // The path to his shelf has the same priority as the forest trails.
  // Neither a new log nor a seedling may force him to take a detour.
  if (shelfWalk) paths.push(shelfWalk[0].path)

  function outsideExit(p:HomeDisc) {
    if (!hollow) return true
    const x = p.x-hollow.x, z = p.z-hollow.z
    const along = x*hollow.dx+z*hollow.dz, across = x*hollow.dz-z*hollow.dx
    // The log's collision box can project past the end disc at an angle.
    const room = p.radius+.08
    return along < -room || along > EXIT_LENGTH+room || Math.abs(across) > DOOR_HALF_WIDTH+room
  }
  function inSight(log:Facing) {
    if (!hollow) return true
    const start = shelfPosition(hollow)
    const x = log.x-start.x, z = log.z-start.z
    if (x*hollow.dx+z*hollow.dz < 0) return false
    const eye = hollow.y+2, n = Math.ceil(Math.hypot(x,z)/.4)
    for (let i=1; i<n; i++) {
      const f=i/n, a=start.x+x*f, b=start.z+z*f
      if (world.clear?.(a,b,.2) === false || ground(a,b) > eye+(log.y+.8-eye)*f) return false
    }
    return true
  }

  // Rest and patrol stops first. If the trees enclose both, try beside
  // the existing route. Always leave him the drum, even away from water.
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
  function* sides() {
    const from = hollow ?? { ...home, dx:1, dz:0 }
    for (let side=2; side<=14; side+=1.5) {
      for (const sign of [-1,1]) for (let d=2; d<=16; d+=2)
        yield step(from,from.dx,from.dz,d,side*sign)
    }
  }
  type Bank = Pick<BigfootHomeSite, 'log' | 'stand' | 'logWalk'> & { feet: HomeDisc[]; score: number }
  function* drum(spots:Iterable<Point>) {
    let best: Bank | undefined
    for (const stand of spots) {
      const walk = gap(home,stand)
      if (best && walk > best.score) continue
      // Only the shelf visit enters the recess. He knocks from outside.
      if (solids.some(p => gap(p,stand) < p.radius + room + .025)) continue
      if (world.clear?.(stand.x,stand.z,room) === false) continue
      for (let i=0; i<32; i++) {
        if (i%4 === 0) yield
        const a = i*Math.PI/16, dx = Math.cos(a), dz = Math.sin(a)
        const log = { ...seated(step(stand,dx,dz,1.73)), dx, dz }
        const feet = [-1.12,-.56,0,.56,1.12].map(side => disc(step(log,dx,dz,0,side),.61))
        if (!feet.every(outsideExit) || !feet.every(clear)) continue
        const ends = feet.map(p => ground(p.x,p.z))
        const slope = Math.max(...ends)-Math.min(...ends)
        if (slope>.52) continue
        const toward = shore ? (dx*(shore.x-stand.x)+dz*(shore.z-stand.z))/Math.max(.01,gap(stand,shore)) : 0
        const score = walk + slope*3 + 4*(1-toward)
        if ((best && score>=best.score) || !inSight(log)) continue
        const needWalk = trail.redwoods && walk>=.05
        const logWalk = needWalk ? yield* homeWalk(trail,{hollow,solids:[...solids,...feet]},stand) : undefined
        if (needWalk && !logWalk) continue
        best = { log, logWalk, feet, stand:seated(stand), score }
      }
    }
    return best
  }
  let bank = (yield* drum(banks())) ?? (yield* drum(sides()))
  if (!bank && hollow) {
    // A stand too tight even for the side search is like one without
    // a giant. Keep the drum and the staked trees on the forest walk.
    solids.length = 0
    if (shelfWalk) paths.pop()
    hollow = undefined
    shelfWalk = undefined
    shore = yield* shoreBy(home,data,ground,waterAt)
    bank = (yield* drum(banks())) ?? (yield* drum(sides()))
  }
  if (!bank) return
  if (bank.logWalk) paths.push(bank.logWalk[0].path)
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
        if (!outsideExit(roots) || !clear(roots) || plants.some(q => gap(p,q)<4)) continue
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
  return { hollow, shelfWalk, logWalk:bank.logWalk, log:bank.log, stand:bank.stand, shore, plants, solids }
}
