import { sampleBodyHeadlight } from '../../vehicles/effects/headlights'
import { warmGear } from '../../gear/warm'
import { shoalTraffic } from './fishLamp'
import { reactiveFauna, thermalVents } from '../../../shared/previewParams'
import { params, worldGravity } from '../../../shared/params'
import { SURF_SHOAL_MIN, evalSurfField, type SurfSample } from '../../../shared/water/surfBreaks'
import { waterSurfHeight } from './params'
import { waterTime } from './seaWaves'
import { seaLevel } from '../seaLevel'
import * as THREE from 'three/webgpu'
import { Vector3 } from 'three/webgpu'
import type { Game, System } from '../../core/Game'
import { FarGroup } from '../../core/farGroup'
import { wrapDistance } from '../../../shared/wrap'
import type { Terrain } from '../Terrain'
import { applyWaterQuery } from './params'
import type { LiquidTransitionFx, Vehicle, VehicleObjectEvents } from '../../vehicles/Vehicle'
import type { PlayerSlot } from '../../vehicles/PlayerSlot'
import { net } from '../../net'
import { Ripples, rippleField, waterRipples } from './ripples'
import { liquidsAhead } from './liquidsAhead'
import { wakeTier } from './wakeCaustics'
import { Spray, waterSpray, waterTyreSpray } from './spray'
import { VehicleLiquidFx, localBox } from './vehicleWaterFx'
import { setBodySplash, setSplash } from './splash'
import { Underwater, cameraMedium, liquidSurfaceSlope, waterUnderwater } from './underwater'
import { isInsideActiveCockpit, syncCutout } from './vehicleCutout'
import { Motes } from './motes'
import { setLavaContacts, type LavaContact } from '../../fx/material'
import { newLavaWakeState, stepLavaWake, type LavaWakeState } from '../../fx/lavaWake'
import { Waterline } from './waterline'
import { UnderwaterBubbles } from './bubbles'
import { lensWash, newLensState, stepLens } from './underwaterCamera'
import { CAMERA_MODE, camMode, normalizeCameraMode } from '../../core/ChaseCamera'
import { easeWake, inlandClearance, submergedFraction, wakePresence } from './waterEffectsMath'
import { AcrossSurface, cameraSubmergedInRiver, riverMeshCoversCamera, trackedAcrossWater, unsortedTransparent, type AcrossWaterMode } from './acrossSurface'
import type { TerrainData } from '../terrain/generate'
import { syncWaterHalves } from './sideOfSurface'
import { submergedThrusters } from '../../vehicles/thrusterOutlets'
import { lensCoverNow, waterlineProbeNow } from './drawnSurface'
import { AbyssalFauna, type FaunaStimulus, collectFaunaFlashes, decayFaunaFlashes, emitFaunaFlash } from './AbyssalFauna'
import { activeAbyssalFauna, setActiveAbyssalFauna } from './activeAbyssalFauna'
import { forEachActiveShot, onDisturbance } from '../disturbance'
import { exciteBioGlow } from '../terrain/bioGlow'
import { liquidDaylight } from './daylight'
import { updateDirectWaterSubject } from './directOptics'

/** Heights (m) of a hovercraft's hull and of a jet above the liquid where they stop disturbing it. */
const HOVER_REACH=6,JET_REACH=5,INV_HOVER_REACH=1/HOVER_REACH,INV_JET_REACH=1/JET_REACH
/** Metres from the camera within which a vehicle can stir the deep-sea fauna, and how many may at once. */
const FAUNA_STIR_REACH=140,FAUNA_STIR_REACH_SQ=FAUNA_STIR_REACH*FAUNA_STIR_REACH,FAUNA_STIRRERS=8
/** Metres from the camera within which transparent vehicle parts are sorted against the water. */
const SORT_REACH=400,SORT_REACH_SQ=SORT_REACH*SORT_REACH
const EMPTY_STIMULI:readonly FaunaStimulus[]=[]
const EMPTY_LAVA_CONTACTS:LavaContact[]=[]
const compareLavaHit=(a:{d2:number},b:{d2:number})=>a.d2-b.d2

