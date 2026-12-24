/**
 * A piece a player places arrives (#542): a lit edge rises up the new geometry and the finished
 * surface resolves behind it. Three looks, chosen by `build.arrival`. The owner chose heat from clips
 * of all three on 24 December 2026; the others stay on the setting.
 *
 * Nothing here makes a material or a pipeline. `arrivalSweep` is a branch of the shared solid and
 * glass materials (biosphereFx.ts), compiled with them during the covered entry. A base at rest
 * pays one comparison per fragment: the whole look sits behind an `If` on the piece's age.
 *
 * What differs per base is three per-object uniforms read from the base root's `userData`
 * (`ARRIVAL_KEY`): when the piece was born, the upright cylinder it stands in and how tall it is,
 * all in the base's own frame. Every level of detail of a base hangs off that root, so a mesh
 * built later joins the same sweep with no bookkeeping. Geometry is whole and collides from the
 * first frame: the look only changes colour and glow, and nothing moves.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, float, max, normalLocal, positionLocal, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../../shared/params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const group = 'Build'

/** 0 off. 1 scan line, 2 lattice resolve, 3 heat set: the owner's choice, 24 December 2026. */
export const buildArrival = defineParam({
  id: 'build.arrival', label: 'Piece arrival look (0 off, 1 scan, 2 lattice, 3 heat)', group, scope: 'client',
  default: 3, min: 0, max: 3, step: 1,
})
/** As long as in the clips the look was chosen from. A piece can be driven on from its first frame. */
export const buildArrivalSeconds = defineParam({
  id: 'build.arrivalSeconds', label: 'Piece arrival time (s)', group, scope: 'client',
  default: 2.5, min: 0.3, max: 4, step: 0.05,
})
export const buildArrivalGlow = defineParam({
  id: 'build.arrivalGlow', label: 'Piece arrival glow', group, scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})

/** Where on a base root's `userData` its arrival is kept while it plays. */
export const ARRIVAL_KEY = 'baseArrival'

export interface ArrivalState {
  /** The base system's clock when the piece was placed, s. */
  readonly birth: number
  /** The piece in the base's frame: centre x, foot y, centre z, radius (m). */
  readonly cylinder: THREE.Vector4
  /** Foot to top of the new geometry, m. */
  readonly height: number
}

const REST: ArrivalState = { birth: -1e9, cylinder: new THREE.Vector4(0, 0, 0, 0), height: 1 }

function read(object: THREE.Object3D | null | undefined): ArrivalState {
  return (object?.parent?.userData?.[ARRIVAL_KEY] as ArrivalState | undefined) ?? REST
}

/** Share of the piece's height the edge and its falloff span. */
const BAND = 0.06

/**
 * The sweep at this fragment as `vec4(glow.rgb, shade)`: add the glow to the emissive and
 * multiply the surface colour by the shade. At rest it is `vec4(0, 0, 0, 1)`.
 */
export function arrivalSweep(clock: N, look: N, seconds: N, gain: N, tint: N): N {
  const birth = uniform(REST.birth).onObjectUpdate(({ object }) => read(object).birth)
  const cylinder = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => read(object).cylinder)
  const height = uniform(1).onObjectUpdate(({ object }) => read(object).height)
  return Fn(() => {
    const out = vec4(0, 0, 0, 1).toVar()
    const age = clock.sub(birth)
    If(look.greaterThan(0.5).and(age.lessThan(seconds)), () => {
      const p = positionLocal
      const within = float(1).sub(smoothstep(cylinder.w, cylinder.w.add(0.5), p.xz.sub(cylinder.xz).length()))
      const h = p.y.sub(cylinder.y).div(height.max(0.01))
      // The edge starts just under the foot and ends just over the top, so the first and last
      // frames are the plain finished surface below and above the piece.
      const front = age.div(seconds).mul(1 + 2 * BAND).sub(BAND)
      const d = h.sub(front)
      const ahead = smoothstep(0, BAND * 0.25, d).mul(within)
      const edge = float(1).sub(smoothstep(0, BAND, d.abs())).mul(within)
      const trail = smoothstep(-6 * BAND, 0, d).mul(float(1).sub(smoothstep(0, BAND * 0.25, d))).mul(within)

      const lattice = look.greaterThan(1.5).and(look.lessThan(2.5))
      const heat = look.greaterThan(2.5)

      // Look 2: a 2 m construction grid drawn on what has not resolved yet. A fixed line width,
      // with no screen derivatives, so it can stay inside this branch. A face lying in a grid
      // plane would light whole, so each axis is dropped on faces that look along it.
      const cell = p.div(2).add(0.5).fract().sub(0.5).abs()
      const lines = vec3(1).sub(smoothstep(0.012, 0.03, cell)).mul(vec3(1).sub(normalLocal.abs()))
      const grid = max(lines.x, max(lines.y, lines.z))

      // Strengths sized to stay under the bloom's white: at 6 and 9 the scan and the heat both
      // clipped to one white blob and could not be told apart (Nexus frames, 23 December 2026).
      const scanGlow = tint.mul(edge.mul(edge).mul(2.5))
      const latticeGlow = tint.mul(edge.mul(1.5).add(grid.mul(ahead).mul(2.2)))
      // Heat is orange at the edge and cools to deep red behind it; the scan is the base's own tint.
      const heatGlow = vec3(1, 0.58, 0.2).mul(edge.mul(4)).add(vec3(1, 0.28, 0.05).mul(trail.mul(trail).mul(2.2)))
      const glow = heat.select(heatGlow, lattice.select(latticeGlow, scanGlow))
      // How dark the piece is before the edge reaches it: a dim silhouette, near black under
      // the lattice, or cold metal waiting for the heat.
      const unresolved = heat.select(0.32, lattice.select(0.03, 0.1))
      out.assign(vec4(glow.mul(gain), float(1).sub(ahead.mul(float(1).sub(unresolved)))))
    })
    return out
  })()
}
