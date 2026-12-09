import { sampleBodyHeadlight } from '../../vehicles/effects/headlights'
import { warmGear } from '../../weapons/warm'
import { shoalTraffic } from './fishLamp'
import { reactiveFauna, thermalVents } from '../../../shared/previewParams'
import { params } from '../../../shared/params'
import * as THREE from 'three/webgpu'
import { Vector3 } from 'three/webgpu'
import type { Game, System } from '../../core/Game'
import type { Terrain } from '../Terrain'
import { applyWaterQuery } from './params'
import type { Vehicle, VehicleObjectEvents } from '../../vehicles/Vehicle'
import type { PlayerSlot } from '../../vehicles/PlayerSlot'
import { net } from '../../net'
import { Ripples, rippleField, waterRipples } from './ripples'
import { Spray, waterSpray, waterTyreSpray } from './spray'
import { hullBottom } from '../../vehicles/liquidHull'
import { setSplash } from './splash'
import { Underwater, cameraMedium, liquidSurfaceSlope, waterUnderwater } from './underwater'
import { Motes } from './motes'
import { setLavaContacts, type LavaContact } from '../../fx/material'
import { newLavaWakeState, stepLavaWake, type LavaWakeState } from '../../fx/lavaWake'
import { Waterline } from './waterline'
import { UnderwaterBubbles } from './bubbles'
import { lensWash, newLensState, stepLens } from './underwaterCamera'
import { camMode } from '../../core/ChaseCamera'
import { easeWake, submergedFraction, wakePresence } from './waterEffectsMath'
import { AcrossSurface, trackedAcrossWater, type AcrossWaterMode } from './acrossSurface'
import { syncWaterHalves } from './sideOfSurface'
import { submergedThrusters } from '../../vehicles/thrusterOutlets'
import { lensCoverNow } from './drawnSurface'
import { AbyssalFauna, type FaunaStimulus } from './AbyssalFauna'
import { liquidDaylight } from './daylight'

/** Heights (m) of a hovercraft's hull and of a jet above the liquid where they stop disturbing it. */
const HOVER_REACH=6,JET_REACH=5,INV_HOVER_REACH=1/HOVER_REACH,INV_JET_REACH=1/JET_REACH
/** Metres from the camera within which a vehicle can stir the deep-sea fauna, and how many may at once. */
const FAUNA_STIR_REACH=140,FAUNA_STIR_REACH_SQ=FAUNA_STIR_REACH*FAUNA_STIR_REACH,FAUNA_STIRRERS=8
/** Metres from the camera within which transparent vehicle parts are sorted against the water. */
const SORT_REACH=400,SORT_REACH_SQ=SORT_REACH*SORT_REACH
const EMPTY_STIMULI:readonly FaunaStimulus[]=[]
const EMPTY_LAVA_CONTACTS:LavaContact[]=[]
const compareLavaHit=(a:{d2:number},b:{d2:number})=>a.d2-b.d2

/**
 * A collider's shape as a box in its own frame (centre and half extents), measured once: reading
 * a shape back from Rapier builds it anew, so it is never read per frame. Null for shapes with
 * no bounded extent here (a height field, a half space).
 */
type LocalBox={c:{x:number;y:number;z:number};h:{x:number;y:number;z:number};rawH:{x:number;y:number;z:number}|null;sameAsRaw:boolean;zeroCenter:boolean}
const localBoxes=new WeakMap<object,LocalBox|null>()
function localBox(c:{shape:unknown}):LocalBox|null{
  let box=localBoxes.get(c)
  if(box!==undefined)return box
  const s=c.shape as {type:number;radius?:number;halfHeight?:number;halfExtents?:{x:number;y:number;z:number};vertices?:Float32Array;borderRadius?:number}
  const r=s.borderRadius??0,at0={x:0,y:0,z:0}
  box=null
  if(s.halfExtents){
    const rawH={x:s.halfExtents.x,y:s.halfExtents.y,z:s.halfExtents.z}
    box={c:at0,h:r>0?{x:rawH.x+r,y:rawH.y+r,z:rawH.z+r}:rawH,rawH,sameAsRaw:r<=0,zeroCenter:true}
  }else if(s.vertices&&s.vertices.length>=3){
    const v=s.vertices,lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity]
    for(let i=0;i<v.length;i++){const k=i%3;lo[k]=Math.min(lo[k],v[i]);hi[k]=Math.max(hi[k],v[i])}
    const cx=(lo[0]+hi[0])/2,cy=(lo[1]+hi[1])/2,cz=(lo[2]+hi[2])/2
    box={c:{x:cx,y:cy,z:cz},h:{x:(hi[0]-lo[0])/2+r,y:(hi[1]-lo[1])/2+r,z:(hi[2]-lo[2])/2+r},rawH:null,sameAsRaw:false,zeroCenter:cx===0&&cy===0&&cz===0}
  }else if(s.radius!==undefined){
    // A ball, or a capsule, cylinder or cone along its local y.
    const hh=(s.halfHeight??0)+(s.type===2?s.radius:0)
    box={c:at0,h:{x:s.radius+r,y:(s.halfHeight!==undefined?hh:s.radius)+r,z:s.radius+r},rawH:null,sameAsRaw:false,zeroCenter:true}
  }
  localBoxes.set(c,box)
  return box
}