/** Register after Environment and ChaseCamera. The live net binding includes later joins. */
/** Seconds clear of the water before a skip's touchdown splashes again (src/vehicles/skip.ts). */
const SKIP_TOUCHDOWN_GAP=.15
export class WaterEffects implements System {
  private readonly wheelAt=new Vector3()
  private lastCamPosX=NaN
  private lastCamPosY=NaN
  private lastCamPosZ=NaN
  private lastCamQx=NaN
  private lastCamQy=NaN
  private lastCamQz=NaN
  private lastCamQw=NaN
  private lastAcrossBelow:boolean|null=null
  private lastAcrossInRiver=false
  private syncedStaticAcross=new WeakSet<THREE.Object3D>()
  /** When each vehicle last planed on the water, by this system's clock. */
  private readonly planingAt=new WeakMap<object,number>()
  private time=0
  readonly ripples:Ripples
  readonly spray:Spray
  /** Molten spray and glowing wakes for vehicles in lava. */
  readonly lavaSpray:Spray
  readonly underwater:Underwater
  readonly bubbles:UnderwaterBubbles
  readonly motes:Motes
  readonly waterline:Waterline
  /** Jellies and mantas in the deep (AbyssalFauna.ts). */
  readonly fauna:AbyssalFauna
  private size=-1
  /** Each vehicle's shown wake, 0 to 1 (wakePresence, eased). */
  private readonly wake=new WeakMap<Vehicle,number>()
  private readonly entryCrossings=new Map<Vehicle,number>()
  private ids=new WeakMap<Vehicle,string>()
  private serial=0
  private point=new Vector3()
  private velocity=new Vector3()
  private readonly transitionFx: LiquidTransitionFx = { vent: 0, plunge: 0, seq: 0 }
  private readonly shape:{ball:number;air:'cushion'|'downwash'|null;near:number;beam:number;mass:number;under:number;height:number;transitionVent:number;transitionPlunge:number;transitionSeq:number}={ball:0,air:null,near:0,beam:1,mass:30,under:-1,height:1,transitionVent:0,transitionPlunge:0,transitionSeq:0}
  constructor(private game:Game,private terrain:Terrain,private slot:PlayerSlot,private bots:{readonly vehicles:readonly Vehicle[]}){
    this.ripples=rippleField;this.ripples.attach(game.renderer);this.spray=new Spray(game.scene,this.ripples,terrain);this.lavaSpray=new Spray(game.scene,this.ripples,terrain,'lava');this.vehicleFx=new VehicleLiquidFx(terrain,this.spray);
    // Idle spray is hidden (Spray.settleDrawn): the gear warm-up exposes only the active world's
    // liquid sprays so waterless worlds skip water-spray/foam and lava-free worlds skip lava-spray/foam.
    this.unwarmSpray=warmGear(game,[],undefined,()=>{
      const out:THREE.Mesh[]=[]
      if(this.hasWaterNow())out.push(...this.spray.meshes)
      if(this.hasLavaNow())out.push(...this.lavaSpray.meshes)
      return out
    })
    this.underwater=new Underwater(game,terrain);this.bubbles=new UnderwaterBubbles(game.scene,terrain,game.camera)
    this.motes=new Motes(game.scene);this.waterline=new Waterline(game.scene)
    this.fauna=new AbyssalFauna(game.scene,terrain,game.camera,true)
    setActiveAbyssalFauna(this.fauna)
    this.unregen=terrain.onRegenerate?.(()=>this.resetForWorld(terrain.regeneratedByReshape?.()))
    this.hideUnusedLiquidMeshes()
    // A world seam moves the player a whole tile and the world is redrawn round it: spray left
    // behind moves the same way. (The ripple field wraps at the tile, so it needs nothing.)
    this.listen(slot.current,true)
    // The player changed vehicle: follow the seam shifts of the new one.
    this.unfollow=slot.onChange((next,previous)=>{this.listen(previous,false);this.listen(next,true)})
    // A shot hitting the surface splashes through the same sprays (splash.ts).
    setSplash(game,(at,kind,speed)=>(kind==='lava'?this.lavaSpray:this.spray).impact(at,speed))
    // A breaching whale shark (#717) splashes as a vehicle of its mass and beam would.
    setBodySplash(game,(at,vel,beam,mass)=>this.spray.bodyEntry(at,vel,beam,mass),
      (at,radius,ring)=>this.spray.bodyFoam(at,radius,ring),
      (at,yaw,side,ringOnly,speed=0)=>{
        if (ringOnly) { this.ripples.splash(at.x,at.z,.15,.1); return }
        if (at.distanceToSquared(game.camera.position)>40*40) return
        this.ripples.splash(at.x,at.z,.26,.19)
        this.spray.footfall(at,yaw,side,speed)
        this.spray.bodyFoam(at,.21)
      },
      (at,yaw,strength)=>{
        if (at.distanceToSquared(game.camera.position)<=40*40) this.spray.shed(at,yaw,strength)
      })
    // Underwater laser/plasma entries and impacts excite both deep-sea fauna and seabed bioluminescence (#188).
    this.unwatchDisturbance=onDisturbance((x,y,z,radius)=>{
      if(!this.hasWaterNow())return
      if(this.terrain.liquidKindAt?.(x,z)!=='water')return
      const surface=this.terrain.liquidHeightAt?.(x,z,y)??-Infinity
      if(!Number.isFinite(surface)||y>surface+4)return
      const strength=Math.min(1,Math.max(0.55,radius*0.45))
      emitFaunaFlash(x,y,z,strength)
      exciteBioGlow(x,y,z,strength*0.85)
    })
  }
  private onTileShift=({dx,dz}:{dx:number;dz:number})=>{this.spray.shift(dx,dz);this.lavaSpray.shift(dx,dz)}
  /** `?water=1` preview switch: applied once play has begun, after any room state lands. */
  private queryApplied=false
  private readonly vehicleList:Vehicle[]=[]
  private collectVehicles(activeVehicles:Iterable<Vehicle>):readonly Vehicle[]{
    const list=this.vehicleList
    list.length=0
    const player=this.player
    list.push(player)
    if(Array.isArray(activeVehicles)){
      for(let i=0;i<activeVehicles.length;i++){
        const v=activeVehicles[i]
        if(v!==player)list.push(v)
      }
    }else{
      for(const v of activeVehicles)if(v!==player)list.push(v)
    }
    return list
  }
  private unsortedClock=0
  private readonly unsortedWarned=new WeakSet<THREE.Object3D>()
  /**
   * Development builds only: every two seconds, name in the console each visible transparent
   * mesh that nothing sorts against the water (acrossSurface.ts waterSortOf). Such a mesh draws
   * crisp on top of the sea when it is under it (#736). Each is named once.
   */
  private warnUnsorted(dt:number){
    this.unsortedClock+=dt
    if(this.unsortedClock<2)return
    this.unsortedClock=0
    for(const mesh of unsortedTransparent(this.game.scene)){
      if(this.unsortedWarned.has(mesh))continue
      let shown=true
      for(let o:THREE.Object3D|null=mesh;o;o=o.parent)if(!o.visible){shown=false;break}
      if(!shown)continue
      this.unsortedWarned.add(mesh)
      console.warn(`[water] transparent mesh "${mesh.name||mesh.type}" (material "${(Array.isArray(mesh.material)?mesh.material[0]:mesh.material)?.name||'?'}", render order ${mesh.renderOrder}) is not sorted against the water: under the surface it will draw on top of it. Register it with registerAcrossWater or attachWaterHalf (src/world/water/acrossSurface.ts, sideOfSurface.ts; AGENTS.md, water transparency).`)
    }
  }
  private lastHasW:boolean|null=null
  private lastHasL:boolean|null=null
  private liquidEnvEpoch=0
  private lastEnvSea=Number.NaN
  private lastLiquidKindFn:Terrain['liquidKindAt']|undefined
  private acrossEpoch=0
  private lastCamDryX=Number.NaN
  private lastCamDryZ=Number.NaN
  private lastCamDryEpoch=-1
  private readonly vehicleDry=new WeakMap<Vehicle,{x:number;y:number;z:number;dry:boolean;envEpoch:number;stillFrames:number;clearX:number;clearZ:number;clearEnvEpoch:number;clearOk:boolean;acrossEpoch:number}>()
  private readonly objDry=new WeakMap<THREE.Object3D,{x:number;y:number;z:number;dry:boolean;envEpoch:number;stillFrames:number;clearX:number;clearZ:number;clearEnvEpoch:number;clearOk:boolean;acrossEpoch:number}>()
  private readonly framePosMap=new Map<Vehicle,{x:number;y:number;z:number}>()
  private readonly frameVelMap=new Map<Vehicle,{x:number;y:number;z:number}>()
  private readonly framePosPool:{x:number;y:number;z:number}[]=[]
  private readonly zeroVel={x:0,y:0,z:0}
  private getDryState(v:Vehicle){
    let st=this.vehicleDry.get(v)
    if(!st){
      st={x:Number.NaN,y:Number.NaN,z:Number.NaN,dry:false,envEpoch:-1,stillFrames:0,clearX:Number.NaN,clearZ:Number.NaN,clearEnvEpoch:-1,clearOk:false,acrossEpoch:-1}
      this.vehicleDry.set(v,st)
      this.objDry.set(v.object,st)
    }else if(this.objDry.get(v.object)!==st){
      this.objDry.set(v.object,st)
    }
    return st
  }
  renderUpdate(dt:number){
    const safeDt=Number.isFinite(dt)&&dt>0?dt:0
    dt=safeDt
    this.time+=safeDt
    this.vehicleFx.time=this.time
    if(!this.queryApplied&&this.game.time>2){this.queryApplied=true;applyWaterQuery()}
    const {game,terrain}=this,size=terrain.wrapSize??terrain.size
    const hasW=this.hasWaterNow(),hasL=this.hasLavaNow()
    const seaNow=seaLevel()
    if(
      size!==this.size||hasW!==this.lastHasW||hasL!==this.lastHasL
      ||seaNow!==this.lastEnvSea||terrain.liquidKindAt!==this.lastLiquidKindFn
    ){
      if(size!==this.size){this.size=size;this.ripples.configure(size)}
      if(hasW!==this.lastHasW||hasL!==this.lastHasL){
        this.lastHasW=hasW;this.lastHasL=hasL
        this.hideUnusedLiquidMeshes()
      }
      this.lastEnvSea=seaNow
      this.lastLiquidKindFn=terrain.liquidKindAt
      this.liquidEnvEpoch++
    }
    if(hasW)this.spray.update(dt)
    if(hasL)this.lavaSpray.update(dt)
    if(import.meta.env.DEV&&hasW)this.warnUnsorted(dt)
    const activeVehicles=net?net.audibleVehicles():this.bots.vehicles
    const sprayOrRipples=waterSpray.value||waterRipples.value
    const lavaHits=this.lavaHits
    lavaHits.length=0
    let lavaHitCount=0
    let playerWaterSurface:number|undefined
    let playerPos:{x:number;y:number;z:number}|null=null
    let playerVel:{x:number;y:number;z:number}|null=null
    const cachedSurf=this.vehicleWaterSurf
    if(cachedSurf.size>0)cachedSurf.clear()
    const framePosMap=this.framePosMap
    if(framePosMap.size>0)framePosMap.clear()
    const frameVelMap=this.frameVelMap
    if(frameVelMap.size>0)frameVelMap.clear()
    const camPos=game.camera.position,halfSize=size*0.5,invSize=size>0?1/size:0
    let vehicles:readonly Vehicle[]|null=null
    this.entryCrossings.clear()
    if(sprayOrRipples){
      vehicles=this.collectVehicles(activeVehicles)
      const player=this.player
      const envEpoch=this.liquidEnvEpoch
      for(let vi=0;vi<vehicles.length;vi++){
        const v=vehicles[vi]
        if(v.detached||!game.world.getRigidBody(v.body.handle))continue
        const p=v.body.translation()
        if(!Number.isFinite(p.x+p.y+p.z))continue
        const isPlayer=v===player
        if(isPlayer)playerPos=p
        let fp=this.framePosPool[vi]
        if(!fp){fp={x:0,y:0,z:0};this.framePosPool[vi]=fp}
        fp.x=p.x;fp.y=p.y;fp.z=p.z
        framePosMap.set(v,fp)
        const rawDx=p.x-camPos.x,rawDz=p.z-camPos.z
        const x=rawDx<=halfSize&&rawDx>=-halfSize||!(invSize>0)?p.x:p.x-Math.round(rawDx*invSize)*size
        const z=rawDz<=halfSize&&rawDz>=-halfSize||!(invSize>0)?p.z:p.z-Math.round(rawDz*invSize)*size
        const dxCam=x-camPos.x,dzCam=z-camPos.z
        const d2Cam=dxCam*dxCam+dzCam*dzCam
        if(d2Cam>22500)continue
        const dryState=this.getDryState(v)
        if(dryState.dry&&dryState.envEpoch===envEpoch&&dryState.x===x&&dryState.y===p.y&&dryState.z===z){
          if(dt>0&&dryState.stillFrames<2)dryState.stillFrames++
          if(dryState.stillFrames>=2){frameVelMap.set(v,this.zeroVel);if(isPlayer)playerVel=this.zeroVel}
          cachedSurf.set(v.object,-Infinity)
          if(isPlayer)playerWaterSurface=-Infinity
          this.vehicleFx.markClear(v)
          continue
        }
        dryState.stillFrames=0
        const kind=terrain.liquidKindAt?.(x,z)
        // On land the vehicle is clear of any liquid: an entry from here splashes (issue 498).
        if(!kind){
          dryState.dry=true;dryState.x=x;dryState.y=p.y;dryState.z=z;dryState.envEpoch=envEpoch
          cachedSurf.set(v.object,-Infinity);if(isPlayer)playerWaterSurface=-Infinity;this.vehicleFx.markClear(v);continue
        }
        dryState.dry=false;dryState.clearOk=false;dryState.acrossEpoch=-1
        const surface=terrain.liquidHeightAt?.(x,z,p.y)??-Infinity
        const waterSurf=kind==='water'?surface:-Infinity
        cachedSurf.set(v.object,waterSurf)
        if(isPlayer)playerWaterSurface=waterSurf
        if(!Number.isFinite(surface)){this.vehicleFx.markClear(v);continue}
        let velocity:{x:number;y:number;z:number}|null=null
        // What the vehicle presses on the liquid without touching it, from the vehicle itself (issue 498).
        const air=v.zorbed?null:v.liquidAir()
        // Its wheels this frame, its lowest point (body or tyre) and whether that just went in.
        const wheelCount=this.vehicleFx.place(v,p,x-p.x,z-p.z)
        const lowest=this.vehicleFx.lowestPoint(v,p,wheelCount)
        velocity=v.body.linvel();frameVelMap.set(v,velocity);if(isPlayer)playerVel=velocity
        const crossing=this.vehicleFx.entryCrossing(v,lowest,surface,velocity)
        if(crossing&&kind==='water')this.entryCrossings.set(v,Math.max(1,Math.max(0,-velocity.y)+Math.hypot(velocity.x,velocity.z)*.5))
        if(kind==='lava'){
          const minSubmerge=air==='cushion'?0:-0.35
          if(surface-p.y>minSubmerge){
            const radius=v.zorbed?Math.max(1.8,v.zorb.radius*1.15):air==='downwash'?2.9:Math.max(2.2,this.vehicleFx.halfBeam(v)*1.6)
            let slot=this.lavaPool[lavaHitCount]
            if(!slot){slot={d2:0,c:{x:0,y:0,z:0,radius:0}};this.lavaPool[lavaHitCount]=slot}
            slot.d2=d2Cam;slot.c.x=x;slot.c.y=surface;slot.c.z=z;slot.c.radius=radius
            this.wakeInLava(v,dt,slot.c,velocity)
            lavaHits.push(slot)
            lavaHitCount++
          }
        }
        // Skip Rapier WASM collider scans when well above cushion/downwash reach or deeply submerged.
        const airMargin=air?18:10
        const deepSubmerged=p.y<surface-8&&!v.zorbed&&!air
        if((p.y>surface+airMargin)||deepSubmerged||(p.y<surface-8&&!v.zorbed&&this.wake.get(v)===0)){
          const existingId=this.ids.get(v)
          if(p.y>surface+airMargin&&!existingId)continue
          let presence=0
          if(deepSubmerged){
            const prev=this.wake.get(v)??1
            if(prev>0){presence=easeWake(prev,0,dt);this.wake.set(v,presence)}
          }
          if(!velocity){velocity=v.body.linvel();frameVelMap.set(v,velocity);if(isPlayer)playerVel=velocity}
          this.point.set(x,surface,z);this.velocity.set(velocity.x,velocity.y,velocity.z)
          this.shape.under=p.y>surface?surface-p.y:surface-p.y-2;this.shape.height=1;this.shape.ball=0;this.shape.air=null;this.shape.near=0;this.shape.beam=this.vehicleFx.halfBeam(v);this.shape.mass=v.mass;this.shape.transitionVent=0;this.shape.transitionPlunge=0;this.shape.transitionSeq=0
          let id=existingId;if(!id){id=`water-${++this.serial}`;this.ids.set(v,id)}
          if((kind==='lava'?this.lavaSpray:this.spray).vehicle(id,this.point,this.velocity,presence,dt,this.shape,false,crossing))this.vehicleFx.stats.entrySplashes++
          if(kind==='water'&&!(p.y>surface+airMargin)){
            this.vehicleFx.wheelStrikes(v,dt,wheelCount,velocity)
            this.vehicleFx.tyreSpray(v,dt,wheelCount,surface,p,velocity,waterTyreSpray.value)
          }
          continue
        }
        // A Zorb's ball is what meets the water: when zorbed in water, bottom/top/realBottom/realTop
        // come solely from the ball collider, so skip scanning the chassis colliders via Rapier FFI.
        const ball=v.zorbed?v.zorb.collider:null
        const zorbWaterOnly=Boolean(ball&&v.zorb.radius>0&&kind==='water')
        let bottom=Infinity,top=-Infinity,realBottom=Infinity,realTop=-Infinity
        if(!zorbWaterOnly){
          // Single Rapier collider pass computes both oriented chassis cuboids (bottom/top)
          // and full solid bounds including convex hulls (realBottom/realTop), halving WASM FFI calls.
          const nCol=v.body.numColliders()
          for(let i=0;i<nCol;i++){
            const c=v.body.collider(i)
            if(c.isSensor()||(c.isEnabled&&!c.isEnabled()))continue
            const box=localBox(c)
            if(!box)continue
            const q=c.rotation(),t=c.translation()
            const uyX=2*(q.x*q.y+q.w*q.z),uyY=1-2*(q.x*q.x+q.z*q.z),uyZ=2*(q.y*q.z-q.w*q.x)
            const aX=Math.abs(uyX),aY=Math.abs(uyY),aZ=Math.abs(uyZ)
            if(box.rawH){
              const half=aX*box.rawH.x+aY*box.rawH.y+aZ*box.rawH.z
              const lo=t.y-half,hi=t.y+half
              if(lo<bottom)bottom=lo
              if(hi>top)top=hi
              if(lo<realBottom)realBottom=lo
              if(hi>realTop)realTop=hi
              if(box.sameAsRaw)continue
            }
            // The box centre's height after the collider's rotation, and its half height.
            const cy=box.zeroCenter?t.y:t.y+uyX*box.c.x+uyY*box.c.y+uyZ*box.c.z
            const half=aX*box.h.x+aY*box.h.y+aZ*box.h.z
            if(cy+half>realTop)realTop=cy+half
            if(cy-half<realBottom)realBottom=cy-half
          }
        }
        // How high the craft's own hull rides above the liquid, for a cushion or a downwash.
        const clearance=bottom-surface
        // The shared water model displaces columns from body y-.5 to y+.5. A planing
        // buggy's thin skid plate can already be dry while those columns still lift it.
        // Include that same envelope so a supported skimming hull still makes spray.
        bottom=Math.min(bottom,p.y-.5);top=Math.max(top,p.y+.5)
        // Measured over the ball's bottom metre: a floating ball dips only its base, a few per cent
        // of its height, and a skip must still read as an entry.
        if(ball&&v.zorb.radius>0){
          const centre=ball.translation().y
          bottom=centre-v.zorb.radius;top=bottom+1
          // The collider grows in place. A cached shape box can still have its birth radius.
          if(kind==='water'){
            realTop=centre+v.zorb.radius
            realBottom=bottom
          }
        }
        const presence=easeWake(this.wake.get(v)??1,wakePresence(realTop,realTop-realBottom,surface),dt)
        this.wake.set(v,presence)
        this.shape.under=surface-realTop;this.shape.height=realTop-realBottom
        // The ball touches the water at one patch: it leaves one soft trail, not a hull's wake.
        this.shape.ball=ball&&v.zorb.radius>0?v.zorb.radius:0
        // A hovercraft's cushion works the water within about 6 m; a jet's downwash within 5 m,
        // and only while the jet itself is clear of it.
        const hover=air==='cushion',jet=air==='downwash'
        this.shape.air=hover?'cushion':jet?'downwash':null
        this.shape.near=(hover?1-clearance*INV_HOVER_REACH:jet?1-clearance*INV_JET_REACH:0)*presence
        // Half the craft's beam from its own wheels or colliders, not a fixed figure (issue 498).
        this.shape.beam=hover?Math.max(1.6,this.vehicleFx.halfBeam(v)):this.vehicleFx.halfBeam(v) + (v.object.userData?.repulsorLoad ?? 0) * .5
        this.shape.mass=v.mass
        if(kind==='water'&&!v.zorbed&&v.liquidTransitionFx(this.transitionFx)){
          this.shape.transitionVent=this.transitionFx.vent
          this.shape.transitionPlunge=this.transitionFx.plunge
          this.shape.transitionSeq=this.transitionFx.seq
        }else{
          this.shape.transitionVent=0
          this.shape.transitionPlunge=0
          this.shape.transitionSeq=0
        }
        const fraction=submergedFraction(bottom,top,surface)*presence
        let id=this.ids.get(v);if(!id){id=`water-${++this.serial}`;this.ids.set(v,id)}
        if(!velocity){velocity=v.body.linvel();if(isPlayer)playerVel=velocity}
        this.point.set(x,surface,z);this.velocity.set(velocity.x,velocity.y,velocity.z)
        // Send dry intervals too, so re-entry splashes detect the transition.
        // A skip touching down again (src/vehicles/skip.ts): planing after a moment clear of the water.
        const planing=(v.liquidState?.skipping??0)>0,last=this.planingAt.get(v)??-Infinity
        const touchdown=kind==='water'&&planing&&this.time-last>SKIP_TOUCHDOWN_GAP
        if(planing)this.planingAt.set(v,this.time)
        const sprayFraction=kind==='water'&&planing?Math.max(fraction,Math.min(0.45,(v.liquidState?.skipping??0)*0.18)*presence):fraction
        if((kind==='lava'?this.lavaSpray:this.spray).vehicle(id,this.point,this.velocity,sprayFraction,dt,this.shape,touchdown,crossing))this.vehicleFx.stats.entrySplashes++
        if(kind==='water'){
          this.vehicleFx.wheelStrikes(v,dt,wheelCount,velocity)
          this.vehicleFx.tyreSpray(v,dt,wheelCount,surface,p,velocity,waterTyreSpray.value)
        }
      }
    }
    updateDirectWaterSubject(this.player, game.renderer, camPos, size, terrain, playerWaterSurface)
    this.ripples.update(dt,camPos.x,camPos.z)
    let camKind:'lava'|'water'|null=null
    if(waterUnderwater.value){
      if(this.lastCamDryEpoch===this.liquidEnvEpoch&&camPos.x===this.lastCamDryX&&camPos.z===this.lastCamDryZ){
        camKind=null
      }else{
        camKind=terrain.liquidKindAt?.(camPos.x,camPos.z)??null
        if(!camKind){this.lastCamDryX=camPos.x;this.lastCamDryZ=camPos.z;this.lastCamDryEpoch=this.liquidEnvEpoch}
        else this.lastCamDryEpoch=-1
      }
    }
    const camSurface=camKind?terrain.liquidHeightAt?.(camPos.x,camPos.z,camPos.y)??-Infinity:-Infinity
    syncCutout()
    const camDryCockpit=isInsideActiveCockpit(camPos.x,camPos.y,camPos.z)
    this.applyLens(dt,camDryCockpit?-Infinity:(camKind==='water'?camSurface:-Infinity))
    const camQ=game.camera.quaternion
    if(
      camPos.x!==this.lastCamPosX||camPos.y!==this.lastCamPosY||camPos.z!==this.lastCamPosZ
      ||camQ.x!==this.lastCamQx||camQ.y!==this.lastCamQy||camQ.z!==this.lastCamQz||camQ.w!==this.lastCamQw
    ){
      game.camera.updateMatrixWorld()
      this.lastCamPosX=camPos.x;this.lastCamPosY=camPos.y;this.lastCamPosZ=camPos.z
      this.lastCamQx=camQ.x;this.lastCamQy=camQ.y;this.lastCamQz=camQ.z;this.lastCamQw=camQ.w
    }
    this.underwater.update(dt,camDryCockpit?0:lensWash(this.lens),camKind,camSurface)
    syncWaterHalves(camPos.y)
    const camWaterSurface=camKind==='water'?camSurface:-Infinity
    if (hasW) {
      const shoals = reactiveFauna.value > 0 && camPos.y < camWaterSurface
      const needFauna = shoals || this.fauna.needsStimuli()
      if (needFauna) {
        const stimuli = this.faunaStimuli(dt, vehicles ?? activeVehicles, playerPos, playerVel)
        shoalTraffic.vehicles = shoals ? stimuli : EMPTY_STIMULI
        this.fauna.update(dt, stimuli, camKind==='water'?camSurface:NaN)
      } else {
        decayFaunaFlashes(dt)
        if (dt > 0 && camPos.y < camWaterSurface + 12) this.scanShotsForSeabed(size, camPos.x, camPos.y, camPos.z)
        shoalTraffic.vehicles = EMPTY_STIMULI
        this.fauna.update(dt, EMPTY_STIMULI, camKind==='water'?camSurface:NaN)
      }
    } else {
      decayFaunaFlashes(dt)
      shoalTraffic.vehicles = EMPTY_STIMULI
    }
    let splitView=false
    {
      // Skip 4 ocean-wave slope queries when the camera is well away from the liquid surface.
      const nearBand=Math.max(6,game.camera.near*6)
      let sx=0,sz=0
      if(!camDryCockpit&&camKind&&Number.isFinite(camSurface)&&Math.abs(camPos.y-camSurface)<=nearBand){
        const slope=liquidSurfaceSlope(terrain,camPos.x,camPos.z,camSurface,camKind)
        sx=slope.sx;sz=slope.sz
      }
      const cover=lensCoverNow(game.camera)
      this.waterline.update(
        game.camera,
        camDryCockpit?-Infinity:camSurface,
        camDryCockpit?null:camKind,
        this.underwater.tintColour,
        dt,
        camDryCockpit?0:lensWash(this.lens),
        sx,
        sz,
        cover,
      )
      if(this.waterline.mesh.visible && this.lensGroup && !this.lensGroup.mayDraw(camPos))this.waterline.mesh.visible=false
      // At a surface the view is split per pixel (drawnSurface.ts): the motes hang below the line
      // as soon as any of the lens is in the liquid, and never above it.
      const medium=cameraMedium()
      splitView=cover==='split'
      if(cover==='split'||cover==='under')this.motes.update(camKind,1,this.underwater.tintColour,camSurface)
      else this.motes.update(medium.kind,medium.amount,this.underwater.tintColour)
    }
    if (hasW) {
      this.motes.updatePlankton(game, camWaterSurface > camPos.y && !terrain.isFreshwaterSea?.())
      this.trailBubbles(dt,splitView,camWaterSurface,vehicles ?? activeVehicles,playerPos,playerVel)
      this.thrusterBubbles(dt,splitView,camWaterSurface)
      if (waterSpray.value) this.emitSurfCrestMist(dt, terrain, camPos, size)
    }
    if(sprayOrRipples)this.flushLavaContacts(lavaHitCount)
    else this.sinkInLava(dt,activeVehicles)
    if (hasW) {
      if (thermalVents.value && (splitView || camPos.y < camWaterSurface)) this.bubbles.fissures(dt)
      this.bubbles.update(dt,waterUnderwater.value,splitView,camWaterSurface)
    }
    this.sortAcrossSurface(waterUnderwater.value?camWaterSurface:undefined,vehicles ?? activeVehicles)
    this.sortedFrame=this.game.frames
  }
  private surfMistAccum=0
  private surfMistSeed=0x9e3779b9
  private readonly surfMistPos=new Vector3()
  private readonly surfSample:SurfSample={height:0,dhdx:0,dhdz:0,dhdt:0,crest:0,foam:0,weight:0}
  private emitSurfCrestMist(dt:number,terrain:Terrain,camPos:{x:number;y:number;z:number},tileSize:number):void{
    const breaks=terrain.surfBreaks?.()
    if(!breaks||breaks.length===0)return
    const size=tileSize>0?tileSize:2048,invSize=1/size
    let nearestIdx=-1,bestD2=260*260
    for(let i=0;i<breaks.length;i++){
      const b=breaks[i]
      const rawDx=b.cx-camPos.x,rawDz=b.cz-camPos.z
      const dx=rawDx-size*Math.floor(rawDx*invSize+0.5)
      const dz=rawDz-size*Math.floor(rawDz*invSize+0.5)
      const d2=dx*dx+dz*dz
      if(d2<bestD2){bestD2=d2;nearestIdx=i}
    }
    if(nearestIdx<0)return
    this.surfMistAccum=Math.min(4,this.surfMistAccum+Math.max(0,dt)*14)
    if(this.surfMistAccum<1)return
    const b=breaks[nearestIdx]
    const rawDx=b.cx-camPos.x,rawDz=b.cz-camPos.z
    const bx=camPos.x+(rawDx-size*Math.floor(rawDx*invSize+0.5))
    const bz=camPos.z+(rawDz-size*Math.floor(rawDz*invSize+0.5))
    const sea=seaLevel(),t=waterTime(),g=worldGravity.value,hMax=waterSurfHeight.value
    const next01=()=>{
      this.surfMistSeed=(Math.imul(this.surfMistSeed,1664525)+1013904223)>>>0
      return this.surfMistSeed/0x100000000
    }
    let budget=4
    while(this.surfMistAccum>=1&&budget-->0){
      this.surfMistAccum-=1
      const ox=(next01()*2-1)*b.rx*0.82
      const oz=(next01()*2-1)*b.rz*0.82
      const px=bx+ox*b.ux-oz*b.uz
      const pz=bz+ox*b.uz+oz*b.ux
      const dCamSq=(px-camPos.x)*(px-camPos.x)+(pz-camPos.z)*(pz-camPos.z)
      if(dCamSq>220*220)continue
      const depth=sea-terrain.heightAt(px,pz)
      if(!(depth>SURF_SHOAL_MIN))continue
      evalSurfField(breaks,size,px,pz,depth,t,g,hMax,this.surfSample)
      if(this.surfSample.foam>0.34){
        const f=this.surfSample.foam
        this.surfMistPos.set(px,sea+this.surfSample.height+0.15,pz)
        const kick=2.2+f*2.8
        this.spray.crestMist(
          this.surfMistPos,
          -b.ux*kick+(next01()-0.5)*1.4,
          1.4+f*1.8+next01()*0.8,
          -b.uz*kick+(next01()-0.5)*1.4,
          0.35+f*0.42,
        )
      }
    }
  }
  private sortedFrame=-1
  warmCpuDuringBatch(yieldFrame:(label:string)=>Promise<void>){
    return this.fauna.mantaRig.shapeJob.covered(yieldFrame,'manta wings')
  }

