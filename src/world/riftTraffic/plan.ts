import { MAX_WORLD_VEHICLES } from '../../../shared/params'
import { wrapCoord, wrapDistance } from '../../../shared/wrap'
import { MAX_CUT_FILL } from '../architecture/siteGrading'
import { length2D } from '../terrain/noise'
import { halfWidth, maxStreetGrade, mouthPanels, mouthScale, surveyLaunch, townRoutes } from '../architecture/riftColony/roads'
import type { Launch } from '../spaceport/site'
import type { TerrainData } from '../terrain/generate'
import { flattenRoads, MAX_GRADE, ROAD_WIDTH, type Road, type RoadPoint } from '../terrain/roads'
import { HeightSampler, sealSeam } from '../terrain/sampler'
import { hasMarsOceans } from '../terrain/settings'
import { surveyRift } from '../terrain/riftLanding'
import { shapeRaceCrater } from './raceCrater'
import { arrivalPlacesOf, materializationPointOf } from '../terrain/spawn'
import type { TerrainOutcropping } from '../terrain/TerrainOutcroppings'
import { fallenRock } from './talus'
import { skyline, type Beacon } from './skyline'
import { terraces } from './terraces'
import { apron, surface, townLanding, type Pad } from './apron'
import { townCircuit } from './tour'
import { canonical, distance, offset, routes, separated, townAxis, type Point } from './tracks'

