import { beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { DETAIL_HYSTERESIS, detailDistances, vehicleDetailNear } from '../../src/vehicles/skins/mergeStatic'
import { presetCell, type QualityLevel } from '../../src/core/quality'
import { Hovercraft, HOVER_DESIGN } from '../../src/vehicles/Hovercraft'
import { GameHover } from '../../src/vehicles/hover/GameHover'
import { LOWWING_EYE } from '../../src/vehicles/hover/lowwing'
import { R4_DESIGNS } from '../../src/vehicles/hovergen/round4'
import { generateTerrain } from '../../src/world/terrain/generate'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { spawnPointAt } from '../../src/world/terrain/spawn'
import { harness } from './harness'

/** The game's hovercraft wears exactly one generated design: no model file, no selector. */
beforeAll(initPhysics)
const study = (v: Hovercraft) => (v as unknown as { study: GameHover }).study

describe('the generated hovercraft body', () => {
  it('is one round four design, with no body selector and no loading state', async () => {
    expect(R4_DESIGNS.map(d => d.id)).toContain(HOVER_DESIGN.id)
    expect(params.get('hover.body')).toBeUndefined()
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0))
    await v.modelReady
    expect(study(v).design).toBe(HOVER_DESIGN)
    v.dispose(); h.world.free()
  })

  it('has a cockpit, a covering hull, three detail levels, live colours and steering vanes', () => {
    const h = harness(9.81, false); h.terrain.heightAt = () => 0
    const camera = { position: new T.Vector3(0, 3, 0) }
    ;(h.game as unknown as { camera: typeof camera }).camera = camera
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2.5, 0)); v.isLocal = false
    const s = study(v)
    expect(v.object.userData.cockpit).toBe(true)
    // Its lamps are part of the body, so the shared effects add no lamp spheres of their own.
    expect(v.object.userData.ownLamps).toBe(true)
    expect(v.ridePosition.position.toArray()).toEqual(LOWWING_EYE)
    // The eye is inside the body and clear of every surface (PATTERN.md rule 3).
    expect(s.bounds.containsPoint(v.ridePosition.position)).toBe(true)
    expect(s.levels[0].cockpitClearance).toBeGreaterThanOrEqual(.25)
    h.step(v, 150); v.update(.02, 1)
    // The collision cuboid is the close model's bounds, floor clamped to the origin plane.
    const c = v.body.collider(0), half = c.halfExtents()!, q = new T.Quaternion().copy(v.body.rotation()).invert()
    const centre = new T.Vector3().copy(c.translation()).sub(new T.Vector3().copy(v.body.translation())).applyQuaternion(q)
    const size = s.bounds.getSize(new T.Vector3())
    expect(half.x * 2).toBeCloseTo(size.x, 4); expect(half.z * 2).toBeCloseTo(size.z, 4)
    expect(centre.y + half.y).toBeCloseTo(s.bounds.max.y, 4)
    expect(centre.z).toBeCloseTo((s.bounds.min.z + s.bounds.max.z) / 2, 4)
    // Default hovercraft mass sits below the buggy so high-speed buggy rams push it cleanly.
    expect(v.body.mass()).toBeCloseTo(12)
    // Remote copies drop to the reduced model past 30 m and the silhouette past 120 m.
    const visible = () => s.levels.map(l => l.object.visible)
    expect(visible()).toEqual([true, false, false])
    camera.position.set(60, 3, 0); v.update(.02, 1); expect(visible()).toEqual([false, true, false])
    camera.position.set(300, 3, 0); v.update(.02, 1); expect(visible()).toEqual([false, false, true])
    v.isLocal = true; v.update(.02, 1); expect(visible()).toEqual([true, false, false])
    // The cone and vanes ease to the steering (hover.vectorEase), so give them two seconds of frames.
    const settle = () => { for (let i = 0; i < 100; i++) v.update(.02, 1) }
    v.input.x = 1; settle()
    if (s.levels[0].thruster.children.length) expect(s.levels[0].thruster.rotation.y).toBeCloseTo(.35)
    expect((s.plume.mesh.userData.plumeVector as T.Vector3).y).toBeCloseTo(.35)
    v.input.x = -1; settle()
    if (s.levels[0].thruster.children.length) expect(s.levels[0].thruster.rotation.y).toBeCloseTo(-.35)
    expect((s.plume.mesh.userData.plumeVector as T.Vector3).y).toBeCloseTo(-.35)
    v.input.x = 1; v.update(.02, 1)
    v.setColors('#ff0000', '#00ff00')
    for (const level of s.levels) expect((level.object.userData.vehicleColors.body as T.Color).getHexString()).toBe('ff0000')
    const children = v.object.children.length
    v.dispose(); h.world.free()
    expect(s.object.parent).toBeNull(); expect(children).toBe(2)
  })

  it('keeps remote geometry and shading on the same side of a detail boundary after parking', () => {
    const h = harness(), position = new T.Vector3(0, 3, 0)
    const camera = { position: position.clone() }
    Object.assign(h.game, { camera })
    const v = new Hovercraft(h.game, h.terrain, position)
    v.isLocal = false
    try {
      // Inside the full-detail distance, then out into its slack: still full detail.
      camera.position.x = detailDistances().near * 0.5
      v.update(0, 1)
      camera.position.x = detailDistances().near * (1 + DETAIL_HYSTERESIS / 2)
      v.update(0, 1)
      const level = study(v).detail
      expect(level).toBe(0)
      v.resetForWorld()
      v.update(0, 1)
      expect(study(v).detail).toBe(level)
    } finally { v.dispose(); h.world.free() }
  })

  it('at every quality level, another vehicle inside that level\'s full-detail distance is in full detail', () => {
    const h = harness(), position = new T.Vector3(0, 3, 0)
    const camera = { position: position.clone() }
    Object.assign(h.game, { camera })
    const v = new Hovercraft(h.game, h.terrain, position)
    v.isLocal = false
    try {
      for (let level = 0; level <= 5; level++) {
        const near = Number(presetCell(vehicleDetailNear.def.id, level as QualityLevel) ?? vehicleDetailNear.def.default)
        params.set(vehicleDetailNear.def.id, near)
        // Arriving from far away, so no slack from a nearer last level helps it.
        camera.position.x = detailDistances().far * 2; v.update(0, 1)
        camera.position.x = near * 0.99; v.update(0, 1)
        expect(study(v).detail).toBe(0)
        camera.position.x = near * (1 + DETAIL_HYSTERESIS) * 1.01; v.update(0, 1)
        expect(study(v).detail).toBe(1)
      }
    } finally { params.set(vehicleDetailNear.def.id, vehicleDetailNear.def.default); v.dispose(); h.world.free() }
  })

  it('rests its vanes and extinguishes drive glow in a zorb, then resumes on exit', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0))
    v.isLocal = false
    const s = study(v)
    // The drive glow is the exhaust on the shared thruster shader (GameHover's plume): its rear
    // and lift strengths, which the shader multiplies every light by.
    const glow = () => { const [, rear, , lift] = s.plume.levels; return [rear, lift] }
    v.input.x = 1; v.input.y = 1; v.input.brakes = true
    for (let i = 0; i < 100; i++) v.update(.02, 1)
    expect(s.levels[0].thruster.rotation.y).toBeCloseTo(.35)
    expect((s.plume.mesh.userData.plumeVector as T.Vector3).y).toBeCloseTo(.35)
    expect(glow().length).toBeGreaterThan(0)
    expect(glow().every(n => n > 0)).toBe(true)
    v.input.zorb = true; h.step(v, 100); for (let i = 0; i < 100; i++) v.update(.02, 1)
    expect(v.zorbed).toBe(true)
    expect(s.levels[0].thruster.rotation.y).toBeCloseTo(0)
    expect(glow().every(n => n === 0)).toBe(true)
    // A detail switch must not bring the idle glow back inside the ball.
    s.setLevel(1); s.update(0, 0, false, false)
    expect(glow().length).toBeGreaterThan(0)
    expect(glow().every(n => n === 0)).toBe(true)
    v.input.zorb = false; h.step(v, 100); v.update(.02, 1)
    expect(v.zorbed).toBe(false)
    expect(glow().every(n => n > 0)).toBe(true)
    v.dispose(); h.world.free()
  })

  it('keeps two moving duct fans inside the nozzle and stops them in the zorb', () => {
    const s = new GameHover(HOVER_DESIGN), fan = s.levels[0].fan!
    expect(fan.fans).toHaveLength(2)
    expect(s.levels[1].fan).toBeUndefined()
    const pose = () => fan.fans.flatMap(m => m.quaternion.toArray())
    const first = pose()
    s.update(0, 1, false, true, .02)
    expect(pose()).not.toEqual(first)
    const turning = pose()
    s.update(1, 1, true, false, .1)
    expect(pose()).toEqual(turning)
    s.update(0, 0, false, true, .02)
    expect(pose()).not.toEqual(turning)
    // Check the swept geometry, not just the starting pose, against the duct lip.
    const point = new T.Vector3(), p = fan.fans[0].geometry.getAttribute('position')
    for (let frame = 0; frame < 100; frame++) {
      s.update(0, 1, false, true, .02)
      for (const one of fan.fans) {
        one.updateMatrix()
        const matrix = one.matrix
        for (let j = 0; j < p.count; j++) {
          point.fromBufferAttribute(p, j).applyMatrix4(matrix).add(fan.object.position)
          expect(Math.abs(point.x)).toBeLessThan(.38)
          expect(Math.abs(point.y - fan.object.position.y)).toBeLessThan(.12)
          expect(point.z).toBeGreaterThan(1.90)
          expect(point.z).toBeLessThan(1.95)
        }
      }
    }
    expect(s.levels[0].triangles()).toBeLessThanOrEqual(12000)
    s.dispose()
  })

  it('keeps its whole hull clear of the ground through the island route', () => {
    // No base: this world holds only its ground, and the route from a base's landing runs through the base.
    const h = harness(9.81, false), data = generateTerrain(1, { ...defaultTerrainSettings(), spaceBases: 0 }), sampler = new HeightSampler(data)
    h.terrain.heightAt = (x, z) => sampler.heightAt(x, z); h.terrain.normalAt = (x, z, out) => sampler.normalAt(x, z, out)
    h.terrain.liquidHeightAt = (x, z) => lavaSurfaceAt(data.lava, x, z, 0)
    createTerrainCollider(h.world, data); h.world.step()
    const spawn = spawnPointAt(sampler, 0), v = new Hovercraft(h.game, h.terrain, new T.Vector3(spawn.x, spawn.y, spawn.z), spawn.heading)
    v.isLocal = false; v.input.y = 1
    const b = study(v).bounds, point = new T.Vector3()
    let min = Infinity
    for (let i = 0; i < 1000; i++) {
      v.input.x = i >= 350 && i < 425 ? -1 : i >= 600 && i < 675 ? 1 : 0; h.step(v); v.update(.02, .5)
      for (const [p, q] of [[v.body.translation(), v.body.rotation()], [v.object.position, v.object.quaternion]] as const) {
        for (let x = b.min.x; x <= b.max.x; x += .25) for (let z = b.min.z; z <= b.max.z; z += .25) { point.set(x, Math.max(0, b.min.y), z).applyQuaternion(q).add(p); min = Math.min(min, point.y - sampler.heightAt(point.x, point.z)) }
      }
    }
    // Allow a small contact-solver, banking-roll, bounding-box corner and heightfield-triangulation margin on steep off-road slopes
    // (the hard clearance clamp was retired in favor of physical repulsor pads).
    expect(min).toBeGreaterThanOrEqual(-0.16)
    v.dispose(); h.world.free()
  }, 20000)
})

