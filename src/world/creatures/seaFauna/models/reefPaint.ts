import * as THREE from 'three/webgpu'
import {
  Fn, If, array, dot, float, floor, fract, length, mix as blend, positionGeometry, smoothstep,
  texture, uint, uniform, uv, vec2, vec3,
} from 'three/tsl'
import { whaleSharkGlow } from '../../../../../shared/whaleSharkParams'
import { bioSwell, nightBloomNode, nightVisNode } from '../../../terrain/bioGlow'
import { rng } from '../../../terrain/noise'
import { LOOK_NAMES } from '../../../terrain/palettes'
import { seaTint } from '../../../water/whaleSharks/WhaleSharks'
import { color, mix, smooth } from '../../worldFauna/sculpt'
import { tintSeaSkin } from '../skin'

// The two animals share one filtered sheet at U in (-2, -1). The octopus's
// arms use (-1, 0) and the turtle's shell and scales start below -4.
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
  const brown = color(0x795037), tan = color(0xb69464), belly = color(0xf4f3e9)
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
    c.lerp(belly,smooth(edge,94,126))
    c.lerp(white,1-smooth(x,68,79)*smooth(240-x,0,12))
    put(x,y,c)
  }
  // Soft, irregular white islands with a fine brown network between them.
  const eyeX = 205, eyeY = 66
  for (let j = 0; j < 12; j++) for (let i = 0; i < 17; i++) {
    const cx = 76 + 9*i + (j%2)*4.5 + 4*(random()-.5)
    const cy = 12 + j*9 + 4*(random()-.5)
    const r = (2.3 + 1.45*random())*(j < 9 ? 1 : .8)
    const oval = .8 + .4*random()
    if (Math.hypot(cx-eyeX,cy-eyeY)<17 || (cy>98 && cx<119)) continue
    for (let y = Math.floor(cy)-6; y <= cy+6; y++) for (let x = Math.floor(cx)-6; x <= cx+6; x++) {
      const d = Math.hypot(x-cx,(y-cy)*oval)/r
      if (d >= 1.4) continue
      const k = 4*(size*y+x)
      const c = new THREE.Color(data[k]/255,data[k+1]/255,data[k+2]/255)
      c.lerp(scale,.46*(1-smooth(cy,77,105))*(1-smooth(d,1.1,1.4)))
      put(x,y,c.lerp(spot,.93*(1-smooth(d,.48,1.06))))
    }
  }
  // At the eye the flank turns away from the viewer. Narrow the mark
  // along the spine to keep it round on the fish. The moving eye covers
  // the pupil close up, leaving a soft rim around the socket.
  const pupil = color(0x101a24), gold = color(0xeec574), lid = color(0x593422)
  for (let y = eyeY-21; y <= eyeY+21; y++) for (let x = eyeX-18; x <= eyeX+18; x++) {
    const u = (x-eyeX)*1.22, v = y-eyeY
    const r = Math.hypot(u,v)
    if (r >= 18) continue
    const k = 4*(size*y+x)
    const base = new THREE.Color(data[k]/255,data[k+1]/255,data[k+2]/255)
    const c = mix(pupil,gold,smooth(r,8,10)).lerp(lid,smooth(r,12,14))
    c.lerp(white,1-smooth(Math.hypot(u-4,v+4),.9,2.4))
    put(x,y,c.lerp(base,smooth(r,13,18)))
  }
}

