import * as T from 'three/webgpu'
import { breathe, runBreathing, type SliceStep } from '../../core/sliced'
import { bakeMeshoptGeometry, loadMeshoptGlb } from '../skins/meshoptGlb'
import { omegaAssetNode } from './omegaGlb'

const groups = ['body', 'rear', 'cabin', 'tub', 'dash', 'steering'] as const
type Sculpt = Record<typeof groups[number], T.Group>

const materials = new Map<string, T.MeshStandardMaterial>()
const sources = new Map<string, Promise<Sculpt>>()

/** Sorted by where each mesh belongs, with a pause after every mesh (#866). */
function* sculptGroups(scene: T.Group): Generator<SliceStep, Sculpt> {
  const sculpt = Object.fromEntries(groups.map(group => [group, new T.Group()])) as Sculpt
  scene.updateWorldMatrix(true, true)
  const meshes: T.Mesh[] = []
  scene.traverse(node => { if (node instanceof T.Mesh) meshes.push(node) })
  for (const node of meshes) {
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
    const mesh = new T.Mesh(bakeMeshoptGeometry(node), material)
    mesh.name = named.name
    sculpt[key.group as keyof Sculpt].add(mesh)
    yield
  }
  return sculpt
}

function loadSource(url: string): Promise<Sculpt> {
  let pending = sources.get(url)
  if (!pending) {
    pending = loadMeshoptGlb(url).then(({ scene }) => runBreathing(sculptGroups(scene))).catch(err => {
      sources.delete(url)
      throw err
    })
    sources.set(url, pending)
  }
  return pending
}

/** Keep decoded sources immutable. Each build owns the nodes it installs in the stock mount. */
export async function loadOmegaAsset(baseUrl: string, variantUrl: string): Promise<Sculpt> {
  const [base, variant] = await Promise.all([loadSource(baseUrl), loadSource(variantUrl)])
  await breathe()
  const sculpt = Object.fromEntries(groups.map(group => {
    const node = new T.Group()
    node.add(...[...base[group].children, ...variant[group].children].map(part => part.clone()))
    if (!node.children.length) throw new Error(`Omega sculpt has no ${group} meshes`)
    return [group, node]
  })) as Sculpt
  return sculpt
}
