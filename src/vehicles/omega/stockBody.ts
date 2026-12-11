import * as T from 'three/webgpu'
import { buildStockShell, STOCK_SHELL_MATERIALS } from './stockShell'
import { buildStockTrim } from './stockTrim'

/** Assemble the stock shell and trim in the same game frame used by the configuration deltas. */
export function buildStockBody(): T.Group {
  const shell = buildStockShell()
  const body = buildStockTrim()
  body.name = 'omega-body'
  // The mount path maps one authored material per mesh to the current showroom palette.
  // Keep the shell's normal field intact across material boundaries.
  for (const group of shell.groups) {
    const geometry = new T.BufferGeometry()
    for (const [name, attribute] of Object.entries(shell.attributes)) {
      geometry.setAttribute(name, attribute)
    }
    geometry.setIndex(new T.BufferAttribute(shell.index!.array.slice(group.start, group.start + group.count), 1))
    const material = new T.MeshStandardMaterial()
    material.name = STOCK_SHELL_MATERIALS[group.materialIndex!]
    body.add(new T.Mesh(geometry, material))
  }
  return body
}
