import * as T from 'three/webgpu'
import { buildStockShell, STOCK_SHELL_MATERIALS, stockSpec } from './stockShell'
import { buildStockTrim } from './stockTrim'

export function buildShellPanels(spec = stockSpec): T.Mesh[] {
  const shell = buildStockShell(spec)
  // The mount path maps one authored material per mesh to the current showroom palette.
  // Keep the shell's normal field intact across material boundaries.
  return shell.groups.map(group => {
    const geometry = new T.BufferGeometry()
    for (const [name, attribute] of Object.entries(shell.attributes)) {
      geometry.setAttribute(name, attribute)
    }
    geometry.setIndex(new T.BufferAttribute(shell.index!.array.slice(group.start, group.start + group.count), 1))
    const material = new T.MeshStandardMaterial()
    material.name = STOCK_SHELL_MATERIALS[group.materialIndex!]
    return new T.Mesh(geometry, material)
  })
}

/** Assemble the configuration shell and trim in game coordinates. */
export function buildStockBody(spec = stockSpec, panels = buildShellPanels(spec)): T.Group {
  const body = buildStockTrim(spec)
  body.name = 'omega-body'
  body.add(...panels)
  return body
}

/** Keep roof sockets, fixed quarter glass and suspension links with the sculpted shell. */
export function buildHybridBody(spec: typeof stockSpec, body: T.Group): T.Group {
  const trim = buildStockTrim(spec, true)
  trim.add(...body.children.slice())
  trim.name = 'omega-body'
  return trim
}
