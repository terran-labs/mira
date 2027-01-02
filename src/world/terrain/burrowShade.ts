import { float, fwidth, mix, smoothstep, vec2 } from 'three/tsl'

type N = any // Three's arithmetic nodes.

/** The opening is cut across the slope. Keep the sand's own colour and grain
 * throughout by shading the beach already lit beneath the mark. */
export function burrowShade(p: N, light: N, seed: N): N {
  const q = vec2(p.x, p.y.mul(seed.mul(.09).add(1.04))).toVar()
  // Break the lip's outline slightly where the claw scooped away the sand.
  const r = q.length().add(q.x.mul(q.y).mul(.05)).add(q.x.mul(6).sin().mul(q.y).mul(.014)).toVar()
  // Soft organic bevel across the mouth lip so the burrow reads as a pressed dimple, not a cut-out disc.
  const edge = fwidth(r).mul(.9).clamp(.16, .34).toVar()
  // When the light is directly overhead the overhang on the slanted
  // side of the shaft shades the wall beneath it.
  const azimuth = mix(vec2(0, -1), light, smoothstep(.01, .34, light.dot(light)))
  const facing = q.dot(azimuth).div(r.max(.001)).clamp(-1, 1).toVar()
  const mouth = float(1).sub(smoothstep(float(1).sub(edge), edge.add(1), r))

  // Measure depth across the strip between the lip and the offset shaft.
  // The far inner wall faces the source. The near wall sits under the lip.
  const throat = q.add(vec2(.045, seed.mul(.08).add(.23))).length().toVar()
  const drop = float(1).sub(r).max(0).toVar()
  const depth = drop.div(drop.add(throat.sub(.24).max(0)).max(.001)).toVar()
  // Gentle concave falloff: soft lit rim sloping into a compact shaded throat, never a flat void plateau.
  const shadow = smoothstep(-.86, .78, facing)
  const lip = shadow.mul(.52).add(.14)
  const inside = mix(lip, .96, smoothstep(.08, .96, depth)).mul(float(1).sub(smoothstep(.62, 1.04, r).mul(.55)))

  // A single crescent. Keep the crest at the underlying sand colour,
  // with a soft contact shadow around the scooped spoil.
  const sweep = smoothstep(-.17, .87, q.y.add(q.x.mul(seed.sub(.5).mul(.47)))).toVar()
  const t = r.sub(1).div(sweep.mul(.48).add(.115).add(q.x.mul(8).sin().mul(.028))).toVar()
  const inner = float(1).sub(smoothstep(.02, .46, t)).mul(facing.mul(.24).add(.28))
  const outer = smoothstep(.36, .62, t).mul(float(1).sub(smoothstep(.62, 1, t)))
  const bank = inner.add(outer.mul(float(.45).sub(facing.mul(.16)))).mul(sweep)
  const shade = mix(bank, inside, mouth).toVar()

  // The little balls of sand left by the claws, with subtle damp contact shade.
  const pellet = (x: number, y: number, radius: number) => {
    const v = q.sub(vec2(x, seed.mul(.14).add(y))).div(radius).toVar()
    const d = v.length().toVar()
    const pShade = float(.44).sub(v.dot(azimuth).mul(.48)).clamp(0, .58)
    return pShade.mul(float(1).sub(smoothstep(.55, 1.25, d)))
  }
  return shade.max(pellet(-1.12, .64, .098)).max(pellet(-1.02, .91, .063)).max(pellet(.94, 1.08, .075))
}
