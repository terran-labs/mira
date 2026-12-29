/**
 * The ice harp near the camp (#1437), drawn: the sled and its five blades (iceHarpShape.ts), the mallet
 * in its rest or in a Yeti's hand, and the ice the Yetis have swept clear before it, with the snow they
 * pushed aside lying round it. Under each
 * note frost gathers on that ice along the lines that stand still in it, one figure at a time.
 *
 * Cost: four draws near by, the patch about 6 by 6 m. Its shader computes the figure from four sines in
 * each pixel, so there is no texture and no buffer to fill when a note is struck. Everything is built with
 * the camp and drawn once under the loading cover, but the patch, which is seen from near by only: a landing
 * far from it asks for its shader last and does not wait (#1477).
 */
import * as THREE from 'three/webgpu'
import { attribute, exp, float, floor, fract, max, mix, normalGeometry, positionGeometry, sin, smoothstep, transformNormalToView, uniform, uv, varying, vec2, vec3 } from 'three/tsl'
import { FarGroup } from '../../core/farGroup'
import { fastNoise3 } from '../../core/shaderF16'
import { nearestImage } from '../../../shared/wrap'
import type { HarpNote } from './life/harpTune'
import type { HarpHeld } from '../creatures/glacialFauna/yetiHarpPlay'
import { FROST_AHEAD, FROST_HALF, harpPoint, type HarpSite } from '../creatures/glacialFauna/yetiHarpWalk'
import { keepsake } from '../creatures/keepsakes'
import { scenery } from '../creatures/worldFauna/sculpt'
import type { WorldFaunaContext } from '../creatures/worldFauna'
import { markStaticCurveTree } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { snowGrid } from './fire/warmth'
import { HARP_MALLET_REST, HARP_SIZE, iceHarpShape } from './iceHarpShape'
import { harpTuning } from './life/harpTune'

type N = any // TSL node

/** The swept ice ends about here, metres from the middle of the frost, and its bank of powder here. */
const SWEPT = 2.72, BANK = 3.35
/** Metres at which the patch begins to fade into the snow, and is gone. */
const FADE = [62, 88] as const
/** Seconds for the frost to gather, and to let go before the next stroke. Between quick strokes it takes these shares of the time. */
const GATHER = .6, LETS_GO = .5, SHARE = .4
/** However it is struck, frost neither comes nor goes in less than this, seconds. */
const SOONEST = .15
/** Seconds in which a struck blade's light falls to a third. */
const RING = 1.5
const smooth = THREE.MathUtils.smoothstep

const turnOf = (seed: number) => seed % 628 / 100