describe('shared hovercraft geometry', () => {
  it('builds each level once and shares it between craft, with separate materials', async () => {
    const { hoverBuilds } = await import('../../src/vehicles/hover/HoverBody')
    const first = new GameHover(HOVER_DESIGN), before = hoverBuilds.count
    const second = new GameHover(HOVER_DESIGN), third = new GameHover(HOVER_DESIGN)
    // Later craft generate nothing.
    expect(hoverBuilds.count).toBe(before)
    const meshes = (g: GameHover, level: number) => { const list: T.Mesh[] = []; g.levels[level].object.traverse(o => { if (o instanceof T.Mesh) list.push(o) }); return list }
    for (const level of [0, 1, 2]) {
      const a = meshes(first, level), b = meshes(second, level)
      expect(b.length).toBe(a.length)
      expect(b.length).toBeGreaterThan(0)
      // Same geometry objects, in some order; no material shared.
      expect(new Set(b.map(m => m.geometry))).toEqual(new Set(a.map(m => m.geometry)))
      for (const m of b) expect(a.map(x => x.material)).not.toContain(m.material)
      expect(second.levels[level].triangles()).toBe(first.levels[level].triangles())
    }
    expect(second.bounds.equals(first.bounds)).toBe(true)
    expect(second.levels[0].cockpitClearance).toBe(first.levels[0].cockpitClearance)
    expect(second.levels[0].thruster.position.equals(first.levels[0].thruster.position)).toBe(true)
    expect(second.levels[0].thruster.children.length).toBe(first.levels[0].thruster.children.length)
    // Colours stay per craft.
    second.setColors('#ff0000', '#00ff00'); third.setColors('#0000ff', '#ffffff')
    const body = (g: GameHover) => (g.levels[0].object.userData.vehicleColors.body as T.Color).getHexString()
    expect([body(second), body(third)]).toEqual(['ff0000', '0000ff'])
    expect(body(first)).not.toBe('ff0000')
    // Disposing one craft leaves the shared geometry alive for the others.
    let disposed = 0
    for (const m of meshes(second, 0)) m.geometry.addEventListener('dispose', () => { disposed++ })
    first.dispose(); third.dispose()
    expect(disposed).toBe(0)
    second.dispose()
  })
})

