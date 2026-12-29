/** Full room day, with and without a stationary buggy on the descent.
 * Run on Nexus with node tools/with-vite.mjs tools/dew-walk-report.ts.
 * Keep this high sample count out of the regular suite. */
import { Scene, Vector3 } from 'three/webgpu'
import { drain } from '../src/core/sliced'
import { createFans } from '../src/world/creatures/dewCarriers'
import { FAN_SCALE } from '../src/world/creatures/dewCarriers/body'
import { COUNT, across, dunes } from '../src/world/creatures/dewCarriers/dune'
import { poseFan } from '../src/world/creatures/dewCarriers/motion'
import { walkingLine } from '../src/world/creatures/dewCarriers/walk'
import { settingsForRecipe } from '../src/world/planetMap'
import { PLANETS } from '../src/world/planetRecipes'
import { faunaGround } from '../src/world/terrain/faunaGround'
import { generateTerrain } from '../src/world/terrain/generate'
import { HeightSampler } from '../src/world/terrain/sampler'

const settings = settingsForRecipe(PLANETS.find(p=>p.id==='desert')!)
const data = generateTerrain(8021,settings), sampler = new HeightSampler(data)
const { stillWater } = faunaGround(sampler,0)
const ground = (x:number,z:number)=>sampler.heightAt(x,z)
// Pass x, z, dx, dz from a mounted world's frames when plants or other
// families have the first choice of the bare height field's best crest.
const coords = process.argv.slice(3).map(Number)
const [x,z,dx,dz,hand=1] = coords
const site = coords.length>=4 && coords.every(Number.isFinite)
  ? {x,z,dx,dz,hand} : drain(dunes({ data,sampler,stillWater,liquidHeightAt:stillWater }))[0]
if (!site) throw Error('No dune')
const point = across(site,3.2*(site.hand??1),8)
const car = { id:1, ...point, radius:2, y:ground(point.x,point.z)+1 }
const day = 720, epoch = 1800000000
console.log({seed:data.seed,site,car,day})
const set = createFans(new Scene(),ground,true,data.seed,COUNT)
const at = new Vector3()
for (const parked of [false,true]) for (const fps of [20,30,60]) {
  const group = walkingLine(site,data.seed,data.size,ground)
  const before = group.line.map(()=>({ x:0,z:0, feet:Array.from({length:4},()=>new Vector3()) }))
  const cars = parked ? [car] : []
  const morning = { rate:1,hour:0,since:0 }
  const dt = 1/fps
  let slip=0, grounded=0, minGap=Infinity, maxSpeed=0, room=Infinity, mismatch=0, steps=0
  const start = performance.now()
  for (let n=0; n<=day*fps; n++) {
    const now=epoch+n/fps
    morning.since = now-epoch-day/2
    morning.hour = morning.since*24/day
    group.update(now,morning,n?dt:-1,cars)
    const joined = n%(fps*5)===0 ? walkingLine(site,data.seed,data.size,ground) : undefined
    joined?.update(now,morning,-1,cars)
    for (let i=0;i<COUNT;i++) {
      const fan = set.fans[i], m=group.line[i], old=before[i]
      fan.frame.scale.setScalar(m.scale*FAN_SCALE)
      poseFan(fan,ground,m.path,now,m.phase,m.raised,m.look,m.rest,m.lift)
      fan.root.updateMatrixWorld(true)
      if (n) maxSpeed=Math.max(maxSpeed,fps*Math.hypot(m.x-old.x,m.z-old.z))
      old.x=m.x
      old.z=m.z
      for (let j=0;j<4;j++) {
        const last=old.feet[j]
        at.setFromMatrixPosition(fan.legs[j].paw.matrixWorld)
        if (!Number.isFinite(at.x+at.y+at.z)) throw Error('Nonfinite sole')
        if (n && Math.abs(at.y-ground(at.x,at.z))<1e-6 && Math.abs(last.y-ground(last.x,last.z))<1e-6) {
          grounded++
          slip=Math.max(slip,at.distanceTo(last))
        }
        last.copy(at)
      }
      if (joined) mismatch=Math.max(mismatch,Math.hypot(m.x-joined.line[i].x,m.z-joined.line[i].z))
      if (parked) room=Math.min(room,Math.hypot(m.x-car.x,m.z-car.z)-car.radius)
      for (let j=0;j<i;j++) minGap=Math.min(minGap,Math.hypot(m.x-group.line[j].x,m.z-group.line[j].z))
      steps++
    }
  }
  console.log(JSON.stringify({fps,parked,steps,grounded,slipMm:slip*1000,minGap,room,maxSpeed,mismatch,ms:performance.now()-start}))
  if (!grounded || slip>.001 || mismatch>.001 || minGap<.54 || room<.38) throw Error('Walk check failed')
}
set.dispose()
