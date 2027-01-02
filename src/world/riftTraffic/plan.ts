import { MAX_WORLD_VEHICLES } from '../../../shared/params'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import { drain } from '../../core/sliced'
import { NodeHeap } from '../../bots/nav/heap'
import { nearCavern } from '../terrain/caves/cavernLayout'
import { applyRealHoleOpenings } from '../terrain/caves/realHoles'
import { MAX_CUT_FILL } from '../architecture/siteGrading'
import { surveyPlots, type Plot } from '../architecture/riftColony/plots'
import type { TerrainData } from '../terrain/generate'
import { lavaSurfaceAt } from '../terrain/lava'
import { layMarsSites } from '../terrain/marsSites'
import { flattenRoads, MAX_GRADE, ROAD_WIDTH, type Road, type RoadPoint } from '../terrain/roads'
import { HeightSampler, sealSeam } from '../terrain/sampler'
import { structuralOccupancy } from '../terrain/sceneryOccupancy'
import { hasMarsOceans } from '../terrain/settings'
import { riftFraming } from '../terrain/arrivalView'
import { surveyRift } from '../terrain/riftLanding'
import { arrivalPlacesOf, materializationPointOf } from '../terrain/spawn'
import type { TerrainOutcropping } from '../terrain/TerrainOutcroppings'
import { destinations } from './sites'
import { fallenRock } from './talus'
import { skyline, type Beacon } from './skyline'
import { terraces } from './terraces'
import { apron, surface, townLanding, type Pad } from './apron'
import { canonical, distance, offset, routes, type Point } from './tracks'

export interface TrafficPlan {
  beacon?: Beacon
  /** Original grid indices where grading removed at least two metres of rock. */
  deepCuts?: Uint32Array
  fallen?: ReturnType<typeof fallenRock>
  town: Pad & { yaw: number }
  plots?: Plot[]
  port: Pad
  townPad: Pad
  solar: Point
  points: Point[]
  portStop: number
  townStop: number
  rocks: TerrainOutcropping[]
}

// Split only the drawing and grading at the seam. Each end continues
// outside the tile for the road shoulder. Never join across the map.
function roadPieces(points: RoadPoint[], size: number) {
  const roads: Road[] = []
  const xs=new Set<number>(), zs=new Set<number>()
  for(const p of points){
    for (const d of [-32,32]){
      xs.add(-size*Math.floor((p.x+d)/size+.5))
      zs.add(-size*Math.floor((p.z+d)/size+.5))
    }
  }
  for (const u of xs) for (const v of zs) {
    let road: Road | undefined
    const reach = size/2 + 32
    for (let i=0; i<points.length; i++) {
      const {x,y,z}=points[i]
      if (Math.abs(x+u)>reach || Math.abs(z+v)>reach) { road=undefined; continue }
      if (!road) {
        road={kind:'plain',closed:false,width:ROAD_WIDTH,roundedRuts:true,points:[],fords:[]}
        roads.push(road)
      }
      road.points.push({x:x+u,y,z:z+v})
    }
  }
  return roads.filter(r=>r.points.length>1)
}

