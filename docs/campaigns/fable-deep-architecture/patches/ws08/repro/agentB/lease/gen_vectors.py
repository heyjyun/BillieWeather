"""Writer = the agent's real jobs.py. Emits lease files + expectations inputs; verdicts are computed by the three verifiers."""
import json, os, random, sys, time
sys.path.insert(0, os.environ["REPO"] + "/ops/local-production/agent")
from billie_agent import jobs
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
random.seed(8)
now = 1_797_000_000.0
keys = [None, "k" * 32, "0123456789abcdef" * 4, "with space inside 0123456789abcdef0123", "ünïcødé-key-0123456789abcdef0123456789"]
vec = []
def add(name, doc, key, job_epoch, mode, t, mutate=None, verify_key="same"):
    p = os.path.join(out, "%03d.json" % len(vec))
    jobs.write_lease_file(p, doc)
    if mutate:
        d = json.load(open(p)); mutate(d); open(p, "w").write(json.dumps(d))
    vec.append({"name": name, "file": p, "key": key if verify_key == "same" else verify_key, "epoch": job_epoch, "mode": mode, "now": t})
for i in range(120):
    key = random.choice(keys); epoch = random.choice([0, 1, 7, 8, 2**40, 10**17])
    issued = now + random.choice([-120, -61, -60.001, -59.999, -30, -1, 0, 4.9, 5.1, 30])
    valid = issued + random.choice([-1, 0, 0.001, 20, 600, 899.999, 900.001, 5000])
    writable = random.choice([True, True, True, False])
    doc = jobs.lease_doc(epoch, writable, int(valid * 1000), int(issued * 1000), key.encode() if key else None)
    add("rand%d" % i, doc, key, random.choice([epoch, epoch, epoch + 1, max(0, epoch - 1)]), random.choice(["", "min"]), now + random.choice([0, 0, 10, 19.999, 20.001]))
good = lambda k=None, e=7: jobs.lease_doc(e, True, int((now + 30) * 1000), int(now * 1000), k.encode() if k else None)
add("ok-nokey", good(), None, 7, "", now)
add("ok-key", good("k" * 32), "k" * 32, 7, "", now)
add("wrong-key", good("k" * 32), None, 7, "", now, verify_key="j" * 32)
add("signed-file-but-verifier-has-no-key", good("k" * 32), None, 7, "", now, verify_key=None)
add("unsigned-file-verifier-has-key", good(), None, 7, "", now, verify_key="k" * 32)
add("tamper-epoch", good("k" * 32), "k" * 32, 8, "", now, lambda d: d.update(epoch=8))
add("tamper-valid", good("k" * 32), "k" * 32, 7, "", now, lambda d: d.update(valid_until_ms=d["valid_until_ms"] + 60000))
add("tamper-writable-nokey-resigned-false", good(), None, 7, "", now, lambda d: d.update(writable=False))
add("float-epoch", good(), None, 7, "", now, lambda d: d.update(epoch=7.0))
add("bool-epoch", good(e=1), None, 1, "", now, lambda d: d.update(epoch=True))
add("string-valid", good(), None, 7, "", now, lambda d: d.update(valid_until_ms=str(d["valid_until_ms"])))
add("writable-1", good(), None, 7, "", now, lambda d: d.update(writable=1))
add("sig-upper", good("k" * 32), "k" * 32, 7, "", now, lambda d: d.update(sig=d["sig"].upper()))
add("array", good(), None, 7, "", now, None)
open(vec[-1]["file"], "w").write("[1]")
add("empty", good(), None, 7, "", now, None); open(vec[-1]["file"], "w").write("")
add("min-mode-newer-lease", good("k" * 32, 9), "k" * 32, 7, "min", now)
add("min-mode-older-lease", good("k" * 32, 6), "k" * 32, 7, "min", now)
json.dump(vec, open(os.path.join(out, "vectors.json"), "w"))
print(len(vec), "vectors")
