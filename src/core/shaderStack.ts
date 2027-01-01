import { getCurrentStack, setCurrentStack } from 'three/tsl'

/**
 * r188 appends function calls to the active TSL stack. Constructing a separate
 * pass or a vertex expression during fragment setup would otherwise emit its
 * work in the fragment as well, even when only the result texture or varying is read.
 */
export function outsideShaderStack<T>(build: () => T): T {
  const current = getCurrentStack()
  setCurrentStack(null)
  try { return build() } finally { setCurrentStack(current) }
}
