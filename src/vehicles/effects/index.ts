import { caveToHeadlights, headlightLevel } from '../../world/headlightDaylight'
import type { Rey } from '../rey/Rey'
import { hourWhere } from '../../world/sky/hourWhere'
import { coldLampGain } from '../../world/coldAir'
import { params } from '../../../shared/params'
import { fxLuminousEnergy, lightTwilightReadability, rigidCurve, underwaterReachScale, wingScan } from '../../../shared/previewParams'
import {hotExposureDim} from '../skins/hotExposure'
import {HeadlightFade,headlightScale,headlightsEnabled,headlightBrightness,headlightDrl} from './headlights'
import {beginFroxelLamps,froxelBeamKeep,froxelBeamShare,froxelBeamsCross,isFroxelVolumeEnabled} from '../../fx/post/froxelLamps'
import {type ConeHaze,MAX_CONES,NO_CONE_FLOOR,beamFactorFor,createConeBatch,createConeHaze,hasCone,headlightCones,hideUnusedCones,setConeHandoff,writeVehicleCones,writeVehicleFroxelLamps} from './cones'
import {BEAM_COLOUR,SPOT_MATCH,groundHit,lampAxis,lampDepth,lampHere,lampInCave,lampPoseFor,lampRangeScale,lampWetness,poseSpot,underwaterAmount,type LampPose} from './lamps'
import {HeadlightSpot} from './headlightSpot'
import {rideLampPose,rideLampView} from './rideLamp'
import {CAMERA_MODE,normalizeCameraMode} from '../../core/cameraModes'
import {HeadlampBatch,headlampGlow,headlampMounts,headlampOptics,type HeadlampMount} from './headlampOptics'
import { fishLamp } from '../../world/water/fishLamp'
import { clearCaveHeadlight, setCaveHeadlight } from '../../world/terrain/caves/caveHeadlight'
import { skyAccessHere, skyAccessLight } from '../../world/terrain/caves/skyAccessNodes'
import { cavernDepthCue } from '../../world/terrain/caves/skyAccessParams'
import {seaLevel} from '../../world/seaLevel'
import {worldSeaKind} from '../../world/terrain/settings'
import {waterSeaFrozen} from '../../world/water/params'
import {GroundPools,groundPools,type PoolSource} from './pools'
import {PoolGround} from './poolGround'
import {clearActivePoolLight} from './poolLight'
import {farHalfWanted,hasWaterSplit,mayHaveWaterSplit} from '../../world/water/sideOfSurface'
import {readInstancedHeights} from '../../world/water/heightEnvelope'
import {uploadChanged} from '../../fx/updateRanges'
import {hazeNow} from '../../world/weather/fog'
import {activeFogBanks} from '../../world/weather/fogBanks'
/**
 * Exposure-calibrated dusk/night headlight beam boost (#549 Option B, calibrated for #659 & #696):
 * at production default (twilightReadability = 0) returns 1.0 unchanged. When active, lifts
 * dusk beams (exposure 1.2..2.0) by 1.45x, compensates smoothly when a bright twilight horizon
 * pulls exposure below 1.2 (up to 3.5x at pre-dawn exposure ~0.4), and tapers down to 1.15x at
 * deep #659 starlight night exposure (>= 5.0) to prevent clipping.
 *
 * `inCave` (0 in the open, near 1 deep in a cave, #1028): there the picture is still exposed for the day
 * outside, while the lamps are the only light. The rise against a low exposure counts once more, so at noon a
 * beam 30 m in is about 2.3 times as strong. In the open, and once the picture is exposed for the night, nothing changes.
 */
export function twilightBeamBoost(twilightReadability: number, exposure: number, inCave = 0): number {
  const t = twilightReadability > 0 ? Math.min(1, twilightReadability) : 0
  if (t <= 0) return 1
  const exp = Number.isFinite(exposure) ? exposure : 1
  const u = Math.min(1, Math.max(0, (exp - 2.0) / 3.0))
  const s = u * u * (3 - 2 * u)
  let target = exp < 1.2
    ? Math.min(3.5, 1.45 * Math.pow(1.2 / Math.max(0.35, exp), 0.72))
    : 1.45 - 0.30 * s
  if (inCave > 0 && exp < 1.2) target *= Math.pow(target / 1.45, Math.min(1, inCave))
  return 1 + (target - 1) * t
}

/**
 * How much stronger the lamps are on open ground at night, which the moonlight has made brighter (#1844). The light fades
 * with distance and towards its rim, so a stronger lamp also lights more of the road, further out and wider, without a
 * larger patch of ground to work out. In a cave or under water, away from the moonlight, the lamps are as they were.
 */
export const OPEN_NIGHT_LAMPS=1.7
export const openNightLampGain=(night:number,away:number):number=>1+(OPEN_NIGHT_LAMPS-1)*Math.min(1,Math.max(0,night))*(1-Math.min(1,Math.max(0,away)))

/** The beam's colour (the spot lights', effects/index.ts). */
const CONE_COLOUR=BEAM_COLOUR
import * as T from 'three/webgpu'
import { addCurvePivots, applyCurve, curveFactor, writeCurvePivot } from '../../world/curve'
import type {Game,System} from '../../core/Game'
import {qualityBudget,graphicsLevel} from '../../core/quality'
import type {Terrain} from '../../world/Terrain'
import type {LampCave} from '../../world/terrain/caves/lampCave'
import type {LampIce} from '../../world/terrain/lampIce'
import type {TileShiftEvent,Vehicle,VehicleObjectEvents} from '../Vehicle'
import {ParticleBatch} from './ParticleBatch'
import {OPEN_END,RibbonBatch,markAnchor,trailAnchor,trailWidthAt} from './RibbonBatch'
import {dustSprite,fireBodyValue,plasmaSprite,sparkSprite,tyreMarkAlpha} from './sprites'
import {contactFire,contactGasDrift,contactGasLife,contactGasLight,contactGasSize,contactSparks,flameBody,flameHeight,fleckLife,fleckSize,fleckThrow,fleckWind} from '../../fx/params'
import {contactWispSprite,wispCentre,wispQuad} from '../../fx/contactWisp'
import {DEFAULT_TREAD,DUSTS,SILT,TREADS,markChannel,markVariant,rutWidth,siltChance,treadStyleFor,wheelMark,type WheelMark} from './treads'
import {groundColour,markRatio,terrainDustColour,type RGB} from './groundTone'
import {deckBelow,dustSourceAt,type DustTerrain} from './dustSource'
import {SnowSpray,snowLoad,tyrePowderGain} from './snowSpray'
import {LOOK_GLACIAL} from '../../world/terrain/glacialFields'
import {terrainMarsRealism} from '../../../shared/previewParams'
import {marsRealismActive} from '../../world/terrain/marsRegolith'
import {clearDynamicSnowIndents,recordSnowIndent,setSnowIndentClock,shiftDynamicSnowIndents,SNOW_INDENT_KIND_PRINT,SNOW_INDENT_KIND_RUT,snowTrackRefillRate} from '../../world/terrain/snowIndents'
import {MARK_END_FADE,bootprintStrength,seabedSilt,tyreMarkFadeIn,tyreMarkLife,tyreMarkPressedSnow,tyreMarkShoulder,tyreMarkSnowRefill,tyreMarkSoftness,tyreMarkStrength,tyreMarkWallShade} from './markParams'
import {baseGround} from '../../world/terrain/surface'
import type {SurfaceKind} from '../../world/terrain/surface'
import {prevailingWindStrength,storminess,windDrift} from '../../world/weather'
import {warmGear} from '../../gear/warm'
import {MK2_FITTINGS} from '../jetgen/shipped'
import {hoverPadRange} from '../Hovercraft'
import {localBox} from '../../world/water/vehicleWaterFx'
import {defineParam} from '../../../shared/params'

let camModeParam:ReturnType<typeof params.get>
/** True while the local player looks out from the seat: the Ride camera, or the scope held from another (ChaseCamera.ts). */
function inRideCamera(camera?:T.Object3D):boolean{
  camModeParam??=params.get('camera.mode')
  return camera?.userData.firstPerson===true||normalizeCameraMode(Number(camModeParam?.value??0))===CAMERA_MODE.ride
}

/**
 * The local vehicle in ride view whenever fade is active (rideVisibility.ts sets userData.rideSolid):
 * HeadlampBatch physical bezels & lamp blobs hide the instant fade begins (< 0.995), while
 * SpotLights, headlight beams, and ground light pools remain active (#653).
 */
const rideFaded=(o:T.Object3D)=>typeof o.userData.rideSolid==='number'&&o.userData.rideSolid<.995

/**
 * Wingtip trails (the jet in flight, the buggy with its wings open). Each tip lays a ribbon:
 * a new quad every TRAIL_INTERVAL seconds, the newest one stretched to the tip every frame so
 * the head glides. A trail eases in when it starts and each newly laid stretch is born faint,
 * so nothing appears at full brightness. The jet's trail starts above TRAIL_START m/s and
 * stops below TRAIL_STOP: the gap keeps it from chattering at one speed.
 */
const TRAIL_START=22,TRAIL_STOP=18,TRAIL_INTERVAL=.04,TRAIL_WIDTH=.1,TRAIL_ALPHA=.22
/** Seconds over which a newly laid stretch of trail eases in from nothing. */
const TRAIL_TIP_FADE=.06
/**
 * How long a stretch of wingtip trail lasts, seconds (issue 650). 0.8 is the look as shipped; a
 * rolling jet with a longer life leaves a spiral off each tip instead of a short swoosh.
 */
export const trailLife=defineParam<number>({id:'fx.trailLife',label:'Wingtip trail length (s)',group:'Effects',scope:'client',default:.8,min:.2,max:4,step:.1})
/**
 * Quads the trail ring needs for a life of `life` seconds: 2,048 held 0.8 s of trail for every
 * vehicle in a crowded room (about 50), and a longer life needs proportionally more. A full ring
 * refuses a new quad at the wingtip (keepLive), which would detach a trail from its jet.
 */
export const trailQuads=(life:number)=>Math.ceil(2048*Math.max(.8,life)/.8)
/** The ring as shipped. It grows only when the trail life is raised past it (issue 650). */
const TRAIL_CAPACITY=trailQuads(.8)
export const trailFadeIn=defineParam<number>({id:'fx.trailFadeIn',label:'Wingtip trail fade in (s)',group:'Effects',scope:'client',default:.3,min:0,max:2,step:.05})

const greenPlasma=plasmaSprite(false),redPlasma=plasmaSprite(true)
/**
 * What a vehicle raises where it touches lava (issues 160 and 263). Three batches, each a share
 * of the level's particle budget with a floor so the safe level still shows them:
 *
 *  - Gas: a few wide, faint wisps lying on the lava round the hull, the surface gases' own look
 *    (fx/contactWisp.ts). They do not rise. Until issue 263 this was a ring of nearly solid
 *    flames flying up the bodywork, with the largest share of the budget.
 *  - Flecks: small bright drops of lava thrown up where the vehicle breaks the surface, falling
 *    back, drawn as short streaks along their flight and born into the wind. The main event,
 *    with the largest share: the owner asked for fewer flames and more of these.
 *  - Embers: slow, wandering upward on the heat.
 *
 * The three shares sum to the 0.25 of the budget they always had. Capacities by level (Minimal,
 * Low, Medium, High, Cinematic, Ultra): gas 32, 38, 38, 64, 96, 192; flecks 36, 144, 144, 240,
 * 360, 720; embers 24, 57, 57, 96, 144, 288. Motion numbers are literals in each batch's shader,
 * built once with the batch.
 */
const FIRE_SHARE=.04,EMBER_SHARE=.06,SPARK_SHARE=.15
const DUST_MOTION={drag:1.05,wander:.34} as const
const FLAME_MOTION={drag:1.2,fire:true} as const
const EMBER_MOTION={lift:.9,drag:.7,wander:.55,streak:.05,fire:true} as const
const SPARK_MOTION={lift:-6,drag:.5,streak:.06,aspect:1,fire:true} as const
/**
 * Fallback hull outline (metres) used only for minimal stand-in vehicles in tests that have
 * neither bounded colliders nor reported water wheels (#982). Real vehicles measure their own
 * solid colliders, water wheels, rest height, and `liquidAir` contract without any kind table.
 */
const DEFAULT_LAVA_BOX = { halfW: 1.15, halfL: 1.5, centerX: 0, centerF: 0, colliderBelow: 0 } as const
const DEFAULT_LAVA_BELLY = 1.1
const ZERO_COLLIDER_OFFSET = { x: 0, y: 0, z: 0 } as const

export interface LavaHullFootprint {
  readonly belly: number
  readonly halfW: number
  readonly halfL: number
  readonly centerX: number
  readonly centerF: number
}

interface LavaHullBox {
  readonly halfW: number
  readonly halfL: number
  readonly centerX: number
  readonly centerF: number
  readonly colliderBelow: number
}

type HullMeasurable = Pick<Vehicle, 'body'> & Partial<Pick<Vehicle, 'getWaterWheels' | 'restHeight' | 'liquidAir'>>

function measureHullBox(vehicle: HullMeasurable): LavaHullBox {
  const body = vehicle.body as {
    numColliders?(): number
    collider?(i: number): { shape: unknown; isSensor?(): boolean; translationWrtParent?(): { x: number; y: number; z: number } | null }
  } | undefined
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, z0 = Infinity, z1 = -Infinity
  const n = typeof body?.numColliders === 'function' ? body.numColliders() : 0
  for (let i = 0; i < n; i++) {
    const col = body!.collider!(i)
    if (col.isSensor?.()) continue
    const box = localBox(col)
    if (!box) continue
    const t = col.translationWrtParent?.() ?? ZERO_COLLIDER_OFFSET
    const cx = t.x + box.c.x, cy = t.y + box.c.y, cz = t.z + box.c.z
    x0 = Math.min(x0, cx - box.h.x); x1 = Math.max(x1, cx + box.h.x)
    y0 = Math.min(y0, cy - box.h.y)
    z0 = Math.min(z0, cz - box.h.z); z1 = Math.max(z1, cz + box.h.z)
  }
  const wheels = typeof vehicle.getWaterWheels === 'function' ? vehicle.getWaterWheels() : undefined
  if (wheels) {
    for (let i = 0; i < wheels.length; i++) {
      const wh = wheels[i]
      if (!(wh.radius > 0)) continue
      const hw = (wh.width > 0 ? wh.width : wh.radius) * 0.5
      x0 = Math.min(x0, wh.x - hw); x1 = Math.max(x1, wh.x + hw)
      y0 = Math.min(y0, wh.y - wh.radius)
      z0 = Math.min(z0, wh.z - wh.radius); z1 = Math.max(z1, wh.z + wh.radius)
    }
  }
  const halfW = (x1 - x0) * 0.5, halfL = (z1 - z0) * 0.5
  if (!(halfW > 0 && halfL > 0)) return DEFAULT_LAVA_BOX
  // Local -Z is forward (fireForward), so forward centre offset is -(z0 + z1) / 2.
  return {
    halfW,
    halfL,
    centerX: (x0 + x1) * 0.5,
    centerF: -(z0 + z1) * 0.5,
    colliderBelow: Number.isFinite(y0) ? Math.max(0, -y0) : 0,
  }
}

/**
 * Generic lava-contact hull footprint derived strictly from a vehicle's own solid colliders,
 * water wheels, rest height, and `liquidAir` contract (#498, #982).
 */
export function lavaHullFootprint(vehicle: HullMeasurable): LavaHullFootprint {
  const box = measureHullBox(vehicle)
  const restH = typeof vehicle.restHeight === 'function' ? vehicle.restHeight() : NaN
  const air = typeof vehicle.liquidAir === 'function' ? vehicle.liquidAir() : null
  const airReach = air === 'cushion' ? 0.4 : air === 'downwash' ? 0.25 : 0
  const baseReach = Number.isFinite(restH) && restH > 0
    ? Math.max(restH, box.colliderBelow)
    : box.colliderBelow > 0 ? box.colliderBelow : DEFAULT_LAVA_BELLY
  return { belly: baseReach + airReach, halfW: box.halfW, halfL: box.halfL, centerX: box.centerX, centerF: box.centerF }
}
const RAIL_SPARK=new T.Color(4,2.4,.8)
const FIRE_WHITE=new T.Color(1,1,1),SOOT=new T.Color(.05,.04,.04)
/** Shares of the wind velocity given to a new dust particle and to exhaust and energy trails. */
export const DUST_WIND=.6,EXHAUST_WIND=.3

/** `width`: tyre width as a multiple of the standard tyre's (the buggy's tyre size); absent means 1. */
export interface WheelEffectContact {readonly grounded:boolean;readonly point:T.Vector3;readonly normal:T.Vector3;readonly slip:number;readonly width?:number}
type EffectsVehicle=Vehicle & {getWheelEffects?():readonly WheelEffectContact[];hoverMode?:boolean;readonly handbraking?:boolean;setHeadlampLevel?(level:number):void}
const worlds=new WeakMap<Game,EffectWorld>()
const clamp=T.MathUtils.clamp
/** Integer hashing keeps cosmetic emission reproducible without touching simulation randomness. */
export function effectNoise(i:number){let n=Math.imul(i+1,0x45d9f3b);n=Math.imul(n^(n>>>16),0x45d9f3b);return ((n^(n>>>16))>>>0)/4294967296}
const wheelLaid:WheelMark={alpha:0,dim:1,keep:1,width:1,life:1,tread:0,seabed:0,tint:0,wet:false}
const dustColor=new T.Color(.48,.27,.12),markColor=new T.Color(),blendedMarkColor=new T.Color(),groundDust=new T.Color(),puffDust=new T.Color(),splashColor=new T.Color()
const packedPowder=new T.Color(1.28,1.42,1.64)
const dustRgb:RGB=[0,0,0]
/** The tank's two tracks: half the distance between them, metres, and their mark's width. */
const TANK_TRACK_X=1.05,TANK_MARK_WIDTH=.8
/**
 * A bootprint (#887), metres: from the landing point back to the heel and on to the toe, the
 * sole's width, and the run distance written at heel and toe so each end fades out softly
 * (the mark shader eases a mark in over MARK_END_FADE metres of run).
 */
