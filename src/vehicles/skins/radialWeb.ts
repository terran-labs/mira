type Point = [number, number, number]
interface Web {
  count: number
  split: boolean
  sweep: number
  width: number
  dish: number
  stations: number
}

/** A compact four-sided blade for the wheel face. The larger section sits just
 * inside the barrel. The heel meets the hub below its face, with no floating ends.
 * Two, three and four stations cost 12, 20 and 28 triangles per blade. */
export function radialWeb(axisFace: number, hub: number, rim: number, web: Web) {
  const blades: Point[][][] = []
  for (let i = 0; i < web.count; i++) for (const fork of web.split ? [-1, 1] : [0]) {
    const sections: Point[][] = []
    for (let j = 0; j < web.stations; j++) {
      const t = j / (web.stations - 1)
      const a = i * 2 * Math.PI / web.count + t * web.sweep + fork * (.265 + .09 * t)
      const c = Math.cos(a), s = Math.sin(a)
      const r = hub + (rim - hub) * t
      const x = axisFace + .04 - .028 * t + web.dish * Math.sin(t * Math.PI)
      const w = (web.split ? .009 : .016) * (1 - t) + web.width * t
      sections.push([[-w, .015], [w, .015], [w * .85, -.007], [-w * .66, -.016]]
        .map(([y, h]): Point => [x + h, r * s + y * c, r * c - y * s]))
    }
    blades.push(sections)
  }
  return blades
}
