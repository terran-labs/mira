import * as T from 'three/webgpu'
import { omegaAssetNode } from './omegaGlb'

const groups = ['body', 'rear', 'cabin', 'tub', 'dash', 'steering'] as const
type Sculpt = Record<typeof groups[number], T.Group>

const materials = new Map<string, T.MeshStandardMaterial>()

/** Prepare a plain source geometry for the stock mount and its static draw packing. */
function bakeGeometry(source: T.Mesh) {
  const geometry = new T.BufferGeometry()
  for (const name of ['position', 'normal', 'uv']) {
    const attr = source.geometry.getAttribute(name)
    if (!attr && name === 'uv') continue
    if (!attr) throw new Error(`Omega mesh ${source.name} has no ${name}`)
    // Read normalized quantized attributes before applying the glTF node's decode transform.
    const values = new Float32Array(attr.count * attr.itemSize)
    for (let i = 0; i < attr.count; i++) {
      for (let component = 0; component < attr.itemSize; component++) {
        values[i * attr.itemSize + component] = attr.getComponent(i, component)
      }
    }
    geometry.setAttribute(name, new T.BufferAttribute(values, attr.itemSize))
  }
  const index = source.geometry.getIndex()
  if (source.matrixWorld.determinant() < 0) {
    const indices = Array.from({ length: index?.count ?? geometry.attributes.position.count },
      (_, i) => index ? index.getX(i) : i)
    for (let i = 0; i < indices.length; i += 3) {
      const b = indices[i + 1]
      indices[i + 1] = indices[i + 2]
      indices[i + 2] = b
    }
    geometry.setIndex(indices)
  } else {
    geometry.setIndex(index?.clone() ?? null)
  }
  return geometry.applyMatrix4(source.matrixWorld)
}

function sculptGroups(scene: T.Group): Sculpt {
  const sculpt = Object.fromEntries(groups.map(group => [group, new T.Group()])) as Sculpt
  scene.updateWorldMatrix(true, true)
  scene.traverse(node => {
    if (!(node instanceof T.Mesh)) return
    // gltfpack can put the quantized mesh below its preserved named node.
    let named: T.Object3D | null = node
    let key = omegaAssetNode(named.name)
    while (!key && named.parent) {
      named = named.parent
      key = omegaAssetNode(named.name)
    }
    if (!key) throw new Error(`Unrecognized Omega mesh ${node.name}`)
    let material = materials.get(key.role)
    if (!material) {
      material = new T.MeshStandardMaterial({ name: key.role })
      materials.set(key.role, material)
    }
    const mesh = new T.Mesh(bakeGeometry(node), material)
    mesh.name = named.name
    sculpt[key.group as keyof Sculpt].add(mesh)
  })
  for (const group of groups) {
    if (!sculpt[group].children.length) throw new Error(`Omega sculpt has no ${group} meshes`)
  }
  return sculpt
}

/** Decoding stays off the startup path. The stock mount owns copies of all mounted geometry. */
export async function loadOmegaAsset(url: string): Promise<Sculpt> {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/libs/meshopt_decoder.module.js'),
  ])
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url)
  try {
    return sculptGroups(scene)
  } finally {
    const resources = new Set<T.BufferGeometry | T.Material>()
    scene.traverse(node => {
      if (!(node instanceof T.Mesh)) return
      resources.add(node.geometry)
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) resources.add(material)
    })
    for (const resource of resources) resource.dispose()
  }
}
