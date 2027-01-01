import * as T from 'three/webgpu'
import { attribute, cameraPosition, cameraViewMatrix, cos, diffuseColor, materialColor, mix, normalize, positionWorld, sin, smoothstep, uv, vec2, vec3, vec4 } from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { flankDetail, proceduralSkinMap } from '../worldFauna/proceduralSkinMap'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { animalOutput } from '../../../fx/post/animalHistory'
import { showroomLights } from '../../../vehicles/skins/showroomLights'
import { surfaceOffsetNode } from '../../water/sideOfSurface'
import { InstanceSkin } from '../instanceSkin'
import { goldenTroutGeometrySteps, goldenTroutRig } from './model'
import { paintTrout, troutMap } from './pigment'
import type { troutAt } from './motion'

type Fish = NonNullable<ReturnType<typeof troutAt>>

// Five cupped petals and a loose pair of winged seeds. Use the same vertex
// layout, the white corner of the pigment and one unposed palette row.
function blossom() {
  const geom = new T.BufferGeometry()
  const pos: number[] = [], index: number[] = [], tint: number[] = []
  for (let i = 0; i < 7; i++) {
    const a = i * 2 * Math.PI / 5, seed = i >= 5
    const x = seed ? .12 * (i - 4) : 0, z = seed ? -.08 : 0
    for (const [u, y, v] of [[0, 0, 0], [.022, .003, .014], [.037, .01, 0], [.022, .003, -.014]]) {
      pos.push(x + Math.cos(a) * u - Math.sin(a) * v, y, z + Math.sin(a) * u + Math.cos(a) * v)
      tint.push(1, seed ? .55 : .88, seed ? .16 : .84)
    }
    const j = 4 * i
    index.push(j, j + 1, j + 2, j, j + 2, j + 3)
  }
  geom.setIndex(index)
  geom.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geom.setAttribute('color', new T.Float32BufferAttribute(tint, 3))
  geom.setAttribute('uv', new T.Float32BufferAttribute(Array(28).fill([.985, .82]).flat(), 2))
  geom.setAttribute('skinIndex', new T.Uint16BufferAttribute(new Uint16Array(112), 4))
  geom.setAttribute('skinWeight', new T.Float32BufferAttribute(Array(28).fill([1, 0, 0, 0]).flat(), 4))
  geom.computeVertexNormals()
  return geom
}

