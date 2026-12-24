/**
 * The sun's shadow maps, read for lit air (#890).
 *
 * The shadow maps hold the flat world, and their light runs straight across it. The world is drawn on
 * a sphere round the camera (curve.ts), where the straight line to the sun climbs over land the flat
 * one runs into. Close to what casts the shadow the two agree. Hundreds of metres on they do not, and
 * a rock on a summit drew a hard edge through open, sunlit mist beside the sun.
 *
 * So shade found in a map is checked. The map's depth says how far off the thing casting it stands.
 * The place on the flat world whose flat line meets, at that distance, what the drawn line from here
 * meets there is looked up instead (`drawnPlace`). If that is lit, so is the mist. The check only runs
 * where a map says shade, only takes shade away, and fades out over the last metres above the land,
 * where mist lies in the shadow the ground wears.
 *
 * The looks can run out while each still finds another thing at another distance. A map keeps only the
 * surface nearest the sun, so that happens behind real rocks at dusk as well as in open air under a
 * far summit. Such mist is drawn in shade, which keeps the dusk's shafts sharp. But only shade two
 * looks agree on counts as the edge of a beam (froxelSun.ts `keptGlow`): the unproven scraps in open
 * air each lifted a whole sight line to full glow and drew white patches beside the summit.
 *
 * WebGL 2 cannot read the depth of a map it compares against, so there the map's answer stands. Its shade
 * is proven only in the last metres over the land, where nothing is looked up elsewhere anyway: enough for
 * the shafts between trees, not for a beam high in the air.
 */
import type { Matrix4, Vector4 } from 'three/webgpu'
import { Break, If, Loop, atan, clamp, cos, dot, float, floor, ivec2, max, mix, sin, smoothstep, step, vec2, vec3, vec4 } from 'three/tsl'
import { curveRadiusNode, curveStateNode } from '../../world/curve'

type N = any // TSL node
type P3 = { x: number; y: number; z: number }

/** A place this near a map's edge is left to the next, wider map. */
const EDGE = 0.01
/** Looks at the maps for one place: the first, then the checks. */
const LOOKS = 3
/** Something nearer than this along the light, metres, casts the same shadow drawn or flat. */
const NEAR = 8
/** Two looks this close together, metres, met the same thing: the shade is proven. */
const SAME = 6

export interface CascadeSlot {
  readonly map: N
  readonly matrix: N
  readonly bias: N
  readonly size: N
  /** Toward the light (xyz) and the metres its depth range covers (w): `cascadeAxis`. */
  readonly axis: N
}

/** A shadow map's own axis toward the light, and the metres between depth 0 and 1. */
export function cascadeAxis(matrix: Matrix4, reversedDepth: boolean, out: Vector4): Vector4 {
  const e = matrix.elements, scale = Math.hypot(e[2], e[6], e[10])
  if (!(scale > 1e-9)) return out.set(0, 1, 0, 0)
  const k = (reversedDepth ? 1 : -1) / scale
  return out.set(e[2] * k, e[6] * k, e[10] * k, 1 / scale)
}

/**
 * The flat place whose flat line toward the light meets, `far` metres on, what the drawn line from
 * the flat place `p` meets there. `cam` is the camera's ground point, `R` the drawn planet's radius.
 */
export function drawnPlace(p: P3, light: P3, far: number, cam: { x: number; z: number }, R: number): P3 {
  const dx = p.x - cam.x, dz = p.z - cam.z, d = Math.hypot(dx, dz), t = d / R, r = R + p.y
  const k = r * Math.sin(t) / Math.max(d, 1e-3)
  const qx = dx * k + light.x * far, qy = r * Math.cos(t) + light.y * far, qz = dz * k + light.z * far
  const across = Math.max(1e-3, Math.hypot(qx, qz)), length = Math.hypot(across, qy)
  // An arc tangent, not an arc cosine: near the camera the cosine is too close to 1 for a 32 bit float.
  const arc = R * Math.atan2(across, qy) / across
  return { x: cam.x + qx * arc - light.x * far, y: length - R - light.y * far, z: cam.z + qz * arc - light.z * far }
}
/**
 * `cascadeLight`'s looks, for one place: whether its mist is drawn in shade, and whether that shade is
 * proven. `far` is the metres from a place to what a map says shades it, or null where it says lit.
 */
