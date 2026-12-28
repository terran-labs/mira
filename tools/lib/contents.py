# Reads files and says what is in them (#1063): one line of JSON for each, with its size, its SHA-256 and the
# name git has for the same content. It runs here and on Nexus and changes nothing. It is told on stdin:
#   whole    files, or folders to read whole
#   roots    folders in which only the loose files with one of `sizes` are read, nothing further in
#   open     also say what is inside each .tar, .tgz and .tar.gz of `whole`
# A line is [path, size, sha256, blob, members, trouble]. An archive has members only when all of it was read.
import gzip, hashlib, json, os, stat, sys, tarfile

def sums(read, size):
    ours, gits, left = hashlib.sha256(), hashlib.sha1(b'blob %d\0' % size), size
    while True:
        part = read(1 << 20)
        if not part: break
        ours.update(part); gits.update(part); left -= len(part)
    if left: raise ValueError('it changed while it was read')
    return size, ours.hexdigest(), gits.hexdigest()

def inside(path):
    found, by_name = [], {}
    with open(path, 'rb') as raw:
        packed = raw.read(2) == b'\x1f\x8b'
        raw.seek(0)
        stream = gzip.GzipFile(fileobj=raw) if packed else raw  # checks its own sums and reads every part of the file
        with tarfile.open(fileobj=stream, mode='r|') as tar:
            for m in tar:
                if m.isdir(): continue
                if m.issym(): got = sums(iter([os.fsencode(m.linkname), b'']).__next__, len(os.fsencode(m.linkname)))
                elif m.islnk(): got = by_name[m.linkname]
                elif m.isreg():
                    f = tar.extractfile(m)
                    # What macOS packs beside a file, under its name with ._ before it: attributes, no content.
                    if os.path.basename(m.name).startswith('._') and m.size < 65536:
                        data = f.read()
                        if data[:4] == b'\x00\x05\x16\x07': continue
                        got = sums(iter([data, b'']).__next__, m.size)
                    else: got = sums(f.read, m.size)
                else: raise ValueError('it holds something that is not a file: ' + m.name)
                by_name[m.name] = got
                found.append([m.name, *got])
            while True:  # an archive may go on after its end mark, and nobody has looked at that part
                rest = tar.fileobj.read(1 << 20)
                if not rest: break
                if rest.strip(b'\0'): raise ValueError('something follows its end')
    return found

said = set()

def say(path, open_it):
    if path in said: return  # with its members, when it was read as one of `whole`
    said.add(path)
    try:
        with open(path, 'rb') as f: line = [path, *sums(f.read, os.fstat(f.fileno()).st_size), None, None]
    except (OSError, ValueError) as e: line = [path, 0, '', '', None, str(e)]
    if open_it and not line[5] and path.endswith(('.tar', '.tgz', '.tar.gz')):
        try: line[4] = inside(path)
        except Exception as e: line[5] = 'it cannot be read to its end: ' + str(e)
    print(json.dumps(line))

def files(place):
    if os.path.islink(place): return
    if stat.S_ISREG(os.lstat(place).st_mode): yield place
    for folder, _, names in os.walk(place):
        for name in names:
            path = os.path.join(folder, name)
            if stat.S_ISREG(os.lstat(path).st_mode): yield path

ask = json.load(sys.stdin)
sizes = set(ask.get('sizes', []))
for place in ask.get('whole', []):
    if not os.path.lexists(place): print(json.dumps([place, 0, '', '', None, 'it is not there'])); continue
    for path in files(place): say(path, ask.get('open'))
for place in ask.get('roots', []):
    if not os.path.lexists(place): raise SystemExit(place + ' is not there')
    for name in sorted(os.listdir(place)):
        try: s = os.lstat(os.path.join(place, name))
        except OSError: continue
        if stat.S_ISREG(s.st_mode) and s.st_size in sizes: say(os.path.join(place, name), False)
