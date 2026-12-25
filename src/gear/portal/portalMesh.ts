/**
 * Portal aperture and its plasma rim (#37, look remade for #825).
 *
 * The aperture is a throat, not a painted disc: the same noise is read at two depths behind the
 * surface, by where the eye looks from, so it turns and sinks as you drive round it. The rim is gas:
 * the tube is thickest where it is seen face on and nothing at its outline, torn by noise, so it has
 * no edge of its own. It opens as a tear that widens, not a disc that scales up.
 *
 * A linked portal can show its far side (#1075): a picture drawn by PortalView.ts, laid on the disc
 * by the disc's own coordinates, with the gas left as a rim and a thin veil. Without a picture
 * (`uView` 0: the level draws none, the portal is far off, or seen from behind) it is all gas.
 *
 * Design invariants:
 *  - 0 render passes of its own, 2 sampled textures (the far side's picture and the motion in it;
 *    #772 counted none before there was one), 0 DynamicDrawUsage, 0 binary assets.
 *  - 1 draw call per portal (2 per active A/B pair), 0 draw calls when no portals exist.
 *  - Unified scene fog/air enabled (`fog: true`, #743/#771).
 *  - Zero unnamed nested TSL loops (#775); pause-freeze safe (`uTime` advances only when dt > 0, #796).
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, attribute, cameraPosition, cos, dot, float, ivec2, max, mix, modelWorldMatrixInverse, normalWorld, normalize,
  positionLocal, positionWorld, sin, smoothstep, step, texture, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { stampSwappableTexture } from '../../core/textureLifecycle'
import { REJECT_HISTORY_VELOCITY } from '../../fx/post/CurvedVelocity'
import { giveMotion } from '../../fx/post/surfaceMotion'
import { fastFractal3 } from '../../vehicles/effects/fastFractal'
import { fastNoise3 } from '../../core/shaderF16'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { whiteHot } from '../plasma/heat'
import { PORTAL_RADIUS } from './portalMath'

type N = any

/** Amber (Portal A) and Cyan (Portal B) rim colours in linear sRGB. */
export const PORTAL_COLOR_A = new THREE.Color('#ff8c24')
export const PORTAL_COLOR_B = new THREE.Color('#1cd6ff')

/**
 * Build one merged static BufferGeometry containing:
 *  - the circular vortex disc (r = 0..PORTAL_RADIUS, attribute `aRing = 0`, uv in [-1..1]x[-1..1])
 *  - the tube of gas around the circumference (attribute `aRing = 1`)
 * so each active portal renders in a single draw call (2 draw calls per active pair).
 */
export function buildPortalGeometry(radius = PORTAL_RADIUS): THREE.BufferGeometry {
  const segs = 48
  const tubeSegs = 12
  // Wide enough for the gas to thin to nothing inside it: its bright thread is a third of this.
  const tubeR = 0.62
  const rimR = radius

  // Disc vertices: 1 centre + segs perimeter vertices.
  const discVerts = 1 + segs
  const discIndices = segs * 3
  // Torus vertices: (segs + 1) * (tubeSegs + 1).
  const torusVerts = (segs + 1) * (tubeSegs + 1)
  const torusIndices = segs * tubeSegs * 6

  const totalVerts = discVerts + torusVerts
  const positions = new Float32Array(totalVerts * 3)
  const normals = new Float32Array(totalVerts * 3)
  const uvs = new Float32Array(totalVerts * 2)
  const rings = new Float32Array(totalVerts)
  const indices = new Uint16Array(discIndices + torusIndices)

  // 1. Disc centre (index 0)
  positions[0] = 0; positions[1] = 0; positions[2] = 0
  normals[0] = 0; normals[1] = 0; normals[2] = 1
  uvs[0] = 0; uvs[1] = 0
  rings[0] = 0

  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2
    const c = Math.cos(a), s = Math.sin(a)
    const vi = 1 + i
    positions[vi * 3] = c * radius
    positions[vi * 3 + 1] = s * radius
    positions[vi * 3 + 2] = 0
    normals[vi * 3] = 0
    normals[vi * 3 + 1] = 0
    normals[vi * 3 + 2] = 1
    uvs[vi * 2] = c
    uvs[vi * 2 + 1] = s
    rings[vi] = 0

    const next = 1 + ((i + 1) % segs)
    indices[i * 3] = 0
    indices[i * 3 + 1] = vi
    indices[i * 3 + 2] = next
  }

  // 2. Toroidal rim around the disc edge
  const vBase = discVerts
  let ii = discIndices
  for (let i = 0; i <= segs; i++) {
    const u = (i / segs) * Math.PI * 2
    const cu = Math.cos(u), su = Math.sin(u)
    for (let j = 0; j <= tubeSegs; j++) {
      const v = (j / tubeSegs) * Math.PI * 2
      const cv = Math.cos(v), sv = Math.sin(v)
      const vi = vBase + i * (tubeSegs + 1) + j
      const rr = rimR + tubeR * cv
      positions[vi * 3] = rr * cu
      positions[vi * 3 + 1] = rr * su
      positions[vi * 3 + 2] = tubeR * sv
      normals[vi * 3] = cu * cv
      normals[vi * 3 + 1] = su * cv
      normals[vi * 3 + 2] = sv
      // Pack torus angle (u) and tube angle (v) into UV for swirling plasma rim bands.
      uvs[vi * 2] = i / segs
      uvs[vi * 2 + 1] = j / tubeSegs
      rings[vi] = 1
    }
  }
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < tubeSegs; j++) {
      const a = vBase + i * (tubeSegs + 1) + j
      const b = vBase + (i + 1) * (tubeSegs + 1) + j
      const c = vBase + (i + 1) * (tubeSegs + 1) + (j + 1)
      const d = vBase + i * (tubeSegs + 1) + (j + 1)
      indices[ii++] = a; indices[ii++] = b; indices[ii++] = d
      indices[ii++] = b; indices[ii++] = c; indices[ii++] = d
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.setAttribute('aRing', new THREE.BufferAttribute(rings, 1))
  geo.setIndex(new THREE.BufferAttribute(indices, 1))
  geo.computeBoundingSphere()
  return geo
}

