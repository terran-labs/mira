import { softenParticle } from '../../fx/softDepth'
import {applyCurve} from '../../world/curve'
import {hotExposureNode} from '../skins/hotExposure'
import * as T from 'three/webgpu'
import {Fn,If,attribute,cameraPosition,cross,dFdx,dFdy,float,inverseSqrt,max,mix,mrt,positionLocal,positionView,positionWorld,renderGroup,smoothstep,uniform,uv,vec2,vec3,vec4} from 'three/tsl'
import {SHOULDER_TREAD,markAcross,markAlong,markOpacity,markShoulder,nodeOps,unlitShadeNode,type MarkAlpha} from './sprites'
import {groundSeenThroughWaterNode} from '../../world/water/sight'
import {attachWaterHalf,waterHalfWeight} from '../../world/water/sideOfSurface'
import {HeightEnvelope} from '../../world/water/heightEnvelope'
import {markRange} from '../../fx/updateRanges'

/**
 * Where to lay a trail point carried by a rigidly bent vehicle (issue 528). On the round planet
 * (world/curve.ts) a vehicle is drawn rigid about its pivot, keeping its true size, while a
 * ribbon is bent vertex by vertex, which spreads ground distance at height h by (R + h) / R: at
 * 1,031 m on a 770 m planet the jet's wingtip trails were drawn 2.3 wingspans apart. So the
 * point's level offset from the pivot is drawn in by R / (R + h) here, and the bend spreads it
 * back to the wingtip. The pivot's own path is bent exactly as the vehicle is. `invR` is the
 * drawn planet's 1 / R (0 flat, or with rigid bending off: unchanged). Exact to first order in
 * the offset over R; within 1% at a chase camera's distance.
 */
export function trailAnchor(pivot:T.Vector3,point:T.Vector3,invR:number):T.Vector3{
  if(!(invR>0))return point
  const k=1/(1+Math.max(point.y,-0.9/invR)*invR)
  point.x=pivot.x+(point.x-pivot.x)*k
  point.z=pivot.z+(point.z-pivot.z)*k
  return point
}

/** The same shrink for a width laid at height `y` (a facing trail's width is bent with it). */
export function trailWidthAt(width:number,y:number,invR:number):number{
  return invR>0?width/(1+Math.max(y,-0.9/invR)*invR):width
}

/**
 * Anchor a wheel contact point for a rigidly bent vehicle on a round planet (`world.rigidCurve`),
 * the tyre-mark counterpart to `trailAnchor` (#528, #812). Pulls the wheel's level offset from
 * the vehicle pivot inward by `R / (R + y)` so the vertex-bent ribbon lands directly beneath the
 * rigidly drawn tyre at every altitude (for example Alpine snowfields at 250..450 m where
 * `(R + y) / R = 1.33..1.58`). Re-seats `point.y` onto the actual surface at the anchored `(x, z)`
 * so sloped terrain and crests stay flush with the drawn ground, falling back to the contact plane
 * on elevated bridges, decks, and cave floors.
 */
export function markAnchor(
  pivot:T.Vector3,
  point:T.Vector3,
  normal:T.Vector3,
  invR:number,
  surfaceYAt?:(x:number,z:number)=>number,
  origGroundY?:number,
):T.Vector3{
  if(!(invR>0))return point
  const ox=point.x,oy=point.y,oz=point.z
  trailAnchor(pivot,point,invR)
  const dx=point.x-ox,dz=point.z-oz
  if(dx===0&&dz===0)return point
  if(surfaceYAt&&origGroundY!==undefined&&Math.abs(oy-origGroundY)<.25){
    const sy=surfaceYAt(point.x,point.z)
    if(Number.isFinite(sy)){point.y=sy;return point}
  }
  if(normal.y>.25)point.y=oy-(normal.x*dx+normal.z*dz)/normal.y
  return point
}

/** Optional end-`a` weld attributes so consecutive tyre-mark quads share exact seam corners and blend smoothly across surfaces (#812). */
export interface MarkJoin {
  readonly sideA?:T.Vector3
  readonly widthA?:number
  readonly treadA?:number
  readonly tintA?:number
}

/** Run distance written where a mark has not ended (yet): far beyond any end fade. */
export const OPEN_END=1e4
/** A vertex's streamed floats, side by side: position, fxAge (born, life, alpha), fxColor (rgb, tread), fxRun (start, end, and for a tyre mark its tint), then fxSide for a facing trail. */
const POS=0,AGE=3,COLOR=6,RUN=10,TINT=12,SIDE=12

