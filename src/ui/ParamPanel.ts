/**
 * Slider panel generated from the parameter registry. Nothing here knows about any
 * particular parameter: define one anywhere and it appears, grouped by `def.group`.
 *
 * `tweakpane` loads lazily on first `show()` so first-load startup never parses or
 * bundles the rarely opened Advanced slider library.
 */
import type { FolderApi, Pane } from 'tweakpane'
import { canShowProjectSetting } from '../vehicles/available'
import { canEditWorld } from './worldPermissions'
import { params, type ParamValue } from '../../shared/params'

let PaneCtor: typeof Pane | null = null
let pendingPane: Promise<typeof Pane> | null = null

function loadPane(): Promise<typeof Pane> {
  if (PaneCtor) return Promise.resolve(PaneCtor)
  if (!pendingPane) {
    pendingPane = import('tweakpane').then(mod => {
      PaneCtor = mod.Pane
      return PaneCtor
    }).finally(() => {
      pendingPane = null
    })
  }
  return pendingPane
}

// Headless Vitest tests inspect `panel.show()` synchronously.
// Vite replaces `import.meta.env.MODE` with "production" in browser builds, eliminating this branch.
if (import.meta.env.MODE === 'test') {
  await loadPane()
}

export class ParamPanel {
  readonly element = document.createElement('div')
  private built: Pane | null = null
  private readonly bindings = new Map<string, { binding: { disabled: boolean }; world: boolean }>()
  private readonly unsubscribe: () => void
  private readonly folders = new Map<string, FolderApi>()
  private readonly proxy: Record<string, ParamValue> = {}
  private readonly known = new Set<string>()
  /** True while the panel is being refreshed from the registry; see the constructor. */
  private refreshing = false
  private wanted = false
  private wantedGroups?: readonly string[]

  constructor() {
    this.element.className = 'mira-advanced'; this.element.hidden = true; document.body.append(this.element)
    // Reflect remote and preset changes in the UI, once it exists.
    this.unsubscribe = params.onChange((id, value) => {
      this.proxy[id] = value
      if (!this.built) return
      // Refreshing makes a slider re-emit its value, snapped to its own grid. That is the
      // panel repeating what it was just told, not a person moving a slider: without this
      // guard it came back as a local change with a slightly different value (120 as 121,
      // 0.2 as 0.19999999999999998), so a world taken from a room drifted on this client only.
      this.refreshing = true
      try { this.built.refresh() } finally { this.refreshing = false }
    })
  }

  /**
   * The Tweakpane, built when it is shown and disposed when it is hidden. Every registry
   * parameter is a control, about 12,000 elements in all; built at start they sat hidden in the
   * page for the whole game, and the shell's :has() rules walk hidden elements too, so every
   * restyle in play paid for them (half the per-frame style cost on a Galaxy Fold).
   */
  get pane(): Pane {
    if (!this.built) {
      if (!PaneCtor) throw new Error('ParamPanel accessed before tweakpane finished loading')
      this.built = new PaneCtor({ title: 'Advanced settings', expanded: false, container: this.element })
      this.sync()
    }
    return this.built
  }

  show(parent?: HTMLElement): void {
    this.wanted = true
    if (parent) parent.append(this.element)
    if (!PaneCtor) {
      void loadPane().then(() => {
        if (!this.wanted) return
        this.mountShown()
      })
      return
    }
    this.mountShown()
  }

  private mountShown(): void {
    void this.pane // builds the controls on first show
    this.sync()
    this.setWorldEditable(canEditWorld())
    if (this.wantedGroups !== undefined) this.setGroups(this.wantedGroups)
    this.element.hidden = false
    this.pane.expanded = true
  }

  /**
   * Hidden means gone: the pane is disposed and its 12,000 elements leave the page and memory.
   * Building it again on the next show takes a moment, and that panel is opened rarely; folders
   * come back closed, and setGroups opens the ones the caller asks for.
   */
  hide(): void {
    this.wanted = false
    this.element.hidden = true
    if (!this.built) return
    this.built.dispose(); this.built = null
    this.folders.clear(); this.bindings.clear(); this.known.clear()
  }
  /**
   * Show only these slider groups, opened, or every group when called with nothing. The
   * custom planet uses it to offer just the sliders that shape a world.
   */
  setGroups(groups?: readonly string[]): void {
    this.wantedGroups = groups
    const allowed = groups ? new Set(groups) : null
    for (const [title, folder] of this.folders) {
      const match = allowed ? allowed.has(title) : false
      folder.hidden = allowed !== null && !match
      folder.expanded = match
    }
  }
  setWorldEditable(editable: boolean): void {
    for (const entry of this.bindings.values()) entry.binding.disabled = !editable && entry.world
  }
  dispose(): void { this.unsubscribe(); this.hide(); this.element.remove() }

  /** Add controls for any parameters defined since the last call. */
  sync(): void {
    if (!this.built) return // pane builds and syncs everything at once
    for (const p of params.all()) {
      const { id, group, label, min, max, step, deferred } = p.def
      if (this.known.has(id) || p.def.hidden || !canShowProjectSetting(id)) continue
      this.known.add(id)
      let folder = this.folders.get(group)
      if (!folder) {
        folder = this.pane.addFolder({ title: group, expanded: false })
        this.folders.set(group, folder)
      }
      this.proxy[id] = p.value
      const opts =
        typeof p.def.default === 'number' && min !== undefined && max !== undefined
          ? { label, min: Math.min(min, max), max: Math.max(min, max), step }
          : { label }
      const world = p.def.scope === 'world' || id === 'sky.preset'
      const binding = folder.addBinding(this.proxy, id, opts).on('change', (ev) => {
        if (this.refreshing) return
        if (!canEditWorld() && world) { this.proxy[id] = p.value; this.pane.refresh(); return }
        // Deferred parameters apply on release, e.g. terrain regeneration.
        if (deferred && !ev.last) return
        params.set(id, ev.value, 'local')
      })
      this.bindings.set(id, { binding, world })
    }
  }
}
