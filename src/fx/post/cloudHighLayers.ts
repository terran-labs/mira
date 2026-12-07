import { Fn, If, abs, float, mix, select, sin } from 'three/tsl'

type N = any

/** Front shells are visited from highest to lowest, back shells from lowest to highest. */
export function visitHighLayers(front: boolean, visit: (layer: 'mid' | 'cirrus') => void): void {
  if (front) { visit('cirrus'); visit('mid') }
  else { visit('mid'); visit('cirrus') }
}

export function thinShellIntersection(origin: N, invR: N, radius: N, sphereHitsFrom: N): N {
  /** Distance along a sight line to the shell at `altitude`, or -1: reuses shared relSq/b and planet-clipped stop. */
  return Fn(([direction, altitude, relSq, b]: N[]) => {
    const t = float(-1).toVar()
    If(invR.greaterThan(0), () => {
      const hits = sphereHitsFrom(b, relSq, radius.add(altitude)).toVar()
      If(hits.y.greaterThanEqual(hits.x), () => {
        t.assign(select(origin.y.lessThan(altitude), hits.y, hits.x))
      })
    }).Else(() => {
      If(abs(direction.y).greaterThan(1e-5), () => { t.assign(altitude.sub(origin.y).div(direction.y)) })
    })
    return t
  })
}

/** Tile-periodic folds follow the wind across a cirrus patch or the rim of a lens.
 * The broad density field supplies the envelope, so fibres fade with the parent cloud. */
export function shellDetail(g: N, cirrus: boolean, lens: N): N {
  const along = (cirrus ? g.x : g.y).mul(Math.PI * 2).toVar()
  const across = (cirrus ? g.y : g.x).mul(Math.PI * 2).toVar()
  const bend = sin(along.mul(2).add(sin(across.mul(3)))).mul(1.3)
  const phase = across.mul(cirrus ? 49 : 17).add(bend.mul(cirrus ? 3 : 1)).toVar()
  const fine = sin(phase).mul(0.19).add(sin(phase.mul(2).add(along)).mul(0.07))
  return fine.mul(cirrus ? 1 : mix(float(0.4), float(1), lens)).add(1)
}
