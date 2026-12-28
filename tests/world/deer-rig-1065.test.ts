import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { placeOf } from '../../src/world/creatures/chain'
import { newCreaturePose, settlePose, standPose } from '../../src/world/creatures/pose'
import { applyCreatureLegs, applyCreaturePose, solveLimb, trunkHeight } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { muleDeer } from '../../src/world/creatures/worldFauna/deer'
import { deerLip } from '../../src/world/creatures/worldFauna/deerSkeleton'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { SIERRA_DEER_FAMILY } from '../../src/world/creatures/worldFauna/species'

// A driver would see splits at the shoulders, skating feet, a buried muzzle or eyes that stay shut.
const family = ['doe', 'fawn', 'buck']

// A seam between two rigid bones can split even when the weights at both ends are legal.
function checkBends(mesh: THREE.SkinnedMesh) {
  const { skinWeight: weight, skinIndex: index, position } = mesh.geometry.attributes
  const shared = new Set<string>(), shoulder = new Set<string>()
  for (let i = 0; i < position.count; i++) {
    let total = 0
    for (let j = 0; j < 4; j++) {
      const bone = mesh.skeleton.bones[index.getComponent(i,j)]
      const w = weight.getComponent(i,j)
      if (!bone || !(w >= 0 && w <= 1)) throw Error(`Invalid influence on ${mesh.name} vertex ${i}`)
      if (w > 0 && w < 1) shared.add(bone.name)
      if (w > 0 && w < 1 && position.getY(i) > .79) shoulder.add(bone.name)
      total += w
    }
    if (Math.abs(total-1) > 1e-6) throw Error(`Weights sum to ${total} on ${mesh.name}`)
  }
  const triangles = mesh.geometry.index!.array
  for (let i = 0; i < triangles.length; i++) {
    const a = triangles[i], b = triangles[i%3 === 2 ? i-2 : i+1]
    // Compare by bone. Slots sort by weight independently at each vertex.
    for (let k = 0; k < 8; k++) {
      const left = k < 4 ? a : b, right = k < 4 ? b : a
      const bone = index.getComponent(left,k%4)
      const here = weight.getComponent(left,k%4)
      if (here <= .85) continue
      let there = 0
      for (let j = 0; j < 4; j++) {
        if (index.getComponent(right,j) === bone) there += weight.getComponent(right,j)
      }
      if (here-there > .85) throw Error(`Skin breaks across ${mesh.skeleton.bones[bone].name} on ${mesh.name}`)
    }
  }
  if (mesh.name.includes('near coat')) {
    for (const bone of mesh.skeleton.bones) {
      // The first ring of a leg alone cannot move the hide above its socket.
      if (/blade|upper arm|thigh/.test(bone.name)) expect(shoulder.has(bone.name), bone.name).toBe(true)
      if (/Pelvis|Loin|Chest|neck|Neck|Poll|blade|upper arm|thigh|forearm|gaskin|cannon/.test(bone.name)) {
        expect(shared.has(bone.name), bone.name).toBe(true)
      }
    }
  }
}

