import { expect, it } from 'vitest'
import { float, vec3 } from 'three/tsl'
import { Mesh, NodeMaterial, QuadMesh, type NodeBuilder } from 'three/webgpu'
import { sceneGIContext } from '../../src/fx/post/sceneGIContext'

it('keeps filtered scene lighting out of the fullscreen pass that produces it', () => {
  type LightingInput = Pick<NodeBuilder, 'object' | 'material'>
  const lighting = sceneGIContext(float(1), vec3(1)).value as Record<'getAO' | 'getGI', (input: null, builder: LightingInput) => unknown>
  const material = new NodeMaterial()
  for (const sample of [lighting.getAO, lighting.getGI]) {
    expect(sample(null, { object: new QuadMesh(material), material })).toBeNull()
    expect(sample(null, { object: new Mesh(), material })).toBeTruthy()
  }
})
