/**
 * A great cave's rock in parts, so that only what an eye can see of it is drawn (#1999).
 *
 * Today's caves are one mesh, drawn whole as soon as their box is in view. A great cave lies under ground that is driven on, with
 * four times their triangles: from above it must cost nothing, and inside only the part ahead. All parts share the vertices and
 * one index of the rock they were cut from; each draws its own stretch of it. Three drops the parts outside each camera's view,
 * shadow cameras included, by a bound that is moved to where the round planet draws the part.
 */
import * as THREE from 'three/webgpu'
import { curveOffset } from '../../../curve'
import { floorAt, type CavernPlacement } from '../cavernShape'

/** Width of a part, metres. Narrower parts hide more and cost more draws. */
const PART = 40
/** Triangles sorted between two looks at the clock. */
const TURN = 4096
/** Room round an opening for the lip that hangs over its edge, metres. */
const RIM = 4
/** A bound's own error on the round planet, metres: the bend is taken at its middle. */
const BEND_ROOM = 2
/** Sight into a shaft ends on its far wall, this deep at least (m) before anything but the rim is drawn. */
const SHAFT_LIP = 1
/** Sight deeper than this (m) can reach the hall. Then the roof this near the shaft is kept for its shadow: without it the sun would light the hall's floor through the rock. */
const SHAFT_DEEP = 12, SHAFT_ROOF = 46

const moved = { x: 0, y: 0, z: 0 }

export class RockPart extends THREE.Mesh {
  /** Its bound in the rock's own metres, and where the round planet draws it now. Three reads the second. */
  readonly flat = new THREE.Sphere()
  boundingSphere = new THREE.Sphere()
}

/** An opening to the sky. `outX`, `outZ` is the side it is seen from; a shaft, seen from above, has neither. */
export interface Opening { x: number; y: number; z: number; radius: number; outX: number; outZ: number }

const openings = new WeakMap<CavernPlacement, Opening[]>()
/** The mouths and the shafts of a cave, in world metres, the mouths first. */
export function openingsOf(c: CavernPlacement): readonly Opening[] {
  const known = openings.get(c)
  if (known) return known
  const radius = Math.hypot(c.tunnelHalf, c.tunnelHeight / 2) + RIM, far = c.length
  const out = [
    { x: c.x, y: c.y + c.tunnelHeight / 2, z: c.z, radius, outX: -c.dirX, outZ: -c.dirZ },
    ...(c.through ? [{ x: c.x + c.dirX * far, y: floorAt(c, far) + c.tunnelHeight / 2, z: c.z + c.dirZ * far, radius, outX: c.dirX, outZ: c.dirZ }] : []),
    ...(c.skylights ?? []).map(k => ({ x: k.worldX, y: k.rimY, z: k.worldZ, radius: k.radius + RIM, outX: 0, outZ: 0 })),
  ]
  openings.set(c, out)
  return out
}

/**
 * Cut `rock` into parts, its children from here on; the rock itself is no longer drawn. The triangles that only cast (`castAlso`)
 * are those of the lips: they go with the part at the nearest of `mouths`, in the rock's own metres, and follow it in the index.
 */
export function* cutRockSteps(rock: THREE.Mesh, mouths: readonly { x: number; z: number }[]): Generator<void, RockPart[]> {
  const g = rock.geometry, index = g.getIndex()!, all = index.array as Uint32Array, P = g.getAttribute('position')
  const drawn = Math.min(g.drawRange.count, all.length), tiles = new Map<number, number[]>()
  const keyOf = (px: number, pz: number) => (Math.floor(pz / PART) + 512) * 1024 + Math.floor(px / PART) + 512
  for (let i = 0; i < drawn; i += 3) {
    const a = all[i], b = all[i + 1], c = all[i + 2]
    const key = keyOf((P.getX(a) + P.getX(b) + P.getX(c)) / 3, (P.getZ(a) + P.getZ(b) + P.getZ(c)) / 3), tile = tiles.get(key)
    if (tile) tile.push(a, b, c); else tiles.set(key, [a, b, c])
    if (i % (3 * TURN) === 0) yield
  }
  const casts = new Map<number, number[]>(), homes = mouths.filter(m => tiles.has(keyOf(m.x, m.z)))
  for (let i = drawn; i < all.length && homes.length; i += 3) {
    const a = all[i], far = (m: { x: number; z: number }) => (P.getX(a) - m.x) ** 2 + (P.getZ(a) - m.z) ** 2
    const home = homes.reduce((best, m) => far(m) < far(best) ? m : best), key = keyOf(home.x, home.z), list = casts.get(key)
    if (list) list.push(a, all[i + 1], all[i + 2]); else casts.set(key, [a, all[i + 1], all[i + 2]])
    if (i % (3 * TURN) === 0) yield
  }
  const sorted = new Uint32Array(all.length), out: RockPart[] = [], box = new THREE.Box3(), v = new THREE.Vector3()
  const shared = new THREE.BufferAttribute(sorted, 1)
  let at = 0
  for (const [key, tile] of tiles) {
    const geometry = new THREE.BufferGeometry()
    yield
    sorted.set(tile, at)
    geometry.name = g.name
    for (const name in g.attributes) geometry.setAttribute(name, g.attributes[name])
    geometry.setIndex(shared)
    geometry.setDrawRange(at, tile.length)
    const part = new RockPart(geometry, rock.material)
    box.makeEmpty()
    for (const i of tile) box.expandByPoint(v.fromBufferAttribute(P, i))
    box.getBoundingSphere(part.flat)
    part.name = `${rock.name}-part`
    // The fill and the mouth's sky are written on the rock, and read from the mesh that is drawn.
    part.userData = rock.userData
    part.castShadow = rock.castShadow
    part.receiveShadow = rock.receiveShadow
    part.visible = false
    const only = casts.get(key), start = at
    if (only) {
      sorted.set(only, at + tile.length)
      part.onBeforeShadow = () => geometry.setDrawRange(start, tile.length + only.length)
      part.onAfterShadow = () => geometry.setDrawRange(start, tile.length)
    }
    at += tile.length + (only?.length ?? 0)
    out.push(part)
  }
  g.setIndex(shared)
  // Its bound moves with the bend, so the round planet leaves the culling on (curve.ts).
  rock.userData.curvedBounds = true
  rock.layers.disableAll()
  return out
}

