import {headlightLevel as vehicleNightAmount} from '../../world/headlightDaylight'
export {vehicleNightAmount}
import {smoothstep} from '../../world/sky/skyMath'
import {caveAccessAt} from '../../world/sky/terminatorNodes'
import {nightUpU, skyAccessLight} from '../../world/terrain/caves/skyAccessNodes'
import {exposedForShown, liveGrade, liveTone, openMinimumTint, type GreyGrade} from '../../world/terrain/caves/skyAccessParams'
import {hotExposureDim,hotExposureNode} from './hotExposure'
import * as T from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import {Fn,If,dot,float,max,mix,normalView,positionViewDirection,positionWorld,renderGroup,uniform,vec3} from 'three/tsl'

/**
 * Calibrated display-space base readability level for vehicles outdoors under Fire's dark cosmic sky (#2125).
 * Calibrated through `exposedForShown` against the active tone map and biome grade so Fire's steep
 * contrast S-curve (`0.82`) never crushes dark vehicle paint, trim, or tyres into a pitch-black void.
 * Strictly unused on non-Fire biomes and inside caves, which keep the original baseline fill unchanged.
 */
export const VEHICLE_NIGHT_FLOOR = 0.058

/**
 * Fire outdoor dusk/night vehicle readability envelope [0..1] (#2125).
 * Strictly `0` on every non-Fire biome (`fireCosmic <= 0`), in bright Fire daylight (`sunY >= 0.42`),
 * and inside caves (`outdoor <= 0`). Ramps smoothly across `sunY` 0.42 -> 0.12 as `post.shadowToe`
 * fades out under Fire's darkened `#1813` cosmic sky vault.
 */
export function fireVehicleDuskReadability(sunY: number, fireCosmic = 0, outdoor = 1): number {
 const cosmic = Number.isFinite(fireCosmic) ? Math.min(1, Math.max(0, fireCosmic)) : 0
 const open = Number.isFinite(outdoor) ? Math.min(1, Math.max(0, outdoor)) : 0
 if (cosmic <= 0 || open <= 0 || !Number.isFinite(sunY)) return 0
 return Math.min(1, cosmic * open * smoothstep(0.42, 0.12, sunY))
}

/** Live Fire-only outdoor fill level for a scene: strictly 0 on non-Fire worlds, caves, and standalone viewers. */
export function vehicleFireFillLevel(scene: T.Scene): number {
 const dusk = Number(scene.userData.vehicleDuskFill ?? 0)
 return Number.isFinite(dusk) ? Math.min(1, Math.max(0, dusk)) : 0
}

/** Pre-exposure linear radiance scale for Fire's outdoor fill, inverted through the live tone map and grade. */
export function vehicleNightFillScale(
 level: number,
 exposure: number,
 grade: GreyGrade = liveGrade,
 toneMap: number = liveTone.map,
): number {
 if (!Number.isFinite(level) || level <= 0) return 0
 const clamped = Math.min(1, level)
 const safeExp = Number.isFinite(exposure) && exposure > 0 ? Math.max(0.05, exposure) : 1
 const baseExposed = exposedForShown(VEHICLE_NIGHT_FLOOR, grade, toneMap)
 return clamped * baseExposed / safeExp
}

