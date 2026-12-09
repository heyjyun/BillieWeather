"""Strict KEY=VALUE parser for bin/run-service (defaults file and $BASE/secrets/*.env). Nothing is ever evaluated.

    python3 -I envfile.py [--defaults] FILE...

Writes NUL-separated KEY=VALUE records to stdout, then the sentinel record __BILLIE_ENV_OK__=1. On any syntax error
it writes the file name and line number (never a value) to stderr, emits no sentinel and exits 1, so run-service
refuses to start instead of running with half a configuration.

Accepted syntax (what `billie-production configure` writes, plus the defaults file):
    KEY=value            unquoted: no whitespace and none of  $ ` ; | & < > ( )
    KEY='literal'        single quotes, may span lines; 'a'\\''b' is a literal quote (POSIX shell quoting)
    KEY="text"           double quotes; \\" \\\\ \\$ \\` escapes; an unescaped $ or ` is rejected (no expansion)
    export KEY=...       the `export ` prefix is ignored;  # comments and blank lines are skipped
One assignment per line. --defaults: keys already in the environment (or set by an earlier file) are skipped.
Keys that would change how the shell or an interpreter loads code are ignored with a warning.
"""
from __future__ import annotations

import os
import re
import sys

KEY_RE = re.compile(r"(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)=")
DENY = {"BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS", "PS4", "IFS", "PATH", "CDPATH", "GLOBIGNORE", "PGPASSFILE",
        "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "RUBYOPT", "RUBYLIB", "PERL5OPT", "PERL5LIB", "NODE_OPTIONS",
        "UID", "EUID", "PPID", "HOME", "USER", "LOGNAME", "SHELL", "BILLIE_PROD_BASE"}
DENY_PREFIX = ("DYLD_", "LD_", "BASH_")
UNQUOTED_BAD = set("$`;|&<>()")


class ParseError(Exception):
    def __init__(self, line, msg):
        super().__init__("line %d: %s" % (line, msg))


def parse(text: str):
    """[(key, value, line)] or ParseError."""
    out = []
    i, n, line = 0, len(text), 1
    if "\0" in text:
        raise ParseError(1, "NUL byte")
    while i < n:
        ch = text[i]
        if ch in " \t\r":
            i += 1
            continue
        if ch == "\n":
            line += 1
            i += 1
            continue
        if ch == "#":
            j = text.find("\n", i)
            i = n if j < 0 else j
            continue
        m = KEY_RE.match(text, i)
        if not m:
            raise ParseError(line, "expected KEY=VALUE")
        key, start_line = m.group(1), line
        i = m.end()
        val = []
        while i < n and text[i] not in " \t\r\n":
            ch = text[i]
            if ch == "'":
                j = text.find("'", i + 1)
                if j < 0:
                    raise ParseError(start_line, "unterminated single quote")
                seg = text[i + 1:j]
                line += seg.count("\n")
                val.append(seg)
                i = j + 1
            elif ch == '"':
                i += 1
                while True:
                    if i >= n:
                        raise ParseError(start_line, "unterminated double quote")
                    c = text[i]
                    if c == '"':
                        i += 1
                        break
                    if c == "\\" and i + 1 < n and text[i + 1] in '\\"$`\n':
                        if text[i + 1] == "\n":
                            line += 1
                        else:
                            val.append(text[i + 1])
                        i += 2
                        continue
                    if c in "$`":
                        raise ParseError(line, "unescaped %r in double quotes (no expansion; use single quotes)" % c)
                    if c == "\n":
                        line += 1
                    val.append(c)
                    i += 1
            elif ch == "\\":
                if i + 1 >= n:
                    raise ParseError(line, "trailing backslash")
                if text[i + 1] == "\n":
                    line += 1
                else:
                    val.append(text[i + 1])
                i += 2
            elif ch in UNQUOTED_BAD:
                raise ParseError(line, "unquoted shell metacharacter %r (quote the value)" % ch)
            else:
                val.append(ch)
                i += 1
        while i < n and text[i] in " \t\r":
            i += 1
        if i < n and text[i] not in "\n#":
            raise ParseError(line, "one assignment per line (unquoted whitespace in the value?)")
        out.append((key, "".join(val), start_line))
    return out


def denied(key: str) -> bool:
    return key in DENY or key.startswith(DENY_PREFIX)


def main(argv) -> int:
    defaults = False
    if argv and argv[0] == "--defaults":
        defaults, argv = True, argv[1:]
    seen = set()
    records = []
    for f in argv:
        if not os.path.isfile(f):
            continue
        try:
            with open(f, encoding="utf-8") as fh:
                items = parse(fh.read())
        except (OSError, UnicodeDecodeError) as e:
            sys.stderr.write("envfile: %s: cannot read (%s)\n" % (f, type(e).__name__))
            return 1
        except ParseError as e:
            sys.stderr.write("envfile: %s: %s\n" % (f, e))
            return 1
        for key, val, ln in items:
            if denied(key):
                sys.stderr.write("envfile: %s line %d: %s ignored (not settable from a config file)\n" % (f, ln, key))
                continue
            if defaults and (key in os.environ or key in seen):
                continue
            seen.add(key)
            records.append("%s=%s" % (key, val))
    out = sys.stdout.buffer
    for r in records:
        out.write(r.encode("utf-8") + b"\0")
    out.write(b"__BILLIE_ENV_OK__=1\0")
    out.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