it('shares plain hovercraft graphs while keeping each craft’s paint, lamps and material lifetime', () => {
  const savedTier = vehicleShading.value
  params.set(vehicleShading.def.id, 0)
  const h = harness()
  const first = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0))
  const second = new Hovercraft(h.game, h.terrain, new T.Vector3(10, 3, 0))
  const packedMesh = (vehicle: Hovercraft, level: 0 | 1) => {
    const mesh = study(vehicle).levels[level].object.children.find(node =>
      node instanceof T.Mesh && node.geometry.hasAttribute('surfaceId'))
    if (!(mesh instanceof T.Mesh)) throw new Error('Expected the packed hovercraft hull')
    return mesh as T.Mesh<T.BufferGeometry, T.MeshStandardNodeMaterial>
  }
  const valuesFor = (mesh: T.Mesh<T.BufferGeometry, T.MeshStandardNodeMaterial>, channel: 'colorNode' | 'emissiveNode') => {
    const values: unknown[] = []
    mesh.material[channel]?.traverse(node => {
      const n = node as unknown as { updateType?: string; update?: (frame: unknown) => void; value?: unknown }
      if (n.updateType === 'object') n.update?.({ object: mesh, material: mesh.material })
      if ('value' in n) {
        if (n.value instanceof T.Matrix4) {
          const e = n.value.elements
          for (let o = 0; o < 16; o += 4) values.push(new T.Color(e[o], e[o + 1], e[o + 2]))
        } else values.push(n.value)
      }
    })
    return values
  }
  let disposedFirst = false
  try {
    first.setColors(0xff0000, 0x00ff00)
    second.setColors(0x0000ff, 0xffffff)
    for (const level of [0, 1] as const) {
      const a = packedMesh(first, level), b = packedMesh(second, level)
      expect(a.material).toBe(b.material)
      const paintA = study(first).levels[level].object.userData.vehicleColors.body
      const paintB = study(second).levels[level].object.userData.vehicleColors.body
      expect(valuesFor(a, 'colorNode')).toContainEqual(paintA)
      expect(valuesFor(b, 'colorNode')).toContainEqual(paintB)
      expect(valuesFor(b, 'colorNode')).not.toContainEqual(paintA)

      study(first).levels[level].setLights(true, true)
      study(second).levels[level].setLights(false, false)
      const tail = new T.Color(0xff1605)
      expect(valuesFor(a, 'emissiveNode')).toContainEqual(tail.clone().multiplyScalar(14.5))
      expect(valuesFor(b, 'emissiveNode')).toContainEqual(tail.clone().multiplyScalar(.2))
      expect(valuesFor(b, 'emissiveNode')).not.toContainEqual(tail.clone().multiplyScalar(14.5))
    }
    const survivor = packedMesh(second, 0)
    let survivorDisposed = false
    survivor.material.addEventListener('dispose', () => { survivorDisposed = true })
    first.dispose()
    disposedFirst = true
    expect(survivorDisposed).toBe(false)
    expect(valuesFor(survivor, 'colorNode')).toContainEqual(
      study(second).levels[0].object.userData.vehicleColors.body,
    )
  } finally {
    if (!disposedFirst) first.dispose()
    second.dispose()
    params.set(vehicleShading.def.id, savedTier)
    h.world.free()
  }
})