export interface TrafficPlan {
  beacon?: Beacon
  /** Original grid indices where grading removed at least two metres of rock. */
  deepCuts?: Uint32Array
  fallen?: ReturnType<typeof fallenRock>
  town: Pad & { yaw: number; axis?: Point }
  launch?: Launch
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
  // The four envelopes visit the same narrow strip of the world.
  // The seam copies are needed only on writeback.
  const strip:number[]=[]
  for(let i=0;i<heights.length;i++)if(slope(i))strip.push(i)
  // Start with the surveyed heights. Only a stricter bound can affect a
  // neighbour, so revisit changed cells until every edge meets its grade.
  const queued=new Uint8Array(heights.length)
  const queue=new Int32Array(strip.length)
  const envelope=(sign:number,limits=false)=>{
    const best=new Float32Array(heights.length).fill(Infinity)
    let head=0,tail=0
    function put(i:number){
      if(queued[i])return
      queued[i]=1
      queue[tail++%queue.length]=i
    }
    for(const i of strip) {
      if(i%n===period || i>=period*n) continue
      if(limits&&!grades[i])continue
      best[i]=limits?sign*data.heights[i]+MAX_CUT_FILL:sign*heights[i]
      put(i)
    }
    function visit(i:number,from:number) {
      if(!slope(i))return
      const y=Math.fround(best[from]+data.cell*Math.min(slope(i),slope(from)))
      if (y>=best[i]) return
      best[i]=y
      put(i)
    }
    while(head<tail) {
      const i=queue[head++%queue.length]
      queued[i]=0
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
  for(const i of strip){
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
  port: ReturnType<typeof surface>, townPad: ReturnType<typeof surface>, town: Point, yaw: number, valid: (check: HeightSampler) => boolean) {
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
  if(!drivable(check,points) || !valid(check))return false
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

/** After the cave roofs and pads are final, use exactly the same ground
 * for the worker and a page recovering from a worker failure. */
export function finishRift(data: TerrainData, sea: number, progress?: (stage: string) => void) {
  if (!hasMarsOceans(data.settings)) return
  // Keep the original earthworks and reservations through the survey. Removing
  // that grading would move roads and the ground under saved buildings.
  if (data.shaped || data.built?.length) {
    data.spaceBases = []
    return
  }
  const started = performance.now()
  const survey = surveyRift(data, sea)
  let site = survey.next()
  data.timings.riftLanding = performance.now() - started
  progress?.('traffic')
  const began = performance.now()
  const deferred:Site[]=[]
  let first = true
  while (!site.done) {
    data.riftStart = site.value.start
    // Try the preferred junction on the finished grade. Predicting a
    // failure here can send a good first choice to the back of the queue.
    data.riftTraffic = planTraffic(data, site.value, first ? undefined : deferred)
    first = false
    if (data.riftTraffic) break
    site = survey.next()
  }
  // Grading can rescue a marginal shoulder. Never lose the only viable
  // town to a prediction made on the original ground.
  for(const target of deferred){
    if(data.riftTraffic)break
    data.riftStart=target.start
    data.riftTraffic=planTraffic(data,target)
  }
  if (!data.riftStart) {
    const ground = new HeightSampler(data)
    const places = arrivalPlacesOf(ground)
    if (places) {
      const pad = materializationPointOf(ground)
      data.riftStart = { ...pad, axis: pad.heading, beside: places.slice(1, MAX_WORLD_VEHICLES) }
    }
  }
  data.spaceBases = []
  data.timings.riftTraffic = performance.now() - began
  // Only after the town and every approach have their final grade.
  const craterStart = performance.now()
  data.raceCrater = shapeRaceCrater(data, sea)
  data.timings.raceCrater = performance.now() - craterStart
}

type Site = ReturnType<typeof surveyRift> extends Generator<infer T> ? T : never

// The graded circle ends inside the takeoff square. Test the actual
// return bend and lower turn on the finished collider before adopting
// the grade. A safe centreline alone can put the outside rail in rock.
function streetsClear(town: TrafficPlan['town'], check: HeightSampler, streets: ReturnType<typeof townRoutes>,
  stones: readonly (Point & {radius:number;y:number;sy:number;topY?:number})[], preview=false) {
  const size=check.data.size
  const distance=(p:Point,q:Point)=>length2D(wrapCoord(p.x-q.x,size),wrapCoord(p.z-q.z,size))
  const near=stones.filter(r=>distance(town,r)<240+r.radius)
  for(const line of preview?[streets.runout]:[streets.runout,streets.left,streets.entry,streets.right,streets.climb]){
    const mouth=line!==streets.left&&line!==streets.climb
    // Subsequent turns share the footprint and are higher.
    const end=preview?10:line===streets.climb?Math.min(line.length-1,256):line.length-1
    for(let i=0;i<end;i++){
      const a=line[i],b=line[i+1], d=length2D(a.x-b.x,a.z-b.z)
      if(Math.abs(a.y-b.y)>d*maxStreetGrade)return false
      const n=1+Math.floor(d)
      for(let j=0;j<n;j++){
        const f=j/n, x=a.x+(b.x-a.x)*f, z=a.z+(b.z-a.z)*f, y=a.y+(b.y-a.y)*f
        const left=line.length-1-i-f
        const width=halfWidth*(mouth?mouthScale(left):1)
        for(const r of near){
          if(r.y-r.sy>y+4||(r.topY??r.y+r.sy)<y)continue
          if(distance({x,z},r)<width+r.radius+.15)return false
        }
        // In the flare the deck deliberately disappears into the sand.
        if(mouth&&left<mouthPanels)continue
        const dx=a.out.x+(b.out.x-a.out.x)*f, dz=a.out.z+(b.out.z-a.out.z)*f
        const slope=a.slope+(b.slope-a.slope)*f
        for(let w=-halfWidth;w<=halfWidth;w++){
          if(check.heightAt(x+w*dx,z+w*dz)>y+w*slope)return false
        }
      }
    }
  }
  return true
}

function planTraffic(data: TerrainData, targets: Site, deferred?:Site[]): TrafficPlan | undefined {
  const { size }=data, ground=new HeightSampler(data)
  const {start,dx,dz,blocked,rocks}=targets
  const port=surface(data,targets.port,76)
  const seats=[start,...start.beside]
  // The direct junction at 80 m leaves room for the full road shoulder.
  // On a short approach only the drive itself has to be kept ungraded.
  const direct = targets.approaches === 1
  // Keep the shoulder from cutting a step across the first 45 m.
  // Allow a grid cell beyond each wheel and room for the flat road.
  function occupied(x:number,z:number,r:number) {
    const u=wrapCoord(x-start.x,size),v=wrapCoord(z-start.z,size)
    if (u*u+v*v>96*96) return false
    const d=Math.min(45,Math.max(0,u*dx+v*dz))
    const a=u-d*dx,b=v-d*dz,width=direct ? r : Math.min(10,r+1)
    if (a*a+b*b<width*width) return true
    return seats.some(p=>{
      const sx=wrapCoord(x-p.x,size),sz=wrapCoord(z-p.z,size)
      return sx*sx+sz*sz<r*r
    })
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
  // Try the shoulders before surveying another pass. Only the fixed
  // ramp needs a reverse approach when its toe points across the lane.
  const fixed = townAxis(targets.town) !== undefined
  const forward = [[64,0],[80,0],[72,24],[72,-24]]
  const exits = targets.shortExit ? [[64,0]] : direct ? [[80,0]]
    : fixed ? [[-72,-24],[-72,24],...forward] : forward.slice(0,targets.approaches)
  for (const [ahead,side] of exits) {
    const meet=canonical(offset(start,dx,dz,ahead,side),size)
    if (!clear(meet.x,meet.z,8)) continue
    const route=routes(ground,meet,targets.town,targets.port,clear,ahead<0)
    if (!route) continue
    const pad=townLanding(ground,targets.town,route.points,clearanceBlocked)
    if(!pad)continue
    const town={...targets.town,yaw:route.yaw,axis:route.axis,y:ground.heightAt(targets.town.x,targets.town.z)}
    const plan: TrafficPlan = {town,port:port.centre,townPad:pad.centre,solar:canonical(route.solar,size),
      points:route.points,portStop:route.port,townStop:route.town,rocks}
    // Replacing the turnaround with the two town streets can bring the
    // lanes back together. Check their horizontal clearance before grading.
    if(deferred && !fixed){
      // Estimate the terrace centre using the same cut and fill bounds
      // as terraces(). The first part of the bend lies beyond its rim.
      let lo=Infinity,hi=-Infinity
      for(let x=-108;x<=108;x+=4)for(let z=-108;z<=108;z+=4){
        if(x*x+z*z>108*108)continue
        const h=ground.heightAt(town.x+x,town.z+z)
        lo=Math.min(lo,h)
        hi=Math.max(hi,h)
      }
      town.y=Math.min(town.y+MAX_CUT_FILL,Math.max(town.y-MAX_CUT_FILL,(lo+hi)/2))
    }
    const streets = townRoutes(town,ground,fixed ? 152 : 96)
    if (!separated(townCircuit(plan,streets,size).points,size)) continue
    targets.graded = true
    if(deferred && !fixed && !streetsClear(town,ground,streets,[],true)){
      if(deferred.at(-1)!==targets)deferred.push(targets)
      continue
    }
    const deepCuts = grade(data,ground,route.points,(x,z,fill)=>occupied(x,z,9)||blocked(x,z,1,false,fill),
      port,pad,targets.town,route.yaw,check=>{
        town.y=check.heightAt(town.x,town.z)
        const stones=[...rocks,...data.marsRocks??[]]
        if(!streetsClear(town,check,townRoutes(town,check,fixed?152:96),stones))return false
        plan.launch=surveyLaunch(town,check,stones,plan.townPad)
        if(!targets.valid(check,plan.launch.height))return false
        // The upper rail is off axis in the chase lens. Its actual
        // projection, including the tall guard, decides tight views.
        const {climb}=townRoutes(town,check,fixed?152:96,plan.launch)
        for(const p of climb){
          if((p.x-town.x)**2+(p.z-town.z)**2>110**2)continue
          for(const w of [-halfWidth,halfWidth]){
            const y=p.y+w*p.slope+.46+(w>0?2.78*p.slope:0)
            if(!targets.inFrame(p.x+w*p.out.x,y,p.z+w*p.out.z))return false
          }
        }
        return true
      })
    if (!deepCuts) continue
    plan.deepCuts = deepCuts
    town.y = ground.heightAt(town.x,town.z)
    plan.beacon = skyline(ground,plan,clearanceBlocked)
    plan.fallen = fallenRock(ground, plan, (x,z,r) => occupied(x,z,r+30) || blocked(x,z,r))
    return plan
  }
  function clearanceBlocked(x:number,z:number,r:number) {
    return occupied(x,z,r+8)||blocked(x,z,r,true)
  }
}
