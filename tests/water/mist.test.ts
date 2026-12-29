import { BackSide, DoubleSide, Group, type InstancedBufferGeometry, Mesh } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WaterfallMist, fallsFromRivers, waterfallMist } from '../../src/world/water/mist'

describe('WaterfallMist', () => {
  afterEach(() => {
    waterfallMist.value = waterfallMist.def.default
  })

  it('keeps the submitted plume for unchanged falls and shows nothing once the last fall disappears', () => {
    const group = new Group(), mist = new WaterfallMist(group)
    const fall = { x: 4, y: 0, z: 1, height: 12 }
    mist.set([fall], 2048)
    const plume = group.children[0] as Mesh
    expect(plume.name).toBe('waterfall-mist')
    const material = plume.material
    mist.set([{ ...fall }], 2048)
    expect(group.children[0]).toBe(plume)
    expect(plume.material).toBe(material)
    mist.set([], 2048)
    mist.update(0.1, 4, 1)
    expect(group.children.filter(child => child.visible)).toHaveLength(0)
    mist.clear()
    expect(group.children).toHaveLength(0)
  })

  // Found building the first river of a world (#542): its waterfall built a shader in view.
  it('a world without falls has the mist of its first one ready, and never shows it', () => {
    const group = new Group(), mist = new WaterfallMist(group)
    mist.set([], 2048)
    // The world's covered draw shows it (tests/ui/covered-entry.test.ts): it gets no draw of its own first (#1477).
    const draw = vi.fn()
    mist.drawCovered(draw)
    expect(draw).not.toHaveBeenCalled()
    mist.update(0.1, 0, 0)
    expect(mist.coveredMesh!.visible).toBe(false)
    const puff = mist.coveredMesh!, material = puff.material
    const attributes = Object.keys(puff.geometry.attributes)
    mist.set([{ x: 4, y: 0, z: 1, height: 12 }], 2048)
    mist.update(0.1, 0, 0)
    expect(mist.coveredMesh!.visible).toBe(true)
    // What was built behind the veil is what draws: the same mesh, material and inputs. A copy of
    // any of them is a new shader to the renderer.
    expect(mist.coveredMesh).toBe(puff)
    expect(puff.material).toBe(material)
    expect(Object.keys(puff.geometry.attributes)).toEqual(attributes)
    expect(puff.geometry.getAttribute('mistOrigin').getX(0)).toBe(4)
  })

  // #943: each level change made a new material, so the mist's shader was built in view.
  it('keeps one mesh, material and set of attributes at every level, and through a world without falls', () => {
    const group = new Group(), mist = new WaterfallMist(group)
    const fall = { x: 4, y: 0, z: 1, height: 12 }
    mist.set([fall], 2048, 3)
    const plume = group.children[0] as Mesh, material = plume.material
    const names = Object.keys(plume.geometry.attributes).sort(), counts: number[] = []
    for (const level of [2, 0, 5, 3, 1, 4]) {
      if (level === 3) mist.clear()
      mist.set([fall], 2048, level)
      expect(group.children).toEqual([plume])
      expect(plume.material).toBe(material)
      expect(Object.keys(plume.geometry.attributes).sort()).toEqual(names)
      counts[level] = (plume.geometry as InstancedBufferGeometry).instanceCount
      // Below High nothing falls as a drop: the plain puffs, as before.
      const motion = plume.geometry.getAttribute('mistMotion')
      expect(Array.from(motion.array).some(x => x !== 0)).toBe(level >= 3)
    }
    for (let level = 1; level < counts.length; level++) expect(counts[level]).toBeGreaterThan(counts[level - 1])
    mist.dispose()
    expect(group.children).toHaveLength(0)
  })

  it('preserves mistOrigin plunge coordinates, spreads mistOffset laterally, and bends with planet curvature', () => {
    const group = new Group(), mist = new WaterfallMist(group)
    mist.set([{ x: 100, y: 5, z: -40, height: 16, width: 10, dirX: 1, dirZ: 0 }], 2048)
    const plume = group.children[0] as Mesh
    const origin = plume.geometry.getAttribute('mistOrigin')
    const offset = plume.geometry.getAttribute('mistOffset')
    expect(origin.count).toBeGreaterThan(20)
    let minZ = Infinity
    let maxZ = -Infinity
    for (let i = 0; i < origin.count; i++) {
      expect(origin.getX(i)).toBe(100)
      expect(origin.getY(i)).toBe(5)
      expect(origin.getZ(i)).toBe(-40)
      minZ = Math.min(minZ, offset.getZ(i))
      maxZ = Math.max(maxZ, offset.getZ(i))
    }
    expect(maxZ - minZ).toBeGreaterThan(4)
    expect((plume.material as { curved?: boolean }).curved).toBe(true)
  })

  it('submits the live two-sided plume even when distant and restores it after a failed covered draw', () => {
    const group = new Group(), mist = new WaterfallMist(group)
    mist.set([{ x: 0, y: 0, z: 0, height: 16 }], 2048)
    mist.update(0, 500, 500)
    const plume = mist.coveredMesh!
    expect(plume.visible).toBe(false)
    expect(() => mist.drawCovered(mesh => {
      expect(mesh).toBe(group.children[0])
      expect(mesh.visible).toBe(true)
      expect(plume.material).toMatchObject({ transparent: true, side: DoubleSide, forceSinglePass: true })
      plume.material.side = BackSide
      throw Error('failed back face')
    })).toThrow('failed back face')
    expect(plume.visible).toBe(false)
    expect(plume.material.side).toBe(DoubleSide)
    waterfallMist.value = 0
    mist.drawCovered(() => { throw Error('disabled mist') })
    mist.clear()
    waterfallMist.value = 1
    mist.drawCovered(() => { throw Error('absent mist') })
  })

  it('propagates river width and normalized flow direction in fallsFromRivers', () => {
    const falls = fallsFromRivers([
      {
        width: 12,
        points: [
          { x: 10, y: 30, z: 20 },
          { x: 13, y: 20, z: 24 },
          { x: 16, y: 10, z: 28 },
        ],
        drops: [{ height: 20, steepest: { start: 0, end: 2, height: 20 } }],
      },
    ])
    expect(falls).toHaveLength(1)
    expect(falls[0].width).toBe(12)
    expect(falls[0].dirX).toBeCloseTo(0.6, 5)
    expect(falls[0].dirZ).toBeCloseTo(0.8, 5)
  })

  it('toggles visibility via water.fallMist and accepts night exposure attenuation', () => {
    const group = new Group(), mist = new WaterfallMist(group)
    mist.set([{ x: 4, y: 0, z: 1, height: 12 }], 2048)
    const plume = group.children[0] as Mesh
    expect(plume.visible).toBe(true)

    waterfallMist.value = 0
    mist.update(0.016, 0, 0, 0, 0.25)
    expect(plume.visible).toBe(false)

    waterfallMist.value = 0.65
    mist.update(0.016, 0, 0, 0, 0.25)
    expect(plume.visible).toBe(true)
  })
})