export function looksAt(p: P3, light: P3, far: (at: P3) => number | null, cam: { x: number; z: number }, R: number): { shaded: boolean; proven: boolean } {
  let at = p
  for (let i = 0; i < LOOKS; i++) {
    const t = far(at)
    if (t === null) return { shaded: false, proven: false }
    if (t < NEAR) return { shaded: true, proven: true }
    const next = drawnPlace(p, light, t, cam, R)
    if (Math.hypot(next.x - at.x, next.y - at.y, next.z - at.z) < SAME) return { shaded: true, proven: true }
    at = next
  }
  return { shaded: true, proven: false }
}
const drawnPlaceNode = (p: N, light: N, far: N): N => {
  const R = curveRadiusNode as N, cam = (curveStateNode as N).xy
  const flat = p.xz.sub(cam).toVar()
  const d = flat.length().max(1e-3).toVar(), t = d.div(R).toVar(), r = R.add(p.y).toVar()
  const level = flat.mul(r.mul(sin(t)).div(d)).add(light.xz.mul(far)).toVar()
  const up = r.mul(cos(t)).add(light.y.mul(far)).toVar()
  const across = level.length().max(1e-3).toVar()
  const arc = level.mul(R.mul(atan(across, up)).div(across)).add(cam)
  return vec3(arc.x, vec2(across, up).length().sub(R), arc.y).sub(light.mul(far))
}

/**
 * Share of the direct light the shadow maps let through to a place of the flat world: x to light the
 * mist by, y the same with unproven shade left out, for what counts as a beam's edge. `count` is how
 * many slots are live, `land` how much of the check applies there (`overLand`), if the land is known.
 */
export function cascadeLight(
  world: N, slots: readonly CascadeSlot[], count: N,
  options: { reversedDepth: boolean; webgpu: boolean; hasCompare: boolean; land?: () => N },
): N {
  const { reversedDepth, webgpu, hasCompare, land } = options
  const place = vec3(world).toVar(), lit = float(0).toVar(), looked = float(0).toVar()
  Loop(webgpu ? LOOKS : 1, () => {
    const found = float(0).toVar(), hit = float(1).toVar(), far = float(0).toVar(), light = vec3(0, 1, 0).toVar()
    slots.forEach((slot, i) => {
      If(found.lessThan(0.5).and(count.greaterThan(i + 0.5)), () => {
        const c = slot.matrix.mul(vec4(place, 1)).xyz.toVar()
        const inside = c.x.greaterThan(EDGE).and(c.x.lessThan(1 - EDGE)).and(c.y.greaterThan(EDGE)).and(c.y.lessThan(1 - EDGE)).and(c.z.greaterThan(0)).and(c.z.lessThan(1))
        If(inside, () => {
          // The same lookup three's ShadowNode makes: y flipped, bias toward the light.
          const at = vec2(c.x, c.y.oneMinus()).toVar(), z = reversedDepth ? c.z.sub(slot.bias) : c.z.add(slot.bias)
          const depth = () => slot.map.load(ivec2(clamp(floor(at.mul(slot.size)) as N, vec2(0), slot.size.sub(1) as N) as N)).r
          if (webgpu && !hasCompare) {
            const stored = depth().toVar()
            hit.assign(reversedDepth ? step(stored, z) : step(z, stored))
          } else hit.assign(slot.map.sample(at).compare(z))
          if (webgpu) {
            If(hit.lessThan(0.99), () => {
              far.assign((reversedDepth ? depth().sub(c.z) : c.z.sub(depth())).mul(slot.axis.w))
              light.assign(slot.axis.xyz)
            })
          }
          found.assign(1)
        })
      })
    })
    lit.assign(max(lit, hit))
    if (webgpu) {
      If(lit.greaterThanEqual(0.99).or(far.lessThan(NEAR)).or((curveStateNode as N).z.lessThanEqual(0)), () => { Break() })
      const drawn = drawnPlaceNode(world, light, far)
      const next = (land ? mix(world, drawn, land()) : drawn).toVar()
      If(next.distance(place).lessThan(SAME), () => { Break() })
      place.assign(next)
      looked.addAssign(1)
    }
  })
  // `looked` reaches LOOKS only where they ran out (`looksAt`).
  return vec2(lit, webgpu ? max(lit, step(LOOKS - 0.5, looked)) : land ? mix(lit, float(1), land()) : 1)
}

/** How much of the check applies `above` metres over the land: none on it, all of it past `clear` and a half. */
export const overLand = (above: N, clear: number): N => smoothstep(clear * 0.5, clear * 1.5, above)