/** Pure CPU twin of the Fire outdoor fill (linear RGB radiance before exposure) for deterministic lighting tests (#2125). */
export function vehicleNightFillRadiance(
 paint: readonly [number, number, number],
 up: number,
 edge: number,
 scale: number,
 tint: readonly [number, number, number] = [0.86, 0.98, 1.16],
 openAir = 1,
): [number, number, number] {
 const air = Number.isFinite(openAir) ? Math.min(1, Math.max(0, openAir)) : 0
 if (!(scale > 0) || !Number.isFinite(scale) || air <= 0) return [0, 0, 0]
 const r = Math.max(0, Number.isFinite(paint[0]) ? paint[0] : 0)
 const g = Math.max(0, Number.isFinite(paint[1]) ? paint[1] : 0)
 const b = Math.max(0, Number.isFinite(paint[2]) ? paint[2] : 0)
 const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
 const compress = 0.16 / (lum + 0.12)
 const u = Math.min(1, Math.max(0, Number.isFinite(up) ? up : 0.5))
 const e = Math.min(1, Math.max(0, Number.isFinite(edge) ? edge : 0))
 const dir = (0.58 + 0.72 * u) * 8.2
 const rim = e * e * (0.35 + 0.65 * u) * 1.45
 const k = scale * air
 return [
  ((r * compress + 0.062) * (0.75 + 0.25 * tint[0]) * dir + tint[0] * rim) * k,
  ((g * compress + 0.062) * (0.75 + 0.25 * tint[1]) * dir + tint[1] * rim) * k,
  ((b * compress + 0.062) * (0.75 + 0.25 * tint[2]) * dir + tint[2] * rim) * k,
 ]
}

type SkyLike = T.Object3D & { sunDirection?: { value: T.Vector3 } }
const sceneSkyCache = new WeakMap<T.Scene, SkyLike | null>()
let lastNightScene: T.Scene | null = null
let lastNightFrame = -1
let lastNightValue = 0
let lastFireScene: T.Scene | null = null
let lastFireFrame = -1
const fireFillParams = new T.Vector4()

function sceneSky(scene: T.Scene): SkyLike | null {
 let sky = sceneSkyCache.get(scene)
 if (sky && sky.parent === scene) return sky
 sky = null
 const children = scene.children
 for (let i = 0; i < children.length; i++) {
  if ('sunDirection' in children[i]) { sky = children[i] as SkyLike; break }
 }
 sceneSkyCache.set(scene, sky)
 return sky
}

/** Baseline night readability (headlightLevel): unchanged on every non-Fire biome and inside caves. */
const sharedNight = uniform(0).setGroup(renderGroup).onRenderUpdate(frame => {
 const scene = frame.scene as T.Scene | null | undefined
 const fid = frame.frameId ?? -1
 if (scene === lastNightScene && fid >= 0 && fid === lastNightFrame) return lastNightValue
 lastNightScene = scene ?? null
 lastNightFrame = fid
 lastNightValue = scene ? vehicleNightAmount(scene) : 0
 return lastNightValue
})

/** (scale, tintR, tintG, tintB) for Fire outdoor cosmic-sky fill only; strictly 0 on non-Fire worlds and caves. */
const sharedFireFill = uniform(fireFillParams).setGroup(renderGroup).onRenderUpdate(frame => {
 const scene = frame.scene as T.Scene | null | undefined
 const fid = frame.frameId ?? -1
 if (scene === lastFireScene && fid >= 0 && fid === lastFireFrame) return fireFillParams
 lastFireScene = scene ?? null
 lastFireFrame = fid
 const level = scene ? vehicleFireFillLevel(scene) : 0
 const rawExp = (frame.renderer as { toneMappingExposure?: number } | null)?.toneMappingExposure
 const scale = vehicleNightFillScale(level, rawExp ?? 1)
 const moon = skyAccessLight.moonUp
 return fireFillParams.set(
  scale,
  openMinimumTint(0, moon),
  openMinimumTint(1, moon),
  openMinimumTint(2, moon),
 )
})

const FILL_WEIGHTS = vec3(0.2126, 0.7152, 0.0722)

