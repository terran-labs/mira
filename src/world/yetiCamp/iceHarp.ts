/**
 * The five cut blades, their cradle and mallets share three draws. The fourth
 * sits on the snow under the runners. A note briefly traces its standing
 * wave in the powder. This small detail can wait at a distant landing (#1477).
 */
import * as THREE from 'three/webgpu'
import { attribute, exp, float, max, mix, normalGeometry, normalView, positionGeometry, sin, smoothstep, uniform, uv, varying, vec2, vec3 } from 'three/tsl'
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
import { HARP_SIZE, iceHarpShape } from './iceHarpShape'
import { harpTuning } from './life/harpTune'

type N = any // TSL node

/** Reach of the runners' shade, including the two feet. */
const BANK = 2.05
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

  // Beyond the shade of the feet, snow only changes along the still lines of a note.
  const q = p.div(2 * FROST_HALF).add(.5).mul(Math.PI).toVar()
  const wave = sin(q.x.mul(figure.x)).mul(sin(q.y.mul(figure.y))).add(figure.z.mul(sin(q.x.mul(figure.y))).mul(sin(q.y.mul(figure.x)))).toVar()
  const reach = p.length()
  const lines = exp(wave.mul(wave).mul(-30))
    // Held along its edge the plate is still there too. Let the figure run out before it draws the square.
    .mul(float(1).sub(smoothstep(FROST_HALF - .34, FROST_HALF - .04, max(p.x.abs(), p.y.abs()))))
    .mul(float(1).sub(smoothstep(front.sub(.5), front, reach)))
  const fleck = fastNoise3(vec3(p.mul(65), turnOf(seed))).mul(.42).add(.62)
  const frost = lines.mul(figure.w).mul(fleck).clamp(0, 1)
  // Snow stays matte and undisturbed between notes. Cast most of the
  // shade directly under the timber where it bites into the powder.
  const under = p.sub(vec2(0, FROST_AHEAD)).toVar()
  const foot = vec2(under.x.abs().sub(1.1), under.y).div(vec2(.22, .41)).toVar()
  const rail = under.div(vec2(HARP_SIZE.width * .42, .35)).toVar()
  const shade = exp(rail.dot(rail).negate()).mul(.29).add(exp(foot.dot(foot).negate()).mul(.47))
  m.colorNode = mix(vec3(.055, .063, .078), vec3(.78, .85, .91), frost)
  m.opacityNode = max(shade, frost.mul(.085)).mul(fade)
  m.roughness = .96
  return { material: m, figure, front, fade }
}

/** Cloudy inclusions, clear facets and strike-gated crystal resonance on the cut ice. */
function bladeIce(mobile: boolean, fire: N) {
  // The light in each of the five, so that a quick run leaves them all glowing and none goes out at the next.
  // `active` strictly gates all crystal emission on a Yeti physically standing at and playing the harp (#1670).
  const first = uniform(new THREE.Vector4()), last = uniform(0), active = uniform(0)
  const m = scenery(new THREE.MeshStandardNodeMaterial({ name: 'Harp ice', vertexColors: true, metalness: 0 }), mobile)
  const blade: N = attribute('blade', 'float')
  const lit: N = varying(blade.lessThan(.5).select(first.x, blade.lessThan(1.5).select(first.y,
    blade.lessThan(2.5).select(first.z, blade.lessThan(3.5).select(first.w, last)))))
  const at: N = uv()
  const cloud: N = fastNoise3(vec3(at.mul(vec2(31, 19)), blade.mul(7.3))).toVar()
  // Where a slow noise crosses zero there is a thin sheet of white: a crack that runs up through the ice, seen from either side.
  const sheet: N = fastNoise3(vec3(at.x.mul(6).add(cloud.mul(.25)), at.y.mul(2.6), blade.mul(3.1).add(9)))
  const crack = float(1).sub(smoothstep(.012, .05, sheet.abs())).mul(.55).toVar()
  const edge = smoothstep(.055, .125, at.x.abs()).toVar()
  // Looking along the cut, light travels farther through the blue core.
  // Cloudy seams diffuse the reflection. Keep the clear faces polished.
  const grazing = float(1).sub(normalView.z.abs()).clamp().toVar()
  const rime = smoothstep(.19, .48, cloud).add(crack).clamp().toVar()
  const vein = sin(sheet.mul(19).add(at.y.mul(4))).mul(.08)
  const warmTint = vec3(fire).mul(normalGeometry.z.mul(-.46).add(.54)).mul(edge.mul(.06).add(rime.mul(.015)))
  m.colorNode = mix(vec3(.52, .74, .84), vec3(1.12, 1.08, 1.04), rime).add(vein).add(grazing.mul(.26)).add(warmTint)
  m.roughnessNode = float(.16).add(rime.mul(.43))
  // Zero autonomous crystal emission when unmanned: both resonance shimmer and strike light require an active Yeti player (#1670).
  const resonance = vec3(.14, .48, .62).mul(edge.mul(grazing).mul(.34).add(crack.mul(.16))).mul(lit.mul(.85).add(.15))
  const strike = vec3(.18, .54, .68).mul(lit).mul(exp(at.dot(at).mul(-7)).mul(.58).add(edge.mul(.3)).add(.09))
  m.emissiveNode = strike.add(resonance).mul(active) as unknown as THREE.Node<'vec3'>
  return { material: m, first, last, active }
}