const BOOT_HEEL=.16,BOOT_TOE=.2,BOOT_WIDTH=.2,BOOT_END_RUN=.55
/**
 * A boot presses its whole weight into one small patch: a print is laid at a style's sliding
 * strength, its strongest. The first frames (23 December 2026) showed nothing at all at 0.35 of
 * the way there with the ends faded to a twentieth: a 13 cm smudge under the ball of the foot.
 */
const BOOT_PRESS=1
/**
 * Ground soft enough to take a print (#887). A boot leaves one on these, and on any ground wet
 * from a shore; grass springs back and rock, road, ice and glass take nothing. A surface rule,
 * not an opacity: a print either reads or is not laid.
 */
const BOOT_SOFT:ReadonlySet<string>=new Set(['sand','snow','mud','dust','regolith','track'])
const bootHeel=new T.Vector3(),bootToe=new T.Vector3(),bootAlong=new T.Vector3()
const bootJoin={widthA:0}
/** Quads kept per wheel for fading a mark's live leading/trailing end: enough to exceed MARK_END_FADE cleanly. */
const RECENT=Math.ceil(MARK_END_FADE/.75)+2
/** Characteristic distance (m) over which width, alpha, colour, tread, and snow-rut tint ease across surface transitions (~90% by MARK_END_FADE). */
const SURFACE_BLEND_DIST=.55
/** The most wheels one vehicle lays marks from: a six-wheeled truck (issue 450). */
const MARK_WHEELS=6
const temp=new T.Vector3(),normal=new T.Vector3(),side=new T.Vector3(),velocity=new T.Vector3()
const fireAt=new T.Vector3(),fireOut=new T.Vector3(),fireForward=new T.Vector3(),fireRight=new T.Vector3(),fireTint=new T.Color()
// Scratch for the per frame path, so a frame with nine vehicles allocates nothing here. Each is
// written and read within one statement or one loop pass; nothing keeps a reference to them.
const coneOrigin=new T.Vector3(),coneAxis=new T.Vector3(),coneQuat=new T.Quaternion()
const wp=new T.Vector3(),markWp=new T.Vector3(),anchorPivot=new T.Vector3(),at=new T.Vector3(),tip=new T.Vector3(),rawVelocity=new T.Vector3(),toCamera=new T.Vector3(),inverse=new T.Quaternion(),trailColor=new T.Color()
const markJoin:{sideA?:T.Vector3;widthA:number;treadA:number;tintA:number}={sideA:undefined,widthA:0,treadA:0,tintA:0}
const DEFAULT_HIT_NORMAL=new T.Vector3(0,1,0)