/** True where a ball at `b`, past the opening, can be seen from the eye through it. All three as the planet draws them. */
function seenThrough(eye: THREE.Vector3, o: THREE.Sphere, b: THREE.Sphere): boolean {
  const ox = o.center.x - eye.x, oy = o.center.y - eye.y, oz = o.center.z - eye.z, far = Math.sqrt(ox * ox + oy * oy + oz * oz)
  const bx = b.center.x - eye.x, by = b.center.y - eye.y, bz = b.center.z - eye.z, off = Math.sqrt(bx * bx + by * by + bz * bz)
  if (far <= o.radius || off <= b.radius) return true
  if (off + b.radius < far - o.radius) return false
  const angle = Math.acos(Math.max(-1, Math.min(1, (ox * bx + oy * by + oz * bz) / (far * off))))
  return angle <= Math.asin(o.radius / far) + Math.asin(b.radius / off)
}

const drawnAt = (s: THREE.Sphere, x: number, y: number, z: number, radius: number): THREE.Sphere => {
  curveOffset(x, y, z, moved)
  s.center.set(x + moved.x, y + moved.y, z + moved.z)
  s.radius = radius
  return s
}

const _opening = new THREE.Sphere(), _part = new THREE.Sphere()

/**
 * Choose the parts to draw, for an eye at `eye` and the cave's image at (wx, wz), by (ox, oz) from its own place. Inside, all of
 * them: each camera drops what lies outside its view. From outside, those that can be seen through an opening `sees` says is in
 * view; a mouth shows nothing from behind, nor a shaft from below its rim. True when anything of the cave may be drawn.
 */
export function showParts(
  parts: readonly RockPart[], openings: readonly Opening[], eye: THREE.Vector3, inside: boolean,
  wx: number, wz: number, ox: number, oz: number, sees: (o: Opening) => boolean,
): boolean {
  for (const p of parts) {
    const { center, radius } = p.flat
    drawnAt(p.boundingSphere, center.x + wx, center.y, center.z + wz, radius + BEND_ROOM)
    p.boundingSphere.center.x -= wx
    p.boundingSphere.center.z -= wz
    p.visible = inside
  }
  let any = inside
  for (const o of openings) {
    if (inside) break
    const x = o.x + ox, z = o.z + oz, dx = eye.x - x, dz = eye.z - z, level = Math.sqrt(dx * dx + dz * dz), shaft = !o.outX && !o.outZ
    const near = Math.sqrt(level * level + (eye.y - o.y) ** 2) <= o.radius
    if (!near && (shaft ? eye.y <= o.y : dx * o.outX + dz * o.outZ <= 0)) continue
    if (!sees(o)) continue
    any = true
    const sight = near || level <= o.radius ? Infinity : 2 * o.radius * (eye.y - o.y) / level
    if (shaft && sight < SHAFT_LIP) continue
    drawnAt(_opening, x, o.y, z, o.radius)
    for (const p of parts) {
      if (p.visible) continue
      _part.copy(p.boundingSphere)
      _part.center.x += wx
      _part.center.z += wz
      p.visible = seenThrough(eye, _opening, _part)
        || (shaft && p.castShadow && sight > SHAFT_DEEP && Math.hypot(p.flat.center.x + wx - x, p.flat.center.z + wz - z) < SHAFT_ROOF)
    }
  }
  return any
}
