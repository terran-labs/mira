import * as THREE from 'three/webgpu'
import { Fn, If, float, fract, length, smoothstep, texture, uniform, uv, vec2, vec3 } from 'three/tsl'
import { whaleSharkGlow } from '../../../../../shared/whaleSharkParams'
import { bioSwell, nightBloomNode, nightVisNode } from '../../../terrain/bioGlow'
import { LOOK_NAMES } from '../../../terrain/palettes'
import { seaTint } from '../../../water/whaleSharks/WhaleSharks'
import { smooth } from '../../worldFauna/sculpt'

// Below -1 is the distant eye. The interval (-1, 0) belongs to the arms.
const size = 80

export function reefPaint(material: THREE.MeshStandardNodeMaterial) {
  const data = new Uint8Array(size*size*4).fill(255)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    // The pupil is level in the gaze joint's frame, even in a dive.
    const r = Math.hypot((x-40)/20,(y-40)/4.8)
    const light = .018 + .982*smooth(r,.84,1.1)
    data.fill(255*light,4*(y*size+x),4*(y*size+x)+3)
  }
  const map = new THREE.DataTexture(data,size,size)
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  material.colorNode = Fn(() => {
    const p = uv(), at = vec2(p.x.negate().sub(1),p.y).toVar()
    const dx = at.dFdx().toVar(), dy = at.dFdy().toVar()
    const tint = vec3(1).toVar()
    If(p.x.lessThan(-1), () => { tint.assign(texture(map,at).grad(dx,dy).rgb) })
    return tint
  })()
  // Only the rims carry light. Their coordinates are bound to the skin,
  // so a curl, a colour change and a different mesh all keep the same row.
  const glow = uniform(whaleSharkGlow.value).onFrameUpdate(() => whaleSharkGlow.value)
  const hue = vec3(...seaTint(LOOK_NAMES.indexOf('archipelago')))
  material.emissiveNode = Fn(() => {
    const p = uv(), cup = p.x.mul(-10).toVar()
    // Measure a pixel on the continuous skin before wrapping the row or branching.
    const skin = vec2(cup.mul(.065), p.y)
    const dx = skin.dFdx().toVar(), dy = skin.dFdy().toVar()
    const light = vec3(0).toVar()
    If(nightVisNode.greaterThan(0).and(cup.greaterThan(.5)).and(cup.lessThan(5)), () => {
      const along = fract(cup.add(.5)).sub(.5).mul(.065)
      const strength = float(1).sub(smoothstep(1, 4.6, cup))
      // The outer cups are smaller. Fade from the centre with no flat core.
      const radius = strength.mul(.007).add(.006)
      // Half brightness is at half the radius, so the diameter there is radius.
      // Aim for 1.5 pixels on either axis until the next cup or the arm itself
      // leaves no more room. Keep the dark gaps even on a foreshortened arm.
      const pixel = dx.mul(dx).add(dy.mul(dy)).sqrt()
      const axes = pixel.mul(1.5).max(vec2(radius)).min(vec2(.0325, .02))
      const dot = float(1).sub(smoothstep(0, 1, length(vec2(along, p.y).div(axes))))
      const breath = bioSwell(float(.43), cup.mul(.15)).mul(.14).add(.18)
      light.assign(hue.mul(dot).mul(strength).mul(breath).mul(glow).mul(nightVisNode).mul(nightBloomNode))
    })
    return light
  })()
  return map
}

export function octopusPupil(geometry: THREE.BufferGeometry, level: number) {
  if (level !== 2) return
  const { position, uv } = geometry.attributes
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i,-1-(40+1000*position.getX(i))/size,(40+1000*position.getY(i))/size)
  }
}
