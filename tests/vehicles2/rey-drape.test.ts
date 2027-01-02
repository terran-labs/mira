import { expect, it, onTestFinished } from 'vitest'
import * as T from 'three/webgpu'
import { ReyDrape } from '../../src/vehicles/rey/drape'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'

const idle: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0,
  grounded: true, steer: 0, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

function fixture(level: 0 | 1) {
  const rig = new ReyRig()
  const drape = new ReyDrape(rig, level)
  rig.object.add(drape.object)
  onTestFinished(() => { drape.dispose(); rig.dispose() })
  const geometry = drape.object.geometry
  return { rig, drape, geometry, positions: geometry.getAttribute('position') }
}

it.each([[0, 1200], [1, 300]] as const)(
  'keeps both continuous surfaces in one mesh within the level %i triangle budget', (level, max) => {
    const { drape, geometry, positions } = fixture(level)
    const index = geometry.getIndex()!
    expect(index.count / 3).toBeLessThanOrEqual(max)
    expect(geometry.groups).toHaveLength(0)
    expect(drape.object.material.vertexColors).toBe(true)
    expect(drape.object.children).toHaveLength(0)

    const parents = Array.from({ length: positions.count }, (_, i) => i)
    const root = (i: number) => {
      while (i !== parents[i]) i = parents[i]
      return i
    }
    const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3()
    for (let i = 0; i < index.count; i += 3) {
      const x = index.getX(i), y = index.getX(i + 1), z = index.getX(i + 2)
      parents[root(y)] = root(x)
      parents[root(z)] = root(x)
      a.fromBufferAttribute(positions, x)
      b.fromBufferAttribute(positions, y).sub(a)
      c.fromBufferAttribute(positions, z).sub(a)
      expect(b.cross(c).lengthSq()).toBeGreaterThan(0)
    }
    expect(new Set(parents.map((_, i) => root(i))).size).toBe(2)
  },
)

it('holds the collar seam and moves the free cloth through walking, towing, and gliding', () => {
  const { rig, drape, geometry, positions } = fixture(0)
  const relative = (i: number) => rig.torso.worldToLocal(drape.object.localToWorld(
    new T.Vector3().fromBufferAttribute(positions, i),
  ))
  const pin = relative(0)
  // Triangle order starts at the seam and ends with the tail's root cap.
  const index = geometry.getIndex()!
  const hem = index.getX(index.count - 3) - 1
  const rest = relative(hem)
  for (const pose of [
    { ...idle, speed: 8, forwardSpeed: -7, lateralSpeed: 3 },
    { ...idle, speed: 23, forwardSpeed: 22, lateralSpeed: -4, boardBlend: 1, steer: -1, bankRad: -0.45, towed: true, crouch: 0.8 },
    { ...idle, speed: 30, forwardSpeed: 27, verticalSpeed: -12, glideBlend: 1, grounded: false },
  ]) {
    for (let i = 0; i < 24; i++) {
      rig.update(pose)
      drape.update(pose)
    }
    expect(relative(0).distanceTo(pin)).toBeLessThan(1e-6)
    expect(positions.array.every(Number.isFinite)).toBe(true)
    const vertex = new T.Vector3()
    for (let i = 0; i < positions.count; i++) {
      expect(geometry.boundingSphere!.containsPoint(vertex.fromBufferAttribute(positions, i))).toBe(true)
    }
  }
  const extended = relative(hem)
  expect(extended.z).toBeGreaterThan(rest.z)
  expect(extended.y).toBeGreaterThan(rest.y)
})

