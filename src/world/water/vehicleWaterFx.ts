/**
 * Vehicle liquid effects that come from the vehicle itself (issue 498): its wheels (Vehicle.getWaterWheels),
 * its bounds and its weight. No vehicle kind names and no fixed wheel counts anywhere here: a new
 * vehicle splashes, sprays and strikes the water by its own wheels. Effects only: nothing here
 * applies a force or moves a vehicle.
 *
 * WaterEffects.ts runs it each frame for every vehicle near the camera; the tests drive it directly
 * (tests/water/vehicle-water-fx.test.ts).
 */
import * as THREE from 'three/webgpu'
import { Vector3 } from 'three/webgpu'
import type { Vehicle } from '../../vehicles/Vehicle'
import { waterSplashSheets } from '../../../shared/params'

/** Where the effects go: the water spray (spray.ts Spray) in play, a recorder in the tests. */
export interface LiquidFxSink {
  tyreDrop(position: THREE.Vector3, vx: number, vy: number, vz: number, size: number, wisp?: boolean): void
  tyreFoam(x: number, z: number, strength: number): void
  wheelSkip(position: THREE.Vector3, dx: number, dz: number, into: number, along: number): void
}
/** The liquid under a point. */
export interface LiquidFxTerrain {
  liquidKindAt?(x: number, z: number): string | null | undefined
  liquidHeightAt?(x: number, z: number, y?: number): number | undefined
}

/**
 * A collider's shape as a box in its own frame (centre and half extents), measured once: reading
 * a shape back from Rapier builds it anew, so it is never read per frame. Null for shapes with
 * no bounded extent here (a height field, a half space).
 */
