import { float, fwidth, mix, smoothstep, vec2 } from 'three/tsl'

type N = any // Three's arithmetic nodes.

// Linear reflectance. The exposed bank carries more green than the damp shaft.
export const BURROW_BANK = [.16, .135, .063] as const
export const BURROW_EARTH = [.068, .036, .017] as const

/** Relief across the opening, from the exposed lip to the shaded shaft. */
export function burrowShade(p: N, light: N, seed: N): N {
  const q = vec2(p.x, p.y.mul(seed.mul(.09).add(1.04))).toVar()
  // Break the lip's outline slightly where the claw scooped away the sand.
  const r = q.length().add(q.x.mul(q.y).mul(.05)).add(q.x.mul(6).sin().mul(q.y).mul(.014)).toVar()
  const edge = fwidth(r).mul(.72).clamp(.012, .18).toVar()
  // When the light is directly overhead the overhang on the slanted
  // side of the shaft shades the wall beneath it.
  const azimuth = mix(vec2(0, -1), light, smoothstep(.01, .34, light.dot(light)))
  const facing = q.dot(azimuth).div(r.max(.001)).clamp(-1, 1).toVar()
  const mouth = float(1).sub(smoothstep(float(1).sub(edge), edge.add(1), r))

  // Measure depth across the strip between the lip and the offset shaft.
  // The far inner wall faces the source. The near wall sits under the lip.
  const throat = q.add(vec2(.045, seed.mul(.08).add(.23))).length().toVar()
  const drop = float(1).sub(r).max(0).toVar()
  const depth = drop.div(drop.add(throat.sub(.32).max(0)).max(.001)).toVar()
  const shadow = smoothstep(-.86, .78, facing)
  const lip = shadow.mul(.54).add(.05)
  const inside = mix(lip, 1, depth.mul(float(1.65).sub(depth.mul(.65))))

  // A single crescent. Keep the crest at the underlying sand colour,
  // with a narrow contact shadow even under the high midday sun.
  const sweep = smoothstep(-.17, .87, q.y.add(q.x.mul(seed.sub(.5).mul(.47)))).toVar()
  const t = r.sub(1).div(sweep.mul(.48).add(.115).add(q.x.mul(8).sin().mul(.028))).toVar()
  const inner = float(1).sub(smoothstep(.02, .39, t)).mul(facing.mul(.36).add(.38))
  const outer = smoothstep(.38, .60, t).mul(float(1).sub(smoothstep(.60, 1, t)))
  const bank = inner.add(outer.mul(float(.67).sub(facing.mul(.22)))).mul(sweep)
  const shade = mix(bank, inside, mouth).toVar()

  // The little balls of sand left by the claws, with contact shade at the base.
  const pellet = (x: number, y: number, radius: number) => {
    const v = q.sub(vec2(x, seed.mul(.14).add(y))).div(radius).toVar()
    const d = v.length().toVar()
    const shadow = float(.64).sub(v.dot(azimuth).mul(.84)).clamp(0, .91)
    return shadow.mul(float(1).sub(smoothstep(.73, 1.22, d)))
  }
  return shade.max(pellet(-1.12, .64, .098)).max(pellet(-1.02, .91, .063)).max(pellet(.94, 1.08, .075))
}
