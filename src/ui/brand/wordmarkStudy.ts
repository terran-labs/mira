/** In-memory controls for the private development lobby comparison. */
export interface WordmarkStudyOptions {
  depth: number
  verticalFacing: boolean
  dissolve: boolean
}

export const WORDMARK_STUDY_DEPTH = { min: 1, max: 5, step: 0.05 } as const

export const WORDMARK_STUDY_PRESETS = {
  hologram: { depth: 1, verticalFacing: false, dissolve: true },
  far: { depth: 3, verticalFacing: true, dissolve: false },
} as const satisfies Record<string, WordmarkStudyOptions>

let state: Readonly<WordmarkStudyOptions> | null = null
const listeners = new Set<() => void>()

export function getWordmarkStudy(): Readonly<WordmarkStudyOptions> | null {
  return state
}

export function setWordmarkStudy(options: WordmarkStudyOptions | null): void {
  if (!import.meta.env.DEV) return
  if (options) {
    const { min, max } = WORDMARK_STUDY_DEPTH
    const depth = Number.isFinite(options.depth) ? Math.max(min, Math.min(max, options.depth)) : min
    const { verticalFacing, dissolve } = options
    if (state?.depth === depth && state.verticalFacing === verticalFacing && state.dissolve === dissolve) return
    state = Object.freeze({ depth, verticalFacing, dissolve })
  } else {
    if (!state) return
    state = null
  }
  for (const listener of listeners) listener()
}

export function subscribeWordmarkStudy(listener: () => void): () => void {
  if (!import.meta.env.DEV) return () => {}
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export interface WordmarkStudyBlend {
  depth: number
  facing: number
  dissolve: number
}

export const WORDMARK_STUDY_REST: Readonly<WordmarkStudyBlend> = { depth: 1, facing: 0, dissolve: 1 }

export function stepWordmarkStudy(
  shown: Readonly<WordmarkStudyBlend>, options: Readonly<WordmarkStudyOptions> | null, dt: number, snap: boolean,
): Readonly<WordmarkStudyBlend> {
  const goal = options ? { depth: options.depth, facing: Number(options.verticalFacing), dissolve: Number(options.dissolve) } : WORDMARK_STUDY_REST
  if (shown.depth === goal.depth && shown.facing === goal.facing && shown.dissolve === goal.dissolve) return shown
  if (snap) return goal
  const decay = Math.exp(-Math.max(0, dt) / 0.14)
  const approach = (from: number, to: number) => {
    const left = (from - to) * decay
    return Math.abs(left) < 0.001 ? to : to + left
  }
  return { depth: approach(shown.depth, goal.depth), facing: approach(shown.facing, goal.facing), dissolve: approach(shown.dissolve, goal.dissolve) }
}
