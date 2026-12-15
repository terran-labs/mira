import { Vector2 } from 'three/webgpu'
import { floor, min, uniform } from 'three/tsl'

type N = any

/** One sample per two by two tile. A partial tile repeats its last available ray. */
export class CloudCheckerboard {
  readonly size = uniform(new Vector2(1, 1))
  readonly phase = uniform(new Vector2())
  private next = 0

  // Advance on an actual cloud draw. Other scene renders and sleeping cloud
  // passes must not consume one of the four positions.
  advance(width: number, height: number): void {
    this.size.value.set(width, height)
    this.phase.value.set(this.next & 1, this.next >> 1)
    this.next = (this.next + 1) & 3
  }

  /** Map a packed texel back to its ray in the logical cloud grid. */
  ray(tile: N): N {
    return min(tile.mul(2).add(this.phase), this.size.sub(1))
  }

  rayUV(at: N, packedSize: N): N {
    return this.ray(floor(at.mul(packedSize))).add(0.5).div(this.size)
  }

  attach(target: N, scale: number): void {
    const draw = target.updateBefore.bind(target)
    const buffer = new Vector2()
    target.updateBefore = (frame: N) => {
      if (!target.autoUpdate && !target.textureNeedsUpdate) return
      frame.renderer.getDrawingBufferSize(buffer)
      const width = Math.max(1, Math.floor(buffer.x * scale))
      const height = Math.max(1, Math.floor(buffer.y * scale))
      this.advance(width, height)
      const w = Math.ceil(width / 2), h = Math.ceil(height / 2)
      if (target.renderTarget.width !== w || target.renderTarget.height !== h) target.setSize(w, h)
      return draw(frame)
    }
  }
}