type SkyLike = T.Object3D & { sunDirection?: { value: T.Vector3 } }
const skies = new WeakMap<T.Scene, SkyLike | null>()
/** The scene's sky (the child that carries the sun's direction), cached per scene. */
function sceneSky(scene: T.Scene): SkyLike | null {
  let sky = skies.get(scene)
  if (sky && sky.parent === scene) return sky
  sky = null
  for (const child of scene.children) if ('sunDirection' in child) { sky = child as SkyLike; break }
  skies.set(scene, sky)
  return sky
}
/** A mark's velocity output where the pass has one: zero through the material blend leaves the ground's velocity as it was. */
const KEEP_VELOCITY=mrt({velocity:vec4(0,0,0,1)}).setBlendMode('velocity',new T.BlendMode(T.MaterialBlending))

/** 0 with the sun high or below the horizon, 1 low (under about 15 degrees), eased between: when a rut wall casts shade across its floor. */
export function lowSunShare(sunY: number): number {
  if (!(sunY > 0)) return 0
  const rise = Math.min(1, sunY / .05), high = Math.min(1, Math.max(0, (sunY - .26) / (.64 - .26)))
  return rise * rise * (3 - 2 * rise) * (1 - high * high * (3 - 2 * high))
}

const hermite=(x:any,lo:number,invSpan:number|T.Node<'float'>):T.Node<'float'>=>{
  const s=(lo===0?x:x.sub(lo)).mul(invSpan).clamp(0,1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}
const invHermite=(x:any,hi:number,invSpan:number):T.Node<'float'>=>{
  const diff=float(hi).sub(x)
  const s=(invSpan===1?diff:diff.mul(invSpan)).clamp(0,1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}

/**
 * One global capped quad ring, after VhiclSkidmarks.cs 20-24, 96-195. Two uses:
 *
 * - Tyre marks (`mark` given, see `tyreMarkAlpha`): each quad carries its tone relative to the
 *   ground (a per-channel ratio used for contrast), its tread depth and, per corner, its alpha,
 *   when it was laid and its distance from where the mark began and to where it ended. The
 *   shader turns those into soft edges, soft ends, an ease in behind the tyre (`markEnvelope`)
 *   and a gradual fade over the mark's life, scaled by the `strength`, `softness` and `fadeIn`
 *   uniforms. The result multiplies the lit ground already drawn (see the constructor), so a
 *   mark is always a shade of the ground under it. All per vertex values and arithmetic: one
 *   draw for every mark, no extra pass or target.
 * - Soft additive trails (no `mark`). With `facing`, a trail quad stores the centre line and
 *   the shader turns its width toward the camera every frame (`trail`), so a ribbon seen
 *   almost end-on from a chase camera never flips or vanishes the way one faced once, when it
 *   was laid, does. With `keepLive`, a full ring refuses a new quad instead of taking over a
 *   visible one: a trail is shortened, never cut out from the middle.
 *
 * Quads whose life is over are collapsed to nothing (`expire`), so they cost no fill, and the
 * ring starts again from empty once every quad has expired.
 */
export class RibbonBatch {
  readonly mesh:T.Mesh<T.BufferGeometry,T.MeshBasicNodeMaterial|T.MeshStandardNodeMaterial>
  readonly beyond:T.Mesh<T.BufferGeometry,T.MeshBasicNodeMaterial|T.MeshStandardNodeMaterial>
  /** Set once a frame by the effects update; shared render group, so one copy per pass rather than per mesh. */
  readonly clock=uniform(0).setGroup(renderGroup)
  /** Monotonic snow-refill clock for pressed snow tracks (#1473): advances >= clock in wind/storms. */
  readonly snowClock=uniform(0).setGroup(renderGroup)
  /** 1 when snowfall rim slumping is active on snow marks, 0 for legacy uniform fade (#1473). */
  readonly snowRefill=uniform(1).setGroup(renderGroup)
  /** Tyre marks: multiplies every alpha (markParams.ts). */
  readonly strength=uniform(1)
  /** Tyre marks: share of each side that fades to nothing. */
  readonly softness=uniform(.4)
  /** Seconds a newly laid stretch takes to ease in to full strength: tyre marks, and facing trails. */
  readonly fadeIn=uniform(.35)
  private readonly invFadeIn=uniform(1/.35).setGroup(renderGroup).onRenderUpdate(()=>1/Math.max(this.fadeIn.value,1e-3))
  /** Tyre marks: strength of the lighter shoulder relative to the trough (markParams.ts). */
  readonly shoulder=uniform(1)
  /** Tyre marks that tint: darkening of the shade a rut's sunward wall casts at a low sun (markParams.ts). */
  readonly wallShade=uniform(.14)
  /** The sun's direction and how low it is (lowSunShare), from the scene's sky each frame. */
  private readonly sun=uniform(new T.Vector3(0,1,0)).setGroup(renderGroup).onRenderUpdate((frame,self)=>{const sky=frame.scene?sceneSky(frame.scene as T.Scene):null;const v=(self as unknown as {value:T.Vector3}).value;if(sky?.sunDirection)v.copy(sky.sunDirection.value);return v})
  private readonly lowSun=uniform(0).setGroup(renderGroup).onRenderUpdate(frame=>{const sky=frame.scene?sceneSky(frame.scene as T.Scene):null;return sky?.sunDirection?lowSunShare(sky.sunDirection.value.y):0})
  private cursor=0
  private count=0
  private live=0
  /** Heights the live quads reach: their ends, padded by half their width (a mark's sides, a trail facing the camera). */
  private readonly heights=new HeightEnvelope()
  private oldest=0
  private serial=0
  private readonly expiry:Float64Array
  private readonly quadTint:Float32Array
  private readonly serials:Float64Array
  /** Every vertex's streamed values in one buffer (POS to SIDE): a quad laid, stretched or ended is one upload, not four. */
  private readonly vertices:T.InterleavedBuffer
  /** Floats per vertex: 12, or 16 for a facing trail, whose vertices also carry their direction along the trail and signed half width. */
  private readonly stride:number
  private readonly facing:boolean
  /** Tyre marks carry a tint per vertex (fxRun.z). */
  private readonly marked:boolean
  private readonly keepLive:boolean
  private readonly detachHalf: () => void
  /** Quads still visible. */
  get used(){return this.live}
  /** Quads refused because every one was still visible (keepLive). */
  refused=0
  /**
   * How much of the ring is in use: quads wrap at `span`, not `capacity`, so the draw range (which
   * grows to the furthest quad taken) stays as long as the trails need (issue 650). A new span
   * waits until the ring is empty (`clear`), so no live quad is ever outside it.
   */
  private span:number
  private wantSpan:number
  /** Use the first `quads` of the ring (1 to `capacity`), from the next time it is empty. */
  setSpan(quads:number){
    this.wantSpan=Math.max(1,Math.min(this.capacity,Math.round(quads)))
    if(this.live===0&&this.count===0)this.span=this.wantSpan
  }
  private readonly invCapacity:number
  constructor(readonly capacity:number,mark?:MarkAlpha,additive=false,endFade=1,o:{facing?:boolean;keepLive?:boolean}={}){
    this.invCapacity=1/capacity
    this.keepLive=o.keepLive??false
    this.span=this.wantSpan=capacity
    const g=new T.BufferGeometry(),uvs=new Float32Array(capacity*8),indices=new Uint32Array(capacity*6)
    for(let i=0;i<capacity;i++){
      const u=i*8,k=i*6,v=i*4
      uvs[u]=0;uvs[u+1]=0;uvs[u+2]=1;uvs[u+3]=0;uvs[u+4]=0;uvs[u+5]=1;uvs[u+6]=1;uvs[u+7]=1
      indices[k]=v;indices[k+1]=v+2;indices[k+2]=v+1;indices[k+3]=v+1;indices[k+4]=v+2;indices[k+5]=v+3
    }
    this.expiry=new Float64Array(capacity);this.quadTint=new Float32Array(capacity);this.serials=new Float64Array(capacity)
    // Streamed, to avoid a full upload on every render pass. A run starts open at both ends.
    this.facing=!!o.facing;this.marked=!!mark
    if(this.facing&&this.marked)throw new Error('RibbonBatch: a tyre mark batch cannot face the camera')
    const S=this.stride=this.facing?16:this.marked?13:12,v=new Float32Array(capacity*4*S)
    for(let k=RUN;k<v.length;k+=S){v[k]=OPEN_END;v[k+1]=OPEN_END}
    this.vertices=new T.InterleavedBuffer(v,S).setUsage(T.StreamDrawUsage)
    const at=(size:number,offset:number)=>new T.InterleavedBufferAttribute(this.vertices,size,offset)
    g.setAttribute('position',at(3,POS));g.setAttribute('uv',new T.BufferAttribute(uvs,2));g.setAttribute('fxAge',at(3,AGE));g.setAttribute('fxColor',at(4,COLOR));g.setIndex(new T.BufferAttribute(indices,1));g.setDrawRange(0,0)
    if(mark)g.setAttribute('fxRun',at(3,RUN))
    if(this.facing)g.setAttribute('fxSide',at(4,SIDE))
    // Marks attenuate destination RGB, each channel by its own share, and preserve its alpha on
    // both canvas and HDR targets: out = dst x (1 - src.rgb), so no part of a print is ever
    // brighter than the ground (owner, #426).
    const d=attribute('fxAge','vec3'),age=this.clock.sub(d.x).div(d.y)
    // rgb, and in w how deep a print the ground takes (tyre marks only; see treads.ts).
    const tint=attribute('fxColor','vec4')
    // One material serves both water halves: which half a draw is comes from its mesh
    // (waterHalfWeight 'auto', set by attachWaterHalf), so the far half builds nothing of its own.
    const makeMaterial = () => {
      const m=mark?new T.MeshBasicNodeMaterial({transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,blending:T.CustomBlending,fog:false,toneMapped:false}):new T.MeshBasicNodeMaterial({transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,blending:additive?T.AdditiveBlending:T.NormalBlending})
      m.name=mark?'vehicle-skid-marks':'vehicle-trails'
      if(mark){
        m.blendEquation=T.AddEquation;m.blendSrc=T.ZeroFactor;m.blendDst=T.OneMinusSrcColorFactor
        m.blendEquationAlpha=T.AddEquation;m.blendSrcAlpha=T.ZeroFactor;m.blendDstAlpha=T.OneFactor
        // Velocity keeps the ground's own: where the pass writes velocity, the mark writes zero
        // through the material blend, which leaves dst x (1 - 0) on per-target blending and on
        // shared-blend MRTs alike. Chosen when the material is built for a pass, from the pass's
        // own MRT, as three's NodeMaterial.setup reads it; a pass with no velocity gets none.
        const build=m.setup.bind(m)
        m.setup=(builder:T.NodeBuilder)=>{
          const pass=(builder.renderer as unknown as {getMRT():{has(name:string):boolean}|null}).getMRT()
          m.mrtNode=pass?.has('velocity')?KEEP_VELOCITY:null
          return build(builder)
        }
        m.polygonOffset=true;m.polygonOffsetFactor=-1;m.polygonOffsetUnits=-4
        const r=attribute('fxRun','vec3'),tintMode=r.z
        // Evaluate quad view distance and far fade in the vertex stage to skip per-fragment sqrt and smoothstep.
        const vRibbonDistFar=Fn(()=>{
          const d2=positionView.dot(positionView).toVar()
          const out=vec2(160,0).toVar()
          If(d2.lessThan(25600),()=>{
            const viewDistV=d2.sqrt().toVar()
            const farV=float(1).toVar()
            If(viewDistV.greaterThan(70),()=>{
              farV.assign(invHermite(viewDistV,160,1/90))
            })
            out.assign(vec2(viewDistV,farV))
          })
          return out
        })().toVarying('vRibbonDist')
        const viewDist=vRibbonDistFar.x
        const far=vRibbonDistFar.y
        // What reaches the camera of anything painted on the ground here: all of it in air; under
        // water what the haze leaves of the bed itself (sight.ts). Without it a mark darkened the
        // water's haze, not the bed: charcoal stripes out through the distance (issue 331).
        const seen=far.mul(groundSeenThroughWaterNode()).mul(waterHalfWeight(positionWorld,'auto'))
        // Pass `seen` as an explicit Fn parameter so node graph traversals inspect waterSightNodes
        // while wrong water-half and >160 m faded quads still skip tread pattern, markAlong/Across/Shoulder.
        m.colorNode=Fn(([s]:[any])=>{
          // Per channel share of the ground's light taken away, 0 to 1.
          const take=vec3(0).toVar()
          If(s.greaterThan(0.001),()=>{
            // Affine clock blend: exact wall clock on non-snow (tintMode=0), exact snow-refill clock
            // on pressed snow (tintMode=1), and exact linear age blend across rock<->snow seam quads.
            const effSnowClock=max(this.clock,this.snowClock)
            const markClock=this.clock.add(effSnowClock.sub(this.clock).mul(tintMode))
            const markAge=markClock.sub(d.x).div(d.y).toVar()
            const arrive=markClock.sub(d.x).mul(this.invFadeIn).clamp(0,1)
            const along=markAlong(nodeOps,r.x,r.y,markAge,endFade,arrive)
            const body=markOpacity(nodeOps,d.z,this.strength).mul(along).toVar()
            // Skip tread pattern, shoulder rim, and across math on faded-out mark ends.
            If(body.greaterThan(0.001),()=>{
              const u=uv().toVar()
              // Raised snow rims and sharp inner-wall shadows slump first (age 0.12..0.58) before
              // the trough fills completely by age 1.0, matching snowIndents.ts (#1473).
              const rimSlump=float(1).sub(smoothstep(0.12,0.58,markAge))
              const rimKeep=mix(float(1),rimSlump,tintMode.mul(this.snowRefill).clamp(0,1)).toVar()
              // A mark that tints is crisp when fresh and softens as it ages (issue 511), and every
              // mark softens its outer shoulders toward 0.5 across its leading and trailing ends so
              // wide snow ruts taper smoothly instead of starting or ending as a flat rectangle (#812).
              const endTaper=smoothstep(float(0),float(endFade),r.x).mul(smoothstep(float(0),float(endFade),r.y))
              const snowSoftHi=mix(this.softness.mul(1.25),this.softness.mul(1.38),this.snowRefill).min(.5)
              const baseSoft=tintMode.greaterThan(0).select(tintMode.mix(this.softness,markAge.clamp(0,1).mix(this.softness.mul(.55),snowSoftHi)),this.softness)
              const soft=endTaper.mix(float(.5),baseSoft).toVar()
              const filtered=float(.7).toVar()
              const rim=float(0).toVar()
              const wall=float(0).toVar()
              // Beyond 70 m the tread pattern blends fully to 0.7 and the displaced rim is gone.
              // Within 20 m (~60% of visible tracks), fade70 == 0: skip Hermite and blend mix.
              If(viewDist.lessThan(70),()=>{
                const fade70=float(0).toVar()
                If(viewDist.greaterThan(20),()=>{
                  fade70.assign(hermite(viewDist,20,0.02))
                })
                const pattern=mark(u.x,u.y,tint.w,viewDist,tintMode)
                filtered.assign(fade70.greaterThan(0).select(fade70.mix(pattern,float(.7)),pattern))
                rim.assign(body.mul(markShoulder(nodeOps,u.x,soft)).mul(tint.w.min(SHOULDER_TREAD)).mul(this.shoulder).mul(rimKeep).mul(float(1).sub(fade70)).clamp(0,1).mul(s))
                // At a low sun the rut's sunward wall shades a thin band of its floor (marks that
                // tint only). Which side is sunward: the world direction of increasing u, from
                // screen derivatives (dP/du up to a positive scale, signed by the uv Jacobian).
                If(tintMode.mul(this.lowSun).mul(this.wallShade).mul(rimKeep).greaterThan(0.001),()=>{
                  const px=dFdx(positionWorld),py=dFdy(positionWorld),ux=dFdx(u.x),uy=dFdy(u.x),vx=dFdx(u.y),vy=dFdy(u.y)
                  const toward=px.mul(vy).sub(py.mul(vx)).xz.dot(this.sun.xz).mul(ux.mul(vy).sub(uy.mul(vx)))
                  const x=toward.greaterThan(0).select(float(1).sub(u.x),u.x)
                  const band=smoothstep(soft.mul(.45),soft.mul(.8),x).mul(float(1).sub(smoothstep(soft.mul(.95),soft.mul(1.5),x)))
                  wall.assign(body.mul(band).mul(this.wallShade).mul(this.lowSun).mul(tintMode).mul(rimKeep).mul(float(1).sub(fade70)).mul(s))
                })
              })
              const amount=body.mul(markAcross(nodeOps,u.x,soft)).mul(filtered).clamp(0,1).mul(s)
              // As shipped (tint 0): an even shade of the receiving pixel by the tone's contrast,
              // pale frost included; the rim reduces that darkening.
              const contrast=tint.xyz.sub(1).abs().dot(vec3(.2126,.7152,.0722)).clamp(0,1)
              const even=amount.sub(rim).max(0).mul(contrast).clamp(0,1)
              // Tinting: each channel darkened by its own ratio, so a cool cast reads blue grey;
              // a ratio above 1 takes nothing. The rim stays undarkened snow; the wall adds shade.
              const own=vec3(1).sub(tint.xyz).max(0).mul(amount.sub(rim).max(0)).add(wall).clamp(0,1)
              take.assign(tintMode.greaterThan(0).select(own.mul(tintMode).add(vec3(even).mul(float(1).sub(tintMode))),vec3(even)))
            })
          })
          // A neutral RGB fragment could still write velocity in the main MRT.
          take.x.max(take.y).max(take.z).lessThanEqual(.001).discard()
          return vec4(take,1)
        })(seen)
        m.opacityNode=float(1)
        applyCurve(m)
      }else{
        const trailAge=age.toVar()
        const trailAlive=trailAge.lessThan(1).and(d.z.greaterThan(0.001)).toVar()
        if(this.facing){
          const s=attribute('fxSide','vec4')
          // Collapse expired/invisible facing-trail quads to their centerline and skip cross + inverseSqrt.
          m.positionNode=Fn(()=>{
            const pos=positionLocal.toVar()
            If(trailAlive,()=>{
              const across3=cross(s.xyz,cameraPosition.sub(positionLocal)).toVar()
              pos.assign(positionLocal.add(across3.mul(inverseSqrt(max(across3.dot(across3),1e-10))).mul(s.w)))
            })
            return pos
          })()
        }
        // Pack per-vertex colour and life fade in one guarded varying so expired ring slots skip
        // exposure/unlit lighting ALU and trail fragments only evaluate across^2 * waterHalf.
        const vTrail=Fn(()=>{
          const out=vec4(0,0,0,0).toVar()
          If(trailAlive,()=>{
            const lifeFade=float(1).toVar()
            if(additive){
              lifeFade.assign(invHermite(trailAge,1,1))
            }else{
              If(trailAge.greaterThan(0.65),()=>{ lifeFade.assign(invHermite(trailAge,1,1/0.35)) })
            }
            const a=d.z.mul(lifeFade).toVar()
            if(this.facing){
              const elapsed=this.clock.sub(d.x).toVar()
              If(elapsed.lessThan(this.fadeIn),()=>{ a.mulAssign(hermite(elapsed,0,this.invFadeIn)) })
            }
            out.assign(vec4(tint.xyz.mul(additive?hotExposureNode():unlitShadeNode()),a))
          })
          return out
        })().toVarying('vTrail')
        m.colorNode=vTrail.xyz
        const across0=float(1).sub(uv().x.sub(.5).abs().mul(2)).toVar()
        const across=across0.mul(across0)
        // Skip 10-wave-sine waterHalfWeight on transparent/expired trail pixels.
        m.opacityNode=Fn(()=>{
          const out=float(0).toVar()
          const base=vTrail.w.mul(across).toVar()
          If(base.greaterThan(0.001),()=>{
            out.assign(base.mul(waterHalfWeight(positionWorld,'auto')))
          })
          return out
        })()
        softenParticle(m, .12)
      }
      return m
    }
    const baseOrder = additive ? 2 : 1
    this.mesh=new T.Mesh(g,makeMaterial());this.mesh.frustumCulled=false;this.mesh.renderOrder=baseOrder
    this.beyond=new T.Mesh(g,this.mesh.material)
    // The far-side clone is skipped while the camera and every live quad are on one side of the sea (heights).
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, baseOrder, undefined, this.heights.extent(this.clock))
    // For checks and tools that measure what the batch draws.
    this.mesh.userData.ribbon=this
  }
  /** A trail quad: one alpha for the whole quad. */
  add(a:T.Vector3,b:T.Vector3,side:T.Vector3,width:number,life:number,alpha:number,color:T.Color,tread=1){
    return this.mark(a,b,side,width,life,alpha,alpha,color,color,tread)
  }
  /**
   * A tyre mark quad from `a` to `b`. `alphaA` and `alphaB`, and `colorA` and `colorB`, are
   * the alpha and tint at each end, so a mark strengthens, weakens and changes colour smoothly
   * where the ground does; `startA` and `startB` the metres from where this mark began, and
   * `bornA` the clock time end `a` was laid (end `b` is laid now). `into`, an id from an
   * earlier call, rewrites that quad in place instead of taking a new one: the emitter keeps
   * one live quad per wheel from its last committed point to the tyre and stretches it every
   * frame. A quad since reused by the ring is not touched; a new one is taken instead.
   * Returns an id for `endAt` and `into`, or -1 if the quad was refused.
   */
  /** Active clock for a mark vertex/quad with snow tint weight `tint` in [0, 1]. */
  private clockFor(tint:number):number{
    const c=this.clock.value
    if(!this.marked||!(tint>0))return c
    const s=this.snowClock.value>c?this.snowClock.value:c
    return c+(s-c)*(tint>1?1:tint)
  }
  mark(a:T.Vector3,b:T.Vector3,side:T.Vector3,width:number,life:number,alphaA:number,alphaB:number,colorA:T.Color,colorB:T.Color,tread=1,startA=OPEN_END,startB=OPEN_END,bornA?:number,into=-1,tint=0,join?:MarkJoin):number{
    const sA=join?.sideA??side
    const widthA=join?.widthA??width
    const treadA=join?.treadA??tread
    const kB=tint>0?Math.min(1,tint):0
    const rawA=join?.tintA
    const kA=rawA!==undefined?(rawA>0?Math.min(1,rawA):0):kB
    const bornAVal=bornA!==undefined?bornA:this.clockFor(kA)
    if(!Number.isFinite(a.x+a.y+a.z+b.x+b.y+b.z+side.x+side.y+side.z+sA.x+sA.y+sA.z+width+widthA+life+alphaA+alphaB+bornAVal+tread+treadA)||a.distanceToSquared(b)>900||!(life>0))return -1
    const i=this.take(into)
    if(i===-1)return -1
    const serial=this.takenSerial
    const halfA=widthA*.5,halfB=width*.5,nowB=this.clockFor(kB),wallNow=this.clock.value
    const v=this.vertices.array as Float32Array,S=this.stride,q=i*4*S
    const axH=sA.x*halfA,ayH=sA.y*halfA,azH=sA.z*halfA
    const bxH=side.x*halfB,byH=side.y*halfB,bzH=side.z*halfB
    // Corners a+sideA, a-sideA, b+sideB, b-sideB; end a laid at bornAVal, end b now.
    this.corner(v,q,a.x+axH,a.y+ayH,a.z+azH,bornAVal,life,alphaA,colorA,treadA)
    this.corner(v,q+S,a.x-axH,a.y-ayH,a.z-azH,bornAVal,life,alphaA,colorA,treadA)
    this.corner(v,q+2*S,b.x+bxH,b.y+byH,b.z+bzH,nowB,life,alphaB,colorB,tread)
    this.corner(v,q+3*S,b.x-bxH,b.y-byH,b.z-bzH,nowB,life,alphaB,colorB,tread)
    v[q+RUN]=startA;v[q+RUN+1]=OPEN_END;v[q+S+RUN]=startA;v[q+S+RUN+1]=OPEN_END
    v[q+2*S+RUN]=startB;v[q+2*S+RUN+1]=OPEN_END;v[q+3*S+RUN]=startB;v[q+3*S+RUN+1]=OPEN_END
    if(this.marked){
      v[q+TINT]=kA;v[q+S+TINT]=kA;v[q+2*S+TINT]=kB;v[q+3*S+TINT]=kB
    }
    this.quadTint[i]=this.marked?kB:0
    this.expiry[i]=nowB+life
    const maxHalf=halfA>halfB?halfA:halfB
    this.heights.add(Math.min(a.y,b.y)-maxHalf,Math.max(a.y,b.y)+maxHalf,wallNow+life,wallNow)
    // Neighbouring quads share one range, so a frame's quads are one upload (fx/updateRanges.ts).
    markRange(this.vertices,q,4*S);this.vertices.needsUpdate=true
    this.mesh.geometry.setDrawRange(0,this.count*6);this.mesh.visible=true
    return i+this.capacity*serial
  }
  /**
   * The slot for a quad: `into`'s own while it is live, else the next in the ring. A full ring
   * overwrites its oldest quad, still live or not, unless the batch keeps live quads: then the
   * new quad is refused (-1).
   */
  private takenSerial=0
  private take(into:number):number{
    const own=this.slotOf(into)
    if(own>=0){this.takenSerial=this.serials[own];return own}
    const cap=this.span
    if(this.live===cap&&this.keepLive){this.refused++;return -1}
    const i=this.cursor
    let next=i+1;if(next===cap)next=0
    this.cursor=next
    if(this.count<cap)this.count++
    if(this.live===cap){let o=this.oldest+1;if(o===cap)o=0;this.oldest=o}
    else this.live++
    this.takenSerial=this.serials[i]=++this.serial
    return i
  }
  /**
   * A facing trail quad (batch made with `facing`) along the centre line from `a`, laid at clock
   * time `bornA` with alpha `alphaA`, to `b`, laid now with `alphaB`. `into` rewrites that quad
   * in place while it is live: the emitter stretches its newest quad to the wingtip every frame
   * and starts the next one at each emission, so the trail's head glides instead of stepping.
   * Returns an id for `into`, or -1 if the quad was refused.
   */
  trail(a:T.Vector3,bornA:number,alphaA:number,b:T.Vector3,alphaB:number,width:number,life:number,color:T.Color,into=-1):number{
    if(!this.facing||!Number.isFinite(a.x+a.y+a.z+b.x+b.y+b.z+width+life+alphaA+alphaB+bornA)||a.distanceToSquared(b)>900||!(life>0))return -1
    const i=this.take(into)
    if(i===-1)return -1
    const serial=this.takenSerial,now=this.clock.value,half=width*.5
    let ax=b.x-a.x,ay=b.y-a.y,az=b.z-a.z
    const l=Math.sqrt(ax*ax+ay*ay+az*az)
    if(l>1e-6){const invL=1/l;ax*=invL;ay*=invL;az*=invL}else{ax=0;ay=0;az=1}
    const v=this.vertices.array as Float32Array,S=this.stride,q=i*4*S
    // Corners on the centre line (the shader pushes them out by fxSide): a twice, then b twice.
    this.corner(v,q,a.x,a.y,a.z,bornA,life,alphaA,color,1);this.sideAt(v,q,ax,ay,az,half)
    this.corner(v,q+S,a.x,a.y,a.z,bornA,life,alphaA,color,1);this.sideAt(v,q+S,ax,ay,az,-half)
    this.corner(v,q+2*S,b.x,b.y,b.z,now,life,alphaB,color,1);this.sideAt(v,q+2*S,ax,ay,az,half)
    this.corner(v,q+3*S,b.x,b.y,b.z,now,life,alphaB,color,1);this.sideAt(v,q+3*S,ax,ay,az,-half)
    this.expiry[i]=now+life
    this.heights.add(Math.min(a.y,b.y)-half,Math.max(a.y,b.y)+half,now+life,now)
    markRange(this.vertices,q,4*S);this.vertices.needsUpdate=true
    this.mesh.geometry.setDrawRange(0,this.count*6);this.mesh.visible=true
    return i+this.capacity*serial
  }
  /** One vertex's position, fxAge and fxColor, at float `o` of `v`. */
  private corner(v:Float32Array,o:number,x:number,y:number,z:number,born:number,life:number,alpha:number,c:T.Color,tread:number){
    v[o+POS]=x;v[o+POS+1]=y;v[o+POS+2]=z
    v[o+AGE]=born;v[o+AGE+1]=life;v[o+AGE+2]=alpha
    v[o+COLOR]=c.r;v[o+COLOR+1]=c.g;v[o+COLOR+2]=c.b;v[o+COLOR+3]=tread
  }
  /** A facing trail vertex's direction along the trail and signed half width. */
  private sideAt(v:Float32Array,o:number,x:number,y:number,z:number,half:number){v[o+SIDE]=x;v[o+SIDE+1]=y;v[o+SIDE+2]=z;v[o+SIDE+3]=half}
  /** The ring slot of quad `id`, or -1 if it is none or has since been reused. */
  private slotOf(id:number){
    if(id<0)return -1
    const i=id%this.capacity
    return this.serials[i]===(id-i)*this.invCapacity&&this.expiry[i]>this.clockFor(this.quadTint[i])?i:-1
  }
  /**
   * A mark ended: give quad `id` its distance to the end at each end, `endA` and `endB` metres,
   * so it fades out there. Does nothing if the quad has since been reused.
   */
  endAt(id:number,endA:number,endB:number){
    const i=this.slotOf(id)
    if(i<0)return
    const v=this.vertices.array as Float32Array,S=this.stride,q=i*4*S
    v[q+RUN+1]=endA;v[q+S+RUN+1]=endA;v[q+2*S+RUN+1]=endB;v[q+3*S+RUN+1]=endB
    markRange(this.vertices,q,4*S);this.vertices.needsUpdate=true
  }
  /**
   * Collapse quads whose life is over, oldest first, so they draw nothing. A quad that outlives
   * an older one waits for it; lives differ by surface, so a few faded quads may be kept a
   * little longer than they need. Once none is left, the ring starts again from empty.
   */
  expire(){
    if(this.live===0){if(this.count>0)this.clear();this.settle();return}
    const cap=this.span
    let changed=false
    while(this.live>0&&this.expiry[this.oldest]<=this.clockFor(this.quadTint[this.oldest])){
      const i=this.oldest
      this.collapse(i);changed=true
      let next=i+1;if(next===cap)next=0
      this.oldest=next;this.live--
    }
    if(changed&&this.live>0)this.vertices.needsUpdate=true
    if(this.live===0&&this.count>0)this.clear()
    this.settle()
  }
  /** Put a quad's corners onto its first one: it draws nothing. */
  private collapse(i:number){
    const a=this.vertices.array as Float32Array,S=this.stride,base=i*4*S
    const x0=a[base+POS],y0=a[base+POS+1],z0=a[base+POS+2]
    for(let k=1;k<4;k++){const o=base+k*S+POS;a[o]=x0;a[o+1]=y0;a[o+2]=z0}
    markRange(this.vertices,base,4*S)
  }
  /** Take away the quads whose place is `gone`, as the ground there moved (#1508). The others live on; expire() frees these in their turn. */
  drop(gone:(x:number,z:number)=>boolean){
    const now=this.clock.value,a=this.vertices.array as Float32Array,S=this.stride*4
    for(let i=0;i<this.count;i++){
      if(this.expiry[i]<=now||!gone(a[i*S+POS],a[i*S+POS+2]))continue
      this.expiry[i]=-Infinity
      this.collapse(i);this.vertices.needsUpdate=true
    }
  }
  /**
   * Once a frame, from expire(), before anything is drawn: an empty batch (nothing emitted, or
   * everything expired and cleared) is hidden, so it costs no draw call in any pass; one with
   * quads is shown with its full range (restored if a warm-up's undo zeroed it). A batch the gear
   * warm-up has exposed for a warm draw (three vertices in an empty batch, gear/warm.ts) is
   * left as it is: its pipelines are built there and in covered entry (EffectWorld).
   */
  private settle(){
    const g=this.mesh.geometry,want=this.count*6
    if(this.count>0){
      if(g.drawRange.count!==want)g.setDrawRange(0,want)
      if(!this.mesh.visible)this.mesh.visible=true
    }else if(g.drawRange.count===0&&this.mesh.visible)this.mesh.visible=false
  }
  /**
   * Move every stored quad by (dx, dz), for a world seam (see ParticleBatch.shift for why the
   * buffer is rewritten rather than offset by a uniform). Rewrites positions in place and
   * uploads the buffer once.
   */
  shift(dx:number,dz:number){
    if(!Number.isFinite(dx)||!Number.isFinite(dz)||(dx===0&&dz===0))return
    const a=this.vertices.array as Float32Array
    for(let i=POS;i<a.length;i+=this.stride){a[i]+=dx;a[i+2]+=dz}
    // One range over the whole buffer. Emits later this frame add their own small ranges, which
    // overlap it harmlessly; replacing it would upload only those and lose the shift.
    this.vertices.clearUpdateRanges();this.vertices.addUpdateRange(0,a.length);this.vertices.needsUpdate=true
  }
  clear(){
    this.heights.clear()
    this.count=this.cursor=this.live=this.oldest=0;this.mesh.geometry.setDrawRange(0,0)
    this.span=this.wantSpan
    this.vertices.clearUpdateRanges()
  }
  dispose(){this.detachHalf();this.beyond.dispose();(this.beyond.material as T.Material).dispose();this.mesh.removeFromParent();this.mesh.dispose();this.mesh.geometry.dispose();this.mesh.material.dispose()}
}
