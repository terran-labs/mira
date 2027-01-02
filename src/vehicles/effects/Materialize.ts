/**
 * Materialization: a vehicle appears held in the air for a moment, then drops and drives.
 *
 * The owner, 15 November 2026: "switch vehicles in place with a little glowing cloud and it
 * pause in the air for a second as it materializes, then it should drop into the ground and
 * start driving."
 *
 *   const materialize = game.add(new Materialize(game, terrain, { onCue }))
 *   // after a vehicle is created or swapped, and after game.add(vehicle):
 *   materialize.begin(vehicle)
 *   // before game.remove(vehicle), if it might still be held:
 *   materialize.cancel(vehicle)
 *
 * The hold. On `begin` the vehicle is put `hover` metres above where it would rest on the
 * ground or liquid under it, level, with its heading kept, and its body is switched to
 * kinematic until the hold time has passed. Every controller (Jet, Hovercraft, Tank, the
 * liquid pass, wind, buoyancy and the ground guard) already skips a kinematic body: it is how
 * a far remote copy is placed exactly (net/RemotePlayer.ts). Vehicle.fixedUpdate skips player input and controller forces during the hold,
 * so gravity and drive forces cannot act on it. A kinematic body is not
 * shoved by anything. Each step it is put back at the hold point with no velocity, so neither
 * order of this system against the vehicle in `game.add` matters. On release the body type it
 * had is restored with zero velocity, and it drops under ordinary physics. A vehicle switched
 * in for a player gets its hold policy from the captured switch pose. A moving switch plays
 * the scan around the dynamic rig. A resting switch holds the outgoing attitude. Bots pass
 * `carry`: it is held at its own height if that is higher (a switch in
 * mid-air stays there) and released with the velocity and yaw rate it arrived with. One that
 * carries more than `materialize.movingSpeed` is not held at all (issue 83): it keeps moving
 * under the player's control, the cloud travels with it (every puff inherits the motion of the
 * cloud's centre, measured frame to frame, so a remote copy's cloud travels too) and on release
 * it bursts every way round the vehicle like a small firework (`materialize.firework`). Under
 * water the hold point is over the bed, not the surface (seabedFloor).
 *
 * Input and tagging. Vehicle.fixedUpdate ignores new controls while the
 * `vehicle.object.userData.materializing` flag is true. Networking uses the same flag to
 * suppress locally judged tags, firing and shoves. Remote authoritative ram reports still
 * need a synchronized signal for complete immunity.
 *
 * The cloud. A soft luminous white cloud with a light blue rim gathers round the vehicle over
 * about 0.2 s, stays through the hold, and on release billows outward and upward and thins
 * away as the vehicle drops. It is one additive ParticleBatch with a shader-generated sprite
 * (no image), built at construction and rebuilt only when the graphics level changes: 32,
 * 96 or 160 slots, one noise octave at the safe level. The mesh is hidden whenever no particle
 * is alive, so it costs no draw call outside a materialization. `materialize.arcs` above 0
 * adds tiny fast sparks for a sizzle; it is off by default. `prewarm()` compiles the shader at
 * world load so the first swap does not hitch. The update allocates nothing.
 *
 * Sound is not made here (src/audio is another lane's): `onCue` fires 'materializeStart' on
 * begin and 'materializeRelease' on release, with the vehicle's position and the hold time.
 * The position is a scratch vector reused for every cue: copy it if you keep it.
 */
import * as T from 'three/webgpu'
import {wrapDelta,wrapDistance} from '../../../shared/wrap'
import {params} from '../../../shared/params'
import {PAD_DECK_RADIUS} from '../../world/terrain/roadConstants'
import {Fn,If,float,mix,vec3,vec4} from 'three/tsl'
import { fastFractal3 } from './fastFractal'
import type {CoveredWarm,Game,System} from '../../core/Game'
import {GROUP_VEHICLE,GROUP_WHEEL,RAPIER} from '../../core/physics'
import {holdWheelContacts,spillWheelContacts} from '../chassis/VehicleContact'
import type {Terrain} from '../../world/Terrain'
import {activeVehicles,REST_HEIGHT,VehicleHidden,type TileShiftEvent,type Vehicle,type VehicleObjectEvents} from '../Vehicle'
import {STACK_SPILL_SPEED,stackSpill} from '../../world/terrain/spawn'
import {presetCell,type QualityLevel} from '../../core/quality'
import {effectNoise} from './index'
import {ParticleBatch} from './ParticleBatch'
import {additiveFxPoolMeta,type PooledSpriteMeta,type Sprite} from './sprites'
import {WORLD_ENTRY_HOVER_SHARE,materializeArcs,materializeBrightness,materializeCloudSize,materializeDetail,materializeGroundFlash,materializeFirework,materializeHold,materializeHover,materializeMovingSpeed,materializeScanIn,materializeXray,solidifyProgress,worldEntryHover} from './materializeParams'
export {WORLD_ENTRY_HOVER_SHARE,worldEntryHover}
import {fxLuminousEnergy} from '../../../shared/previewParams'
import {ArrivalLook, ArrivalMaterials} from './arrivalLook'
import {registerAcrossWater,unregisterAcrossWater} from '../../world/water/acrossSurface'

export type MaterializeCue='materializeStart'|'materializeRelease'|'materializeCancel'
export type MaterializeCueHandler=(cue:MaterializeCue,position:T.Vector3,holdSeconds:number,vehicle:Vehicle)=>void

export interface MaterializeOptions {
  /** Conceal and pin until the camera finishes descending and revealArrival starts the look. */
  stagedArrival?:boolean
  /** Player switch policy, sampled from the outgoing physics body at the choice. */
  swap?:'moving'|'resting'
  /** The network already played this arrival's cue. */
  silent?:boolean
  /** Seconds held in the air. Defaults to the 'Materialize hold' slider. */
  holdSeconds?:number
  /** Metres above the resting height. Defaults to the 'Materialize hover height' slider. */
  hover?:number
  /** Where to hold it (x and z; y is worked out from the ground). Defaults to where it is. */
  at?:T.Vector3
  /** Heading in radians, as `teleport` takes it. Defaults to the vehicle's own heading. */
  heading?:number
  /** Keep the passed vertical coordinate if higher than ground hover (for stacked arrivals). */
  stack?:boolean
  /** Initial velocity applied on release when `carry` is omitted (e.g. stacked arrival spilling off a parked roof). */
  spill?:{x:number;y:number;z:number}
  /**
   * False plays only the look and the cues and leaves the body alone: for a vehicle this
   * client does not own (a remote copy placed by the network).
   */
  hold?:boolean
  /**
   * Motion to hand back on release, for a vehicle switched in while moving: it is held where
   * it is (never pulled down to the hover height, so a switch in mid-air stays there), then
   * let go with this velocity and yaw rate instead of from rest.
   */
  carry?:{linvel:{x:number;y:number;z:number};angvel:{x:number;y:number;z:number}}
}

