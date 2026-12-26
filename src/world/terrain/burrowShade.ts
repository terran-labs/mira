import { float, fwidth, mix, smoothstep, vec2 } from 'three/tsl'

type N = any // Three's arithmetic nodes.

/** The opening is cut across the slope. Keep the sand's own colour and grain
 * throughout by shading the beach already lit beneath the mark. */
export function burrowShade(p: N, light: N, seed: N): N {
  const q = vec2(p.x, p.y.mul(seed.mul(.09).add(1.04))).toVar()
  // Break the lip's outline slightly where the claw scooped away the sand.
  const r = q.length().add(q.x.mul(q.y).mul(.05)).add(q.x.mul(6).sin().mul(q.y).mul(.014)).toVar()
  const edge = fwidth(r).mul(.72).clamp(.012, .18).toVar()
  const facing = q.dot(light).div(r.max(.001)).clamp(-1, 1).toVar()
  const mouth = float(1).sub(smoothstep(float(1).sub(edge), edge.add(1), r))

  // Measure depth across the strip between the lip and the offset shaft.
  // The far inner wall faces the source. The near wall sits under the lip.
  const throat = q.add(vec2(.045, seed.mul(.08).add(.23))).length().toVar()
  const drop = float(1).sub(r).max(0).toVar()
  const depth = drop.div(drop.add(throat.sub(.42).max(0)).max(.001)).toVar()
  const shadow = smoothstep(-.86, .78, facing)
  const lip = shadow.mul(.88).add(.015)
  const inside = mix(lip, 1.072, depth.mul(.64).add(smoothstep(.36, .98, depth).mul(.36)))

  // A single crescent. Keep the crest at the underlying sand colour,
  // with a narrow contact shadow even under the high midday sun.
  const sweep = smoothstep(-.17, .87, q.y.add(q.x.mul(seed.sub(.5).mul(.47)))).toVar()
  const t = r.sub(1).div(sweep.mul(.49).add(.105)).toVar()
  const inner = float(1).sub(smoothstep(.02, .39, t)).mul(facing.mul(.36).add(.38))
  const outer = smoothstep(.38, .60, t).mul(float(1).sub(smoothstep(.60, 1, t)))
  const bank = inner.add(outer.mul(float(.56).sub(facing.mul(.39)))).mul(sweep)
  const shade = mix(bank, inside, mouth).toVar()

  // The little balls of sand left by the claws, with contact shade at the base.
  const pellet = (x: number, y: number, radius: number) => {
    const v = q.sub(vec2(x, seed.mul(.14).add(y))).div(radius).toVar()
    const d = v.length().toVar()
    const shadow = float(.57).sub(v.dot(light).mul(.79)).clamp(0, .76)
    return shadow.mul(float(1).sub(smoothstep(.73, 1.22, d)))
  }
  return shade.max(pellet(-1.12, .64, .098)).max(pellet(-1.02, .91, .063)).max(pellet(.94, 1.08, .075))
}