/** One material for the whole patch. `figure` holds the two wave numbers, the sign between them and how much frost lies. */
function sweptIce(mobile: boolean, seed: number) {
  const figure = uniform(new THREE.Vector4(1, 2, 1, 0)), front = uniform(0), fade = uniform(1)
  const m = scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Swept ice and frost', transparent: true, depthWrite: false, metalness: 0,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  }), mobile)
  const p: N = (varying((positionGeometry as N).xz) as N).toVar()
  const turn = turnOf(seed)
  // A square with round corners, and an edge no broom ever kept straight.
  const p2: N = p.mul(p).toVar(), round: N = p2.dot(p2).sqrt().sqrt().toVar()
  const edge = round.add(sin(p.x.mul(1.9).add(turn)).mul(.11)).add(sin(p.y.mul(2.7).add(p.x.mul(1.1)).add(turn * 2)).mul(.09)).toVar()
  // Long across the sweep and short along it: the marks of the broom, and the crumbs in the bank.
  const strokes: N = fastNoise3(vec3(p.x.mul(1.1).add(p.y.mul(.5)), p.y.mul(8), turn)).mul(.5).add(.5).toVar()
  const ice = float(1).sub(smoothstep(SWEPT - .07, SWEPT + .06, edge.add(strokes.mul(.1)))).toVar()
  const powder = smoothstep(SWEPT - .16, SWEPT + .1, edge.add(strokes.mul(.14))).mul(float(1).sub(smoothstep(BANK - .4, BANK, edge)))
    .add(smoothstep(.62, .95, strokes).mul(ice).mul(.2)).toVar()

  // The plate is the square in the middle. It moves as a sum of two waves, and frost stays where it does not.
  const q = p.div(2 * FROST_HALF).add(.5).mul(Math.PI).toVar()
  const wave = sin(q.x.mul(figure.x)).mul(sin(q.y.mul(figure.y))).add(figure.z.mul(sin(q.x.mul(figure.y))).mul(sin(q.y.mul(figure.x)))).toVar()
  const reach = p.length()
  const lines = exp(wave.mul(wave).mul(-30))
    // Held along its edge the plate is still there too. Let the figure run out before it draws the square.
    .mul(float(1).sub(smoothstep(FROST_HALF - .34, FROST_HALF - .04, max(p.x.abs(), p.y.abs()))))
    .mul(float(1).sub(smoothstep(front.sub(.5), front, reach)))
  // Grains a centimetre and a half wide, each at its own angle, as far off as an eye can part them.
  const at: N = p.mul(68).toVar(), cell: N = floor(at), from: N = fract(at).sub(.5)
  const one = fract(sin(cell.dot(vec2(12.9898, 78.233))).mul(43758.5453)).toVar()
  const fine = float(1).sub(smoothstep(.3, 1.1, at.x.fwidth().add(at.y.fwidth()))).toVar()
  const grain = mix(float(.62), one.mul(.75).add(.35).mul(float(1).sub(smoothstep(.09, .27, from.dot(from)))), fine)
  const frost = lines.mul(figure.w).mul(grain).clamp(0, 1).toVar()

  // The sled stands at the near edge and keeps the sky off the ice under it.
  const under = p.sub(vec2(0, FROST_AHEAD)).div(vec2(HARP_SIZE.width * .52, HARP_SIZE.depth * .62)).toVar()
  const shade = exp(under.dot(under).negate().mul(1.1)).toVar()
  const snow = vec3(.84, .89, .93)
  m.colorNode = mix(mix(mix(vec3(.07, .2, .27), vec3(.2, .4, .47), strokes), snow, powder.div(powder.add(ice).max(.001)).clamp()), snow.mul(1.06), frost)
    .mul(float(1).sub(shade.mul(.68)))
  m.opacityNode = max(max(ice.mul(.95), powder.mul(.92)).clamp(), shade.mul(.5)).mul(fade)
  m.roughnessNode = mix(mix(float(.13), float(.9), powder.clamp()), float(.42), frost)
  // The bank is a low swell of powder, and each grain lies its own way.
  const swell = edge.sub(SWEPT - .16).div(BANK - SWEPT + .16).clamp(), rise = sin(swell.mul(Math.PI * 2)).mul(-.38).mul(powder)
  const out = p.mul(p2).div(round.mul(round).mul(round).max(.01))
  const lie = vec2(one.sub(.5), fract(one.mul(57)).sub(.5)).mul(frost).mul(fine).mul(.9)
  m.normalNode = transformNormalToView(vec3(out.x.mul(rise).add(lie.x), 1, out.y.mul(rise).add(lie.y)).normalize())
  return { material: m, figure, front, fade }
}

/**
 * Lake ice: pale cut edges from the shape's own colours, bubbles caught in it, and the light of a stroke. The camp's
 * fire always lies on the player's side, so what of its light goes into a blade is gathered at the edges on that side.
 */
function bladeIce(mobile: boolean, fire: N) {
  // The light in each of the five, so that a quick run leaves them all glowing and none goes out at the next.
  const first = uniform(new THREE.Vector4()), last = uniform(0)
  const m = scenery(new THREE.MeshStandardNodeMaterial({ name: 'Harp ice', vertexColors: true, metalness: 0 }), mobile)
  const blade: N = attribute('blade', 'float')
  const lit: N = varying(blade.lessThan(.5).select(first.x, blade.lessThan(1.5).select(first.y,
    blade.lessThan(2.5).select(first.z, blade.lessThan(3.5).select(first.w, last)))))
  const at: N = uv()
  const cloud: N = fastNoise3(vec3(at.mul(vec2(31, 19)), blade.mul(7.3))).toVar()
  // Where a slow noise crosses zero there is a thin sheet of white: a crack that runs up through the ice, seen from either side.
  const sheet: N = fastNoise3(vec3(at.x.mul(6).add(cloud.mul(.25)), at.y.mul(2.6), blade.mul(3.1).add(9)))
  const crack = float(1).sub(smoothstep(.012, .05, sheet.abs())).mul(.55).toVar()
  m.colorNode = vec3(float(.88).add(smoothstep(.22, .5, cloud).mul(.75)).add(cloud.mul(.12)).add(crack))
  m.roughnessNode = float(.12).add(smoothstep(.22, .5, cloud).mul(.3))
  const edge = smoothstep(.055, .125, at.x.abs()).toVar()
  // The fire is twenty metres off and more. With more of it than this the whole face was brown, and the ice looked like boards.
  const warm = vec3(fire).mul(normalGeometry.z.mul(.5).add(.5)).mul(edge.mul(edge).mul(edge).mul(.06).add(crack.mul(.012)))
  m.emissiveNode = vec3(.2, .62, .72).mul(lit).mul(exp(at.dot(at).mul(-7)).mul(.7).add(edge.mul(.2)).add(.2)).add(warm) as unknown as THREE.Node<'vec3'>
  return { material: m, first, last }
}

