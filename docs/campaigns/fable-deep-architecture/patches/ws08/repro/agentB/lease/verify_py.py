import json, os, sys
sys.path.insert(0, os.environ["REPO"] + "/services/identity-api")
from identity_api import job_guard
res = []
for v in json.load(open(sys.argv[1] + "/vectors.json")):
    env = {"BILLIE_JOB_EPOCH_MODE": v["mode"]}
    if v["key"]: env["BILLIE_JOB_LEASE_KEY"] = v["key"]
    try:
        job_guard.verify_lease(v["file"], v["epoch"], v["now"], env); res.append("ok")
    except job_guard.Refused as e:
        res.append(str(e))
json.dump(res, open(sys.argv[1] + "/py.json", "w"))
