import { Group, Mesh, Quaternion, Sphere, Vector3, Euler, type Material } from 'three/webgpu'
import { nearestImage, wrapDelta, wrapDistance } from '../../../shared/wrap'
import type { CoveredWarm, Game } from '../../core/Game'
import { nextTask } from '../../core/sliced'
import { vehiclePartsMissing, wantVehicle } from '../../core/lateVehicleParts'
import { curveFactor, curveOffset } from '../curve'
import { groups, GROUP_VEHICLE, RAPIER } from '../../core/physics'
import { CYBER_WHEELS } from '../../vehicles/cyber/Cyber'
import { createLiquidState } from '../../vehicles/lava'
import { CyberSkin } from '../../vehicles/cyber/CyberSkin'
import { loadCyberShape } from '../../vehicles/cyber/stockBase'
import { CYBER_CONFIG } from '../../vehicles/cyber/params'
import { CYBER_SHAPE } from '../../vehicles/cyber/shape'
import { detailDistances } from '../../vehicles/skins/mergeStatic'
import { worldVehicles } from '../people'
import { dayNow } from '../sky/dayCycle'
import type { HeightSampler } from '../terrain/sampler'
import { Lane, traffic, envelope } from './motion'
import type { TrafficPlan } from './plan'
import type { ColonyPart } from './colony'
import { lookout, townCircuit } from './tour'
import { headlightLevel } from '../headlightDaylight'
import { convoyLights } from './convoyLights'

const paint=[0xced1d2,0xdf6a26,0x305a71,0x353c43,0xb69d78,0x913d2c]
const lift=CYBER_SHAPE.ground
const up=new Vector3(0,1,0)
const wheel=new Vector3()
const euler=new Euler(0,0,0,'YXZ')
const rotation=new Quaternion()
const pos=new Vector3()

export async function prepareTrucks(cancelled:()=>boolean) {
  const root=new Group()
  root.name='Rift road traffic'
  root.userData.vehicleFleet=true
  function model(id:number) {
    const config=id%4===1?CYBER_CONFIG.knobby:CYBER_CONFIG.standard
    const skin=new CyberSkin(CYBER_WHEELS,CYBER_SHAPE,config)
    // Bind the same heat and wet surface inputs as a driven vehicle before
    // the async skin attaches. These trucks stay dry. Omitting the owner
    // gives the same paint, trim and tyres three different shader graphs.
    skin.object.userData.vehicleHeat=createLiquidState()
    let detail: (d:number,remote:boolean)=>void=()=>{}
    skin.object.userData.registerVehicleDetail=(fn:typeof detail)=>{
      detail=fn
      return ()=>{detail=()=>{}}
    }
    skin.setColors(paint[id%paint.length],paint[(id+1)%paint.length],paint[(id+3)%paint.length])
    root.add(skin.object)
    return {skin,select:(d:number)=>detail(d,true),distance:0,body:null as RAPIER.RigidBody|null}
  }
  const models:ReturnType<typeof model>[]=[]
  let ready=false
  try {
    // A cold first truck otherwise builds the shared stock geometry and
    // batches all three detail levels in one task. The skins reuse these shapes.
    if(typeof window!=='undefined'){
      for(const config of [CYBER_CONFIG.knobby,CYBER_CONFIG.standard]){
        await nextTask()
        if(cancelled())return
        await loadCyberShape(config)
      }
      await nextTask()
    }
    let start=performance.now()
    for(let i=0;i<12;i++){
      if(i===1||i===2||performance.now()-start>=6){
        await nextTask()
        start=performance.now()
      }
      if(cancelled())return
      const m=model(i)
      models.push(m)
      await m.skin.ready
      const plume=m.skin.object.getObjectByName('cyber-cold-gas-plume')
      if(plume)plume.visible=false
    }
    ready=true
  } finally {
    if(cancelled()||!ready) for(const m of models)m.skin.dispose()
  }
  if(cancelled())return
  return { root, models, dispose() { for(const m of models)m.skin.dispose() } }
}