export interface IceHarpGlowState {
  readonly active: number
  readonly blades: readonly [number, number, number, number, number]
  readonly frost: number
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
  /** Live emission/frost readout for verification and tests (#1670). */
  readonly glow: IceHarpGlowState
  /** `answers` are ignored for visual lighting when no Yeti is actively playing (#1670). */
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
      const mesh = name === 'mallet' ? new THREE.InstancedMesh(geometry, material, 2) : new THREE.Mesh(geometry, material)
      if (mesh instanceof THREE.InstancedMesh) {
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.2, .5), 1.9)
      }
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
      for (const mesh of meshes) {
        if (mesh instanceof THREE.InstancedMesh) mesh.dispose()
        mesh.geometry.dispose()
      }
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
  // Keep the cells touched by the feet or the frost.
  const grid = g.index!, kept: number[] = []
  for (let i = 0; i < grid.count; i += 6) {
    const a = grid.getX(i + 1), b = grid.getX(i + 2)
    const x = (p.getX(a) + p.getX(b)) / 2, z = (p.getZ(a) + p.getZ(b)) / 2
    if ((x ** 4 + z ** 4) ** .25 < BANK + .5) for (let n = 0; n < 6; n++) kept.push(grid.getX(i + n))
  }
  g.setIndex(kept)
  const frame = keepsake(`ice harp ${seed}`, () => harpFrame(mobile, seed, g, fire), fire)
  const { root, meshes, levels, patch, ice, swept, wood } = frame
  // Refit only the underside of each runner after a terrain stroke.
  // Keep the original timber, materials and strike points.
  for (const [sled] of levels) {
    const feet = sled.geometry.getAttribute('position')
    for (let i = 0; i < feet.count; i++) if (feet.getY(i) < 0) {
      feet.setY(i, Math.min(0, land(feet.getX(i), feet.getZ(i))) - .06)
    }
    feet.needsUpdate = true
  }
  const { figures } = harpTuning(seed)
  if (patch.geometry !== g) {
    patch.geometry.dispose()
    patch.geometry = g
  }
  root.rotation.y = Math.atan2(-harp.hx, -harp.hz)
  registerAcrossWater(patch, 'above')
  const X = new THREE.Vector3(1, 0, 0), near = mobile ? 7 : 11, far = mobile ? 26 : 42
  const transform = new THREE.Matrix4(), rotation = new THREE.Quaternion()
  let shown = -1, x = NaN, z = NaN
  // The figure that lies on the ice, how far it has gathered and how much of it there is.
  let figure: HarpNote | undefined, grown = 0, lies = 0, before = NaN
  const light: [number, number, number, number, number] = [0, 0, 0, 0, 0]
  const away = (eye: { x: number; z: number }) => Math.hypot(nearestImage(harp.x, eye.x, size) - eye.x, nearestImage(harp.z, eye.z, size) - eye.z)
  const frostFar = new FarGroup('Ice harp frost', () => [patch], away, eye => away(eye) < FADE[1], 'hidden', FADE[1])
  return {
    root, meshes, timber: wood, far: frostFar,
    triangles: { harp: levels[2].reduce((sum, m) => sum + m.geometry.index!.count / 3 * (m instanceof THREE.InstancedMesh ? m.count : 1), 0), patch: kept.length / 3 },
    get glow(): IceHarpGlowState {
      return {
        active: ice.active.value,
        blades: [ice.first.value.x, ice.first.value.y, ice.first.value.z, ice.first.value.w, ice.last.value],
        frost: swept.figure.value.w,
      }
    },
    update(seconds, eye, held, _answers) {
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

      // Gate ALL crystal blade lighting, resonance glow, and frost shimmer strictly on an active Yeti player (#1670).
      const activeYeti = Boolean(held.turn.playing && held.held)
      light.fill(0)
      let note: HarpNote | undefined
      if (activeYeti) {
        for (const one of held.turn.notes) {
          if (one.time > seconds) break
          const flash = one.force * Math.exp((one.time - seconds) / RING)
          light[one.blade] = held.turn.scheduled ? flash : Math.max(light[one.blade], flash)
          if (!note || one.time >= note.time) note = one
        }
      }
      const peakBlade = Math.max(light[0], light[1], light[2], light[3], light[4])
      ice.active.value = activeYeti && peakBlade > 1e-4 ? 1 : 0
      ice.first.value.set(light[0], light[1], light[2], light[3])
      ice.last.value = light[4]

      // One figure at a time. Clear frost immediately when no Yeti is actively playing (#1670).
      const dt = Math.min(1, Math.max(0, seconds - before || 0))
      before = seconds
      if (held.turn.scheduled) {
        // A seek to the contact frame must show the new figure, even on the
        // first frame of a take, without inheriting the previous note's fade.
        figure = undefined
        grown = lies = 0
        swept.figure.value.w = 0
        if (note && seconds < note.until) {
          const { m, n, s } = figures[note.blade]
          const age = seconds - note.time
          swept.figure.value.set(m, n, s, note.force * Math.exp(-age / RING) * (1 - smooth(seconds, note.until - LETS_GO, note.until)))
          swept.front.value = 1 + smooth(age, 0, GATHER)
        }
      } else if (!activeYeti) {
        figure = undefined
        grown = lies = 0
        swept.figure.value.w = 0
      } else {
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
          swept.front.value = 2 * grown
        } else swept.figure.value.w = 0
      }

      const mallet = levels[detail][2]
      if (mallet instanceof THREE.InstancedMesh) {
        for (let i = 0; i < held.pair.length; i++) {
          const hand = held.pair[i], { at, along } = held.held ? hand : hand.rest
          transform.makeRotationFromQuaternion(rotation.setFromUnitVectors(X, along)).setPosition(at)
          mallet.setMatrixAt(i, transform)
        }
        mallet.instanceMatrix.needsUpdate = true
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
