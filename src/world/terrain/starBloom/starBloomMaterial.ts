/**
 * The star-bloom material (issue 802 study): one material and one draw for a whole plant.
 *
 * Vertex stage. Petals and stamens are bent here, from the pose table starBloomPlant.ts
 * builds. A vertex knows how far along its petal it is; the centreline up to that point is
 * the integral of a direction whose tilt and twist blend from the closed pose to the open
 * one, taken with four Gauss points (exact enough that neighbouring vertices never crack).
 * Opening runs base first and tip last, each whorl a little after the one outside it, so
 * the bud loosens, cups and only then lays its points down. A petal's cross section wraps
 * round the bud's axis while closed (the eight lobes) and relaxes to a shallow cup when
 * open. Normals are built from the same frame, so light follows the unfurling.
 *
 * Fragment stage, on top of the standard lit surface:
 *  - the two faces of a petal are different paint: pale veined pearl inside, dusky ribbed
 *    velvet outside;
 *  - a pearl shift in hue as a petal turns edge on, and a soft rim where it catches the sky;
 *  - sunlight through the petal from behind, warm, held back by the veins;
 *  - the plant's own light after dark, one colour per species: along the veins, in the
 *    pedestal's pores, up the stamens in slow beads and brightest in the pollen orbs. It
 *    rests dim, breathes from root to tip, and now and then swells, each plant on its own
 *    tempo.
 *
 * Nothing here reads a texture but the one painted atlas.
 */
import * as THREE from 'three/webgpu'
import {
  attribute, bumpMap, cameraPosition, cos, cross, faceDirection, float, int, mix, normalLocal, normalView, normalWorld, normalize,
  positionLocal, positionViewDirection, positionWorld, sin, smoothstep, step, texture, transformNormalToView, uniform, uniformArray, uv, vec2, vec3,
} from 'three/tsl'

// TSL node chains are typed loosely here, as elsewhere in the terrain materials.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** The scene's light as the blooms see it. One set for every bloom; the lab (later, the world) writes it. */
export const BLOOM_LIGHT = {
  /** Seconds. Written by whoever draws the frame, so a capture can step it exactly. */
  time: uniform(0),
  /** 0 by day, 1 after dark: how alive the plants' own light is. */
  night: uniform(0),
  /** Towards the sun, in world space, and its colour times its strength. */
  sunDir: uniform(new THREE.Vector3(0.4, 0.7, 0.5)),
  sunColor: uniform(new THREE.Color(1, 1, 1)),
  /** The sky's colour, for the rim a petal catches from it. */
  sky: uniform(new THREE.Color(0.6, 0.75, 1)),
}

/** How far a mesh's bloom is open (0 bud, 1 star) and its own tempo: `userData.bloomOpen`, `userData.bloomPhase`. */
const openU = (uniform(1) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => object?.userData.bloomOpen ?? 1) as N
const phaseU = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => object?.userData.bloomPhase ?? 0) as N

export interface BloomLook {
  /** The species' one light. */
  light: number
  /** The outer face of a petal, claw to tip. */
  outerBase: number
  outerTip: number
  /** Strength of the plant's light at night (the lab's bloom pass does the rest). */
  gain?: number
}

export const STAR_BLOOM_LOOK: BloomLook = { light: 0x59ffd6, outerBase: 0x7fae84, outerTip: 0xa060b8 }
export const LOTUS_LOOK: BloomLook = { light: 0xff9ac8, outerBase: 0x6f8a4c, outerTip: 0xd97aa8, gain: 0.8 }

/** A colour as a constant node, in the renderer's working space. */
const rgb = (hex: number): N => { const c = new THREE.Color(hex); return vec3(c.r, c.g, c.b) }

const GAUSS: [number, number][] = [[0.0694318442, 0.1739274226], [0.3300094782, 0.3260725774], [0.6699905218, 0.3260725774], [0.9305681558, 0.1739274226]]