export interface IceHarp {
  readonly root: THREE.Group
  readonly meshes: readonly THREE.Mesh[]
  /** The sled and the mallet: with the camp's fire on them they wear the shader of the camp's own timber (#1477). */
  readonly timber: readonly THREE.Mesh[]
  /** The swept ice with its frost, for an entry to leave for later. */
  readonly far: FarGroup
  /** Triangles of the harp near by, and of the patch. */
  readonly triangles: { harp: number; patch: number }
  /** `answers` are the notes it gives a passer-by, beside those of the piece that `held` has. */
  update(seconds: number, eye: THREE.Vector3, held: Readonly<HarpHeld>, answers?: readonly HarpNote[]): void
  dispose(): void
}

/** A stroke can move the instrument and change the snow beneath it. Keep the meshes and their shaders. */
function harpFrame(mobile: boolean, seed: number, g: THREE.PlaneGeometry, fire?: THREE.Node<'vec3'>) {
  const root = new THREE.Group()
  root.name = 'Ice harp'
  const timber = scenery(new THREE.MeshStandardNodeMaterial({ name: 'Harp timber', side: THREE.DoubleSide, vertexColors: true, roughness: .93 }), mobile)
  const ice = bladeIce(mobile, fire ?? vec3(0)), swept = sweptIce(mobile, seed)
  const levels = ([0, 1, 2] as const).map(detail => {
    const shape = iceHarpShape(detail, mobile)
    const part = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string) => {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.name = `Ice harp ${name} ${detail}`
      mesh.visible = false
      mesh.castShadow = !mobile && detail > 0
      mesh.receiveShadow = !mobile
      root.add(mesh)
      return mesh
    }
    const meshes = [part(shape.cradle, timber, 'sled'), part(shape.blades, ice.material, 'blades')]
    // From afar there is no mallet to see, and no empty draw either.
    if (shape.mallet.getAttribute('position')?.count) meshes.push(part(shape.mallet, timber, 'mallet'))
    else shape.mallet.dispose()
    return meshes
  })

  const patch = new THREE.Mesh(g, swept.material)
  patch.name = 'Ice harp frost'
  patch.position.z = -FROST_AHEAD
  patch.receiveShadow = !mobile
  // Under the soft shade that the Yetis and the vehicles draw on the ground.
  patch.renderOrder = -1
  root.add(patch)
  markStaticCurveTree(root)

  const meshes = [...levels.flat(), patch]
  return {
    root, meshes, levels, patch, ice, swept, wood: levels.flat().filter(mesh => mesh.material === timber),
    dispose() {
      for (const mesh of meshes) mesh.geometry.dispose()
      timber.dispose(); ice.material.dispose(); swept.material.dispose()
      root.clear()
    },
  }
}

