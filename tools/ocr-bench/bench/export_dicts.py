"""Writes each recogniser's character list (ONNX metadata 'character') to models/<model>.dict.txt for
the no-Python pipeline, and reports dictionary coverage of the symbols financial documents need.
    .venv/bin/python -I bench/export_dicts.py   -> results/dictionary_coverage.json"""
import json, os, unicodedata
import onnxruntime as ort
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
M = os.path.join(HERE, "models")
NEED = ["$", "€", "£", "¥", "￥", "₩", "円", "元", "원", "-", "−", "－", "(", ")", ",", ".", "%", "+", "/", ":", "#", "*", "•",
        "é", "è", "à", "ç", "ñ", "á", "í", "ó", "ú", "ü", "ö", "ä", "ß", "Œ", "œ", "É", "Ñ", "Ü", "¡", "¿", "°"]
report = {}
for f in sorted(os.listdir(M)):
    if "_rec_" not in f or not f.endswith(".onnx"):
        continue
    s = ort.InferenceSession(os.path.join(M, f), providers=["CPUExecutionProvider"])
    chars = s.get_modelmeta().custom_metadata_map["character"].splitlines()
    open(os.path.join(M, f[:-5] + ".dict.txt"), "w", encoding="utf-8").write("\n".join(chars))
    cs = set(chars)
    hangul = sum(1 for c in cs if "가" <= c <= "힯")
    kana = sum(1 for c in cs if "぀" <= c <= "ヿ")
    han = sum(1 for c in cs if "一" <= c <= "鿿")
    report[f] = {"size": len(chars), "missing": [c for c in NEED if c not in cs], "hangul": hangul, "kana": kana, "han": han,
                 "fullwidth_digits": any("０" <= c <= "９" for c in cs)}
    print(f, report[f])
json.dump(report, open(os.path.join(HERE, "results", "dictionary_coverage.json"), "w"), ensure_ascii=False, indent=1)