interface Hold {
  vehicle:Vehicle
  /** Body type before the hold, put back on release. */
  type:RAPIER.RigidBodyType
  /** Original collider groups saved while vehicle-to-vehicle contact is masked during the hold (#1197). */
  colliderGroups:{collider:RAPIER.Collider;groups:number}[]
  staged:boolean
  concealed:boolean
  holds:boolean
  point:T.Vector3
  rotation:T.Quaternion
  elapsed:number
  seconds:number
  /** Cloud particles owed but not yet emitted. */
  owed:number
  /** Seconds the cloud has been gathering, for the fade in. */
  shown:number
  /** Velocity and spin restored on release (zero for an ordinary arrival). */
  linvel:T.Vector3
  angvel:T.Vector3
  /** Its volume, ground light, beam and silhouette, while one is free (see LOOKS). */
  look:ArrivalLook|null
  /** A departure (`depart`): the arrival in reverse, look only, ending with the vehicle gone. */
  silent:boolean
  departing:boolean
  /** performance.now() at `begin`: every hold ends by wall-clock time too (see WALL_SLACK). */
  wallStart:number
  /** Carries the hold pose across a toroidal world seam shift so `pin()` never snaps a wrapped bot back (#1954). */
  onTileShift?:(e:TileShiftEvent)=>void
  /**
   * How the cloud's centre is moving, m/s, eased from its frame to frame motion (a remote copy's
   * too): every puff inherits it, so the cloud travels with a vehicle that arrives at speed.
   */
  motion:T.Vector3
  /** The centre last frame, for `motion`; NaN until the first frame. */
  last:T.Vector3
  done:(()=>void)[]
}

const UP=new T.Vector3(0,1,0)
const ZERO_VEC={x:0,y:0,z:0}
const forward=new T.Vector3(),q=new T.Quaternion(),cuePoint=new T.Vector3()
// Scratch for emission; each is written and read inside one emit call.
const at=new T.Vector3(),velocity=new T.Vector3(),tint=new T.Color()
/** The motion every puff emitted now inherits (the hold's `motion`), zero between holds. */
const inherited=new T.Vector3()

/** Particle slots by graphics level (safe, mobile, desktop). */
export const CLOUD_SLOTS=[32,96,160] as const
/** Seconds a cloud particle lives during the hold, and after release. */
const CLOUD_LIFE=.6,BURST_LIFE=.9
/** Seconds over which the cloud gathers. */
const FADE_IN=.2
const INV_FADE_IN=1/FADE_IN
const COS_ARC=Math.cos(1.4),SIN_ARC=Math.sin(1.4)
/** Luminous white with a light blue tint, linear: the hot part of the cloud. */
const CLOUD_TINT=new T.Color(.82,.92,1),ARC_TINT=new T.Color(.7,.85,1)
/**
 * Seconds of wall-clock time a hold may outlast its own length. A hold counts physics steps,
 * and a slow device runs fewer of them a second than real time (at most five a frame), so at
 * 5 fps a 1 s hold lasted 2 s; under load longer. Every arrival now lets go within its hold plus
 * this, and every departure ends as surely: a 1 s hold releases control within 1.5 s, at any
 * frame rate.
 */
export const WALL_SLACK=.5
const now=()=>typeof performance!=='undefined'?performance.now():Date.now()
/** Seconds a departure takes by default. */
export const DEPART_SECONDS=1
/** Arrivals that get the full look at once; more at the same moment get only particles. */
const LOOKS=4
/**
 * The arrival's own level, 0 to 2: `materialize.detail`, which each quality level sets from its
 * profile's row of the preset table. The phone profile's row stops at 1 (the lighter volume): a phone
 * at High measured 2.2 ms a frame more with the full arrival under 4x CPU throttling, against the
 * owner's budget of about half a millisecond. It was a test for a touch screen until #1029.
 */
export function arrivalLevel(detail:number=Number(materializeDetail.value)):number {
  return Math.min(2,Math.max(0,Math.round(Number.isFinite(detail)?detail:0)))
}
/** The level a quality level's preset gives the arrival on this profile, or the level now. */
function presetArrivalLevel(destination:QualityLevel):number {
  const cell=presetCell('materialize.detail',destination)
  return arrivalLevel(typeof cell==='number'?cell:Number(materializeDetail.def.default))
}
/** True when the arrival throws its light on the ground (`materialize.groundFlash`). */
const groundFlashOn=():boolean=>Number(materializeGroundFlash.value)>.5
const reducedMotion=()=>{try{return typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches}catch{return false}}
const bodyTint=new T.Color(),accentTint=new T.Color()
/** Seconds over which the cloud's inherited motion follows its vehicle's. */
const MOTION_EASE=.08
/** A centre that jumps faster than this (a world seam, a teleport) is not motion. */
const MOTION_LIMIT=250

/**
 * The surface a vehicle at (x, y, z) stands on for a switch or an arrival: the ground, or the
 * liquid's surface when that is higher, except under water, where the bed is the floor, so a
 * vehicle switched on the sea bed arrives on the bed (issue 81). Lava still lifts it out on top.
 * On an ice floe (#1019) it is the slab's top, half a metre and more above the water; a vehicle in
 * the water under the slab keeps the bed.
 */
export function seabedFloor(terrain:Pick<Terrain,'heightAt'|'liquidHeightAt'|'liquidKindAt'|'supportBelow'|'floeTopAt'>,x:number,z:number,y:number):number {
  const ground=terrain.supportBelow&&Number.isFinite(y)?terrain.supportBelow(x,y,z):terrain.heightAt(x,z)
  const slab=terrain.floeTopAt?.(x,z)??-Infinity
  if(slab>ground&&!(y<=slab-.5))return slab
  const liquid=terrain.liquidHeightAt?.(x,z)??-Infinity
  if(Number.isFinite(y)&&y<liquid&&terrain.liquidKindAt?.(x,z)==='water')return ground
  return Math.max(ground,liquid)
}

