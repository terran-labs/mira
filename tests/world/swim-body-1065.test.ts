import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { dolphinJoints, dolphinSkin } from '../../src/world/creatures/seaFauna/models/dolphin'
import { sandGrazerJoints, sandGrazerSkin, turtleJoints, turtleSkin } from '../../src/world/creatures/seaFauna/models'
import { poseGrazer } from '../../src/world/creatures/seaFauna/desert'
import { buildBeluga, buildNarwhal } from '../../src/world/creatures/iceFauna/models'
import { poseDolphin, poseTurtle } from '../../src/world/creatures/seaFauna/rigs'
import { newSwimPose, podPose } from '../../src/world/creatures/swim/pose'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

import type { Game } from '../../src/core/Game'
import { createTropicSeaFauna } from '../../src/world/creatures/seaFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { setBodySplash } from '../../src/world/water/splash'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { sharedTerrain } from './sharedTerrain'

const member = { scale:1, right:0, back:0, down:0, group:0, breathLag:0, sway:.13, swayRate:.4, beat:1.81, seed:9 }
const look = { carry:0, glance:0 }
const late = 1_800_000_000

it('the turtle turns the nearer eye to visitors on either side without bending the shell', () => {
  const root = new THREE.Group(), j = turtleJoints(root), pose = newSwimPose()
  pose.yaw = .73
  const shell = j.shell.quaternion.toArray()
  const origin = new THREE.Vector3(80, pose.y, -100)
  for (const [i, side] of [-1, 1].entries()) {
    const visitor = new THREE.Vector3(.5, .3, side * 3)
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), pose.yaw).add(origin)
    const draw = () => poseTurtle(root, j, pose, member, late, origin.x, origin.z, { visitor, glance: .5 })
    draw()
    const iris = j.eyes[i].iris
    const direction = iris.getWorldDirection(new THREE.Vector3())
    const target = visitor.clone().sub(iris.getWorldPosition(new THREE.Vector3())).normalize()
    expect(direction.dot(target)).toBeGreaterThan(.97)
    expect(j.spine[0].rotation.y * side).toBeLessThan(0)
    expect(j.shell.quaternion.toArray()).toEqual(shell)
    draw()
    expect(iris.getWorldDirection(new THREE.Vector3())).toEqual(direction)
  }
})

it('the visiting spinner tracks a guest on either side without changing the stroke', () => {
  const root = new THREE.Group(), j = dolphinJoints(root)
  const pose = newSwimPose()
  pose.yaw = 1
  const lookAt = (visitor?: THREE.Vector3) =>
    poseDolphin(root, j, pose, member, late, 80, -100, { carry: 0, glance: .3, visitor })
  lookAt()
  const tail = j.spine.at(-1)!.getWorldPosition(new THREE.Vector3())
  for (const { frame, iris } of j.eyes) {
    const guest = frame.localToWorld(new THREE.Vector3(-.5, .2, 3))
    lookAt(guest)
    const direction = iris.getWorldDirection(new THREE.Vector3())
    const target = guest.clone().sub(iris.getWorldPosition(new THREE.Vector3())).normalize()
    expect(direction.dot(target)).toBeGreaterThan(.99)
    expect(j.spine.at(-1)!.getWorldPosition(new THREE.Vector3())).toEqual(tail)
    const held = iris.quaternion.toArray()
    lookAt()
    lookAt(guest)
    expect(iris.quaternion.toArray()).toEqual(held)
  }
})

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

it.each(['spinner','turtle','grazer','beluga','narwhal'])('keeps the %s finite and still while paused at each distance', animal => {
  for (const mobile of [false,true]) checkPose(animal,mobile)
})

function checkPose(animal: string, mobile: boolean) {
  const top = new THREE.Group(), batch = new FaunaBatch()
  let root = new THREE.Group()
  const palette = materials(mobile)
  const coat = { batch, palette, mobile, random:randomStream(1) }
  const pose = newSwimPose()
  let move: (t: number, glance: number) => void
  if (animal === 'spinner') {
    const j = dolphinJoints(root)
    dolphinSkin(coat,j)
    move = (t,glance) => poseDolphin(root,j,pose,member,t,0,0,{ carry:.5, glance, face:1 })
  } else if (animal === 'turtle') {
    const j = turtleJoints(root)
    turtleSkin(coat,j)
    move = (t,glance) => poseTurtle(root,j,pose,member,t,0,0,{ glance })
  } else if (animal === 'grazer') {
    const j = sandGrazerJoints(root,.55)
    sandGrazerSkin(coat,j)
    move = t => poseGrazer(root,j,pose,member,t,0,0,true)
  } else {
    const build = animal === 'narwhal' ? buildNarwhal : buildBeluga
    const whale = build(coat)
    root = whale.root
    move = (t,glance) => whale.model.pose({
      headYaw:glance,headPitch:glance,headRoll:pose.roll,blink:pose.breath,
      strokePhase:t*2,stroke:1-pose.rest,bend:pose.roll,arch:pose.upright,
      flipperL:pose.breath,flipperR:1-pose.breath,melon:pose.roll,purse:pose.rest,blowhole:pose.breath,
    },t)
  }
  top.add(root)
  batch.build(top,palette.fur,palette.polished,!mobile)
  const draws = top.children.filter((o): o is THREE.SkinnedMesh =>
    o instanceof THREE.SkinnedMesh && o.name !== 'Wildlife warm-up')
  expect(draws.length).toBeGreaterThan(0)
  const p = new THREE.Vector3(), identity = new THREE.Matrix4()
  pose.speed = 4
  for (let i = 0; i < 32; i++) {
    const t = late + i/16, angle = i * Math.PI/8
    pose.roll = .7 * Math.cos(angle)
    pose.breath = Math.max(0,Math.sin(angle))
    pose.air = i < 16 ? 0 : Math.sin(angle/2)**2
    pose.spin = 6*angle
    pose.upright = i < 16 ? Math.sin(angle/2)**2 : 0
    pose.rest = Math.max(0,-Math.sin(angle))
    const glance = .3*Math.sin(angle)
    const draw = () => {
      move(t,glance)
      top.updateMatrixWorld(true)
      return draws[0].skeleton.bones.flatMap(b=>b.matrixWorld.toArray())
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
}

it('a leap splashes on exit and re-entry, never during a paused redraw', () => {
  const seed = 373048
  applyPlanet('archipelago',seed)
  snapSeaLevel()
  const game = { scene:new THREE.Scene(), camera:new THREE.PerspectiveCamera(), isPaused:false }
  const family = createTropicSeaFauna({ data:sharedTerrain(seed,currentTerrainSettings()), game:game as unknown as Game })
  try {
    const { dolphins, sea } = family.plan()
    const leap = dolphins.events.find(e => e.kind === 'leap')!
    const p = newSwimPose(), splashes: number[] = []
    let room = leap.start
    setDayClock(()=>room)
    setBodySplash(game,(at,v) => {
      if (Math.hypot(at.x-p.x,at.z-p.z) < .001) splashes.push(Math.sign(v.y))
    })
    for (let frame=0; frame<=Math.ceil(leap.duration*30); frame++) {
      room = leap.start + frame/30
      podPose(dolphins,sea,leap.member,room,p)
      game.camera.position.set(p.x,p.y,p.z+4)
      game.isPaused = false
      family.update(room)
      game.isPaused = true
      family.update(room)
    }
    expect(splashes).toEqual([1,-1])
  } finally {
    setBodySplash(game,null)
    setDayClock(()=>Date.now()/1000)
    family.dispose()
    applyPlanet('volcanic',1)
    snapSeaLevel()
  }
})
