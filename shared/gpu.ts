/**
 * Graphics capability in words fit for grouping (launch analytics' device and perf rows): the
 * client normalises with these, and the server checks the result against the same vocabulary
 * (server/analytics.ts). Coarse on purpose: a GPU family groups thousands of players; a raw
 * driver string with its versions would only help to tell one machine from another.
 */

export const GPU_VENDORS = ['apple', 'nvidia', 'amd', 'intel', 'qualcomm', 'arm', 'imagination', 'microsoft', 'google', 'mesa', 'other', 'unknown'] as const
export type GpuVendor = (typeof GPU_VENDORS)[number]

const RE_GOOGLE = /swiftshader|google/
const RE_MESA = /llvmpipe|softpipe|mesa/
const RE_MICROSOFT = /\bwarp\b|microsoft basic render/
const RE_APPLE = /apple/
const RE_NVIDIA = /nvidia|geforce|quadro|\brtx\b/
const RE_AMD = /\bamd\b|\bati\b|radeon/
const RE_INTEL = /intel|iris|uhd graphics/
const RE_QUALCOMM = /qualcomm|adreno/
const RE_ARM = /\barm\b|mali/
const RE_IMAGINATION = /imagination|powervr/

/** A vendor from any of the strings a browser gives (WebGPU vendor, WebGL renderer). */
export function gpuVendor(...texts: (string | null | undefined)[]): GpuVendor {
  let joined = ''
  for (let i = 0; i < texts.length; i++) {
    const part = texts[i]
    if (part) joined = joined ? `${joined} ${part}` : part
  }
  const t = joined.trim().toLowerCase()
  if (!t) return 'unknown'
  if (RE_GOOGLE.test(t)) return 'google'
  if (RE_MESA.test(t)) return 'mesa'
  if (RE_MICROSOFT.test(t)) return 'microsoft'
  if (RE_APPLE.test(t)) return 'apple'
  if (RE_NVIDIA.test(t)) return 'nvidia'
  if (RE_AMD.test(t)) return 'amd'
  if (RE_INTEL.test(t)) return 'intel'
  if (RE_QUALCOMM.test(t)) return 'qualcomm'
  if (RE_ARM.test(t)) return 'arm'
  if (RE_IMAGINATION.test(t)) return 'imagination'
  return 'other'
}

export const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 +-]{0,39}$/
const RE_ANGLE = /^ANGLE \(([^,]*),\s*(.*?)(?:,\s*[^,]*)?\)$/
const RE_ANGLE_METAL = /ANGLE Metal Renderer:\s*/i
const RE_HEX_ID = /\((?:0x)?[0-9a-f]{4,}\)/gi
const RE_API_TAIL = /\b(?:Direct3D\s*\d+|D3D\d+|vs_\d_\d|ps_\d_\d|OpenGL(?: ES)?(?: Engine)?|Vulkan[\d. ]*|Metal|Unspecified Version|Compatibility Profile Context)\b.*$/i
const RE_VENDOR_PREFIX = /\b(?:NVIDIA|AMD|Intel\(R\)|Intel|Qualcomm|ARM)\s+(?=\S)/gi
const RE_INTEL_WORD = /intel/i
const RE_MARKS = /\((?:R|TM)\)|®|™/gi
const RE_NON_MODEL = /[^A-Za-z0-9 +-]+/g
const RE_MULTI_WS = /\s+/g

/**
 * A groupable model family from a renderer string: ANGLE's wrapper, API and driver details,
 * device ids and versions removed. "ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Max,
 * Unspecified Version)" gives "Apple M2 Max"; "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070
 * (0x00002786) Direct3D11 vs_5_0 ps_5_0, D3D11)" gives "GeForce RTX 4070". At most 40
 * characters of [A-Za-z0-9 +-]; '' when nothing usable is left.
 */
export function gpuFamily(raw: string | null | undefined): string {
  const text = typeof raw === 'string' ? (raw.length > 512 ? raw.slice(0, 512) : raw) : ''
  let s = text.trim()
  const angle = RE_ANGLE.exec(s)
  if (angle) s = angle[2]
  s = s
    .replace(RE_ANGLE_METAL, '')
    .replace(RE_HEX_ID, ' ')
    .replace(RE_API_TAIL, '')
    .replace(RE_VENDOR_PREFIX, (m) => (RE_INTEL_WORD.test(m) ? 'Intel ' : ''))
    .replace(RE_MARKS, '')
    .replace(RE_NON_MODEL, ' ')
    .replace(RE_MULTI_WS, ' ')
    .trim()
    .slice(0, 40)
    .trim()
  return MODEL_PATTERN.test(s) ? s : ''
}

/**
 * The WebGPU features recorded: the one the game uses (timestamp-query, glass timing) and
 * those that decide whether a rendering feature could reach a player. Short codes, sorted.
 */
export const GPU_FEATURES: Readonly<Record<string, string>> = {
  'timestamp-query': 'ts',
  'float32-filterable': 'f32f',
  'texture-compression-bc': 'bc',
  'texture-compression-etc2': 'etc2',
  'texture-compression-astc': 'astc',
  'shader-f16': 'f16',
}
const CODES = new Set(Object.values(GPU_FEATURES))

export function featureCodes(features: Iterable<string> | null | undefined): string {
  if (!features) return ''
  const out = new Set<string>()
  for (const f of features) {
    if (typeof f === 'string' && Object.prototype.hasOwnProperty.call(GPU_FEATURES, f)) {
      out.add(GPU_FEATURES[f])
    }
  }
  return out.size ? [...out].sort().join(',') : ''
}

/** A feature list as sent, if every code is ours. */
export function cleanFeatureCodes(v: unknown): string | null {
  if (typeof v !== 'string') return null
  if (v === '') return ''
  const parts = v.split(',')
  return parts.length <= CODES.size && parts.every((p) => CODES.has(p)) ? [...new Set(parts)].sort().join(',') : null
}
