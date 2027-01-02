import { expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { whaleLevel } from '../../src/world/creatures/seaFauna/whales'
import { tropicWhaleGlow, tropicWhaleLength } from '../../shared/faunaParams'
import { validateShaderMesh } from '../lib/shaderScope'
import { whaleIntensity, whaleMask } from '../../src/world/creatures/seaFauna/models/tropicWhaleLight'
import { buildTropicWhale } from '../../src/world/creatures/seaFauna/models/tropicWhale'
import { eye as socket } from '../../src/world/creatures/seaFauna/models/tropicWhaleSkin'
import { seaSkin } from '../../src/world/creatures/seaFauna/skin'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { slotsOf } from './skinSlots'

it('keeps the whale recognisable when a visitor returns at night', () => {
  const masks = [1089, 1089, 1090].map(seed => whaleMask(seed, 'adult'))
  masks.push(whaleMask(1089, 'calf'))
  const [first, again, other, calf] = masks.map(mask => {
    const pixels = mask.image.data
    if (!pixels) throw Error('Missing whale constellation')
    return pixels
  })
  expect(first.every((v, i) => v === again[i])).toBe(true)
  expect(first.some((v, i) => v !== other[i])).toBe(true)
  expect(calf.some(v => v > 0)).toBe(true)
  expect(calf.every((v, i) => v <= first[i])).toBe(true)
  expect(first.some((v, i) => v > 0 && !calf[i])).toBe(true)
  masks.forEach(mask => mask.dispose())
  const now = 1_800_000_000
  const brightness = tropicWhaleGlow.value
  try {
    tropicWhaleGlow.value = 1
    const at = (t: number) => whaleIntensity(t, 0, .37)
    const paused = at(now)
    for (let i = 0; i < 120; i++) {
      const t = now + i / 2
      expect(at(t)).toBeGreaterThan(0)
      expect(whaleIntensity(t, 1, .37)).toBe(0)
    }
    expect(at(now)).toBe(paused)
    tropicWhaleGlow.value = 0
    expect(at(now)).toBe(0)
  } finally {
    tropicWhaleGlow.value = brightness
  }
})

it('keeps the adult and calf in their near shapes throughout the 25 m visit even at reduced range', () => {
  for (const scale of [.25, .75, 1, 1.4]) for (const range of [.5, .75, 1]) {
    expect(whaleLevel(25, scale, range)).toBe(0)
  }
})

it.each([true, false])('builds the whale coat on both renderers at all distances (mobile %s)', mobile => {
  const top = new THREE.Group(), batch = new FaunaBatch(), palette = seaSkin(mobile)
  const water = { height: uniform(1), sun: uniform(new THREE.Vector3(0, 1, 0)), song: uniform(0), runoff: uniform(0) }
  const { root, pose } = buildTropicWhale({ mobile, batch, palette, random: randomStream(1) }, 1089, 'adult', water)
  top.add(root)
  batch.build(top, palette.fur, palette.polished, false)
  pose(1_800_000_000, undefined, 1, 0)
  expect(palette.fur.emissiveNode).toBeTruthy()
  const coats = top.children.filter((o): o is THREE.SkinnedMesh =>
    o instanceof THREE.SkinnedMesh && o.name !== 'Wildlife warm-up' && o.material === palette.fur)
  expect(coats).toHaveLength(3)
  // Three asks the device how many joint matrices fit in one uniform buffer.
  const builder = THREE.NodeBuilder.prototype as THREE.NodeBuilder & { getUniformBufferLimit(): number }
  const limit = vi.spyOn(builder, 'getUniformBufferLimit').mockReturnValue(65536)
  try {
    expect(validateShaderMesh(coats[0])).toEqual([])
  } finally {
    limit.mockRestore()
    batch.dispose()
    palette.dispose()
  }
})

// A pleat or fin built as a separate patch would split from the chest when
// the neck bends. Every edge must belong to two oppositely wound faces.
function checkShell(g: THREE.BufferGeometry) {
  const n = g.attributes.position.count, index = g.index!.array
  const edges = new Set<number>()
  for (let i = 0; i < index.length; i++) {
    const a = index[i], b = index[i % 3 === 2 ? i - 2 : i + 1]
    if (a === b || a >= n || edges.has(a * n + b)) throw Error('Invalid edge')
    edges.add(a * n + b)
  }
  for (const edge of edges) {
    if (!edges.has((edge % n) * n + Math.floor(edge / n))) throw Error('Open swimming skin')
  }
  expect(n - edges.size / 2 + index.length / 3).toBe(2)
  // The bend check compares with the rest shape. It cannot see a fold
  // that already exists at rest, such as the crease above the eye.
  const brow = new THREE.Triangle(), normal = new THREE.Vector3()
  for (let i = 0; i < index.length; i += 3) {
    const { a, b, c } = brow
    a.fromBufferAttribute(g.attributes.position, index[i])
    if (a.x < 7 || a.x > 11.5 || a.y < .25) continue
    b.fromBufferAttribute(g.attributes.position, index[i + 1])
    c.fromBufferAttribute(g.attributes.position, index[i + 2])
    brow.getNormal(normal)
    if (normal.y * a.y + normal.z * a.z <= 0) throw Error('Inward face on the brow')
  }
}

class Sample extends FaunaBatch {
  shells: THREE.BufferGeometry[] = []
  override add(...args: Parameters<FaunaBatch['add']>) {
    if (args[3]) for (const g of args[2]) if (g) this.shells.push(g)
    super.add(...args)
  }
}

// The near side of a sharp bend can fold back on itself even with finite
// weights. Compare the bent face with its rest normal carried by the joint.
function checkBend(mesh: THREE.SkinnedMesh, shell: THREE.BufferGeometry) {
  const { position, skinIndex } = shell.attributes
  const index = shell.index!.array
  const place = skinPlacer(mesh, new THREE.Matrix4())
  const { bones, boneInverses } = mesh.skeleton
  const transforms = bones.map((bone, i) => new THREE.Matrix4().multiplyMatrices(bone.matrixWorld, boneInverses[i]))
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), normal = new THREE.Vector3()
  for (let f = 0; f < index.length; f += 3) {
    const i = index[f], j = index[f + 1], k = index[f + 2]
    a.fromBufferAttribute(position, i)
    if (a.x < 3.4 || a.x > 10.1 || Math.abs(a.z) > 3.2) continue
    b.fromBufferAttribute(position, j).sub(a)
    c.fromBufferAttribute(position, k).sub(a)
    normal.crossVectors(b, c).transformDirection(transforms[skinIndex.getX(i)])
    place(i, a)
    place(j, b).sub(a)
    place(k, c).sub(a)
    if (!(b.cross(c).dot(normal) > 0)) throw Error('Neck folded during the night rise')
  }
}