// TSL nodes are dynamically typed; sprites.ts uses the same alias.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any
/** A soft round puff, white in its body and pale blue at its frayed rim. */
const cloudSprite:Sprite & { pooledSprite?: PooledSpriteMeta }=(p:N,seed:N,age:N,octaves:number,_unit?:N,pLen?:N)=>{
  // ParticleBatch already guards pLenSq < 1.0 and passes pLen = sqrt(pLenSq): reuse pLen to skip
  // a redundant dot, branch, and sqrt on every cloud particle fragment.
  const dist:N = pLen ?? p.length()
  const n=fastFractal3(vec3(p.mul(1.6).add(seed.mul(17)),age.mul(1.4)),octaves,2,.5).toVar()
  const r=dist.add(n.mul(.25)).clamp(0,1).toVar()
  const bodyBase=float(1).sub(r).toVar(),body=bodyBase.mul(bodyBase)
  const rgb=Fn(()=>{
    const out=vec3(.55,.75,1).toVar()
    // Outer 75% of puff area (r >= 0.5) has core === 0: skip Hermite and vec3 mix.
    If(r.lessThan(0.5),()=>{
      const ct=float(0.5).sub(r).mul(2).toVar()
      out.assign(mix(vec3(.55,.75,1),vec3(1,1,1),ct.mul(ct).mul(float(3).sub(ct.mul(2)))))
    })
    return out
  })()
  return {rgb,alpha:body.mul(n.mul(.5).add(.8).clamp(.3,1.3)).mul(.45)}
}
cloudSprite.pooledSprite = additiveFxPoolMeta(1)
/** Height the vehicle's origin rests at above the surface, as Vehicle.heightAboveSurface reads it. */
export function restHeight(vehicle:Vehicle):number {
  return vehicle.kind in REST_HEIGHT?vehicle.restHeight():.7
}

/** Heading of a body's nose projected on the ground, in the convention `teleport` takes. */
export function headingOf(rotation:{x:number;y:number;z:number;w:number}):number {
  q.set(rotation.x,rotation.y,rotation.z,rotation.w)
  forward.set(0,0,-1).applyQuaternion(q)
  if(forward.x*forward.x+forward.z*forward.z<1e-4)forward.set(0,1,0).applyQuaternion(q).negate()
  return Math.atan2(-forward.x,-forward.z)
}

/**
 * Options for a player's world-entry materialization (#668): staged while the camera descends,
 * hovering above the materialization point so the vehicle drops and bounces lightly on release,
 * and stacking above any occupant if another player already sits on the pad.
 */
export function worldEntryMaterializeOptions(heading?:number):MaterializeOptions {
  const options:MaterializeOptions={
    stagedArrival:true,
    hover:worldEntryHover(),
    stack:true,
  }
  if(heading!==undefined&&Number.isFinite(heading))options.heading=heading
  return options
}

export class Materialize implements System {
  private readonly holds:Hold[]=[]
  private readonly spills=new Map<Vehicle,{hold:Hold;below:Vehicle;elapsed:number}>()
  onCue:MaterializeCueHandler|undefined
  /** The cloud's particles. Rebuilt only when the graphics level changes. */
  cloud!:ParticleBatch
  private level=-1
  /** Whether the looks draw their ground light, as last built. */
  private flash=false
  private clock=0
  /** Clock time after which no cloud particle is alive. */
  private aliveUntil=0
  private serial=0
  private lastWall=now()
  private lastPadGlow=-1
  private lastTrackDt=-1
  private lastTrackAlpha=0
  /** Pooled arrival looks for the current graphics level, sharing one compiled material set. */
  private looks:ArrivalLook[]=[]
  private lookMaterials?:ArrivalMaterials
  private buggyStatorGeometry?:T.BufferGeometry
  constructor(readonly game:Game,readonly terrain:Terrain,options:{onCue?:MaterializeCueHandler}={}){
    this.onCue=options.onCue
    this.build()
  }

  /** Make the cloud's batch for the current graphics level. */
  private build():void {
    const level=arrivalLevel(),flash=groundFlashOn()
    if(level===this.level&&flash===this.flash)return
    if(level===this.level){
      // Only the ground light changed: the cloud's batch and its shaders stay as they are.
      this.flash=flash
      for(const look of this.looks)look.setLevel(level,flash)
      return
    }
    this.level=level
    this.flash=flash
    if (this.cloud) this.cloud.resetCapacity(CLOUD_SLOTS[level], level===0?1:2)
    else {
      this.cloud=new ParticleBatch(CLOUD_SLOTS[level],cloudSprite,true,level===0?1:2)
      this.game.scene.add(this.cloud.mesh)
    }
    this.cloud.clock.value=this.clock
    this.cloud.mesh.visible=this.clock<this.aliveUntil
    if(this.looks.length){
      for(const look of this.looks)look.setLevel(level,flash)
    }else{
      this.lookMaterials=new ArrivalMaterials()
      this.looks=Array.from({length:LOOKS},()=>new ArrivalLook(level,this.terrain,this.lookMaterials,flash))
      // All pooled looks share one ArrivalMaterials set: looks[0] pins the full post-target
      // pipelines while looks[LOOKS - 1] pins the shed/quality post-target pipelines so final
      // full-target entry redraws never evict shed-target arrival-ghost shaders (#408).
      this.looks[0]?.prepareSilhouetteWarmup()
      if(this.looks.length>1)this.looks[this.looks.length-1]?.prepareSilhouetteWarmup()
      for(const look of this.looks){
        registerAcrossWater(look.object,'auto')
        this.game.scene.add(look.object)
      }
    }
  }

  /**
   * A manual quality climb (Game.prepareManualQuality): every arrival and departure look at the new
   * level, as a governor drop draws them. A switch to the jet or hovercraft after an in-play climb
   * otherwise built its arrival ghosts (the tail lights' and the fans' among them) in play.
   */
  warmClimbLooks(warm: CoveredWarm): Promise<void> {
    this.drawReliefEffects(() => warm.draw())
    return Promise.resolve()
  }