class EffectWorld implements System {
  readonly vehicles=new Map<Vehicle,VehicleEffects>()
  readonly vehicleList:VehicleEffects[]=[]
  readonly vehicleKeys:Vehicle[]=[]
  private references=0
  private level=-1
  private serial=0
  /** One-way session latch: once real-time SpotLights enter the scene, never remove them during gameplay (#408). */
  headlightEverAttached=false
  private unwarm?:()=>void
  readonly marks:RibbonBatch
  trails:RibbonBatch
  /** A bigger trail ring is waiting behind the settings veil (issue 650). */
  private trailGrowQueued=false
  dust!:ParticleBatch
  sparks!:ParticleBatch
  redSparks!:ParticleBatch
  fire!:ParticleBatch
  embers!:ParticleBatch
  crustSparks!:ParticleBatch
  readonly lamps=new T.InstancedMesh(new T.SphereGeometry(.09,8,6),new T.MeshBasicMaterial({color:0xffffff}),512)
  clock=0
  /** Monotonic snow-track refill clock (#1473): advances >= clock in wind and storms. */
  snowClock=0
  /** Birth timestamp for a mark vertex with snow tint weight `tint` in [0, 1] (affine seam parity). */
  markBornAt(tint:number):number{
    const k=tint>0?(tint>1?1:tint):0
    return this.clock+(this.snowClock-this.clock)*k
  }
  readonly stats={vehicles:0,particles:0,marks:0,emitted:0,updateMs:0,peakUpdateMs:0,batches:9,pools:0}
  constructor(readonly game:Game){
    // Every sprite and the tyre mark are generated in the shader (sprites.ts); nothing is loaded.
    this.marks=new RibbonBatch(1024,tyreMarkAlpha,false,MARK_END_FADE);this.trails=new RibbonBatch(TRAIL_CAPACITY,undefined,true,1,{facing:true,keepLive:true});this.trails.fadeIn.value=TRAIL_TIP_FADE
    this.marks.mesh.visible=this.marks.beyond.visible=false
    this.lamps.frustumCulled=false;this.lamps.count=0
    this.lamps.name = 'vehicle-lamps'
    this.lamps.instanceMatrix.setUsage(T.StreamDrawUsage)
    addCurvePivots(this.lamps.geometry, 512)
    applyCurve(this.lamps.material, 'vehicle')
    this.lamps.setColorAt(0,new T.Color(0,0,0))
    this.lamps.instanceColor?.setUsage(T.StreamDrawUsage)
    // Written once per frame, like the cones and headlamps: every pass that draws the batch fired
    // this, and each rewrote every vehicle's lamps. The instances are in world space, so a second
    // camera in the same frame reads the same matrices.
    this.lamps.onBeforeRender=()=>{const frame=game.frames??0;if(frame===this.lampBatchFrame)return;this.lampBatchFrame=frame;this.lamps.material.color.setScalar(hotExposureDim(game.renderer.toneMappingExposure));const night=headlightLevel(game.scene),bright=headlightBrightness.value;let index=0;const list=this.vehicleList;for(let i=0;i<list.length;i++)index=list[i].writeLamps(this.lamps,index,night,bright);if(index===0&&!this.lampsActive)return;hideUnusedLamps(this.lamps,index);this.lampsActive=index>0;const n=Math.max(1,this.lamps.count);uploadChanged(this.lamps.instanceMatrix,n);if(this.lamps.instanceColor)uploadChanged(this.lamps.instanceColor,n)}
    game.scene.add(this.lamps,this.marks.mesh,this.trails.mesh);this.rebudget();game.scene.userData.vehicleEffects=this.stats
    // Headlight cones in mist (cones.ts): every vehicle's front lamps, lit by the haze round them.
    this.coneHaze=createConeHaze()
    this.cones=createConeBatch(this.coneHaze)
    // The part of each beam beyond the sea surface, drawn before the water so it is refracted and
    // tinted like the sea bed it lights (cones.ts ConeHalf). Same instances; written once per frame
    // and camera whichever half draws first.
    this.conesBeyond=createConeBatch(this.coneHaze,'far',this.cones)
    this.conesBeyond.onBeforeRender=(_r,_s,camera)=>this.writeConeBatch(camera)
    this.cones.onBeforeRender=(_r,_s,camera)=>this.writeConeBatch(camera)
    game.scene.add(this.cones,this.conesBeyond)
    game.scene.add(this.pools.mesh,this.pools.beyond)
    // Physical headlamps (headlampOptics.ts, #304): every vehicle's bezels and lenses in one draw,
    // their glare in another. Written as each camera draws them, like the cones.
    for(const mesh of this.headlamps.meshes){mesh.visible=false;mesh.onBeforeRender=(_r,_s,camera)=>this.writeHeadlamps(camera)}
    game.scene.add(...this.headlamps.meshes)
  }
  readonly headlamps=new HeadlampBatch()
  private lampFrame=-1
  private lampCamId=-1
  /** The frame the small lamp batch (`lamps`) was last written in. */
  private lampBatchFrame=-1
  /** Whether the batch may still hold lamps from a frame with the preview on. */
  private lampsWritten=false
  private writeHeadlamps(camera:T.Camera){
    const frame=this.game.frames??0
    if(this.lampFrame===frame && this.lampCamId===camera.id)return
    this.lampFrame=frame;this.lampCamId=camera.id
    const opticsOn=Number(headlampOptics.value)>0
    if(!opticsOn && !this.lampsWritten)return
    // Lit from dusk to dawn as the beams are, and under water at any hour.
    const night=headlightLevel(this.game.scene)
    const switched=headlightsEnabled.value||headlightCones.value>0
    this.headlamps.begin(camera)
    // With the preview off nothing is written, whoever draws the batch: the gear warm-up shows
    // hidden batches for its draws (gear/warm.ts exposeBatch), and on WebGL 2 that drew the
    // lamps with the preview off. Hiding the meshes only saves their draw calls.
    if(opticsOn){this.lampsWritten=true;const list=this.vehicleList;for(let i=0;i<list.length;i++)list[i].writeHeadlamps(this.headlamps,switched?night:0,switched)}
    else this.lampsWritten=false
    this.headlamps.end()
  }
  readonly cones:T.InstancedMesh
  readonly conesBeyond:T.InstancedMesh
  private coneFrame=-1
  private coneCamId=-1
  private lampsActive=true
  private conesActive=true
  private maxConeLevel=0
  private writeConeBatch(camera:T.Camera){
      const frame=this.game.frames??0
      if(this.coneFrame===frame && this.coneCamId===camera.id)return
      this.coneFrame=frame;this.coneCamId=camera.id
      // The beam's dusk-to-dawn ramp, as the real spot lights use it (VehicleEffects.update).
      const gain=headlightCones.value*headlightBrightness.value
      if(this.maxConeLevel*gain<=0){
        if(this.conesActive){
          hideUnusedCones(this.cones,0);this.conesActive=false
          const n=Math.max(1,this.cones.count)
          uploadChanged(this.cones.instanceMatrix,n)
          uploadChanged(this.cones.geometry.getAttribute('coneColour') as T.InstancedBufferAttribute,n)
        }
        return
      }
      const eye=this.coneEye.setFromMatrixPosition(camera.matrixWorld)
      const h=hazeNow(this.coneHazeState),c=this.coneHaze
      c.hazeD.value=h.density;c.hazeH.value=h.height;c.hazeInvH.value=1/Math.max(1e-4,h.height);c.sea.value=h.sea
      // The fog banks are looked up each frame: the Environment that owns them may start after this world.
      const banks=activeFogBanks()?.input as unknown as {map:{value:T.Texture},weights:{value:T.Vector2},invSize:{value:number}}|undefined
      if(banks){const maps=c.bankMaps;for(let i=0;i<maps.length;i++)maps[i].value=banks.map.value;c.bankWeights.value.copy(banks.weights.value);c.bankInvSize.value=banks.invSize.value}
      else c.bankWeights.value.set(0,0)
      const waterSplit=mayHaveWaterSplit()
      let index=0
      const list=this.vehicleList
      // Read here and not in update: PostChain sets a frame's share after update and before this draw, so the
      // cones and the volume split a beam by the same number, however far one slow frame moved it (#954).
      if(froxelBeamsCross())setConeHandoff(froxelBeamShare(),froxelBeamKeep())
      beginFroxelLamps(eye.x,eye.y,eye.z)
      for(let i=0;i<list.length;i++)index=list[i].writeCones(this.cones,index,list[i].coneLevel*gain,eye,waterSplit)
      hideUnusedCones(this.cones,index)
      if(index===0&&!this.conesActive)return
      this.conesActive=index>0
      const n=Math.max(1,this.cones.count)
      // Each only if it changed: most beams hold their colour and water state (fx/updateRanges.ts uploadChanged).
      uploadChanged(this.cones.instanceMatrix,n)
      uploadChanged(this.cones.geometry.getAttribute('coneColour') as T.InstancedBufferAttribute,n)
      const lampEye=this.cones.geometry.getAttribute('lampEye') as T.InstancedBufferAttribute | undefined
      if(lampEye)uploadChanged(lampEye,n)
      const lampWater=this.cones.geometry.getAttribute('lampWater') as T.InstancedBufferAttribute | undefined
      if(lampWater)uploadChanged(lampWater,n)
      const lampFloor=this.cones.geometry.getAttribute('lampFloor') as T.InstancedBufferAttribute | undefined
      if(lampFloor)uploadChanged(lampFloor,n)
  }
  /** The heights the beams written last frame span, for their far half (sideOfSurface.ts farHalfWanted). */
  private readonly coneExtent={read:(out:{min:number;max:number;empty:boolean})=>readInstancedHeights(this.cones,this.cones.count,out)}
  /** Both cone halves draw the same number of instances. */
  setConeCount(n:number){this.cones.count=this.conesBeyond.count=n}
  /** Other vehicles' headlights on the ground (pools.ts): one mesh, laid each frame in update. */
  readonly pools=new GroundPools()
  /** The ground, for laying the pools; set when a vehicle attaches. */
  terrain:Terrain|null=null
  private readonly poolSources:PoolSource[]=[]
  private readonly poolUpdateOptions:{cacheEpoch:number;coarse:boolean;waveAt?:(x:number,z:number)=>number}={cacheEpoch:0,coarse:false}
  private poolCacheEpoch=0
  private poolLastTerrain:Terrain|null=null
  private poolLastLook=-1
  private poolLastSea=Number.NaN
  private poolLastSeaKind=-1
  /** The ground the patches asked about before (poolGround.ts), and whether this frame may use it. */
  private poolStore:PoolGround|null=null
  private poolStored=false
  private poolLook=0
  private poolSampleX = Number.NaN
  private poolSampleZ = Number.NaN
  private poolSampleTop = 0
  private poolSampleBed = 0
  private poolSampleGround = 0
  private poolSampleLiquid = -Infinity
  private poolSampleKind:string|null|undefined = undefined
  private poolSampleFloe = -Infinity
  invalidatePools(){this.poolCacheEpoch++}
  private samplePoolHeights(x:number,z:number){
    if(x===this.poolSampleX&&z===this.poolSampleZ)return
    const t=this.terrain as Terrain & {liquidKindAt?(x:number,z:number):string|null;readonly iceSurfaceLevel?:number}
    const store=this.poolStored?this.poolStore:null
    store?.sample(x,z)
    const ground=store?store.ground:t.renderHeightAt?.(x,z)??t.heightAt(x,z)
    const kind=store?store.kind:t.liquidKindAt?t.liquidKindAt(x,z):undefined
    const liquid=store?store.liquid:kind===null?-Infinity:(t.liquidHeightAt?.(x,z)??-Infinity)
    let ice=-Infinity, floe=-Infinity
    if(!store&&(kind===null||kind===undefined)&&liquid===-Infinity){
      const iceLevel=t.iceSurfaceLevel
      if(iceLevel!==undefined){
        if(iceLevel>-Infinity&&ground<iceLevel)ice=iceLevel
      }else if(t.surfaceAt?.(x,z)==='ice'){
        ice=t.heightAt(x,z)
      }
    }
    // Over open water a slab of ice may float (#1019): the light falls on it, not on the bed below.
    if(!store&&liquid>ground&&kind==='water'){floe=t.floeTopAt?.(x,z)??-Infinity;ice=floe}
    const base=ice>ground?ice:ground
    this.poolSampleGround=ground
    this.poolSampleLiquid=liquid
    this.poolSampleKind=kind
    this.poolSampleFloe=floe
    this.poolSampleTop=liquid>base?liquid:base
    this.poolSampleBed=kind==='lava'&&liquid>ground ? liquid : base
    this.poolSampleX=x;this.poolSampleZ=z
  }
  /** The surface a pool lies on: the ground, or the water over it. */
  private readonly poolHeight=(x:number,z:number)=>{this.samplePoolHeights(x,z);return this.poolSampleTop}
  /** The bed below transparent water (opaque lava still stops the pool on top). */
  private readonly poolGround=(x:number,z:number)=>{this.samplePoolHeights(x,z);return this.poolSampleBed}
  private readonly poolWave=(x:number,z:number)=>this.terrain!.liquidHeightAt!(x,z)
  /** The cave a lamp shines in, whose floor lies under the hill the lookups above answer (#1227). */
  private readonly poolCave=(x:number,y:number,z:number,dirX:number,dirZ:number,reach:number)=>this.terrain?.lampCave?.(x,y,z,dirX,dirZ,reach)??null
  /** The edge of the sea's ice by a lamp: its light ends there, and never lies on the open water (#1233). */
  private readonly poolIce=(x:number,y:number,z:number,reach:number):LampIce|null=>this.terrain?.lampIce?.(x,y,z,reach)??null
  /** The colour a pool's light takes: the ground's own (groundTone.ts), or a dim grey on water. */
  private readonly poolTint=(x:number,z:number,out:{r:number;g:number;b:number},beneath=false,inCave=false,onIce=false,bankRock=0)=>{
    const t=this.terrain! as Terrain & {liquidKindAt?(x:number,z:number):string|null}
    const look=this.poolLook
    // A cave's floor is dry rock, whatever the hill over it is (#724, #1227).
    // Its light ends on the ice before it gets to a place past the edge, so it has the ice's colour.
    if(inCave||onIce){const c=groundColour(look,inCave?'rock':'ice');out.r=c[0];out.g=c[1];out.b=c[2];return}
    let wet=false, slab=false
    if(x===this.poolSampleX&&z===this.poolSampleZ){
      wet=!beneath&&this.poolSampleKind!==null&&this.poolSampleLiquid>this.poolSampleGround
      slab=wet&&(this.poolSampleKind==='water'?this.poolSampleFloe:(t.floeTopAt?.(x,z)??-Infinity))>-Infinity
    }else{
      wet=!beneath&&(!t.liquidKindAt||Boolean(t.liquidKindAt(x,z)))&&(t.liquidHeightAt?.(x,z)??-Infinity)>t.heightAt(x,z)
      slab=wet&&(t.floeTopAt?.(x,z)??-Infinity)>-Infinity
    }
    if(wet&&!slab){out.r=out.g=out.b=.12;return}
    const kind=slab?'ice':this.poolStored?this.poolStore!.surface(x,z):t.surfaceAt?.(x,z)??'dust'
    const c=groundColour(look,kind as SurfaceKind)
    out.r=c[0];out.g=c[1];out.b=c[2]
    // The meadow can still have grass grip where the cut exposes stone.
    if(bankRock>0&&kind==='grass'){
      const stone=groundColour(look,'rock')
      out.r+=(stone[0]-out.r)*bankRock;out.g+=(stone[1]-out.g)*bankRock;out.b+=(stone[2]-out.b)*bankRock
    }
  }
  private readonly coneHaze:ConeHaze
  private readonly coneHazeState={density:0,height:40,sea:0}
  private readonly coneEye=new T.Vector3()
  registerWarm(){
    // Keep sleeping ribbons registered. The covered draw exposes their live materials on both water halves.
    this.unwarm=warmGear(this.game,[],undefined,()=>[this.marks.mesh,this.trails.mesh,...this.lampMeshes()])
  }
  private hasLavaNow(): boolean {
    if (Number(params.get('terrain.dry')?.value ?? 0) > 0) return false
    const seaKind = Number(params.get('world.seaKind')?.value ?? 1)
    const kind = Number(params.get('terrain.kind')?.value ?? 1)
    return seaKind === 0 || kind === 0
  }
  // Idle particle parents hide themselves after a draw. Entry and quality preparation
  // must expose both halves even when the camera has no active water surface.
  // Skip lava-contact batches on non-lava worlds so 8 of 10 planets avoid compiling unused fire/spark pipelines.
  *precompileMeshes(): Iterable<T.Mesh> {
    const batches = this.hasLavaNow()
      ? [this.dust, this.sparks, this.redSparks, this.fire, this.embers, this.crustSparks]
      : [this.dust, this.sparks, this.redSparks]
    for (const batch of batches) {
      yield batch.mesh
      yield batch.beyond
    }
    // The ribbons hide while empty too (RibbonBatch.settle).
    for (const ribbon of [this.marks, this.trails]) {
      yield ribbon.mesh
      yield ribbon.beyond
    }
  }
  // A climb taken outside play (a menu open) also prepares the beams, the ground light and the lamps' glass. The
  // ground light is off up to High and on from Cinematic, and the beams are hidden from Cinematic up, where the fog
  // volume draws them, until a shed brings them back (#860). The climb back in play to a level just left prepares nothing.
  *precompileQualityMeshes(): Iterable<T.Mesh> {
    yield* this.precompileMeshes()
    yield* this.lampMeshes()
  }
  /** Everything that draws a vehicle's lights, both sides of the water. */
  private lampMeshes(): T.Mesh[] {
    return [this.cones, this.conesBeyond, this.pools.mesh, this.pools.beyond, ...this.headlamps.meshes]
  }
  /** Replace the trail ring with one of `quads` (issue 650). The trails in flight are dropped. */
  private growTrails(quads:number){
    if(quads<=this.trails.capacity)return
    const old=this.trails
    const next=new RibbonBatch(quads,undefined,true,1,{facing:true,keepLive:true})
    next.fadeIn.value=TRAIL_TIP_FADE;next.clock.value=old.clock.value
    this.game.scene.add(next.mesh)
    old.dispose()
    this.trails=next
  }
  retain(){this.references++}
  release(){if(--this.references===0){worlds.delete(this.game);this.game.remove(this)}}
  drawCoveredMinimal(draw: () => void) { ParticleBatch.drawCoveredMinimal(this.game.scene, draw) }
  /** A climbed or changed level behind cover: adopt particle budget and SpotLight attachment now, before preparation draws. */
  prepareClimb(){
    if(this.level!==graphicsLevel.value)this.rebudget()
    this.syncHeadlightsImmediate()
  }
  prepareWorldDraw(){
    // A graphics change prepares both halves of the ground light, whatever this frame needs.
    if(this.game.isApplyingQuality)this.syncHeadlightsImmediate()
    else this.pools.leaveIdleHalf(mayHaveWaterSplit())
  }
  private syncHeadlightsImmediate(){
    for(let i=0;i<this.vehicleList.length;i++)this.vehicleList[i].syncHeadlightAttachmentImmediate()
  }
  private rebudget(){
    this.level = graphicsLevel.value
    const octaves = this.level === 0 ? 1 : 2
    const budget = Math.floor(qualityBudget().particles * .25)
    const batch = (current: ParticleBatch | undefined, capacity: number, sprite: typeof dustSprite, additive: boolean, motion?: ConstructorParameters<typeof ParticleBatch>[4]) => {
      if (current) {
        current.resetCapacity(capacity, octaves)
        return current
      }
      const next = new ParticleBatch(capacity, sprite, additive, octaves, motion)
      this.game.scene.add(next.mesh)
      return next
    }
    const dustCap = Math.max(120, Math.floor(qualityBudget().particles * .35))
    this.dust = batch(this.dust, dustCap, dustSprite, false, DUST_MOTION)
    this.sparks = batch(this.sparks, Math.max(2, Math.floor(budget * .05)), greenPlasma, true)
    this.redSparks = batch(this.redSparks, Math.max(2, Math.floor(budget * .05)), redPlasma, true)
    const all = qualityBudget().particles
    this.fire = batch(this.fire, Math.max(32, Math.floor(all * FIRE_SHARE)), contactWispSprite, true, FLAME_MOTION)
    this.embers = batch(this.embers, Math.max(24, Math.floor(all * EMBER_SHARE)), sparkSprite, true, EMBER_MOTION)
    this.crustSparks = batch(this.crustSparks, Math.max(32, Math.floor(all * SPARK_SHARE)), sparkSprite, true, SPARK_MOTION)
    const hasLava = this.hasLavaNow()
    for (const lavaBatch of [this.fire, this.embers, this.crustSparks]) {
      lavaBatch.skipCoveredWarmup = !hasLava
      if (!hasLava) {
        lavaBatch.mesh.visible = false
        lavaBatch.beyond.visible = false
      }
    }
    // Gas and embers lean with the wind, and flecks are carried off by it (lava.fleckWind, set each frame).
    this.fire.windShare=EXHAUST_WIND;this.fire.drift=windDrift;this.embers.windShare=DUST_WIND;this.embers.drift=windDrift;this.crustSparks.drift=windDrift
    // Dust leans downwind with the weather; gear sparks are too brief to. Tyre marks are on
    // the ground and take none.
    this.dust.windShare=DUST_WIND;this.dust.drift=windDrift
    this.stats.particles=this.dust.capacity+this.sparks.capacity+this.redSparks.capacity+this.fire.capacity+this.embers.capacity+this.crustSparks.capacity
  }
  noise(){return effectNoise(this.serial++)}
  puff(p:T.Vector3,strength=1,color:T.Color=dustColor){
    const n=Math.round((Number(graphicsLevel.value)===0?2:5)*strength)
    temp.set(p.x,p.y+.24,p.z)
    for(let i=0;i<n;i++){
      const a=this.noise()*Math.PI*2
      const life=1.8+this.noise()*.7
      const birth=.42+this.noise()*.34
      const grow=(birth*1.7)/life
      velocity.set(Math.cos(a)*strength*1.8,.85+this.noise()*.85,Math.sin(a)*strength*1.8)
      this.dust.emit(temp,velocity,life,birth,grow,color)
    }
  }
  /** Carry everything already drawn across a world seam with the local player (see VehicleEffects.onTileShift). */
  shift(dx:number,dz:number,source?:VehicleEffects){
    if(!Number.isFinite(dx)||!Number.isFinite(dz)||(dx===0&&dz===0))return
    // End and detach non-local vehicles' live ribbon handles before shifting shared buffers so no
    // bot or remote player can overwrite or fade a quad after it shifted across the tile seam.
    const list=this.vehicleList
    for(let i=0;i<list.length;i++){
      const item=list[i]
      if(item!==source)item.reset()
    }
    this.dust.shift(dx,dz);this.sparks.shift(dx,dz);this.redSparks.shift(dx,dz);this.fire.shift(dx,dz);this.embers.shift(dx,dz);this.crustSparks.shift(dx,dz);this.marks.shift(dx,dz);this.trails.shift(dx,dz)
    shiftDynamicSnowIndents(dx,dz)
    this.invalidatePools()
  }
  postPhysics(){const list=this.vehicleList;for(let i=0;i<list.length;i++)list[i].captureLanding()}
  update(dt:number){
    const start=performance.now()
    const safeRawDt=Number.isFinite(dt)&&dt>0?dt:0
    const lightDt=safeRawDt;dt=Math.min(.1,safeRawDt);this.clock+=dt
    const snowRefillSetting=tyreMarkSnowRefill.value
    const refillOn=snowRefillSetting>0.5
    this.snowClock+=dt*snowTrackRefillRate(prevailingWindStrength(),storminess.value,snowRefillSetting)
    this.coneFrame=-1;this.lampFrame=-1;this.lampBatchFrame=-1
    if(this.level!==graphicsLevel.value)this.rebudget()
    const clock=this.clock;this.dust.clock.value=clock;this.sparks.clock.value=clock;this.redSparks.clock.value=clock;this.marks.clock.value=clock;this.marks.snowClock.value=this.snowClock;this.marks.snowRefill.value=refillOn?1:0;this.trails.clock.value=clock
    setSnowIndentClock(this.snowClock,refillOn)
    this.fire.clock.value=clock;this.embers.clock.value=clock;this.crustSparks.clock.value=clock;this.crustSparks.windShare=fleckWind.value;fireBodyValue.value=flameBody.value
    this.marks.strength.value=tyreMarkStrength.value;this.marks.softness.value=tyreMarkSoftness.value;this.marks.fadeIn.value=tyreMarkFadeIn.value;this.marks.shoulder.value=tyreMarkShoulder.value;this.marks.wallShade.value=tyreMarkWallShade.value
    // The trail ring in use grows with the trail's life, so the shipped 0.8 s draws what it always did (issue 650).
    // A life longer than the ring holds grows it, behind the settings veil so nothing is built
    // in view; the shipped 0.8 s keeps the shipped allocation (issue 650). Growth only: a ring
    // already grown keeps its size, and the span keeps its draw to what the current life needs.
    const trailNeed=trailQuads(trailLife.value)
    if(trailNeed>this.trails.capacity&&!this.trailGrowQueued){
      this.trailGrowQueued=true
      const grow=()=>{this.trailGrowQueued=false;this.growTrails(trailQuads(trailLife.value))}
      const prepare=this.game.quality?.preparePostChange
      if(prepare)prepare.call(this.game.quality,'Applying wingtip trail length',grow);else grow()
    }
    this.trails.setSpan(trailNeed)
    this.marks.expire();this.trails.expire()
    const drawDist = qualityBudget().drawDistance
    const drawDistSq = drawDist * drawDist
    const lvl = Number(graphicsLevel.value)
    const rateScale = lvl === 0 ? .25 : lvl === 1 ? .5 : 1
    const lavaRateScale = lvl === 0 ? .3 : lvl === 1 ? .55 : 1
    const nightRamp=headlightLevel(this.game.scene)
    const list=this.vehicleList
    this.maxConeLevel=0
    for(let i=0;i<list.length;i++){
      list[i].sampleLights(lightDt)
      list[i].update(dt, drawDistSq, rateScale, lavaRateScale, nightRamp)
      this.maxConeLevel=Math.max(this.maxConeLevel,list[i].coneLevel)
    }
    // Sample after wheel updates so the first new strip draws on the frame it is laid.
    const showMarks=this.marks.strength.value>0 && this.marks.used>0
    this.marks.mesh.visible=showMarks
    this.marks.beyond.visible=showMarks && hasWaterSplit()
    // Other vehicles' headlights on the ground, from dusk to dawn as the real spot lights.
    const sources=this.poolSources;sources.length=0
    const enabled=headlightsEnabled.value
    // Cones stay visible independently of the expensive terrain-lighting Headlights switch.
    const conesOn=this.maxConeLevel>0 && headlightCones.value>0 && headlightBrightness.value>0
    const poolGain=Number(groundPools.value)*headlightBrightness.value
    const twilightOn=lightTwilightReadability.value
    // Zero-SpotLight ground-pool fallback for the player wherever real-time SpotLights are off (the
    // light.headlights row in quality.ts), Minimal too, gated independently of mist cones (#549, #1560).
    const localPoolFallback=!enabled && twilightOn>0 && this.maxConeLevel>0 && headlightBrightness.value>0
    clearCaveHeadlight()
    const terrain=this.terrain
    if(this.maxConeLevel>0&&(poolGain>0||localPoolFallback))for(let i=0;i<list.length;i++){
      const item=list[i]
      if(item.isLocal){
        if(localPoolFallback&&item.coneLevel>0){
          const pool=item.poolSource(item.coneLevel*headlightBrightness.value*item.lampBoost(),true)
          if(pool){
            sources.push(pool)
            if(pool.strength>0.002&&pool.object.visible){
              const o=pool.object, pose=pool.pose
              const qx=o.quaternion.x, qy=o.quaternion.y, qz=o.quaternion.z, qw=o.quaternion.w
              const uyX=2*(qx*qy-qw*qz), uyY=1-2*(qx*qx+qz*qz), uyZ=2*(qy*qz+qw*qx)
              const uzX=2*(qx*qz+qw*qy), uzY=2*(qy*qz-qw*qx), uzZ=1-2*(qx*qx+qy*qy)
              const py=pose.y*pool.size, pz=pose.z*pool.size
              const lx=pool.origin?.x??o.position.x+uyX*py+uzX*pz
              const ly=pool.origin?.y??o.position.y+uyY*py+uzY*pz
              const lz=pool.origin?.z??o.position.z+uyZ*py+uzZ*pz
              let depth=-Infinity
              if(terrain){
                this.poolSampleX=Number.NaN
                const level=this.poolHeight(lx,lz)
                if(level>ly&&level>this.poolGround(lx,lz)+.01)depth=level-ly
              }
              const {spread,aim}=lampHere(pose,depth)
              lampAxis(pose,coneAxis,aim)
              const ax=uyX*coneAxis.y+uzX*coneAxis.z
              const ay=uyY*coneAxis.y+uzY*coneAxis.z
              const az=uyZ*coneAxis.y+uzZ*coneAxis.z
              setCaveHeadlight(lx,ly,lz,ax,ay,az,spread,pose.reach*aim,pool.strength,pose.x*pool.size,pool.near0,pool.near1)
            }
          }
        }
      }else if(poolGain>0){
        const level=item.fade.value??(enabled?nightRamp:0)
        if(level>0){const pool=item.poolSource(level*poolGain*openNightLampGain(skyAccessLight.night,0));if(pool)sources.push(pool)}
      }
    }
    if(terrain&&(sources.length>0||this.pools.drawn>0)){
      this.poolSampleX=Number.NaN
      const look=terrain.lookIndex?.()??0,sea=seaLevel(),seaKind=(worldSeaKind.value as number)*2+(waterSeaFrozen.value?1:0)
      if(terrain!==this.poolLastTerrain||look!==this.poolLastLook||sea!==this.poolLastSea||seaKind!==this.poolLastSeaKind){
        this.poolLastTerrain=terrain;this.poolLastLook=look;this.poolLastSea=sea;this.poolLastSeaKind=seaKind;this.poolCacheEpoch++
      }
      this.poolLook=look
      this.poolUpdateOptions.cacheEpoch=this.poolCacheEpoch
      this.poolUpdateOptions.coarse=lvl===0
      const eye=this.game.camera.position
      this.poolStored=sources.length>0&&(this.poolStore??=new PoolGround()).frame(terrain,this.poolCacheEpoch,terrain.renderCellSize??4,eye.x,eye.z)
      this.poolUpdateOptions.waveAt=this.poolStored?this.poolWave:undefined
      this.pools.update(sources,eye,this.poolHeight,this.poolTint,terrain.renderCellSize,-terrain.size*0.5,this.poolGround,this.poolCave,this.poolIce,this.poolUpdateOptions)
      this.poolStored=false
    }else{clearActivePoolLight()}
    const poolsOn=this.pools.drawn>0
    const froxelBeams=conesOn && isFroxelVolumeEnabled()
    // The froxel volume draws dry-air beams only (#508); a lamp under water keeps its cone (#732).
    let wetLamp=false
    if(froxelBeams){
      const gain=headlightCones.value*headlightBrightness.value
      const eye=this.game.camera.position
      beginFroxelLamps(eye.x,eye.y,eye.z)
      for(let i=0;i<list.length;i++)if(list[i].writeFroxelLamps(list[i].coneLevel*gain))wetLamp=true
    }
    // While the volume fades the cones draw the rest of each beam, so none goes dark or doubles (#954).
    const beamShare=froxelBeams?froxelBeamShare():0
    setConeHandoff(beamShare,froxelBeamKeep())
    // With post.froxelBeamKeep above 0 they also keep a part of every beam seen from the side (#860).
    const drawCones=conesOn && (beamShare<1 || wetLamp || froxelBeamKeep()>0)
    const waterSplit=(drawCones||poolsOn)?mayHaveWaterSplit():false
    this.cones.visible=drawCones
    // The far half of the beams draws only while a beam drawn last frame reaches past the sea from
    // the camera's side (each fragment picks its half by unbent world position, inside its cone).
    this.conesBeyond.visible=drawCones && waterSplit && farHalfWanted(this.coneExtent)
    this.pools.mesh.visible=poolsOn
    this.pools.beyond.visible=poolsOn && waterSplit
    this.stats.pools=this.pools.drawn
    const optics=Number(headlampOptics.value)>0
    // The preview just went off: empty the batch once, so nothing stale is left to be drawn.
    if(!optics&&this.lampsWritten){this.lampsWritten=false;this.headlamps.begin(this.game.camera);this.headlamps.end()}
    this.headlamps.housing.visible=optics
    // The glare draws only while a lamp glared in the last frame drawn: by day it is no draw at
    // all. The bezels' draw writes every lamp's glare, so it comes back a frame after one lights.
    this.headlamps.glare.visible=optics&&this.headlamps.drawn.glares>0
    this.stats.vehicles=this.vehicles.size;this.stats.marks=this.marks.used
    this.stats.emitted=this.dust.emitted+this.sparks.emitted+this.redSparks.emitted+this.fire.emitted+this.embers.emitted+this.crustSparks.emitted
    this.stats.updateMs=performance.now()-start;this.stats.peakUpdateMs=Math.max(this.stats.peakUpdateMs,this.stats.updateMs)
  }
  dispose(){clearDynamicSnowIndents();clearCaveHeadlight();this.unwarm?.();this.pools.dispose();this.headlamps.dispose();this.lamps.removeFromParent();this.lamps.dispose();this.lamps.geometry.dispose();this.lamps.material.dispose();this.cones.removeFromParent();this.conesBeyond.removeFromParent();this.cones.dispose();this.conesBeyond.dispose();this.cones.geometry.dispose();(this.cones.material as T.Material).dispose();(this.conesBeyond.material as T.Material).dispose();for(let i=0;i<this.vehicleList.length;i++)this.vehicleList[i].dispose();this.vehicles.clear();this.vehicleList.length=0;this.vehicleKeys.length=0;for(const b of [this.dust,this.sparks,this.redSparks,this.fire,this.embers,this.crustSparks,this.marks,this.trails])b.dispose();delete this.game.scene.userData.vehicleEffects}
}
function worldFor(game:Game){let w=worlds.get(game);if(!w){w=new EffectWorld(game);worlds.set(game,w);game.add(w, 'Vehicle effects');w.registerWarm()}return w}