// Two lanes in a bend can have very different profiles. Limit their
// difference on the actual shared collider grid, including the seam.
function joinLanes(data: TerrainData, heights: Float32Array, road: Float32Array, grades: Float32Array) {
  const n=data.resolution, period=n-1, maxGrade=MAX_GRADE/Math.SQRT2
  // Carry the road shoulder into the adjacent lots. Grading the two
  // independently can leave a step through a house beside a ramp.
  const slope=(i:number)=>road[i]<=8?Math.min(grades[i]||maxGrade,maxGrade):grades[i]
  const heap=new NodeHeap()
  const envelope=(sign:number,limits=false)=>{
    const best=new Float32Array(heights.length).fill(Infinity)
    for(let i=0;i<best.length;i++) {
      if(!slope(i) || i%n===period || i>=period*n) continue
      if(limits&&!grades[i])continue
      best[i]=limits?sign*data.heights[i]+MAX_CUT_FILL:sign*heights[i]
      heap.push(i,best[i])
    }
    const done=new Uint8Array(best.length)
    function visit(i:number,from:number) {
      if(!slope(i))return
      const y=best[from]+data.cell*Math.min(slope(i),slope(from))
      if (y>=best[i]) return
      best[i]=y
      heap.push(i,y)
    }
    while(heap.size) {
      const i=heap.pop()
      if(done[i])continue
      done[i]=1
      const x=i%n
      visit(x===0?i+period-1:i-1,i)
      visit(x===period-1?i-period+1:i+1,i)
      visit(i<n?i+(period-1)*n:i-n,i)
      visit(i>=(period-1)*n?i-(period-1)*n:i+n,i)
    }
    return best
  }
  const upper=envelope(1),lower=envelope(-1)
  // A limit imposed at one vertex applies to its neighbours too. Clamping
  // just that vertex after smoothing puts a bump back under the wheels.
  const ceiling=envelope(1,true),floor=envelope(-1,true)
  for(let i=0;i<heights.length;i++){
    if(!slope(i)) continue
    const k=(i%n)%period+(Math.floor(i/n)%period)*n
    if(!Number.isFinite(upper[k]))continue
    const y=(upper[k]-lower[k])/2, h=data.heights[k]
    const limited=Math.max(-floor[k],Math.min(ceiling[k],y))
    heights[i]=grades[i]?Math.max(h-MAX_CUT_FILL,Math.min(h+MAX_CUT_FILL,limited)):limited
    if(heights[i]!==h)road[i]=Math.min(road[i],24)
  }
}

// Let the free shoulder meet a protected hillside over several cells.
// Never relax the lane, a terrace, a reserved site or untouched terrain.
function roundBanks(data: TerrainData, heights: Float32Array, road: Float32Array, grades: Float32Array) {
  const row=data.resolution, n=row-1
  const banks: number[]=[]
  for(let z=0;z<n;z++) for(let x=0;x<n;x++){
    const i=x+z*row
    if(road[i]<=8 || road[i]>22 || grades[i] || data.roadDist[i]<=8)continue
    // Vehicles approach the road across the shoulder around the landing.
    // Keep the original grade there, including on the other side of a seam.
    const pad=data.riftStart
    if(pad && wrapDistance(x*data.cell-data.size/2,z*data.cell-data.size/2,pad.x,pad.z,data.size)<96)continue
    const l=x ? i-1 : i+n-1, r=x===n-1 ? i-n+1 : i+1
    const u=z ? i-row : i+(n-1)*row, d=z===n-1 ? i-(n-1)*row : i+row
    const y=heights[i]
    if(Math.max(Math.abs(y-heights[l]),Math.abs(y-heights[r]),
        Math.abs(y-heights[u]),Math.abs(y-heights[d]))>data.cell*.65)banks.push(i,l,r,u,d)
  }
  const next=new Float32Array(banks.length/5)
  for(let pass=0;pass<5;pass++){
    for(let j=0;j<banks.length;j+=5){
      const mid=heights[banks[j]]
      const sum=heights[banks[j+1]]+heights[banks[j+2]]+heights[banks[j+3]]+heights[banks[j+4]]
      next[j/5]=(sum+mid*2)/6
    }
    for(let j=0;j<banks.length;j+=5)heights[banks[j]]=next[j/5]
  }
}

function drivable(check:HeightSampler,points:Point[]) {
  for(let i=1;i<points.length;i++) {
    const a=points[i-1],b=points[i],len=distance(a,b)
    if(len<.01) return false
    const dx=(b.x-a.x)/len,dz=(b.z-a.z)/len
    const steps=Math.ceil(len/2),step=len/steps
    for(const side of [-1,0,1]){
      let x=a.x-side*dz,z=a.z+side*dx,y=check.heightAt(x,z)
      for(let j=0;j<steps;j++){
        x+=dx*step
        z+=dz*step
        const next=check.heightAt(x,z)
        if(Math.abs(next-y)>step*(MAX_GRADE+.001))return false
        y=next
      }
    }
  }
  return true
}

