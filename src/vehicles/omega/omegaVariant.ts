import { Group, type Object3D } from 'three/webgpu'
import { omegaBehemothWheel } from './behemothWheel'
import { omegaVariantSpec } from './omegaVariantSpec'
import { buildHybridBody, buildShellPanels, buildStockBody } from './stockBody'
import { buildOmegaDistant } from './stockMovingParts'

type Variant = 1 | 2 | 3
const sources = new Map<Variant, Group>()

// A second source needs its own scene nodes. Three's clone shares their immutable mesh buffers.
const sourceNode = <T extends Object3D>(node: T): T => node.parent ? node.clone() : node

export function omegaHybridVariant(build: Variant, body: Group): Group {
  const spec = omegaVariantSpec(build)
  const scene = new Group()
  scene.add(buildHybridBody(spec, body), ...buildOmegaDistant(spec))
  if (build === 1) scene.add(sourceNode(omegaBehemothWheel()))
  return scene
}

function chassis(spec: ReturnType<typeof omegaVariantSpec>) {
  return { panels: buildShellPanels(spec), distant: buildOmegaDistant(spec) }
}
let raisedChassis: ReturnType<typeof chassis> | undefined

/** Immutable authored shape for this configuration. Each mounted truck owns its moving parts and paint. */
export function omegaVariant(build: Variant): Group {
  const existing = sources.get(build)
  if (existing) return existing
  const spec = omegaVariantSpec(build)
  const scene = new Group()
  // Tracks and Behemoth use the same raised shell and both authored distance models.
  const shape = build === 3 ? chassis(spec) : (raisedChassis ??= chassis(spec))
  scene.add(buildStockBody(spec, shape.panels.map(sourceNode)), ...shape.distant.map(sourceNode))
  if (build === 1) scene.add(sourceNode(omegaBehemothWheel()))
  sources.set(build, scene)
  return scene
}