export function starBloomMaterial(atlas: THREE.Texture, table: THREE.Vector4[], look: BloomLook = STAR_BLOOM_LOOK): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, metalness: 0 })
  material.name = 'Star-bloom'
  const { time, night, sunDir, sunColor, sky } = BLOOM_LIGHT as Record<string, N>
  const rows = uniformArray(table, 'vec4') as N
  const elem = attribute('bloomElem', 'vec2') as N, local = attribute('bloomLocal', 'vec4') as N, off = attribute('bloomOff', 'vec4') as N
  const row = int(elem.x.add(0.5)).mul(4)
  const poseC = rows.element(row).toVar(), poseO = rows.element(row.add(1)).toVar(), frame = rows.element(row.add(2)).toVar(), anim = rows.element(row.add(3)).toVar()
  const t = local.x, kind = off.w, seed = frame.w
  const isAnim = step(0.5, kind), isRod = step(1.5, kind), isSheet = isAnim.mul(float(1).sub(isRod))

  // ---- Vertex: the unfurling ----
  /** This element's own progress: whorls further in start later. */
  const progress = openU.mul(1.25).sub(anim.x).clamp().toVar()
  /** A slow breath that loosens the bud and lets the open flower flex. Never below the pose. */
  const breath = sin(time.mul(1.5).add(phaseU).add(seed)).mul(0.5).add(0.5).mul(0.022)
  const swayClock = time.mul(1.3).add(seed).add(phaseU)
  const poseAt = (q: N) => {
    const e = smoothstep(0, 1, progress.mul(1.6).sub(q.mul(0.6)).clamp()).add(breath).toVar()
    const moving = e.clamp()
    const phi = mix(poseC.x.add(poseC.y.mul(q)).add(poseC.z.mul(q).mul(q)), poseO.x.add(poseO.y.mul(q)).add(poseO.z.mul(q).mul(q)), e)
      .add(anim.w.mul(q).mul(sin(swayClock.add(q.mul(2.4)))).mul(moving))
    const az = frame.x.add(mix(anim.y, anim.z, e).mul(q))
      .add(anim.w.mul(1.3).mul(q).mul(cos(swayClock.mul(0.83).add(seed.mul(1.7)).add(q.mul(1.9)))).mul(moving))
    return { e: moving, phi: phi.toVar(), az: az.toVar() }
  }
  const along = (p: { phi: N; az: N }) => vec3(sin(p.phi).mul(cos(p.az)), cos(p.phi), sin(p.phi).mul(sin(p.az)))
  const length = mix(poseC.w, poseO.w, smoothstep(0, 1, progress))
  let sum: N = vec3(0)
  for (const [x, w] of GAUSS) sum = sum.add(along(poseAt(t.mul(x))).mul(w))
  const centre = vec3(frame.y.mul(cos(frame.x)), frame.z, frame.y.mul(sin(frame.x))).add(sum.mul(length).mul(t)).toVar()
  const here = poseAt(t)
  const T = along(here).toVar()
  const round = vec3(sin(here.az).negate(), 0, cos(here.az)).toVar()
  const out = vec3(cos(here.phi).mul(cos(here.az)), sin(here.phi).negate(), cos(here.phi).mul(sin(here.az))).toVar()
  // A petal's cross section curls towards the axis while it is part of the bud, and towards
  // its own upper face once it has opened.
  const curlTilt = here.phi.mul(here.e)
  const curlFrom = vec3(cos(curlTilt).mul(cos(here.az)), sin(curlTilt).negate(), cos(curlTilt).mul(sin(here.az))).toVar()
  const curve = mix(local.z, local.w, here.e).max(0.01).toVar()
  const angle = local.y.mul(curve).toVar()
  const sheetPosition = centre.add(round.mul(sin(angle).div(curve))).sub(curlFrom.mul(float(1).sub(cos(angle)).div(curve)))
  const sheetNormal = normalize(cross(T, round.mul(cos(angle)).sub(curlFrom.mul(sin(angle)))))
  const rodPosition = centre.add(out.mul(off.x)).add(T.mul(off.y)).add(round.mul(off.z))
  const rodNormal = normalize(out.mul(normalLocal.x).add(T.mul(normalLocal.y)).add(round.mul(normalLocal.z)))
  const grown = mix(positionLocal, mix(rodPosition, sheetPosition, isSheet), isAnim)
  const grownNormal = mix(normalLocal, mix(rodNormal, sheetNormal, isSheet), isAnim)
  material.positionNode = grown

  // ---- Fragment ----
  const vSheet = isSheet.toVarying('v_bloomSheet'), vRod = isRod.toVarying('v_bloomRod')
  const vT = t.toVarying('v_bloomT'), vOwn = local.y.toVarying('v_bloomOwn'), vGlow = elem.y.toVarying('v_bloomGlow'), vSeed = elem.x.mul(1.7).toVarying('v_bloomSeed')
  const isFixed = float(1).sub(vSheet).sub(vRod).clamp()
  /** 1 on a petal's outer face. */
  const outer = vSheet.mul(faceDirection.mul(0.5).add(0.5))
  const inner = vSheet.mul(float(1).sub(faceDirection.mul(0.5).add(0.5)))
  // The outer face reads the tile beside the inner one.
  const atlasUV = (uv() as N).add(vec2(outer.mul(0.25), 0))
  const paint = (texture(atlas, atlasUV) as N).toVar()
  const detail = mix(paint.rgb, vec3(1), vRod)
  const mask = mix(paint.a, float(1), vRod)

  const smoothNormal = normalize(transformNormalToView(grownNormal).toVarying('v_bloomNormal')).mul(faceDirection)
  const relief = mix(float(2.2), mix(float(1.4), float(-0.5), inner), vSheet).mul(float(1).sub(vRod))
  material.normalNode = bumpMap((texture(atlas, atlasUV) as N).g, relief, smoothNormal)

  const tint = attribute('color', 'vec3') as N
  const outerTint = mix(rgb(look.outerBase), rgb(look.outerTip), smoothstep(0.05, 0.75, vT))
  const facing = (normalView as N).dot(positionViewDirection).abs().clamp()
  const edge = float(1).sub(facing)
  // Pearl: the hue slides as the surface turns away, a little further along the petal's length.
  const pearl = cos(edge.mul(1.5).add(vT.mul(0.35)).add(vec3(0, 0.33, 0.67)).mul(6.2832)).mul(0.5).add(0.5)
  const pearlAmount = inner.mul(0.45).add(vRod.mul(0.25)).add(outer.mul(0.1))
  // The outer face keeps a share of its whorl's own colour, so the inner whorls' backs are not the bud's.
  const base = mix(tint, mix(tint.mul(0.6), outerTint, 0.6), outer).mul(detail)
  const albedo = base.mul(mix(vec3(1), pearl.mul(0.9).add(0.55), pearlAmount)).toVar()
  material.colorNode = albedo
  material.roughnessNode = mix(float(0.86).sub(mask.mul(0.5)), mix(float(0.4), float(0.72), outer), vSheet).mul(float(1).sub(vRod.mul(0.7)))

  // Light through the petal: the sun on the far face, strongest looking towards it.
  const toEye = normalize(cameraPosition.sub(positionWorld))
  const farSide = (normalWorld as N).dot(sunDir).negate().clamp()
  const intoSun = toEye.dot(sunDir).negate().clamp()
  const thin = vSheet.mul(float(1).sub(mask.mul(0.5))).add(vRod.mul(0.8))
  const through = sunColor.mul(albedo.mul(vec3(1.25, 0.95, 0.8))).mul(farSide.mul(intoSun.mul(intoSun).mul(0.9).add(0.28))).mul(thin).mul(0.34)
  // A velvet rim from the sky, on petals and stamens only.
  const rim = sky.mul(albedo).mul(edge.mul(edge).mul(edge)).mul(vSheet.add(vRod)).mul(0.3)

  // The plant's own light.
  const lightColour = rgb(look.light)
  const breathing = sin(time.mul(1.5).add(phaseU).sub(vT.mul(2.2))).mul(0.5).add(0.5)
  const swell = smoothstep(0.2, 0.85, sin(time.mul(0.31).add(phaseU.mul(1.7))).mul(0.5).add(0.5).mul(sin(time.mul(0.19).add(phaseU.mul(2.3))).mul(0.5).add(0.5)).mul(1.7))
  const level = night.mul(breathing.mul(0.34).add(swell.mul(0.6)).add(0.28)).add(0.012)
  const bead = sin(vT.mul(9).sub(time.mul(2.2)).add(vSeed)).mul(0.5).add(0.5)
  const beads = bead.mul(bead).mul(bead).mul(bead).mul(0.75).add(0.14)
  const orb = step(0.9, vGlow)
  const sheetLight = mask.mul(mix(float(1), float(0.22), outer)).add(inner.mul(float(1).sub(vT)).mul(float(1).sub(vT)).mul(0.22))
  const rodLight = mix(beads, sin(time.mul(2).add(vSeed)).mul(0.3).add(2.4), orb)
  const fixedLight = paint.a.mul(vGlow).mul(sin(time.mul(1.1).add(phaseU).sub(vT.mul(5))).mul(0.4).add(0.6)).add(vOwn)
  const amount = sheetLight.mul(vSheet).mul(vGlow).add(rodLight.mul(vRod)).add(fixedLight.mul(isFixed))
  const ownLight = mix(lightColour, vec3(1, 0.95, 0.8), swell.mul(0.35)).mul(amount).mul(level).mul(look.gain ?? 1).mul(1.7)

  material.emissiveNode = through.add(rim).add(ownLight)
  return material
}