function grade(data: TerrainData, ground: HeightSampler, path: Point[], protectedAt: (x:number,z:number,fill:boolean)=>boolean,
  port: ReturnType<typeof surface>, townPad: ReturnType<typeof surface>, town: Point, yaw: number) {
  const points=path.map(p=>({...p,y:ground.heightAt(p.x,p.z)}))
  // The tallest lower bound and lowest upper bound from either direction
  // have the same grade limit. Their mean splits a hill into cut and fill.
  const lo=points.map(p=>p.y),hi=lo.slice()
  function trim(i:number,j:number) {
    const limit=distance(points[i],points[j])*MAX_GRADE
    lo[i]=Math.max(lo[i],lo[j]-limit)
    hi[i]=Math.min(hi[i],hi[j]+limit)
  }
  for(let pass=0;pass<2;pass++){
    for(let i=0;i<points.length;i++)trim(i,(i+points.length-1)%points.length)
    for(let i=points.length-1;i>=0;i--)trim(i,(i+1)%points.length)
  }
  for(let i=0;i<points.length;i++) points[i].y=(lo[i]+hi[i])/2
  points.push(points[0])
  const roads=roadPieces(points,data.size)
  // flattenRoads owns the distance buffer. Give it only the new tracks,
  // otherwise every previous road without a new target is lowered to zero.
  const heights=data.heights.slice(), roadDist=new Float32Array(heights.length).fill(64)
  flattenRoads({...data,heights,roadDist},roads)
  for(let i=0;i<heights.length;i++) if(roadDist[i]<64) {
    const weight=Math.min(1,Math.max(0,(data.roadDist[i]-6)/10))
    heights[i]=data.heights[i]+(heights[i]-data.heights[i])*weight
  }
  const protect = (x:number,z:number) => protectedAt(x,z,false)
  const grades=terraces(data,town,yaw,heights,roadDist,protect)
  joinLanes(data,heights,roadDist,grades)
  roundBanks(data,heights,roadDist,grades)
  if(!apron(data,heights,roadDist,port,protect)||!apron(data,heights,roadDist,townPad,protect))return false
  for(let i=0;i<heights.length;i++) {
    if(roadDist[i]>=64) continue
    const x=i%data.resolution*data.cell-data.size/2, z=Math.floor(i/data.resolution)*data.cell-data.size/2
    // Keep the road's tapered fill down to its toe. Clipping it at
    // the shoreline leaves the whole rise in a single grid cell.
    const fill = roadDist[i] < 22 && heights[i] > data.heights[i] && !grades[i]
    if(protectedAt(x,z,fill)) {
      heights[i]=data.heights[i]
      roadDist[i]=64
    }
  }
  // A protected patch can leave a step beside a bend. Check both wheel
  // tracks against the finished collider before committing any changes.
  const staged={...data,heights,roadDist}
  sealSeam(staged)
  const check=new HeightSampler(staged)
  if(!drivable(check,points))return false
  // Keep only the exposed cuts for shading. The original hill is lost
  // when the accepted heights replace it below.
  const cuts: number[] = []
  for (let i = 0; i < heights.length; i++) {
    if (roadDist[i] <= 20 && data.heights[i] - heights[i] >= 2) cuts.push(i)
  }
  data.heights.set(heights)
  for(let i=0;i<heights.length;i++)if(roadDist[i]<64)data.roadDist[i]=Math.min(data.roadDist[i],roadDist[i])
  data.roads.push(...roads)
  sealSeam(data)
  return Uint32Array.from(cuts)
}

/**
 * The last step in making Rift itself, before anything a player made goes on (generate.ts `last`,
 * #2180). The landing, road, town and port come from the seed alone. Everybody then drives on
 * the same ground, whoever built what and whoever came first.
 *
 * The survey reads the ground as it is played, with the caves open. They are opened again once
 * the strokes are on, so the planet only takes over what the survey graded.
 */
