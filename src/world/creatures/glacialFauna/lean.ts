/** The old short coat still worn by the polar bears. */
import type * as THREE from 'three/webgpu'
import { Sculpt, type Coat } from '../worldFauna/sculpt'

type Loft = Sculpt['loft']

export class Lean extends Sculpt {
  constructor(ctx: Coat, parent: THREE.Group, name: string, private readonly polished = false) {
    super(ctx, parent, name, polished)
  }

  override loft(points: Parameters<Loft>[0], paint: Parameters<Loft>[1], options: Parameters<Loft>[2] = {}) {
    const { rings = 12, steps = 2 } = options
    super.loft(points, paint, { ...options,
      rings: Math.max(6, Math.round(rings * (this.polished ? 1 : .7))),
      steps: this.polished ? steps : Math.max(1, steps - 1),
    })
  }
}
