/**
 * Lightweight on-demand facade for `BuildMode` (284 KiB TS + 10.5 KiB CSS) so first-load
 * lobby startup downloads zero BuildMode code or styles. `load()` is awaited under cover
 * before world reveal so any saved player builds mount before first frame.
 */
import type { BuildHost, BuildMode } from './BuildMode'
import type { BuildPiece } from './playerBase'

const EMPTY_PIECES: readonly BuildPiece[] = []

export class LazyBuildMode {
  private real: BuildMode | null = null
  private loading: Promise<BuildMode | null> | null = null
  private disposed = false

  constructor(private readonly host: BuildHost) {}

  get isActive(): boolean { return this.real?.isActive ?? false }
  get available(): boolean { return this.real?.available ?? false }
  get pieces(): readonly BuildPiece[] { return this.real?.pieces ?? EMPTY_PIECES }
  get changes(): number { return this.real?.changes ?? 0 }

  touches(x: number, z: number, reach: number): boolean {
    return this.real?.touches(x, z, reach) ?? false
  }

  shapedAt(x: number, z: number): boolean {
    return this.real?.shapedAt(x, z) ?? false
  }

  cameBack(saved: { x: number; y: number; z: number }): void {
    if (this.real) this.real.cameBack(saved)
    else void this.load().then(mode => mode?.cameBack(saved))
  }

  undo(): void { this.real?.undo() }
  redo(): void { this.real?.redo() }
  clear(who: string | null = null): void { this.real?.clear(who) }

  load(): Promise<BuildMode | null> {
    if (this.disposed) return Promise.resolve(null)
    if (this.real) return Promise.resolve(this.real)
    if (!this.loading) {
      this.loading = import('./BuildMode').then(({ BuildMode: BuildModeCtor }) => {
        if (this.disposed) return null
        this.real = new BuildModeCtor(this.host)
        return this.real
      }).finally(() => {
        this.loading = null
      })
    }
    return this.loading
  }

  dispose(): void {
    this.disposed = true
    this.real?.dispose()
    this.real = null
  }
}