export async function makeFleet(game: Game, ground: HeightSampler, plan: TrafficPlan, cancelled:()=>boolean,
  town?:ColonyPart, spillMaterial?:Material,
  prepared?: NonNullable<Awaited<ReturnType<typeof prepareTrucks>>>) {
  const trucks=prepared??await prepareTrucks(cancelled)
  if(!trucks)return
  const {root,models}=trucks
  const size=ground.data.size,streets=town?.roads
  const lane=new Lane(plan,streets?townCircuit(plan,streets,size):plan,size)
  const climb=streets?new Lane(plan,lookout(streets),size,5):undefined
  const height=(x:number,z:number,referenceY?:number)=>{
    const bed=ground.heightAt(x,z)
    if(referenceY===undefined)return bed
    const deck=town?.roadHeight?.(nearestImage(x,plan.town.x,size),nearestImage(z,plan.town.z,size),referenceY)
    return deck===undefined?bed:Math.max(bed,deck)
  }
  const sim=traffic(lane,size,height,dayNow(),climb)
  const order=sim.trucks.slice()
  const lamps=spillMaterial && convoyLights(root,spillMaterial,height,models.length)
  const {world,camera}=game
  // Keep every level available to the covered poses. In play test each
  // camera (including shadow passes) against the truck on the curved road.
  const hull=new Sphere(), bend=new Vector3()
  for(const {skin} of models){
    const intersects: Mesh['intersectsFrustum']=frustum=>{
      if(!game.worldInView || game.isApplyingQuality)return true
      const p=skin.object.position
      curveOffset(p.x,p.y,p.z,bend)
      hull.center.copy(p).add(bend)
      hull.radius=10*(1+Math.max(0,p.y+10)*curveFactor())
      return frustum.intersectsSphere(hull)
    }
    skin.object.traverse(o=>{
      if(!(o instanceof Mesh))return
      o.intersectsFrustum=intersects
      o.userData.curvedBounds=true
      o.frustumCulled=true
    })
  }
  function pose(id:number,ref:PointRef) {
    const p=sim.trucks[id].pose
    rotation.setFromEuler(euler.set(p.pitch,Math.atan2(-p.dx,-p.dz),p.roll))
    pos.copy(up).applyQuaternion(rotation).multiplyScalar(lift)
    pos.x+=nearestImage(p.x,ref.x,size)
    pos.y+=p.y
    pos.z+=nearestImage(p.z,ref.z,size)
  }
  // On a fast build the ordinary scenery sweep can still be ahead of us.
  // Keep the convoy out until its dedicated draw, even with culling off.
  let waiting=!!game.holdDraws
  root.visible=!waiting
  let presented=false
  function draw(){
    if (!presented && game.worldInView) {
      presented=true
      root.visible=true
      waiting=false
    }
    const {near:full,far}=detailDistances()
    const middle=(full+far)/2
    const night=headlightLevel(game.scene)
    lamps?.begin()
    for(const t of sim.trucks){
      const m=models[t.id],obj=m.skin.object
      pose(t.id,camera.position)
      obj.position.copy(pos)
      obj.quaternion.copy(rotation)
      m.distance=pos.distanceTo(camera.position)
    }
    order.sort((a,b)=>models[a.id].distance-models[b.id].distance)
    // Only the close model needs instanced running gear. The middle one has
    // its own wheels and the same windows, even if a driver skips the dive.
    const detailReady=!vehiclePartsMissing('cyber')
    if(!detailReady && game.worldInView && (game.landingSettled || models[order[0].id].distance<55))wantVehicle('cyber')
    for(const [rank,t] of order.entries()){
      const {skin,select,distance}=models[t.id]
      const near=detailReady&&rank===0&&distance<55
      select(near?0:rank<4&&distance<150?middle:2000)
      const on=!t.blink&&!t.parked
      skin.setLights(t.held>0,on,night)
      if(lamps && on && night>0) lamps.add(t,skin.object,distance,night)
      if(!near)continue
      const next=t.lane.sample(t.s+5)
      const side=wrapDelta(t.pose.x,next.x,size)*t.pose.dz-wrapDelta(t.pose.z,next.z,size)*t.pose.dx
      const steer=t.parked?0:Math.max(-.55,Math.min(.55,side*.25))
      CYBER_WHEELS.forEach((w,i)=>{
        wheel.set(w.side*CYBER_SHAPE.hub.x,CYBER_SHAPE.wheelRadius-lift,-CYBER_SHAPE.hub.z*w.axle)
        skin.setWheel(i,wheel,w.front?steer:0,-t.s/CYBER_SHAPE.wheelRadius)
      })
    }
    lamps?.end()
  }
  function chassis(){
    const body=world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
      .setTranslation(pos.x,pos.y,pos.z).setRotation(rotation))
    world.createCollider(RAPIER.ColliderDesc.cuboid(1.06,.75,2.8)
      .setTranslation(0,.24,0).setRestitution(0).setFriction(.1)
      .setCollisionGroups(groups(GROUP_VEHICLE,GROUP_VEHICLE)),body)
    return body
  }
  function tick(dt:number) {
    const vehicles=worldVehicles()
    if(!presented && !game.worldInView){
      sim.sync(dayNow())
      return
    }
    sim.tick(dayNow(),dt,vehicles)
    const ref=vehicles[0]??camera.position
    for(const t of sim.trucks){
      const m=models[t.id]
      pose(t.id,ref)
      // A solid chassis, never a floor for the suspension rays. Keep the
      // same bodies as the player crosses a seam or moves the camera.
      if(!m.body || !m.body.isEnabled()){
        // Never insert a solid into a saved pose or a late loading player.
        if(vehicles.some(v=>Math.abs(v.y-pos.y)<envelope(v)+2 &&
          wrapDistance(v.x,v.z,pos.x,pos.z,size)<envelope(v)+3.3))continue
        if(!m.body)m.body=chassis()
        else {
          m.body.setTranslation(pos,false)
          m.body.setRotation(rotation,false)
          m.body.setEnabled(true)
        }
      }
      const old=m.body.translation()
      if(Math.abs(old.x-pos.x)>size/2||Math.abs(old.z-pos.z)>size/2)m.body.setTranslation(pos,false)
      m.body.setNextKinematicTranslation(pos)
      m.body.setNextKinematicRotation(rotation)
    }
  }
  function* meshes(){
    if(waiting)return
    if(lamps)yield lamps.mesh
    // Entry poses a pair at every detail below. Forcing hidden children
    // into the world sweep would also submit all three bodies, the wheels
    // and idle jets of every distant truck. Quality changes have no such poses.
    if(game.holdDraws && !game.isApplyingQuality)return
    for(const m of models){
      const list:Mesh[]=[]
      m.skin.object.traverse(o=>{if(o instanceof Mesh)list.push(o)})
      yield* list
    }
  }
  // Discovery needs one truck of each tread at each distance. Confirmation
  // still submits all twelve with their own paint and wheel transforms.
  function drawMasked(cover: CoveredWarm, scenery: boolean) {
    const saved: [Mesh,number][]=[]
    if (scenery && lamps) {
      saved.push([lamps.mesh,lamps.mesh.layers.mask])
      lamps.mesh.layers.disableAll()
    }
    for (const [i,model] of models.entries()) {
      if (!scenery && i%4 < 2) continue
      model.skin.object.traverse(o=>{
        if(o instanceof Mesh){
          saved.push([o,o.layers.mask])
          o.layers.disableAll()
        }
      })
    }
    try{cover.draw()}finally{for(const [o,mask] of saved)o.layers.mask=mask}
  }
  let sceneryReady=false
  async function warm(cover:CoveredWarm){
    // Discover the scenery once without compiling the trucks in the same
    // task. Restore visibility before yielding, even on an aborted entry.
    waiting=false
    root.visible=true
    const discovering = !sceneryReady
    if(discovering){
      // HiddenMeshes makes every precompile mesh and its parents visible.
      // Exclude each mesh by layer so the draw cannot reopen the convoy.
      drawMasked(cover,true)
      await nextTask()
      if(cancelled())return
      sceneryReady=true
      // Allocate under the cover. Only the first live tick knows where
      // everybody landed and whether it is safe to enable each body.
      if(!presented && game.holdDraws)for(const t of sim.trucks){
        const m=models[t.id]
        if(m.body)continue
        pose(t.id,camera.position)
        m.body=chassis()
        m.body.setEnabled(false)
      }
    }
    const aim=camera.getWorldDirection(new Vector3()).multiplyScalar(12).add(camera.position)
    try{
      const {near,far}=detailDistances()
      // Each group of four starts with a standard truck and a knobby one.
      // Show one pair per detail level together in the same covered draw.
      for (const [level,d] of [0,(near+far)/2,2000].entries()){
        const first=level*4
        for(const m of models.slice(first,first+2)){
          m.select(d)
          m.skin.object.position.copy(aim)
        }
      }
      if (discovering) drawMasked(cover,false)
      else cover.draw()
    } finally {if(!presented)sim.sync(dayNow());draw()}
  }
  function dispose(){
    lamps?.dispose()
    root.removeFromParent()
    for(const m of models){
      if(m.body?.isValid())world.removeRigidBody(m.body)
      m.skin.dispose()
    }
  }
  draw()
  game.scene.add(root)
  return {fixedUpdate:tick,draw,meshes,warm,dispose,sim}
}

interface PointRef { x:number; z:number }