describe('hovercraft lights', () => {
  it('has every lamp surface and beam origin on the body, never in the air beside it', async () => {
    const { LOWWING, buildDuctHover } = await import('../../src/vehicles/hover/lowwing')
    for (const detail of [.55, .4, .16]) {
      const build = buildDuctHover(LOWWING, detail)
      // On the body: inside the hull, or within 8 cm of it across or along the craft.
      const near = (x: number, y: number, z: number) => [0, .04, .08].some(d => build.inside(x - Math.sign(x) * d, y, z) || build.inside(x, y, z + d) || build.inside(x, y, z - d) || build.inside(x, y - d, z) || build.inside(x, y + d, z))
      let checked = 0
      for (const lamp of [...build.head, ...build.tail]) {
        const p = lamp.getAttribute('position')
        for (let i = 0; i < p.count; i++) { checked++; expect(near(p.getX(i), p.getY(i), p.getZ(i)), `lamp vertex ${p.getX(i).toFixed(2)}, ${p.getY(i).toFixed(2)}, ${p.getZ(i).toFixed(2)} at detail ${detail}`).toBe(true) }
      }
      expect(checked).toBeGreaterThan(100)
      expect(build.beams.length).toBe(2)
      for (const [x, y, z] of build.beams) expect(near(x, y, z), `beam origin ${x}, ${y.toFixed(2)}, ${z.toFixed(2)}`).toBe(true)
      for (const g of [...build.builder.pieces.map(q => q.geometry), ...build.head, ...build.tail]) g.dispose()
    }
  })
})

