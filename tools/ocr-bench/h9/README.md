# H9: native ONNX Runtime performance (macOS / Apple Silicon only)

Standalone benchmark of the PP-OCRv6 small and tiny pipelines (detection + 0/180 classifier + recognition) on WASM
(onnxruntime-web 1.31.1 exactly as `clients/universal/src/services/ocr/onnx/ortRuntime.ts` configures it: 1 thread, no proxy)
against native onnxruntime-node 1.31.1 (CPU) and the Core ML execution provider. Synthetic fixtures only, one machine
(Apple M6, 12 cores, 16 GB, macOS 27.2.1), Node 24.15.0. Nothing here is wired into the app. Windows, Linux, iOS and
Android are NOT verified.

`pipeline.ts` is `runners/onnx.ts` with the pre/post-processing helpers copied unchanged and a class that takes a runtime,
session options and a recognition batch size, records every `session.run`, and checks a cancel flag between stages and batches.
`perf-runner.mjs` (built from `runners/perf.ts`) drives the shipped product Worker handler instead and is used as the reference arm
(`driver.mjs product`).

## Reproduce (from `tools/ocr-bench`, models in `models/`, `node_modules` installed as in `H5_ENGINES.md`)

```sh
export PATH=$HOME/.local/bin:$PATH
ln -sfn ../models h9/models; ln -sfn ../node_modules h9/node_modules       # the product runner finds models and wasm relative to its own directory
mise exec node@24.15.0 -- sh h9/build.sh                                   # esbuild bundles -> h9/build/ (gitignored)
cd h9
# 1. cold start, warm latency, stage split, peak RSS, text equality: one fresh process per arm and round, arms rotated, 5 rounds, 2 passes each
mise exec node@24.15.0 -- node driver.mjs cold --rounds 5
mise exec node@24.15.0 -- node driver.mjs cold --rounds 5 --arms node-small-t4-noarena,node-small-t1-noarena --out cold-extra.json
# 2/3. session options and recognition batch size: several arms in ONE process, arm order rotated per document, pass 0 discarded, 5 warm passes
for s in optlevel execmode batch-small batch-tiny; do mise exec node@24.15.0 -- node driver.mjs sweep $s --passes 6; done
# 4. Core ML: export real input tensors, then probe each model (node binding and Python), then the pipeline
mise exec node@24.15.0 -- node build/dump.mjs --files sample.json --out /tmp/h9dump
mise exec node@24.15.0 -- node coreml-driver.mjs /tmp/h9dump
../.venv/bin/python -I coreml_py.py /tmp/h9dump                             # run from tools/ocr-bench/h9
for s in coreml-small coreml-tiny; do mise exec node@24.15.0 -- node driver.mjs sweep $s --passes 3; done
# 5. memory over 210 documents (200 analysed)
mise exec node@24.15.0 -- node driver.mjs memory --arms node-small-t4,node-small-t4-noarena,node-small-t1,wasm-small-t1
# 6. session lifecycle
for b in node wasm; do mise exec node@24.15.0 -- node --expose-gc build/lifecycle.mjs --backend $b --config small --threads 4 --files sample.json > ../results/h9/lifecycle-$b-small.json; done
# 7. cancellation (the Worker part aborts the process, so every part runs in its own process)
for p in terminate cooperative sigkill; do mise exec node@24.15.0 -- node build/cancel.mjs --files sample.json --trials 20 --threads 4 --parts $p > ../results/h9/cancel-$p.json; done
for d in 50 150 300 600 1000 1500; do mise exec node@24.15.0 -- node build/cancel.mjs --files sample.json --parts worker --delay $d > ../results/h9/cancel-worker-$d.json 2> ../results/h9/cancel-worker-$d.err; done
../.venv/bin/python -I cancel_py.py /tmp/h9dump > ../results/h9/cancel_py.json
# graph-optimisation level: node counts of the optimised graph
mise exec node@24.15.0 -- node opt_nodes.mjs > ../results/h9/opt-graph-nodes.json
# shipped product pipeline (reference arm): wasm 1 thread vs native 1 and 3 threads
mise exec node@24.15.0 -- node driver.mjs product --rounds 5
mise exec node@24.15.0 -- node summarize.mjs                               # -> ../results/h9/summary.json
```

## Files

- `sample.json`: the 30 fixtures (12 receipts, 8 phone screenshots, 8 statement pages, 2 tables); paths relative to this directory.
- `pipeline.ts`, `bench.ts` (in-process runner), `driver.mjs` (process orchestration, `/usr/bin/time -l`, `uptime`), `lifecycle.ts`, `cancel.ts`, `dump.ts`.
- `coreml-session.mjs`, `coreml-driver.mjs`, `coreml_py.py`: Core ML probe (node binding and Python 1.32.0).
- `cancel_py.py`: in-run termination through `RunOptions.terminate` (Python binding; the node binding ignores the flag).
- `sweeps/*.json`: arm definitions of the sweeps. `summarize.mjs`: post-processing only.
- Raw results: `../results/h9/` (`cold.json`, `sweep-*.json`, `coreml*.json`, `memory.json`, `product.json`, `lifecycle-*.json`, `cancel*.json`, `texts/`, `summary.json`).