function nightFill(paint: Node<'vec3'>): Node<'vec3'> {
 return Fn(() => {
  const out=vec3(0).toVar()
  // Baseline vehicle readability: identical to shipped strength on every non-Fire world and inside caves.
  If(sharedNight.greaterThan(.001),()=>{
   const edge=float(1).sub(dot(normalView,positionViewDirection).abs()).toVar()
   const rimNight=edge.mul(edge).mul(sharedNight)
   out.assign(paint.mul(sharedNight.mul(.025)).add(vec3(.009,.012,.018).mul(rimNight)))
  })
  // Fire outdoor dark-cosmic-sky dusk/night fill (#2125): strictly zero outside Fire and attenuated to 0 inside caves.
  If(sharedFireFill.x.greaterThan(1e-5),()=>{
   const openAir=caveAccessAt(positionWorld)
   const paintLum=dot(paint,FILL_WEIGHTS).max(0)
   const softPaint=paint.mul(float(.16).div(paintLum.add(.12))).add(vec3(.062))
   const up=dot(normalView,nightUpU).mul(.5).add(.5).clamp(0,1).toVar()
   const edge=float(1).sub(dot(normalView,positionViewDirection).abs()).toVar()
   const dir=up.mul(.72).add(.58).mul(8.2)
   const rim=edge.mul(edge).mul(up.mul(.65).add(.35)).mul(1.45)
   const tint=sharedFireFill.yzw
   const bodyTint=mix(vec3(1),tint,.25)
   const fireFill=softPaint.mul(bodyTint).mul(dir).add(tint.mul(rim)).mul(sharedFireFill.x).mul(openAir)
   out.assign(max(out,fireFill))
  })
  return out
 })()
}

/** Small art-directed fill keeps paint and tyre edges legible against the night ground, with Fire outdoor balance (#2125). */
export function addNightReadability(root:T.Object3D):void {
 const seen=new Set<T.Material>()
 const decorate=(material:T.Material)=>{
  // A material shared between vehicles (skins/showroom.ts) is decorated once, by the first.
  if(seen.has(material)||material.transparent||(material.userData.sharedShowroom&&material.userData.nightReadable))return
  if(!(material instanceof T.MeshStandardMaterial)&&!(material instanceof T.MeshStandardNodeMaterial))return
  seen.add(material);material.userData.ownNightLook=true;if(material.userData.sharedShowroom)material.userData.nightReadable=true
  if(material instanceof T.MeshStandardNodeMaterial){
   const paint=material.colorNode??uniform(material.color)
   const original=material.emissiveNode??(material.emissiveIntensity!==0?uniform(material.emissive).mul(material.emissiveIntensity):null)
   // New demo visibility aid, not a recovered Unity shader. No extra light or draw.
   const fill=nightFill(paint as Node<'vec3'>)
   material.emissiveNode=original?(original as Node<'vec3'>).mul(hotExposureNode()).add(fill):fill
  }else{
   const original=material.emissive.clone(),before=material.onBeforeRender
   material.onBeforeRender=function(renderer,scene,camera,geometry,object,group){
    before.call(this,renderer,scene,camera,geometry,object,group)
    const sky=sceneSky(scene)
    const dim=sky?hotExposureDim(renderer.toneMappingExposure):1
    this.emissive.setRGB(original.r*dim,original.g*dim,original.b*dim)
    const night=vehicleNightAmount(scene)
    let addR=0,addG=0,addB=0
    if(night>0){const fill=0.018*night;addR=this.color.r*fill;addG=this.color.g*fill;addB=this.color.b*fill}
    const fireLevel=vehicleFireFillLevel(scene)
    if(fireLevel>0){
     const scale=vehicleNightFillScale(fireLevel,renderer.toneMappingExposure)
     const lum=0.2126*this.color.r+0.7152*this.color.g+0.0722*this.color.b
     const k=(0.16/(lum+0.12))*scale*6.5
     const base=0.062*scale*6.5
     addR=Math.max(addR,this.color.r*k+base)
     addG=Math.max(addG,this.color.g*k+base)
     addB=Math.max(addB,this.color.b*k+base)
    }
    this.emissive.r+=addR;this.emissive.g+=addG;this.emissive.b+=addB
   }
  }
 }
 root.traverse(o=>{
  if(!(o instanceof T.Mesh))return
  const mat=o.material
  if(Array.isArray(mat)){
   for(let i=0;i<mat.length;i++)decorate(mat[i])
  }else{
   decorate(mat)
  }
 })
}
