/**
 * Fire's violet galactic clouds, high in its dark sky by day and by night (#1813; the owner chose "Violet clouds").
 *
 * Gas, not marble: one light warp, a few rough octaves, and dust taken out of it by a second pattern. The pattern
 * lies on a map of the dome that keeps angles, so nothing streaks near the horizon. Plain arithmetic: no texture,
 * no sampler. Phones leave out the second warp and the finest octaves, which a small screen cannot show.
 */
import { clamp, float, mix, smoothstep, vec2, vec3 } from 'three/tsl'
import { FIRE_COSMIC_VAULT } from '../weather/volcanicSky'

// TSL arithmetic over scalar and vector nodes.
type N = any

/** Turns each octave against the last, so no two share an axis. */
const turn = (p: N): N => vec2(p.x.mul(0.8).sub(p.y.mul(0.6)), p.x.mul(0.6).add(p.y.mul(0.8)))

/** The light the clouds add along `direction`, before storm ash and the sky's own fades. Call it inside an If: it is for the upper dome only. */
export function fireGalaxyNode(noise: (p: N) => N, direction: N, lean: boolean): N {
  const V = FIRE_COSMIC_VAULT
  const p = direction.xz.div(direction.y.max(-0.2).add(1)).mul(V.nebulaScale).toVar() as N
  const warp = vec2(noise(p.mul(0.8).add(vec2(3.7, 9.2))), noise(p.mul(0.8).add(vec2(-7.1, 2.3)))).toVar() as N
  const bent = p.add(warp.mul(V.nebulaWarp)) as N
  const q = (lean ? bent : bent.add(vec2(noise(p.mul(2.6).add(vec2(1.9, -4.4))), noise(p.mul(2.6).add(vec2(6.3, 5.8)))).mul(V.nebulaWarp * 0.38))).toVar() as N
  const q2 = turn(q.mul(2.13)).add(5.1).toVar() as N
  const q3 = turn(q2.mul(2.07)).add(1.7).toVar() as N
  const o2 = noise(q2).toVar() as N, o3 = noise(q3).toVar() as N
  let fine: N = float(0)
  if (!lean) {
    const q4 = turn(q3.mul(2.11)).add(8.3).toVar() as N
    fine = noise(q4).mul(0.14).add(noise(turn(q4.mul(2.03)).add(2.9)).mul(0.085)).toVar()
  }
  const body = noise(q).mul(0.42).add(o2.mul(0.27)).add(o3.mul(lean ? 0.28 : 0.2)).add(fine).mul(0.5).add(0.5)
  const gas = smoothstep(V.nebulaLow, 1.02, body).toVar() as N
  const patches = noise(q.mul(1.7).add(vec2(13.1, -6.4))).mul(0.5).add(o3.mul(0.3)).add(fine.mul(1.3))
  const dust = clamp(smoothstep(0.02, 0.5, patches).mul(0.7 * V.nebulaDust), 0, 1)
  const hue = smoothstep(-0.5, 0.5, warp.y.add(o2.mul(0.25)))
  return mix(vec3(...V.nebulaBlue), vec3(...V.nebulaViolet), hue).mul(gas)
    .add(vec3(...V.nebulaCore).mul(gas.mul(gas).mul(gas)).mul(0.6))
    .mul(float(1).sub(dust)).mul(V.nebula)
}
