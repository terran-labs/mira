/**
 * Class mirrors of two state tests that CSS used to make with root-anchored :has(), which
 * restyles the whole page whenever its condition flips (costly on Android Chrome). The class
 * is written only when the answer changes, so a style recalc happens only on a real flip.
 */

/** Marks the shell `has-bottom-notice` while any direct child of the bottom stack is shown.
 *  The stack is also the drive-notices strip (one element), so this one flag serves both.
 *  A child counts as shown when it lacks `[hidden]`, exactly as `> :not([hidden])` did.
 *  One observer covers every writer (room, build and performance notices, race HUD, entry
 *  wait, pause bar); its callback runs once per mutation batch. */
export function watchBottomNotice(shell: HTMLElement, stack: HTMLElement, signal?: AbortSignal): () => void {
  if (signal?.aborted) {
    shell.classList.remove('has-bottom-notice')
    return () => {}
  }
  const sync = (): void => {
    const shown = [...stack.children].some(child => !(child as HTMLElement).hidden)
    if (shell.classList.contains('has-bottom-notice') !== shown) shell.classList.toggle('has-bottom-notice', shown)
  }
  const observer = new MutationObserver(sync)
  observer.observe(stack, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] })
  sync()
  const stop = (): void => { observer.disconnect(); shell.classList.remove('has-bottom-notice') }
  signal?.addEventListener('abort', stop, { once: true })
  return stop
}

/** Marks the shell `is-exit-asking` while any `.exit-confirm` dialog (leave world, eject) is
 *  shown. Call after every write to such a dialog's `hidden`. */
export function syncExitAsking(shell: Element | null): void {
  if (!shell) return
  const asking = shell.querySelector('.exit-confirm:not([hidden])') !== null
  if (shell.classList.contains('is-exit-asking') !== asking) shell.classList.toggle('is-exit-asking', asking)
}
