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
  for (let r = run + 4; r <= run + 40; r += 4) {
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

// Leave through the rear opening before turning. Mirror the approach and
// climb together so the mast always stands on the side away from the rock.
export function gardenRoad(side: number) {
  const mast = { x: side*88, z: -39, height: 111 }
  const points: Point[] = [[0,roadY,-15],[0,roadY,-36],[0,roadY,-52]]
  const turn = 18, radius = 31
  for (let i=1;i<=10;i++) {
    const a = Math.PI*i/20
    points.push([side*turn*(1-Math.cos(a)),roadY+3*i/10,-52-turn*Math.sin(a)])
  }
  for (let i=1;i<=10;i++) points.push([side*(turn+7*i),roadY+3+15*i/10,-70])

  const sweep = 1.43*tau
  for (let i=1;i<=84;i++) {
    const a = sweep*i/84
    points.push([mast.x+side*radius*Math.sin(a),roadY+18+62*i/84,mast.z-radius*Math.cos(a)])
  }
  const [x,y,z] = points[points.length-1]
  const beyond = (d: number): Point => [x+side*d*Math.cos(sweep),y,z+d*Math.sin(sweep)]
  points.push(beyond(6),beyond(13))
  const [u,,v] = beyond(22)
  return { climb: road(points), top: {x:u,y,z:v}, mast }
}

export function colonyRoads(ground: Ground, spiral: boolean, garden?: ReturnType<typeof gardenRoad>) {
  const pieces: ArchPrimitive[] = [
    { kind:'deck', x:0, y:roadY, z:0, radius:21, yaw:Math.PI/48, sides:48, thickness:1.5, guardRails:true, glowRim:true },
    approach(ground,0,1,152), approach(ground,-1,0,92), approach(ground,1,0,96),
  ]
  if (spiral || garden) {
    const { climb, top } = garden ?? spiralRoad()
    pieces.push(climb, { kind:'deck', ...top, radius:16, yaw:Math.PI/36, sides:36, thickness:1.7, guardRails:true, glowRim:true })
  }
  return pieces
}
