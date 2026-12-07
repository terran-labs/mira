/**
 * The window's size, read on resize rather than on every frame. Reading innerWidth when the page
 * has pending style changes makes the browser restyle and lay out the page there and then; done
 * inside the render (the nameplates run from the scene's onBeforeRender), that synchronous flush
 * was the largest single CPU cost of a frame on a Galaxy Fold. Here the read happens in the
 * resize event, when the browser has already laid the page out.
 */
const size = { width: 0, height: 0 }
let listening = false

function read(): void { size.width = window.innerWidth; size.height = window.innerHeight }

/** The window's inner size in CSS pixels, as of the last resize. */
export function viewportSize(): { readonly width: number; readonly height: number } {
  if (!listening) {
    listening = true
    read()
    window.addEventListener('resize', read)
    // Pinch zoom and the on-screen keyboard can change the window without a window resize.
    window.visualViewport?.addEventListener('resize', read)
  }
  return size
}