export function createIceHarp({ harp, seed, mobile, size, cell, drawnGround, heightAt, fire }: {
  harp: HarpSite; seed: number; mobile: boolean; size: number; cell: number
  drawnGround?: WorldFaunaContext['drawnGround']; heightAt: (x: number, z: number) => number
  /** The colour and strength of the camp's fire. */
  fire?: THREE.Node<'vec3'>
}): IceHarp {
  const land = (x: number, z: number) => {
    const at = harpPoint(harp, x, z)
    return heightAt(at.x, at.z) - harp.y
  }
  const frost = harpPoint(harp, 0, -FROST_AHEAD)
  const surface = drawnGround && { ...drawnGround, hearth: { x: frost.x, y: harp.y, z: frost.z }, approach: { x: -harp.hx, z: -harp.hz }, cell }
  const { g, p, followSnow } = snowGrid((x, z) => land(x, z - FROST_AHEAD), BANK, surface)
  // Only the cells the bank can reach.
  const grid = g.index!, kept: number[] = []
  for (let i = 0; i < grid.count; i += 6) {
    const a = grid.getX(i + 1), b = grid.getX(i + 2)
    const x = (p.getX(a) + p.getX(b)) / 2, z = (p.getZ(a) + p.getZ(b)) / 2
    if ((x ** 4 + z ** 4) ** .25 < BANK + .5) for (let n = 0; n < 6; n++) kept.push(grid.getX(i + n))
  }
  g.setIndex(kept)
  const frame = keepsake(`ice harp ${seed}`, () => harpFrame(mobile, seed, g, fire), fire)
  const { root, meshes, levels, patch, ice, swept, wood } = frame
  const { figures } = harpTuning(seed)
  if (patch.geometry !== g) {
    patch.geometry.dispose()
    patch.geometry = g
  }
  root.rotation.y = Math.atan2(-harp.hx, -harp.hz)
  registerAcrossWater(patch, 'above')
  const X = new THREE.Vector3(1, 0, 0), near = mobile ? 7 : 11, far = mobile ? 26 : 42
  let shown = -1, x = NaN, z = NaN
  // The figure that lies on the ice, how far it has gathered and how much of it there is.
  let figure: HarpNote | undefined, grown = 0, lies = 0, before = NaN
  const light = [0, 0, 0, 0, 0]
  const away = (eye: { x: number; z: number }) => Math.hypot(nearestImage(harp.x, eye.x, size) - eye.x, nearestImage(harp.z, eye.z, size) - eye.z)
  const frostFar = new FarGroup('Ice harp frost', () => [patch], away, eye => away(eye) < FADE[1], 'hidden', FADE[1])
  return {
    root, meshes, timber: wood, far: frostFar,
    triangles: { harp: levels[2].reduce((sum, m) => sum + m.geometry.index!.count / 3, 0), patch: kept.length / 3 },
    update(seconds, eye, held, answers) {
      const nextX = nearestImage(harp.x, eye.x, size), nextZ = nearestImage(harp.z, eye.z, size)
      const moved = nextX !== x || nextZ !== z
      x = nextX; z = nextZ
      root.position.set(x, harp.y, z)
      const distance = Math.hypot(x - eye.x, harp.y - eye.y, z - eye.z)
      const detail = distance < near ? 2 : distance < far ? 1 : 0
      if (detail !== shown) for (const [i, level] of levels.entries()) for (const mesh of level) mesh.visible = i === detail
      shown = detail
      patch.visible = distance < FADE[1] && frostFar.mayDraw(eye)
      if (patch.visible) followSnow(x + frost.x - harp.x, z + frost.z - harp.z)
      swept.fade.value = 1 - smooth(distance, FADE[0], FADE[1])

      light.fill(0)
      let note: HarpNote | undefined
      for (const list of [held.turn.playing ? held.turn.notes : undefined, answers]) if (list) for (const one of list) {
        if (one.time > seconds) break
        light[one.blade] = Math.max(light[one.blade], one.force * Math.exp((one.time - seconds) / RING))
        if (!note || one.time >= note.time) note = one
      }
      ice.first.value.set(light[0], light[1], light[2], light[3])
      ice.last.value = light[4]

      // One figure at a time. The next begins to gather when the last has gone from the ice.
      const dt = Math.min(1, Math.max(0, seconds - before || 0))
      before = seconds
      if (note && seconds >= note.until) note = undefined
      let wanted = 0
      if (figure && figure === note) {
        const long = SHARE * (note.until - note.time)
        grown = Math.min(1, grown + dt / Math.min(GATHER, long))
        wanted = smooth(grown, 0, 1) * (1 - smooth(seconds, note.until - Math.min(LETS_GO, long), note.until))
      }
      lies += Math.max(-dt / SOONEST, Math.min(dt / SOONEST, wanted - lies))
      if (figure !== note && lies <= 1e-4) { figure = note; grown = lies = 0 }
      if (figure) {
        const { m, n, s } = figures[figure.blade]
        swept.figure.value.set(m, n, s, lies * (.75 + .25 * figure.force))
        swept.front.value = 6 * grown
      } else swept.figure.value.w = 0

      const mallet = levels[detail][2]
      if (mallet) {
        mallet.position.copy(held.held ? held.at : HARP_MALLET_REST.at)
        mallet.quaternion.setFromUnitVectors(X, held.held ? held.along : HARP_MALLET_REST.along)
      }
      if (moved || held.held) root.updateMatrixWorld(true)
    },
    dispose() {
      frostFar.dispose()
      unregisterAcrossWater(patch)
      root.removeFromParent()
      frame.dispose()
    },
  }
}
