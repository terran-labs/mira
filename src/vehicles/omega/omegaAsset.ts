import * as T from 'three/webgpu'
import { loadMeshoptGlb, parseMeshoptGlb } from '../skins/meshoptGlb'
import { omegaAssetNode } from './omegaGlb'

const groups = ['body', 'rear', 'cabin', 'tub', 'dash', 'steering'] as const
export type OmegaSculpt = Record<typeof groups[number], T.Group>
type Sculpt = OmegaSculpt

const materials = new Map<string, T.MeshStandardMaterial>()
const sources = new Map<string, Promise<Sculpt>>()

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
  return sculpt
}

function loadSource(url: string): Promise<Sculpt> {
  let pending = sources.get(url)
  if (!pending) {
    pending = loadMeshoptGlb(url).then(({ scene }) => sculptGroups(scene)).catch(err => {
      sources.delete(url)
      throw err
    })
    sources.set(url, pending)
  }
  return pending
}

function compose(base: Sculpt, variant: Sculpt): Sculpt {
  return Object.fromEntries(groups.map(group => {
    const node = new T.Group()
    node.add(...[...base[group].children, ...variant[group].children].map(part => part.clone()))
    if (!node.children.length) throw new Error(`Omega sculpt has no ${group} meshes`)
    return [group, node]
  })) as Sculpt
}

/** Keep decoded sources immutable. Each build owns the nodes it installs in the stock mount. */
export async function loadOmegaAsset(baseUrl: string, variantUrl: string): Promise<Sculpt> {
  const [base, variant] = await Promise.all([loadSource(baseUrl), loadSource(variantUrl)])
  return compose(base, variant)
}

/** The same sculpt from file contents already in memory: for tools and tests that measure the shipped shape (#925). */
export async function parseOmegaAsset(base: Uint8Array, variant: Uint8Array): Promise<Sculpt> {
  const [a, b] = await Promise.all([parseMeshoptGlb(base), parseMeshoptGlb(variant)])
  return compose(sculptGroups(a.scene), sculptGroups(b.scene))
}