/** World-space hull flow and the two front lamps sampled by the plankton batch. */
export interface PlanktonSource {
  hull:T.Vector3
  velocity:T.Vector4
  lamps:[T.Vector4,T.Vector4]
  axis:T.Vector4
}
export function samplePlanktonSources(game:Game, slots:readonly PlanktonSource[]) {
  const world=worlds.get(game), eye=game.camera.position
  const light=(headlightsEnabled.value||headlightCones.value>0)?headlightLevel(game.scene)*headlightBrightness.value:0
  let previousIdx=-1
  const keys=world?.vehicleKeys
  const list=world?.vehicleList
  for(let s=0;s<slots.length;s++){
    const slot=slots[s]
    slot.velocity.set(0,0,0,0)
    for(let l=0;l<slot.lamps.length;l++)slot.lamps[l].w=0
    if(!keys||!list)continue
    let nearestIdx=-1, distance=48*48
    for(let i=0;i<keys.length;i++){
      if(i===previousIdx)continue
      const d=keys[i].object.position.distanceToSquared(eye)
      if(d<distance){nearestIdx=i;distance=d}
    }
    if(nearestIdx<0)continue
    previousIdx=nearestIdx
    list[nearestIdx].samplePlankton(slot,light)
  }
}
/** Keep the existing road lights in the scene when ride view hides their vehicle.
 * Sample the final drawn pose and visibility after the vehicle and camera have updated. */
class HeadlightRig extends T.Group {
  private readonly beamDirection = new T.Vector3()
  beamIntensity=0
  constructor(private readonly anchor:T.Object3D,private readonly lens?:T.Object3D){
    super()
    this.matrixWorldAutoUpdate=false
  }
  override updateMatrixWorld(force?:boolean){
    this.anchor.updateWorldMatrix(true,false)
    this.matrixWorld.copy(this.anchor.matrixWorld)
    // Sample the final pose at draw time. Keep the heading steady through the rider's stride.
    if(this.lens)this.matrixWorld.setPosition(this.lens.getWorldPosition(this.beamDirection))
    let parent:T.Object3D|null=this.anchor
    while(parent && parent!==this.parent && parent.visible)parent=parent.parent
    const intensity=parent===this.parent ? this.beamIntensity : 0
    // Swaps move the same emitters to the next rig. Only their current owner writes them.
    // Keep both shared spots attached across swaps so the shader's light count stays stable.
    for(const child of this.children)if(child instanceof T.SpotLight)child.intensity=this.lens&&child!==this.children[0]?0:intensity
    super.updateMatrixWorld(force)
    const spot = this.children[0]
    if (spot instanceof T.SpotLight) {
      const d = this.beamDirection.subVectors(spot.target.position, spot.position).transformDirection(this.matrixWorld)
      fishLamp.set(d.x, d.y, d.z, Math.min(1, intensity / 100))
    }
  }
}

/**
 * True when a single-frame displacement exceeds what the vehicle could physically cover at its
 * current speed (for example a short Portal Gun transit or teleport), so tyre marks and trails
 * end cleanly instead of stretching across the gap (#37).
 */
export function isEffectDiscontinuity(distSq: number, speed: number, dt: number): boolean {
  const maxStep = Math.min(30, Math.max(6, speed * Math.max(dt, 0.05) * 2.5 + 3))
  return !Number.isFinite(distSq) || distSq > maxStep * maxStep
}