describe('shared thruster shader and pad hover fields', () => {
  it('shares one thruster material between GameHover and GameJet, aligns four compact fields to the body pads, and exposes params', async () => {
    const { GameJet } = await import('../../src/vehicles/jetgen/GameJet')
    const { hoverGlowHue, hoverGlowStrength, hoverLiftReach, hoverLiftStrength, hoverRingSpeed } = await import('../../src/vehicles/hover/GameHover')
    const { jetPlumeHue, thrusterDayContrast } = await import('../../src/vehicles/jetgen/JetPlume')
    const hover = new GameHover(HOVER_DESIGN)
    const jet = new GameJet()
    try {
      expect(params.get('hover.liftLayout')).toBeUndefined()
      expect(hover.plume.mesh.material).toBe(jet.plume.mesh.material)
      // The rear cone eases toward the steering and throttle: one frame moves it part way, never
      // past, and two seconds of frames settle it (no snapping, the owner on v26.11.3006).
      const yaw = () => (hover.plume.mesh.userData.plumeVector as T.Vector3).y
      hover.update(0.25, 0.8, false, true, 0.02, 2.2)
      expect(yaw()).toBeGreaterThan(0); expect(yaw()).toBeLessThan(0.25 * 0.35 * .5)
      const length = hover.plume.levels[0]
      for (let i = 0; i < 100; i++) hover.update(0.25, 0.8, false, true, 0.02, 2.2)
      expect(yaw()).toBeCloseTo(0.25 * 0.35)
      expect(hover.plume.levels[0]).toBeGreaterThan(length)
      for (let i = 0; i < 100; i++) hover.update(-0.25, 0.8, false, true, 0.02, 2.2)
      expect(yaw()).toBeCloseTo(-0.25 * 0.35)
      const geom = hover.plume.mesh.geometry
      const pos = geom.getAttribute('position')
      const plume = geom.getAttribute('plume')
      expect(Array.from(pos.array).every(Number.isFinite)).toBe(true)
      const padVerts: { x: number; y: number; z: number }[] = []
      for (let i = 0; i < pos.count; i++) {
        if (plume.getY(i) > 0.5) padVerts.push({ x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i) })
      }
      expect(padVerts.length).toBeGreaterThan(0)
      const pads = hover.levels[0].ports
      expect(pads).toHaveLength(4)
      for (const [px, py, pz] of pads) {
        const cluster = padVerts.filter(v => Math.sign(v.x) === Math.sign(px) && Math.sign(v.z) === Math.sign(pz))
        expect(cluster.length).toBeGreaterThan(20)
        const meanX = cluster.reduce((a, v) => a + v.x, 0) / cluster.length
        const meanZ = cluster.reduce((a, v) => a + v.z, 0) / cluster.length
        expect(Math.abs(meanX - px)).toBeLessThan(0.02)
        expect(Math.abs(meanZ - pz)).toBeLessThan(0.02)
        expect(Math.max(...cluster.map(v => Math.abs(v.x - px)))).toBeLessThan(0.28)
        expect(Math.max(...cluster.map(v => Math.abs(v.z - pz)))).toBeLessThan(0.35)
        const ys = cluster.map(v => v.y)
        expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(0.7)
        expect(Math.max(...ys)).toBeLessThanOrEqual(py + 0.02)
      }
      for (const p of [thrusterDayContrast, hoverGlowHue, hoverGlowStrength, hoverLiftStrength, hoverLiftReach, hoverRingSpeed, jetPlumeHue]) {
        expect(params.get(p.def.id)).toBe(p)
      }
    } finally {
      hover.dispose()
      jet.dispose()
    }
  })
})