  /** A governor drop may shed a bot immediately, while its departure still draws. */
  drawReliefEffects(draw: () => void, destination?: QualityLevel): void {
    const changed = new Map<T.Object3D, [boolean, boolean]>()
    try {
      for (const mesh of this.precompileMeshes()) {
        for (let node: T.Object3D | null = mesh; node && node !== this.game.scene; node = node.parent) {
          if (!changed.has(node)) changed.set(node, [node.visible, node.frustumCulled])
          node.visible = true
          node.frustumCulled = false
        }
      }
      for (const mesh of this.precompileQualityMeshes()) {
        for (let node: T.Object3D | null = mesh; node && node !== this.game.scene; node = node.parent) {
          if (!changed.has(node)) changed.set(node, [node.visible, node.frustumCulled])
          node.frustumCulled = false
        }
      }
      // A shed post graph at the same quality still draws the actual live volumes.
      // Only a change of quality can select another shader, including the phone profile's cap.
      const level = destination === undefined ? this.level : presetArrivalLevel(destination)
      if (level === this.level) return draw()
      const primary = this.looks[0]
      const qualityLook = this.looks.length > 1 ? this.looks[this.looks.length - 1] : undefined
      if (primary && qualityLook) primary.drawCoveredVolume(level, () => qualityLook.drawCoveredVolume(level, draw))
      else if (primary) primary.drawCoveredVolume(level, draw)
      else draw()
    } finally {
      for (const [node, [visible, culled]] of changed) {
        node.visible = visible
        node.frustumCulled = culled
      }
    }
  }

  prepareCoveredDraw():void {
    if(this.buggyStatorGeometry)return
    // A covered buggy draw can attach its finished skin after the first world draw.
    // Register these fixtures before Game disables culling for the current draw.
    const stators=this.game.scene.getObjectByName('Stators')
    if(!(stators instanceof T.InstancedMesh)||!stators.geometry.hasAttribute('statorGlow'))return
    // The ghost keeps statorGlow in its geometry key even though its material does not read it.
    const geometry=this.buggyStatorGeometry=stators.geometry.clone()
    this.looks[0]?.addInstancedSilhouetteWarmup(geometry,stators)
    if(this.looks.length>1)this.looks[this.looks.length-1]?.addInstancedSilhouetteWarmup(geometry,stators)
  }

  // A bot or remote vehicle can arrive while the live scene uses the reduced (shed) post target.
  // Yield primary.volume so live volume warmup contracts hold, plus the trailing look's full
  // precompile set so shed-target arrival-ghost and volume pipelines stay pinned in Three's cache (#408).
  *precompileQualityMeshes(): Iterable<T.Mesh> {
    this.build()
    const primary = this.looks[0]
    if (primary) yield primary.volume
    const qualityLook = this.looks.length > 1 ? this.looks[this.looks.length - 1] : undefined
    if (qualityLook) {
      for (const mesh of qualityLook.getPrecompileMeshes()) yield mesh
    }
  }
  // Request the cloud with the beam even if no other effect has used its sprite program yet.
  *precompileLongestMeshes(): Iterable<T.Mesh> {
    if (params.get('terrain.look')?.value !== 0) return
    this.build()
    yield this.cloud.mesh
    const primary = this.looks[0]
    if (primary) {
      yield primary.volume
      yield primary.beam
    }
  }
  *precompileFirstMeshes(): Iterable<T.Mesh> {
    this.build()
    const primary = this.looks[0]
    if (primary) yield primary.volume
  }

  precompileVehicleMeshes(): Iterable<T.Mesh> { return this.precompileMeshes() }

  *precompileMeshes(): Iterable<T.Mesh> {
    this.build()
    yield this.cloud.mesh
    // All four pooled looks share one ArrivalMaterials set, so warming looks[0] compiles every
    // arrival and departure pipeline once instead of 4x.
    const primary = this.looks[0]
    if (primary) {
      for (const mesh of primary.getPrecompileMeshes()) yield mesh
    }
  }

  /**
   * Compile the cloud's shader now, at world load, so the first materialization does not
   * hitch. Needs the game's renderer and camera; does nothing without them (headless tests).
   */
  async prewarm():Promise<void> {
    const renderer=this.game.renderer as T.WebGPURenderer|undefined
    if(!renderer||!this.game.camera)return
    const look=this.looks.find(l=>!l.active),meshes=[this.cloud.mesh,...(look?[look.object]:[])]
    const shown=meshes.map(m=>m.visible)
    for(const m of meshes)m.visible=true
    try{for(const m of meshes)await renderer.compileAsync(m,this.game.camera,this.game.scene)}
    finally{meshes.forEach((m,i)=>{m.visible=shown[i]});this.cloud.mesh.visible=this.clock<this.aliveUntil}
  }

  /** True while `vehicle` is held by a materialization. Gear and tagging should ignore it. */
  isHeld(vehicle:Vehicle):boolean {return this.find(vehicle)?.holds??false}
  /** True while any part of `vehicle`'s materialization is running. */
  isMaterializing(vehicle:Vehicle):boolean {return this.find(vehicle)!==undefined}