class VehicleEffects {
  private readonly root=new T.Group()
  private readonly headMaterial=new T.MeshBasicMaterial({color:new T.Color(2.447059,2.858824,3)})
  private readonly tailMaterial=new T.MeshBasicMaterial({color:new T.Color(2,0,0)})
  private readonly lampPoints:T.Object3D[]=[]
  private readonly lampMatrix=new T.Matrix4()
  private readonly spots:T.SpotLight[]=[]
  private readonly headlightRig?:HeadlightRig
  readonly fade:HeadlightFade
  readonly coneFade:HeadlightFade
  private readonly rey?: Rey & { readonly headlightAnchor?: T.Object3D }
  private reyLevel = 0
  coneLevel=0
  private readonly ownsSpots:boolean
  // Last tyre mark and wing tip positions, kept in place; the flags say which are live.
  // Sized for MARK_WHEELS: a buggy uses four, a six-wheeled truck all six, a tank two.
  private readonly previousMarks=Array.from({length:MARK_WHEELS},()=>new T.Vector3())
  private readonly hasMark=Array.from({length:MARK_WHEELS},()=>false)
  // Per wheel: metres since its mark began, the alpha, tint and clock time where it last left
  // off, how much it is sliding (smoothed, so a mark strengthens gradually), its live head quad
  // (stretched from the last committed point to the tyre every frame) and its last few quads,
  // so the mark's end can be faded where the wheel lifts or stops.
  private readonly runLength=Array.from({length:MARK_WHEELS},()=>0)
  private readonly lastAlpha=Array.from({length:MARK_WHEELS},()=>0)
  private readonly lastBorn=Array.from({length:MARK_WHEELS},()=>0)
  private readonly head=Array.from({length:MARK_WHEELS},()=>-1)
  private readonly snowIndentHead=Array.from({length:MARK_WHEELS},()=>-1)
  private readonly lastTint=Array.from({length:MARK_WHEELS},()=>new T.Color())
  private readonly lastSide=Array.from({length:MARK_WHEELS},()=>new T.Vector3())
  private readonly hasLastSide=Array.from({length:MARK_WHEELS},()=>false)
  private readonly lastWidth=Array.from({length:MARK_WHEELS},()=>0)
  private readonly lastTread=Array.from({length:MARK_WHEELS},()=>0)
  private readonly lastTintMode=Array.from({length:MARK_WHEELS},()=>0)
  private readonly slide=Array.from({length:MARK_WHEELS},()=>0)
  private readonly recentId=new Float64Array(MARK_WHEELS*RECENT)
  private readonly recentStart=new Float32Array(MARK_WHEELS*RECENT*2)
  private readonly recentCount=Array.from({length:MARK_WHEELS},()=>0)
  /** Per wingtip: the last laid trail point, when and how bright, and the quad stretching from it. */
  private readonly previousTips=[new T.Vector3(),new T.Vector3()]
  private readonly hasTip=[false,false]
  private readonly tipBorn=[0,0]
  private readonly tipAlpha=[0,0]
  private readonly tipQuad=[-1,-1]
  private trailing=false
  /** 0..1: how far a trail that just started has eased in (fx.trailFadeIn). */
  private trailStrength=0
  private readonly lastPosition=new T.Vector3()
  private readonly localVelocity=new T.Vector3()
  private readonly color=new T.Color()
  private lastAccent=''
  private readonly q=new T.Quaternion()
  private dustTimer=0
  /** Fractions of a flame, an ember, a spark and a smoke puff owed since the last one was born. */
  private fireDue=0
  private emberDue=0
  private sparkDue=0
  private railSparkDue=0
  private sootDue=0
  /** Whether the vehicle was touching lava last frame: the first touch throws a burst. */
  private inLava=false
  private trailTimer=0
  private pendingLanding=0
  private inLiquid=false
  private wasGrounded=false
  /** Boots this vehicle had put down when last looked at; -1 until the first look (#887). */
  private steps=-1
  private lastVertical=0
  private lastTeleportSeq=0
  private throttle=0
  private readonly unlisten?:()=>void
  private readonly onTileShift:(e:TileShiftEvent)=>void
  private readonly buggy:boolean
  /** Reports per-wheel contacts (Vehicle.getWheelEffects), and how many wheels' worth of marks it lays. */
  private readonly wheeled:boolean
  private readonly wheelSlots:number
  private readonly snow:SnowSpray[]
  private hullBoxCache:LavaHullBox|null=null
  private hullBoxColliders=-1
  private hullBoxWheelKey=-1
  private hullBox():LavaHullBox{
    const v=this.vehicle
    const body=v.body as {numColliders?():number}|undefined
    const n=typeof body?.numColliders==='function'?body.numColliders():0
    const wheels=typeof v.getWaterWheels==='function'?v.getWaterWheels():undefined
    let wheelKey=0
    if(wheels&&wheels.length>0){
      const w0=wheels[0],wN=wheels[wheels.length-1]
      wheelKey=wheels.length*100000
        +Math.round((w0.radius+w0.width+Math.abs(w0.x)+Math.abs(w0.z))*100)*100
        +Math.round((wN.radius+Math.abs(wN.z))*100)
    }
    if(this.hullBoxCache&&n===this.hullBoxColliders&&wheelKey===this.hullBoxWheelKey)return this.hullBoxCache
    this.hullBoxColliders=n
    this.hullBoxWheelKey=wheelKey
    return (this.hullBoxCache=measureHullBox(v))
  }
  constructor(private readonly world:EffectWorld,private readonly terrain:Terrain,private readonly vehicle:EffectsVehicle,private readonly local:boolean,sharedSpots?:T.SpotLight[]){
    this.ownsSpots=!sharedSpots
    this.buggy=vehicle.kind.startsWith('buggy')
    // Any vehicle that reports its wheels' contacts gets the wheel dust, marks, water and lava
    // effects, for as many wheels as it has (issue 450), not only a kind named buggy.
    this.wheelSlots=Math.min(MARK_WHEELS,(vehicle as EffectsVehicle).getWheelEffects?.().length??0)
    this.wheeled=this.wheelSlots>0
    this.snow=Array.from({length:Math.max(2,this.wheelSlots)},()=>new SnowSpray())
    if(vehicle.kind==='rey' && 'flashlightClearance' in vehicle)this.rey=vehicle as Rey
    this.fade=new HeadlightFade(()=>world.game.frames??-1,()=>headlightsEnabled.value?this.headlightDarkness():0)
    this.coneFade=new HeadlightFade(()=>world.game.frames??-1,()=>this.rey?this.reyLevel:
      (headlightsEnabled.value||headlightCones.value>0||lightTwilightReadability.value>0)?this.headlightDarkness():0)
    vehicle.object.userData.headlightFade=this.coneFade
    this.root.name='Vehicle effects';vehicle.object.add(this.root);this.lastPosition.copy(vehicle.object.position);this.lastTeleportSeq=vehicle.teleportSeq??0
    // Hovercraft points are for the generated Lowwing body (hovergen h4-low), from its lead: lamps
    // on the nose bar at (+/-.6,.215,-2.03) and the stern bars at (+/-.6,.35,1.7).
    const jet=vehicle.kind==='jet',hover=vehicle.kind==='hovercraft'
    // The jet's points are at its design size; it is drawn at jet.length (jetgen/size.ts).
    const s=this.size=jet?(vehicle as {size?:number}).size??1:1
    // Every view of the headlights reads this one pose (lamps.ts): the lamp glows, the real spot
    // lights, the beam in mist and the ground pool.
    const pose=lampPoseFor(vehicle.kind, vehicle.config)
    const width=pose.x*s,front=-pose.z*s,lampY=pose.y*s
    this.pool={object:vehicle.object,origin:vehicle.headlightAnchor?new T.Vector3():undefined,pose,size:s,strength:0,near0:0,near1:0,farRatio:1,graze:0,local:false,skipCaveFloor:false}
    this.lampAt.set(pose.x,pose.y,pose.z)
    this.mounts=headlampMounts(vehicle.kind,pose,s)
    if(!vehicle.headlightAnchor)for(const sign of [-1,1]){
      const head=new T.Object3D();head.position.set(sign*width,lampY,-front);this.root.add(head);this.lampPoints.push(head)
      const tail=new T.Object3D();tail.scale.set(1.7,.6,.5);tail.position.set(sign*width,(hover?.35:.12)*s,(jet?2.7:1.7)*s);this.root.add(tail);this.lampPoints.push(tail)
    }
    if(local){
      this.headlightRig=new HeadlightRig(this.root,vehicle.headlightAnchor)
      // Attach real-time SpotLights to the scene only once light.headlights has been enabled
      // in this session so lower quality levels never compile 2x SpotLight code at cold entry.
      // Once attached in a session, keep the rig attached across vehicle swaps and Auto drops (#408).
      if(headlightsEnabled.value || world.headlightEverAttached){
        world.headlightEverAttached=true
        world.game.scene.add(this.headlightRig)
      }
      // Syn3h prefab range50, cone60 degrees. Unity intensity is not candela.
      // Aim farther down the road and use candela suitable for inverse-square falloff.
      // Each buggy lamp casts its own beam. Split the old total intensity between them
      // so the overlap on the road does not double the exposure. The Jet's pair
      // originates at the two wing windows. Unfitted vehicles keep the central beam.
      for(const [i,x] of ((sharedSpots||this.buggy||jet)?[-width,width]:[0]).entries()){
        const spot=sharedSpots?.[i]??new HeadlightSpot(new T.Color(1,.9965517,.875),0,50,Math.PI/6,.45,2)
        spot.intensity=0
        spot.name=this.buggy?(x<0?'Left headlight':'Right headlight'):'Headlight'
        poseSpot(spot,pose,x,vehicle.headlightAnchor?0:s);spot.castShadow=false
        this.spots.push(spot);this.spotX.push(x);this.headlightRig.add(spot,spot.target)
      }
    }
    this.unlisten=terrain.onRegenerate?.(()=>{
      world.invalidatePools()
      if(terrain.regeneratedByReshape?.()){
        // A brush stroke (#1508): marks go only from the ground it moved, and a trail hangs in the air.
        const moved=(x:number,z:number)=>terrain.groundMovedNear?.(x,z,1)??true,at=vehicle.object.position
        if(moved(at.x,at.z))this.reset()
        world.marks.drop(moved);clearDynamicSnowIndents(moved)
        return
      }
      this.reset();world.marks.clear();world.trails.clear();clearDynamicSnowIndents()
    })
    // A world seam. The terrain moves the local player a whole tile and redraws the world around
    // it, so everything already drawn moves the same way, and so does this vehicle's history, so
    // its marks and trails carry on unbroken. Any other vehicle shifted here is being re-imaged
    // near the player: what it left behind stays put and its history resets, as it would after
    // any long move. Nothing runs on frames without a shift.
    this.onTileShift=({dx,dz})=>{
      if(!Number.isFinite(dx)||!Number.isFinite(dz))return
      if(local){
        world.shift(dx,dz,this)
        for(const q of this.previousMarks){q.x+=dx;q.z+=dz}
        for(const stream of this.snow){stream.previous.x+=dx;stream.previous.z+=dz}
        for(const q of this.previousTips){q.x+=dx;q.z+=dz}
        this.lastPosition.x+=dx;this.lastPosition.z+=dz
      }else{this.reset();this.lastPosition.copy(vehicle.object.position)}
    }
    this.events.addEventListener('tileshift',this.onTileShift)
  }
  /** Sample once for both the real lamp and the low quality ground pool. */
  sampleLights(dt:number){
    if(this.rey)this.reyLevel=this.flashlightTarget()
    this.fade.sample(dt)
    this.coneFade.sample(dt)
    if(this.rey){
      // If both fade durations are zero, keep the cutoff instead of falling back to scene night.
      this.fade.value??=headlightsEnabled.value?this.reyLevel:0
      this.coneFade.value??=this.reyLevel
      this.rey.rig.setFlashlight(headlightBrightness.value>0?this.coneFade.value:0)
    }
  }
  private flashlightTarget():number {
    const rey=this.rey
    if(!rey||rey.zorbed||rey.object.userData.transferring===true)return 0
    if(!headlightsEnabled.value&&lightTwilightReadability.value<=0)return 0
    const scene=this.world.game.scene
    const pose=lampPoseFor(rey.kind)
    const origin=rey.headlightAnchor?.getWorldPosition(coneOrigin) ??
      coneOrigin.set(0,pose.y,pose.z).applyQuaternion(rey.object.quaternion).add(rey.object.position)
    const {x,y,z}=origin
    let dark=scene.userData.outdoorHeadlightLevel??headlightLevel(scene)
    if(dark<1){
      const inside=this.terrain.isInsideEnclosureAt?.(x,y,z)??this.terrain.isInsideCavernAt?.(x,y,z)
      dark=inside?1:Math.max(dark,caveToHeadlights(skyAccessHere(x,y,z)),underwaterAmount(this.lampWaterDepth(x,y,z)))
    }
    return dark>0?dark*rey.flashlightClearance(origin):0
  }
  /** Snap SpotLight attachment and fade behind a covered quality veil so lights attach before pipeline discovery. */
  syncHeadlightAttachmentImmediate(){
    if(this.rey)this.reyLevel=this.flashlightTarget()
    const on = headlightsEnabled.value
    const level = on ? this.headlightDarkness() : 0
    this.fade.snap(level)
    if(!this.headlightRig)return
    const scene = this.world.game.scene
    const isAttached = this.headlightRig.parent === scene
    if(on && !isAttached){
      this.world.headlightEverAttached = true
      scene.add(this.headlightRig)
    }else if(!on && isAttached){
      for(const spot of this.spots){ spot.intensity = 0; spot.castShadow = false }
      this.headlightRig.beamIntensity = 0
    }
  }
  /** Darkness at the lamps, not at the spectator's camera. */
  private headlightDarkness():number {
    if(this.rey)return this.reyLevel
    if(this.vehicle.zorbed)return 0
    const night=headlightLevel(this.world.game.scene)
    if(night>=1)return 1
    const pose=lampPoseFor(this.vehicle.kind, this.vehicle.config)
    this.lampCentre(pose,coneOrigin)
    const {x,y,z}=coneOrigin
    if(this.terrain.isInsideEnclosureAt?this.terrain.isInsideEnclosureAt(x,y,z):this.terrain.isInsideCavernAt?.(x,y,z))return 1
    return Math.max(night,underwaterAmount(this.lampWaterDepth(x,y,z)))
  }
  private get events(){return this.vehicle.object as T.Object3D<VehicleObjectEvents>}
  /** This vehicle's headlight cones (cones.ts) at `night` (the beam ramp times the cone setting). */
  /** This vehicle's lamps and their strength on the ground (pools.ts), reused each frame. */
  private readonly pool:{object:T.Object3D;origin?:T.Vector3;pose:LampPose;size:number;strength:number;near0:number;near1:number;farRatio:number;graze:number;local:boolean;skipCaveFloor:boolean}
  /** Each real spot's lamp x in the vehicle's frame, for re-posing it when the pose is retuned. */
  private readonly spotX:number[]=[]
  private readonly coneLengths=[0,0]
  /** Transparent water lets headlight cones continue through to the seabed; opaque lava stops them unless the vehicle explores sub-lava (Omega, #477). */
  private readonly coneSurface=(x:number,z:number)=>{
    const t=this.terrain as Terrain & {liquidKindAt?(x:number,z:number):string|null}
    const ground=t.heightAt(x,z)
    if((this.vehicle as {subLavaCamera?:boolean}).subLavaCamera)return ground
    if(!t.liquidKindAt||t.liquidKindAt(x,z)!=='lava')return ground
    const liquid=t.liquidHeightAt?.(x,z)??-Infinity
    return liquid>ground?liquid:ground
  }
  /** What a beam from the air stops at: the ground, or any liquid lying over it. */
  private readonly coneTop=(x:number,z:number)=>{
    const t=this.terrain as Terrain & {liquidKindAt?(x:number,z:number):string|null}
    const ground=t.heightAt(x,z)
    if(t.liquidKindAt&&!t.liquidKindAt(x,z))return ground
    const liquid=t.liquidHeightAt?.(x,z)??-Infinity
    return liquid>ground?liquid:ground
  }
  /** The cave the beam being measured shines in, and what stops it there: the cave's floor under its hill (#1227). */
  private coneCave:LampCave|null=null
  private readonly coneInCave=(x:number,z:number)=>this.coneCave!.beamGround(x,z,this.coneTop(x,z))
  /** Whether the sea's water (not a lake's, not lava) lies over the ground at (x, z). */
  private seaAt(x:number,z:number):boolean{
    const t=this.terrain as Terrain & {liquidKindAt?(x:number,z:number):string|null}
    if(t.liquidKindAt&&t.liquidKindAt(x,z)!=='water')return false
    const liquid=t.liquidHeightAt?.(x,z)??-Infinity
    if(!(liquid>t.heightAt(x,z)))return false
    const sea=seaLevel()
    return (t.liquidLevelAt?.(x,z)??sea)<=sea+.05
  }
  /** Per front lamp, for the cones' waterline clip (cones.ts lampWater): its wetness, and 1 where its beam meets the sea. */
  private readonly coneWater=[0,0,0,0]
  private readonly coneDepths=[-Infinity,-Infinity]
  private lastSpotLanding=NaN
  private lastSpotReach=NaN
  private lastSpotSpread=NaN
  private lastRangeSetting=NaN
  private lampWaterDepth(x:number,y:number,z:number):number {
    const terrain=this.terrain
    if(!terrain.liquidKindAt)return lampDepth(y)
    const kind=terrain.liquidKindAt(x,z)
    if(kind==='water'||(kind==='lava'&&(this.vehicle as {subLavaCamera?:boolean}).subLavaCamera)){
      return (terrain.liquidHeightAt?.(x,z)??-Infinity)-y
    }
    return -Infinity
  }
  samplePlankton(slot:PlanktonSource,light:number){
    slot.hull.copy(this.vehicle.object.position)
    const v=this.vehicle.body.linvel()
    const speed=Math.hypot(v.x,v.y,v.z), inv=1/Math.max(speed,.001)
    const hull=slot.hull
    const wetHull=this.terrain.liquidKindAt?.(hull.x,hull.z)==='water' && hull.y<(this.terrain.liquidHeightAt?.(hull.x,hull.z)??-Infinity)
    slot.velocity.set(v.x*inv,v.y*inv,v.z*inv,wetHull?T.MathUtils.smoothstep(speed,.1,5):0)
    const lampsOn=headlightsEnabled.value||headlightCones.value>0
    light=!lampsOn?0:(this.coneFade.value===undefined?light:this.coneFade.value*headlightBrightness.value)
    if(!light||this.vehicle.zorbed||!hasCone(this.vehicle.kind))return
    const pose=this.placed(lampPoseFor(this.vehicle.kind, this.vehicle.config))
    this.root.getWorldQuaternion(coneQuat)
    const lamp=Math.min(1,light*(this.buggy?headlightScale().beam:1))
    for(let i=0;i<2&&2*i<this.lampPoints.length;i++){
      this.lampPoints[2*i].getWorldPosition(coneOrigin)
      const {x,y,z}=coneOrigin
      if(this.terrain.liquidKindAt?.(x,z)!=='water')continue
      const depth=(this.terrain.liquidHeightAt?.(x,z)??-Infinity)-y
      if(!(depth>0))continue
      const {spread,gain,aim}=lampHere(pose,depth)
      lampAxis(pose,coneAxis,aim).applyQuaternion(coneQuat)
      slot.lamps[i].set(x,y,z,Math.min(1,lamp*gain))
      slot.axis.set(coneAxis.x,coneAxis.y,coneAxis.z,Math.cos(spread))
    }
  }
  get isLocal():boolean{return this.local}
  /**
   * Sample the moving lens for daylight, submergence and ground pools.
   */
  private lampCentre(pose:LampPose,out:T.Vector3){
    if(this.vehicle.headlightAnchor)return this.vehicle.headlightAnchor.getWorldPosition(out)
    const o=this.vehicle.object
    return out.set(0,pose.y*this.size,pose.z*this.size).applyQuaternion(o.quaternion).add(o.position)
  }
  private lampSubmergence(pose:LampPose):number {
    this.lampCentre(pose,coneOrigin)
    return lampWetness(this.lampWaterDepth(coneOrigin.x,coneOrigin.y,coneOrigin.z))
  }
  /** How deep in a cave this vehicle's lit lamps are: 0 in the open, near 1 far in. Asked once a frame (update). */
  private inCave=0
  private readonly posedInCave={...lampPoseFor('buggy')}
  /** The lamp with this vehicle's place in a cave: what every view of its light starts from. */
  private placed(pose:LampPose):LampPose{return lampInCave(pose,this.inCave,this.posedInCave)}
  /** The player's lamps against the picture's exposure and in a cave: one answer for the real spots, the ground patch and cave rock. */
  lampBoost():number {
    return twilightBeamBoost(lightTwilightReadability.value,this.world.game.renderer.toneMappingExposure,this.inCave)*openNightLampGain(skyAccessLight.night,Math.max(this.inCave,this.lampSubmergence(lampPoseFor(this.vehicle.kind))))
  }
  poolSource(night:number,allowLocal=false):PoolSource|null{
    if((this.local&&!allowLocal)||this.vehicle.zorbed||this.vehicle.object.userData.transferring===true)return null
    // Your own pool from the Ride camera takes the driver's lamp look (#858, #912); everyone else's is as built.
    const basePose=lampPoseFor(this.vehicle.kind, this.vehicle.config)
    const isRide=this.local&&inRideCamera(this.world.game.camera)
    const ride=rideLampView(isRide,undefined,isRide?this.lampSubmergence(basePose):0)
    this.pool.strength=night*(this.buggy?headlightScale().beam:1)*beamFactorFor(this.vehicle.kind)*ride.gain
    this.pool.pose=this.placed(rideLampPose(basePose,ride))
    if(this.pool.origin)this.lampCentre(basePose,this.pool.origin)
    this.pool.near0=ride.near0;this.pool.near1=ride.near1
    this.pool.farRatio=ride.farRatio;this.pool.graze=ride.graze
    const isLocalPool=this.local&&allowLocal
    this.pool.local=isLocalPool
    this.pool.skipCaveFloor=isLocalPool
    return this.pool
  }
  writeCones(batch:T.InstancedMesh,index:number,night:number,camera:T.Vector3,waterSplit=true):number {
    // Each kind's beam has its own shape (lamps.ts). Every buggy, hovercraft, jet and tank draws
    // cones for the player, bots and remote vehicles. Same batch and material: nothing is built
    // when one appears.
    if(night<=0||!hasCone(this.vehicle.kind)||this.vehicle.zorbed)return index
    // The beam follows its lamp (the buggy's headlight setting; others' lamps are 1) times the
    // kind's beam-only factor (cones.ts beamFactorFor). The lamps themselves are untouched.
    const brightness=night*(this.buggy?headlightScale().beam:1)*beamFactorFor(this.vehicle.kind)
    const pose=this.placed(lampPoseFor(this.vehicle.kind, this.vehicle.config))
    // A hidden vehicle (culled behind the camera or over the horizon, or concealed) or a dark
    // beam draws no cone: writeVehicleCones blanks its slots and reads none of the lengths, water
    // or depths, so the ground march (up to 34 height and liquid samples per lamp) is skipped.
    if(!this.vehicle.object.visible||brightness<=0)return writeVehicleCones(batch,index,this.vehicle.object,this.lampPoints,CONE_COLOUR,brightness,this.lampMatrix,camera,pose,this.coneLengths,this.coneWater,this.coneDepths)
    this.root.updateWorldMatrix(true,true)
    // Each front lamp's cone runs along the pose's axis to where it meets the ground, or to the
    // reach (where it has faded out) when it misses: a jet high up points at nothing it lights.
    this.root.getWorldQuaternion(coneQuat)
    const lampFloor=batch.geometry.getAttribute('lampFloor') as T.InstancedBufferAttribute | undefined
    for(let i=0,k=0;i<this.lampPoints.length;i+=2,k++){
      this.lampPoints[i].getWorldPosition(coneOrigin)
      // A beam from the air ends at the water; from under it, at the bed (#277). The end eases
      // from one to the other over the lamp's first half metre of depth (lamps.ts lampWetness).
      const depth=this.lampWaterDepth(coneOrigin.x,coneOrigin.y,coneOrigin.z)
      this.coneDepths[k]=depth
      const wet=lampWetness(depth), {aim,reach}=lampHere(pose,depth)
      const march=aim>1?reach:pose.reach
      lampAxis(pose,coneAxis,aim).applyQuaternion(coneQuat).normalize()
      const cave=this.coneCave=this.terrain.lampCave?.(coneOrigin.x,coneOrigin.y,coneOrigin.z,coneAxis.x,coneAxis.z,march)??null
      const top=wet<1?groundHit(coneOrigin,coneAxis,march,cave?this.coneInCave:this.coneTop)??reach:0
      const bed=wet>0?groundHit(coneOrigin,coneAxis,march,this.coneSurface)??reach:0
      this.coneLengths[k]=top+(bed-top)*wet
      // The shader clips against the sea's surface, so only a beam over the sea is clipped: the
      // sea lies under its lamp, its end or the middle of its run (a level beam from a bobbing
      // craft misses the water, and the lower half of its shell still dips into it). An inland
      // high beam uses the level at its own lamp. Dry ground below sea level stays dry.
      const run=this.coneLengths[k]
      if(lampFloor && index+k<lampFloor.count){
        const x=coneOrigin.x,z=coneOrigin.z
        lampFloor.setXY(index+k,cave?.floorAt(x,z)??NO_CONE_FLOOR,
          cave?.floorAt(x+coneAxis.x*run,z+coneAxis.z*run)??NO_CONE_FLOOR)
      }
      let sea=false
      if(waterSplit){
        for(let s=0;s<=2&&!sea;s++){const d=run*(s*0.5);sea=this.seaAt(coneOrigin.x+coneAxis.x*d,coneOrigin.z+coneAxis.z*d)}
      }
      this.coneWater[k*2]=wet;this.coneWater[k*2+1]=sea?1:0
    }
    return writeVehicleCones(batch,index,this.vehicle.object,this.lampPoints,CONE_COLOUR,brightness,this.lampMatrix,camera,pose,this.coneLengths,this.coneWater,this.coneDepths,this.world.game.renderer.toneMappingExposure)
  }
  /** Write this vehicle's dry-air lamps into the froxel volume; true if any of its lamps is under water (its cone must draw). */
  writeFroxelLamps(night:number):boolean{
    if(night<=0||!hasCone(this.vehicle.kind)||this.vehicle.zorbed||!this.vehicle.object.visible)return false
    const brightness=night*(this.buggy?headlightScale().beam:1)*beamFactorFor(this.vehicle.kind)
    if(!(brightness>0))return false
    this.root.updateWorldMatrix(true,true)
    const pose=this.placed(lampPoseFor(this.vehicle.kind, this.vehicle.config))
    let wet=false
    for(let i=0,k=0;i<this.lampPoints.length;i+=2,k++){
      this.lampPoints[i].getWorldPosition(coneOrigin)
      this.coneDepths[k]=this.lampWaterDepth(coneOrigin.x,coneOrigin.y,coneOrigin.z)
      if(this.coneDepths[k]>0)wet=true
    }
    writeVehicleFroxelLamps(this.vehicle.object,this.lampPoints,CONE_COLOUR,brightness,pose,this.coneDepths)
    return wet
  }
  /** Where the lamp points were last put, at the design size: the Jet's follow the physical optics setting. */
  private readonly lampAt=new T.Vector3()
  /** This vehicle's physical lamps (headlampOptics.ts), or null for a kind without them. */
  private mounts:HeadlampMount[]|null
  /** Follow a beam origin that moved: the front lamp points, and with them the cones and the lamps. */
  private syncLampPose(){
    if(this.vehicle.headlightAnchor)return
    const pose=lampPoseFor(this.vehicle.kind, this.vehicle.config)
    if(pose.x===this.lampAt.x&&pose.y===this.lampAt.y&&pose.z===this.lampAt.z)return
    this.lampAt.set(pose.x,pose.y,pose.z)
    const s=this.size
    this.lampPoints[0].position.set(-pose.x*s,pose.y*s,pose.z*s);this.lampPoints[2].position.set(pose.x*s,pose.y*s,pose.z*s)
    this.mounts=headlampMounts(this.vehicle.kind,pose,s)
    for(let i=0;i<this.spots.length;i++){
      const x=Math.sign(this.spotX[i])*pose.x*s
      this.spotX[i]=x
      poseSpot(this.spots[i],pose,x,s)
    }
    // Posed as Orbit aims them: have update() aim them again for the camera in use.
    this.lastSpotLanding=NaN
    if(Number(headlampOptics.value)<=0)this.vehicle.setHeadlampLevel?.(0)
  }
  /**
   * This vehicle's physical lamps at `night` (the beams' dusk-to-dawn ramp, 0 with the lamps
   * switched off). Under water they burn at any hour and brighter, as the beam does. A zorbed
   * vehicle's lamps are dark; one still materializing has none yet.
   */
  writeHeadlamps(batch:HeadlampBatch,night:number,switched:boolean){
    const o=this.vehicle.object
    if(!this.mounts)return
    // The light guides go dark with the physical lamp glare during arrival and Ride fade.
    if(!o.visible||o.userData.materializing===true||rideFaded(o)){
      this.vehicle.setHeadlampLevel?.(0)
      return
    }
    this.root.updateWorldMatrix(true,false)
    const pose=lampPoseFor(this.vehicle.kind, this.vehicle.config),m=this.root.matrixWorld.elements
    // The lamps' height: the vehicle's origin moved to the beam origin's height and reach.
    const depth=lampDepth(m[13]+m[5]*pose.y*this.size+m[9]*pose.z*this.size)
    const level=this.coneFade.value??(switched?Math.max(night,underwaterAmount(depth)):0)
    const drl=switched && !this.vehicle.zorbed && !(this.coneFade.value !== undefined && night > 0) ? 0.55 * Math.max(0, headlightDrl.value) : 0
    const lit=this.vehicle.zorbed?0:Math.max(drl, level*lampHere(pose,depth).gain)
    this.vehicle.setHeadlampLevel?.(lit*Number(headlampGlow.value))
    const air=lit>0 && switched && night>0 ? coldLampGain(this.terrain.lookIndex?.(),night,headlightBrightness.value,depth) : 0
    batch.write(this.root.matrixWorld,this.mounts,lampAxis(pose,coneAxis),lit,this.size,air)
  }
  writeLamps(batch:T.InstancedMesh,index:number,night=headlightLevel(this.world.game.scene),bright=headlightBrightness.value):number {
    if(this.vehicle.object.userData.ownLamps===true||rideFaded(this.vehicle.object))return index
    this.tailMaterial.color.setRGB(this.lastTailBraking ? 5 : 2 * night, 0, 0)
    this.headMaterial.color.setRGB(2.447059,2.858824,3).multiplyScalar((this.coneFade.value??night) * bright)
    this.root.updateWorldMatrix(true,true)
    return writeVehicleLamps(batch,index,this.vehicle.object,this.lampPoints,this.headMaterial.color,this.tailMaterial.color,this.lampMatrix,!this.vehicle.zorbed&&(this.coneFade.value===undefined?(headlightsEnabled.value||headlightCones.value>0):this.coneFade.value>0))
  }
  captureLanding(){if(this.vehicle.landedThisStep)this.pendingLanding=Math.max(this.pendingLanding,this.vehicle.landingImpact)}
  reset(){
    this.pendingLanding=0
    for(let i=0;i<MARK_WHEELS;i++)this.endMark(i)
    this.stopTrails()
    this.trailing=false
    this.wasGrounded=false
    this.lastVertical=0
    this.inLiquid=false
    this.inLava=false
    this.fireDue=this.emberDue=this.sparkDue=this.sootDue=0
    this.slide.fill(0)
    for(const stream of this.snow)stream.reset()
  }
  /** Sample the drawn terrain height at `(x, z)` once bound per vehicle, for zero-allocation curved-world mark anchoring. */
  private readonly terrainSurfaceY=(x:number,z:number)=>this.terrain.renderHeightAt?this.terrain.renderHeightAt(x,z):this.terrain.heightAt(x,z)
  /** Wheel `i`'s mark ends here: its last metre fades out instead of stopping square. */
  /**
   * Press one bootprint where the vehicle's newest footfall landed (#887): two quads in the tyre
   * mark batch, heel to ball and ball to toe, strongest under the ball and fading to both ends.
   * It takes the ground's own mark style and colour, so it is pale and deep in snow, dark on
   * wet sand and faint on rock, and it fades on the tyre marks' clock.
   */
  private bootprint(){
    const press=bootprintStrength.value
    const step=this.vehicle.lastFootfall
    if(!step||!(press>0)||!(tyreMarkStrength.value>0))return
    const w=this.world,terrain=this.terrain
    wp.copy(step.point)
    if(!Number.isFinite(wp.x+wp.y+wp.z))return
    const y=terrain.supportBelow?terrain.supportBelow(wp.x,wp.y+.5,wp.z):terrain.heightAt(wp.x,wp.z)
    // The gait's landing point is on the surface it probed; a floor far from it is another floor.
    if(!Number.isFinite(y)||Math.abs(wp.y-y)>.6)return
    wp.y=y
    const liquid=terrain.liquidHeightAt?.(wp.x,wp.z)??-Infinity
    if(Number.isFinite(liquid)&&liquid>=y-.01){
      const liquidTerrain=terrain as Terrain & {liquidKindAt?(x:number,z:number):string|null}
      if(liquidTerrain.liquidKindAt?.(wp.x,wp.z)!=='water')return
    }
    terrain.normalAt(wp.x,wp.z,normal)
    // The boot's heading, laid flat on the ground it stands on.
    bootAlong.copy(step.facing).addScaledVector(normal,-step.facing.dot(normal))
    if(!(bootAlong.lengthSq()>1e-6))return
    bootAlong.normalize()
    side.copy(bootAlong).cross(normal).normalize()
    // Anchor it as a wheel's mark is anchored, so it stays under the boot on a curved world (#528, #812).
    const markInvR=rigidCurve.value?curveFactor():0
    markWp.copy(wp)
    if(markInvR>0){
      const bodyPos=this.vehicle.body.translation?.()
      if(bodyPos&&Number.isFinite(bodyPos.x+bodyPos.y+bodyPos.z))anchorPivot.set(bodyPos.x,bodyPos.y,bodyPos.z)
      else anchorPivot.copy(this.vehicle.object.position)
      const origGround=Math.abs(wp.y*markInvR)>.005?this.terrainSurfaceY(wp.x,wp.z):undefined
      markAnchor(anchorPivot,markWp,normal,markInvR,this.terrainSurfaceY,origGround)
    }
    markWp.addScaledVector(normal,.04)
    const look=terrain.lookIndex?.()??0
    const kind=(terrain.groundAt?.(wp.x,wp.y,wp.z)??terrain.surfaceAt?.(wp.x,wp.z)??'dust') as SurfaceKind
    const style=terrain.surfaceAt?treadStyleFor(look,kind,marsRealismActive(look,terrainMarsRealism.value),tyreMarkPressedSnow.value>0):DEFAULT_TREAD
    const laid=wheelMark(style,kind,liquid-y,BOOT_PRESS,wheelLaid)
    if(!BOOT_SOFT.has(kind)&&!laid.wet)return
    // A worn track is the world's own ground worn bare, with turf left along its middle on a grass world.
    // The road grid is too coarse to tell rut from turf, so a track takes a print only where the ground
    // around it would: across sand or dust, not across grass.
    if(kind==='track'&&!laid.wet&&!BOOT_SOFT.has(baseGround(look)))return
    const c=markRatio(look,kind,style,markVariant(style))
    markColor.setRGB(markChannel(c[0],laid),markChannel(c[1],laid),markChannel(c[2],laid))
    const alpha=laid.alpha*press,life=laid.life*tyreMarkLife.value
    const width=trailWidthAt(BOOT_WIDTH*(laid.width/style.width),markWp.y,markInvR)
    bootHeel.copy(markWp).addScaledVector(bootAlong,-BOOT_HEEL)
    bootToe.copy(markWp).addScaledVector(bootAlong,BOOT_TOE)
    // The heel is a little narrower than the ball of the foot.
    bootJoin.widthA=width*.8
    const bootBorn=w.markBornAt(laid.tint)
    w.marks.mark(bootHeel,markWp,side,width,life,alpha,alpha,markColor,markColor,laid.tread,BOOT_END_RUN,MARK_END_FADE,bootBorn,-1,laid.tint,bootJoin)
    const toe=w.marks.mark(markWp,bootToe,side,width*.9,life,alpha,alpha,markColor,markColor,laid.tread,OPEN_END,OPEN_END,bootBorn,-1,laid.tint)
    if(toe>=0)w.marks.endAt(toe,MARK_END_FADE,BOOT_END_RUN)
    if(kind==='snow')recordSnowIndent(bootHeel.x,bootHeel.z,bootToe.x,bootToe.z,width*.55,Math.min(1,alpha*1.1),life,w.snowClock,SNOW_INDENT_KIND_PRINT)
  }
  private endMark(i:number){
    if(!this.hasMark[i])return
    this.hasMark[i]=false
    this.hasLastSide[i]=false
    this.snowIndentHead[i]=-1
    // The head quad, if one is drawn, is the mark's last stretch.
    if(this.head[i]>=0){this.remember(i,this.head[i],this.runLength[i],this.headEnd[i]);this.head[i]=-1}
    const end=this.headEnd[i]
    for(let k=0;k<this.recentCount[i];k++){
      const r=i*RECENT+k
      this.world.marks.endAt(this.recentId[r],end-this.recentStart[r*2],end-this.recentStart[r*2+1])
    }
    this.recentCount[i]=0
  }
  /** Keep the live leading end right under wheel `i` softly tapered over `MARK_END_FADE` even while moving slowly or pausing (#812). */
  private syncLiveEnd(i:number,end:number){
    if(this.head[i]>=0)this.world.marks.endAt(this.head[i],end-this.runLength[i],0)
    for(let k=0;k<this.recentCount[i];k++){
      const r=i*RECENT+k
      this.world.marks.endAt(this.recentId[r],end-this.recentStart[r*2],end-this.recentStart[r*2+1])
    }
  }
  /** Start a fresh track run for wheel `i` at anchored position `pos`. */
  private seedMark(i:number,pos:T.Vector3,alpha:number,color:T.Color,width:number,tread:number,tintMode:number,born:number){
    this.previousMarks[i].copy(pos);this.hasMark[i]=true;this.hasLastSide[i]=false
    this.runLength[i]=this.headEnd[i]=0;this.recentCount[i]=0;this.head[i]=-1;this.snowIndentHead[i]=-1
    this.lastAlpha[i]=alpha;this.lastTint[i].copy(color);this.lastBorn[i]=born
    this.lastWidth[i]=width;this.lastTread[i]=tread;this.lastTintMode[i]=tintMode
  }
  /** Where wheel `i`'s head quad reaches, metres from where its mark began. */
  private readonly headEnd=Array.from({length:MARK_WHEELS},()=>0)
  /** Keep quad `id` (metres `start` to `end` of wheel `i`'s mark) among its last few, newest last. */
  private remember(i:number,id:number,start:number,end:number){
    let n=this.recentCount[i]
    if(n===RECENT){
      // Any quad old enough to leave the live end-fade window belongs to the unfaded interior of the track.
      this.world.marks.endAt(this.recentId[i*RECENT],OPEN_END,OPEN_END)
      for(let k=1;k<RECENT;k++){const a=i*RECENT+k;this.recentId[a-1]=this.recentId[a];this.recentStart[(a-1)*2]=this.recentStart[a*2];this.recentStart[(a-1)*2+1]=this.recentStart[a*2+1]}
      n--
    }
    const r=i*RECENT+n;this.recentId[r]=id;this.recentStart[r*2]=start;this.recentStart[r*2+1]=end;this.recentCount[i]=n+1
  }
  /** Ground within a little of the water's surface: wet. Lava shores are scorched rock instead. */
  private wet(p:T.Vector3,ground:number,kind:SurfaceKind){
    if(kind==='rock')return false
    const t=this.terrain as Terrain & {liquidKindAt?(x:number,z:number):string|null}
    if(t.liquidKindAt&&!t.liquidKindAt(p.x,p.z))return false
    return (t.liquidHeightAt?.(p.x,p.z)??-Infinity)>ground-.6
  }
  private dustSource(x:number,y:number,z:number,contactKind?:SurfaceKind) {
    return dustSourceAt(this.terrain as unknown as DustTerrain,x,y,z,undefined,this.world.game.renderer,contactKind)
  }
  /**
   * The dust the ground gives off where it rises from (x, y, z), its colour into `out`: the one
   * shared lookup (dustSource.ts, #725), so caves, decks and clean rock give none.
   */
  private dustAt(x:number,y:number,z:number,out:T.Color):number {
    const src=this.dustSource(x,y,z)
    out.setRGB(src.rgb[0],src.rgb[1],src.rgb[2])
    return src.amount
  }
  /** Where dust rises under a craft that touches nothing: the ground, or a deck or rock over it (#725). */
  private surfaceUnder(p:T.Vector3,ground:number,depth:number):number {
    const deck=deckBelow(this.world.game.world,p.x,p.y,p.z,depth,this.vehicle.body)
    return deck>ground?deck:ground
  }
  private dry(p:T.Vector3){
    const t=this.terrain as Terrain & {liquidKindAt?(x:number,z:number):string|null}
    if(t.liquidKindAt&&!t.liquidKindAt(p.x,p.z))return true
    return (t.liquidHeightAt?.(p.x,p.z)??-Infinity)<t.heightAt(p.x,p.z)-.01
  }
  /** Vehicle-space points written at the design size are scaled by this (the jet's size; 1 otherwise). */
  private readonly size:number
  private lastTailBraking:boolean|null=null
  private point(x:number,y:number,z:number,out:T.Vector3){return out.set(x*this.size,y*this.size,z*this.size).applyQuaternion(this.vehicle.object.quaternion).add(this.vehicle.object.position)}
  update(dt:number,drawDistSq:number,rateScale:number,lavaRateScale:number,night:number){
    const v=this.vehicle,w=this.world,p=v.object.position
    const raw=v.body.linvel(),speed=Math.sqrt(raw.x*raw.x+raw.y*raw.y+raw.z*raw.z)
    const teleportSeq=v.teleportSeq??0
    if(teleportSeq!==this.lastTeleportSeq||isEffectDiscontinuity(p.distanceToSquared(this.lastPosition),speed,dt)){this.lastTeleportSeq=teleportSeq;this.reset()}
    this.syncLampPose()
    this.lastPosition.copy(p);this.q.copy(v.object.quaternion)
    rawVelocity.set(raw.x,raw.y,raw.z)
    const air=typeof v.liquidAir==='function'?v.liquidAir():null
    this.throttle=T.MathUtils.lerp(this.throttle,Math.max(0,air==='cushion'?v.input.y:v.input.z),Math.min(1,dt*10))
    const trailAccent = fxLuminousEnergy.value > 0 && typeof v.energyTint === 'function' ? v.energyTint() : v.colors.accent
    if(trailAccent!==this.lastAccent){this.lastAccent=trailAccent;this.color.set(trailAccent)}
    const braking=Boolean(v.input.brakes)
    this.lastTailBraking=braking
    // Keep the light list stable so switching headlights does not rebuild terrain shaders.
    const fade=this.fade.value
    const coneFade=this.coneFade.value
    this.coneLevel=v.zorbed?0:coneFade??night
    this.inCave=this.coneLevel>0||this.local&&(fade??night)>0?cavernDepthCue(skyAccessHere(p.x,p.y,p.z)):0
    if(this.headlightRig){
      const wantAttached=headlightsEnabled.value||(fade!==undefined&&fade>0)
      const isAttached=this.headlightRig.parent===w.game.scene
      if(wantAttached&&!isAttached){
        w.headlightEverAttached=true
        w.game.scene.add(this.headlightRig)
      }else if(!wantAttached&&isAttached){
        for(const spot of this.spots){spot.intensity=0;spot.castShadow=false}
        this.headlightRig.beamIntensity=0
      }
      const transferring=v.object.userData.transferring===true
      const level=v.zorbed||transferring?0:fade??(headlightsEnabled.value?night:0)
      // The buggy's beam follows the headlight setting (headlights.ts); other kinds are unchanged.
      // Decay 0 within the reach (lamps.ts): SPOT_MATCH keeps the old brightness near the car.
      // The Jet's two spots share the same total intensity as its former single spot.
      // Rey on foot carries a restrained chest-core lantern rather than dual 1600-cd truck beams (#1613).
      // From the Ride camera the driver's own lamps take the look in rideLamp.ts (#858).
      const basePose=lampPoseFor(v.kind, v.config)
      const isRide=inRideCamera(w.game.camera)
      const ride=rideLampView(isRide,undefined,isRide?this.lampSubmergence(basePose):0)
      const candela=v.headlightAnchor?120:(v.kind==='jet'?600:1600)/this.spots.length
      const intensity=level*candela*(this.buggy?headlightScale().beam:1)*SPOT_MATCH*ride.gain
      for(const spot of this.spots)if(spot instanceof HeadlightSpot){
        spot.rideNear.set(ride.near0,ride.near1)
        spot.rideFar.set(ride.farRatio,ride.graze)
      }
      if(intensity>0){
        const pose=this.placed(rideLampPose(basePose,ride)),{spread}=lampHere(pose,-Infinity)
        const setting=underwaterReachScale.value
        const changed=pose.landing!==this.lastSpotLanding||pose.reach!==this.lastSpotReach||spread!==this.lastSpotSpread||setting!==this.lastRangeSetting
        if(setting>1||changed){
          this.lastSpotLanding=pose.landing;this.lastSpotReach=pose.reach;this.lastSpotSpread=spread;this.lastRangeSetting=setting
          this.root.updateWorldMatrix(true,false)
          for(let i=0;i<this.spots.length;i++){
            const x=this.spotX[i], spot=this.spots[i]
            if(v.headlightAnchor)v.headlightAnchor.getWorldPosition(coneOrigin)
            else coneOrigin.set(x,pose.y*this.size,pose.z*this.size).applyMatrix4(this.root.matrixWorld)
            const depth=setting>1?this.lampWaterDepth(coneOrigin.x,coneOrigin.y,coneOrigin.z):undefined
            const scale=depth===undefined?1:lampRangeScale(depth)
            if(changed||scale>1||spot instanceof HeadlightSpot&&spot.waterRange.x>1){
              const sourceGain=poseSpot(spot,pose,x,v.headlightAnchor?0:this.size,depth)
              if(spot instanceof HeadlightSpot)spot.waterRange.set(scale,depth!==undefined&&depth>0?coneOrigin.y+depth:0,sourceGain)
            }
          }
        }
      }
      this.headlightRig.beamIntensity=intensity>0?intensity*headlightBrightness.value*this.lampBoost():0
    }
    const far=p.distanceToSquared(w.game.camera.position)>drawDistSq
    // Share one liquidKindAt + liquidHeightAt(p.x, p.z) sample between lavaFire, splash detection, and dry checks;
    // check liquidKindAt first so dry-ground vehicles skip wave-height evaluation.
    const wt=this.terrain as Terrain & {liquidKindAt?(x:number,z:number):string|null}
    const centerKind=far?null:(wt.liquidKindAt?wt.liquidKindAt(p.x,p.z):undefined)
    const liquid=far||centerKind===null?-Infinity:(this.terrain.liquidHeightAt?.(p.x,p.z)??-Infinity)
    // Lava burns a sealed zorb as it burns anything else, so this runs before the zorb's early out.
    if(far)this.inLava=false;else this.lavaFire(dt,raw,speed,liquid,lavaRateScale,centerKind)
    // A sealed zorb has no running engine plume, headlights, or tyre contact. Keep tail lamps
    // current above; particles already in flight finish their bounded lifetime.
    // Steps taken unseen (in the Zorb, or beyond draw distance) are not owed a print later.
    if(v.zorbed){this.steps=v.footfalls;this.reset();return}
    // Suppress distant emissions. Existing particles continue their bounded shader lifetime.
    if(far){this.steps=v.footfalls;return}
    // Reuse the warm additive batch. Leave short flecks at the actual rail contact.
    const rail=this.local&&v.railContact
    if(rail){
      this.railSparkDue+=dt*Math.min(55,speed*4)*rateScale
      while(this.railSparkDue>=1){
        this.railSparkDue--
        velocity.set(w.noise()*3-1.5-raw.x*.13,.3+w.noise()*1.6,w.noise()*3-1.5-raw.z*.13)
        w.redSparks.emit(rail,velocity,.09+w.noise()*.11,.06+w.noise()*.07,0,RAIL_SPARK)
      }
    }else this.railSparkDue=0
    this.dustTimer+=dt;this.trailTimer+=dt
    const grounded=v.wheelsGrounded>0
    const impact=this.pendingLanding||(!this.buggy&&grounded&&!this.wasGrounded?-this.lastVertical:0)
    // Hover/downwash dust follows the vehicle's own `liquidAir()` contract (#498, #982), never kind names.
    const downwashActive=air==='downwash'&&(v.hoverMode??!v.input.special)
    const hasAirWash=air==='cushion'||downwashActive
    // Only sample terrain height at the vehicle center when landing puff or hover wash actually reads it.
    const needsHoverWash=hasAirWash&&(!this.wheeled||!grounded)&&this.dustTimer>=1/(50*rateScale)
    let ground=0,height=0,isDry=false
    const lift = v.object.userData.thrusterJets?.belly ?? 0
    const wash = lift > 0 && this.dustTimer >= 1/(13*rateScale) && this.q.x**2 + this.q.z**2 < .15
    if(impact>2||needsHoverWash||wash){
      ground=this.terrain.supportBelow?this.terrain.supportBelow(p.x,p.y,p.z):this.terrain.heightAt(p.x,p.z);height=p.y-ground;isDry=liquid<ground-.01
      // Expand a low ring through the tyre dust pool. The same surface lookup
      // keeps decks, bare rock and ice clean even during a full burn.
      if(wash && isDry && height > 0 && height < 6){
        const under=this.surfaceUnder(p,ground,7)
        const strength=lift*(1-height/6)
        const amount=this.dustAt(p.x,under,p.z,groundDust)
        const count=Math.min(10,Math.floor(12*amount*strength+w.noise()))
        const phase=w.noise()*Math.PI*2
        // Low, dense cores shade themselves. Lighter wisps roll over their outer edge.
        for(let i=0;i<count;i++){
          const angle=phase+i*Math.PI*2/count, x=Math.cos(angle), z=Math.sin(angle)
          const radius=.6+w.noise(), spread=(4+5*w.noise())*strength
          const billow=i%2===0, size=(.55+.7*strength)*(billow?1.2:.85)
          at.set(p.x+x*radius,under+size*.28,p.z+z*radius)
          velocity.set(x*spread,(billow?2.4:.9)*strength+w.noise(),z*spread)
          puffDust.copy(groundDust).multiplyScalar(billow?.88:.45)
          w.dust.emit(at,velocity,.95+w.noise()*.45,size,size*1.85,puffDust)
        }
      }
      if(impact>2&&isDry){const under=this.surfaceUnder(p,ground,4);at.set(p.x,under+.15,p.z);const amount=this.dustAt(p.x,under,p.z,groundDust);if(amount>0)w.puff(at,Math.min(2,impact*.125)*Math.min(1,.4+amount*.6),groundDust)}
    }
    this.pendingLanding=0
    const inside=p.y<liquid+.15
    if(inside&&!this.inLiquid){const kind=centerKind!==undefined?centerKind:wt.liquidKindAt?.(p.x,p.z)
      w.puff(at.set(p.x,liquid+.2,p.z),1.5,splashColor.setRGB(kind==='water'?.5:.65,kind==='water'?.7:.6,kind==='water'?.8:.55))}
    this.inLiquid=inside
    this.wasGrounded=grounded;this.lastVertical=raw.y
    // A walker leaves a print for each boot that came down since the last frame (#887). The first
    // look only learns the count, so a rider who walks into view does not stamp a print late.
    const steps=v.footfalls
    if(steps!==this.steps){const stepped=this.steps>=0&&steps>this.steps;this.steps=steps;if(stepped)this.bootprint()}
    const tank=v.kind==='tank'
    if(this.wheeled||tank){
      const wheels=tank?2:this.wheelSlots
      const dustInterval=1/(13*rateScale)
      if(speed<.5){
        for(let i=0;i<wheels;i++)this.endMark(i)
      }else{
        this.localVelocity.copy(rawVelocity).applyQuaternion(inverse.set(-this.q.x,-this.q.y,-this.q.z,this.q.w))
        const contacts=this.wheeled?v.getWheelEffects?.():undefined
        const strength=tyreMarkStrength.value,lifeScale=tyreMarkLife.value
        const look=this.terrain.lookIndex?.()??0,dustDue=this.dustTimer>=dustInterval&&speed>2.5
        const snowNight=look===LOOK_GLACIAL?headlightLevel(w.game.scene):0
        const powderGain=snowNight>0?tyrePowderGain(hourWhere(p.x,this.terrain.size),snowNight):1
        const marsReal=marsRealismActive(look,terrainMarsRealism.value),pressedSnow=tyreMarkPressedSnow.value>0
        // Rigidly bent vehicles keep true 1.0x wheel track on curved worlds while ribbons bend
        // vertex-by-vertex (#528, #812): anchor marks around the physics pivot so snow and surface
        // tracks stay locked under every wheel at any altitude.
        const markInvR=rigidCurve.value?curveFactor():0
        const bodyPos=v.body.translation?.()
        if(bodyPos&&Number.isFinite(bodyPos.x+bodyPos.y+bodyPos.z))anchorPivot.set(bodyPos.x,bodyPos.y,bodyPos.z)
        else anchorPivot.copy(p)
        // The mass each tyre carries, for how wide a rut it sinks (treads.ts rutWidth): any wheel count.
        const tyreLoad=((v as unknown as {mass?:number}).mass??0)/Math.max(1,wheels)
        const hb=!tank&&Boolean((v as EffectsVehicle).handbraking)
        const slideBlend=Math.min(1,dt*5)
        const absLocalZ=Math.abs(this.localVelocity.z)*.3
        const liquidTerrain=this.terrain as Terrain & {liquidKindAt?(x:number,z:number):string|null}
        for(let i=0;i<wheels;i++){
          const contact=contacts?.[i]
          if(contact){if(!contact.grounded){this.endMark(i);continue};wp.copy(contact.point)}
          else if(!grounded){this.endMark(i);continue}
          else if(tank)this.point(i?TANK_TRACK_X:-TANK_TRACK_X,0,0,wp)
          else this.point((i%2?1:-1)*1.1,0,(i<2?-1:1)*1.3,wp)
          // A grounded wheel ray contact already gives the ground height `wp.y`; skip heightAt() on dry land,
          // and reject airborne non-contact wheels before querying liquidHeightAt().
          let y:number,submerged=false
          if(contact){
            y=wp.y
          }else{
            y=this.terrain.supportBelow?this.terrain.supportBelow(wp.x,wp.y,wp.z):this.terrain.heightAt(wp.x,wp.z)
            if(!(wp.y-y<1.4&&wp.y-y>-.3)){this.endMark(i);continue}
          }
          const wheelLiq=this.terrain.liquidHeightAt?.(wp.x,wp.z)??-Infinity
          if(Number.isFinite(wheelLiq)&&wheelLiq>=y-.01){
            submerged=true
            if(liquidTerrain.liquidKindAt?.(wp.x,wp.z)!=='water'){this.endMark(i);continue}
          }
          normal.copy(contact?.normal??this.terrain.normalAt(wp.x,wp.z,temp));if(!contact)wp.y=y
          markWp.copy(wp)
          if(markInvR>0){
            const origGround=Math.abs(wp.y*markInvR)>.005?this.terrainSurfaceY(wp.x,wp.z):undefined
            markAnchor(anchorPivot,markWp,normal,markInvR,this.terrainSurfaceY,origGround)
          }
          markWp.addScaledVector(normal,.04)
          wp.addScaledVector(normal,.04)
          const slip=Math.abs(contact?.slip??this.localVelocity.x)
          // Faint rolling, stronger sliding sideways under throttle, or braking; eased, so the
          // mark darkens and fades along its length rather than in steps.
          const wheelBraking=hb?i>=2:v.input.brakes
          const sliding=slip>absLocalZ?clamp(Math.max(Math.abs(v.input.y),wheelBraking?1:0),0,1):0
          const target=Math.max(sliding,wheelBraking&&speed>3?.8:0)
          this.slide[i]+=(target-this.slide[i])*slideBlend
          const prev=this.previousMarks[i]
          const hasMark=this.hasMark[i]
          const stepSq=hasMark?prev.distanceToSquared(markWp):0
          const needsMark=strength>0&&(!hasMark||stepSq>=.0025)
          if(strength<=0)this.endMark(i)
          if(!needsMark&&!dustDue&&look!==LOOK_GLACIAL)continue
          // One lookup per wheel per frame decides the mark and the dust (treads.ts, groundTone.ts).
          // Inside a cave the floor is rock whatever the hill over it is (terrain.groundAt, #724).
          const kind=(this.terrain.groundAt?.(wp.x,wp.y,wp.z)??this.terrain.surfaceAt?.(wp.x,wp.z)??'dust') as SurfaceKind
          // Wet ground by the water takes a darker, firmer print; a bed under water a soft, light,
          // short lived trough (treads.ts wheelMark, issue 331).
          const style=this.terrain.surfaceAt?treadStyleFor(look,kind,marsReal,pressedSnow):DEFAULT_TREAD
          const laid=wheelMark(style,kind,wheelLiq-y,this.slide[i],wheelLaid)
          // None on a slab of ice afloat (#1019): it rocks and drifts on, and a mark stays where it was
          // laid in the world, so within seconds it would hang over the ice or lie sunk in it.
          const afloat=kind==='ice'&&Number.isFinite(wheelLiq)&&(this.terrain.floeTopAt?.(wp.x,wp.z)??-Infinity)>-Infinity
          if(afloat)this.endMark(i)
          else if(needsMark){
            const alpha=laid.alpha
            // Carry the surface's authored contrast into the tyre shader.
            const c=markRatio(look,kind,style,markVariant(style))
            markColor.setRGB(markChannel(c[0],laid),markChannel(c[1],laid),markChannel(c[2],laid))
            const rawWidth=.5*rutWidth(style,tank?TANK_MARK_WIDTH*2:contact?.width??1,tyreLoad)*(laid.width/style.width)
            const targetWidth=trailWidthAt(rawWidth,markWp.y,markInvR)
            if(!hasMark||isEffectDiscontinuity(stepSq,speed,dt)){
              if(hasMark)this.endMark(i)
              this.seedMark(i,markWp,alpha,markColor,targetWidth,laid.tread,laid.tint,w.markBornAt(laid.tint))
            }else{
              const step=Math.sqrt(stepSq)
              side.copy(markWp).sub(prev).cross(normal)
              if(side.lengthSq()>=1e-8){
                side.normalize()
                if(this.hasLastSide[i]&&side.dot(this.lastSide[i])<.2){
                  // Reversing direction sharply starts a fresh softly tapered track instead of twisting the ribbon.
                  this.endMark(i)
                  this.seedMark(i,markWp,alpha,markColor,targetWidth,laid.tread,laid.tint,w.markBornAt(laid.tint))
                }else{
                  const mixT=1-Math.exp(-step/SURFACE_BLEND_DIST)
                  const endAlpha=this.lastAlpha[i]+(alpha-this.lastAlpha[i])*mixT
                  const endWidth=this.lastWidth[i]+(targetWidth-this.lastWidth[i])*mixT
                  const endTread=this.lastTread[i]+(laid.tread-this.lastTread[i])*mixT
                  const endTintMode=this.lastTintMode[i]+(laid.tint-this.lastTintMode[i])*mixT
                  blendedMarkColor.copy(this.lastTint[i]).lerp(markColor,mixT)
                  markJoin.sideA=this.hasLastSide[i]?this.lastSide[i]:side
                  markJoin.widthA=this.lastWidth[i]
                  markJoin.treadA=this.lastTread[i]
                  markJoin.tintA=this.lastTintMode[i]
                  const start=this.runLength[i],end=start+step
                  const id=w.marks.mark(prev,markWp,side,endWidth,laid.life*lifeScale,this.lastAlpha[i],endAlpha,this.lastTint[i],blendedMarkColor,endTread,start,end,this.lastBorn[i],this.head[i],endTintMode,markJoin)
                  if(id<0){
                    this.endMark(i)
                    this.seedMark(i,markWp,alpha,markColor,targetWidth,laid.tread,laid.tint,w.markBornAt(laid.tint))
                  }else{
                    this.head[i]=id;this.headEnd[i]=end
                    this.syncLiveEnd(i,end)
                    if(kind==='snow'){
                      this.snowIndentHead[i]=recordSnowIndent(prev.x,prev.z,markWp.x,markWp.z,endWidth,Math.min(1,endAlpha*1.15),laid.life*lifeScale,w.snowClock,SNOW_INDENT_KIND_RUT,this.snowIndentHead[i])
                    }else{
                      this.snowIndentHead[i]=-1
                    }
                    if(step>=clamp(speed*.1,.75,2.5)){
                      this.remember(i,id,start,end);this.head[i]=-1;this.snowIndentHead[i]=-1
                      this.runLength[i]=end;this.lastAlpha[i]=endAlpha;this.lastTint[i].copy(blendedMarkColor);this.lastBorn[i]=w.markBornAt(endTintMode)
                      this.lastWidth[i]=endWidth;this.lastTread[i]=endTread;this.lastTintMode[i]=endTintMode
                      this.lastSide[i].copy(side);this.hasLastSide[i]=true;prev.copy(markWp)
                    }
                  }
                }
              }
            }
          }
          if(!submerged&&look===LOOK_GLACIAL&&(kind==='snow'||kind==='ice')){
            const source=this.dustSource(wp.x,wp.y,wp.z,kind)
            const load=snowLoad(look,source)
            if(load>0){
              // Derive left and rear from the actual contact, including six-wheel and tracked rigs.
              const local=temp.subVectors(wp,anchorPivot).applyQuaternion(inverse)
              const direction=this.localVelocity.z>0?-1:1
              this.snow[i].sweep(w,dt,wp,rawVelocity,Math.sign(local.x)*direction,
                tank||local.z*direction>=0,slip,load,rateScale,source,powderGain)
              continue
            }
          }
          if(dustDue&&submerged){
            // Silt stirred from a soft bed: a slow bed coloured cloud left hanging where the wheel
            // was, spreading sideways a little (treads.ts SILT). Drawn by the dust batch, so it
            // takes that batch's budget and its two halves across the water's surface.
            const bed=this.dustSource(wp.x,wp.y,wp.z)
            if(bed.surface!=='cave'&&bed.surface!=='deck'&&w.noise()<siltChance(kind,wheelLiq-y,this.slide[i],speed)*seabedSilt.value){
              terrainDustColour(look,kind,wp.x,wp.z,this.terrain.size,DUSTS[kind],false,dustRgb)
              groundDust.setRGB(dustRgb[0]*SILT.shade,dustRgb[1]*SILT.shade,dustRgb[2]*SILT.shade)
              velocity.set(raw.x*.02+(w.noise()-.5)*2*SILT.kick,SILT.rise+w.noise()*SILT.rise,raw.z*.02+(w.noise()-.5)*2*SILT.kick)
              // The weather's wind does not blow under water.
              const wind=w.dust.windShare;w.dust.windShare=0
              w.dust.emit(wp,velocity,SILT.life*(.7+w.noise()*.6),SILT.size,SILT.grow,groundDust)
              w.dust.windShare=wind
            }
          }else if(dustDue){
            // Multi-scale wake dust (#684, #725, #794): compact tyre kick-up cores layered with
            // restrained atmospheric billows scaled smoothly by speed and slip so low-speed
            // cruising and lush grass stay crisp while fast desert/volcanic drives hold clear trails.
            const src=this.dustSource(wp.x,wp.y,wp.z,kind)
            const marsPlume=marsReal&&src.surface===kind&&(kind==='dust'||kind==='track'||kind==='sand')
            const ds=src.style,amount=src.amount
            groundDust.setRGB(src.rgb[0],src.rgb[1],src.rgb[2])
            // Glacial tracks use dark road albedo. The crystals kicked off them
            // still catch the twilight sky. Keep the packed surface's own spray rate.
            const snowLight=src.surface==='track'?snowNight:0
            if(snowLight>0)groundDust.lerp(packedPowder,snowLight).multiplyScalar(powderGain)
            const speedFactor=clamp((speed-2.5)/13,0,1)
            const slipFactor=clamp((slip-.8)*.14,0,.55)
            const effAmount=amount*(speedFactor*.65+speedFactor*speedFactor*.35+slipFactor)
            const n=Math.floor(effAmount)+(w.noise()<effAmount%1?1:0),scale=ds.size*(1/.34)
            for(let k=0;k<n;k++){
              const isBillow=w.noise()<.36
              const birthSize=(isBillow?(.52+clamp(slip*.05+speed*.008,0,.50)):(.38+clamp(slip*.04+speed*.006,0,.40)))*scale
              const life=ds.life*(isBillow?(.78+w.noise()*.26):(.58+w.noise()*.22))
              const expand=isBillow?(marsPlume?3.0:2.6):(marsPlume?2.1:1.8)
              const grow=(birthSize*expand)/life
              const spread=(isBillow?.90:.58)+slip*.30
              const riseScale=isBillow?(.90+w.noise()*.75):(.62+w.noise()*.65)
              const toneJitter=.94+w.noise()*.12
              puffDust.setRGB(groundDust.r*toneJitter,groundDust.g*toneJitter,groundDust.b*toneJitter)
              at.copy(wp).addScaledVector(normal,birthSize*.25)
              velocity.set(raw.x*-.18+(w.noise()-.5)*spread,ds.rise*riseScale,raw.z*-.18+(w.noise()-.5)*spread)
              w.dust.emit(at,velocity,life,birthSize,grow,puffDust,0,snowLight>0)
            }
          }
        }
      }
      if(this.dustTimer>=dustInterval&&(grounded||!hasAirWash))this.dustTimer=0
    }
    if(needsHoverWash&&height>0&&isDry){
      const maxDust=air==='cushion'?hoverPadRange.value:20
      if(height<maxDust){
        const elapsed=this.dustTimer
        this.dustTimer=0
        const strength=clamp(1-height/maxDust,0,1)*(air==='downwash'?this.throttle:1)
        if(strength>.02){
          const box=this.hullBox()
          const washRadius=clamp(Math.sqrt(4*box.halfW*box.halfL/Math.PI),.65,2.8)
          const a=w.noise()*Math.PI*2,r=washRadius*w.noise()
          // The surface under the craft (the ground, or a deck or cave rock over it) colours the
          // dust and says how much of it there is (#725).
          const under=this.surfaceUnder(p,ground,maxDust+1)
          at.set(p.x+Math.cos(a)*r,under+.45,p.z+Math.sin(a)*r)
          const movingOverIce=air==='cushion'&&speed>2.5&&this.terrain.lookIndex?.()===LOOK_GLACIAL
          const source=movingOverIce?this.dustSource(p.x,under,p.z):this.dustSource(at.x,under,at.z)
          const load=movingOverIce?snowLoad(LOOK_GLACIAL,source):0
          if(load>0){
            // A moving cushion sweeps the snow out from the skirt. A stationary one keeps its radial wash.
            for(let i=0;i<2;i++){
              const sign=i?1:-1
              this.point(sign*box.halfW*.75,0,box.halfL*.6,at)
              at.y=under+.09
              this.snow[i].sweep(w,elapsed,at,rawVelocity,sign,true,0,load*strength,rateScale,source)
            }
          }else if(w.noise()<Math.min(.75,source.amount*.75)){
            groundDust.fromArray(source.rgb)
            const life=2.0+w.noise()*.8
            const birth=.48+strength*.52
            const grow=(birth*1.9)/life
            velocity.set(Math.cos(a)*strength*3.6,.75+w.noise()*.55,Math.sin(a)*strength*3.6)
            w.dust.emit(at,velocity,life,birth,grow,groundDust)
          }
        }
      }
    }
    // Issues 658 & 675: Jet, Hovercraft, and Cyber draw primary thruster plumes procedurally
    // (JetPlume / GameHover / CyberSkin); legacy trailing puff-flame particle emission is deleted fleet-wide.
    this.trailing=(this.buggy&&v.wingsOpen&&(!wingScan.value||v.getWingTip(1,tip)))||(v.kind==='jet'&&v.input.special&&speed>(this.trailing?TRAIL_STOP:TRAIL_START))
    if(this.trailing){
      // The drawn planet's 1 / R while vehicles are bent rigidly (world/curve.ts), else 0.
      const trailInvR=rigidCurve.value?curveFactor():0
      this.trailStrength=trailFadeIn.value>0?Math.min(1,this.trailStrength+dt/trailFadeIn.value):1
      const lay=this.trailTimer>=TRAIL_INTERVAL/rateScale
      if(lay)this.trailTimer=0
      const alpha=TRAIL_ALPHA*this.trailStrength
      const trailGain = 2 + 0.65 * Math.min(1, Math.max(0, Number(fxLuminousEnergy.value) || 0))
      trailColor.copy(this.color).multiplyScalar(trailGain)
      for(let i=0;i<2;i++){
        const prev=this.previousTips[i]
        if(this.buggy){
          // Follow the skin's current deformed wing, including its active detail level.
          // Never bridge a missing/closed wing to its next available trail point.
          if(!v.getWingTip(i?1:-1,tip)){this.hasTip[i]=false;this.tipQuad[i]=-1;continue}
          this.point(tip.x,tip.y,tip.z,tip)
        }else{const t=MK2_FITTINGS.wingTips[i];this.point(t.x,t.y,t.z,tip)}
        // Laid where the bent ribbon meets the rigidly drawn wingtip at any height (issue 528).
        trailAnchor(p,tip,trailInvR)
        if(!Number.isFinite(tip.x+tip.y+tip.z)){this.hasTip[i]=false;this.tipQuad[i]=-1;continue}
        if(this.hasTip[i]&&isEffectDiscontinuity(prev.distanceToSquared(tip),speed,dt)){
          prev.copy(tip);this.tipBorn[i]=w.clock;this.tipAlpha[i]=alpha;this.tipQuad[i]=-1;continue
        }
        if(this.hasTip[i])this.tipQuad[i]=w.trails.trail(prev,this.tipBorn[i],this.tipAlpha[i],tip,alpha,trailWidthAt(TRAIL_WIDTH,tip.y,trailInvR),trailLife.value,trailColor,this.tipQuad[i])
        if(lay||!this.hasTip[i]){prev.copy(tip);this.tipBorn[i]=w.clock;this.tipAlpha[i]=alpha;this.tipQuad[i]=-1;this.hasTip[i]=true}
      }
    }else this.stopTrails()
  }
  /**
   * What this vehicle raises where it touches lava (issue 160, reworked for issue 263 after the
   * owner called the flames round a submerged vehicle comically terrible and asked for fewer
   * flames and more of the splashing, glowing flecks). Everything follows what the vehicle does:
   *
   *  - Gas: a few faint wisps born on the lava's surface at the wheels in it (a buggy) or round
   *    the rim of the hull. They lie where they were born, creeping outward, and fade; none flies
   *    up the bodywork. A moving vehicle leaves a few more behind it.
   *  - Flecks of lava fly from where the vehicle breaks the surface: two a second at rest, a
   *    hundred and fifty at a hard drive, thrown harder the faster it goes and carried by the wind.
   *    They cool from yellow white to dull red as they fly (sprites.ts sparkSprite).
   *  - The first touch throws a burst of flecks sized by the speed of the impact.
   *  - Embers drift up from the wake, and a little dark smoke rises off a moving vehicle.
   *
   * Cosmetic only: it reads the pose and writes particles. Amounts are lava.contactFire (gas)
   * and lava.contactSparks (flecks and embers); the rest of the lava.contactGas and lava.fleck
   * settings shape them.
   */
  private placeLavaPoint(
    out:T.Vector3,t:Terrain & {liquidKindAt?(x:number,z:number):string|null},
    p:T.Vector3,surface:number,halfW:number,halfL:number,centerX:number,centerF:number,round:boolean,
    flat:number,dirX:number,dirZ:number,
    wheels:readonly WheelEffectContact[]|undefined,lead:number,
  ){
    const w=this.world
    if(wheels?.length){
      const c=wheels[Math.floor(w.noise()*wheels.length)%wheels.length]
      if(c.grounded&&c.point.y<surface+.6){
        const a=w.noise()*Math.PI*2,r=.15+w.noise()*.45
        fireOut.set(Math.cos(a),0,Math.sin(a))
        out.set(c.point.x+fireOut.x*r,0,c.point.z+fireOut.z*r)
        const h=t.liquidHeightAt?.(out.x,out.z)??surface
        out.y=(Number.isFinite(h)?h:surface)+.06
        return out
      }
    }
    let a=w.noise()*Math.PI*2
    if(flat>.5&&w.noise()<Math.abs(lead)){
      const toward=Math.atan2(dirX*fireForward.x+dirZ*fireForward.z,dirX*fireRight.x+dirZ*fireRight.z)+(lead<0?Math.PI:0)
      a=toward+(w.noise()-.5)*1.9
    }
    const c=Math.cos(a),s=Math.sin(a)
    fireOut.set(fireRight.x*c+fireForward.x*s,0,fireRight.z*c+fireForward.z*s)
    // A zorb burns around a true circle; a vehicle hull follows a rounded-box outline so long
    // trucks (Cyber Leviathan, Omega 6x6) burn cleanly along their fenders and bed corners (#982).
    const sx=round?c:Math.sign(c)*Math.pow(Math.abs(c),.45)
    const sz=round?s:Math.sign(s)*Math.pow(Math.abs(s),.45)
    const ox=centerX+sx*halfW,of=centerF+sz*halfL
    out.set(p.x+fireRight.x*ox+fireForward.x*of,0,p.z+fireRight.z*ox+fireForward.z*of)
    const h=t.liquidHeightAt?.(out.x,out.z)??surface
    out.y=(Number.isFinite(h)?h:surface)+.06
    return out
  }
  private lavaFire(dt:number,raw:{x:number;y:number;z:number},speed:number,surface:number,rateScale:number,knownKind?:string|null){
    const v=this.vehicle,w=this.world,p=v.object.position
    const zorb=v.zorbed?Math.max(1,v.zorb?.radius??1.8):0
    const box=zorb?null:this.hullBox()
    const air=zorb?null:(typeof v.liquidAir==='function'?v.liquidAir():null)
    const airReach=air==='cushion'?.4:air==='downwash'?.25:0
    const restH=!zorb&&typeof v.restHeight==='function'?v.restHeight():NaN
    const baseReach=box?(Number.isFinite(restH)&&restH>0?Math.max(restH,box.colliderBelow):box.colliderBelow>0?box.colliderBelow:DEFAULT_LAVA_BELLY):zorb
    const belly=zorb||baseReach+airReach
    // Metres of the vehicle under the surface, and that as a share of a full sinking.
    const sunk=surface-(p.y-belly)
    if(!(sunk>0)||!Number.isFinite(surface)){this.inLava=false;return}
    const t=this.terrain as Terrain & {liquidKindAt?(x:number,z:number):string|null}
    const amount=contactFire.value,sparks=contactSparks.value
    const kind=knownKind!==undefined?knownKind:t.liquidKindAt?.(p.x,p.z)
    if(!(amount>0||sparks>0)||kind!=='lava'){this.inLava=false;return}
    const depth=clamp(sunk/(belly*1.8),0,1)
    const halfW=zorb||box!.halfW,halfL=zorb||box!.halfL
    const centerX=zorb?0:box!.centerX,centerF=zorb?0:box!.centerF
    const round=zorb>0
    const tall=flameHeight.value
    const fq=v.object.quaternion
    fireForward.set(-2*(fq.x*fq.z+fq.w*fq.y),0,-(1-2*(fq.x*fq.x+fq.y*fq.y)))
    if(fireForward.lengthSq()<1e-4)fireForward.set(0,0,-1);fireForward.normalize()
    fireRight.set(-fireForward.z,0,fireForward.x)
    const flat=Math.sqrt(raw.x*raw.x+raw.z*raw.z)
    let dirX=0,dirZ=0
    if(flat>.5){const invFlat=1/flat;dirX=raw.x*invFlat;dirZ=raw.z*invFlat}
    // A wheeled vehicle burns at each grounded wheel in shallow lava; sunk past its wheels, round its measured hull.
    const wheels=!zorb&&this.wheeled&&depth<.7?v.getWheelEffects?.():undefined
    // How hard the vehicle is going through the lava for flecks: lava is thick, so 7 m/s is a hard drive.
    const churn=clamp(speed*(1/7),0,2)
    const gasWidth=contactGasSize.value,gasLife=contactGasLife.value,gasLight=contactGasLight.value,creep=contactGasDrift.value
    const hurl=fleckThrow.value,fleck=fleckSize.value,glow=fleckLife.value
    const zorbGasScale=zorb?1.2:1
    if(!this.inLava){
      // The moment of contact: a burst of flecks as big as the blow, and a breath of gas.
      this.inLava=true
      const blow=clamp((Math.max(0,-this.lastVertical)+flat*.5)/9,0.25,2.2)
      const push=.3+blow*.5
      for(let i=Math.ceil(3*blow*amount*rateScale);i>0;i--){
        this.placeLavaPoint(fireAt,t,p,surface,halfW,halfL,centerX,centerF,round,flat,dirX,dirZ,wheels,0)
        const carry=.06+w.noise()*.08,out=(creep+push)*(.4+w.noise()*.9)
        velocity.set(raw.x*carry+fireOut.x*out,0,raw.z*carry+fireOut.z*out)
        const big=w.noise(),quad=wispQuad(gasWidth*(.7+big*big*.9)*zorbGasScale)
        fireAt.y+=wispCentre(quad)-.06
        fireTint.copy(FIRE_WHITE).multiplyScalar(gasLight*(.75+w.noise()*.5))
        w.fire.emit(fireAt,velocity,gasLife*(.75+w.noise()*.6),quad,0,fireTint)
      }
      const burstUp=3+blow*4.5,burstOut=1.5+blow*3.5
      for(let i=Math.round(28*blow*sparks*rateScale);i>0;i--){
        this.placeLavaPoint(fireAt,t,p,surface,halfW,halfL,centerX,centerF,round,flat,dirX,dirZ,wheels,.5)
        velocity.set(raw.x*.45+fireOut.x*burstOut*hurl*(.4+w.noise()),burstUp*hurl*(.45+w.noise()*.75),raw.z*.45+fireOut.z*burstOut*hurl*(.4+w.noise()))
        w.crustSparks.emit(fireAt,velocity,(.7+w.noise()*1.1)*glow,(.05+w.noise()*.08)*fleck,0,FIRE_WHITE)
      }
    }
    // Steady state. Rates are per second; the fractions carry over so a slow frame owes more.
    this.fireDue+=dt*(3+3*Math.min(1,churn))*(.5+.5*depth)*amount*rateScale
    for(let n=Math.min(3,Math.floor(this.fireDue));n>0;n--){
      this.fireDue--
      this.placeLavaPoint(fireAt,t,p,surface,halfW,halfL,centerX,centerF,round,flat,dirX,dirZ,wheels,-.55)
      const carry=.06+w.noise()*.08,out=creep*(.4+w.noise()*.9)
      velocity.set(raw.x*carry+fireOut.x*out,0,raw.z*carry+fireOut.z*out)
      const big=w.noise(),quad=wispQuad(gasWidth*(.7+big*big*.9)*zorbGasScale)
      fireAt.y+=wispCentre(quad)-.06
      fireTint.copy(FIRE_WHITE).multiplyScalar(gasLight*(.75+w.noise()*.5))
      w.fire.emit(fireAt,velocity,gasLife*(.75+w.noise()*.6),quad,0,fireTint)
    }
    this.fireDue=Math.min(this.fireDue,1)
    // Flecks: a still vehicle sheds a few, a fast one many.
    this.sparkDue+=dt*(2+110*churn+40*churn*churn)*sparks*rateScale
    const throwUp=2.2+churn*3,throwOut=1+churn*2.5
    for(let n=Math.min(12,Math.floor(this.sparkDue));n>0;n--){
      this.sparkDue--
      this.placeLavaPoint(fireAt,t,p,surface,halfW,halfL,centerX,centerF,round,flat,dirX,dirZ,wheels,.85)
      velocity.set(raw.x*.45+fireOut.x*throwOut*hurl*(.4+w.noise()),throwUp*hurl*(.45+w.noise()*.75),raw.z*.45+fireOut.z*throwOut*hurl*(.4+w.noise()))
      w.crustSparks.emit(fireAt,velocity,(.7+w.noise()*1.1)*glow,(.05+w.noise()*.08)*fleck,0,FIRE_WHITE)
    }
    this.sparkDue=Math.min(this.sparkDue,1)
    this.emberDue+=dt*(3+10*churn)*sparks*rateScale
    for(let n=Math.min(4,Math.floor(this.emberDue));n>0;n--){
      this.emberDue--;this.placeLavaPoint(fireAt,t,p,surface,halfW,halfL,centerX,centerF,round,flat,dirX,dirZ,wheels,-.8)
      velocity.set(raw.x*.25+fireOut.x*.5,(.9+w.noise()*1.6)*tall,raw.z*.25+fireOut.z*.5)
      w.embers.emit(fireAt,velocity,1.6+w.noise()*1.8,.045+w.noise()*.06,0,FIRE_WHITE)
    }
    this.emberDue=Math.min(this.emberDue,1)
    // Dark smoke only off a vehicle that is moving: at rest it stood round the hull as a dirty ring.
    this.sootDue+=dt*3*Math.min(1,churn)*amount*rateScale
    for(let n=Math.min(2,Math.floor(this.sootDue));n>0;n--){
      this.sootDue--;this.placeLavaPoint(fireAt,t,p,surface,halfW,halfL,centerX,centerF,round,flat,dirX,dirZ,wheels,-.7);fireAt.y+=.9*tall
      velocity.set(raw.x*.2,1.6+w.noise()*1.2,raw.z*.2)
      w.dust.emit(fireAt,velocity,1.5+w.noise()*.8,.8+w.noise()*.6,1.5,SOOT)
    }
    this.sootDue=Math.min(this.sootDue,1)
  }
  private stopTrails(){this.hasTip.fill(false);this.tipQuad.fill(-1);this.trailStrength=0}
  dispose(){delete this.vehicle.object.userData.headlightFade;this.unlisten?.();this.events.removeEventListener('tileshift',this.onTileShift);this.root.removeFromParent();this.headlightRig?.removeFromParent();this.headMaterial.dispose();this.tailMaterial.dispose();if(this.ownsSpots)for(const spot of this.spots)spot.dispose()}
}