/** Register after Environment and ChaseCamera. The live net binding includes later joins. */
/** Seconds clear of the water before a skip's touchdown splashes again (src/vehicles/skip.ts). */
const SKIP_TOUCHDOWN_GAP=.15
/** Metres from a vehicle within which a tyre's strike is fresh enough to splash. */
const WHEEL_SPLASH_REACH=8

export class WaterEffects implements System {
  /** Each vehicle's tyre strikes already splashed (src/vehicles/skip.ts `WheelSkips`). */
  private readonly wheelSeen=new WeakMap<object,Uint32Array>()
  private readonly wheelAt=new Vector3()
  private lastCamPosX=NaN
  private lastCamPosY=NaN
  private lastCamPosZ=NaN
  private lastCamQx=NaN
  private lastCamQy=NaN
  private lastCamQz=NaN
  private lastCamQw=NaN
  private lastAcrossBelow:boolean|null=null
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
  private ids=new WeakMap<Vehicle,string>()
  private serial=0
  private point=new Vector3()
  private velocity=new Vector3()
  private readonly shape:{ball:number;air:'cushion'|'downwash'|null;near:number;beam:number;mass:number;under:number;height:number}={ball:0,air:null,near:0,beam:1,mass:30,under:-1,height:1}
  constructor(private game:Game,private terrain:Terrain,private slot:PlayerSlot,private bots:{readonly vehicles:readonly Vehicle[]}){
    this.ripples=rippleField;this.ripples.attach(game.renderer);this.spray=new Spray(game.scene,this.ripples,terrain);this.lavaSpray=new Spray(game.scene,this.ripples,terrain,'lava');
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
    this.fauna=new AbyssalFauna(game.scene,terrain,game.camera)
    this.hideUnusedLiquidMeshes()
    // A world seam moves the player a whole tile and the world is redrawn round it: spray left
    // behind moves the same way. (The ripple field wraps at the tile, so it needs nothing.)
    this.listen(slot.current,true)
    // The player changed vehicle: follow the seam shifts of the new one.
    this.unfollow=slot.onChange((next,previous)=>{this.listen(previous,false);this.listen(next,true)})
    // A shot hitting the surface splashes through the same sprays (splash.ts).
    setSplash(game,(at,kind,speed)=>(kind==='lava'?this.lavaSpray:this.spray).impact(at,speed))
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
  private lastHasW:boolean|null=null
  private lastHasL:boolean|null=null
  renderUpdate(dt:number){
    this.time+=Math.max(0,dt)
    if(!this.queryApplied&&this.game.time>2){this.queryApplied=true;applyWaterQuery()}
    const {game,terrain}=this,size=terrain.wrapSize??terrain.size
    if(size!==this.size){this.size=size;this.ripples.configure(size)}
    const hasW=this.hasWaterNow(),hasL=this.hasLavaNow()
    if(hasW!==this.lastHasW||hasL!==this.lastHasL){
      this.lastHasW=hasW;this.lastHasL=hasL
      this.hideUnusedLiquidMeshes()
    }
    if(hasW)this.spray.update(dt)
    if(hasL)this.lavaSpray.update(dt)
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
    const camPos=game.camera.position,halfSize=size*0.5,invSize=size>0?1/size:0
    let vehicles:readonly Vehicle[]|null=null
    if(sprayOrRipples){
      vehicles=this.collectVehicles(activeVehicles)
      const player=this.player
      for(let vi=0;vi<vehicles.length;vi++){
        const v=vehicles[vi]
        if(v.detached||!game.world.getRigidBody(v.body.handle))continue
        const p=v.body.translation()
        const isPlayer=v===player
        if(isPlayer)playerPos=p
        const rawDx=p.x-camPos.x,rawDz=p.z-camPos.z
        const x=rawDx<=halfSize&&rawDx>=-halfSize||!(invSize>0)?p.x:p.x-Math.round(rawDx*invSize)*size
        const z=rawDz<=halfSize&&rawDz>=-halfSize||!(invSize>0)?p.z:p.z-Math.round(rawDz*invSize)*size
        const dxCam=x-camPos.x,dzCam=z-camPos.z
        const d2Cam=dxCam*dxCam+dzCam*dzCam
        if(d2Cam>22500)continue
        const kind=terrain.liquidKindAt?.(x,z)
        if(!kind){cachedSurf.set(v.object,-Infinity);if(isPlayer)playerWaterSurface=-Infinity;continue}
        const surface=terrain.liquidHeightAt?.(x,z)??-Infinity
        const waterSurf=kind==='water'?surface:-Infinity
        cachedSurf.set(v.object,waterSurf)
        if(isPlayer)playerWaterSurface=waterSurf
        if(!Number.isFinite(surface))continue
        let velocity:{x:number;y:number;z:number}|null=null
        if(kind==='lava'){
          const minSubmerge=v.kind==='hovercraft'&&!v.zorbed?0:-0.35
          if(surface-p.y>minSubmerge){
            const radius=v.zorbed?Math.max(1.8,v.zorb.radius*1.15):v.kind==='jet'?2.9:2.2
            let slot=this.lavaPool[lavaHitCount]
            if(!slot){slot={d2:0,c:{x:0,y:0,z:0,radius:0}};this.lavaPool[lavaHitCount]=slot}
            slot.d2=d2Cam;slot.c.x=x;slot.c.y=surface;slot.c.z=z;slot.c.radius=radius
            velocity=v.body.linvel()
            if(isPlayer)playerVel=velocity
            this.wakeInLava(v,dt,slot.c,velocity)
            lavaHits.push(slot)
            lavaHitCount++
          }
        }
        // Skip Rapier WASM collider scans when well above cushion/downwash reach or deeply submerged.
        const airMargin=(v.kind==='hovercraft'||v.kind==='jet')?18:10
        const deepSubmerged=p.y<surface-8&&!v.zorbed&&v.kind!=='hovercraft'&&v.kind!=='jet'
        if((p.y>surface+airMargin)||deepSubmerged||(p.y<surface-8&&!v.zorbed&&this.wake.get(v)===0)){
          const existingId=this.ids.get(v)
          if(p.y>surface+airMargin&&!existingId)continue
          let presence=0
          if(deepSubmerged){
            const prev=this.wake.get(v)??1
            if(prev>0){presence=easeWake(prev,0,dt);this.wake.set(v,presence)}
          }
          if(!velocity){velocity=v.body.linvel();if(isPlayer)playerVel=velocity}
          this.point.set(x,surface,z);this.velocity.set(velocity.x,velocity.y,velocity.z)
          this.shape.under=p.y>surface?surface-p.y:surface-p.y-2;this.shape.height=1;this.shape.ball=0;this.shape.air=null;this.shape.near=0;this.shape.beam=1.2;this.shape.mass=v.mass
          let id=existingId;if(!id){id=`water-${++this.serial}`;this.ids.set(v,id)}
          ;(kind==='lava'?this.lavaSpray:this.spray).vehicle(id,this.point,this.velocity,presence,dt,this.shape,false)
          if(p.y<surface){
            this.wheelSplashes(v,x-p.x,z-p.z,p,velocity)
            if(kind==='water')this.tyreSpray(v,x-p.x,z-p.z,dt,surface,p,velocity)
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
        const hover=v.kind==='hovercraft'&&!v.zorbed,jet=v.kind==='jet'&&!v.zorbed
        this.shape.air=hover?'cushion':jet?'downwash':null
        this.shape.near=(hover?1-clearance*INV_HOVER_REACH:jet?1-clearance*INV_JET_REACH:0)*presence
        this.shape.beam=hover?1.6:1.2 + (v.object.userData?.repulsorLoad ?? 0) * .5
        this.shape.mass=v.mass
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
        ;(kind==='lava'?this.lavaSpray:this.spray).vehicle(id,this.point,this.velocity,sprayFraction,dt,this.shape,touchdown)
        this.wheelSplashes(v,x-p.x,z-p.z,p,velocity)
        if(kind==='water')this.tyreSpray(v,x-p.x,z-p.z,dt,surface,p,velocity)
      }
    }
    this.ripples.update(dt,camPos.x,camPos.z)
    const camKind=waterUnderwater.value?terrain.liquidKindAt?.(camPos.x,camPos.z)??null:null
    const camSurface=camKind?terrain.liquidHeightAt?.(camPos.x,camPos.z)??-Infinity:-Infinity
    this.applyLens(dt,camKind==='water'?camSurface:-Infinity)
    const camQ=game.camera.quaternion
    if(
      camPos.x!==this.lastCamPosX||camPos.y!==this.lastCamPosY||camPos.z!==this.lastCamPosZ
      ||camQ.x!==this.lastCamQx||camQ.y!==this.lastCamQy||camQ.z!==this.lastCamQz||camQ.w!==this.lastCamQw
    ){
      game.camera.updateMatrixWorld()
      this.lastCamPosX=camPos.x;this.lastCamPosY=camPos.y;this.lastCamPosZ=camPos.z
      this.lastCamQx=camQ.x;this.lastCamQy=camQ.y;this.lastCamQz=camQ.z;this.lastCamQw=camQ.w
    }
    this.underwater.update(dt,lensWash(this.lens),camKind,camSurface)
    syncWaterHalves(camPos.y)
    const camWaterSurface=camKind==='water'?camSurface:-Infinity
    const shoals = reactiveFauna.value > 0 && camPos.y < camWaterSurface
    const stimuli = shoals || this.fauna.needsStimuli() ? this.faunaStimuli(dt, vehicles ?? activeVehicles, playerPos, playerVel) : EMPTY_STIMULI
    shoalTraffic.vehicles = shoals ? stimuli : EMPTY_STIMULI
    this.fauna.update(dt, stimuli, camKind==='water'?camSurface:NaN)
    let splitView=false
    {
      // Skip 4 ocean-wave slope queries when the camera is well away from the liquid surface.
      const nearBand=Math.max(6,game.camera.near*6)
      let sx=0,sz=0
      if(camKind&&Number.isFinite(camSurface)&&Math.abs(camPos.y-camSurface)<=nearBand){
        const slope=liquidSurfaceSlope(terrain,camPos.x,camPos.z,camSurface,camKind)
        sx=slope.sx;sz=slope.sz
      }
      const cover=lensCoverNow(game.camera)
      this.waterline.update(game.camera,camSurface,camKind,this.underwater.tintColour,dt,lensWash(this.lens),sx,sz,cover)
      // At a surface the view is split per pixel (drawnSurface.ts): the motes hang below the line
      // as soon as any of the lens is in the liquid, and never above it.
      const medium=cameraMedium()
      splitView=cover==='split'
      if(cover==='split'||cover==='under')this.motes.update(camKind,1,this.underwater.tintColour,camSurface)
      else this.motes.update(medium.kind,medium.amount,this.underwater.tintColour)
    }
    this.motes.updatePlankton(game, camWaterSurface > camPos.y)
    this.trailBubbles(dt,splitView,camWaterSurface,playerWaterSurface,playerPos,playerVel)
    this.thrusterBubbles(dt,splitView,camWaterSurface)
    if(sprayOrRipples)this.flushLavaContacts(lavaHitCount)
    else this.sinkInLava(dt,activeVehicles)
    if (thermalVents.value && (splitView || camPos.y < camWaterSurface)) this.bubbles.fissures(dt)
    this.bubbles.update(dt,waterUnderwater.value,splitView,camWaterSurface)
    this.sortAcrossSurface(waterUnderwater.value?camWaterSurface:undefined,vehicles ?? activeVehicles)
    this.sortedFrame=this.game.frames
  }
  private sortedFrame=-1
  prepareCoveredDraw(){this.ripples.prepareCovered();this.prepareClimb();this.underwater.update(0,0);syncWaterHalves();this.sortedFrame=-1}
  // Spray draws only what it has (Spray.settleDrawn), decided here after every system has emitted.
  prepareWorldDraw(){this.spray.settleDrawn();this.lavaSpray.settleDrawn();if(this.sortedFrame===this.game.frames)return;syncWaterHalves(this.game.camera.position.y);this.sortAcrossSurface()}
  private readonly stirrers:FaunaStimulus[]=Array.from({length:FAUNA_STIRRERS},()=>({x:0,y:0,z:0,vx:0,vy:0,vz:0,fx:0,fy:0,fz:-1,beam:0,radius:2.2}))
  private readonly stirring:FaunaStimulus[]=[]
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
    if(out.length>=FAUNA_STIRRERS||(!knownPos&&!this.game.world.getRigidBody(v.body.handle)))return
    const p=knownPos??v.body.translation(),half=size*0.5,invSize=size>0?1/size:0
    const rawDx=p.x-camX,rawDz=p.z-camZ
    const x=rawDx<=half&&rawDx>=-half||!(invSize>0)?p.x:p.x-Math.round(rawDx*invSize)*size
    const z=rawDz<=half&&rawDz>=-half||!(invSize>0)?p.z:p.z-Math.round(rawDz*invSize)*size
    const dx=x-camX,dz=z-camZ
    if(dx*dx+dz*dz>FAUNA_STIR_REACH_SQ)return
    const s=this.stirrers[out.length],l=knownVel??v.body.linvel(),r=v.body.rotation()
    s.x=x;s.y=p.y;s.z=z;s.vx=l.x;s.vy=l.y;s.vz=l.z
    // The body's forward, -z, turned by its rotation.
    s.fx=-2*(r.x*r.z+r.w*r.y);s.fy=-2*(r.y*r.z-r.w*r.x);s.fz=-(1-2*(r.x*r.x+r.y*r.y))
    s.beam=v.zorbed?0:sampleBodyHeadlight(v.object,dt)??night
    s.radius=v.zorbed?Math.max(1.8,v.zorb.radius*1.15):v.kind==='jet'?2.9:2.2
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
    return out
  }
  /** Fractional drops owed to each vehicle's tyres, and the time since each last frothed. */
  private readonly tyreOwed=new WeakMap<object,{drops:Float32Array;foam:Float32Array}>()
  private tyreSeed=0x9e3779b9
  private tyreRandom(){this.tyreSeed=(Math.imul(this.tyreSeed,1664525)+1013904223)>>>0;return this.tyreSeed*(1/4294967296)}
  private readonly tyreHub=new Vector3();private readonly tyreF=new Vector3();private readonly tyreU=new Vector3();private readonly tyreS=new Vector3();private readonly tyreAt=new Vector3()
  /**
   * The owner, 30 November 2026: "Even when I'm wallowing and not skipping, the buggy's tires when
   * the buggy's motor is running should fling a little bit of water around." Each tyre in the
   * water, turning under power, throws drops off its rim where it comes up out of the water,
   * along the rim's own motion (up and back behind a tyre driving forward, a rooster tail), more
   * the faster it spins through the water and the deeper it bites, and works up a little froth
   * where it churns. `water.tyreSpray` drops a second per tyre at full churn, `water.tyreSpraySize`.
   */
  private tyreSpray(v:Vehicle,ox:number,oz:number,dt:number,knownSurface?:number,knownPos?:{x:number;y:number;z:number},knownVel?:{x:number;y:number;z:number}){
    const rate=waterTyreSpray.value,ls=v.liquidState,w=ls?.wheel
    if(!(rate>0)||!w||!(w.radius>0)||v.zorbed||!v.kind.includes('buggy')||!(dt>0))return
    const throttle=Math.abs(v.input.y)
    if(throttle<.05)return
    const p=knownPos??v.body.translation()
    // Early-out when well above water or deeply submerged (skips 4 quaternion transforms + 4 wave queries).
    if(knownSurface!==undefined&&Number.isFinite(knownSurface)&&Math.abs(knownSurface-p.y)>w.radius*3+2.5){
      const existing=this.tyreOwed.get(v)
      if(existing)existing.drops.fill(0)
      return
    }
    let owed=this.tyreOwed.get(v)
    if(!owed){owed={drops:new Float32Array(4),foam:new Float32Array(4)};this.tyreOwed.set(v,owed)}
    const r=v.body.rotation(),lin=knownVel??v.body.linvel()
    const qx=r.x,qy=r.y,qz=r.z,qw=r.w
    const xx=qx*qx,yy=qy*qy,zz=qz*qz,xy=qx*qy,xz=qx*qz,yz=qy*qz,wxq=qw*qx,wyq=qw*qy,wzq=qw*qz
    const f=this.tyreF.set(-2*(xz+wyq),-2*(yz-wxq),-(1-2*(xx+yy)))
    const u=this.tyreU.set(2*(xy-wzq),1-2*(xx+zz),2*(yz+wxq))
    const side=this.tyreS.set(1-2*(yy+zz),2*(xy+wzq),2*(xz-wyq))
    const forward=lin.x*f.x+lin.y*f.y+lin.z*f.z,rim=ls.wheelSpeed,R=w.radius,bottom=hullBottom(w)
    // How hard the tyres work the water: the motor's effort, more with the rim running through
    // the water faster than the hull goes (the water drags a wallowing tyre to near the hull's
    // own speed, so the effort carries most of it), and with the spin itself.
    const churn=THREE.MathUtils.clamp(throttle*(.45+Math.abs(rim-forward)*(1/6)+Math.abs(rim)*.04),0,1)
    if(!(churn>.02))return
    const dir=Math.sign(rim)||Math.sign(v.input.y)||1
    // The rim's speed for the throw: its own, but at least what a powered tyre sheds paddling.
    const throwSpeed=dir*Math.min(10,Math.max(Math.abs(rim)*.55,2.2+2*throttle))
    const invR=1/R,R2=R*R,wy=bottom+R,pxo=p.x+ox,pzo=p.z+oz
    const throwOverR=throwSpeed*invR,rateChurnDt=rate*churn*dt,speed=Math.abs(throwSpeed)
    const t=this.terrain,hasLiquidKind=typeof t.liquidKindAt==='function'
    for(let i=0;i<4;i++){
      const lx=i&1?w.x:-w.x,lz=i<2?w.z:-w.z
      const hub=this.tyreHub.set(
        pxo+side.x*lx+u.x*wy+f.x*lz,
        p.y+side.y*lx+u.y*wy+f.y*lz,
        pzo+side.z*lx+u.z*wy+f.z*lz,
      )
      const surface=hasLiquidKind&&t.liquidKindAt!(hub.x,hub.z)==='water'?t.liquidHeightAt?.(hub.x,hub.z)??-Infinity:-Infinity
      if(!Number.isFinite(surface))continue
      // Wet from the tyre's bottom; a tyre almost wholly under throws nothing up into the air.
      const dy=surface-hub.y
      if(dy<-R||dy>R*.9){owed.drops[i]=0;continue}
      const bite=THREE.MathUtils.clamp((dy+R)*invR,0,1)
      owed.drops[i]+=rateChurnDt*bite
      owed.foam[i]+=dt
      // Where the rim comes up out of the water: behind the hub for a tyre turning forward.
      const h=Math.sqrt(Math.max(0,R2-dy*dy)),a=-h*dir
      if(owed.foam[i]>.18){owed.foam[i]=0;this.spray.tyreFoam(hub.x+f.x*a,hub.z+f.z*a,.25*churn*bite)}
      let n=Math.min(12,Math.floor(owed.drops[i]));owed.drops[i]-=n
      while(n-->0){
        // A point a little along the rim past the waterline, and the rim's own motion there:
        // (a, b) in the wheel's forward-up plane moves as (b, -a) times the spin.
        const t=this.tyreRandom()*.6,ca=Math.cos(t),sa=Math.sin(t)
        const pa=a*ca+dy*sa*dir,pb=dy*ca-a*sa*dir
        const k=throwOverR*(.55+.45*this.tyreRandom()),off=(this.tyreRandom()-.5)*.5
        const at=this.tyreAt.copy(hub).addScaledVector(f,pa).addScaledVector(u,Math.max(pb,dy)).addScaledVector(side,(i&1?1:-1)*.15+off*.3)
        const vf=k*pb,vu=Math.min(4.8,Math.abs(k*pa)*.45),spread=(this.tyreRandom()-.5)*.22*speed
        this.spray.tyreDrop(at,lin.x+f.x*vf+u.x*vu+side.x*spread,lin.y+f.y*vf+u.y*vu+side.y*spread+.2,lin.z+f.z*vf+u.z*vu+side.z*spread,.025+.03*this.tyreRandom(),this.tyreRandom()<.1)
      }
    }
  }
  /**
   * A splash and ripple at each tyre that skipped off the water since the last frame (issue 78):
   * the physics counts each tyre's strikes, so none is missed or repeated however the frames and
   * fixed steps fall. (`ox`, `oz`) moves the strike to the copy of the vehicle nearest the camera.
   */
  private wheelSplashes(v:Vehicle,ox:number,oz:number,knownPos?:{x:number;y:number;z:number},knownVel?:{x:number;y:number;z:number}){
    const s=v.liquidState?.wheelSkips;if(!s)return
    let seen=this.wheelSeen.get(v)
    if(!seen){seen=new Uint32Array(4);this.wheelSeen.set(v,seen)}
    if(seen[0]===s.seq[0]&&seen[1]===s.seq[1]&&seen[2]===s.seq[2]&&seen[3]===s.seq[3])return
    const vel=knownVel??v.body.linvel(),at=knownPos??v.body.translation()
    for(let i=0;i<4;i++){
      if(seen[i]===s.seq[i])continue
      seen[i]=s.seq[i]
      // Only a fresh strike, beside the tyre: not one left from before the vehicle came near.
      const dx=s.x[i]-at.x,dz=s.z[i]-at.z
      if(dx*dx+dz*dz>WHEEL_SPLASH_REACH*WHEEL_SPLASH_REACH)continue
      const x=s.x[i]+ox,z=s.z[i]+oz
      if(this.terrain.liquidKindAt?.(x,z)!=='water')continue
      this.spray.wheelSkip(this.wheelAt.set(x,s.y[i],z),vel.x,vel.z,s.into[i],s.along[i])
    }
  }
  /**
   * Transparent parts on the far side of the water from the camera draw before it
   * (acrossSurface.ts): vehicles' canopies, wings and glows, zorb shields, non-split weapon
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
    // When the vehicle sits well clear of the water surface (> 5 m above or below), or wholly on
    // dry land (no water within 4 m of its centre), every transparent part shares the same side;
    // skip updateWorldMatrix and per-mesh wave queries.
    if(Number.isFinite(vSurf)&&Math.abs(p.y-vSurf)>5){
      this.across.treeFixed(obj,p.y,vSurf)
      return
    }
    if(!Number.isFinite(vSurf)){
      const t=this.terrain
      if(!t.liquidKindAt||(t.liquidKindAt(p.x+4,p.z)!=='water'&&t.liquidKindAt(p.x-4,p.z)!=='water'&&t.liquidKindAt(p.x,p.z+4)!=='water'&&t.liquidKindAt(p.x,p.z-4)!=='water')){
        this.across.treeFixed(obj,p.y,-Infinity)
        return
      }
    }
    obj.updateWorldMatrix(false,true)
    this.across.tree(obj)
  }
  private sortAcrossSurface(knownCamSurface?:number,knownVehicles?:Iterable<Vehicle>){
    const {game,across}=this,c=game.camera.position,camX=c.x,camZ=c.z,size=this.terrain.wrapSize??this.terrain.size,halfSize=size*0.5,invSize=size>0?1/size:0
    const camSurface=knownCamSurface!==undefined?knownCamSurface:this.waterAt(camX,camZ)
    const camBelow=c.y<camSurface
    if(camBelow!==this.lastAcrossBelow){
      this.lastAcrossBelow=camBelow
      this.syncedStaticAcross=new WeakSet()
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
    const t=this.trackScratch;t.camX=camX;t.camZ=camZ;t.size=size;t.halfSize=halfSize;t.invSize=invSize
    trackedAcrossWater().forEach(this.sortTracked)
  }
  private readonly trackScratch={camX:0,camZ:0,size:0,halfSize:0,invSize:0}
  private readonly sortTracked=(mode:AcrossWaterMode,o:THREE.Object3D)=>{
    if(!o.parent||!o.visible)return
    const across=this.across,syncedStatic=this.syncedStaticAcross,{camX,camZ,size,halfSize,invSize}=this.trackScratch
    if(mode==='above'){
      if((o as THREE.Mesh).isMesh&&o.children.length===0){if(!syncedStatic.has(o)){across.place(o,1,0);syncedStatic.add(o)}}
      else o.traverseVisible(this.placeAbove)
    }else if(mode==='below'){
      if((o as THREE.Mesh).isMesh&&o.children.length===0){if(!syncedStatic.has(o)){across.place(o,-1,0);syncedStatic.add(o)}}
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
    // the surface; the free camera crosses as the player flies it.
    let surface=-Infinity
    if(waterUnderwater.value&&Math.round(camMode.value)!==4){
      surface=knownWaterSurface!==undefined?knownWaterSurface:(terrain.liquidKindAt?.(p.x,p.z)==='water'?terrain.liquidHeightAt?.(p.x,p.z)??-Infinity:-Infinity)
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
      const minSubmerge=v.kind==='hovercraft'&&!v.zorbed?0:-0.35
      if(!(surface-p.y>minSubmerge))continue
      const radius=v.zorbed?Math.max(1.8,v.zorb.radius*1.15):v.kind==='jet'?2.9:2.2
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
  /** A moving submerged player vehicle trails bubbles. */
  private trailBubbles(dt:number,split=false,camSurface?:number,knownPlayerSurface?:number,knownPos?:{x:number;y:number;z:number}|null,knownVel?:{x:number;y:number;z:number}|null){
    if(!waterUnderwater.value)return
    const eye=this.game.camera.position,surface=camSurface!==undefined?camSurface:this.waterAt(eye.x,eye.z)
    if(!split&&!(eye.y<surface))return
    const {terrain}=this,body=this.player.body
    if(!knownPos&&!this.game.world.getRigidBody(body.handle))return
    const p=knownPos??body.translation()
    const pSurf=knownPlayerSurface!==undefined?knownPlayerSurface:(terrain.liquidKindAt?.(p.x,p.z)==='water'?terrain.liquidHeightAt?.(p.x,p.z)??-Infinity:-Infinity)
    if(!(pSurf>p.y+.4))return
    const v=knownVel??body.linvel()
    const speed=Math.sqrt(v.x*v.x+v.y*v.y+v.z*v.z)
    // A vehicle's trail is air: clear bubbles with a rim and a highlight, at any depth and hour
    // (issue 390: deep or by night two thirds of them had been swapped for glowing neon orbs).
    this.bubbles.trail(p.x-v.x*.08,p.y,p.z-v.z*.08,speed,dt)
  }
  private thrusterDt=0
  private readonly emitThrusterOutlet=(x:number,y:number,z:number,dx:number,dy:number,dz:number,reach:number,power:number)=>{
    const eye=this.game.camera.position
    // The field keeps bubbles within 12 m of the eye only.
    const ox=x-eye.x,oy=y-eye.y,oz=z-eye.z
    if(ox*ox+oy*oy+oz*oz<196)this.bubbles.jet(x,y,z,dx,dy,dz,reach,power,this.thrusterDt)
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
  /** The meniscus, split view and droplets share this normally hidden lens mesh. */
  /** A climbed level: water and lava spray allocate for it before the preparation draw (spray.ts prepareClimb). */
  prepareClimb(){if(this.hasWaterNow())this.spray.prepareClimb();if(this.hasLavaNow())this.lavaSpray.prepareClimb()}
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
  dispose(){shoalTraffic.vehicles=EMPTY_STIMULI;setSplash(this.game,null);this.unfollow();this.listen(this.player,false);this.motes.dispose();this.fauna.dispose();this.waterline.dispose();this.underwater.dispose();this.bubbles.dispose();this.unwarmSpray();this.spray.dispose();this.lavaSpray.dispose();setLavaContacts(EMPTY_LAVA_CONTACTS);this.ripples.dispose()}
}
