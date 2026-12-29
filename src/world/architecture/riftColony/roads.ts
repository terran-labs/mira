import { wrapDelta } from '../../../../shared/wrap'
import { landingSurfaces, resolveRoads } from '../roadLanding'
import { MAX_DRIVABLE_RAMP_TAN, type ArchPrimitive, type RampSpec } from '../grammar'

export type Ground = (x: number, z: number) => number
export type Point = [number, number, number]
export const roadY = 12
export const halfWidth = 8.5
const tau = Math.PI * 2

function road(points: Point[]): RampSpec {
  return {
    kind: 'ramp', points, halfWidth, thickness: 1.1, supportEvery: 0,
    guardRails: true, glowRails: true, railHeight: 1.3, terrainSeated: true,
  }
}

// Approach from below grade, then stay above both tracks. Limit the grade in
// both directions so the outer edge of a dip cannot form a second launch ramp.
function approach(ground: Ground, x: number, z: number, run: number) {
  const samples: Point[] = []
  const grade = MAX_DRIVABLE_RAMP_TAN * 0.77
  for (let r = 16; r <= run; r += 4) {
    const height = (offset: number) => ground(r*x + z*offset, r*z - x*offset)
    const shoulders = [-9,-6,-3,0,3,6,9].map(height)
    const min = Math.min(...shoulders), max = Math.max(...shoulders)
    const y = r === run ? min-0.25 : r < 40 ? roadY : max+0.42
    samples.push([r*x, y, r*z])
  }
  const step = grade*4
  for (let i = samples.length-2; i >= 0; i--) {
    samples[i][1] = Math.max(samples[i][1], samples[i+1][1]-step)
  }
  for (let i = 1; i < samples.length; i++) {
    samples[i][1] = Math.max(samples[i][1], samples[i-1][1]-step)
  }
  // Carry the toe just under the terrain using the grade still available.
  const last = samples[samples.length-1]
  for (let r = run + 4; r <= run + 8; r += 4) {
    const y = last[1] - (r-run)*grade
    samples.push([x*r,y,z*r])
    if ([-9,0,9].every(w => ground(x*r+z*w,z*r-x*w) >= y+0.1)) break
  }
  return road(samples.reverse())
}

// A 14 m inside turn leads tangentially to a larger circle about the mast.
// A full turn gains enough height to clear the previous lap and its rails.
export function spiralRoad() {
  const points: Point[] = [[0,roadY,-15],[0,roadY,-20]]
  const radius = 14 + Math.hypot(14,20), join = Math.atan2(20,-14)
  for (let i = 1; i <= 14; i++) {
    const a = join*i/14
    points.push([14*Math.cos(a)-14,roadY+6*i/14,-20-14*Math.sin(a)])
  }
  const count = 120
  for (let i = 1; i <= count; i++) {
    const a = join + tau*2.125*i/count
    points.push([radius*Math.cos(a),roadY+6+100*i/count,-radius*Math.sin(a)])
  }
  const [x,y,z] = points[points.length-1]
  const beyond = (d: number): Point => [x+d*z/radius,y,z-d*x/radius]
  points.push(beyond(6),beyond(13))
  const [u,,v] = beyond(22)
  return { climb: road(points), top: {x:u,y,z:v} }
}

export function colonyRoads(ground: Ground, entryRun = 96) {
  const pieces: ArchPrimitive[] = [
    { kind:'deck', x:0, y:roadY, z:0, radius:21, yaw:Math.PI/48, sides:48, thickness:1.5, guardRails:true, glowRim:true },
    approach(ground,0,1,entryRun), approach(ground,-1,0,92), approach(ground,1,0,96),
  ]
  const { climb, top } = spiralRoad()
  pieces.push(climb, { kind:'deck', ...top, radius:16, yaw:Math.PI/36, sides:36, thickness:1.7, guardRails:true, glowRim:true })
  return pieces
}
export interface TownSite { x: number; y: number; z: number; yaw: number }
type Terrain = { heightAt(x: number, z: number): number }

