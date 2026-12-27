// A stand-in for the queue on Nexus, for the tests of the two disk tools (#1063).
/** The queue's `keep`, as far as the tools need it: ends 0 only for a result, a bundle or a packed build that is there with that checksum. A file named `no-keep` in the home makes it an older queue, and one named `swap` takes the place of the file asked for right after the promise. */
export const QUEUE = `import hashlib, json, os, sys
a = sys.argv[1:]
if os.path.exists('no-keep') or a[:2] != ['keep', '--by'] or a[4] != '--' or not a[5]: sys.exit('unknown command')
name, sha = a[3].split('=')
path = name if name.startswith(('bundles/', 'mira-builds/')) else 'mira-queue/results/' + name
if not os.path.isfile(path) or hashlib.sha256(open(path, 'rb').read()).hexdigest() != sha: sys.exit(name + ' is another file' + chr(10) + 'nothing was changed')
open('mira-queue/keep.jsonl', 'a').write(json.dumps({'file': name, 'sha256': sha, 'by': a[2]}) + chr(10))
if os.path.exists('swap'): os.replace('swap', path)
print('1 files are kept')
`
