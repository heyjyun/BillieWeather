"""Print the epoch second at which a Claude usage limit resets, parsed from CLI output.

Recognises "resets 1:50pm", "resets at 13:50", "resets 4am (America/Chicago)". Falls back to now+30 min.
A time earlier than now means tomorrow. Adds 2 minutes of slack.
"""
import re, sys, time, datetime as dt

def reset_epoch(text, now=None):
    now = now or dt.datetime.now()
    m = re.search(r"resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)?", text, re.I)
    if not m:
        return int(now.timestamp()) + 1800
    h, mi, ap = int(m.group(1)), int(m.group(2) or 0), (m.group(3) or "").lower()
    if ap == "pm" and h < 12: h += 12
    if ap == "am" and h == 12: h = 0
    t = now.replace(hour=h % 24, minute=mi, second=0, microsecond=0)
    if t <= now: t += dt.timedelta(days=1)
    return int(t.timestamp()) + 120

if __name__ == "__main__":
    print(reset_epoch(open(sys.argv[1], errors="replace").read()))
