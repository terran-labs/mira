/**
 * A vehicle's own matrix walk: three's Object3D.updateMatrixWorld for the vehicle's subtree, with
 * the same results and less work.
 *
 * three recomposes every part's local matrix in every scene walk (one per scene render), and a
 * vehicle is hundreds of parts, nearly all of them fixed to their parent: about 850 of the 1000
 * recompositions a walk with nine bots. Here a part's matrix is recomposed only when its
 * position, rotation or scale differs from the last time it was composed, so any write anywhere
 * (an animation, a covered climb moving a hidden detail model, a reset) is seen without anyone
 * having to report it. Everything else follows three exactly: a part whose matrix is managed by
 * hand (matrixAutoUpdate false) is never composed and its cache is dropped, a part with a pivot
 * is always composed, world matrices are multiplied when flagged or forced and force passes
 * down, and a part whose class has its own updateMatrixWorld runs it for its whole subtree.
 *
 * While the vehicle is culled (VehicleHidden.cull: behind the camera or over the horizon of a
 * round world) the scene walk updates only its root: nothing draws its parts, and the readers of
 * their world matrices either refresh them first (getWorldPosition, updateWorldMatrix) or skip a
 * hidden vehicle. An explicit forced update (updateMatrixWorld(true)) still walks everything,
 * and showing the vehicle again walks it at once.
 */
import { Object3D } from 'three/webgpu'

const stockUpdate = Object3D.prototype.updateMatrixWorld
/** Position, quaternion and scale: ten numbers a part. */
const PRS = 10

export class VehicleMatrixWalk {
  private nodes: Object3D[] = []
  private parent = new Int32Array(0)
  /** Index just past each node's subtree, to skip a delegated subtree. */
  private end = new Int32Array(0)
  private forced = new Uint8Array(0)
  private delegate = new Uint8Array(0)
  private prs = new Float64Array(0)
  private stale = true
  private culled = false
  private readonly listening = new WeakSet<Object3D>()
  private changes = 0
  private readonly markStale = () => { this.stale = true; this.changes++ }

  /** Counts parts added or removed anywhere below the root (once walked): a model built and shown later changes it. */
  get structureVersion(): number { return this.changes }

  constructor(private readonly root: Object3D) {
    const walk = this
    root.updateMatrixWorld = function (this: Object3D, force?: boolean) { walk.update(force === true) }
  }

  /** Culled: the scene walk updates only the root until shown again, which walks it at once. */
  setCulled(culled: boolean): void {
    if (culled === this.culled) return
    this.culled = culled
    if (!culled) this.root.updateMatrixWorld(true)
  }

  private rebuild(): void {
    const nodes = this.nodes
    nodes.length = 0
    const parents: number[] = [], ends: number[] = []
    const visit = (o: Object3D, parent: number) => {
      const i = nodes.length
      nodes.push(o); parents.push(parent); ends.push(0)
      if (!this.listening.has(o)) {
        this.listening.add(o)
        o.addEventListener('childadded', this.markStale)
        o.addEventListener('childremoved', this.markStale)
      }
      const children = o.children
      for (let k = 0; k < children.length; k++) visit(children[k], i)
      ends[i] = nodes.length
    }
    const children = this.root.children
    if (!this.listening.has(this.root)) {
      this.listening.add(this.root)
      this.root.addEventListener('childadded', this.markStale)
      this.root.addEventListener('childremoved', this.markStale)
    }
    for (let k = 0; k < children.length; k++) visit(children[k], -1)
    const n = nodes.length
    this.parent = Int32Array.from(parents)
    this.end = Int32Array.from(ends)
    this.forced = new Uint8Array(n)
    this.delegate = new Uint8Array(n)
    for (let i = 0; i < n; i++) this.delegate[i] = nodes[i].updateMatrixWorld !== stockUpdate ? 1 : 0
    this.prs = new Float64Array(n * PRS).fill(NaN)
    this.stale = false
  }

  private update(forceArg: boolean): void {
    const root = this.root
    // The root itself, exactly as Object3D.updateMatrixWorld.
    if (root.matrixAutoUpdate) root.updateMatrix()
    let force = forceArg
    if (root.matrixWorldNeedsUpdate || force) {
      if (root.matrixWorldAutoUpdate === true) {
        if (root.parent === null) root.matrixWorld.copy(root.matrix)
        else root.matrixWorld.multiplyMatrices(root.parent.matrixWorld, root.matrix)
      }
      root.matrixWorldNeedsUpdate = false
      force = true
    }
    if (this.culled && !forceArg) return
    if (this.stale) this.rebuild()
    const nodes = this.nodes, parent = this.parent, end = this.end, forced = this.forced, delegate = this.delegate, prs = this.prs
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i], pi = parent[i]
      let f = pi < 0 ? force : forced[pi] === 1
      if (delegate[i] === 1) {
        // Its own updateMatrixWorld walks its subtree: skip it here.
        node.updateMatrixWorld(f)
        i = end[i] - 1
        continue
      }
      const o = i * PRS
      if (node.matrixAutoUpdate) {
        const p = node.position, q = node.quaternion, s = node.scale
        if ((node as Object3D & { pivot?: unknown }).pivot != null
          || prs[o] !== p.x || prs[o + 1] !== p.y || prs[o + 2] !== p.z
          || prs[o + 3] !== q.x || prs[o + 4] !== q.y || prs[o + 5] !== q.z || prs[o + 6] !== q.w
          || prs[o + 7] !== s.x || prs[o + 8] !== s.y || prs[o + 9] !== s.z) {
          node.updateMatrix()
          prs[o] = p.x; prs[o + 1] = p.y; prs[o + 2] = p.z
          prs[o + 3] = q.x; prs[o + 4] = q.y; prs[o + 5] = q.z; prs[o + 6] = q.w
          prs[o + 7] = s.x; prs[o + 8] = s.y; prs[o + 9] = s.z
        } else {
          // Composing the same numbers again would give the same matrix; keep updateMatrix's flag.
          node.matrixWorldNeedsUpdate = true
        }
      } else {
        // Managed by hand: whatever it holds was not composed here.
        prs[o] = NaN
      }
      if (node.matrixWorldNeedsUpdate || f) {
        if (node.matrixWorldAutoUpdate === true) node.matrixWorld.multiplyMatrices(node.parent!.matrixWorld, node.matrix)
        node.matrixWorldNeedsUpdate = false
        f = true
      }
      forced[i] = f ? 1 : 0
    }
  }
}
