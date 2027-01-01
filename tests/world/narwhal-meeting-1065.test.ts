import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { wrapCoord, wrapDistance } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { iceWorldOf } from '../../src/world/creatures/iceFauna'
import { buildNarwhal } from '../../src/world/creatures/iceFauna/models'
import { narwhalAt, nextNarwhalMeeting, planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { newBody, newWhalePose } from '../../src/world/creatures/iceFauna/pose'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { sharedTerrain } from './sharedTerrain'

it('finds the next greeting inside the map with a tusk above the sea across the Glacial seam', () => {
  const seed = 698755, now = 1_800_000_000
  const batch = new FaunaBatch(), palette = materials(false)
  try {
    applyPlanet('ice',seed)
    snapSeaLevel()
    const data = sharedTerrain(seed,currentTerrainSettings(),{sealed:true})
    // Include the great leads and floe basins that the player actually sees.
    const keeper = new LeadKeeper()
    keeper.sync(data,1,true)
    const plan = keeper.plan
    const world = iceWorldOf(data,new HeightSampler(data),plan.sea,undefined,plan)
    const pod = planNarwhals(world,plan,data.cell)!
    const meet = nextNarwhalMeeting(pod,data.size,now)!
    expect(meet.t).toBeGreaterThanOrEqual(now)
    expect(meet.t).toBeLessThan(now + pod.period)
    expect(meet.x).toBe(wrapCoord(meet.x,data.size))
    expect(meet.z).toBe(wrapCoord(meet.z,data.size))

    const body = newBody(), pose = newWhalePose()
    const cruising = pod.members.map((_, m) => {
      const t = pod.out / 2 - pod.offset
      narwhalAt(pod,m,plan,world,data.cell,t,body,pose)
      const angle = [pose.headPitch, pose.headYaw]
      narwhalAt(pod,m,plan,world,data.cell,meet.t,body,pose)
      if (m < 2) expect(Math.hypot(pose.headPitch, pose.headYaw)).toBe(0)
      narwhalAt(pod,m,plan,world,data.cell,t,body,pose)
      expect([pose.headPitch, pose.headYaw]).toEqual(angle)
      return angle.join(',')
    })
    expect(new Set(cruising).size).toBe(pod.members.length)
    narwhalAt(pod,0,plan,world,data.cell,meet.t,body,pose)
    expect(body.act).toBe('tusk')
    expect(wrapDistance(meet.x,meet.z,body.x,body.z,data.size)).toBeLessThan(4 * pod.members[0].scale)
    const {root,model} = buildNarwhal({mobile:false,batch,palette,random:randomStream(1)},pod.members[0].scale)
    const top = new THREE.Group()
    top.add(root)
    batch.build(top,palette.fur,palette.polished,false)
    root.position.set(body.x,body.y,body.z)
    root.rotation.set(body.roll,body.yaw,body.pitch,'YZX')
    model.pose(pose,meet.t)
    top.updateMatrixWorld(true)
    const coat = top.children.find((m): m is THREE.SkinnedMesh =>
      m instanceof THREE.SkinnedMesh && m.name.endsWith('near coat'))!
    // The most forward vertex belongs to the tip of the ivory shaft.
    const p = coat.geometry.attributes.position
    let tip = 0
    for (let i=1;i<p.count;i++) if (p.getX(i)>p.getX(tip)) tip = i
    const at = skinPlacer(coat,new THREE.Matrix4())(tip,new THREE.Vector3())
    expect(at.y).toBeGreaterThan(plan.sea)
  } finally {
    batch.dispose()
    palette.dispose()
    applyPlanet('volcanic',1)
    snapSeaLevel()
  }
})
