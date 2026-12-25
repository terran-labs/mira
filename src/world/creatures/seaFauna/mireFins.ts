import * as THREE from 'three/webgpu'
import { attachWaterHalf, weighWaterHalf } from '../../water/sideOfSurface'
import { scenery, type Coat } from '../worldFauna/sculpt'
import { grip, restOf, type Hold, type Shares } from '../worldFauna/skin'

/** Rays across a single membrane, from buried edge to free edge, in body space. */
export type Ray = [x: number, y: number, tipX: number, tipY: number, edge: number]

function sheet(rays: Ray[], base: number, hold: Hold, far: boolean) {
  const positions: number[] = [], colours: number[] = [], weights: number[] = [], slots: number[] = [], index: number[] = []
  const shares: Shares = new Map()
  const p = new THREE.Vector3()
  for (const [x,y,tx,ty,tint] of rays) {
    const i = positions.length / 3
    if (i) index.push(i-2,i-1,i, i,i-1,i+1)
    for (const tip of [false,true]) {
      p.set(tip ? tx : x, tip ? ty : y, tip ? .00047*Math.sin(tx*239+ty*118) : 0)
      positions.push(p.x,p.y,p.z)
      const shade = new THREE.Color(tip ? tint : base)
      colours.push(shade.r,shade.g,shade.b)
      shares.clear()
      hold.weigh(p,1,shares)
      grip(shares,hold.bones,slots,weights)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  g.setAttribute('color',new THREE.Float32BufferAttribute(colours,3))
  g.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(positions.length/3*2),2))
  g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(slots,4))
  g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4))
  g.setIndex(index)
  g.computeVertexNormals()
  if (far) {
    // A few pixels across. Fold the same silhouette into the opaque body
    // draw, with a face on each side and no transparent pass in the distance.
    g.setIndex(index.concat(index.slice().reverse()))
  }
  return g
}

/** One pair of shapes per species. Both animals swim through the waterline.
 * A fin can straddle it even with its root above, so split it per fragment. */
export function mireFins(ctx: Coat) {
  const batch = ctx.batch!
  const material = weighWaterHalf(scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Mire fin', vertexColors: true, transparent: true, opacity: .73,
    depthWrite: false, side: THREE.DoubleSide, roughness: .4, forceSinglePass: true,
  }),ctx.mobile))
  const shapes = new Map<Ray[], THREE.BufferGeometry>()
  const attached: { mesh: THREE.SkinnedMesh; detach: () => void }[] = []
  function add(hold: Hold, rays: Ray[], base: number) {
    const { root, bones } = hold
    const rests = bones.map(b => restOf(b,root))
    let g = shapes.get(rays)
    if (!g) {
      g = sheet(rays,base,hold,false)
      shapes.set(rays,g)
    }
    const far = batch.worn ? undefined : sheet(rays.filter((_,i) => !(i%2) || i === rays.length-1),base,hold,true)
    batch.add(root,false,[undefined,undefined,far],{root,frame:new THREE.Matrix4(),bones,rests})
    const skeleton = new THREE.Skeleton(bones as THREE.Bone[],rests.map(m => m.clone().invert()))
    const mesh = new THREE.SkinnedMesh(g,material)
    mesh.name = root.name + ' fin'
    mesh.frustumCulled = false
    mesh.bind(skeleton,new THREE.Matrix4())
    root.add(mesh)
    const beyond = new THREE.SkinnedMesh(g,material)
    beyond.bind(skeleton,new THREE.Matrix4())
    const detach = attachWaterHalf(mesh,beyond,mesh.renderOrder,.25)
    attached.push({ mesh,detach })
    const count = g.index!.count/3
    batch.triangles[0] += count
    batch.triangles[1] += count
    return mesh
  }
  return {
    add,
    // Both kinds use four links. One sample warms the shared membrane shader.
    get sample() { return attached[0].mesh },
    dispose() {
      for (const { mesh,detach } of attached) {
        detach()
        mesh.removeFromParent()
        mesh.skeleton.dispose()
      }
      for (const g of shapes.values()) g.dispose()
      material.dispose()
    },
  }
}
export type MireFins = ReturnType<typeof mireFins>