it.each(family.flatMap(kind => [false,true].map(mobile => ({kind,mobile}))))(
  '$kind stays connected over planted feet and drinks from elevated water, mobile $mobile', ({kind,mobile}) => {
    const palette = materials(mobile), batch = new FaunaBatch(), top = new THREE.Group()
    try {
      const spec = SIERRA_DEER_FAMILY.members[family.indexOf(kind)]
      const member = { spec, legs: [], seed: 7, x: 0, z: 0, hx: 1, hz: 0 }
      const root = joint(top,kind)
      root.scale.setScalar(spec.scale)
      let bank = false, slope = 0, downhill = 0
      const waterY = 11
      const ground = (x: number, z: number) => downhill ? waterY + (.55*spec.scale-x)*downhill
        : waterY + spec.scale * (bank && x > .43*spec.scale ? -.14 : .025) + slope*z
      const { rig, animate } = muleDeer({ mobile, batch, palette, random: randomStream(7) },root,kind,
        spec.species.legs,trunkHeight(member),ground)
      batch.build(top,palette.fur,palette.polished,false)
      const meshes = top.children.filter((o): o is THREE.SkinnedMesh =>
        o instanceof THREE.SkinnedMesh && o.name.startsWith(kind + ','))
      expect(meshes.length).toBeGreaterThan(0)
      meshes.forEach(checkBends)
      if (kind === 'fawn') {
        // Joined spot centres make pale streaks across the middle coat.
        const coat = meshes.find(m => m.name.includes('middle coat'))!.geometry
        const { position, color } = coat.attributes, faces = coat.index!.array
        const spots = new Set<number>()
        for (let i = 0; i < position.count; i++) {
          if (Math.abs(position.getX(i)) < .31 && position.getY(i) > .76 && position.getY(i) < 1.02
            && Math.abs(position.getZ(i)) > .07 && color.getY(i) > .65) spots.add(i)
        }
        for (const side of [-1, 1]) {
          const flank = [...spots].filter(i => side * position.getZ(i) > 0)
          expect(flank.some(i => position.getY(i) < .89), 'missing low flank spots').toBe(true)
          expect(flank.some(i => position.getY(i) > .93), 'missing back spots').toBe(true)
        }
        for (let i = 0; i < faces.length; i++) {
          if (spots.has(faces[i])) expect(spots.has(faces[i%3 === 2 ? i-2 : i+1]), 'joined spots').toBe(false)
        }
      }
      expect(meshes[0].skeleton.bones.length).toBeLessThanOrEqual(32)
      const at = newCreaturePose(4), point = new THREE.Vector3()
      const sample = (feed: number, stride: number, front?: number, drink = feed) => {
        const ahead = front === undefined ? undefined : { foot: front, by: spec.species.shore! }
        standPose(member,{...member,ahead},ground,at)
        if (stride) {
          const foot = at.feet[0]
          foot.stance = 0
          foot.swing = stride
          foot.y += spec.species.walk.lift * spec.scale * Math.sin(Math.PI * stride)
        }
        settlePose(member,ground,at)
        applyCreaturePose(rig,member,at)
        animate(2.7,{feed, drink, waterY, alert: 0, turn: 0, pace: +!!stride, stride, rest: 0})
        applyCreatureLegs(rig,member,at)
        top.updateMatrixWorld(true)
        for (const [i,{ foot }] of rig.legs.entries()) {
          const target = at.feet[i]
          if (target.stance) expect(foot.getWorldPosition(point).distanceTo(new THREE.Vector3(target.x,target.y,target.z))).toBeLessThan(1e-6)
        }
        for (const mesh of meshes) {
          const place = skinPlacer(mesh, new THREE.Matrix4())
          for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
            if (!Number.isFinite(place(i,point).lengthSq())) throw Error(`Invalid vertex on ${mesh.name}`)
          }
        }
        return root.getObjectByName('Poll')!.localToWorld(deerLip(kind))
      }
      // A grazing muzzle between the knees can reach grass but not a clean bite.
      const bite = sample(1,0,0,0)
      expect(bite.x - at.feet[0].x).toBeGreaterThan(spec.species.walk.stride * .25 * spec.scale)
      expect(Math.abs(bite.y - ground(bite.x,bite.z))).toBeLessThan(.03*spec.scale)
      const grazing = sample(1,0)
      // In a low bite, knees pulling the waist in opposite directions
      // drew a hanging point between the legs. Check the skin, including its hairs.
      if (kind === 'buck') {
        const mesh = meshes.find(m => m.name.includes('near coat'))!
        const placed = skinPlacer(mesh, root.matrixWorld.clone().invert())
        const pos = mesh.geometry.attributes.position
        const tri = mesh.geometry.index!.array
        const left = new THREE.Vector3(), right = new THREE.Vector3()
        let stretch = 0
        for (let i = 0; i < tri.length; i++) {
          const a = tri[i], b = tri[i%3 === 2 ? i-2 : i+1]
          if (Math.abs(pos.getX(a)) > .09 || pos.getY(a) < .54 || pos.getY(a) > .77) continue
          const rest = left.fromBufferAttribute(pos,a).distanceTo(right.fromBufferAttribute(pos,b))
          stretch = Math.max(stretch, placed(a,left).distanceTo(placed(b,right)) - rest)
        }
        expect(stretch, 'a split across the belly').toBeLessThan(.04)
      }
      expect(grazing.y).toBeGreaterThanOrEqual(ground(grazing.x,grazing.z))
      bank = true
      const sipping = sample(1,0)
      expect(ground(sipping.x,sipping.z)).toBeLessThan(waterY)
      expect(sipping.y).toBeGreaterThanOrEqual(waterY - .002)
      expect(sipping.y).toBeLessThan(waterY + .02*spec.scale)
      bank = false
      // The last step onto the bank can leave either forehoof ahead.
      // The lowered chest has to keep all four soles on the same prints.
      for (const grade of [.2,.34]) {
        downhill = grade
        for (const front of [0,1]) for (const feed of [0,.5,1]) sample(feed,0,front)
      }
      // On a steep descent the lip used to finish below the grass even
      // with every hoof on its mark. Sample the actual mouth after the solve.
      for (const degrees of [20,-25]) {
        downhill = Math.tan(degrees * Math.PI / 180)
        const lip = sample(1,0,undefined,0)
        const gap = lip.y - ground(lip.x,lip.z)
        expect(gap, degrees + ' degrees downhill').toBeGreaterThanOrEqual(0)
        expect(gap, degrees + ' degrees downhill').toBeLessThan(.03*spec.scale)
      }
      downhill = 0
      slope = .23
      for (const stride of [.1,.5,.85]) sample(0,stride)
      sample(0,0)
      // A planted hoof must not make its hock jump when a reach takes
      // over the same goal on a slope.
      for (const [i,leg] of rig.legs.entries()) {
        const limb = spec.species.legs[i], turn = new THREE.Quaternion()
        const wrist = new THREE.Vector3(), at = new THREE.Vector3()
        placeOf(leg.cannon,root,wrist)
        placeOf(leg.foot,root,at,turn)
        solveLimb(leg,root,limb,{ at, turn, pole:new THREE.Vector3(limb.fore ? -1 : 1,0,0) })
        placeOf(leg.cannon,root,point)
        expect(point.distanceTo(wrist)).toBeLessThan(.0005)
      }
      slope = 0
      expect(sample(1,0).distanceTo(grazing)).toBeLessThan(1e-7)
      // A lid covering only the pupil still lets a sliver of cornea show.
      // Sample both sides of the lash line on both eyes.
      const hit = new THREE.Vector3()
      const ray = new THREE.Ray(new THREE.Vector3(),new THREE.Vector3(0,0,-1))
      const corners = [new THREE.Vector3(),new THREE.Vector3(),new THREE.Vector3()]
      const visible = (time: number, side: number, y: number, x = 0) => {
        animate(time,{feed:0, alert:0, turn:0, pace:0, rest:0, stride:0})
        top.updateMatrixWorld(true)
        const eye = root.getObjectByName(side < 0 ? 'Left orbit' : 'Right orbit')!
        const local = eye.matrixWorld.clone().invert()
        ray.origin.set(x,y,side)
        ray.direction.set(0,0,-side)
        let surface = '', z = -Infinity
        for (const mesh of meshes) {
          if (!mesh.name.includes('near ')) continue
          const place = skinPlacer(mesh,local), indices = mesh.geometry.index!.array
          for (let i = 0; i < indices.length; i += 3) {
            for (let j = 0; j < 3; j++) place(indices[i+j],corners[j])
            if (ray.intersectTriangle(corners[0],corners[1],corners[2],false,hit) && hit.z*side > z) {
              surface = mesh.name.includes('eyes and nose') ? 'cornea'
                : mesh.skeleton.bones[mesh.geometry.attributes.skinIndex.getX(indices[i])].name
              z = hit.z*side
            }
          }
        }
        return surface
      }
      // At the centre of the eye the most forward vertex on each open
      // shell is the lash line. Follow those vertices for a minute, using
      // the actual mesh on this device rather than a nominal blink value.
      const awake = { feed:0, alert:0, turn:0, pace:0, rest:0, stride:0 }
      animate(0,awake)
      top.updateMatrixWorld(true)
      const margin = (name: string) => {
        const lid = root.getObjectByName(name)!
        const local = lid.matrixWorld.clone().invert()
        const edge = new THREE.Vector3()
        for (const mesh of meshes) {
          if (!mesh.name.includes('near coat')) continue
          const place = skinPlacer(mesh,local), index = mesh.geometry.attributes.skinIndex
          for (let i = 0; i < index.count; i++) {
            if (mesh.skeleton.bones[index.getX(i)].name !== name) continue
            place(i,point)
            if (point.z > edge.z) edge.copy(point)
          }
        }
        expect(edge.z).toBeGreaterThan(0)
        return () => edge.y * Math.cos(lid.rotation.x) - edge.z * Math.sin(lid.rotation.x)
      }
      const upper = margin('Right upper lid'), lower = margin('Right lower lid')
      const opening = () => Math.max(0, upper() - lower()) / .058
      expect(opening()).toBeGreaterThan(.8)
      // The first stop can be rest. They still watch on arrival, and
      // spend most of the stand's nine seconds with their eyes open.
      let watching = 0
      for (let frame = 0; frame < 9 * 30; frame++) {
        const since = 2 + frame / 30
        animate(frame / 30,{...awake,rest:1,since})
        const share = opening()
        if (!frame) expect(share).toBeGreaterThan(.8)
        if (share > .8) watching++
      }
      expect(watching).toBeGreaterThan(9 * 30 / 2)
      animate(0,{...awake,rest:1})
      expect(opening()).toBeGreaterThan(.45)
      expect(opening()).toBeLessThan(.55)
      const frames = 60 * 60
      let open = 0, peak = -1, least = Infinity
      for (let frame = 0; frame < frames; frame++) {
        animate(frame / 60, awake)
        const share = opening()
        if (share > .8) open++
        if (share < least) { least = share; peak = frame / 60 }
      }
      expect(open / frames).toBeGreaterThanOrEqual(.95)
      expect(least).toBe(0)
      for (const s of [-1,1]) {
        for (const y of [-.0232,0,.0232]) expect(visible(0,s,y)).toBe('cornea')
        expect(visible(peak,s,.014)).toMatch(/upper lid/)
        expect(visible(peak,s,0)).toMatch(/upper lid/)
        expect(visible(peak,s,-.018)).toMatch(/lower lid/)
        // The reflected speck sits off centre and rolls up with the eye.
        // A sealed lash line alone did not stop it poking through the lid.
        const eye = root.getObjectByName(s < 0 ? 'Left orbit' : 'Right orbit')!
        const glossy = meshes.find(m => m.name.includes('near eyes'))!
        const place = skinPlacer(glossy,eye.matrixWorld.clone().invert())
        const { color } = glossy.geometry.attributes
        const glint = new THREE.Vector3()
        for (let i = 0; i < color.count; i++) {
          if (color.getY(i) < .65) continue
          place(i,point)
          if (point.z*s > 0 && point.lengthSq() > glint.lengthSq()) glint.copy(point)
        }
        expect(glint.lengthSq()).toBeGreaterThan(0)
        expect(visible(peak,s,glint.y,glint.x)).toMatch(/upper lid/)
      }
      // Touchdown and liftoff for each foreleg, including the opposite
      // phases of the walk and trot. A blade leaning backwards causes a shelf.
      for (const gait of [spec.species.walk,spec.species.fast]) {
        for (const [i,leg] of rig.legs.entries()) {
          if (!spec.species.legs[i].fore) continue
          for (const part of [0,gait.duty]) {
            animate(2.7,{feed:0, alert:0, turn:0, pace:1, rest:0, gait, stride:gait.phases[i]+part})
            expect(leg.upper.parent!.rotation.z * (part ? -1 : 1)).toBeGreaterThan(0)
          }
        }
      }
    } finally {
      batch.dispose()
      palette.dispose()
    }
  })
