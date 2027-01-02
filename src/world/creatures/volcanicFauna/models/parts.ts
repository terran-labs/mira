import * as THREE from 'three/webgpu'
import {
  attribute, bumpMap, cameraProjectionMatrix, cameraViewMatrix, dFdx, dFdy, float, fwidth, materialColor, mix,
  positionGeometry, positionWorld, screenSize, smoothstep, texture, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { hotExposureNode } from '../../../../vehicles/skins/hotExposure'
import { nightVisNode } from '../../../terrain/bioGlow'
import { fireLight } from '../../fireLight'
import { joint, materials, Sculpt, type Coat } from '../../worldFauna/sculpt'
import { PLATE_U } from './pillowBasalt'

// A pixel can miss the entire incandescent strip (#1318). The plate carries
// distance from its edge and integrated light per unit length in metres.
// Widen in the surface, not along the normal or into the animal's outline.
function plateField(skin: THREE.MeshStandardNodeMaterial, scale: THREE.Node<'float'>) {
  const field = uv()
  const plate = field.x.lessThan(PLATE_U + .5)
  // Same projection from under the shell as the sculpt used for its grain.
  // Do this before skinning and interpolation. Other parts keep their UVs.
  const { x, y, z } = positionGeometry
  const grain = vec2(x.mul(29).add(z.mul(7)), z.mul(10).sub(x.mul(3))).mul(float(1.6).div(y.add(.6).max(.01)))
  // Pack both coordinate pairs together and pass RGB without a redundant
  // alpha. Extra interpolants change the rounding on the fine moth veins.
  const local = varying(vec4(plate.select(grain,field),field))
  skin.vertexColors = false
  if (skin.bumpMap) skin.normalNode = bumpMap(texture(skin.bumpMap,local.xy).r,float(skin.bumpScale))

  const pixel = pixelSize(scale), seam = local.zw
  // Towards the rim of the shell the plates turn away, and one pixel spans far more of them
  // than one seen square on (#2119). How much is what the distance from the seam changes by.
  const spans = vec2(dFdx(seam.x),dFdy(seam.x)).length().max(pixel)
  return { pixel, spans, seam, coat: materialColor.context({ getUV: () => local.xy }) }
}

/** How much of an animal one pixel covers, in metres of its own model. */
function pixelSize(scale: THREE.Node<'float'>) {
  const focal = cameraProjectionMatrix.mul(vec4(0,1,0,0)).y.mul(screenSize.y).mul(.5)
  // The coat already has world position for its lighting. Reuse it to
  // measure depth without sending a second position to the phone.
  const depth = cameraViewMatrix.mul(vec4(positionWorld,1)).z.negate()
  return depth.div(focal.mul(scale).max(.001))
}

export function seamLight(paint: THREE.Node<'float'>, pixel: THREE.Node<'float'>, field: THREE.Node<'vec2'> = uv(), wide = 2.5) {
  // Two sloping banks share the line. Allow for the foreshortening of
  // the crown, then pay for every extra pixel out of the same light.
  // Once the lip is subpixel, a hot junction can fit between samples
  // along the bank as well as across it. Spread the same light over a
  // broader footprint there, without widening the close model.
  const radius = pixel.mul(mix(float(1.5),float(wide),smoothstep(.008,.012,pixel))).max(.001)
  // A one-pixel transition centred on the radius preserves the area.
  const half = pixel.mul(.5)
  const edge = smoothstep(radius.sub(half),radius.add(half),field.x.sub(PLATE_U))
  const coverage = edge.oneMinus().mul(field.y.div(radius))
  // Leave the modelled lip alone while it covers several samples.
  return field.x.lessThan(PLATE_U + .5).select(mix(paint,coverage,smoothstep(.005,.01,pixel)),paint)
}

/**
 * The painted lip by day (#2119). Under two pixels wide it is hit here and missed there, and its orange comes and goes. From there on
 * the seam takes the cold tone of the plate, with as much orange over the pixels beside it as the lip had.
 */
export function seamPaint(tint: THREE.Node<'vec3'>, pixel: THREE.Node<'float'>, field: THREE.Node<'vec2'> = uv()) {
  const cold = mix(tint,vec3(.04,.034,.037),smoothstep(.02,.2,tint.r.sub(tint.b)))
  // The lip's colour fades inwards more slowly than its light does: half as wide again.
  const far = cold.add(vec3(.92,.19,.015).mul(seamLight(float(0),pixel,field,1.5).mul(1.5)))
  return field.x.lessThan(PLATE_U + .5).select(mix(tint,far,smoothstep(.01,.02,pixel)),tint)
}

/** Use one coat for the entire cast. Only lantern strokes have a red minus
 * blue difference above .65 in linear colour. The first anchor belongs to
 * the same animal in every LOD. Warm-up copies carry no light. */
export function volcanicMaterials(mobile: boolean) {
  const palette = materials(mobile, true)
  const lightAndScale = new THREE.Vector3()
  const animal = uniform(lightAndScale).onObjectUpdate(({ object }) => {
    const anchor = (object as THREE.SkinnedMesh | undefined)?.skeleton?.bones[0]
    // The rigid shell follows the first bone, including the animal's size.
    return lightAndScale.set(Number((anchor ?? object)?.userData.volcanicLight ?? 0), anchor?.matrixWorld.getMaxScaleOnAxis() ?? 1,
      Number(anchor?.userData.moth === true))
  })
  const tint = attribute('color', 'vec3')
  const rb = tint.r.sub(tint.b)
  // Screen-space pre-filtering (#1318): keep the ramp continuous so mid-distance molten
  // seams stay vivid and clearly readable, while easing sub-pixel peaks toward a warm
  // ember floor so isolated pixels cannot spike into HDR bloom strobing in motion.
  const fw = fwidth(rb)
  const filament = smoothstep(float(.40), float(.80), rb)
  const aaEnergy = mix(float(1), float(.68), smoothstep(float(.40), float(1.6), fw))
  // Compensate night auto-exposure like lava and vehicle lamps so molten cracks keep
  // rich amber-orange glow across the night instead of bleaching yellow-white into bloom flares.
  const nightGain = hotExposureNode().mul(3.6)
  const { coat } = fireLight()
  const { pixel, spans, seam, coat: hair } = plateField(palette.fur,animal.y)
  // On a phone a moth is eight pixels wide at nine metres, and its veins and hems are far finer than one (#2119). By then it
  // wears the mean of its own colours, a little paler than the stone it rests on, and its lanterns glow as one. Up to seven
  // metres it keeps its pale wings. Both moths of a shell change together, so this is in metres of the world.
  const blur = smoothstep(.0115,.0155,pixel.mul(animal.y)).mul(animal.z)
  palette.fur.colorNode = hair.mul(vec4(mix(seamPaint(tint,spans,seam),vec3(.17,.115,.125),blur),1))
  const light = mix(seamLight(filament.mul(aaEnergy),spans,seam),float(.04),blur)
  palette.fur.emissiveNode = vec3(1, .31, .047).mul(light).mul(animal.x).mul(nightVisNode).mul(nightGain).add(coat)
  palette.polished.emissiveNode = coat
  // The glint in an eye is a single pixel at nine metres, there in one picture and gone in the next (#2119).
  const dull = smoothstep(.006,.012,pixelSize(animal.y))
  palette.polished.vertexColors = false
  palette.polished.colorNode = materialColor.mul(vec4(mix(tint,tint.min(vec3(.05)),dull),1))
  palette.polished.roughnessNode = mix(float(palette.polished.roughness),float(.9),dull)
  return palette
}

// Give the shell seams and the wing veins explicit sample rows. Automatic
// distance thinning loses narrow lines or drops the entire antenna.
export function part(ctx: Coat, parent: THREE.Group, name: string,
  sculpt: (s: Sculpt, level: number) => void, gloss = false, last = 2) {
  const single = { ...ctx, batch: undefined, mobile: false }
  if (!ctx.batch) {
    const s = new Sculpt(single, parent, name, gloss)
    sculpt(s, 0)
    return s.finish(true)
  }
  const anchor = joint(parent, name)
  if (ctx.batch.worn) { ctx.batch.add(anchor, gloss, []); return anchor }
  const staging = new THREE.Group()
  const levels = [0, 1, 2].map(level => {
    if (level > last) return
    const s = new Sculpt(single, staging, name, gloss)
    sculpt(s, level)
    return (s.finish(true) as THREE.Mesh).geometry as THREE.BufferGeometry
  })
  ctx.batch.add(anchor, gloss, levels)
  return anchor
}
