import * as THREE from 'three/webgpu'
import { Fn, If, texture, uv, vec2, vec3 } from 'three/tsl'
import { rng } from '../../../terrain/noise'
import { color, mix, smooth } from '../../worldFauna/sculpt'

// The two animals share one filtered sheet. Negative U below -1 marks
// the patches that use it. The rest of the batch keeps its own colours.
const size = 256

// Project both flanks in the straight, uninflated pose. The tail and the
// mouth are outside the painted field and keep their own vertex colours.
export function pufferCoat(g: THREE.BufferGeometry) {
  const { position,uv } = g.attributes
  for (let i = 0; i < position.count; i++) {
    const theta = Math.atan2(Math.abs(position.getZ(i)),position.getY(i))
    uv.setXY(i,-1-(position.getX(i)+.16)*950/size,(12+164*theta/Math.PI)/size)
  }
}

function pufferSpots(data: Uint8Array) {
  // A fixed scatter, independent of the number of points on the fish.
  const random = rng(1065)
  const brown = color(0x825537), tan = color(0xb39266), belly = color(0xe6e7dc)
  const spot = color(0xfffbed), white = color(0xffffff), scale = color(0x674838)
  const put = (x: number,y: number,c: THREE.Color) => {
    const k = 4*(size*y+x)
    data[k] = 255*c.r
    data[k+1] = 255*c.g
    data[k+2] = 255*c.b
  }
  for (let y = 0; y < 188; y++) for (let x = 61; x < 242; x++) {
    const edge = y + 2.7*Math.sin(.073*x) + 1.6*Math.cos(.17*x)
    const c = mix(brown,tan,.48 + .29*Math.sin(x*.21+y*.24)*Math.cos(y*.34-x*.05))
    c.lerp(belly,smooth(edge,78,114))
    c.lerp(white,1-smooth(x,68,79)*smooth(240-x,0,12))
    put(x,y,c)
  }
  // Soft, irregular white islands with a fine brown network between them.
  for (let j = 0; j < 14; j++) for (let i = 0; i < 17; i++) {
    const cx = 76 + 9*i + (j%2)*4.5 + 4*(random()-.5)
    const cy = 12 + j*9 + 4*(random()-.5)
    const r = (2.3 + 1.45*random())*(j < 9 ? 1 : .8)
    const oval = .8 + .4*random()
    if (Math.hypot(cx-202,cy-67)<17 || (cy>98 && cx<119)) continue
    for (let y = Math.floor(cy)-6; y <= cy+6; y++) for (let x = Math.floor(cx)-6; x <= cx+6; x++) {
      const d = Math.hypot(x-cx,(y-cy)*oval)/r
      if (d >= 1.4) continue
      const k = 4*(size*y+x)
      const c = new THREE.Color(data[k]/255,data[k+1]/255,data[k+2]/255)
      c.lerp(scale,.46*(1-smooth(cy,77,105))*(1-smooth(d,1.1,1.4)))
      put(x,y,c.lerp(spot,.93*(1-smooth(d,.48,1.06))))
    }
  }
  const pupil = color(0x141a28), gold = color(0xebba64)
  for (let y = 192; y < size; y++) for (let x = 88; x < 152; x++) {
    const r = Math.hypot(x-120,y-224)
    const c = mix(pupil,gold,smooth(r,13,15)).lerp(brown,smooth(r,18,21))
    put(x,y,c.lerp(white,1-smooth(Math.hypot(x-126,y-218),1.2,3.7)))
  }
}

export function reefPaint(material: THREE.MeshStandardNodeMaterial) {
  const data = new Uint8Array(size*size*4).fill(255)
  pufferSpots(data)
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
