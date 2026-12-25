/** Wool in metre UVs. One yarn crosses over the other, then under it. */
import * as THREE from 'three/webgpu'
import { attribute, cos, float, mix, smoothstep, uv, vec3 } from 'three/tsl'
import { scenery } from '../worldFauna/sculpt'
import { useAnimalLight } from '../worldFauna/coatLight'

export interface Wool {
  warp?: number
  weft?: number
  pitch?: number
  band?: number
  dyedVertices?: boolean
}

export function wovenWool(mobile: boolean, { warp = 0xe0c8a6, weft = 0x91745b, pitch = .016, band = 0, dyedVertices = false }: Wool = {}) {
  const cloth = scenery(new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: .95 }), mobile)
  useAnimalLight(cloth)
  const thread = uv().div(Math.max(.001, pitch))
  const u = cos(thread.x.mul(Math.PI)), v = cos(thread.y.mul(Math.PI))
  const span = thread.fwidth()
  const footprint = span.x.max(span.y)
  const coarse = float(1).sub(smoothstep(.36, 1, footprint))
  // Under a close eye the upper yarn holds its width across the crossing.
  // Keep the distant average as the two directions become indistinguishable.
  const close = float(1).sub(smoothstep(.08, .24, footprint))
  const parity = u.mul(v)
  const crossing = parity.mul(.5).add(.5)
  const over = smoothstep(-.22, .22, parity)
  const ridge = mix(u.abs(), v.abs(), over)
  const yarnTop = smoothstep(.26, .95, ridge).sub(.62)
  const twist = mix(u.abs(), v.abs(), crossing).sub(.64)
  const nap = mix(twist.mul(.57).add(crossing.sub(.5).mul(.25)), yarnTop.mul(.38), close).mul(coarse)
  const yarn = (hex: number) => {
    const c = new THREE.Color(hex)
    return vec3(c.r, c.g, c.b)
  }
  const tint = mix(crossing.sub(.5), over.sub(.5).mul(.66), close)
  const dye = mix(yarn(weft), yarn(warp), tint.mul(coarse).add(.5))
  const stripe = band > 0 ? smoothstep(band * .89, band, uv().y.abs()).mul(.3).add(.7) : float(1)
  cloth.colorNode = (dyedVertices ? attribute('color', 'vec3').mul(dye).mul(2.26) : dye).mul(nap.add(1)).mul(stripe)
  return cloth
}
