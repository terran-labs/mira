/**
 * Live effects for the hover to submarine study (issue #373): what the drive does to the air and
 * the water in each state. Vehicle lab only; nothing here is a texture.
 *
 * The owner, 6 December 2026: include actual thruster, hover and maglev effects with particles
 * in each of the states. Two levels drive them all, set every frame from the morph: `air` (the
 * hover drive: the maglev cushion and its field lines, dust blown along the floor, the thrust
 * flame and its sparks) and `wet` (the water drive: the propulsor's wash rings and bubbles).
 *
 * Every particle is a pure function of its seed and the study's clock, so nothing is simulated,
 * a still frame is repeatable and a spray costs one draw.
 */
import { softenParticle } from '../../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { abs, attribute, clamp, cos, dot, float, fract, mix, normalView, positionViewDirection, sin, uniform, uv, vec2, vec3 } from 'three/tsl'
import type { HoverSubMaterials } from './materials'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const hermite = (x: N, edge0: number, invSpan: number): THREE.Node<'float'> => {
  const t = clamp(edge0 === 0 ? x.mul(invSpan) : x.sub(edge0).mul(invSpan), 0, 1)
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}

const PI = Math.PI

export function hoverSubEffects(m: HoverSubMaterials) {
  const clock = m.clock as N
  const air = uniform(0), wet = uniform(0), throttle = uniform(.5)
  /** Height of the floor in the craft's frame (negative: the craft rides above it). */
  const floor = uniform(-.3)
  /** Half size of the craft's footprint, for the cushion and the dust that leaves it. */
  const foot = uniform(new THREE.Vector2(1, 1.8))
  const accent = uniform(new THREE.Color(0x38f5a0))
  const made: (THREE.Material | THREE.BufferGeometry)[] = []
  const keep = <T extends THREE.Material | THREE.BufferGeometry>(x: T): T => { made.push(x); return x }
  const light = (side: THREE.Side = THREE.DoubleSide) => {
    const mat = keep(new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side }))
    mat.fog = false
    return mat
  }
  /** How squarely the eye looks through a shell of light: 1 through its middle, 0 at its edge. */
  const through = (power: number): N => abs(dot(normalView, positionViewDirection)).pow(power)
  const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string) => {
    const o = new THREE.Mesh(geometry, material)
    o.name = name; o.frustumCulled = false; o.renderOrder = 4
    return o
  }

  // The maglev cushion: light on the floor under the hull, in rings that run outward.
  const cushionMat = light()
  {
    const r = uv().sub(.5).length().mul(2)
    const ringWave = sin(r.mul(17).sub(clock.mul(3.2))).mul(.5).add(.5)
    const rings = ringWave.mul(ringWave).mul(ringWave)
    const body = float(1).sub(hermite(r, .1, 1 / .9)).pow(1.6)
    cushionMat.colorNode = (accent as N).mul(body).mul(rings.mul(.55).add(.45)).mul(air).mul(.55)
  }
  const disc = keep(new THREE.CircleGeometry(.5, 48).rotateX(-PI / 2))

  // A field column under each maglev pad: faint, with streaks running down to the floor.
  const columnMat = light()
  {
    const v = uv().y
    const streakWave = sin(v.mul(22).add(clock.mul(7))).mul(.5).add(.5)
    const streak2 = streakWave.mul(streakWave)
    const streak = streak2.mul(streak2)
    columnMat.colorNode = (accent as N).mul(through(1.6)).mul(v.mul(.7).add(.3)).mul(streak.mul(.6).add(.4)).mul(air).mul(.2)
  }
  // Unit height, its top (the pad) at y = 0 and its foot spreading on the floor.
  const column = keep(new THREE.CylinderGeometry(1, 1.5, 1, 24, 1, true).translate(0, -.5, 0))

  // The thrust flame: a filled cone, white hot at the nozzle, with standing shock diamonds.
  const flameMat = light()
  {
    const v = uv().y
    const along = float(1).sub(v).pow(1.7)
    const diamondWave = sin(v.mul(24).sub(clock.mul(2.4))).mul(.5).add(.5)
    const diamonds = diamondWave.mul(diamondWave).mul(.45).add(.55)
    const flicker = sin(clock.mul(31)).mul(.05).add(sin(clock.mul(17.3)).mul(.04)).add(.91)
    flameMat.colorNode = mix(accent as N, vec3(1, 1, 1), along.mul(along).mul(along)).mul(through(1.3)).mul(along).mul(diamonds).mul(flicker).mul(air).mul(throttle.mul(.5).add(.5)).mul(.9)
  }
  // The wash a propulsor leaves in water: rings that travel aft, widen and fade.
  const washMat = light()
  {
    const v = uv().y
    const ringWave = sin(v.mul(15).sub(clock.mul(5.5))).mul(.5).add(.5)
    const ring2 = ringWave.mul(ringWave)
    const rings = ring2.mul(ring2).mul(ring2).mul(ringWave)
    washMat.colorNode = vec3(.45, .92, 1).mul(through(1.2)).mul(float(1).sub(v).pow(1.3)).mul(hermite(v, 0, 20)).mul(rings.mul(.85).add(.1)).mul(wet).mul(throttle.mul(.5).add(.5)).mul(.5)
  }
  // Unit cones along +z from the nozzle at the origin: the flame narrows, the wash widens.
  const cone = (far: number) => keep(new THREE.CylinderGeometry(far, 1, 1, 28, 12, true).translate(0, .5, 0).rotateX(PI / 2))
  const flame = cone(.2), wash = cone(1.8)

  /** A spray of `count` sprites. `seedBase` keeps two sprays of one kind from moving in step. */
  const quad = keep(new THREE.PlaneGeometry(1, 1))
  const spray = (kind: 'dust' | 'sparks' | 'bubbles', count: number, seedBase: number, radius = .2): THREE.Mesh => {
    const g = keep(new THREE.InstancedBufferGeometry().copy(quad as unknown as THREE.InstancedBufferGeometry))
    const seeds = new Float32Array(count * 4)
    let s = (seedBase * 7919 + 977) >>> 0
    for (let i = 0; i < seeds.length; i++) seeds[i] = (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296
    g.setAttribute('spraySeed', new THREE.InstancedBufferAttribute(seeds, 4))
    g.instanceCount = count
    const seed = attribute('spraySeed', 'vec4') as N
    const mat = keep(new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: kind === 'dust' ? THREE.NormalBlending : THREE.AdditiveBlending }))
    mat.fog = false
    const d = uv().sub(.5).length()
    const soft = float(1).sub(hermite(d, .05, 1 / .45))
    if (kind === 'dust') {
      // Blown out along the floor from under the hull's edge, rising a little as it slows.
      const life = fract(clock.mul(seed.y.mul(.25).add(.3)).add(seed.z))
      const angle = seed.x.mul(PI * 2), reach = mix(float(.8), float(2.1), life.pow(.7))
      mat.positionNode = vec3((cos(angle) as N).mul((foot as N).x).mul(reach), (floor as N).add(.03).add(life.mul(life).mul(seed.w).mul(.55)), (sin(angle) as N).mul((foot as N).y).mul(reach))
      const size = life.mul(.55).add(.16)
      mat.scaleNode = vec2(size, size.mul(.6))
      mat.colorNode = mix(vec3(.74, .72, .68) as N, accent as N, .12)
      mat.opacityNode = soft.pow(1.6).mul(hermite(life, 0, 1 / .12)).mul(float(1).sub(life).pow(1.4)).mul(air).mul(.14)
    } else if (kind === 'sparks') {
      // Hot flecks carried down the flame.
      const life = fract(clock.mul(seed.y.mul(.9).add(1.1)).add(seed.z))
      const spread = life.mul(.9).add(.35).mul(radius)
      mat.positionNode = vec3(seed.x.sub(.5).mul(spread).mul(2), seed.w.sub(.5).mul(spread).mul(2), life.mul(radius).mul(9))
      const size = seed.x.mul(.02).add(.014)
      mat.scaleNode = vec2(size, size)
      mat.colorNode = mix(vec3(1, 1, 1), accent as N, life.pow(.6))
      mat.opacityNode = soft.mul(soft).mul(float(1).sub(life).pow(1.5)).mul(air).mul(throttle.mul(.5).add(.5))
    } else {
      // Bubbles shed by the propulsor: carried aft, then rising, wobbling as they go.
      const life = fract(clock.mul(seed.y.mul(.22).add(.28)).add(seed.z))
      const wobble = sin(clock.mul(3.1).add(seed.w.mul(40))).mul(.035).mul(life)
      mat.positionNode = vec3(seed.x.sub(.5).mul(radius).mul(life.mul(1.6).add(1.2)).add(wobble), seed.w.sub(.5).mul(radius).mul(1.4).add(life.mul(life).mul(1.05)), life.pow(.8).mul(2.5).add(.05))
      const size = seed.x.mul(.035).add(.014).mul(life.mul(.6).add(.7))
      mat.scaleNode = vec2(size, size)
      // A bubble is a bright rim round a faint body.
      const rim = hermite(d, .28, 1 / .16).mul(float(1).sub(hermite(d, .44, 1 / .06)))
      mat.colorNode = vec3(.72, .95, 1)
      mat.opacityNode = rim.add(soft.mul(.22)).mul(hermite(life, 0, 1 / .06)).mul(float(1).sub(hermite(life, .75, 4))).mul(wet).mul(.8)
    }
    softenParticle(mat, kind === 'dust' ? .5 : .08)
    const o = mesh(g, mat, kind === 'dust' ? 'Dust' : kind === 'sparks' ? 'Sparks' : 'Bubbles')
    return o
  }

  return {
    air, wet, throttle, floor, foot: foot.value as THREE.Vector2, accent: accent.value as THREE.Color,
    /** The cushion's light on the floor. Kept at floor height by the rig. */
    cushion: () => mesh(disc, cushionMat, 'Maglev cushion'),
    /** A field column under a pad of radius `r`: scale its y to the gap under the pad. */
    column: (r: number) => { const o = mesh(column, columnMat, 'Maglev field'); o.scale.set(r, 1, r); return o },
    /** Everything one nozzle of radius `r` does: flame and sparks in air, wash and bubbles in water. */
    jet(r: number, seedBase: number): THREE.Group {
      const group = new THREE.Group()
      group.name = 'Jet effects'
      const f = mesh(flame, flameMat, 'Thrust flame'); f.scale.set(r * .92, r * .92, r * 8.5)
      const w = mesh(wash, washMat, 'Propulsor wash'); w.scale.set(r * .95, r * .95, 2.3)
      group.add(f, w, spray('sparks', 36, seedBase, r), spray('bubbles', 70, seedBase + 1, r))
      return group
    },
    dust: (seedBase: number) => spray('dust', 220, seedBase),
    dispose() { for (const x of made) x.dispose() },
  }
}
export type HoverSubEffects = ReturnType<typeof hoverSubEffects>
