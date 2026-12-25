/** Wool in metre UVs. One yarn crosses over the other, then under it. */
import * as THREE from 'three/webgpu'
import { attribute, cos, float, mix, smoothstep, uv, vec3 } from 'three/tsl'
import { scenery } from '../worldFauna/sculpt'

export interface Wool {
  warp?: number
  weft?: number
  pitch?: number
  band?: number
  dyedVertices?: boolean
}

export function wovenWool(mobile: boolean, { warp = 0xe0c8a6, weft = 0x91745b, pitch = .016, band = 0, dyedVertices = false }: Wool = {}) {
  const cloth = scenery(new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: .95 }), mobile)
  const thread = uv().div(Math.max(.001, pitch))
  const u = cos(thread.x.mul(Math.PI)), v = cos(thread.y.mul(Math.PI))
  const crossing = u.mul(v).mul(.5).add(.5)
  const twist = mix(u.abs(), v.abs(), crossing).sub(.64)
  const span = thread.fwidth()
  const coarse = float(1).sub(smoothstep(.36, 1, span.x.max(span.y)))
  const nap = twist.mul(.57).add(crossing.sub(.5).mul(.25)).mul(coarse)
  const yarn = (hex: number) => {
    const c = new THREE.Color(hex)
    return vec3(c.r, c.g, c.b)
  }
  const dye = mix(yarn(weft), yarn(warp), crossing.sub(.5).mul(coarse).add(.5))
  const stripe = band > 0 ? smoothstep(band * .89, band, uv().y.abs()).mul(.3).add(.7) : float(1)
  cloth.colorNode = (dyedVertices ? attribute('color', 'vec3').mul(dye).mul(2.26) : dye).mul(nap.add(1)).mul(stripe)
  return cloth
}
