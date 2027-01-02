import {headlightLevel as vehicleNightAmount} from '../../world/headlightDaylight'
export {vehicleNightAmount}
import {smoothstep} from '../../world/sky/skyMath'
import {nightUpU, skyAccessLight} from '../../world/terrain/caves/skyAccessNodes'
import {exposedForShown, liveGrade, liveTone, openMinimumTint, type GreyGrade} from '../../world/terrain/caves/skyAccessParams'
import {hotExposureDim,hotExposureNode} from './hotExposure'
import * as T from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import {Fn,If,dot,float,mix,normalView,positionViewDirection,renderGroup,uniform,vec3} from 'three/tsl'

/**
 * Calibrated display-space base readability level for vehicles in dusk, night, and deep caves (#2125).
 * Calibrated through `exposedForShown` against the active tone map and biome grade so Fire's steep
 * contrast S-curve (`0.82`) never crushes dark vehicle paint, trim, or tyres into a pitch-black void
 * while non-Fire biomes stay balanced and bright paints never glow.
 */
export const VEHICLE_NIGHT_FLOOR = 0.068

/**
 * Effective dusk/night readability envelope for vehicles [0..1] (#2125).
 * On standard atmospheric biomes, follows `headlightLevel` (0 in bright daylight and golden hour,
 * ramping smoothly across twilight and full night). On Fire (`fireCosmic > 0`), the dark cosmic sky
 * vault strips upper and lower IBL specular even while the sun sits low above the horizon and
 * `post.shadowToe` fades out, so vehicle fill blends in smoothly across `sunY` 0.42 -> 0.16.
 */
export function vehicleDuskReadability(headlightLevel: number, sunY: number, fireCosmic = 0): number {
 const hl = Number.isFinite(headlightLevel) ? Math.min(1, Math.max(0, headlightLevel)) : 0
 const cosmic = Number.isFinite(fireCosmic) ? Math.min(1, Math.max(0, fireCosmic)) : 0
 const fireDusk = cosmic > 0 && Number.isFinite(sunY) ? cosmic * smoothstep(0.42, 0.16, sunY) * 0.85 : 0
 return Math.min(1, Math.max(hl, fireDusk))
}

/** Live readability level for a scene: 0 in bright daylight and in standalone viewers without Environment. */
export function vehicleReadabilityLevel(scene: T.Scene): number {
 const hl = vehicleNightAmount(scene)
 const dusk = Number(scene.userData.vehicleDuskFill ?? 0)
 return Math.min(1, Math.max(Number.isFinite(hl) ? hl : 0, Number.isFinite(dusk) ? dusk : 0))
}

/** Pre-exposure linear radiance scale for `nightFill`, inverted through the live tone map and grade. */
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

/** Pure CPU twin of `nightFill` (linear RGB radiance before exposure) for deterministic lighting tests (#2125). */
export function vehicleNightFillRadiance(
 paint: readonly [number, number, number],
 up: number,
 edge: number,
 scale: number,
 tint: readonly [number, number, number] = [0.86, 0.98, 1.16],
): [number, number, number] {
 if (!(scale > 0) || !Number.isFinite(scale)) return [0, 0, 0]
 const r = Math.max(0, Number.isFinite(paint[0]) ? paint[0] : 0)
 const g = Math.max(0, Number.isFinite(paint[1]) ? paint[1] : 0)
 const b = Math.max(0, Number.isFinite(paint[2]) ? paint[2] : 0)
 const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
 const compress = 0.16 / (lum + 0.12)
 const u = Math.min(1, Math.max(0, Number.isFinite(up) ? up : 0.5))
 const e = Math.min(1, Math.max(0, Number.isFinite(edge) ? edge : 0))
 const dir = (0.58 + 0.72 * u) * 8.2
 const rim = e * e * (0.35 + 0.65 * u) * 1.45
 return [
  ((r * compress + 0.062) * (0.75 + 0.25 * tint[0]) * dir + tint[0] * rim) * scale,
  ((g * compress + 0.062) * (0.75 + 0.25 * tint[1]) * dir + tint[1] * rim) * scale,
  ((b * compress + 0.062) * (0.75 + 0.25 * tint[2]) * dir + tint[2] * rim) * scale,
 ]
}

type SkyLike = T.Object3D & { sunDirection?: { value: T.Vector3 } }
const sceneSkyCache = new WeakMap<T.Scene, SkyLike | null>()
let lastFillScene: T.Scene | null = null
let lastFillFrame = -1
const fillParamsValue = new T.Vector4()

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

/** (scale, tintR, tintG, tintB) computed once per frame per scene. */
const sharedFill = uniform(fillParamsValue).setGroup(renderGroup).onRenderUpdate(frame => {
 const scene = frame.scene as T.Scene | null | undefined
 const fid = frame.frameId ?? -1
 if (scene === lastFillScene && fid >= 0 && fid === lastFillFrame) return fillParamsValue
 lastFillScene = scene ?? null
 lastFillFrame = fid
 const level = scene ? vehicleReadabilityLevel(scene) : 0
 const rawExp = (frame.renderer as { toneMappingExposure?: number } | null)?.toneMappingExposure
 const scale = vehicleNightFillScale(level, rawExp ?? 1)
 const moon = skyAccessLight.moonUp
 return fillParamsValue.set(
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
  // Uniform guard skips paint re-evaluation, normal/view dots, and rim shading in daylight.
  If(sharedFill.x.greaterThan(1e-5),()=>{
   const paintLum=dot(paint,FILL_WEIGHTS).max(0)
   const softPaint=paint.mul(float(.16).div(paintLum.add(.12))).add(vec3(.062))
   const up=dot(normalView,nightUpU).mul(.5).add(.5).clamp(0,1).toVar()
   const edge=float(1).sub(dot(normalView,positionViewDirection).abs()).toVar()
   const dir=up.mul(.72).add(.58).mul(8.2)
   const rim=edge.mul(edge).mul(up.mul(.65).add(.35)).mul(1.45)
   const tint=sharedFill.yzw
   const bodyTint=mix(vec3(1),tint,.25)
   out.assign(softPaint.mul(bodyTint).mul(dir).add(tint.mul(rim)).mul(sharedFill.x))
  })
  return out
 })()
}

/** Coherent sky/rim readability fill keeps vehicle body planes, trim, and tyres legible at dusk and night. */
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
    const level=vehicleReadabilityLevel(scene)
    if(level>0){
     const scale=vehicleNightFillScale(level,renderer.toneMappingExposure)
     const lum=0.2126*this.color.r+0.7152*this.color.g+0.0722*this.color.b
     const k=(0.16/(lum+0.12))*scale*6.5
     const base=0.062*scale*6.5
     this.emissive.r+=this.color.r*k+base
     this.emissive.g+=this.color.g*k+base
     this.emissive.b+=this.color.b*k+base
    }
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