/**
 * Write one vehicle's lamp blobs into the shared batch and return the next free slot.
 * A skin whose own mesh carries emissive headlight and tail light faces sets
 * `object.userData.ownLamps = true`; such a vehicle writes no blobs. The flag is read every
 * frame because skins set it after their model loads. The road spotlight is separate and stays.
 */
export function writeVehicleLamps(batch:T.InstancedMesh,index:number,object:T.Object3D,points:readonly T.Object3D[],head:T.Color,tail:T.Color,scratch=new T.Matrix4(),headlightsOn=headlightsEnabled.value||headlightCones.value>0):number {
  if(object.userData.ownLamps===true)return index
  for(let i=0;i<points.length&&index<512;i++,index++){
    scratch.copy(points[i].matrixWorld)
    if(!object.visible || (i%2===0 && !headlightsOn))scratch.makeScale(0,0,0)
    batch.setMatrixAt(index,scratch);batch.setColorAt(index,i%2?tail:head)
    writeCurvePivot(batch.geometry, index, object.matrixWorld)
  }
  return index
}
const noLamp=new T.Matrix4().makeScale(0,0,0)
/** The batch draws four slots per attached vehicle. Collapse the ones no vehicle wrote this frame. */
export function hideUnusedLamps(batch:T.InstancedMesh,index:number):void {
  for(let i=index;i<batch.count;i++)batch.setMatrixAt(i,noLamp)
}