export function localGround(town: TownSite, ground: Terrain): Ground {
  const c = Math.cos(town.yaw), s = Math.sin(town.yaw)
  return (x,z) => ground.heightAt(town.x+c*x+s*z,town.z+c*z-s*x)-town.y
}

export function townRoutes(town: TownSite, ground: Terrain, entryRun = 96) {
  const pieces = colonyRoads(localGround(town,ground),entryRun)
  return routesFromPaths(town,resolveRoads(pieces,1))
}

export function routesFromPaths(town: TownSite, paths: ReturnType<typeof resolveRoads>) {
  const c = Math.cos(town.yaw), s = Math.sin(town.yaw)
  const world = ([x,y,z]: readonly number[]) =>
    ({x:town.x+c*x+s*z, y:town.y+y, z:town.z+c*z-s*x})
  const hub = world([0,roadY,0])
  const approach = (index: number) => [hub,...paths.get(index)!.points.map(world).reverse()]
  const {top} = spiralRoad()
  return {
    entry: approach(1), left: approach(2), right: approach(3),
    climb: [hub,...paths.get(4)!.points.map(world),world([top.x,top.y,top.z])],
  }
}

// Traffic on the spiral crosses the same patch of ground several times.
// Interpolate on the very triangles used to build the road collider, keeping
// every level in each cell so a wheel follows its own turn of the road.
export function roadSampler(town: TownSite, ground: Terrain, size: number, pieces: ArchPrimitive[], paths = resolveRoads(pieces,1)) {
  const cell = 12, pad = 1e-5
  const cells = new Map<number, Point[][]>()
  const bin = (u: number) => Math.floor(u/cell)
  const key = (x: number, z: number) => x*128+z
  function add(face: Point[]) {
    const [a,b,c] = face
    // After wrapping and undoing yaw, the -96 m toe can land a fraction
    // of a micron across its cell boundary. Index both cells at an edge.
    const iz = bin(Math.min(a[2],b[2],c[2])-pad), jz = bin(Math.max(a[2],b[2],c[2])+pad)
    const ix = bin(Math.min(a[0],b[0],c[0])-pad), jx = bin(Math.max(a[0],b[0],c[0])+pad)
    for (let x=ix;x<=jx;x++) for (let z=iz;z<=jz;z++) {
      const id = key(x,z), list = cells.get(id)
      if (list) list.push(face)
      else cells.set(id,[face])
    }
  }
  for (const road of paths.values()) {
    for (const faces of road.sections) for (const face of faces) add(face)
  }
  for (const {outer} of landingSurfaces(pieces,1)) {
    for (let i=2;i<outer.length;i++) add([outer[0],outer[i-1],outer[i]])
  }
  const cos = Math.cos(town.yaw), sin = Math.sin(town.yaw)
  return (x: number, z: number, referenceY = town.y+roadY) => {
    const dx = wrapDelta(town.x,x,size), dz = wrapDelta(town.z,z,size)
    const u = cos*dx-sin*dz, v = sin*dx+cos*dz
    const faces = cells.get(key(bin(u),bin(v)))
    if (!faces) return
    let y: number | undefined
    for (const [a,b,c] of faces) {
      const bx = b[0]-a[0], bz = b[2]-a[2], cx = c[0]-a[0], cz = c[2]-a[2]
      const det = bx*cz-bz*cx
      if (Math.abs(det)<1e-10) continue
      const s = ((u-a[0])*cz-(v-a[2])*cx)/det, t = ((v-a[2])*bx-(u-a[0])*bz)/det
      if (s < -1e-7 || t < -1e-7 || s+t > 1.0000001) continue
      const hit = town.y+a[1]+s*(b[1]-a[1])+t*(c[1]-a[1])
      if (y===undefined || Math.abs(hit-referenceY)<Math.abs(y-referenceY)) y = hit
    }
    if (y!==undefined) return Math.max(y,ground.heightAt(x,z))
  }
}
