import { float, fwidth, mix, smoothstep, vec2 } from 'three/tsl'

type N = any // Three's arithmetic nodes.

/** The opening is cut across the slope. Keep the sand's own colour and grain
 * throughout by shading the beach already lit beneath the mark. */
export function burrowShade(p: N, light: N, seed: N): N {
  const q = vec2(p.x, p.y.mul(seed.mul(.16).add(1.06))).toVar()
  // The edge follows a short scoop, with a slight change of curvature
  // across the mouth. No repeated spokes or concentric border.
  const r = q.length().add(q.x.mul(q.y).mul(.033)).toVar()
  const edge = fwidth(r).mul(.56).clamp(.009, .18).toVar()
  const facing = q.dot(light).div(r.max(.001)).clamp(-1, 1).toVar()
  // The shaft slopes away from the lip. Light hits its far wall, while
  // the near wall overhangs the deep, slightly displaced throat.
  const throat = q.add(vec2(.035, seed.mul(.13).add(.055))).length()
  const wall = smoothstep(.28, 1.06, throat).mul(smoothstep(.12, 1, r))
  const inside = float(1.066).sub(wall.mul(float(.54).sub(facing.mul(.36))))
  const mouth = float(1).sub(smoothstep(float(1).sub(edge), edge.add(1), r))

  // One sweep of excavated sand. The crest narrows at both ends and the
  // face looking into the light returns to the brightness of open sand.
  const sweep = smoothstep(-.18, .96, q.y.add(q.x.mul(seed.sub(.5).mul(.45)))).toVar()
  const t = r.sub(1).div(sweep.mul(.44).add(.13)).toVar()
  const face = smoothstep(.12, .67, t).mul(2).sub(1)
  const ridge = smoothstep(.18, .42, t).mul(float(1).sub(smoothstep(.42, .65, t)))
  const bank = float(.29).sub(facing.mul(face).mul(.4)).sub(ridge.mul(.31))
  const shade = mix(bank.max(0).mul(sweep).mul(float(1).sub(smoothstep(.53, 1, t))), inside, mouth).toVar()

  // The little balls of sand left by the claws, with contact shade at the base.
  const pellet = (x: number, y: number, radius: number) => {
    const v = q.sub(vec2(x, seed.mul(.14).add(y))).div(radius).toVar()
    const d = v.length().toVar()
    const shadow = float(.4).sub(v.dot(light).mul(.65)).clamp(0, .76)
    return shadow.mul(float(1).sub(smoothstep(.73, 1.22, d)))
  }
  return shade.max(pellet(-1.12, .64, .098)).max(pellet(-1.02, .91, .063)).max(pellet(.94, 1.08, .075))
}
