"""Stand-in for services.d/job fx: records start/end; 'work' takes 6 s. Ignores nothing: default SIGTERM kills it."""
import os, sys, time
p = os.path.join(sys.argv[1], "job-runs.log")
open(p, "a").write("start %d %s epoch=%s\n" % (os.getpid(), os.environ["BILLIE_JOB_PERIOD"], os.environ["BILLIE_JOB_EPOCH"]))
time.sleep(float(os.environ.get("FAKE_JOB_S", "6")))
open(p, "a").write("end %d\n" % os.getpid())