// The two main fields of octopus.ts dapple, evaluated at the pixel. Use
// terrain/noise.ts's gradients and hash so a blotch follows the underlying
// coat on the arm as well as on the mantle, including at a change of mesh.
const octopusNoise = Fn(([p, seed]: [THREE.Node<'vec2'>, THREE.Node<'uint'>]) => {
  const d = Math.SQRT1_2
  const directions = array([vec2(1,0), vec2(-1,0), vec2(0,1), vec2(0,-1),
    vec2(d,d), vec2(-d,d), vec2(d,-d), vec2(-d,-d)])
  const gradients = directions.toConst() as unknown as typeof directions
  const cell = floor(p).toVar(), f = p.sub(cell).toVar()
  // Convert via signed integers, since negative coordinates wrap in hash2.
  const x = cell.x.toInt().toUint().mul(uint(0x27d4eb2d)).toVar()
  const y = cell.y.toInt().toUint().mul(uint(0x165667b1)).toVar()
  const x1 = x.add(uint(0x27d4eb2d)).toVar(), y1 = y.add(uint(0x165667b1)).toVar()
  const corner = (i: THREE.Node<'uint'>, j: THREE.Node<'uint'>, delta: THREE.Node<'vec2'>) => {
    const h = i.bitXor(j).bitXor(seed).toVar()
    const a = h.bitXor(h.shiftRight(uint(15))).mul(uint(0x2c1b3c6d)).toVar()
    const b = a.bitXor(a.shiftRight(uint(12))).mul(uint(0x297a2d39)).toVar()
    const index = b.bitXor(b.shiftRight(uint(15))).bitAnd(uint(7))
    return dot(gradients.element(index), delta)
  }
  const w = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10)).toVar()
  const row0 = blend(corner(x,y,f), corner(x1,y,f.sub(vec2(1,0))), w.x)
  const row1 = blend(corner(x,y1,f.sub(vec2(0,1))), corner(x1,y1,f.sub(1)), w.x)
  return blend(row0,row1,w.y).mul(Math.SQRT2)
}).setLayout({ name: 'octopusNoise', type: 'float', inputs: [{ name: 'p', type: 'vec2' }, { name: 'seed', type: 'uint' }] })

// The head is the first bone in all three meshes. Other animals, the den
// and the warm-up mesh always leave the shared uniform at zero.
export function octopusBlush(object?: THREE.Object3D | null) {
  const head = (object as THREE.SkinnedMesh | undefined)?.skeleton?.bones[0]
  return smooth(head?.userData.octopusBlush ?? 0, 0, 1)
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
  const blush = uniform(0).onObjectUpdate(({ object }) => octopusBlush(object))
  tintSeaSkin(material, Fn(() => {
    const p = uv(), at = vec2(p.x.negate().sub(1),p.y).toVar()
    const dx = at.dFdx().toVar(), dy = at.dFdy().toVar()
    const tint = vec3(1).toVar()
    If(p.x.lessThan(-1).and(p.x.greaterThan(-2)), () => { tint.assign(texture(map,at).grad(dx,dy).rgb) })
    If(blush.greaterThan(0).and(p.x.greaterThan(-1)), () => {
      const { x, y, z } = positionGeometry
      const tide = octopusNoise(vec2(x.mul(9).sub(y.mul(5)), z.mul(17).add(y.mul(6))),
        uint(Math.imul(83, 0x9e3779b1) >>> 0)).toVar()
      const spots = octopusNoise(vec2(x.mul(25).add(z.mul(8)).add(tide.mul(.48)), z.mul(29).sub(y.mul(19))),
        uint(Math.imul(211, 0x9e3779b1) >>> 0))
      const patch = tide.mul(.72).add(spots.mul(.46))
      // A warm red umber in linear light. Leave the pale islands clear.
      const ink = smoothstep(-.23, .19, patch).oneMinus().mul(blush)
      tint.assign(blend(vec3(1), vec3(.46, .095, .028), ink))
    })
    return tint
  })())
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
  if (level === 0) return
  const { position, uv } = geometry.attributes
  for (let i = 0; i < position.count; i++) {
    // At middle distance the modelled eyes join the coat. Keep them
    // outside both the blush and the far pupil's painted patch.
    if (level === 1) uv.setX(i, -1)
    else uv.setXY(i,-1-(40+1000*position.getX(i))/size,(224+1000*position.getY(i))/size)
  }
}
