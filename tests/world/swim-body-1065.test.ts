import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { dolphinJoints, dolphinSkin } from '../../src/world/creatures/seaFauna/models/dolphin'
import { poseDolphin } from '../../src/world/creatures/seaFauna/rigs'
import { newSwimPose } from '../../src/world/creatures/swim/pose'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

const member = { scale:1, right:0, back:0, down:0, group:0, breathLag:0, sway:.13, swayRate:.4, beat:1.81, seed:9 }
const look = { carry:0, glance:0 }
const late = 1_800_000_000

it('a small speed change never flips a stroke late in the room clock', () => {
  const root = new THREE.Group(), j = dolphinJoints(root)
  const pose = newSwimPose()
  function tail(t: number, speed: number) {
    pose.speed = speed
    poseDolphin(root,j,pose,member,t,0,0,look)
    return j.spine.at(-1)!.getWorldPosition(new THREE.Vector3())
  }
  const before = tail(late, 3)
  const after = tail(late, 3.00001)
  expect(before.distanceTo(after)).toBeLessThan(.001)
  const elsewhere = tail(late+.25/member.beat, 3)
  expect(elsewhere.equals(before)).toBe(false)
  // Seeking back, replaying a paused frame, and joining late agree.
  expect(tail(late, 3)).toEqual(before)
  expect(tail(late, 3)).toEqual(before)
})

it.each([true,false])('holds every vertex through turns, spy-hops and leaps (mobile %s)', mobile => {
  const top = new THREE.Group(), root = new THREE.Group(), batch = new FaunaBatch()
  const j = dolphinJoints(root), palette = materials(mobile)
  top.add(root)
  dolphinSkin({ batch, palette, mobile, random:randomStream(1) },j)
  batch.build(top,palette.fur,palette.polished,!mobile)
  const draws = top.children.filter((o): o is THREE.SkinnedMesh =>
    o instanceof THREE.SkinnedMesh && o.name !== 'Wildlife warm-up')
  expect(draws.length).toBeGreaterThan(0)
  const p = new THREE.Vector3(), identity = new THREE.Matrix4()
  const pose = newSwimPose()
  pose.speed = 4
  for (let i = 0; i < 32; i++) {
    const t = late + i/16, angle = i * Math.PI/8
    pose.roll = .7 * Math.cos(angle)
    pose.breath = Math.max(0,Math.sin(angle))
    pose.air = i < 16 ? 0 : Math.sin(angle/2)**2
    pose.spin = 6*angle
    pose.upright = i < 16 ? Math.sin(angle/2)**2 : 0
    const glance = .3*Math.sin(angle)
    const draw = () => {
      poseDolphin(root,j,pose,member,t,0,0,{ carry:.5, glance, face:1 })
      top.updateMatrixWorld(true)
      return j.spine.concat(j.left.arm,j.left.tip,j.right.arm,j.right.tip).flatMap(b=>b.matrixWorld.toArray())
    }
    const first = draw()
    expect(draw()).toEqual(first)
    for (const mesh of draws) {
      const place = skinPlacer(mesh,identity)
      for (let v=0; v<mesh.geometry.attributes.position.count; v++) {
        place(v,p)
        if (!Number.isFinite(p.x+p.y+p.z)) throw Error('Non-finite skin position')
      }
    }
  }
  batch.dispose()
  palette.dispose()
})