it.each([0, 1] as const)('wraps both sides of the yoke and leaves the chest light open at LOD %i', level => {
  const { rig, drape, positions } = fixture(level)
  const position = new T.Vector3()
  for (const pose of [
    idle,
    { ...idle, reset: true, speed: 24, forwardSpeed: 21, lateralSpeed: -6, boardBlend: 1, towed: true, crouch: .8 },
  ]) {
    rig.update(pose)
    drape.update(pose)
    const sides = new Set<number>()
    for (let i = 0; i < positions.count; i++) {
      position.fromBufferAttribute(positions, i)
      rig.torso.worldToLocal(drape.object.localToWorld(position))
      if (position.z >= -.075 || position.y < .30 || position.y > .455) continue
      expect(Math.abs(position.x)).toBeGreaterThan(.06)
      if (position.y > .39 && Math.abs(position.x) > .13) sides.add(Math.sign(position.x))
    }
    expect(sides).toEqual(new Set([-1, 1]))
  }
})

it('keeps the moving hem and tail continuous through both live detail switches', () => {
  const rig = new ReyRig()
  onTestFinished(() => rig.dispose())
  const drapes = rig.object.children.filter((object): object is T.Mesh =>
    object instanceof T.Mesh && object.name === 'rey-drape')
  expect(drapes).toHaveLength(2)

  const sample = (level: 0 | 1) => {
    const geometry = drapes[level].geometry
    const positions = geometry.getAttribute('position')
    const index = geometry.getIndex()!
    const tailStart = index.getX(index.count - 3)
    // Both meshes sample the same center of the binding and the same tip.
    const halfWidth = level === 0 ? 13 : 6
    return [tailStart - 1 - halfWidth, positions.count - 1].map(i =>
      new T.Vector3().fromBufferAttribute(positions, i))
  }
  const switchTo = (from: 0 | 1, to: 0 | 1) => {
    const before = sample(from)
    rig.setDetail(to)
    expect(drapes.filter(mesh => mesh.visible)).toEqual([drapes[to]])
    for (const [i, point] of sample(to).entries()) {
      expect(point.distanceTo(before[i])).toBeLessThan(1e-6)
    }
  }

  const rest = sample(0)
  const tow = { ...idle, speed: 23, forwardSpeed: 19, lateralSpeed: -8, boardBlend: 1,
    steer: -.8, bankRad: -.4, towed: true, crouch: .8 }
  for (let i = 0; i < 6; i++) rig.update(tow)
  const moving = sample(0)
  expect(moving[0].distanceTo(rest[0])).toBeGreaterThan(.01)
  switchTo(0, 1)
  for (let i = 0; i < 8; i++) rig.update({ ...tow, lateralSpeed: 6, steer: .7, towed: false })
  expect(sample(0)).toEqual(moving)
  expect(sample(1)[0].distanceTo(moving[0])).toBeGreaterThan(.01)
  switchTo(1, 0)
})

it('lets the cape fall below the shoulder seam after a running turn and stop (#1985)', () => {
  const { rig, drape } = fixture(0)
  const hem = new T.Vector3(), shoulder = new T.Vector3()
  for (let frame = 0; frame < 120; frame++) {
    const speed = frame < 60 ? 8 : .4
    const steer = frame >= 45 && frame < 70 ? 1 : 0
    rig.object.rotation.y += steer * .08
    rig.object.translateZ(-speed * idle.dt)
    rig.object.updateMatrixWorld(true)
    const pose = { ...idle, speed, forwardSpeed: speed, steer, reset: frame === 0 }
    rig.update(pose)
    drape.update(pose)
    if (frame >= 105) {
      rig.object.localToWorld(drape.hemCenter(hem))
      rig.torso.getWorldPosition(shoulder)
      expect(hem.y).toBeLessThan(shoulder.y + rig.leftArm.shoulder.position.y)
    }
  }
})

it('applies the cloth and skin palettes independently', () => {
  const { drape, geometry } = fixture(1)
  const color = geometry.getAttribute('color')
  const cloth = new T.Color().fromBufferAttribute(color, 0)
  const tip = color.count - 1
  drape.setColors('#eee0c8', '#3666cc')
  expect(new T.Color().fromBufferAttribute(color, 0)).toEqual(cloth)
  expect(new T.Color().fromBufferAttribute(color, tip).b).toBeGreaterThan(color.getX(tip))
  drape.setColors('#222233', '#3666cc')
  expect(color.getX(0)).toBeLessThan(cloth.r)
})
