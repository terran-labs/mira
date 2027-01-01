/**
 * How far the water is lifted from its rest level at a place, as it is drawn there: the waves the physics
 * floats on, and the chop and ripples only the water's own mesh has (issue 1011).
 *
 * The lane lead on the lily pads, 25 December 2026: after a crossing, pads lay under the surface and shone
 * through it. A hull's wake lives in the ripple field on the graphics card, so nothing placed on the CPU can
 * ride it. This sums the same nodes the sea's vertices do (surface.ts, mobileSea.ts), for the vertices of
 * something light enough to lie on the water.
 */
import { Fn, If, Loop, abs, cameraPosition, ceil, exp2, float, floor, fract, log2, max, mix, renderGroup, select, uniform, vec2, vec3 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { qualityLevel } from '../../core/quality'
import { clipmapLayoutFor } from './clipmap'
import { lensNearSea, useLensSeaVertex } from './drawnSurface'
import { inlandShoal, seaShoal, shoalNode } from './localSurface'
import { rippleField } from './ripples'
import { detailHeight } from './seaDetail'
import { withLiveSurface } from './sideOfSurface'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** The sea mesh's finest cell, metres, and one over half that ring's width. */
const gridVec = new THREE.Vector2(1, 1 / 32)
const seaGrid: N = uniform(gridVec).setGroup(renderGroup).onRenderUpdate(() => {
  const { base, cells } = clipmapLayoutFor(qualityLevel.value)
  return gridVec.set(base, 2 / (cells * base))
})

/** The cell the sea's mesh judges its waves by at `xz` (`fadeCell`, clipmap.ts): it doubles across each ring's edge. */
function seaCellNode(xz: N): N {
  const off: N = abs(xz.sub(cameraPosition.xz))
  const edge = max(off.x, off.y).mul(seaGrid.y).toVar()
  const ring = exp2(ceil(log2(edge.max(1e-3))).max(0)).toVar()
  const m = edge.div(ring).sub(0.75).div(0.22).clamp(0, 1).toVar()
  return seaGrid.x.mul(ring).mul(float(1).add(m.mul(m).mul(float(3).sub(m.mul(2)))))
}

/**
 * Metres above rest at flat world `xz`. 0 where no water is live. Inline in a Fn. It takes no height: the tip of a tall
 * lotus must rise with its foot, or the flower stretches.
 */
function liftAt(at: N, above?: N): N {
  const out = float(0).toVar(), xz = vec2(at).toVar()
  withLiveSurface(vec3(xz.x, 0, xz.y), undefined, (surface, wet, { rest, depth, seaShare }) => {
    If(wet.greaterThan(0.5), () => {
      const shoal = mix(shoalNode(depth, inlandShoal), shoalNode(depth, seaShoal), seaShare)
      const detail = detailHeight(xz, seaCellNode(xz).toVar()).mul(mix(float(0.4), float(1), seaShare))
      out.assign(surface.sub(rest).add(detail.add(rippleField.rippleLift(xz).mul(seaShare)).mul(shoal)))
      // At the eye some vertices of the sea are replaced by the camera's
      // baked patch. Blend just those corners, keeping the single wave
      // sample for the rest. The checkerboard matches clipmapIndices.
      if (above) If(above.mul(lensNearSea).mul(seaShare).greaterThan(0), () => {
        const g = xz.div(seaGrid.x).toVar(), i: N = floor(g).toVar()
        const odd = fract(i.x.add(i.y).mul(.5)).greaterThan(.25)
        const flip = (p: N) => vec2(select(odd, p.x.oneMinus(), p.x), p.y)
        const f = flip(g.sub(i)).toVar()
        const middle = select(f.x.greaterThan(f.y), vec2(1, 0), vec2(0, 1))
        const wave = rest.add(out).toVar()
        Loop(3, ({ i: k }) => {
          const corner = select(k.equal(0), vec2(0), select(k.equal(1), middle, vec2(1)))
          const w = select(k.equal(0), f.x.max(f.y).oneMinus(), select(k.equal(1), abs(f.x.sub(f.y)), f.x.min(f.y)))
          useLensSeaVertex(i.add(flip(corner)).mul(seaGrid.x), seaGrid.x, h => {
            out.addAssign(h.sub(wave).mul(w).mul(above).mul(seaShare))
          })
        })
      })
    })
  }, true, above)
  return out
}

export const drawnWaterLift: (xz: N) => N = Fn(([at]: [N]) => liftAt(at))
export const drawnPadLift: (xz: N, above: N) => N = Fn(([at, above]: [N, N]) => liftAt(at, above))
