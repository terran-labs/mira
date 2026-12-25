import * as THREE from 'three/webgpu'
import { Fn, If, texture, uv, vec2, vec3 } from 'three/tsl'
import { smooth } from '../../worldFauna/sculpt'

// The two animals share one filtered sheet. Negative U below -1 marks
// the patches that use it. The rest of the batch keeps its own colours.
const size = 256

export function reefPaint(material: THREE.MeshStandardNodeMaterial) {
  const data = new Uint8Array(size*size*4).fill(255)
  for (let y = 192; y < size; y++) for (let x = 0; x < 80; x++) {
    // The pupil is level in the gaze joint's frame, even in a dive.
    const r = Math.hypot((x-40)/20,(y-224)/4.8)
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
  return map
}

export function octopusPupil(geometry: THREE.BufferGeometry, level: number) {
  if (level !== 2) return
  const { position, uv } = geometry.attributes
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i,-1-(40+1000*position.getX(i))/size,(224+1000*position.getY(i))/size)
  }
}
