/** The clipboard, or the old way where a frame is not allowed it. Resolves false when neither works. */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch { /* fall through */ }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.className = 'lab-clipboard'
  document.body.append(area)
  area.select()
  let done = false
  try { done = document.execCommand('copy') } catch { /* no clipboard at all */ }
  area.remove()
  return done
}
