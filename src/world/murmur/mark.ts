/** The mark, as SVG path data about 17 units across: a spiral of dots, spaced so that none ever merge. */
export function murmurMarkPath(): string {
  const INNER = 1.2, OUTER = 8.6, TURNS = 1.35, FROM = 0.3
  let out = ''
  for (let k = 0; k <= 1;) {
    const r = INNER + (OUTER - INNER) * k, way = FROM + TURNS * Math.PI * 2 * k, dot = (1.7 - 0.55 * k).toFixed(2)
    const x = Math.cos(way) * r, y = (Math.sin(way) * r).toFixed(2)
    const left = (x - Number(dot)).toFixed(2), right = (x + Number(dot)).toFixed(2)
    out += `M${right} ${y}A${dot} ${dot} 0 1 0 ${left} ${y}A${dot} ${dot} 0 1 0 ${right} ${y}Z`
    k += 4.3 * (1 - 0.25 * k) / Math.hypot(OUTER - INNER, r * TURNS * Math.PI * 2)
  }
  return out
}