export function layRift(data: TerrainData, sea: number, progress?: (stage: string) => void) {
  if (!hasMarsOceans(data.settings)) return
  sealSeam(data)
  const open = structuredClone(data)
  open.lava.size = open.size
  applyRealHoleOpenings(open)
  const before = open.heights.slice()
  finishRift(open, sea, progress)
  const { heights, resolution: n } = data
  for (let i = 0; i < heights.length; i++) {
    const to = open.heights[i]
    if (to !== before[i]) heights[i] = heights[i] === before[i] ? to : heights[i] + to - before[i]
  }
  // Opening a cave puts back the ground it was cut into, a good way round it. A road through
  // that square has to be in the copy, or it ends in a wall there.
  for (const c of data.caverns ?? []) {
    const g = c.ground
    let graded: Float32Array | undefined
    for (let iz = 0; iz < g.nz; iz++) for (let ix = 0; ix < g.nx; ix++) {
      const at = (g.iz0 + iz) * n + g.ix0 + ix
      if (open.heights[at] !== before[at]) (graded ??= g.heights.slice())[iz * g.nx + ix] = open.heights[at]
    }
    if (graded) c.ground = { ...g, heights: graded }
  }
  const { roads, roadDist, riftStart, riftTraffic, spaceBases, timings } = open
  const { riftLanding, riftTraffic: traffic } = timings
  Object.assign(data, { roads, roadDist, riftStart, riftTraffic, spaceBases })
  Object.assign(data.timings, { riftLanding, riftTraffic: traffic })
}

/** Survey and grade ground whose caves are open. */
export function finishRift(data: TerrainData, sea: number, progress?: (stage: string) => void) {
  if (!hasMarsOceans(data.settings)) return
  const started = performance.now()
  const survey = surveyRift(data, sea)
  data.riftStart = survey?.start
  // If the canyon cannot fit a full room, retain the surveyed open
  // ground by the road, independently of the buildings on either end.
  if (!data.riftStart) {
    const ground = new HeightSampler(data)
    const places = arrivalPlacesOf(ground)
    if (places) {
      const pad = materializationPointOf(ground)
      data.riftStart = { ...pad, axis: pad.heading, beside: places.slice(1, MAX_WORLD_VEHICLES) }
    }
  }
  data.timings.riftLanding = performance.now() - started
  progress?.('traffic')
  const began = performance.now()
  data.riftTraffic = planTraffic(data, sea, survey?.allows)
  data.spaceBases = []
  data.timings.riftTraffic = performance.now() - began
}

