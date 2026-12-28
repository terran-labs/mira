import type { Object3D } from 'three/webgpu'
import type { CoveredWarm } from './Game'
import type { CoveredPipelines } from './coveredPipelines'

type Expose = (draw: CoveredWarm['draw']) => void
type Pose = { key: string; owner: object | string; expose: Expose }

/** Outside entry the system draws its own pose immediately, including the idle lobby slice. */
export function coverPose(warm: CoveredWarm, key: string, owner: Pose['owner'], expose: Expose): void {
  if (warm.stage) warm.stage({ key, owner, expose })
  else expose(warm.draw)
}

export interface StagedCoveredFleet {
  confirm(): Promise<boolean>
}

/** Discover poses into `batch` without waiting on `batch.ready()` so multiple entry sweeps can compile in parallel. */
export async function stageCoveredFleet(
  prepare: (warm: CoveredWarm) => Promise<void>, confirmed: Set<string>, batch: CoveredPipelines | null,
  yieldFrame: (label: string, discover: boolean) => Promise<void>, wait: NonNullable<CoveredWarm['wait']>,
  submit: (roots: readonly Object3D[]) => void,
): Promise<StagedCoveredFleet> {
  const poses = new Map<string, Pose>()
  await prepare({
    prepared: key => confirmed.has(key) || poses.has(key), wait,
    yieldFrame: label => yieldFrame(label, true),
    stage: pose => poses.set(pose.key, pose),
    draw: (_kind, root, _key, parts = []) => submit(root ? [root, ...parts] : parts),
  })
  const groups: Pose[][] = [], nextGroup = new Map<Pose['owner'], number>()
  for (const pose of poses.values()) {
    const index = nextGroup.get(pose.owner) ?? 0
    nextGroup.set(pose.owner, index + 1)
    const group = groups[index] ??= []
    group.push(pose)
  }
  // Looks with a shader the entry holds back and does not wait for (#1477): nothing of them may be there to confirm yet.
  const late = new Set<string>(), failed = new Set<string>()
  const sweep = async (discover: boolean) => {
    let yieldedDiscovery = false
    for (const group of groups) {
      const pending = group.filter(pose => !confirmed.has(pose.key))
      if (!pending.length) continue
      // During WebGPU discovery, update the label once and submit every pose group back-to-back
      // without mid-sweep setTimeout(0) gaps so Dawn receives the heaviest tail shaders sooner (#151).
      if (!discover || !yieldedDiscovery) {
        await yieldFrame('Preparing vehicles and equipment', discover)
        if (discover) yieldedDiscovery = true
      }
      const attached: { key: string; roots: readonly Object3D[] }[] = []
      const matched = new Set<string>(), missing = new Set<string>()
      const draw = () => {
        const roots = attached.flatMap(look => look.roots)
        if (!roots.length) return
        if (!batch) { submit(roots); return }
        const owners = new Map<Object3D, string[]>()
        for (const look of attached) for (const root of look.roots) {
          const keys = owners.get(root)
          if (keys) keys.push(look.key)
          else owners.set(root, [look.key])
        }
        batch.run(discover, () => submit(roots), (object, material) => {
          const mesh = object as Object3D & { material?: object | object[] }
          if (!material || (mesh.material !== material && !(Array.isArray(mesh.material) && mesh.material.includes(material)))) return false
          for (let node: Object3D | null = mesh; node; node = node.parent) {
            if (owners.has(node)) return true
          }
          return false
        }, (object, sent) => {
          for (let node: Object3D | null = object as Object3D; node; node = node.parent) {
            for (const key of owners.get(node) ?? []) (sent === null ? late : sent ? matched : missing).add(key)
          }
        })
      }
      const attach = (index: number): void => {
        if (index === pending.length) { draw(); return }
        const pose = pending[index]
        let exposed = false
        pose.expose((_kind, root, _key, parts = []) => {
          exposed = true
          attached.push({ key: pose.key, roots: root ? [root, ...parts] : parts })
          try { attach(index + 1) }
          finally { attached.pop() }
        })
        if (!exposed) attach(index + 1)
      }
      attach(0)
      for (const key of matched) if (!missing.has(key)) confirmed.add(key)
      if (!discover) for (const key of missing) failed.add(key)
    }
  }
  await sweep(!!batch)
  return {
    async confirm() {
      if (!batch) return true
      await sweep(false)
      const lost = [...poses.keys()].filter(key => !confirmed.has(key) && !(late.has(key) && !failed.has(key)))
      // Which, and whether a draw of it failed or none was met at all: two looks can share one shader that is still held back.
      if (lost.length) console.warn('Vehicle look did not submit', lost.map(key => `${key} (${failed.has(key) ? 'drawn without geometry' : 'not met'})`).join(', '))
      return !lost.length
    },
  }
}

/** One retained vehicle can show only one gear or LOD state in a submission. Independent
 * vehicles, equipment registrations and shield materials can all share that submission. */
export async function warmCoveredFleet(
  prepare: (warm: CoveredWarm) => Promise<void>, confirmed: Set<string>, batch: CoveredPipelines | null,
  yieldFrame: (label: string, discover: boolean) => Promise<void>, wait: NonNullable<CoveredWarm['wait']>,
  submit: (roots: readonly Object3D[]) => void, beforeConfirmation: () => Promise<void> | null | undefined,
): Promise<boolean> {
  const staged = await stageCoveredFleet(prepare, confirmed, batch, yieldFrame, wait, submit)
  if (!batch) return true
  if (!await wait(batch.ready())) return false
  const world = beforeConfirmation()
  if (world) await wait(world)
  return staged.confirm()
}

export type StageCoveredPose = (pose: Pose) => void