  /**
   * Start materializing `vehicle`. Resolves once it has been released (or cancelled). Calling
   * it again during a hold starts the hold over from now, and both promises resolve together.
   */
  begin(vehicle:Vehicle,options:MaterializeOptions={}):Promise<void> {
    this.endSpill(vehicle)
    const seconds=Math.max(0,options.holdSeconds??materializeHold.value)
    const hover=Math.max(0,options.hover??materializeHover.value)
    const body=vehicle.body
    const carry=options.carry
    // A switch at speed is not held: the vehicle carries on, its cloud travelling with it.
    const moveThreshold=Number(materializeMovingSpeed.value)
    const moving=options.swap==='moving'||!!carry&&(moveThreshold<0||(carry.linvel.x*carry.linvel.x+carry.linvel.y*carry.linvel.y+carry.linvel.z*carry.linvel.z)>moveThreshold*moveThreshold)
    const holds=(options.hold??true)&&!moving
    let hold=this.find(vehicle)
    if(hold)this.cue('materializeCancel',hold)
    if(hold&&hold.holds&&!holds){
      // Held by an earlier arrival, now let go where it is.
      this.restoreHoldColliders(hold)
      if(this.alive(hold)&&body.bodyType()!==hold.type)body.setBodyType(hold.type,true)
      delete vehicle.object.userData.materializing
      hold.holds=false
    }
    if(!hold){
      const next:Hold={vehicle,staged:false,concealed:false,type:body.bodyType(),colliderGroups:[],holds,point:new T.Vector3(),rotation:new T.Quaternion(),elapsed:0,seconds,done:[],owed:0,shown:0,linvel:new T.Vector3(),angvel:new T.Vector3(),look:null,silent:false,departing:false,wallStart:0,motion:new T.Vector3(),last:new T.Vector3(NaN,NaN,NaN)}
      const events=vehicle.object as T.Object3D<VehicleObjectEvents>|undefined
      if(typeof events?.addEventListener==='function'){
        next.onTileShift=e=>{
          next.point.x+=e.dx;next.point.z+=e.dz
          if(Number.isFinite(next.last.x)){next.last.x+=e.dx;next.last.z+=e.dz}
          if(next.look){next.look.centre.x+=e.dx;next.look.centre.z+=e.dz}
        }
        events.addEventListener('tileshift',next.onTileShift)
      }
      hold=next
      this.holds.push(hold)
    }
    hold.silent=options.silent??false
    const wallNow=now()
    if(this.holds.length===1)this.lastWall=wallNow
    hold.elapsed=0;hold.seconds=seconds;hold.wallStart=wallNow
    hold.last.set(NaN,NaN,NaN)
    if(options.swap==='moving')hold.motion.copy(body.linvel())
    else if(moving&&carry)hold.motion.copy(carry.linvel)
    else hold.motion.set(0,0,0)
    const t=body.translation(),at=options.at??t
    const surface=seabedFloor(this.terrain,at.x,at.z,at.y)
    hold.point.set(at.x,surface+restHeight(vehicle)+hover,at.z)
    if((carry||options.stack||options.swap==='resting')&&Number.isFinite(at.y))hold.point.y=Math.max(hold.point.y,at.y)
    if(carry){
      hold.linvel.copy(carry.linvel);hold.angvel.copy(carry.angvel)
    }else if(options.spill){
      hold.linvel.set(options.spill.x,options.spill.y,options.spill.z);hold.angvel.set(0,0,0)
    }else{hold.linvel.set(0,0,0);hold.angvel.set(0,0,0)}
    const heading=options.heading??headingOf(body.rotation())
    if(options.swap==='resting')hold.rotation.copy(body.rotation())
    else hold.rotation.setFromAxisAngle(UP,heading)
    if(hold.holds){
      if(options.swap==='resting')vehicle.snapPose(hold.point,hold.rotation)
      else vehicle.teleport(hold.point,heading)
      if(!body.isKinematic())body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased,true)
      this.maskHoldColliders(hold)
      this.pin(hold)
      vehicle.object.userData.materializing=true
    }
    hold.staged=options.stagedArrival??false
    this.calm=reducedMotion()
    // For staged arrivals and two-pass stationary beam-downs (#538), conceal the opaque vehicle
    // mesh while the X-ray hologram beams in and holds suspended, revealing it as Pass 2 begins.
    const twoPassConceal=hold.holds&&!moving&&!hold.staged&&Number(materializeScanIn.value)>0&&!this.calm
    if(hold.staged||twoPassConceal){
      vehicle.object.position.copy(hold.point)
      vehicle.object.quaternion.copy(hold.rotation)
      // Its own reason, so the round-world cull cannot reveal it early (Vehicle.setHidden).
      vehicle.setHidden(VehicleHidden.conceal,true)
      hold.concealed=true
    }
    hold.departing=false
    const promise=new Promise<void>(resolve=>hold.done.push(resolve))
    if(!hold.staged)this.startLook(hold)
    return promise
  }

  /**
   * Start a staged arrival's look. `lead` is how many seconds before the camera lands this is
   * (issue 423): the hold is that much longer, so the vehicle is let go no later than it would
   * have been and the extra time is spent as light.
   */
  revealArrival(vehicle:Vehicle,lead=0):void {
    const hold=this.find(vehicle)
    if(!hold?.staged)return
    hold.staged=false
    if(lead>0&&Number.isFinite(lead))hold.seconds+=lead
    hold.wallStart=now()
    this.startLook(hold)
  }

  private startLook(hold:Hold):void {
    const vehicle=hold.vehicle
    hold.look??=this.looks.find(l=>!l.active)??null
    if(hold.look){hold.look.centre.copy(hold.holds?hold.point:vehicle.object.position);hold.look.start(vehicle,this.calm,false,hold.concealed)}
    this.cue('materializeStart',hold)
  }

  /**
   * Play the arrival in reverse round `vehicle` where it is: the ring and shell close in, then
   * the vehicle turns to light from the top down inside a thinning cloud. Look only: the body is
   * left alone. Resolves when it is over; remove the vehicle then, inside the cloud's last light
   * (the look fades on by itself). For a bot sent away and a player who leaves.
   */
  depart(vehicle:Vehicle,options:{holdSeconds?:number}={}):Promise<void> {
    const promise=this.begin(vehicle,{hold:false,holdSeconds:options.holdSeconds??DEPART_SECONDS})
    const hold=this.find(vehicle)
    if(hold){
      hold.departing=true
      hold.look?.start(vehicle,this.calm,true)
    }
    return promise
  }

  /** End `vehicle`'s materialization now, releasing it if held. Safe if it is not materializing. */
  cancel(vehicle:Vehicle):void {
    this.endSpill(vehicle)
    const hold=this.find(vehicle)
    if(hold)this.release(hold,false)
  }

  fixedUpdate(dt:number):void {
    if(this.spills.size)for(const [vehicle,spill] of this.spills){
      spill.elapsed+=dt
      const {hold,below}=spill
      if(spill.elapsed>=1||!this.alive(hold)||below.detached||!below.body.isValid()){
        this.endSpill(vehicle)
        continue
      }
      // The hulls separate before the trailing tyres clear the roof. Restore solid
      // contact promptly, but keep just this pair off each other's suspension.
      if(hold.colliderGroups.length&&(spill.elapsed>=.5||!this.overlapsRoof(hold,below)))this.restoreHoldColliders(hold)
      const a=vehicle.body.translation(),b=below.body.translation()
      if(Math.hypot(a.x-b.x,a.z-b.z)>vehicle.standingPlan().radius+below.standingPlan().radius)this.endSpill(vehicle)
    }
    if(this.holds.length===0)return
    for(let i=this.holds.length-1;i>=0;i--){
      const hold=this.holds[i]
      if(!this.alive(hold)){this.finish(hold);continue}
      if(hold.staged){this.pin(hold);continue}
      hold.elapsed+=dt
      // Half a step of tolerance, so a 1 s hold is exactly 50 held steps despite rounding.
      // A departure ends without the release burst: the caller removes the vehicle in its light.
      if(hold.elapsed>=hold.seconds-dt*.5)this.release(hold,!hold.departing)
      else if(hold.holds)this.pin(hold)
    }
  }

  postPhysics():void {
    if(this.holds.length===0)return
    for(const hold of this.holds)if(hold.holds&&this.alive(hold))this.pin(hold)
  }

  /** Feed the cloud round every vehicle materializing. Allocates nothing. */
  update(dt:number):void {
    if(arrivalLevel()!==this.level||groundFlashOn()!==this.flash)this.build()
    const hasHolds=this.holds.length>0
    let hasActiveLook=false
    for(let i=0;i<this.looks.length;i++){if(this.looks[i].active){hasActiveLook=true;break}}
    const cloud=this.cloud
    const clampedDt=Math.min(.1,Math.max(0,dt))
    this.clock+=clampedDt
    if(!hasHolds&&!hasActiveLook){
      if(this.lastPadGlow!==0){this.lastPadGlow=0;this.terrain.setPadArrivalGlow?.(0)}
      if(this.clock<this.aliveUntil){
        cloud.clock.value=this.clock
        if(!cloud.mesh.visible)cloud.mesh.visible=true
      }else if(cloud.mesh.visible){
        cloud.clock.value=this.clock
        cloud.mesh.visible=false
      }
      return
    }
    // Wall-clock bounds: a hold that physics has not finished in its time plus WALL_SLACK ends
    // now, and the look runs on real time, so a slow frame rate cannot stretch either.
    const t=now(),wallDt=Math.min(.5,Math.max(0,(t-this.lastWall)/1000));this.lastWall=t
    for(let i=this.holds.length-1;i>=0;i--){
      const hold=this.holds[i]
      if(!hold.staged&&(t-hold.wallStart)/1000>=hold.seconds+WALL_SLACK)this.release(hold,!hold.departing)
    }
    cloud.clock.value=this.clock
    let padGlow=0
    if(this.holds.length>0){
      // About two thirds of the slots alive at once, shared between holds.
      const rate=cloud.capacity*.65/CLOUD_LIFE/this.holds.length
      const arcs=Number(materializeArcs.value)
      const pad=this.terrain.materializationPoint?.().position
      for(const hold of this.holds){
        if(hold.staged)continue
        hold.shown+=dt
        const ramp=Math.min(1,hold.shown*INV_FADE_IN)
        hold.owed+=rate*dt*ramp
        const centre=hold.holds?hold.point:hold.vehicle.object.position
        if(pad&&!hold.departing&&hold.seconds>0){
          const size=this.terrain.wrapSize
          const dx=centre.x-pad.x,dz=centre.z-pad.z
          const distance=size ? wrapDistance(centre.x,centre.z,pad.x,pad.z,size) : Math.sqrt(dx*dx+dz*dz)
          const edge=Math.min(FADE_IN,hold.seconds*0.5)
          const fade=T.MathUtils.smoothstep(Math.min(hold.elapsed,hold.seconds-hold.elapsed),0,edge)
          if(distance<=PAD_DECK_RADIUS)padGlow=Math.max(padGlow,fade)
        }
        this.track(hold,centre,dt)
        inherited.copy(hold.motion)
        this.colorsOf(hold.vehicle)
        // Arriving, the cloud is drawn in; departing, it drifts out, at half the rate.
        if(hold.departing)hold.owed-=rate*dt*.5*ramp
        while(hold.owed>=1){hold.owed--;this.puff(centre,hold.departing)}
        inherited.set(0,0,0)
        if(arcs>0&&this.noise()<arcs*dt*30)this.arc(centre)
        const progress=hold.seconds>0?Math.min(1,hold.elapsed/hold.seconds):1
        if(hold.concealed&&!hold.departing&&solidifyProgress(progress,materializeXray.value,Number(materializeScanIn.value))>0){
          hold.vehicle.setHidden(VehicleHidden.conceal,false)
          hold.concealed=false
        }
        if(hold.look){hold.look.centre.copy(centre);this.progress.set(hold.look,progress)}
      }
    }
    if(padGlow!==this.lastPadGlow){this.lastPadGlow=padGlow;this.terrain.setPadArrivalGlow?.(padGlow)}
    cloud.mesh.visible=this.clock<this.aliveUntil
    if(hasActiveLook)this.updateLooks(wallDt)
  }

  /** Ease the cloud's inherited motion toward its centre's motion this frame. */
  private track(hold:Hold,centre:T.Vector3,dt:number):void {
    if(hold.holds){hold.motion.set(0,0,0);hold.last.copy(centre);return}
    if(dt>1e-4&&Number.isFinite(hold.last.x)){
      velocity.subVectors(centre,hold.last).divideScalar(dt)
      if(velocity.lengthSq()<MOTION_LIMIT*MOTION_LIMIT){
        if(dt!==this.lastTrackDt){this.lastTrackDt=dt;this.lastTrackAlpha=1-Math.exp(-dt/MOTION_EASE)}
        hold.motion.lerp(velocity,this.lastTrackAlpha)
      }
    }
    hold.last.copy(centre)
  }

  /** Hold progress per look, written in update and read by updateLooks. */
  private readonly progress=new Map<ArrivalLook,number>()

  private readonly surfaceAt=(x:number,y:number,z:number):number=>{
    const ground=this.terrain.supportBelow&&Number.isFinite(y)?this.terrain.supportBelow(x,y,z):this.terrain.heightAt(x,z)
    const liquid=this.terrain.liquidHeightAt?.(x,z)??-Infinity
    return Math.max(ground,liquid)
  }

  /** Advance every arrival look, holding or releasing. */
  private updateLooks(dt:number):void {
    const size=Number(materializeCloudSize.value),intensity=Number(materializeBrightness.value)
    for(const look of this.looks){
      if(!look.active)continue
      const c=look.centre
      const surface=this.surfaceAt(c.x,c.y,c.z)
      const eye=this.game.camera?.position
      const distance=eye?eye.distanceTo(c):0
      look.update(Math.max(0,dt),this.progress.get(look)??1,surface,size,intensity,distance,eye,this.game.camera?.aspect)
    }
  }

  /** The vehicle's body and accent colours, linear, into the scratch colours. */
  private colorsOf(vehicle:Vehicle):void {
    bodyTint.set(vehicle.colors.body)
    accentTint.set(fxLuminousEnergy.value > 0 ? vehicle.energyTint() : vehicle.colors.accent)
  }

  dispose():void {
    for(const vehicle of this.spills.keys())this.endSpill(vehicle)
    for(let i=this.holds.length-1;i>=0;i--)this.release(this.holds[i],false)
    this.terrain.setPadArrivalGlow?.(0)
    this.cloud.dispose()
    for(const look of this.looks){unregisterAcrossWater(look.object);look.dispose()}
    this.looks=[]
    this.progress.clear()
    this.lookMaterials?.dispose()
    this.lookMaterials=undefined
    this.buggyStatorGeometry?.dispose()
    this.buggyStatorGeometry=undefined
  }

  private noise():number {return effectNoise(this.serial++)}

  /**
   * One cloud particle round `centre`: in an ellipsoid the size of a vehicle while held,
   * drifting slowly; on release, thrown outward and upward to thin away.
   */
  private puff(centre:T.Vector3,burst:boolean):void {
    const size=Number(materializeCloudSize.value),angle=this.noise()*Math.PI*2
    const motion=this.calm?.3:1
    const life=burst?BURST_LIFE*(.7+this.noise()*.6):CLOUD_LIFE*(.8+this.noise()*.4)
    if(burst){
      const moveSpeed=Number(materializeMovingSpeed.value)
      if(moveSpeed<0||inherited.lengthSq()>moveSpeed*moveSpeed){
        // A moving arrival lets go as a small firework: a shell thrown out every way round the
        // vehicle, travelling on with it as it spreads and thins.
        const u=this.noise()*2-1,s=Math.sqrt(1-u*u),radius=.6*size*Math.sqrt(this.noise())
        const dx=Math.cos(angle)*s,dz=Math.sin(angle)*s
        at.set(centre.x+dx*radius,centre.y+u*radius,centre.z+dz*radius)
        const out=(4+this.noise()*4)*motion*Number(materializeFirework.value)
        velocity.set(dx*out,u*out+.6*motion,dz*out)
      }else{
        const radius=1.4*size*Math.sqrt(this.noise())
        const cx=Math.cos(angle),cz=Math.sin(angle)
        at.set(centre.x+cx*radius,centre.y+(this.noise()-.45)*1.3*size,centre.z+cz*radius)
        const out=(2.5+this.noise()*3)*motion
        velocity.set(cx*out,(1.2+this.noise()*1.8)*motion,cz*out)
      }
    }else{
      // Born on a wide shell and drawn in, swirling, to the centre: the cloud gathers.
      const lift=(this.noise()-.5)*1.2,radius=(2.2+this.noise()*.8)*size
      const cx=Math.cos(angle),cz=Math.sin(angle)
      at.set(centre.x+cx*radius,centre.y+lift*radius*.6,centre.z+cz*radius)
      const pull=radius*.8/life*motion,swirl=1.4*size*motion
      velocity.set(-cx*pull-cz*swirl,-lift*radius*.6*.8/life*motion,-cz*pull+cx*swirl)
    }
    velocity.add(inherited)
    // Fewer, larger puffs at the safe level keep the same coverage.
    const scale=this.level===0?1.6:this.level===1?1.2:1
    const grow=burst?1.6:-.6*size
    // The player's colours: accent glow, body colour depth, and a share of hot white.
    const pick=this.noise(),brightness=Number(materializeBrightness.value)
    tint.copy(pick<.45?accentTint:pick<.7?bodyTint:CLOUD_TINT)
    if(pick<.7)tint.lerp(CLOUD_TINT,.25).multiplyScalar(1.6)
    this.cloud.emit(at,velocity,life,(.8+this.noise()*.7)*size*scale,grow,tint.multiplyScalar(brightness))
    this.aliveUntil=Math.max(this.aliveUntil,this.clock+life)
  }

  /** Reduced motion, read once per arrival. */
  private calm=false

  /** A tiny fast spark for the optional sizzle. */
  private arc(centre:T.Vector3):void {
    const size=Number(materializeCloudSize.value),angle=this.noise()*Math.PI*2,speed=5+this.noise()*5
    const ca=Math.cos(angle),sa=Math.sin(angle)
    const r=0.8*size
    at.set(centre.x+ca*r,centre.y+(this.noise()-.5)*size,centre.z+sa*r)
    velocity.set((ca*COS_ARC-sa*SIN_ARC)*speed,(this.noise()-.5)*speed,(sa*COS_ARC+ca*SIN_ARC)*speed)
    this.cloud.emit(at,velocity,.12,.12*size,-.5,tint.copy(ARC_TINT).multiplyScalar(3*Number(materializeBrightness.value)))
    this.aliveUntil=Math.max(this.aliveUntil,this.clock+.12)
  }

  private find(vehicle:Vehicle):Hold|undefined {
    for(const hold of this.holds)if(hold.vehicle===vehicle)return hold
    return undefined
  }

  /** The vehicle's body is still in the world (it may have been removed while held). */
  private alive(hold:Hold):boolean {
    // A detached vehicle (a departure's picture) has no body, and needs none: it is a look only.
    if(hold.vehicle.detached)return !hold.holds
    const body=hold.vehicle.body
    return this.game.world.getRigidBody(body.handle)===body
  }

  /** Mask vehicle-to-vehicle collisions while suspended in a hold so a concealed or holographic body never slams a car below (#1197). */
  private maskHoldColliders(hold:Hold):void {
    if(hold.colliderGroups.length>0||!this.alive(hold))return
    const b=hold.vehicle.body
    // Ignore roofs under our wheels and hide our hull and canopy from other wheels.
    holdWheelContacts(b,true)
    const mask=GROUP_VEHICLE|GROUP_WHEEL
    for(let i=0;i<b.numColliders();i++){
      const collider=b.collider(i)
      const original=collider.collisionGroups()
      hold.colliderGroups.push({collider,groups:original})
      if(original&mask)collider.setCollisionGroups(original&~mask)
    }
  }

  /** Restore every collider's exact collision groups after the hold and any roof overlap. */
  private restoreHoldColliders(hold:Hold):void {
    holdWheelContacts(hold.vehicle.body,false)
    if(hold.colliderGroups.length===0)return
    const saved=hold.colliderGroups.splice(0)
    if(!this.alive(hold))return
    for(const entry of saved){
      if(typeof entry.collider.isValid!=='function'||entry.collider.isValid()){
        entry.collider.setCollisionGroups(entry.groups)
      }
    }
  }

  /**
   * If another vehicle sits directly underneath a stationary arrival at release (for example, it
   * drove under the hologram during the hold), spill sideways on release so we land beside it on
   * four wheels instead of pinning its roof down into a two-wheel crawl (#1197).
   */
  private occupiedRoofSpill(hold:Hold):Vehicle|undefined {
    if(!hold.holds||hold.departing||hold.linvel.lengthSq()>0)return
    const world=this.game.world,scene=this.game.scene,size=this.terrain.wrapSize??0,p=hold.point
    let nearestDistSq=3.2*3.2,dxBest=0,dzBest=0,below:Vehicle|undefined
    for(const other of activeVehicles){
      if(other===hold.vehicle||other.detached)continue
      if(other.object.parent!==scene||(other as unknown as {game?:Game}).game?.world!==world)continue
      const ob=other.body
      if(!ob||world.getRigidBody(ob.handle)!==ob||!ob.isEnabled())continue
      const op=ob.translation()
      const dy=p.y-op.y
      if(!(dy>0&&dy<3.5))continue
      const dx=size>0?wrapDelta(op.x,p.x,size):p.x-op.x
      const dz=size>0?wrapDelta(op.z,p.z,size):p.z-op.z
      const dSq=dx*dx+dz*dz
      if(dSq<nearestDistSq){nearestDistSq=dSq;dxBest=dx;dzBest=dz;below=other}
    }
    if(!below)return
    // Hover height (1.05 m) leaves little vertical margin over a roof below, so add a short
    // upward pop alongside the lateral spill so wide hulls (Omega/Cyber) clear the roof cleanly.
    const spillSpeed=Math.max(STACK_SPILL_SPEED,5.5),spillUp=3.0
    if(nearestDistSq>0.05*0.05){
      const inv=spillSpeed/Math.sqrt(nearestDistSq)
      hold.linvel.set(dxBest*inv,spillUp,dzBest*inv)
    }else{
      const spill=stackSpill(headingOf(hold.rotation),0)
      const hLen=Math.hypot(spill.vx,spill.vz)||1
      hold.linvel.set((spill.vx/hLen)*spillSpeed,spillUp,(spill.vz/hLen)*spillSpeed)
    }
    return below
  }

  private overlapsRoof(hold:Hold,below:Vehicle):boolean {
    if(!this.alive(hold)||below.detached)return false
    const body=below.body
    if(this.game.world.getRigidBody(body.handle)!==body||!body.isEnabled())return false
    for(const {collider,groups} of hold.colliderGroups){
      if(!(groups&GROUP_VEHICLE)||!collider.isValid()||collider.isSensor()||!collider.isEnabled())continue
      for(let i=0;i<body.numColliders();i++){
        const roof=body.collider(i)
        if(!roof.isSensor()&&roof.isEnabled()&&collider.contactCollider(roof,0))return true
      }
    }
    return false
  }

  private endSpill(vehicle:Vehicle):void {
    const spill=this.spills.get(vehicle)
    if(!spill)return
    this.spills.delete(vehicle)
    spillWheelContacts(vehicle.body,spill.below.body,false)
    this.restoreHoldColliders(spill.hold)
  }

  /** Put the body exactly at the hold pose with no motion. */
  private pin(hold:Hold):void {
    const b=hold.vehicle.body,p=hold.point,r=hold.rotation
    b.setTranslation(p,false);b.setRotation(r,false)
    b.setNextKinematicTranslation(p);b.setNextKinematicRotation(r)
    b.setLinvel(ZERO_VEC,false);b.setAngvel(ZERO_VEC,false)
  }

  private release(hold:Hold,cue:boolean):void {
    if(this.alive(hold)&&hold.holds){
      const b=hold.vehicle.body
      const below=this.occupiedRoofSpill(hold)
      this.pin(hold)
      // Resolving a deep overlap at release can roll a wide skid back onto the parked
      // truck (#1369). Let the existing spill move the hull clear first. The ground
      // stays solid. Bound the mask even if a wall stops the sideways motion.
      if(cue&&below&&this.overlapsRoof(hold,below)){
        spillWheelContacts(b,below.body,true)
        this.spills.set(hold.vehicle,{hold,below,elapsed:0})
      }else this.restoreHoldColliders(hold)
      if(b.bodyType()!==hold.type)b.setBodyType(hold.type,true)
      b.setLinvel(hold.linvel,true);b.setAngvel(hold.angvel,true)
    }
    hold.look?.[cue?'release':'cancel']()
    hold.look=null
    if(cue){
      // The cloud lets go with the vehicle: a last puff thrown outward and upward.
      const n=Math.ceil(this.cloud.capacity*.35/Math.max(1,this.holds.length))
      const centre=hold.holds?hold.point:hold.vehicle.object.position
      this.colorsOf(hold.vehicle)
      inherited.copy(hold.motion)
      for(let i=0;i<n;i++)this.puff(centre,true)
      inherited.set(0,0,0)
      this.cloud.mesh.visible=true
      this.cue('materializeRelease',hold)
    }
    this.finish(hold,cue)
  }

  private finish(hold:Hold,released=false):void {
    // Every interrupted hold must stop its looping sound, including removed bodies.
    if(!released)this.cue('materializeCancel',hold)
    if(!this.spills.has(hold.vehicle))this.restoreHoldColliders(hold)
    if(hold.onTileShift){
      const events=hold.vehicle.object as T.Object3D<VehicleObjectEvents>|undefined
      if(typeof events?.removeEventListener==='function')events.removeEventListener('tileshift',hold.onTileShift)
      hold.onTileShift=undefined
    }
    hold.look?.cancel();hold.look=null
    const i=this.holds.indexOf(hold)
    if(i>=0)this.holds.splice(i,1)
    if(hold.concealed)hold.vehicle.setHidden(VehicleHidden.conceal,false)
    if(hold.holds)delete hold.vehicle.object.userData.materializing
    const done=hold.done;hold.done=[]
    for(const resolve of done)resolve()
  }

  private cue(kind:MaterializeCue,hold:Hold):void {
    if(hold.silent||!this.onCue)return
    const t=!hold.vehicle.detached&&this.alive(hold)?hold.vehicle.body.translation():hold.point
    this.onCue(kind,cuePoint.set(t.x,t.y,t.z),hold.seconds,hold.vehicle)
  }
}
