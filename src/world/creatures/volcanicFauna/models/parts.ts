import * as THREE from 'three/webgpu'
import {
  attribute, bumpMap, cameraProjectionMatrix, float, fwidth, materialColor, mix, normalLocal, positionGeometry,
  positionView, screenSize, smoothstep, texture, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { hotExposureNode } from '../../../../vehicles/skins/hotExposure'
import { nightVisNode } from '../../../terrain/bioGlow'
import { fireLight } from '../../fireLight'
import { joint, materials, Sculpt, type Coat } from '../../worldFauna/sculpt'
import { PLATE_U } from './pillowBasalt'

// A pixel can miss the entire incandescent strip (#1318). The plate carries
// distance from its edge and integrated light per unit length in metres.
// Widen in the surface, not along the normal or into the animal's outline.
function platePixel(skin: THREE.MeshStandardNodeMaterial) {
  const field = uv()
  const plate = field.x.greaterThan(PLATE_U - .5)
  // Same projection from under the shell as the sculpt used for its grain.
  // Do this before skinning and interpolation. Other parts keep their UVs.
  const { x, y, z } = positionGeometry
  const grain = vec2(x.mul(29).add(z.mul(7)), z.mul(10).sub(x.mul(3))).mul(float(1.6).div(y.add(.6).max(.01)))
  const local = varying(vec3(plate.select(grain,field),normalLocal.length()))
  skin.colorNode = materialColor.context({ getUV: () => local.xy })
  if (skin.bumpMap) skin.normalNode = bumpMap(texture(skin.bumpMap,local.xy).r,float(skin.bumpScale))

  const focal = cameraProjectionMatrix.mul(vec4(0,1,0,0)).y.mul(screenSize.y).mul(.5)
  return positionView.z.negate().div(focal.mul(local.z).max(.001))
}

export function seamLight(paint: THREE.Node<'float'>, pixel: THREE.Node<'float'>) {
  const field = uv()
  // Two sloping banks share the line. Allow for the foreshortening of
  // the crown, then pay for every extra pixel out of the same light.
  // Once the lip is subpixel, a hot junction can fit between samples
  // along the bank as well as across it. Spread the same light over a
  // broader footprint there, without widening the close model.
  const radius = pixel.mul(mix(float(1.5),float(2.2),smoothstep(.008,.012,pixel))).max(.001)
  const d = field.x.sub(PLATE_U).div(radius)
  const coverage = smoothstep(.67,1.33,d).oneMinus().mul(field.y.div(radius))
  // Leave the modelled lip alone while it covers several samples.
  return field.x.greaterThan(PLATE_U - .5).select(mix(paint,coverage,smoothstep(.005,.01,pixel)),paint)
}

/** Use one coat for the entire cast. Only lantern strokes have a red minus
 * blue difference above .65 in linear colour. The first anchor belongs to
 * the same animal in every LOD. Warm-up copies carry no light. */
export function volcanicMaterials(mobile: boolean) {
  const palette = materials(mobile, true)
  const heat = uniform(0).onObjectUpdate(({ object }) => {
    const anchor = (object as THREE.SkinnedMesh | undefined)?.skeleton?.bones[0]
    return Number((anchor ?? object)?.userData.volcanicLight ?? 0)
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
  const light = seamLight(filament.mul(aaEnergy),platePixel(palette.fur))
  palette.fur.emissiveNode = vec3(1, .31, .047).mul(light).mul(heat).mul(nightVisNode).mul(nightGain).add(coat)
  palette.polished.emissiveNode = coat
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
