import { CatmullRomCurve3 } from 'three/webgpu'
import { rackX, rackEnds, railX, railZ, signHeight } from '../layout'
import { ash, bark, type Camp, cord, cos, fleece, path, PI, sin, V } from './surface'

export type VisitorGlyph = (meaning: 'visitor', seed: number) => readonly (readonly (readonly [number, number])[])[]

export function visitorSign(c: Camp, lines: ReturnType<VisitorGlyph>) {
  // Turn toward the path, with room for a driver to pass on the left.
  const rail = (x: number) => c.foot(railX(x), railZ(x), signHeight)
  const left = rail(-.84), right = rail(.84)
  const at = (x: number) => left.clone().lerp(right, .5 + x / 1.68)
  for (const p of [left, right]) {
    c.rod([c.foot(p.x, p.z), p.clone().add(new V(0, .15, 0))], .063)
    if (c.detail) c.rod([p.clone().add(new V(0, -.08, 0)), p.clone().add(new V(0, .075, 0))], .086, cord)
  }
  c.rod([at(-.99), at(.99)], .055)
  const sign = (u: number, v: number, lift = 0) => {
    const p = at((u - .5) * 1.44)
    const drape = (1 - v) * (.075 + .039 * sin(PI * 2 * u + c.phase)) + lift
    return p.add(new V(-.392 * drape, -1.09 * (1 - v) - .05 * sin(PI * u) * (1 - v), .92 * drape))
  }
  c.wool.panel(c.steps(3, 6, 8, 12), c.steps(1, 2, 3, 4), sign)
  c.rod(path(c.steps(3, 6, 8, 12), t => sign(t, 0)), .024, ash)
  for (const [i, line] of lines.entries()) {
    if (line.length < 2) continue
    const stitches = line.map(([x, y]) => sign(x, .064 + .88 * y, .018))
    // Pass through the shared sun points. Leave the horizon and track straight.
    const arc = i === 0 && c.detail && stitches.length > 2
    c.rod(arc ? new CatmullRomCurve3(stitches).getPoints((stitches.length - 1) * 3) : stitches,
      i < 2 ? .043 : .026, bark)
  }
  if (c.detail === 2) for (let i = 0; i <= 12; i++) {
    const p = sign(i / 12, 0)
    c.rod([p, p.clone().add(new V(-.02, -.1 - .027 * sin(i * 4 + c.phase), .012))], .013, i % 3 ? cord : fleece)
  }
}

export function dryingRack(c: Camp) {
  const mid = (rackEnds[0] + rackEnds[1]) / 2
  const base = c.ground(rackX, mid)
  const rail = (z: number) => new V(rackX, base + 1.95 - .064 * (z - mid), z)
  c.rod([rail(rackEnds[0] - .2), rail(rackEnds[1] + .2)], .066)
  for (const z of rackEnds) {
    const p = rail(z)
    for (const side of [-1, 1]) {
      const foot = c.foot(p.x + side * .54, z)
      c.rod([foot, foot.clone().lerp(p, 1.1)], .059)
    }
    if (c.detail) c.rod([rail(z - .09), rail(z + .09)], .092, cord)
  }
  // A blanket, a short child's wrap and a narrow belt. Fold the long ends toward the fire.
  for (const [dz, width, drop] of [[-.82, .94, 1.38], [.22, .62, .76], [.96, .28, 1.22]]) {
    const z = mid + dz
    const cols = c.steps(3, 6, 8, 12)
    const cloth = (u: number, v: number) => {
      const p = rail(z + width * (u - .5))
      const fold = sin(4 * PI * u + z + c.phase)
      const a = PI * Math.max(0, Math.min(1, (v - .4) * 5))
      const hang = v < .4 ? 1 - v / .4 : Math.max(0, (v - .6) / .4) * .68
      p.x += cos(a) * (.081 + hang * (.074 + .047 * fold))
      p.y += .081 * sin(a) - drop * hang + hang * (.035 * fold + .09 * (u - .5))
      p.z += hang * (.08 * u - .02)
      return p
    }
    c.wool.panel(cols, c.steps(5, 10, 10, 20), cloth)
    c.rod(path(cols, t => cloth(t, .059)), .027, dz < 0 ? ash : bark)
    if (c.detail) c.rod(path(cols, t => cloth(t, .09)), .015, cord)
  }
}
