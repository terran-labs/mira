/**
 * For a surface that shows a picture of somewhere else (a portal, an arch): tell the frame the
 * motion of what is seen in it, where the surface's own motion would be wrong. Motion blur and
 * temporal anti-aliasing read it. Closing on a surface, its own motion grows without end, and the
 * blur smears the picture on it to nothing (#1075).
 *
 * It asks only for a motion at each pixel, wherever that comes from: a second view's own
 * (sceneView.ts, SceneViewSource.sceneViewDrawn) or one worked out from stored distances.
 */
import * as THREE from 'three/webgpu'
import { mrt } from 'three/tsl'

type N = any

/**
 * Have `material` write `over(own)` where the pass keeps motion. `own` is what it would have
 * written: the surface's motion. Both are as CurvedVelocity gives them: clip space x and y after
 * the divide, now less the frame before, or REJECT_HISTORY_VELOCITY in both for none to give.
 *
 * Decided as the material is built for a pass, from that pass's own targets (as keepVelocity.ts),
 * so a level that keeps no motion builds none of it.
 */
export function giveMotion(material: THREE.NodeMaterial, over: (own: N) => N): void {
  const setup = material.setup.bind(material)
  let made: { own: N; node: THREE.MRTNode } | null = null
  material.setup = (builder: THREE.NodeBuilder) => {
    const pass = (builder.renderer as unknown as { getMRT(): { outputNodes: Record<string, N> } | null }).getMRT()
    const own = pass?.outputNodes.velocity
    if (own && made?.own !== own) made = { own, node: mrt({ velocity: over(own) }) as unknown as THREE.MRTNode }
    material.mrtNode = own ? made!.node : null
    return setup(builder)
  }
}