/**
 * What a disc reads until a picture of its far side is drawn. It is filtered as the picture is:
 * a shader is built for the filters of the texture its node starts with, and one built for a
 * nearest texture (a DataTexture's own default) shows every later picture as blocks.
 */
let blank: THREE.DataTexture | undefined
export function blankPicture(): THREE.DataTexture {
  if (!blank) {
    blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1)
    blank.name = 'portal-no-picture'
    blank.minFilter = blank.magFilter = THREE.LinearFilter
    stampSwappableTexture(blank)
  }
  return blank
}

/**
 * 0 while a portal's far side is itself being drawn, 1 otherwise: a portal seen through a portal
 * is gas, so a pair that faces itself is one picture deep and never a hall of mirrors.
 */
export const portalViewGate = uniform(1.0)

export interface PortalMaterialRig {
  readonly material: THREE.MeshBasicNodeMaterial
  readonly uTime: { value: number }
  readonly uColor: { value: THREE.Color }
  readonly uDestTint: { value: THREE.Color }
  readonly uLinked: { value: number }
  /** 0 shut to 1 open: how far the tear has spread. */
  readonly uOpen: { value: number }
  /** 1 while the player's lens is still behind this opening after its vehicle came out of it: from there the gas is clear. */
  readonly uClear: { value: number }
  /** 0 gas only to 1 the far side shown: eased by PortalView. */
  readonly uView: { value: number }
  /** Where the disc lies in the picture: (scale x, scale y, offset x, offset y) from the disc's own -1..1. */
  readonly uWindow: { value: THREE.Vector4 }
  /** The far side's picture (a second view of the scene, fx/post/sceneView.ts). */
  readonly picture: { value: THREE.Texture }
  /** The motion of what is in the picture, since the picture before (SceneViewSource.sceneViewDrawn). */
  readonly motion: { value: THREE.Texture }
  /** 1 while the picture before was this opening's too, so that motion can be read. */
  readonly uMoving: { value: number }
  /** `uWindow` for the picture before. */
  readonly uWindowWas: { value: THREE.Vector4 }
  /** The disc's own -1..1 plane to the frame's clip space, now and in the frame before. */
  readonly uNow: { value: THREE.Matrix4 }
  readonly uWas: { value: THREE.Matrix4 }
}

/**
 * Create a procedural TSL swirling portal material with two sampled textures (the far side's picture and its motion) and zero nested loops.
 * Each slot (or active portal) binds its own uniforms while sharing the same compiled program cache.
 */
