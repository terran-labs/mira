import { parseVersion } from '../lib/release-version.mjs'
import { pathToFileURL } from 'node:url'

export function androidVersion(text) {
  const { version, yy, month, day, build } = parseVersion(text)
  return { name: version, code: yy * 1000000 + month * 10000 + day * 100 + build }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { name, code } = androidVersion(process.argv[2])
  console.log(name, code)
}