export function school(capacity: number) {
  const rig = goldenTroutRig(), skin = new InstanceSkin(rig.root, rig.bones, capacity + 1)
  const map = troutMap()
  const mat = new T.MeshStandardNodeMaterial({ map, vertexColors: true, metalness: .09 })
  mat.name = 'Golden trout'
  mat.userData.leanFog = 'underwater'
  const at = attribute('troutAt', 'vec4'), pose = attribute('troutPose', 'vec4')
  const posed = skin.nodes(pose.w)
  const c = cos(pose.x), s = sin(pose.x), cp = cos(pose.y), sp = sin(pose.y)
  const rotate = (v: T.Node<'vec3'>) => {
    const h = v.x.mul(cp).add(v.y.mul(sp))
    return vec3(h.mul(c).add(v.z.mul(s)), v.y.mul(cp).sub(v.x.mul(sp)), v.z.mul(c).sub(h.mul(s)))
  }
  mat.positionNode = at.xyz.add(rotate(posed.position).mul(at.w))
  const maps = proceduralSkinMap('trout', resolvedQualityProfile() === 'mobile')
  // Undo the four pixel gutter of the flank panel. The lower atlas panels
  // and the blossom's white corner never receive scales.
  const st = uv().mul(vec2(512, 256)).sub(4).div(vec2(504, 120))
  const base = normalize(rotate(posed.normal).toVarying('vTroutNormal'))
  const along = rotate(posed.along).toVarying('vTroutAlong')
  const scales = flankDetail(maps, st, smoothstep(.47, .5, uv().y).oneMinus(), base, along)
  mat.colorNode = materialColor.rgb.mul(scales.tint)
  const n = scales.normal
  mat.normalNode = normalize(cameraViewMatrix.mul(vec4(n, 0)).xyz)
  const level = pose.z.toVarying('vTroutLevel')
  const depth = surfaceOffsetNode(positionWorld, level).y
  mat.roughnessNode = mix(.35, .17, smoothstep(-.08, .025, depth))
  // Broad sky reflection off the scales and a much narrower sun glint.
  // As on the whale's eye, add reflected radiance before fog. Both terms
  // come from live scene lights, so unlit water gives no light back.
  const towardEye = normalize(cameraPosition.sub(positionWorld))
  const mirror = n.mul(n.dot(towardEye).mul(2)).sub(towardEye)
  const sky = showroomLights.skyRimColor.mul(smoothstep(-.53, .72, mirror.y).mul(.78))
  const sun = showroomLights.sunColor.mul(mirror.dot(showroomLights.sunDir).clamp().pow(16).mul(.32))
  const film = diffuseColor.rgb.mul(vec3(1, 1.19, .95)).add(.045)
  mat.emissiveNode = sky.add(sun).mul(film).mul(smoothstep(-.38, -.015, depth))
  mat.outputNode = animalOutput

  function batch(source: T.BufferGeometry, label: string) {
    const geom = new T.InstancedBufferGeometry()
    geom.setIndex(source.index)
    for (const key of Object.keys(source.attributes)) geom.setAttribute(key, source.getAttribute(key))
    const at = new T.InstancedBufferAttribute(new Float32Array(4 * capacity), 4)
    const pose = new T.InstancedBufferAttribute(new Float32Array(4 * capacity), 4)
    geom.setAttribute('troutAt', at)
    geom.setAttribute('troutPose', pose)
    const mesh = new T.Mesh(geom, mat)
    mesh.userData.articulatedFauna = label !== 'blossom'
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.name = 'Golden trout ' + label
    geom.instanceCount = 1
    let count = 0
    return {
      mesh,
      write(x: number, y: number, z: number, scale: number, yaw: number, pitch: number, level: number, row: number) {
        at.setXYZW(count, x, y, z, scale)
        pose.setXYZW(count++, yaw, pitch, level, row)
      },
      flush() {
        mesh.visible = count > 0
        if (count) {
          geom.instanceCount = count
          at.needsUpdate = pose.needsUpdate = true
        }
        count = 0
      },
    }
  }
  // The floating petals already use every attribute and the same material as a trout.
  // Let them warm the pipeline while the three levels of fish are still being made.
  const petals = batch(blossom(), 'blossom')
  const batches: ReturnType<typeof batch>[] = []
  function* build() {
    yield* paintTrout(map)
    for (const level of [0, 1, 2] as const) {
      const geo = yield* goldenTroutGeometrySteps(rig, level)
      batches.push(batch(geo, ['near', 'middle', 'far'][level]))
      yield
    }
  }
  function* meshes() { for (const b of batches) yield b.mesh; yield petals.mesh }
  let count = 0
  return {
    build, meshes,
    swim(p: Fish, x: number, z: number, d: number) {
      rig.pose(p.beat, p.breath, p.fold, p.bend, p.roll)
      skin.write(count)
      batches[d < 4 ? 0 : d < 16 ? 1 : 2].write(x, p.y, z, p.length / .44, p.yaw, p.pitch, p.level, count++)
    },
    drift(x: number, y: number, z: number, angle: number) {
      petals.write(x, y + .009, z, 1, angle, 0, y, capacity)
    },
    flush() {
      if (count) skin.upload()
      for (const b of batches) b.flush()
      petals.flush()
      count = 0
    },
    dispose() {
      for (const mesh of meshes()) {
        mesh.removeFromParent()
        mesh.geometry.dispose()
      }
      skin.dispose()
      mat.dispose()
      maps.dispose()
      deferTextureDispose(map)
    },
  }
}
