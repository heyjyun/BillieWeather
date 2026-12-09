"""Adaptive sizing from detected cores/RAM; prints `export K="${K:-v}"` lines (explicit env always wins).

Budget: Production may use about a third of RAM and a third of the cores; the rest stays for the owner, Development
and agents on the same Mac.  python3 sizing.py [cores ram_gb]
"""
from __future__ import annotations

import sys


def size(cores: int, ram_gb: float) -> dict:
    cores = max(1, int(cores))
    ram_gb = max(1.0, float(ram_gb))
    rails_workers = max(1, min(3, cores // 4, int(ram_gb * 0.25 / 0.6)))
    id_workers = 2 if (cores >= 8 and ram_gb >= 12) else 1
    shared = int(min(1024, max(128, ram_gb * 1024 / 32)))            # MB; 16 GB -> 512 MB
    return {
        "WEB_CONCURRENCY": rails_workers,
        "RAILS_MAX_THREADS": 5,
        "IDENTITY_WORKERS": id_workers,
        "DB_POOL_MAX": 3,
        "PG_SHARED_BUFFERS_MB": shared,
        "PG_EFFECTIVE_CACHE_MB": int(ram_gb * 1024 / 4),
        "PG_WORK_MEM_MB": 8 if ram_gb >= 8 else 4,
        "PG_MAINTENANCE_WORK_MEM_MB": 128 if ram_gb >= 8 else 64,
        "PG_MAX_CONNECTIONS": 60,
    }


def detect():
    sys.path.insert(0, __file__.rsplit("/", 2)[0])
    from billie_prod import common
    hw = common.hardware()
    return hw["cores"], hw["ram_gb"] or 8


if __name__ == "__main__":
    if len(sys.argv) == 3:
        cores, ram = int(sys.argv[1]), float(sys.argv[2])
    else:
        cores, ram = detect()
    for k, v in size(cores, ram).items():
        print('export %s="${%s:-%s}"' % (k, k, v))