// A second patch of iris used to appear through the lower fold on a
// high glance. The whole cheek outside the lid rolls must clear the
// globe, including the space between the vertices of a coarse triangle.
function checkLids(mesh: THREE.SkinnedMesh, shell: THREE.BufferGeometry, iris: THREE.Object3D, closed?: boolean) {
  const place = skinPlacer(mesh, iris.matrixWorld.clone().invert())
  const position = shell.attributes.position, index = shell.index!.array
  const triangle = new THREE.Triangle(), nearest = new THREE.Vector3(), origin = new THREE.Vector3()
  let clearance = Infinity, aperture = Infinity
  for (let f = 0; f < index.length; f += 3) {
    const i = index[f], j = index[f + 1], k = index[f + 2]
    if (position.getZ(i) > 0 || Math.abs(position.getX(i) - socket.x) > socket.radius * 1.5) continue
    const a = position.getY(i) - socket.y
    const b = position.getY(j) - socket.y
    const c = position.getY(k) - socket.y
    const inside = Math.min(a,b,c) < socket.radius / 2 && Math.max(a,b,c) > -socket.radius / 2
    place(i, triangle.a)
    place(j, triangle.b)
    place(k, triangle.c)
    triangle.closestPointToPoint(origin, nearest)
    const gap = nearest.length() - socket.radius
    if (inside) aperture = Math.min(aperture, gap)
    else clearance = Math.min(clearance, gap)
  }
  expect(Number.isFinite(clearance)).toBe(true)
  expect(clearance).toBeGreaterThan(0)
  // Only an open lid lets the cornea through the continuous skin.
  if (closed !== undefined) {
    expect(Number.isFinite(aperture)).toBe(true)
    expect(aperture > 0).toBe(closed)
  }
}