export function planTraffic(data: TerrainData, sea: number, allows?: (heading: number) => boolean): TrafficPlan | undefined {
  if (!hasMarsOceans(data.settings)) return
  const { size }=data, ground=new HeightSampler(data)
  // A seed without a safe canyon still gets a road by its original pad.
  const start=data.riftStart ?? {...materializationPointOf(ground),beside:[]}
  // Keep the old apron clear if a full room still lands on it. On a
  // canyon start the road can cross the vacant foundations. The buttes
  // must match the ones surveyed before the landing was chosen.
  const apronStart = data.spaceBases?.[0]?.featured
  const onApron = apronStart?.x === start.x && apronStart.z === start.z
  const busy = structuralOccupancy(onApron ? data : { ...data, spaceBases: [] })
  const rocks=(data.settings.marsButtes??1)>0 ? drain(layMarsSites(data,ground)) : []
  for(const r of [...rocks,...data.marsRocks??[]]) busy.register({x:r.x,z:r.z,radius:r.radius,clearance:0,category:'stone'})
  const blocked=(x:number,z:number,r:number,site=false,fill=false)=>{
    x=wrapCoord(x,size); z=wrapCoord(z,size)
    return busy.overlaps(x,z,r,0,site) || nearCavern(data,x,z,r) ||
      ground.heightAt(x,z)<lavaSurfaceAt(data.lava,x,z,fill ? -Infinity : sea)+(site?5:1)
  }
  const seats=[start,...start.beside]
  // Keep the shoulder from cutting a step across the first 45 m.
  // Allow a grid cell beyond each wheel and room for the flat road.
  const dx=-Math.sin(start.heading),dz=-Math.cos(start.heading)
  function occupied(x:number,z:number,r:number) {
    if(wrapDistance(x,z,start.x,start.z,size)>96) return false
    if (data.riftStart) {
      const u=wrapCoord(x-start.x,size),v=wrapCoord(z-start.z,size)
      const d=Math.min(45,Math.max(0,u*dx+v*dz))
      if ((u-d*dx)**2+(v-d*dz)**2<Math.min(10,r+1)**2) return true
    }
    return seats.some(p=>wrapDistance(x,z,p.x,p.z,size)<r)
  }
  // Routes share a four metre sampling grid. Remember tested clearances
  // when the second departure has to use a different exit.
  const n=size/4
  const cache=new Uint8Array(2*n*n)
  function clear(x:number,z:number,r:number){
    if((r!==9 && r!==12)||x%4||z%4)return !occupied(x,z,r+8)&&!blocked(x,z,r)
    const k=(r===9?0:n*n)+(wrapCoord(x,size)+size/2)/4+n*((wrapCoord(z,size)+size/2)/4)
    if(!cache[k])cache[k]=!occupied(x,z,r+8)&&!blocked(x,z,r)?1:2
    return cache[k]===1
  }
  // Leave room for simultaneous arrivals. The road passes the group
  // beyond its seats, never between two of them.
  // Where the centre is blocked, try a shoulder before giving up.
  const exits=[[56,0],[-56,0],[88,0],[128,0],[-104,0],[40,0],[72,0],
    [72,24],[72,-24],[104,32],[104,-32],[-72,24],[-72,-24],[160,0],[-144,0]]
  // On a second site try the road ahead first. A boxed-in canyon
  // can still have a dry pass between the two sites across the seam.
  for(const targets of destinations(data,ground,start,(x,z,r)=>blocked(x,z,r,true))) {
    const port=surface(data,targets.port,76)
    // An occupied vertex at a different height cannot take the level
    // apron. Reject it before searching any of the junctions.
    if(port.vertices.some(i=>{
      if(data.heights[i]===port.centre.y)return false
      const x=i%data.resolution*data.cell-size/2,z=Math.floor(i/data.resolution)*data.cell-size/2
      return occupied(x,z,6)||blocked(x,z,1,false,true)
    }))continue
    const {town:hub,port:base}=targets
    const pass={x:hub.x+wrapDelta(hub.x,base.x,size)/2,z:hub.z+wrapDelta(hub.z,base.z,size)/2}
    for (const [ahead,side] of targets.retry ? [[104,0],[0,0]] : exits) {
      const meet=canonical(ahead ? offset(start,dx,dz,ahead,side) : pass,size)
      if (!clear(meet.x,meet.z,8)) continue
      const route=routes(ground,meet,targets.town,targets.port,clear,ahead<0)
      if (!route) continue
      const pad=townLanding(ground,targets.town,route.points,clearanceBlocked)
      if(!pad)continue
      const deepCuts = grade(data,ground,route.points,(x,z,fill)=>occupied(x,z,6)||blocked(x,z,1,false,fill),
        port,pad,targets.town,route.yaw)
      if (!deepCuts) continue
      const town={...targets.town,yaw:route.yaw,y:ground.heightAt(targets.town.x,targets.town.z)}
      const plan: TrafficPlan = {town,deepCuts,port:port.centre,townPad:pad.centre,solar:canonical(route.solar,size),
        points:route.points,portStop:route.port,townStop:route.town,rocks}
      plan.beacon = skyline(ground,plan,clearanceBlocked)
      if (!targets.retry) frameExit(plan)
      plan.fallen = fallenRock(ground, plan, (x,z,r) => occupied(x,z,r+30) || blocked(x,z,r))
      // The roads have their final grade. Survey the lots here in the terrain worker
      // while it still owns the heights, before it transfers the world to the page.
      plan.plots = surveyPlots(town, ground)
      return plan
    }
  }
  function frameExit(plan: TrafficPlan) {
    const pad=data.riftStart
    if (!pad || !allows) return
    const framing=riftFraming(ground,pad.x,pad.z)
    if (plan.beacon || framing(pad.heading,12)) return
    // Stay on the same sunlit floor. A small turn can put both a
    // shoulder and the town relay in view after the road is graded.
    let best=0
    for (const degrees of [-12,12,-10,10,-8,8,-6,6,-4,4,-2,2,0]) {
      const heading=pad.axis+degrees*Math.PI/180
      if (heading===pad.heading || !allows(heading)) continue
      const wall=framing(heading,12)
      const beacon=skyline(ground,plan,clearanceBlocked,heading)
      const score=Number(!!wall)+Number(!!beacon)
      if (score<=best) continue
      best=score
      pad.heading=heading
      plan.beacon=beacon
      if (score===2) break
    }
  }
  function clearanceBlocked(x:number,z:number,r:number) {
    return occupied(x,z,r+8)||blocked(x,z,r,true)
  }
}
