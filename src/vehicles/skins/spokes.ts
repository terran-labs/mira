type Point = [number, number, number]
export interface SpokeProfile {
  count: number
  sweep: number
  width: number
  dish: number
  split: boolean
}

/**
 * Cross sections for a dished wheel, revolving about X. Width and dish are
 * fractions of the nominal radius, sweep is in radians. The heel sits inside
 * the hub and the last section lands inside the rim. Leave tyre rubber alone.
 */
export function sweptSpokes(radius: number, face: number, profile: SpokeProfile): Point[][][] {
  const { count, sweep, width, dish, split } = profile
  const spokes: Point[][][] = []
  for (let j = 0; j < count; j++) for (const fork of split ? [-1, 1] : [0]) {
    const angle = 2 * Math.PI * j / count
    const blade = (r: number, t: number, w: number, x: number) => {
      const a = angle + t * sweep + fork * (.13 + .23 * t)
      const c = Math.cos(a), s = Math.sin(a)
      // A raised ridge catches the light as the wheel turns.
      return [[-w, -.074], [w, -.074], [w, -.019], [.55 * w, .012],
        [-.65 * w, .035], [-w, .008]].map(([y, h]): Point =>
          [face + radius * (x + h), radius * (r * s + y * c), radius * (r * c - y * s)])
    }
    spokes.push([
      blade(.205, 0, split ? .027 : .081, -.062),
      blade(.395, .18, width * .52, -dish),
      blade(.787, .86, width, -.027),
      blade(.926, 1, width * .87, -.016),
    ])
  }
  return spokes
}