/** Attach after game.add(vehicle). Call the returned idempotent disposer BEFORE vehicle.dispose(). */
export function attachVehicleEffects(game:Game,terrain:Terrain,vehicle:Vehicle,options:{local:boolean;spots?:T.SpotLight[]}):()=>void{
  const world=worldFor(game)
  if(world.vehicles.has(vehicle))throw new Error('Vehicle effects already attached')
  world.terrain=terrain
  const effects=new VehicleEffects(world,terrain,vehicle,options.local,options.spots);world.vehicles.set(vehicle,effects);world.vehicleList.push(effects);world.vehicleKeys.push(vehicle);world.lamps.count=Math.min(512,world.vehicles.size*4);world.setConeCount(Math.min(MAX_CONES,world.vehicles.size*2));world.headlamps.setCount(world.vehicles.size*2);world.retain()
  let disposed=false
  return()=>{if(disposed)return;disposed=true;effects.dispose();world.vehicles.delete(vehicle);const idx=world.vehicleList.indexOf(effects);if(idx>=0){const last=world.vehicleList.length-1;if(idx!==last){world.vehicleList[idx]=world.vehicleList[last];world.vehicleKeys[idx]=world.vehicleKeys[last]}world.vehicleList.pop();world.vehicleKeys.pop()}world.lamps.count=Math.min(512,world.vehicles.size*4);world.setConeCount(Math.min(MAX_CONES,world.vehicles.size*2));world.headlamps.setCount(world.vehicles.size*2);world.release()}
}

/** Visual hooks only. Networking retains projectile authority and audio ownership. */
export function createGearEffects(game:Game){
  const world=worldFor(game);world.retain();let disposed=false
  const green=new T.Color(.7,3,1),red=new T.Color(3,.15,.1)
  return {
    muzzle(position:T.Vector3,direction:T.Vector3,snipe=false){if(disposed)return;velocity.copy(direction).multiplyScalar(2);(snipe?world.redSparks:world.sparks).emit(position,velocity,.08,snipe?.7:.35,2,snipe?red:green)},
    impact(position:T.Vector3,hitNormal=DEFAULT_HIT_NORMAL,snipe=false){
      if(disposed)return
      // PlasmaSparks.prefab: four particles,size .4-.7,lifetime .8,rnd velocity3,sizeGrow2.
      for(let i=0;i<4;i++){velocity.set((world.noise()-.5)*6,world.noise()*2,(world.noise()-.5)*6).addScaledVector(hitNormal,1)
        ;(snipe?world.redSparks:world.sparks).emit(position,velocity,.8,.4+world.noise()*.3,2,snipe?red:green)}
    },
    dispose(){if(!disposed){disposed=true;world.release()}},
  }
}
