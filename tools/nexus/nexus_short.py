"""Which short runs may go to a Mac that is not ours, and what they can touch there (#1066).

nexus-queue.py asks before it lends a run, and nexus-away.py asks again on the other Mac before it starts one. Only
three kinds go, joined with &&: a typecheck, named tests, and a script of ours in tools/. Never free shell: the text is
taken apart into words here, and what runs there is put together again from those words, each one quoted.
"""
import re
import shlex

# A word is letters, digits and these signs. No $, `, *, ~, quotes or braces, so nothing in it means more than itself.
WORD = re.compile(r'[A-Za-z0-9_@%+=:,./ -]+')
STARTS = (('node',), ('node', '--test'), ('npx', 'tsx'), ('python3',), ('python3', '-I'))
TOOL = re.compile(r'tools/[A-Za-z0-9][A-Za-z0-9_./-]*\.(?:mjs|cjs|js|mts|ts|py)')


def stays_inside(word):
    """No word names a place outside the job's own checkout: no absolute path and no `..`."""
    return '..' not in re.split(r'[/=:, ]', word) and not re.search(r'(?:^|[=:, ])/', word) and not (word.startswith('-') and '/' in word.partition('=')[0])


def kind(words):
    """'typecheck', 'tests' or 'tool' for one command, or None when it is none of the three."""
    if not all(WORD.fullmatch(w) and stays_inside(w) for w in words):
        return None
    if words[:2] == ['npx', 'tsc'] or words == ['npm', 'run', 'typecheck']:
        return 'typecheck'
    if words[:3] == ['npx', 'vitest', 'run']:  # named: a bare `vitest run` or `tests/` is the whole suite
        return 'tests' if any(re.match(r'tests/[A-Za-z0-9]', w) for w in words[3:]) else None
    if any(words[:len(s)] == list(s) and len(words) > len(s) and TOOL.fullmatch(words[len(s)]) for s in STARTS):
        return 'tool'
    return None


def commands(text):
    """The commands of a run, each as a list of words, or None when any part of it may not go."""
    if not isinstance(text, str) or len(text) > 4000 or re.search(r'[\n\r\0]', text):
        return None
    lexer = shlex.shlex(text, posix=True, punctuation_chars=True)
    lexer.whitespace_split, lexer.commenters = True, ''
    try:
        words = list(lexer)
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
# and its own temporary folder; in the home folder it reads nothing but those, Node and our copy of the repository; it
# talks to this Mac only, and not to Docker or an SSH agent; it signals no process but its own; and it opens no browser
# and no app. Apple's python3 and git may live inside Xcode, so that one folder of /Applications stays open.
RULES = """(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath (param "TREE")) (subpath (param "OUT")) (subpath (param "TMP")) (subpath "/dev"))
(deny file-read-data (subpath (param "HOME")))
(allow file-read-data (subpath (param "TREE")) (subpath (param "OUT")) (subpath (param "TMP")) (subpath (param "NODE")) (subpath (string-append (param "HOME") "/mira")))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*") (subpath (param "TREE")) (subpath (param "TMP")) (literal "/private/var/run/mDNSResponder"))
(deny signal)
(allow signal (target same-sandbox))
(deny process-exec (subpath (param "HOME")) (subpath "/Applications") (subpath "/System/Applications") (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl"))
(allow process-exec (subpath (param "TREE")) (subpath (param "NODE")) (regex #"^/Applications/Xcode[^/]*[.]app/Contents/Developer/"))
"""


def held(parts, home, own):
    """One shell line that runs these commands inside RULES. `own` is a folder the worker made for this job alone.
    The checkout is the folder the line is run in, $NEXUS_OUT is set by nexus-capture.sh, and Node is found on PATH."""
    line = ' && '.join(shlex.join(part) for part in parts)
    settings = {'HOME': own, 'TMPDIR': own, 'npm_config_cache': f'{own}/npm', 'npm_config_update_notifier': 'false'}
    return ('NODE="$(dirname "$(dirname "$(command -v node)")")" && exec env ' + ' '.join(f'{k}={shlex.quote(v)}' for k, v in settings.items())
            + f' /usr/bin/sandbox-exec -D TREE="$(pwd -P)" -D OUT="$(cd "$NEXUS_OUT" && pwd -P)" -D NODE="$NODE" -D HOME={shlex.quote(home)} -D TMP={shlex.quote(own)}'
            + f' -p {shlex.quote(RULES)} /bin/bash -c {shlex.quote(line)}')
