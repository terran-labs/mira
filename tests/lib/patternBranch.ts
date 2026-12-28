// Texture reads the GPU cannot give a mip to (#1158). select() and If() are branches in the shader.
// Where neighbouring pixels take different sides of one, a textureSample without an explicit level
// has no defined mip, and foliage read there loses pixels.
import { stripWgslComments } from './shaderScope'

/** Text only the scatter pattern of ditherThreshold() writes. */
const PATTERN = '52.9829189'

/** Reads without an explicit level inside a branch decided by the scatter pattern, from WGSL text. */
export function readsInPatternBranch(wgsl: string): string[] {
  const src = stripWgslComments(wgsl), carries = new Set<string>()
  const patterned = (text: string) => text.includes(PATTERN) || [...text.matchAll(/\w+/g)].some(([word]) => carries.has(word))
  for (const [, name, value] of src.matchAll(/(\w+)(?:\s*:\s*[\w<>]+)?\s*=(?!=)([^;]*);/g)) if (patterned(value)) carries.add(name)
  const wrong: string[] = [], blocks: boolean[] = []
  let closed = false
  for (const [line, open, close] of src.matchAll(/[^{};]*(?:(\{)|(\})|;)/g)) {
    if (blocks.includes(true) && /\btextureSample(Bias|Compare)?\s*\(/.test(line)) wrong.push(line.trim())
    if (open) blocks.push(/\bif\b/.test(line) ? patterned(line) || (/\belse\b/.test(line) && closed) : /\belse\b/.test(line) && closed)
    if (close) closed = blocks.pop() ?? false
  }
  return wrong
}
