"""Which short runs may go to a Mac that is not ours, and what they can touch there (#1066).

nexus-queue.py asks before it lends a run, and nexus-away.py asks again on the other Mac before it starts one. Only two
kinds go, joined with &&: a typecheck and named tests. Never free shell: the text is taken apart into words here, and
what runs there is put together again from those words, each one quoted. Our scripts in tools/ stay on Nexus: some read
the remote's branches, which are old on the other Mac, and some skip what is missing or carry on after an error, so a
pass from there could mean nothing (the reviewer, 24 December 2026).
"""
import re
import shlex

# A word is letters, digits and these signs. No $, `, *, ~, quotes or braces, so nothing in it means more than itself.
WORD = re.compile(r'[A-Za-z0-9_@%+=:,./ -]+')


def stays_inside(word):
    """No word names a place outside the job's own checkout: a `/` stands only behind a letter, a digit, `_`, `.` or `-`,
    so no path is absolute, and there is no `..`."""
    return '..' not in re.split(r'[^A-Za-z0-9_.-]', word) and not re.search(r'(?:^|[^A-Za-z0-9_.-])/', word) and not (word.startswith('-') and '/' in word.partition('=')[0])


def kind(words):
    """'typecheck' or 'tests' for one command, or None when it is neither."""
    if not all(WORD.fullmatch(w) and stays_inside(w) for w in words):
        return None
    if words[:2] == ['npx', 'tsc'] or words == ['npm', 'run', 'typecheck']:
        return 'typecheck'
    if words[:3] == ['npx', 'vitest', 'run']:  # named: a bare `vitest run` or `tests/` is the whole suite
        return 'tests' if any(re.match(r'tests/[A-Za-z0-9]', w) for w in words[3:]) else None
    return None


def split(text, plain):
    """The words of a line. `plain` takes the quotes off, as a shell does."""
    lexer = shlex.shlex(text, posix=plain, punctuation_chars=True)
    lexer.whitespace_split, lexer.commenters = True, ''
    return list(lexer)


def commands(text):
    """The commands of a run, each as a list of words, or None when any part of it may not go."""
    if not isinstance(text, str) or len(text) > 4000 or re.search(r'[\n\r\0]', text):
        return None
    try:
        words = split(text, True)
        if words.count('&&') != split(text, False).count('&&'):  # one of them stands in quotes and joins nothing
            return None
    except ValueError:  # a quote that is never closed
        return None
    found = [[]]
    for word in words:
        if word == '&&':
            found.append([])
        else:
            found[-1].append(word)
    return found if all(kind(part) for part in found) else None


# What macOS holds a short run to on the other Mac (sandbox-exec). It writes in its own checkout, its own output folder
# and its own temporary folder; in the home folder, on other disks and in the account's temporary folders it reads nothing
# but those, Node and our copy of the repository, and no link or clone gets round that; it has no network, not even to servers on that Mac, but only sockets in its own
# folders; it signals no process but its own; and it opens no browser and no app. Of the services of macOS it reaches three, the
# ones that know users, the time zone and the system log: so no keychain, no clipboard, no preferences, no other app.
# Checked with node, a typecheck, test files, python3 and git, 24 December 2026. Apple's python3 and git may live inside
# Xcode, so that one folder of /Applications stays open.
RULES = """(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath (param "TREE")) (subpath (param "OUT")) (subpath (param "TMP")) (subpath "/dev"))
(deny file-link)
(allow file-link (subpath (param "TREE")) (subpath (param "OUT")) (subpath (param "TMP")))
(deny file-read-data (subpath (param "HOME")) (subpath "/Volumes") (subpath "/private/var/folders"))
(allow file-read-data (subpath (param "TREE")) (subpath (param "OUT")) (subpath (param "TMP")) (subpath (param "NODE")) (subpath (string-append (param "HOME") "/mira")))
(deny network*)
(allow network* (subpath (param "TREE")) (subpath (param "TMP")))
(deny mach-lookup)
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.notification_center") (global-name "com.apple.system.logger"))
(deny appleevent-send lsopen user-preference-write job-creation)
(deny signal)
(allow signal (target same-sandbox))
(deny process-exec (subpath (param "HOME")) (subpath "/Applications") (subpath "/System/Applications") (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl"))
(allow process-exec (subpath (param "TREE")) (subpath (param "NODE")) (subpath (param "TMP")) (regex #"^/Applications/Xcode[^/]*[.]app/Contents/Developer/"))
"""


# Node's own folder, by its real path because the sandbox compares those. The run may read and start everything in it, so it has to be one that holds
# Node and nothing else, by its name: node, node-v24.18.0-darwin-arm64 or node/v24.18.0. A link can lead anywhere, so the name is asked of the real
# path. Anything else, or no Node at all, and the run stops here and is done on Nexus.
NODE = ('{ NODE="$(command -v node)" && [ "${NODE%/bin/node}" != "$NODE" ] && NODE="$(cd "${NODE%/bin/node}/" && pwd -P)" && [ -x "$NODE/bin/node" ]'
        ' && case "$NODE" in */node|*/node-v[0-9]*|*/node/v[0-9]*) ;; *) false ;; esac; } || { echo "no folder of Node\'s own: ${NODE:-none}"; exit 1; }')


def held(parts, home, own):
    """One shell line that runs these commands inside RULES. `own` is a folder the worker made for this job alone.
    The checkout is the folder the line is run in, $NEXUS_OUT is set by nexus-capture.sh, and Node is found on PATH."""
    line = ' && '.join(shlex.join(part) for part in parts)
    settings = {'HOME': own, 'TMPDIR': own, 'npm_config_cache': f'{own}/npm', 'npm_config_update_notifier': 'false'}
    return (NODE + '; exec env ' + ' '.join(f'{k}={shlex.quote(v)}' for k, v in settings.items())
            + f' /usr/bin/sandbox-exec -D TREE="$(pwd -P)" -D OUT="$(cd "$NEXUS_OUT" && pwd -P)" -D NODE="$NODE" -D HOME={shlex.quote(home)} -D TMP={shlex.quote(own)}'
            + f' -p {shlex.quote(RULES)} /bin/bash -c {shlex.quote(line)}')