export type LocalBox={c:{x:number;y:number;z:number};h:{x:number;y:number;z:number};rawH:{x:number;y:number;z:number}|null;sameAsRaw:boolean;zeroCenter:boolean}
const localBoxes=new WeakMap<object,LocalBox|null>()
export function localBox(c:{shape:unknown}):LocalBox|null{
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

/** Most wheels a vehicle's liquid effects follow (a six-wheeler has six; a track pod counts as one). */
export const MAX_WATER_WHEELS=16
/**
 * Entry (issue 498): the vehicle's lowest point must have been more than ENTRY_CLEARANCE m above
 * the surface within the last ENTRY_WINDOW s and be ENTRY_DEPTH m under it now, moving in at
 * ENTRY_PACE m/s or more (its falling speed plus half its speed along the water); one entry splash
 * per ENTRY_COOLDOWN s.
 */
export const ENTRY_CLEARANCE=.02,ENTRY_DEPTH=.04,ENTRY_WINDOW=.6,ENTRY_PACE=1.2,ENTRY_COOLDOWN=1.2
/** Seconds before the same tyre's strike splashes again. */
const WHEEL_STRIKE_GAP=.15
/** Speed through the water (m/s) from which a tyre throws spray, and from which its bow ploughs it out sideways. */
export const TYRE_SPRAY_PACE=.8,TYRE_BOW_PACE=2
/** How deep under (times its radius) a tyre's bow still heaves water out; the most a tyre's load and its pace multiply its spray. */
export const TYRE_BOW_DEPTH=1.6,TYRE_LOAD_MAX=2.2,TYRE_PACE_MAX=3.5
/** Most drops one standard tyre throws in a frame; a bigger tyre's cap grows with its footprint. */
const TYRE_DROPS_PER_FRAME=12
/**
 * A tyre's footprint in water against the buggy's standard tyre (radius 0.5 m, tread 0.49 m): by
 * its radius and the square root of its width. Bounded, so a giant tyre cannot take the pool.
 */
export function tyreFootprint(radius:number,width:number):number{
  const r=Number.isFinite(radius)&&radius>0?radius:.5,w=Number.isFinite(width)&&width>0?width:.49
  return Math.max(.4,Math.min(4,(r/.5)*Math.sqrt(w/.49)))
}


export class VehicleLiquidFx {
  /** The caller's clock, seconds. */
  time=0
  private readonly wheelAt=new Vector3()
  constructor(private readonly terrain:LiquidFxTerrain,private readonly sink:LiquidFxSink){}
  /**
   * What the liquid effects have done since the game began, for tests and the capture (issue 498):
   * entry splashes fired, tyre strikes splashed, drops flung off tyres, and underwater bubbles
   * emitted (issue 522), in all and per wheel of the vehicle last sprayed.
   */
  readonly stats={entrySplashes:0,wheelStrikes:0,tyreDrops:0,tyreDropsByWheel:new Float64Array(MAX_WATER_WHEELS),bubbles:0,bubblesByWheel:new Float64Array(MAX_WATER_WHEELS)}
  /** This frame's wheels of the vehicle being worked, in the world image nearest the camera. */
  private readonly wheelX=new Float64Array(MAX_WATER_WHEELS);private readonly wheelY=new Float64Array(MAX_WATER_WHEELS);private readonly wheelZ=new Float64Array(MAX_WATER_WHEELS)
  private readonly wheelR=new Float64Array(MAX_WATER_WHEELS);private readonly wheelW=new Float64Array(MAX_WATER_WHEELS);private readonly wheelRim=new Float64Array(MAX_WATER_WHEELS);private readonly wheelSide=new Float64Array(MAX_WATER_WHEELS)
  private readonly wheelSurface=new Float64Array(MAX_WATER_WHEELS)
  private placeSeq=0
  private wheelSurfaceSeq=-1
  private lastPlacedVehicle:Vehicle|null=null
  private lastWheelTotal=0
  private lastPlacedHalfBeam=0
  private readonly basisF=new Vector3();private readonly basisU=new Vector3();private readonly basisS=new Vector3()
  /** Clear transient per-frame wheel caches on world switch or disposal. */
  reset():void{
    this.placeSeq++;this.wheelSurfaceSeq=-1;this.lastPlacedVehicle=null;this.lastWheelTotal=0;this.lastPlacedHalfBeam=0
  }
  /** Puts every wheel the vehicle reports (Vehicle.getWaterWheels) into the world; returns how many. */
  place(v:Vehicle,p:{x:number;y:number;z:number},ox:number,oz:number):number{
    this.placeSeq++
    this.lastPlacedVehicle=v
    this.lastWheelTotal=0
    this.lastPlacedHalfBeam=0
    if(v.zorbed||!Number.isFinite(p.x+p.y+p.z+ox+oz))return 0
    const wheels=v.getWaterWheels(),total=wheels.length,n=Math.min(MAX_WATER_WHEELS,total)
    this.lastWheelTotal=total
    if(!n)return 0
    const r=v.body.rotation(),qx=r.x,qy=r.y,qz=r.z,qw=r.w
    const xx=qx*qx,yy=qy*qy,zz=qz*qz,xy=qx*qy,xz=qx*qz,yz=qy*qz,wxq=qw*qx,wyq=qw*qy,wzq=qw*qz
    const f=this.basisF.set(-2*(xz+wyq),-2*(yz-wxq),-(1-2*(xx+yy)))
    const u=this.basisU.set(2*(xy-wzq),1-2*(xx+zz),2*(yz+wxq))
    const side=this.basisS.set(1-2*(yy+zz),2*(xy+wzq),2*(xz-wyq))
    let beam=0
    for(let i=0;i<n;i++){
      const w=wheels[i],lx=w.x,ly=w.y,lz=-w.z
      this.wheelX[i]=p.x+ox+side.x*lx+u.x*ly+f.x*lz
      this.wheelY[i]=p.y+side.y*lx+u.y*ly+f.y*lz
      this.wheelZ[i]=p.z+oz+side.z*lx+u.z*ly+f.z*lz
      this.wheelR[i]=w.radius>0?w.radius:.5;this.wheelW[i]=w.width>0?w.width:.5;this.wheelRim[i]=Number.isFinite(w.rimSpeed)?w.rimSpeed:0;this.wheelSide[i]=lx<0?-1:1
      const edge=Math.abs(lx)+w.width*.5
      if(edge>beam)beam=edge
    }
    for(let i=n;i<total;i++){
      const w=wheels[i],edge=Math.abs(w.x)+w.width*.5
      if(edge>beam)beam=edge
    }
    this.lastPlacedHalfBeam=beam
    return n
  }
  /** The vehicle's lowest point: where its body rests (Vehicle.restHeight) or the bottom of its lowest tyre. */
  lowestPoint(v:Vehicle,p:{x:number;y:number;z:number},wheelCount:number):number{
    let low=p.y-Math.max(0,v.restHeight())
    for(let i=0;i<wheelCount;i++)low=Math.min(low,this.wheelY[i]-this.wheelR[i])
    return low
  }
  private readonly beamCache=new WeakMap<object,number>()
  /** Half the vehicle's beam, metres: from its outermost tyre's outer face, else from its colliders. */
  halfBeam(v:Vehicle):number{
    if(v===this.lastPlacedVehicle&&this.lastPlacedHalfBeam>0)return this.lastPlacedHalfBeam
    const wheels=v.getWaterWheels()
    let b=0
    for(let i=0;i<wheels.length;i++){const w=wheels[i];b=Math.max(b,Math.abs(w.x)+w.width*.5)}
    if(b>0)return b
    let c=this.beamCache.get(v.body)
    if(c!==undefined)return c
    c=0
    const n=v.body.numColliders()
    for(let i=0;i<n;i++){const col=v.body.collider(i);if(col.isSensor())continue;const box=localBox(col);if(box)c=Math.max(c,Math.abs(box.c.x)+box.h.x)}
    if(!(c>0))c=1.2
    this.beamCache.set(v.body,c)
    return c
  }
  /** When each vehicle's lowest point was last clear of the liquid, and when it last made an entry splash. */
  private readonly entries=new WeakMap<object,{clearAt:number;enteredAt:number}>()
  markClear(v:Vehicle){const e=this.entries.get(v);if(e)e.clearAt=this.time;else this.entries.set(v,{clearAt:this.time,enteredAt:-Infinity})}
  /**
   * An entry (issue 498): the vehicle's lowest point clear of the liquid within the last
   * ENTRY_WINDOW seconds and under it now, moving into it at a pace that throws water, and no
   * entry splash in the last ENTRY_COOLDOWN seconds. By time, not by one frame's change, so it is the
   * same at any frame rate and for any hull height, and a hull bobbing at rest does not repeat it.
   */
  entryCrossing(v:Vehicle,lowest:number,surface:number,vel:{x:number;y:number;z:number}):boolean{
    let e=this.entries.get(v)
    if(!e){e={clearAt:-Infinity,enteredAt:-Infinity};this.entries.set(v,e)}
    if(!Number.isFinite(lowest)||lowest>surface+ENTRY_CLEARANCE){e.clearAt=this.time;return false}
    if(lowest>surface-ENTRY_DEPTH)return false
    const pace=Math.max(0,-vel.y)+.5*Math.sqrt(vel.x*vel.x+vel.z*vel.z)
    if(this.time-e.clearAt>ENTRY_WINDOW||this.time-e.enteredAt<ENTRY_COOLDOWN||!(pace>ENTRY_PACE))return false
    e.enteredAt=this.time
    return true
  }
  /** Each vehicle's tyres' last height over the water (NaN unknown) and when each last splashed. */
  private readonly strikes=new WeakMap<object,{rel:Float64Array;at:Float64Array;seen:number}>()
  /**
   * A splash and ripple where a tyre strikes the water (issue 78, made generic in issue 498): a
   * tyre's bottom going from clear of the surface to under it, at every wheel the vehicle reports.
   * Effects only: nothing here pushes the vehicle.
   */
  wheelStrikes(v:Vehicle,dt:number,wheelCount:number,vel:{x:number;y:number;z:number}){
    if(!wheelCount||!(dt>0))return
    let st=this.strikes.get(v)
    if(!st){st={rel:new Float64Array(MAX_WATER_WHEELS).fill(Number.NaN),at:new Float64Array(MAX_WATER_WHEELS).fill(-Infinity),seen:-Infinity};this.strikes.set(v,st)}
    const flick=waterSplashSheets.value && this.time-st.seen<=dt*1.5
    st.seen=this.time
    const t=this.terrain,along=Math.sqrt(vel.x*vel.x+vel.z*vel.z)
    const cacheSurfaces=v===this.lastPlacedVehicle
    for(let i=0;i<wheelCount;i++){
      const hx=this.wheelX[i],hz=this.wheelZ[i]
      const surface=t.liquidKindAt?.(hx,hz)==='water'?t.liquidHeightAt?.(hx,hz,this.wheelY[i])??-Infinity:-Infinity
      if(cacheSurfaces)this.wheelSurface[i]=surface
      if(!Number.isFinite(surface)){st.rel[i]=Number.NaN;continue}
      const rel=this.wheelY[i]-this.wheelR[i]-surface,was=st.rel[i]
      st.rel[i]=rel
      // An axle can clear the surface without the whole hull ever diving.
      // Shed from the trailing tread, once on the upward crossing, even at high refresh.
      if(flick && was<=0 && rel>0 && rel<this.wheelR[i] && (along>2 || vel.y>1)){
        const radius=this.wheelR[i], side=this.wheelSide[i], rim=this.wheelRim[i]
        const pace=Math.min(18,Math.max(along,Math.abs(rim),vel.y))
        const spin=Math.sign(rim)||Math.sign(vel.x*this.basisF.x+vel.z*this.basisF.z)
        const size=Math.sqrt(tyreFootprint(radius,this.wheelW[i]))
        const at=this.wheelAt.set(hx,this.wheelY[i]-radius*.68,hz)
          .addScaledVector(this.basisF,-spin*radius*.65).addScaledVector(this.basisS,side*this.wheelW[i]*.45)
        for(let j=0;j<3;j++){
          const lateral=side*(.38+j*.53), back=spin*pace*(.11+j*.15)
          const lift=.55+pace*(.08+j*.072)+Math.max(0,vel.y)*.21
          this.sink.tyreDrop(at,vel.x*.86-this.basisF.x*back+this.basisS.x*lateral,
            lift,vel.z*.86-this.basisF.z*back+this.basisS.z*lateral,(.069-j*.016)*size)
        }
      }
      if(!(was>.02)||!(rel<-.02)||this.time-st.at[i]<WHEEL_STRIKE_GAP)continue
      const into=(was-rel)/dt
      if(!(into>.8))continue
      st.at[i]=this.time
      const k=tyreFootprint(this.wheelR[i],this.wheelW[i])
      this.sink.wheelSkip(this.wheelAt.set(hx,surface,hz),vel.x,vel.z,Math.min(12,into)*Math.min(2,Math.sqrt(k)),along)
      this.stats.wheelStrikes++
    }
    if(cacheSurfaces)this.wheelSurfaceSeq=this.placeSeq
  }
  /** Fractional drops owed to each vehicle's tyres, and the time since each last frothed. */
  private readonly tyreOwed=new WeakMap<object,{drops:Float32Array;bow:Float32Array;foam:Float32Array}>()
  private tyreSeed=0x9e3779b9
  private tyreRandom(){this.tyreSeed=(Math.imul(this.tyreSeed,1664525)+1013904223)>>>0;return this.tyreSeed*(1/4294967296)}
  private readonly tyreHub=new Vector3();private readonly tyreAt=new Vector3()
  /**
   * The owner, 30 November 2026: "Even when I'm wallowing and not skipping, the buggy's tires when
   * the buggy's motor is running should fling a little bit of water around." And on 9 December
   * (issue 498): "The Hummer should make a massive splash when it enters the water. Its tires
   * should splinter, fling water everywhere."
   *
   * Every wheel the vehicle reports (Vehicle.getWaterWheels), driven or rolling, that moves fast
   * through the water by its rim's speed or the vehicle's: drops off its rim where it comes up out
   * of the water, along the rim's own motion (up and back behind a tyre going forward, a rooster
   * tail), and water thrown out sideways from the front of the tyre where it ploughs in. More, larger
   * and flung further the bigger the tyre's footprint (tyreFootprint: its real radius and width).
   * `water.tyreSpray` drops a second per standard tyre at full churn, `water.tyreSpraySize`. The
   * drops share the spray pool's throttle with every other spray (SpraySim.fling).
   */
  tyreSpray(v:Vehicle,dt:number,wheelCount:number,knownSurface:number,p:{x:number;y:number;z:number},lin:{x:number;y:number;z:number},rate:number){
    if(!(rate>0)||!wheelCount||!(dt>0)||!Number.isFinite(p.x+p.y+p.z+lin.x+lin.y+lin.z))return
    let maxR=0
    for(let i=0;i<wheelCount;i++)maxR=Math.max(maxR,this.wheelR[i])
    // Early-out when well above the water or deep under it.
    if(Number.isFinite(knownSurface)&&Math.abs(knownSurface-p.y)>maxR*3+2.5+Math.max(0,v.restHeight())){
      this.tyreOwed.get(v)?.drops.fill(0)
      return
    }
    let owed=this.tyreOwed.get(v)
    if(!owed||owed.drops.length<wheelCount){owed={drops:new Float32Array(MAX_WATER_WHEELS),bow:new Float32Array(MAX_WATER_WHEELS),foam:new Float32Array(MAX_WATER_WHEELS)};this.tyreOwed.set(v,owed)}
    const f=this.basisF,u=this.basisU,side=this.basisS
    const forward=lin.x*f.x+lin.y*f.y+lin.z*f.z
    // The weight on each tyre against the buggy's (30 over four), bounded.
    const reusePlaced=v===this.lastPlacedVehicle
    const wheelsAll=Math.max(1,reusePlaced&&this.lastWheelTotal>0?this.lastWheelTotal:v.getWaterWheels().length)
    const load=Math.max(1,Math.min(TYRE_LOAD_MAX,Math.sqrt((Number.isFinite(v.mass)&&v.mass>0?v.mass:30)/wheelsAll/7.5)))
    const t=this.terrain,hasLiquidKind=typeof t.liquidKindAt==='function'
    const reuseWheelSurface=reusePlaced&&this.wheelSurfaceSeq===this.placeSeq
    const byWheel=this.stats.tyreDropsByWheel
    byWheel.fill(0)
    for(let i=0;i<wheelCount;i++){
      const R=this.wheelR[i],W=this.wheelW[i],rim=this.wheelRim[i]
      // Through the water: the rim's own speed, or the vehicle's, whichever is faster. Coasting or
      // driven, a tyre moving through water throws it.
      const through=Math.max(Math.abs(rim),Math.abs(forward))
      if(!(through>TYRE_SPRAY_PACE)){owed.drops[i]=0;owed.bow[i]=0;continue}
      const hub=this.tyreHub.set(this.wheelX[i],this.wheelY[i],this.wheelZ[i])
      const surface=reuseWheelSurface
        ?this.wheelSurface[i]
        :(hasLiquidKind&&t.liquidKindAt!(hub.x,hub.z)==='water'?t.liquidHeightAt?.(hub.x,hub.z,hub.y)??-Infinity:-Infinity)
      if(!Number.isFinite(surface))continue
      // Wet from the tyre's bottom. Both shallow wading (dy < 0) and hub-submerged floating
      // paddling (0 <= dy <= R * TYRE_BOW_DEPTH) churn an up-and-backward rooster tail behind the
      // tyre and throw forward/outward spray ahead of it.
      const dy=surface-hub.y
      if(dy<-R||dy>R*TYRE_BOW_DEPTH){owed.drops[i]=0;owed.bow[i]=0;continue}
      const overTopOut=dy<=R*1.05
      const roosterDepth=dy<=R*1.1?1:THREE.MathUtils.clamp((R*TYRE_BOW_DEPTH-dy)/(R*(TYRE_BOW_DEPTH-1.1)),0,1)
      const bite=THREE.MathUtils.clamp((dy+R)/R,0,1)
      // The tyre's footprint and the weight it carries: a four ton truck's tyre throws more than a
      // buggy's of the same size (issue 498).
      const k=tyreFootprint(R,W)*load,rootK=Math.sqrt(k)
      // Faster through the water, more of it thrown.
      const pace=Math.min(TYRE_PACE_MAX,.6+through/5)
      // How hard the tyre works the water: its rim against the hull's speed, and its pace through it.
      const slip=Math.max(0,Math.abs(rim)-Math.abs(forward))
      const churn=THREE.MathUtils.clamp(.3+Math.abs(rim-forward)*(1/6)+through*.05,0,1)
      const dir=Math.sign(rim)||Math.sign(forward)||1
      const along=forward*dir
      // The rim's speed for the throw: its own, but at least what a tyre sheds ploughing through.
      const speed=Math.min(10*rootK,Math.max(Math.abs(rim)*.55,1.6+through*.25))
      owed.drops[i]+=rate*churn*bite*roosterDepth*k*pace*dt
      owed.foam[i]+=dt
      // Where the rim comes up out of the water: behind the hub for a tyre turning forward.
      const h=Math.sqrt(Math.max(0,R*R-dy*dy)),rearDist=Math.max(h,R*.65),a=-rearDist*dir
      if(owed.foam[i]>.18){owed.foam[i]=0;this.sink.tyreFoam(hub.x+f.x*a,hub.z+f.z*a,.25*churn*bite*roosterDepth*rootK)}
      const cap=TYRE_DROPS_PER_FRAME*Math.ceil(k)
      let n=Math.min(cap,Math.floor(owed.drops[i]));owed.drops[i]-=n
      const sideSign=this.wheelSide[i]
      // Rooster-tail launch scales: upward arc and rearward world-space kick behind the spinning tyre.
      const baseBack=Math.min(4.0*rootK,(1.25+through*.16+slip*.10)*rootK)
      const baseUp=Math.min(4.6*rootK,(1.85+through*.17+slip*.07)*rootK)
      const baseLat=Math.min(2.2,.35+through*.08)*rootK
      byWheel[i]+=n;this.stats.tyreDrops+=n
      while(n-->0){
        // One in four a soft wisp of aerated water, so the tail reads as a continuous plume, not specks.
        const wisp=this.tyreRandom()<.25
        const size=wisp?(.16+.14*this.tyreRandom())*rootK:(.03+.035*this.tyreRandom())*rootK
        const overTop=overTopOut&&this.tyreRandom()<.25
        if(overTop){
          // Water carried up over the exposed upper rim flings up and forward.
          const pa=(-.15+.75*this.tyreRandom())*R*dir
          const pb=Math.max(dy+.05*R,R*(.7+.28*this.tyreRandom()))
          const latOff=sideSign*(W*.32+.08*rootK)+(this.tyreRandom()-.5)*(W*.55)
          const at=this.tyreAt.copy(hub).addScaledVector(f,pa).addScaledVector(u,pb).addScaledVector(side,latOff)
          const vf=dir*speed*(.32+.38*this.tyreRandom())
          const vu=Math.min(3.8*rootK,(1.2+speed*.26)*(.55+.55*this.tyreRandom()))
          const lat=sideSign*(.35+.55*this.tyreRandom())*rootK+(this.tyreRandom()-.5)*.22*speed
          this.sink.tyreDrop(at,lin.x+f.x*vf+u.x*vu+side.x*lat,lin.y+f.y*vf+u.y*vu+side.y*lat+.2,lin.z+f.z*vf+u.z*vu+side.z*lat,size,wisp)
        }else{
          // Rooster tail: rear rising/churning side of the tyre flings droplets up and backward
          // relative to the vehicle and backward in world space, even when the hub is submerged.
          const backOff=rearDist*(.85+.3*this.tyreRandom())
          const upOff=dy+(.04+.24*this.tyreRandom())*R
          const latOff=sideSign*(W*.34+.08*rootK)+(this.tyreRandom()-.5)*(W*.55)
          const at=this.tyreAt.copy(hub).addScaledVector(f,-dir*backOff).addScaledVector(u,upOff).addScaledVector(side,latOff)
          const worldBack=baseBack*(.5+.65*this.tyreRandom())
          const relF=-dir*(Math.max(0,along)+worldBack)
          const vu=baseUp*(.5+.55*this.tyreRandom())
          const lat=sideSign*baseLat*(.4+.8*this.tyreRandom())+(this.tyreRandom()-.5)*.22*speed
          this.sink.tyreDrop(at,lin.x+f.x*relF+u.x*vu+side.x*lat,lin.y+f.y*relF+u.y*vu+side.y*lat+.2,lin.z+f.z*relF+u.z*vu+side.z*lat,size,wisp)
        }
      }
      // The bow of the tyre: water it ploughs into is thrown forward, outward and up from its front.
      const fwd=Math.abs(forward)
      if(fwd>TYRE_BOW_PACE){
        owed.bow[i]+=rate*Math.max(bite,.5)*k*Math.min(2,fwd/7)*.9*dt
        let b=Math.min(cap,Math.floor(owed.bow[i]));owed.bow[i]-=b
        byWheel[i]+=b;this.stats.tyreDrops+=b
        const fs=Math.sign(forward)||1,front=Math.max(h,R*.55)*fs
        while(b-->0){
          const out=(1+fwd*.12*(.6+.8*this.tyreRandom()))*rootK,up=(.8+fwd*.1*(.5+this.tyreRandom()))*rootK
          const at=this.tyreAt.copy(hub).addScaledVector(f,front).addScaledVector(u,dy+.05).addScaledVector(side,sideSign*W*.5)
          const wisp=this.tyreRandom()<.35
          this.sink.tyreDrop(at,lin.x*.55+side.x*sideSign*out+u.x*up,lin.y*.55+side.y*sideSign*out+u.y*up,lin.z*.55+side.z*sideSign*out+u.z*up,wisp?(.18+.16*this.tyreRandom())*rootK:(.03+.04*this.tyreRandom())*rootK,wisp)
        }
      }
    }
  }
  private readonly bubbleCarry=new WeakMap<object,{wheels:Float64Array;hull:number;flank:number}>()
  /**
   * Generic underwater bubble streams for any submerged vehicle (#522): driven purely by the
   * vehicle's wheel contract (`getWaterWheels`), tyre footprint, hull beam, mass and speed
   * (zero vehicle-kind gates). Emits lively wheel plumes behind spinning submerged tyres, hull
   * wake bubbles along the exterior flanks/rear, and air-pocket bursts on water entry.
   */
  vehicleBubbles(
    v:Vehicle,
    dt:number,
    wheelCount:number,
    surface:number,
    pos:{x:number;y:number;z:number},
    vel:{x:number;y:number;z:number},
    crossing:number,
    emit:(x:number,y:number,z:number,count:number,spread:number,radiusScale:number)=>void,
  ):void{
    const stepDt=Math.max(0,Math.min(.1,dt))
    if(stepDt<=0&&crossing<=0)return
    let state=this.bubbleCarry.get(v.body)
    if(!state){state={wheels:new Float64Array(MAX_WATER_WHEELS),hull:0,flank:1};this.bubbleCarry.set(v.body,state)}
    const byWheel=this.stats.bubblesByWheel
    for(let i=0;i<wheelCount;i++)byWheel[i]=0
    const speed=Math.sqrt(vel.x*vel.x+vel.y*vel.y+vel.z*vel.z)
    const massLoad=Math.min(2.4,Math.max(.75,Math.pow(Math.max(10,v.mass)/30,.42)))
    const beam=v.zorbed&&v.zorb.radius>0?v.zorb.radius:this.halfBeam(v)
    // Ensure basis vectors are populated even for wheel-less vehicles (jets, hovercraft, zorbs).
    let f=this.basisF,u=this.basisU,side=this.basisS
    if(wheelCount===0){
      const r=v.body.rotation(),qx=r.x,qy=r.y,qz=r.z,qw=r.w
      const xx=qx*qx,yy=qy*qy,zz=qz*qz,xy=qx*qy,xz=qx*qz,yz=qy*qz,wxq=qw*qx,wyq=qw*qy,wzq=qw*qz
      f=this.basisF.set(-2*(xz+wyq),-2*(yz-wxq),-(1-2*(xx+yy)))
      u=this.basisU.set(2*(xy-wzq),1-2*(xx+zz),2*(yz+wxq))
      side=this.basisS.set(1-2*(yy+zz),2*(xy+wzq),2*(xz-wyq))
    }
    const forward=vel.x*f.x+vel.y*f.y+vel.z*f.z
    const fwdSign=forward<-.25?-1:1
    // 1. Wheel churn bubble streams behind every submerged wheel or track pod.
    for(let i=0;i<wheelCount;i++){
      const R=this.wheelR[i],W=this.wheelW[i]
      const wy=this.wheelY[i]
      const subDepth=THREE.MathUtils.clamp((surface-(wy-R))/(2*R),0,1)
      if(subDepth<=.08){state.wheels[i]=0;continue}
      const footprint=tyreFootprint(R,W)
      const rim=Math.abs(this.wheelRim[i])
      const churn=Math.max(speed,rim*1.15)
      if(churn<.3&&subDepth<.6)continue
      const rate=subDepth*footprint*Math.pow(massLoad,.6)*(.65+Math.min(18,churn)*1.65)
      state.wheels[i]+=rate*stepDt
      const n=Math.min(10,Math.floor(state.wheels[i]))
      if(n<=0)continue
      state.wheels[i]-=n
      const sideSign=this.wheelSide[i]
      const dir=Math.sign(this.wheelRim[i])||fwdSign
      const bx=this.wheelX[i]-f.x*(R*.65*dir)+side.x*(sideSign*W*.42)+u.x*(R*.22)
      const by=wy-f.y*(R*.65*dir)+side.y*(sideSign*W*.42)+u.y*(R*.22)
      const bz=this.wheelZ[i]-f.z*(R*.65*dir)+side.z*(sideSign*W*.42)+u.z*(R*.22)
      const rScale=Math.min(1.85,.95+Math.sqrt(footprint)*.45)
      emit(bx,by,bz,n,.35+R*.5,rScale)
      byWheel[i]+=n
      this.stats.bubbles+=n
    }
    // 2. Entry air-pocket burst and exterior hull wake bubbles (never spawned at cabin centre).
    const hullSub=surface-pos.y
    if(crossing>0&&hullSub>-.4){
      const burst=Math.min(16,Math.round(3+massLoad*(2.5+Math.min(10,crossing)*.75)))
      const rScale=Math.min(2.0,1.0+massLoad*.45)
      const perSide=Math.max(1,Math.ceil(burst*.5))
      const aft=Math.max(.9,beam*.65)
      for(const s of [-1,1]){
        const bx=pos.x+side.x*(s*beam*.85)-f.x*aft
        const by=Math.min(surface-.15,pos.y-.15)
        const bz=pos.z+side.z*(s*beam*.85)-f.z*aft
        emit(bx,by,bz,perSide,Math.max(.7,beam*.75),rScale)
        this.stats.bubbles+=perSide
      }
    }
    if(hullSub>.12){
      const paceRate=speed>.45?(1.8+Math.min(20,speed)*1.55):.65
      const depthGain=THREE.MathUtils.clamp(hullSub/.8,.35,1)
      state.hull+=paceRate*massLoad*depthGain*stepDt
      const n=Math.min(12,Math.floor(state.hull))
      if(n>0){
        state.hull-=n
        state.flank=-state.flank
        const aft=Math.max(1.25,beam*.92)*fwdSign
        const lat=state.flank*beam*.72
        const bx=pos.x-f.x*aft+side.x*lat
        const by=Math.min(surface-.12,pos.y-.1)
        const bz=pos.z-f.z*aft+side.z*lat
        const rScale=Math.min(1.9,1.0+massLoad*.42)
        emit(bx,by,bz,n,Math.max(.8,beam*.85),rScale)
        this.stats.bubbles+=n
      }
    }
  }
}