it.each([false, true])('keeps the whale welded and the eye on its visitor through the night rise (mobile %s)', mobile => {
  const top = new THREE.Group(), batch = new Sample(), palette = seaSkin(mobile)
  const { root, pose, length } = buildTropicWhale({ mobile, batch, palette, random: randomStream(1089) })
  expect(length).toBe(tropicWhaleLength.value)
  top.add(root)
  const eye = root.getObjectByName('Eye')!, iris = eye.getObjectByName('Iris')!
  expect(eye.parent).toBe(root.getObjectByName('head'))
  expect(eye.position.z).toBeLessThan(0)
  expect(batch.shells).toHaveLength(3)
  batch.shells.forEach(checkShell)
  batch.build(top, palette.fur, palette.polished, false)
  const [near, middle, far] = batch.triangles
  expect(near).toBeLessThanOrEqual(30_000)
  expect(middle).toBeLessThan(near)
  expect(far).toBeLessThan(middle)
  const draws = top.children.filter((o): o is THREE.SkinnedMesh =>
    o instanceof THREE.SkinnedMesh && o.name !== 'Wildlife warm-up')
  for (const mesh of draws) {
    for (const a of Object.values(mesh.geometry.attributes)) expect(a.array.every(Number.isFinite)).toBe(true)
    for (let i = 0; i < mesh.geometry.attributes.position.count; i++) slotsOf(mesh, i, true)
  }
  const time = 1_800_000_000
  const visitor = new THREE.Vector3(12, 7, -9)
  for (const rise of [0, .25, .5, .75, 1]) {
    const frame = () => {
      pose(time + 3 * rise, visitor, rise)
      top.updateMatrixWorld(true)
      return draws[0].skeleton.bones.flatMap(b => b.matrixWorld.toArray())
    }
    const first = frame()
    expect(first.every(Number.isFinite)).toBe(true)
    pose(time - 1)
    expect(frame()).toEqual(first)
    expect(frame()).toEqual(first)
    batch.shells.forEach((shell, level) => {
      root.userData.level = level
      batch.sync()
      const visible = draws.filter(m => m.visible)
      expect(visible.length).toBe(level ? 1 : 2)
      checkBend(visible[0], shell)
    })
  }
  expect(new THREE.Vector3(1, 0, 0).transformDirection(eye.parent!.matrixWorld).y)
    .toBeGreaterThan(Math.sin(THREE.MathUtils.degToRad(50)))

  // The chest must spread when the vents open. Find the breath and the
  // blink in the actual stroke instead of prescribing their timing.
  const vent = root.getObjectByName('Blowhole')!, lids = root.getObjectByName('Lids')!
  let inhale = time, rest = time, blink = time, most = -Infinity, least = Infinity, shut = Infinity
  let awake = time, widest = -Infinity
  for (let i = 0; i < 240; i++) {
    const t = time + i / 8
    pose(t)
    if (vent.scale.y > most) { most = vent.scale.y; inhale = t }
    if (vent.scale.y < least) { least = vent.scale.y; rest = t }
    if (lids.scale.y < shut) { shut = lids.scale.y; blink = t }
    if (lids.scale.y > widest) { widest = lids.scale.y; awake = t }
  }
  root.userData.level = 0
  batch.sync()
  const throat = draws.find(m => m.visible && m.material === palette.fur)!
  const position = batch.shells[0].attributes.position
  const nearGroove = (z: number) => {
    const target = new THREE.Vector3(4, -2.5, z), point = new THREE.Vector3()
    let nearest = 0, best = Infinity
    for (let i = 0; i < position.count; i++) {
      const d = point.fromBufferAttribute(position, i).distanceToSquared(target)
      if (d < best) { best = d; nearest = i }
    }
    return nearest
  }
  const left = nearGroove(-1.2), right = nearGroove(1.2)
  const width = (t: number) => {
    pose(t, undefined, 1)
    top.updateMatrixWorld(true)
    const place = skinPlacer(throat, new THREE.Matrix4())
    return place(left, new THREE.Vector3()).distanceTo(place(right, new THREE.Vector3()))
  }
  expect(width(inhale)).toBeGreaterThan(width(rest))
  pose(blink, undefined, 1)
  top.updateMatrixWorld(true)
  pose(blink, eye.localToWorld(new THREE.Vector3(0, 0, 4)), 1)
  expect(lids.scale.y).toBeLessThan(1)
  top.updateMatrixWorld(true)
  for (const level of [0, 1]) {
    root.userData.level = level
    batch.sync()
    checkLids(draws.find(m => m.visible && m.material === palette.fur)!, batch.shells[level], iris, true)
  }
  for (const level of [0, 1]) {
    pose(awake)
    top.updateMatrixWorld(true)
    root.userData.level = level
    batch.sync()
    const coat = draws.find(m => m.visible && m.material === palette.fur)!
    checkLids(coat, batch.shells[level], iris, false)
    for (const height of [-3, 0, 3]) {
      for (const x of [-2, 0, 2]) {
        const visitor = eye.localToWorld(new THREE.Vector3(x, height, 4))
        pose(time + 1, visitor)
        top.updateMatrixWorld(true)
        checkLids(coat, batch.shells[level], iris)
      }
    }
  }
  // Moving the entire stand cannot steer an eye. Moving within it must.
  const glance = (x: number) => {
    pose(time, new THREE.Vector3(x, 0, -9))
    return iris.quaternion.clone()
  }
  const ahead = glance(15)
  top.rotation.y = Math.PI
  expect(glance(15).angleTo(ahead)).toBeLessThan(.00001)
  expect(glance(4).angleTo(ahead)).toBeGreaterThan(.01)
  batch.dispose()
  palette.dispose()
})