export function createPortalMaterial(slot: 0 | 1, uTime: N): PortalMaterialRig {
  const uColor = uniform((slot === 0 ? PORTAL_COLOR_A : PORTAL_COLOR_B).clone())
  const uDestTint = uniform(new THREE.Color(0.28, 0.56, 0.88))
  const uLinked = uniform(0.0)

  const uOpen = uniform(1.0)
  const uView = uniform(0.0)
  const uClear = uniform(0.0)
  const uWindow = uniform(new THREE.Vector4(0.5, 0.5, 0.5, 0.5))
  // Kept apart: texture nodes that start with the same texture are built as one, and the disc then
  // read the far side's colours as its motion.
  const picture: N = texture(blankPicture()), motion: N = texture(blankPicture())
  picture.mergeable = motion.mergeable = false
  const uMoving = uniform(0.0)
  const uWindowWas = uniform(new THREE.Vector4(0.5, 0.5, 0.5, 0.5))
  const uNow: N = uniform(new THREE.Matrix4())
  const uWas: N = uniform(new THREE.Matrix4())

  const aRing: N = attribute('aRing', 'float')
  const pUv: N = uv()
  // The eye in the portal's own frame, radii: what gives the throat its depth.
  const eye: N = varying(modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz)
  const local: N = varying(positionLocal)

  /** The throat's gas at `depth` radii behind the opening: x its light, y how far down it is. */
  const throat = (depth: number, spin: number, octaves: number): N => {
    const sight = local.sub(eye)
    const slant = sight.xy.div(max(abs(sight.z), 0.6)).clamp(-2, 2)
    const p = pUv.add(slant.mul(depth)).toVar()
    const r = max(p.length(), 0.02).toVar()
    // Wound tighter toward the middle and always turning. Rotated as a vector: an angle has a seam.
    const turn = float(1.5).div(r.add(0.28)).sub(uTime.mul(spin)).toVar()
    const c = cos(turn), q = sin(turn)
    const w = vec2(p.x.mul(c).sub(p.y.mul(q)), p.x.mul(q).add(p.y.mul(c))).div(r).toVar()
    // Falling inward: the logarithm of the radius keeps the strands' width in step with it.
    const down = r.log().mul(1.6).add(uTime.mul(0.75))
    const n = fastFractal3(vec3(w.mul(1.35), down.add(depth * 9)), octaves, 2.2, 0.55).toVar()
    const strands = float(1).sub(n.abs().mul(2.2)).clamp(0, 1)
    return strands.mul(strands).mul(smoothstep(0.05, 0.75, r))
  }

  const look: N = Fn(() => {
    const out = vec4(0).toVar()
    // The far side where it shows: xyz its light, w how much of the fragment it takes.
    const beyondView: N = vec4(0).toVar()
    // How the tear spreads: wide at once along a ragged line, then rounding out.
    const spread = uOpen.mul(uOpen).mul(float(3).sub(uOpen.mul(2))).toVar()
    If(aRing.lessThan(0.5), () => {
      const r = max(pUv.length(), 1e-4).toVar()
      const ragged = fastNoise3(vec3(pUv.div(r).mul(2.1), uTime.mul(1.3))).toVar()
      const lip = spread.mul(1.12).add(ragged.mul(float(1).sub(spread).mul(0.35).add(0.02))).toVar()
      const inside = float(1).sub(smoothstep(lip.sub(0.1), lip, r)).toVar()
      If(inside.greaterThan(0.002), () => {
        const near = throat(0.16, 1.5, 2).toVar(), far = throat(0.55, 0.85, 1).toVar()
        // Dark toward the bottom of an unlinked portal; a linked one shows the light of the other side.
        const mouth = smoothstep(0.25, 1, r).toVar()
        const deep = float(1).sub(smoothstep(0, 0.72, r)).toVar()
        const gas = uColor.mul(near.mul(1.25).mul(mouth.mul(0.8).add(0.2)).add(far.mul(0.5)))
        const beyond = mix(uColor.mul(0.05), uDestTint.mul(1.35), uLinked).mul(deep.mul(deep).mul(0.9).add(0.12))
        // The lip burns while it is opening, and glows softly after.
        const burn = smoothstep(lip.sub(0.42), lip, r)
        const lipLight = uColor.mul(burn.mul(burn).mul(float(1.1).add(float(1).sub(spread).mul(5))))
        const light = gas.add(beyond).add(lipLight).mul(mix(float(0.7), float(1), uLinked))
        // Mostly solid: against a bright sky a thin throat is only a tint on it.
        const cover = mix(float(0.84), float(0.94), uLinked).add(near.mul(0.05)).mul(inside).mul(float(1).sub(uClear.mul(step(eye.z, 0))))
        out.assign(vec4(light, cover.clamp(0, 0.97)))
        // The far side itself, from the front only. The gas keeps the lip and a faint veil.
        const see = uView.mul(portalViewGate).mul(step(0, eye.z)).mul(inside).mul(float(1).sub(smoothstep(lip.sub(0.3), lip.sub(0.04), r))).toVar()
        If(see.greaterThan(0.002), () => {
          const at = vec2(pUv.x.mul(uWindow.x).add(uWindow.z), float(1).sub(pUv.y.mul(uWindow.y).add(uWindow.w)))
          beyondView.assign(vec4(picture.sample(at.clamp(0.001, 0.999)).level(float(0)).xyz, see))
        })
      })
    }).Else(() => {
      const away: N = normalize(cameraPosition.sub(positionWorld))
      const facing = abs(dot(normalize(normalWorld), away)).clamp(0, 1).toVar()
      const ringward = local.xy.div(max(local.xy.length(), 1e-3)).toVar()
      // Gas running round the rim, licking off it: noise carried along the circle.
      const run = uTime.mul(0.85)
      const c = cos(run), q = sin(run)
      const w = vec2(ringward.x.mul(c).sub(ringward.y.mul(q)), ringward.x.mul(q).add(ringward.y.mul(c)))
      // Far finer across the tube than along it, so it reads as strands streaming round and not as lumps.
      const n = fastFractal3(vec3(w.mul(1.9), local.z.mul(2).add(local.xy.length().mul(2.6)).sub(uTime.mul(1.1))), 2, 2.3, 0.55).toVar()
      const strands = float(1).sub(n.abs().mul(2.1)).clamp(0, 1).toVar()
      const vein = strands.mul(strands).toVar()
      // The noise moves the outline in and out, so what is torn is the edge and never the heart.
      const body = facing.add(n.mul(0.9)).sub(0.2).clamp(0, 1).mul(facing).toVar()
      const wisps = smoothstep(0.02, 0.7, body.mul(strands.mul(0.6).add(0.55))).mul(smoothstep(0, 0.4, facing)).toVar()
      // Only the strands at its heart are white hot: heat everywhere is a lit ring of clay.
      const heart = smoothstep(0.55, 1, body).mul(vein.mul(0.8).add(0.2)).toVar()
      const light = uColor.mul(wisps.add(body.mul(vein).mul(1.8))).add(whiteHot(uColor, 0.5).mul(heart.mul(6)))
      out.assign(vec4(light, wisps.mul(strands.mul(0.35).add(0.55)).add(heart.mul(0.5)).clamp(0, 0.97).mul(smoothstep(0.35, 0.95, spread))))
    })
    // The picture is the scene's own light and is exposed with the frame; the gas is lit to be seen at any exposure.
    const gas = out.xyz.mul(hotExposureNode())
    return vec4(mix(gas, beyondView.xyz.add(gas.mul(0.06)), beyondView.w), mix(out.w, float(1), beyondView.w))
  })().toVar()
  const finalRgb: N = look.xyz
  const finalAlpha: N = look.w

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    fog: true,
  })
  material.colorNode = finalRgb
  material.opacityNode = finalAlpha
  material.name = slot === 0 ? 'portal-vortex-a' : 'portal-vortex-b'

  /**
   * The motion the frame is told of (motion blur and temporal anti-aliasing read it). Where the
   * far side shows, it is that of what is seen there and not of the disc: a point of the picture
   * was somewhere in the picture before, so somewhere on the opening as it stood then. The disc's
   * own motion, as the eye closes on it, smeared the far side to nothing just before the crossing.
   */
  const motionOver = (own: N): N => Fn(() => {
    const out = vec2(own).toVar()
    If(aRing.lessThan(0.5).and(uView.mul(portalViewGate).greaterThan(0.5)).and(eye.z.greaterThan(0)).and(pUv.dot(pUv).lessThan(0.8)), () => {
      const at = pUv.mul(uWindow.xy).add(uWindow.zw).toVar()
      const texel = vec2(at.x, float(1).sub(at.y)).clamp(0.001, 0.999).mul(vec2(motion.size()))
      const moved = motion.load(ivec2(texel)).xy.toVar()
      out.assign(vec2(0))
      If(uMoving.greaterThan(0.5), () => {
        // Grass and spray have no motion of their own to give: said as the frame's own grass says it.
        If(max(abs(moved.x), abs(moved.y)).greaterThan(2.5), () => { out.assign(vec2(REJECT_HISTORY_VELOCITY)) }).Else(() => {
          const was = at.sub(moved.mul(0.5)).sub(uWindowWas.zw).div(uWindowWas.xy)
          const here = uNow.mul(vec4(pUv, 0, 1)).toVar(), there = uWas.mul(vec4(was, 0, 1)).toVar()
          out.assign(here.xy.div(here.w).sub(there.xy.div(there.w)))
        })
      })
    })
    return out
  })()
  giveMotion(material, motionOver)

  return { material, uTime, uColor, uDestTint, uLinked, uOpen, uClear, uView, uWindow, picture, motion, uMoving, uWindowWas, uNow, uWas }
}