  discoverCoveredHelpers(){this.prepareWater(true);this.prepareWorldDraw()}
  prepareCoveredDraw(){this.prepareWater(false)}
  private prepareWater(discover:boolean){
    const water=this.hasWaterNow()
    // A crossing can time out before its covered draw. On a dry world with an arch,
    // prepare the ripples and their wake lighting under this cover while we have it.
    const wakes=water||(liquidsAhead.water&&wakeTier(this.game.renderer))
    if(wakes)this.ripples.prepareCovered(discover)
    this.prepareClimb()
    this.underwater.update(0,0)
    if(wakes)this.underwater.prepareCovered(water)
    syncWaterHalves()
    this.sortedFrame=-1
  }
  // Spray draws only what it has (Spray.settleDrawn), decided here after every system has emitted.
  prepareWorldDraw(){this.spray.settleDrawn();this.lavaSpray.settleDrawn();if(this.sortedFrame===this.game.frames)return;syncWaterHalves(this.game.camera.position.y);this.sortAcrossSurface()}
  private readonly stirrers:FaunaStimulus[]=Array.from({length:FAUNA_STIRRERS},()=>({x:0,y:0,z:0,vx:0,vy:0,vz:0,fx:0,fy:0,fz:-1,beam:0,radius:2.2}))
  private readonly shotStirrers:FaunaStimulus[]=Array.from({length:FAUNA_STIRRERS},()=>({x:0,y:0,z:0,vx:0,vy:0,vz:0,fx:0,fy:0,fz:-1,beam:0,radius:0,presence:0,flash:0.9}))
  private readonly stirring:FaunaStimulus[]=[]
  private readonly unwatchDisturbance:()=>void
  private shotCamX=0
  private shotCamY=0
  private shotCamZ=0
  private shotSize=2048
  private shotCount=0
  private shotAllowBio=false
  private lastShotBioGlow=-Infinity
  private readonly visitShot=(x:number,y:number,z:number,vx:number,vy:number,vz:number)=>{
    if(this.terrain.liquidKindAt?.(x,z)!=='water')return
    const surface=this.terrain.liquidHeightAt?.(x,z,y)??-Infinity
    if(!Number.isFinite(surface)||y>surface+2)return
    const size=this.shotSize,half=size*0.5,invSize=size>0?1/size:0
    const rawDx=x-this.shotCamX,rawDz=z-this.shotCamZ
    const wx=(rawDx<=half&&rawDx>=-half)||!(invSize>0)?x:x-Math.round(rawDx*invSize)*size
    const wz=(rawDz<=half&&rawDz>=-half)||!(invSize>0)?z:z-Math.round(rawDz*invSize)*size
    const dx=wx-this.shotCamX,dz=wz-this.shotCamZ
    if(dx*dx+dz*dz>FAUNA_STIR_REACH_SQ)return
    if(this.shotAllowBio&&this.time-this.lastShotBioGlow>=0.22){
      this.lastShotBioGlow=this.time
      exciteBioGlow(x,y,z,0.75)
    }
    if(this.shotCount>=FAUNA_STIRRERS)return
    const s=this.shotStirrers[this.shotCount++]
    s.x=wx;s.y=y;s.z=wz;s.vx=vx;s.vy=vy;s.vz=vz;s.flash=0.9
    this.stirring.push(s)
  }
  private scanShotsForSeabed(size:number,camX:number,camY:number,camZ:number):void {
    if(this.time-this.lastShotBioGlow<0.22)return
    this.shotSize=size;this.shotCamX=camX;this.shotCamY=camY;this.shotCamZ=camZ
    this.shotCount=FAUNA_STIRRERS;this.shotAllowBio=true
    forEachActiveShot(this.visitShot)
  }
  /**
   * The vehicles near the camera, for the deep-sea fauna to flare at and drift round
   * (AbyssalFauna.ts): where each is in the camera's image of the world, how it moves, and
   * where its headlights point. Beams are lit from dusk to dawn, as the real lamps are, and
   * a Zorb's ball has none.
   */
  private addFaunaStimulus(
    v:Vehicle,size:number,camX:number,camY:number,camZ:number,night:number,dt:number,
    knownPos?:{x:number;y:number;z:number}|null,knownVel?:{x:number;y:number;z:number}|null,
  ):void {
    const out=this.stirring
    if(out.length>=FAUNA_STIRRERS)return
    const cachedPos=knownPos??this.framePosMap.get(v)
    if(!cachedPos&&!this.game.world.getRigidBody(v.body.handle))return
    const p=cachedPos??v.body.translation(),half=size*0.5,invSize=size>0?1/size:0
    const rawDx=p.x-camX,rawDz=p.z-camZ
    const x=rawDx<=half&&rawDx>=-half||!(invSize>0)?p.x:p.x-Math.round(rawDx*invSize)*size
    const z=rawDz<=half&&rawDz>=-half||!(invSize>0)?p.z:p.z-Math.round(rawDz*invSize)*size
    const dx=x-camX,dz=z-camZ
    if(dx*dx+dz*dz>FAUNA_STIR_REACH_SQ)return
    const s=this.stirrers[out.length],l=knownVel??this.frameVelMap.get(v)??v.body.linvel()
    const beam=v.zorbed?0:sampleBodyHeadlight(v.object,dt)??night
    s.x=x;s.y=p.y;s.z=z;s.vx=l.x;s.vy=l.y;s.vz=l.z
    s.beam=beam
    // The body's forward, -z, turned by its rotation (only read by AbyssalFauna when beam > 0).
    if(beam>0){
      const r=v.body.rotation()
      s.fx=-2*(r.x*r.z+r.w*r.y);s.fy=-2*(r.y*r.z-r.w*r.x);s.fz=-(1-2*(r.x*r.x+r.y*r.y))
    }else{
      s.fx=0;s.fy=0;s.fz=-1
    }
    s.radius=v.zorbed?Math.max(1.8,v.zorb.radius*1.15):v.liquidAir()==='downwash'?2.9:2.2
    out.push(s)
  }
  private faunaStimuli(
    dt:number,
    activeVehicles?:Iterable<Vehicle>,
    playerPos?:{x:number;y:number;z:number}|null,
    playerVel?:{x:number;y:number;z:number}|null,
  ):readonly FaunaStimulus[]{
    const {game,terrain}=this,size=terrain.wrapSize??terrain.size,camera=game.camera.position,out=this.stirring
    out.length=0
    const night=THREE.MathUtils.clamp((.6-liquidDaylight.value)*2.5,0,1)
    this.addFaunaStimulus(this.player,size,camera.x,camera.y,camera.z,night,dt,playerPos,playerVel)
    const list=activeVehicles??(net?net.audibleVehicles():this.bots.vehicles)
    if(Array.isArray(list)){
      for(let i=0;i<list.length;i++){const v=list[i];if(v!==this.player)this.addFaunaStimulus(v,size,camera.x,camera.y,camera.z,night,dt)}
    }else{
      for(const v of list)if(v!==this.player)this.addFaunaStimulus(v,size,camera.x,camera.y,camera.z,night,dt)
    }
    // Live underwater laser/plasma bolts and recent impacts/bumps illuminate deep-sea fauna (#188).
    this.shotSize=size;this.shotCamX=camera.x;this.shotCamY=camera.y;this.shotCamZ=camera.z
    this.shotCount=0;this.shotAllowBio=dt>0
    forEachActiveShot(this.visitShot)
    collectFaunaFlashes(dt,camera.x,camera.y,camera.z,size,out)
    return out
  }
  /** Every vehicle's liquid effects that come from its own wheels and bounds (vehicleWaterFx.ts, issue 498). */
  readonly vehicleFx:VehicleLiquidFx
  /** Counters for tests and the capture: entry splashes, tyre strikes, tyre drops (all and per wheel). */
  get fxStats(){return this.vehicleFx.stats}
  /**
   * Transparent parts on the far side of the water from the camera draw before it
   * (acrossSurface.ts): vehicles' canopies, wings and glows, zorb shields, non-split gear
   * effects, and the underwater bubbles, which are always below it.
   */
  private readonly across=new AcrossSurface()
  private readonly vehicleWaterSurf=new Map<THREE.Object3D,number>()
  private readonly waterAt=(x:number,z:number)=>this.terrain.liquidKindAt?.(x,z)==='water'?this.terrain.liquidHeightAt?.(x,z)??-Infinity:-Infinity
  private readonly placeAbove=(child:THREE.Object3D)=>{if((child as THREE.Mesh).isMesh)this.across.place(child,1,0)}
  private readonly placeBelow=(child:THREE.Object3D)=>{if((child as THREE.Mesh).isMesh)this.across.place(child,-1,0)}
  private sortVehicleAcross(obj:THREE.Object3D){
    const p=obj.position
    const cached=this.vehicleWaterSurf.get(obj)
    const vSurf=cached!==undefined?cached:this.waterAt(p.x,p.z)
    const dryState=this.objDry.get(obj)
    // When the vehicle sits well clear of the water surface (> 5 m above or below), or wholly on
    // dry land (no water within 4 m of its centre), every transparent part shares the same side;
    // skip updateWorldMatrix and per-mesh wave queries.
    if(Number.isFinite(vSurf)&&Math.abs(p.y-vSurf)>5){
      if(dryState)dryState.acrossEpoch=-1
      this.across.treeFixed(obj,p.y,vSurf)
      return
    }
    if(!Number.isFinite(vSurf)){
      const envEpoch=this.liquidEnvEpoch
      let clear=false
      if(
        dryState&&dryState.clearOk&&dryState.clearEnvEpoch===envEpoch
        &&Math.abs(p.x-dryState.clearX)<=1&&Math.abs(p.z-dryState.clearZ)<=1
      ){
        clear=true
      }else{
        const t=this.terrain
        clear=!t.liquidKindAt||(
          t.liquidKindAt(p.x+5,p.z)!=='water'&&t.liquidKindAt(p.x-5,p.z)!=='water'
          &&t.liquidKindAt(p.x,p.z+5)!=='water'&&t.liquidKindAt(p.x,p.z-5)!=='water'
        )
        if(dryState){
          dryState.clearX=p.x;dryState.clearZ=p.z;dryState.clearEnvEpoch=envEpoch;dryState.clearOk=clear
        }
      }
      if(clear){
        // When camera is above water and this dry vehicle has already settled with far=false in this
        // acrossEpoch, every transparent mesh under obj is already at its base order (new meshes start far=false).
        if(!this.lastAcrossBelow&&dryState&&dryState.acrossEpoch===this.acrossEpoch)return
        // On the one-time settle walk before caching above water, visit hidden children too so a
        // child marked far=true while underwater and hidden before resurfacing cannot keep stale far=true.
        const settleCache=!this.lastAcrossBelow&&Boolean(dryState)
        this.across.treeFixed(obj,p.y,-Infinity,settleCache)
        if(settleCache)dryState!.acrossEpoch=this.acrossEpoch
        return
      }
      if(dryState)dryState.acrossEpoch=-1
    }else if(dryState){
      dryState.acrossEpoch=-1
    }
    obj.updateWorldMatrix(false,true)
    this.across.tree(obj)
  }
  private sortAcrossSurface(knownCamSurface?:number,knownVehicles?:Iterable<Vehicle>){
    const {game,across}=this,c=game.camera.position,camX=c.x,camZ=c.z,size=this.terrain.wrapSize??this.terrain.size,halfSize=size*0.5,invSize=size>0?1/size:0
    const camSurface=knownCamSurface!==undefined?knownCamSurface:this.waterAt(camX,camZ)
    const camBelow=c.y<camSurface
    const camInRiver=camBelow&&cameraSubmergedInRiver(this.terrain as Terrain & { data?: TerrainData },camX,camZ,camSurface)
    if(camBelow!==this.lastAcrossBelow||camInRiver!==this.lastAcrossInRiver){
      this.lastAcrossBelow=camBelow
      this.lastAcrossInRiver=camInRiver
      this.syncedStaticAcross=new WeakSet()
      this.acrossEpoch++
    }
    across.begin(camBelow,this.waterAt,camSurface)
    // Vehicles near enough to see; one further off keeps its last order until it comes back.
    if(this.near(this.player.object,camX,camZ,size,halfSize,invSize))this.sortVehicleAcross(this.player.object)
    const list=knownVehicles??(net?net.audibleVehicles():this.bots.vehicles)
    if(Array.isArray(list)){
      for(let i=0;i<list.length;i++){const v=list[i];if(v!==this.player&&this.near(v.object,camX,camZ,size,halfSize,invSize))this.sortVehicleAcross(v.object)}
    }else{
      for(const v of list)if(v!==this.player&&this.near(v.object,camX,camZ,size,halfSize,invSize))this.sortVehicleAcross(v.object)
    }
    const sceneChildren=game.scene.children
    for(let i=0;i<sceneChildren.length;i++){const o=sceneChildren[i];if(o.visible&&o.userData.zorbShield&&o.userData.splitAcrossWater!==true&&this.near(o,camX,camZ,size,halfSize,invSize))across.visit(o)}
    // Map.forEach with a bound visitor: the same entries in the same order, without an iterator
    // and an entry array for every tracked object every frame.
    const t=this.trackScratch;t.camX=camX;t.camZ=camZ;t.size=size;t.halfSize=halfSize;t.invSize=invSize;t.camSurface=camSurface;t.camInRiver=camInRiver
    trackedAcrossWater().forEach(this.sortTracked)
  }
  private readonly trackScratch={camX:0,camZ:0,size:0,halfSize:0,invSize:0,camSurface:-Infinity,camInRiver:false}
  private readonly sortTracked=(mode:AcrossWaterMode,o:THREE.Object3D)=>{
    if(!o.parent||!o.visible)return
    const across=this.across,syncedStatic=this.syncedStaticAcross,{camX,camZ,size,halfSize,invSize,camSurface,camInRiver}=this.trackScratch
    if(mode==='above'){
      if((o as THREE.Mesh).isMesh&&o.children.length===0){
        if(o.userData.waterRiverSheet===true&&camInRiver){
          across.place(o,riverMeshCoversCamera(o as THREE.Mesh,camX,camZ,camSurface)?-1:1,0)
        }else if(!syncedStatic.has(o)){
          across.place(o,1,0);syncedStatic.add(o)
        }
      }else if(!this.lastAcrossBelow&&!camInRiver){
        if(!syncedStatic.has(o)){o.traverse(this.placeAbove);syncedStatic.add(o)}
      }else o.traverseVisible(this.placeAbove)
    }else if(mode==='below'){
      if((o as THREE.Mesh).isMesh&&o.children.length===0){if(!syncedStatic.has(o)){across.place(o,-1,0);syncedStatic.add(o)}}
      else if(this.lastAcrossBelow){if(!syncedStatic.has(o)){o.traverse(this.placeBelow);syncedStatic.add(o)}}
      else o.traverseVisible(this.placeBelow)
    }else if(mode==='origin'){if(this.near(o,camX,camZ,size,halfSize,invSize)){o.updateWorldMatrix(true,true);across.visitOrigin(o)}}
    else if(this.near(o,camX,camZ,size,halfSize,invSize)){o.updateWorldMatrix(true,true);across.tree(o)}
  }
  private near(o:THREE.Object3D,camX:number,camZ:number,size:number,half=size*0.5,invSize=size>0?1/size:0){
    let x=o.position.x,z=o.position.z
    if(o.parent&&o.parent!==this.game.scene){o.updateWorldMatrix(true,false);x=o.matrixWorld.elements[12];z=o.matrixWorld.elements[14]}
    let dx=x-camX,dz=z-camZ
    if(invSize>0&&(dx>half||dx<-half))dx-=Math.round(dx*invSize)*size
    if(invSize>0&&(dz>half||dz<-half))dz-=Math.round(dz*invSize)*size
    return dx*dx+dz*dz<SORT_REACH_SQ
  }
  /** Water-owned lens rule, applied after the chase camera has placed the lens. */
  readonly lens=newLensState()
  private applyLens(dt:number,knownWaterSurface?:number){
    const {terrain}=this,p=this.game.camera.position
    // Roam mode moves the lens from its own last position, so the rule would trap it at
    // the surface; Cockpit/Ride mode (1, or first-person scope) stays pinned to the driver's
    // seat so wave crests never detach the eye above the roof or down into the floor (#507).
    let surface=-Infinity
    const mode=normalizeCameraMode(camMode.value)
    const firstPerson=mode===CAMERA_MODE.ride||this.game.camera.userData.firstPerson===true
    if(waterUnderwater.value&&mode!==CAMERA_MODE.roam&&!firstPerson){
      surface=knownWaterSurface!==undefined?knownWaterSurface:(terrain.liquidKindAt?.(p.x,p.z)==='water'?terrain.liquidHeightAt?.(p.x,p.z,p.y)??-Infinity:-Infinity)
    }
    p.y=stepLens(this.lens,p.y,surface,dt)
  }
  /**
   * Nearby vehicles intersecting or submerged in lava drive fiery surface contact collars
   * and intersection flames (`fx/material.ts setLavaContacts`, up to 8 nearest).
   */
  private readonly lavaHits: { d2: number; c: LavaContact }[] = []
  private readonly lavaPool: { d2: number; c: LavaContact }[] = []
  private readonly lavaOut: LavaContact[] = []
  private hadLavaContacts = false
  /** Each vehicle's travel through lava, for the crust parting in its wake (fx/lavaWake.ts). */
  private readonly lavaWakes = new WeakMap<Vehicle, LavaWakeState>()
  private wakeInLava(v:Vehicle,dt:number,c:LavaContact,knownVel?:{x:number;y:number;z:number}){
    let state=this.lavaWakes.get(v)
    if(!state){state=newLavaWakeState();this.lavaWakes.set(v,state)}
    const l=knownVel??v.body.linvel()
    stepLavaWake(state,l.x,l.z,Math.max(0,dt),c)
  }
  private flushLavaContacts(hitCount:number){
    if(hitCount===0){
      if(this.hadLavaContacts){this.hadLavaContacts=false;setLavaContacts(EMPTY_LAVA_CONTACTS)}
      return
    }
    const hits=this.lavaHits
    this.hadLavaContacts=true
    if(hitCount>1)hits.sort(compareLavaHit)
    const out=this.lavaOut
    const limit=hitCount<8?hitCount:8
    out.length=limit
    for(let i=0;i<limit;i++)out[i]=hits[i].c
    setLavaContacts(out)
  }
  private sinkInLava(dt:number,activeVehicles?:Iterable<Vehicle>){
    const {game,terrain}=this,size=terrain.wrapSize??terrain.size,halfSize=size*0.5,invSize=size>0?1/size:0,cam=game.camera.position
    const hits=this.lavaHits;hits.length=0
    const seen=this.collectVehicles(activeVehicles??(net?net.audibleVehicles():this.bots.vehicles))
    let hitCount=0
    for(let vi=0;vi<seen.length;vi++){
      const v=seen[vi]
      if(v.detached||!game.world.getRigidBody(v.body.handle))continue
      const p=v.body.translation()
      const rawDx=p.x-cam.x,rawDz=p.z-cam.z
      const x=rawDx<=halfSize&&rawDx>=-halfSize||!(invSize>0)?p.x:p.x-Math.round(rawDx*invSize)*size
      const z=rawDz<=halfSize&&rawDz>=-halfSize||!(invSize>0)?p.z:p.z-Math.round(rawDz*invSize)*size
      if(terrain.liquidKindAt?.(x,z)!=='lava')continue
      const surface=terrain.liquidHeightAt?.(x,z)??-Infinity
      if(!Number.isFinite(surface))continue
      const air=v.zorbed?null:v.liquidAir()
      const minSubmerge=air==='cushion'?0:-0.35
      if(!(surface-p.y>minSubmerge))continue
      const radius=v.zorbed?Math.max(1.8,v.zorb.radius*1.15):air==='downwash'?2.9:Math.max(2.2,this.vehicleFx.halfBeam(v)*1.6)
      const dx=x-cam.x,dz=z-cam.z
      let slot=this.lavaPool[hitCount]
      if(!slot){slot={d2:0,c:{x:0,y:0,z:0,radius:0}};this.lavaPool[hitCount]=slot}
      slot.d2=dx*dx+dz*dz;slot.c.x=x;slot.c.y=surface;slot.c.z=z;slot.c.radius=radius
      this.wakeInLava(v,dt,slot.c)
      hits.push(slot)
      hitCount++
    }
    this.flushLavaContacts(hitCount)
  }
  private readonly emitVehicleBubbles=(x:number,y:number,z:number,count:number,spread:number,radiusScale:number)=>{
    this.bubbles.vehicleBurst(x,y,z,count,spread,radiusScale)
  }
  /** Every nearby submerged vehicle trails lively bubbles from its wheels and hull (#522). */
  private trailBubbles(dt:number,split=false,camSurface?:number,knownVehicles?:Iterable<Vehicle>,knownPlayerPos?:{x:number;y:number;z:number}|null,knownPlayerVel?:{x:number;y:number;z:number}|null){
    if(!waterUnderwater.value)return
    const eye=this.game.camera.position,surface=camSurface!==undefined?camSurface:this.waterAt(eye.x,eye.z)
    if(!split&&!(eye.y<surface))return
    const {game,terrain}=this,size=terrain.wrapSize??terrain.size,halfSize=size*0.5,invSize=size>0?1/size:0
    const seen=this.collectVehicles(knownVehicles??(net?net.audibleVehicles():this.bots.vehicles))
    for(let i=0;i<seen.length;i++){
      const v=seen[i]
      if(v.detached||!game.world.getRigidBody(v.body.handle))continue
      const isPlayer=v===this.player
      const rawP=isPlayer&&knownPlayerPos?knownPlayerPos:v.body.translation()
      const rawDx=rawP.x-eye.x,rawDz=rawP.z-eye.z
      const ox=rawDx<=halfSize&&rawDx>=-halfSize||!(invSize>0)?0:-Math.round(rawDx*invSize)*size
      const oz=rawDz<=halfSize&&rawDz>=-halfSize||!(invSize>0)?0:-Math.round(rawDz*invSize)*size
      const x=rawP.x+ox,z=rawP.z+oz
      const dx=x-eye.x,dy=rawP.y-eye.y,dz=z-eye.z
      if(dx*dx+dy*dy+dz*dz>784)continue
      if(terrain.liquidKindAt?.(x,z)!=='water')continue
      const vSurf=terrain.liquidHeightAt?.(x,z,rawP.y)??-Infinity
      if(!Number.isFinite(vSurf))continue
      const wheelCount=this.vehicleFx.place(v,rawP,ox,oz)
      const lowest=this.vehicleFx.lowestPoint(v,rawP,wheelCount)
      if(vSurf<lowest)continue
      const vel=isPlayer&&knownPlayerVel?knownPlayerVel:v.body.linvel()
      this.point.set(x,rawP.y,z)
      this.vehicleFx.vehicleBubbles(v,dt,wheelCount,vSurf,this.point,vel,this.entryCrossings.get(v)??0,this.emitVehicleBubbles)
    }
  }
  private thrusterDt=0
  private readonly emitThrusterOutlet=(x:number,y:number,z:number,dx:number,dy:number,dz:number,reach:number,power:number)=>{
    const eye=this.game.camera.position
    const size=this.terrain.wrapSize??this.terrain.size
    const half=size*0.5,invSize=size>0?1/size:0
    const rawX=x-eye.x,rawZ=z-eye.z
    const wx=(rawX<=half&&rawX>=-half)||!(invSize>0)?x:x-Math.round(rawX*invSize)*size
    const wz=(rawZ<=half&&rawZ>=-half)||!(invSize>0)?z:z-Math.round(rawZ*invSize)*size
    // The field keeps bubbles within 12 m of the eye only.
    const ox=wx-eye.x,oy=y-eye.y,oz=wz-eye.z
    if(ox*ox+oy*oy+oz*oz<196)this.bubbles.jet(wx,y,wz,dx,dy,dz,reach,power,this.thrusterDt)
  }
  /** Every submerged thruster near enough to matter sheds bubbles along its jet (issue 81). */
  private thrusterBubbles(dt:number,split=false,camSurface?:number){
    if(!waterUnderwater.value||!submergedThrusters.size)return
    const eye=this.game.camera.position,surface=camSurface!==undefined?camSurface:this.waterAt(eye.x,eye.z)
    if(!split&&!(eye.y<surface))return
    this.thrusterDt=dt
    for(const source of submergedThrusters)source.forEachOutlet(this.emitThrusterOutlet)
  }
  private readonly unfollow:()=>void
  private get player():Vehicle {return this.slot.current}
  private listen(vehicle:Vehicle,on:boolean){
    const object=vehicle.object as THREE.Object3D<VehicleObjectEvents>
    if(on)object.addEventListener('tileshift',this.onTileShift);else object.removeEventListener('tileshift',this.onTileShift)
  }
  private hasWaterNow():boolean{
    if(Number(params.get('terrain.dry')?.value??0)>0)return false
    const seaKind=Number(params.get('world.seaKind')?.value??1)
    const kind=Number(params.get('terrain.kind')?.value??1)
    const frozen=params.get('world.seaFrozen')?.value===true
    return (seaKind===1&&!frozen)||kind!==0
  }
  private hasLavaNow():boolean{
    if(Number(params.get('terrain.dry')?.value??0)>0)return false
    const seaKind=Number(params.get('world.seaKind')?.value??1)
    const kind=Number(params.get('terrain.kind')?.value??1)
    return seaKind===0||kind===0
  }
  private hideUnusedLiquidMeshes(){
    const hasW=this.hasWaterNow(),hasL=this.hasLavaNow()
    if(!hasW){
      for(const m of this.spray.meshes)m.visible=false
      this.motes.mesh.visible=false
      this.bubbles.mesh.visible=false
      for(const m of this.fauna.meshes)m.visible=false
    }
    if(!hasL){
      for(const m of this.lavaSpray.meshes)m.visible=false
    }
    if(!hasW&&!hasL)this.waterline.mesh.visible=false
  }
  private lensGroup?:FarGroup
  /** A distant sea can be visible without touching the lens. Only defer
   * the lens if the whole descent clears every liquid, including lava. */
  farGroups(){
    this.lensGroup?.dispose()
    this.lensGroup=undefined
    const path=this.game.arrivalView,data=(this.terrain as Terrain & {data?:TerrainData}).data
    if(!path||!data?.riftTraffic||data.shaped||this.waterline.mesh.visible||waterlineProbeNow())return []
    const {top,end}=path, radius=inlandClearance(data,end)
    const clearance=(p:{x:number;y:number;z:number})=>Math.min(p.y-seaLevel(),radius-wrapDistance(p.x,p.z,end.x,end.z,data.size))
    // Keep a full approach in hand beyond the wave and near-plane band.
    if(Math.min(clearance(top),clearance(end))<100)return []
    this.lensGroup=new FarGroup('Canyon waterline',()=>[this.waterline.mesh],clearance,
      eye=>clearance(eye)<100,'hidden',20,{inSight:()=>false,sight:()=>20})
    return [this.lensGroup]
  }
  /** A climbed level: water and lava spray allocate for it before the preparation draw (spray.ts prepareClimb). */
  prepareClimb(){if(this.hasWaterNow())this.spray.prepareClimb();if(this.hasLavaNow())this.lavaSpray.prepareClimb()}
  *precompileLongestMeshes(){
    if(params.get('terrain.look')?.value===0&&(this.hasWaterNow()||this.hasLavaNow()))yield this.waterline.mesh
  }
  *precompileMeshes(){
    const hasW=this.hasWaterNow(),hasL=this.hasLavaNow()
    if(hasW||hasL)yield this.waterline.mesh
    if(hasW){
      yield this.motes.mesh
      yield this.bubbles.mesh
      yield* this.fauna.meshes
      yield* this.spray.meshes
    }
    if(hasL)yield* this.lavaSpray.meshes
  }
  precompileQualityMeshes(){return this.precompileMeshes()}
  private readonly unwarmSpray: () => void
  private readonly unregen: (() => void) | undefined
  /** Clear all per-world liquid effects on terrain regeneration so a new world never inherits stale spray, wakes, ripples, or underwater blend. */
  /** `sameWorld`: a brush stroke moved some of its ground, and may have made or drained water. Whoever is in the water sees it go on (#1508). */
  private resetForWorld(sameWorld=false){
    if(!sameWorld){this.lensGroup?.dispose();this.lensGroup=undefined}
    if(!sameWorld)this.clearDrawn()
    this.lastHasW=null;this.lastHasL=null
    this.lastAcrossBelow=null;this.lastAcrossInRiver=false
    this.syncedStaticAcross=new WeakSet()
    this.liquidEnvEpoch=(this.liquidEnvEpoch|0)+1
    this.acrossEpoch=(this.acrossEpoch|0)+1
    this.lastCamDryEpoch=-1
    this.vehicleFx?.reset()
    this.hideUnusedLiquidMeshes()
  }
  private clearDrawn(){
    this.underwater.reset()
    this.waterline.reset()
    this.motes.clear()
    this.spray.clear()
    this.lavaSpray.clear()
    this.ripples.clear()
    this.lens.side=1;this.lens.t=-1;this.lens.offset=0;this.lens.y=NaN;this.lens.desired=NaN;this.lens.envelope=NaN;this.lens.moved=0
    this.entryCrossings.clear()
    this.vehicleWaterSurf.clear()
    this.framePosMap?.clear()
    this.frameVelMap?.clear()
    this.vehicleFx?.reset()
    this.lastCamDryEpoch=-1
    this.liquidEnvEpoch=(this.liquidEnvEpoch|0)+1
    this.acrossEpoch=(this.acrossEpoch|0)+1
    this.hadLavaContacts=false
    setLavaContacts(EMPTY_LAVA_CONTACTS)
    this.surfMistAccum=0
  }
  dispose(){this.lensGroup?.dispose();this.unregen?.();this.unwatchDisturbance();shoalTraffic.vehicles=EMPTY_STIMULI;setSplash(this.game,null);setBodySplash(this.game,null);this.unfollow();this.listen(this.player,false);this.motes.dispose();if(activeAbyssalFauna===this.fauna)setActiveAbyssalFauna(null);this.fauna.dispose();this.waterline.dispose();this.underwater.dispose();this.bubbles.dispose();this.unwarmSpray();this.spray.dispose();this.lavaSpray.dispose();setLavaContacts(EMPTY_LAVA_CONTACTS);this.ripples.dispose()}
}
