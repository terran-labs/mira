import { Fn, If, cameraPosition, float, int, max, mix, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import type { GroundNode } from './material'
import {
  PACK_ROLE_COVER, PACK_ROLE_LOOSE, PACK_ROLE_SHORE, PACK_ROLE_WALL, packAlbedoLayer, packNormalLayer,
  type LayeredGroundLook,
} from './pbrTerrainPackRegistry'
import {
  luma, sampleAlbedoGrad, sampleNormRoughGrad, triAlbedoGradFn, triNormalRoughGradFn, triWeights,
} from './pbrTerrainPacks'

/**
 * Layered ground shading for a biome ground pack (#926): the pack's four roles laid over the
 * generated ground by height over the water and by slope.
 *
 *   ground cover   everywhere above the shore (the base)
 *   shore or bed   from the sea bed up to the top of the beach
 *   loose rock     on the slopes under a wall, and cropping out of the shore round the waterline
 *   wall rock      on steep faces, triplanar
 *
 * Which surfaces those are, how large they tile and how they are tinted is the pack's data
 * (`LayeredGroundLook` in pbrTerrainPackRegistry.ts); nothing here names a biome. A layer never
 * simply replaces the generated colour: `share` of it is the photographed surface, and the rest
 * is the generated colour carrying the layer's detail, so a world keeps its palette, its wet
 * shore and its shading, and falls back to exactly that generated ground when the pack is off
 * or fails to load.
 *
 * Every lookup uses the seam-shifted position (#784) and explicit gradients, so the taps are
 * legal inside the branches that skip a layer where it has no weight.
 */
export interface LayeredGroundInputs {
  /** World position, and the same position shifted for the world seam (shadeAt). */
  p: GroundNode
  pN: GroundNode
  /** Screen derivatives of the world position. */
  dpx: GroundNode
  dpy: GroundNode
  /** World-space surface normal. */
  normal: GroundNode
  /** Height over the water in metres, negative on the bed. */
  aboveWater: GroundNode
  /** The ground's shared noise fields, about -1..1. */
  big: GroundNode
  mid: GroundNode
  fine: GroundNode
  /** 1 on natural ground, 0 on roads and pads. */
  natural: GroundNode
  /** Wet shore amount 0..1. */
  wet: GroundNode
  /** The generated ground colour this is laid over. */
  generated: GroundNode
  /** Close-range second taps (tiers that can afford them). */
  rich: boolean
}

export interface LayeredGroundResult {
  /** The finished colour: the layers on natural ground, the generated colour on roads and pads. */
  colour: GroundNode
  /** World-space normal perturbation, to be projected onto the surface. */
  normalDelta: GroundNode
  roughness: GroundNode
  /** How much of the normal and roughness to use over the generated ground's. */
  weight: GroundNode
}

export function pbrLayeredGroundSurface(packNode: GroundNode, look: LayeredGroundLook, input: LayeredGroundInputs): LayeredGroundResult {
  const { p, pN, dpx, dpy, normal, aboveWater, big, mid, fine, natural, wet, generated, rich } = input
  const up = vec3(normal).normalize().toVar()
  const slope = float(1).sub(up.y).toVar()
  const h = float(aboveWater).toVar()
  const camD = cameraPosition.sub(p).length().toVar()
  const closeFade = float(1).sub(smoothstep(24, 80, camD)).toVar()
  const detailFade = float(1).sub(smoothstep(120, 320, camD)).toVar()
  const normalFade = float(1).sub(smoothstep(450, 1200, camD)).toVar()
  const gx = vec3(dpx).toVar()
  const gy = vec3(dpy).toVar()
  const dX = vec2(gx.x, gx.z).toVar()
  const dY = vec2(gy.x, gy.z).toVar()
  const xz = vec2(pN.x, pN.z).toVar()
  // A slow warp from the shared fields so a broad beach or wall never shows its repeat.
  const warp = vec2(float(big).mul(0.18).add(float(mid).mul(0.06)), float(mid).mul(0.14).sub(float(big).mul(0.08))).toVar()

  // Where each role lies. Edges are broken by the shared fields, never straight contour lines.
  const wall = smoothstep(look.wallSlope[0], look.wallSlope[1], slope.add(float(mid).mul(0.03)).add(float(fine).mul(0.015))).toVar()
  const offWall = float(1).sub(wall)
  const scree = smoothstep(look.looseSlope[0], look.looseSlope[1], slope.add(float(fine).mul(0.02))).mul(look.looseStrength)
  const tideBand = smoothstep(look.tideRock[0], look.tideRock[0] + 0.8, h).mul(float(1).sub(smoothstep(look.tideRock[1] - 0.6, look.tideRock[1], h)))
  const tidePatch = smoothstep(0.05, 0.5, float(big).mul(0.6).add(float(mid).mul(0.5)))
  const loose = max(scree, tideBand.mul(tidePatch).mul(look.tideRockStrength)).mul(offWall).clamp(0, 1).toVar()
  const shore = float(1).sub(smoothstep(look.shoreTop[0], look.shoreTop[1], h.add(float(mid).mul(0.35)).add(float(fine).mul(0.12)))).toVar()
  const wetK = float(wet).clamp(0, 1).toVar()
  const weight = float(natural).clamp(0, 1).toVar()
  // The generated colour is a large graph: evaluate it once, however many roles read it.
  const gen = vec3(generated).toVar()

  const scale = (role: number, which: 0 | 1) => 1 / look.tile[role][which]
  // The close tap of a planar role is turned 42 degrees so its repeat never lines up with the broad one.
  const turned = (v: GroundNode, s: number) => vec2(v.x.mul(0.74).sub(v.y.mul(0.67)), v.x.mul(0.67).add(v.y.mul(0.74))).mul(s)

  /** A layer's photographed colour over the generated one: `share` of the surface itself, the rest the generated hue with the layer's detail. */
  const dress = (tex: GroundNode, role: number) => {
    const detail = luma(tex).div(look.meanLuma[role]).clamp(0.45, 1.7)
    const [r, g, b] = look.tint[role]
    const photo = vec3(tex).mul(vec3(r, g, b)).mul(float(1).sub(wetK.mul(look.wetDarken)))
    return mix(gen.mul(detail), photo, look.share[role])
  }

  /** Albedo of a flat-lying role: a broad tap, and on rich tiers a close one that fades out with distance. */
  const planarAlbedo = (role: number) => {
    const sA = scale(role, 0), sB = scale(role, 1)
    const layer = int(packAlbedoLayer(role))
    const broad = sampleAlbedoGrad(packNode, xz.mul(sA).add(warp.mul(0.3)), dX.mul(sA), dY.mul(sA), layer).toVar()
    if (rich) {
      If(closeFade.greaterThan(0.01), () => {
        const close = sampleAlbedoGrad(packNode, turned(xz, sB).add(warp.mul(0.12)), turned(dX, sB), turned(dY, sB), layer)
        // The close tap adds its detail round the broad tap's tone, so the two scales do not average to mud.
        const gain = luma(close).div(look.meanLuma[role]).clamp(0.5, 1.6)
        broad.assign(mix(broad, broad.mul(gain).mul(0.5).add(close.mul(0.5)), closeFade.mul(0.7)))
      })
    }
    return broad
  }

  /** Normal (xz tilt) and roughness of a flat-lying role, at its close tile where the relief is seen. */
  const planarRelief = (role: number, strength: number) => {
    const sB = scale(role, 1)
    const nr = sampleNormRoughGrad(packNode, turned(xz, sB).add(warp.mul(0.12)), turned(dX, sB), turned(dY, sB), int(packNormalLayer(role))).toVar()
    // Undo the tap's turn so the tilt points the way the pattern does.
    const tx = nr.x.mul(2).sub(1), ty = nr.y.mul(2).sub(1)
    const tilt = vec2(tx.mul(0.74).add(ty.mul(0.67)), ty.mul(0.74).sub(tx.mul(0.67)))
    return vec4(vec3(tilt.x, 0, tilt.y).mul(strength), nr.z)
  }

  const colour = Fn(() => {
    const out = dress(planarAlbedo(PACK_ROLE_COVER), PACK_ROLE_COVER).toVar()
    If(shore.greaterThan(0.002), () => {
      out.assign(mix(out, dress(planarAlbedo(PACK_ROLE_SHORE), PACK_ROLE_SHORE), shore))
    })
    If(loose.greaterThan(0.002), () => {
      out.assign(mix(out, dress(planarAlbedo(PACK_ROLE_LOOSE), PACK_ROLE_LOOSE), loose))
    })
    If(wall.greaterThan(0.002), () => {
      const w = triWeights(up).toVar()
      const sA = scale(PACK_ROLE_WALL, 0), sB = scale(PACK_ROLE_WALL, 1)
      const layer = int(packAlbedoLayer(PACK_ROLE_WALL))
      const pA = vec3(pN).mul(sA).add(vec3(warp.x, warp.y, warp.x.negate()).mul(0.05))
      const face = triAlbedoGradFn(packNode, pA, gx.mul(sA), gy.mul(sA), w, layer).toVar()
      if (rich) {
        If(detailFade.greaterThan(0.01), () => {
          const close = triAlbedoGradFn(packNode, vec3(pN).mul(sB), gx.mul(sB), gy.mul(sB), w, layer)
          const gain = luma(close).div(look.meanLuma[PACK_ROLE_WALL]).clamp(0.5, 1.6)
          face.assign(mix(face, face.mul(gain).mul(0.5).add(close.mul(0.5)), detailFade.mul(0.6)))
        })
      }
      out.assign(mix(out, dress(face, PACK_ROLE_WALL), wall))
    })
    // Roads and pads keep the generated colour. Mixed here so that large graph is read once.
    return mix(gen, out, weight)
  })().toVar()

  const relief = Fn(() => {
    const cover = planarRelief(PACK_ROLE_COVER, 1.1).toVar()
    const outN = cover.xyz.mul(detailFade).toVar()
    const outR = float(cover.w).toVar()
    If(shore.greaterThan(0.002), () => {
      const s = planarRelief(PACK_ROLE_SHORE, 0.9).toVar()
      outN.assign(mix(outN, s.xyz.mul(detailFade), shore))
      outR.assign(mix(outR, s.w, shore))
    })
    If(loose.greaterThan(0.002), () => {
      const l = planarRelief(PACK_ROLE_LOOSE, 1.15).toVar()
      outN.assign(mix(outN, l.xyz.mul(normalFade), loose))
      outR.assign(mix(outR, l.w, loose))
    })
    If(wall.greaterThan(0.002), () => {
      const w = triWeights(up).toVar()
      const sA = scale(PACK_ROLE_WALL, 0), sB = scale(PACK_ROLE_WALL, 1)
      const layer = int(packNormalLayer(PACK_ROLE_WALL))
      const pA = vec3(pN).mul(sA).add(vec3(warp.x, warp.y, warp.x.negate()).mul(0.05))
      const nA = triNormalRoughGradFn(packNode, pA, gx.mul(sA), gy.mul(sA), up, w, layer).toVar()
      const delta = nA.xyz.mul(1.05).toVar()
      const rough = float(nA.w).toVar()
      if (rich) {
        If(detailFade.greaterThan(0.01), () => {
          const nB = triNormalRoughGradFn(packNode, vec3(pN).mul(sB), gx.mul(sB), gy.mul(sB), up, w, layer)
          delta.addAssign(nB.xyz.mul(0.7).mul(detailFade))
          rough.assign(mix(rough, nB.w, detailFade.mul(0.5)))
        })
      }
      outN.assign(mix(outN, delta.mul(normalFade), wall))
      outR.assign(mix(outR, rough, wall))
    })
    // A wet shore is smoother, but never glassy: the material's own wet sheen still applies on top.
    outR.assign(mix(outR, outR.mul(0.72), wetK))
    return vec4(outN, outR.clamp(0.3, 0.98))
  })().toVar()

  return {
    colour,
    normalDelta: relief.xyz,
    roughness: relief.w,
    weight,
  }
}
