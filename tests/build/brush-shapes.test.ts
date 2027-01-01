/**
 * The shapes a Land brush can have (#1822). Bugs these catch: a hill of another shape, or turned
 * another way, than the light showed; ground torn at a brush's edge; and a shape lost in a save, on
 * the way to a friend or when the hill is taken back.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { BRUSH_SHAPES, cleanBuildStamps } from '../../shared/buildState'
import { BrushGlow } from '../../src/build/brushGlow'
import { itemText, wireOf } from '../../src/build/roomBuild'
import { SCULPT, applyStamp, parseSculpt, sculptKey, shapeOf, type SculptStamp } from '../../src/world/terrain/sculpt'
import { STENCILS, stencilOf, turned } from '../../src/world/terrain/stencils'
import { strokesBetween } from '../../src/world/terrain/strokeSketch'

const stroke = (shape: number, degrees = 0, more: Partial<SculptStamp> = {}): SculptStamp => ({ t: SCULPT.raise, x: 20, z: -36, r: 60, a: 10, ...shapeOf(shape, degrees), ...more })
const all = STENCILS.map((s, i) => [s.name, i] as const)

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

describe('brush shapes', () => {
  it.each(all)('%s works inside its outline and nowhere else', (_, i) => {
    const { weight, edge } = STENCILS[i]
    let most = 0
    for (let u = -1.5; u <= 1.5; u += 0.01) for (let v = -1.5; v <= 1.5; v += 0.01) {
      const w = weight(u, v), out = edge(u, v)
      if (!(w >= 0 && w <= 1) || !Number.isFinite(out)) throw new Error(`${u}, ${v}: ${w}, ${out}`)
      // The ground is only touched within the brush's width, and only where the light shows a shape.
      if (w > 0 && (out > 1e-9 || Math.hypot(u, v) >= 1)) throw new Error(`${u}, ${v}: ${w} outside`)
      most = Math.max(most, w)
    }
    expect(most, 'the strength the card names is reached').toBeGreaterThan(0.9)
  })

  it('are all let through by the room, in a save and over the wire as they were made', () => {
    expect(STENCILS.length).toBe(BRUSH_SHAPES)
    for (const [, i] of all) {
      const made = stroke(i, 285), wire = wireOf('s', made) as never
      expect(cleanBuildStamps([wire])).toEqual([wire])
      expect(parseSculpt(JSON.parse(JSON.stringify([made])))).toEqual([made])
      for (const [, k] of all) expect(itemText('s', stroke(k, 285)) === itemText('s', made) && sculptKey([stroke(k, 285)]) === sculptKey([made])).toBe(i === k)
    }
    expect(sculptKey([stroke(2, 30)])).not.toBe(sculptKey([stroke(2, 45)]))
    // A stroke from before there were shapes keeps its name, on the wire and for the ground kept from it.
    expect(wireOf('s', stroke(0, 30))).toEqual([0, 20, -36, 60, 10])
  })

  it('are kept with the ground, in this visit and the next', async () => {
    const kept = new Map<string, string>(), key = 'alpine:1822:0', made = all.map(([, i]) => stroke(i, 285, { x: 20.04 }))
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v) }, removeItem: (k: string) => { kept.delete(k) } })
    const now = await import('../../src/build/landStore')
    now.saveLand(key, made)
    expect(now.landFor(key)).toEqual(made.map(s => ({ ...s, x: 20 })))
    // A page opened anew remembers nothing but what was stored.
    vi.resetModules()
    const next = await import('../../src/build/landStore')
    expect(next.landFor).not.toBe(now.landFor)
    expect(next.landFor(key)).toEqual(now.landFor(key))
  })

  it('leave the round one as it always was, to the last bit', () => {
    const n = 65, cell = 4, size = (n - 1) * cell, heights = new Float32Array(n * n), s = stroke(0, 0, { x: 3.7, z: -11.3, r: 47.3, a: 13.7 })
    applyStamp({ resolution: n, cell, size, heights }, s, new Float32Array(n * n), () => new Float32Array(n * n))
    const cx = (s.x + size / 2) / cell, cz = (s.z + size / 2) / cell, was = new Float32Array(n * n)
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) { const t = Math.hypot(ix - cx, iz - cz) * cell / s.r, u = 1 - t * t; if (t < 1) was[iz * n + ix] = s.a * (u * u) }
    expect(heights.some(h => h > 10)).toBe(true)
    expect(heights).toEqual(was)
  })

  it('fall back to the round one where the save is broken or newer, and the room refuses nonsense', () => {
    for (const f of [-1, 1.5, 99, '2', null, Number.NaN]) expect(parseSculpt([{ ...stroke(0), f, d: 5 }])).toEqual([stroke(0)])
    expect(parseSculpt([{ ...stroke(2, 30), d: 'x' }])).toEqual([stroke(2, 0)])
    expect(parseSculpt([{ ...stroke(2, 30), t: SCULPT.pond }])[0].f).toBeUndefined()
    expect(stencilOf(99)).toBe(STENCILS[0])
    for (const shape of [0, 359, 360 * BRUSH_SHAPES, 720.5, -720, null, '720']) expect(cleanBuildStamps([[0, 20, -36, 60, 10, shape]])).toEqual([])
    expect(cleanBuildStamps([[SCULPT.pond, 20, -36, 60, 0, 750]])).toEqual([])
  })

  it('raise the ground where the light lies, turned as a piece is', () => {
    const n = 129, cell = 4, size = (n - 1) * cell, flat = () => ({ resolution: n, cell, size, heights: new Float32Array(n * n) })
    for (const [name, i] of all) for (const degrees of [0, 45, 90, 210]) {
      const ground = flat(), s = stroke(i, degrees), yaw = degrees * Math.PI / 180
      applyStamp(ground, s, new Float32Array(n * n), () => new Float32Array(n * n))
      for (const [x, z] of [[20, -36], [44, -36], [20, -8], [0, -56], [60, -60], [20, -60], [-12, -36]]) {
        // The place as the shape itself has it, by turning it back with the same rotation a piece gets.
        const at = new THREE.Vector3(x - s.x, 0, z - s.z).applyAxisAngle(new THREE.Vector3(0, 1, 0), STENCILS[i].round ? 0 : -yaw).divideScalar(s.r)
        expect(ground.heights[((z + size / 2) / cell) * n + (x + size / 2) / cell], `${name} ${degrees} at ${x}, ${z}`).toBeCloseTo(s.a * STENCILS[i].weight(at.x, at.z), 3)
      }
    }
    expect(turned(0, 1, Math.cos(Math.PI / 2), Math.sin(Math.PI / 2))[0]).toBeCloseTo(-1)
  })

  it('leave nothing behind when a hill is taken back', () => {
    const s = stroke(5, 75), [back] = strokesBetween([s], [])
    expect(back).toEqual({ ...s, t: SCULPT.carve })
    expect(strokesBetween([s], [{ ...s, d: 90 }]), 'another turn is another hill').toEqual([])
  })

  it('are what the light paints', () => {
    let ready = () => {}
    const light = new BrushGlow({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), buildsAside: true, warmHiddenMeshes: (_: unknown, done: () => void) => { ready = done } } as never)
    void light.mesh
    ready()
    const { image } = (light as unknown as { picture: THREE.DataTexture }).picture, n = image.width
    for (const [name, i] of all) {
      light.show({ x: 0, z: 0, r: 40, shape: i, turn: 1 }, () => 0, 4, 2048)
      for (const [u, v] of [[0, 0], [0.5, 0.1], [-0.3, 0.7], [0.9, -0.9]]) {
        const ix = Math.round(((u / 1.25 + 1) / 2) * n - 0.5), iz = Math.round(((v / 1.25 + 1) / 2) * n - 0.5)
        const at = (k: number) => (((k + 0.5) / n) * 2 - 1) * 1.25, read = (c: number) => THREE.DataUtils.fromHalfFloat((image.data as Uint16Array)[2 * (iz * n + ix) + c])
        expect(read(0), `${name} strength`).toBeCloseTo(STENCILS[i].weight(at(ix), at(iz)), 2)
        expect(read(1), `${name} outline`).toBeCloseTo(STENCILS[i].edge(at(ix), at(iz)), 2)
      }
    }
  })
})
