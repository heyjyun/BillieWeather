"""Engine-neutral scoring. Every engine's output is first normalised to
pages[].lines[] = {text, box:[x0,y0,x1,y1], conf}; nothing below knows which engine produced it.

Definitions (also in README.md):
- reading-order text: lines grouped into visual rows by y-centre (same rule for every engine),
  rows top-to-bottom, lines in a row left-to-right, joined by one space; rows joined by newline.
- normalisation for CER/WER: NFKC, whitespace runs -> one space, spaces next to CJK removed.
- CER = Levenshtein(truth, ocr) / len(truth); WER the same on whitespace tokens.
- detection (non-geometric pages only): a truth segment is found when the OCR boxes cover >= 50 %
  of its tight ink box; an OCR box is correct when >= 50 % of it lies inside truth boxes padded by
  30 % of their height (OCR boxes are looser than ink boxes), or when it is a row-merged box that covers whole
  truth segments and is at most twice their height. Granularity-tolerant on purpose.
- reading order: fraction of truth-segment pairs (in truth order) whose OCR positions
  (engine's own line order, then x) are in the same order. Engine-native order, not the regrouped one.
- amounts: every printed amount in truth must be found among the amount tokens parsed from the
  OCR text with the same signed value (unsigned for debit/credit-column statements, where the sign
  comes from the column). Misses are classified: sign, decimal, digit substitution, dropped.
  currency-symbol errors are counted on amounts printed with a symbol whose value matched.
"""
import re
import unicodedata

from rapidfuzz.distance import Levenshtein

CJK = r"぀-ヿ㐀-鿿豈-﫿가-힯ᄀ-ᇿ㄰-㆏"
CJK_RE = re.compile(f"[{CJK}]")


def norm(text):
    t = unicodedata.normalize("NFKC", text)
    t = re.sub(r"\s+", " ", t).strip()
    t = re.sub(f"(?<=[{CJK}]) (?=\\S)|(?<=\\S) (?=[{CJK}])", "", t)
    return t


# ------------------------------------------------------------------ layout
def rows_of(lines):
    """Engine-neutral grouping of OCR lines into visual rows."""
    items = [l for l in lines if l["text"].strip()]
    items.sort(key=lambda l: (l["box"][1] + l["box"][3]) / 2)
    rows = []
    for l in items:
        cy = (l["box"][1] + l["box"][3]) / 2
        h = max(1.0, l["box"][3] - l["box"][1])
        if rows:
            r = rows[-1]
            if abs(cy - r["cy"]) <= 0.5 * max(h, r["h"]):
                r["items"].append(l)
                r["cy"] = sum((i["box"][1] + i["box"][3]) / 2 for i in r["items"]) / len(r["items"])
                r["h"] = max(r["h"], h)
                continue
        rows.append({"cy": cy, "h": h, "items": [l]})
    out = []
    for r in rows:
        r["items"].sort(key=lambda l: l["box"][0])
        out.append(r["items"])
    return out


def reading_text(pages):
    return "\n\n".join("\n".join(" ".join(l["text"] for l in row) for row in rows_of(p["lines"])) for p in pages)


def cer_wer(truth, ocr):
    t, o = norm(truth), norm(ocr)
    cer = Levenshtein.distance(t, o) / max(1, len(t))
    tw, ow = t.split(), o.split()
    wer = Levenshtein.distance(tw, ow) / max(1, len(tw))
    return cer, wer


# ------------------------------------------------------------------ detection & order
def _inter(a, b):
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    return w * h if w > 0 and h > 0 else 0.0


def _area(a):
    return max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])


def detection(truth_segments, lines):
    preds = [l["box"] for l in lines if l["text"].strip()]
    found = 0
    for s in truth_segments:
        a = _area(s["box"]) or 1
        if sum(_inter(s["box"], p) for p in preds) / a >= 0.5:
            found += 1
    padded = []
    for s in truth_segments:
        x0, y0, x1, y1 = s["box"]
        m = 0.3 * (y1 - y0)
        padded.append([x0 - m, y0 - m, x1 + m, y1 + m])
    correct = 0
    for p in preds:
        a = _area(p) or 1
        if min(1.0, sum(_inter(p, t) for t in padded) / a) >= 0.5:
            correct += 1
            continue
        # an engine that merges a whole visual row ("Iced Tea ........ 32.01") returns one wide box
        # that is mostly whitespace: correct when it covers whole truth segments and is no taller
        # than twice them (a page-sized false box is still wrong)
        covered = [s for s in truth_segments if _inter(p, s["box"]) >= 0.7 * (_area(s["box"]) or 1)]
        if covered and (p[3] - p[1]) <= 2 * max(s["box"][3] - s["box"][1] for s in covered):
            correct += 1
    return found, len(truth_segments), correct, len(preds)


def reading_order(truth_segments, lines):
    preds = [l for l in lines if l["text"].strip()]
    pos = []
    for s in truth_segments:  # already in truth order (row, x)
        best, bi = 0.0, None
        a = _area(s["box"]) or 1
        for i, l in enumerate(preds):
            v = _inter(s["box"], l["box"]) / a
            if v > best:
                best, bi = v, i
        if bi is not None and best >= 0.3:
            pos.append((bi, s["box"][0]))
    good = total = 0
    for i in range(len(pos)):
        for j in range(i + 1, len(pos)):
            if pos[i] == pos[j]:
                continue
            total += 1
            good += pos[i] < pos[j]
    return good, total


# ------------------------------------------------------------------ amounts
COMMA_DECIMAL = {"es", "de", "fr"}
SYMBOLS = ["NT$", "US$", "$", "€", "£", "¥", "₩", "元", "円", "원"]
NEG_CHARS = "-−－–"
AMOUNT_RE = re.compile(r"\d[\d.,'   ]*\d|\d")


def parse_number(s, lang):
    """Digits with separators -> Decimal string, or None."""
    s = s.strip().replace(" ", " ").replace(" ", " ").replace("'", "")
    ds = "," if lang in COMMA_DECIMAL else "."
    gs = "." if ds == "," else ","
    if lang == "fr":
        gs = " "
    s2 = s
    if " " in s2:
        if lang == "fr" and re.fullmatch(r"\d{1,3}( \d{3})+(,\d+)?", s2):
            s2 = s2.replace(" ", "")
        else:
            return None
    # decimal part: the decimal separator followed by 1-2 digits at the end
    m = re.fullmatch(r"(.*?)(?:%s(\d{1,2}))?" % re.escape(ds), s2)
    whole, frac = m.group(1), m.group(2)
    if whole == "":
        return None
    if lang == "fr":
        whole = whole.replace(".", "")  # tolerate
    groups = whole.split(gs) if gs != " " else [whole]
    if len(groups) > 1 and not (1 <= len(groups[0]) <= 3 and all(len(g) == 3 for g in groups[1:])):
        return None
    w = "".join(groups)
    if not w.isdigit():
        return None
    return w.lstrip("0") or "0", frac


def amount_tokens(text, lang):
    """All numeric tokens with sign/currency context, from normalised OCR text (line by line)."""
    out = []
    for line in unicodedata.normalize("NFKC", text).split("\n"):
        for m in AMOUNT_RE.finditer(line):
            raw = m.group(0).rstrip(" ")
            start, end = m.start(), m.start() + len(raw)
            p = parse_number(raw, lang)
            if p is None:
                # a space-joined run: try its pieces
                piece = r"\d{1,3}(?: \d{3})+(?:,\d{1,2})?(?!\d)|\d[\d.,']*\d|\d" if lang == "fr" else r"\d[\d.,']*\d|\d"
                for sub in re.finditer(piece, raw):
                    q = parse_number(sub.group(0), lang)
                    if q:
                        out.append(_token(line, start + sub.start(), start + sub.end(), q, lang))
                continue
            out.append(_token(line, start, end, p, lang))
    return [t for t in out if t]


def _token(line, start, end, parsed, lang):
    whole, frac = parsed
    if line[end:end + 1] in ("/", ":", "年", "月", "日") or (start > 0 and line[start - 1] in "/:"):
        return None  # part of a date or a time
    before, after = line[max(0, start - 5):start], line[end:end + 5]
    sym = None
    for s in SYMBOLS:
        if before.rstrip().endswith(s) or before.rstrip().endswith(s + "-") or after.lstrip().startswith(s):
            sym = s
            break
    if sym == "¥" and lang == "zh-Hans":
        sym = "¥"
    b = before
    if sym and b.rstrip(" ").endswith(sym):
        b = b.rstrip(" ")[: -len(sym)]
    neg = False
    # a minus directly attached to this number (or its symbol) and not glued to a previous number;
    # "12.30- 45.00" is the trailing minus of 12.30, "Lot 7 -310.74" is a leading minus
    leading = b.endswith(tuple(NEG_CHARS)) and not (len(b) >= 2 and (b[-2].isdigit() or b[-2] in ".,"))
    if not leading and not sym and len(b) >= 2 and b[-1].isalpha() and b[-1].isascii() and b[-2] in NEG_CHARS and not (len(b) >= 3 and (b[-3].isdigit() or b[-3].isalpha())):
        leading = True  # "-W1,325,800": a minus, then one letter standing where a currency symbol was misread
    if leading or (b.rstrip(" ").endswith("(") and after.lstrip(" " + "".join(SYMBOLS)).startswith(")")):
        neg = True
    a = after.lstrip(" ")
    if a[:1] and a[:1] in NEG_CHARS and not a[1:2].isdigit():
        neg = True
    if re.match(r"\s*DR\b", after):
        neg = True
    value = whole + ("." + frac if frac else "")
    return {"value": ("-" if neg else "") + value, "abs": value, "digits": whole + (frac or ""), "symbol": sym, "raw": line[max(0, start - 3):end + 3]}


def canon(v):
    """'-1234.50' -> Decimal-like canonical string for comparison."""
    from decimal import Decimal
    d = Decimal(v)
    return format(d.normalize(), "f") if d != 0 else "0"


def truth_symbol(printed):
    for s in SYMBOLS:
        if s in printed:
            return s
    return None


def amounts(truth_amounts, text, lang):
    toks = amount_tokens(text, lang)
    for t in toks:
        t["c"], t["ca"] = canon(t["value"]), canon(t["abs"])
    used = [False] * len(toks)
    res = {"total": 0, "exact": 0, "sign": 0, "decimal": 0, "digit": 0, "dropped": 0, "symbol_total": 0, "symbol_ok": 0, "misses": []}
    pending = []
    for ta in truth_amounts:
        res["total"] += 1
        by_col = ta.get("by_column")
        want = canon(ta["value"].lstrip("-")) if by_col else canon(ta["value"])
        hit = None
        for i, t in enumerate(toks):
            if not used[i] and (t["ca"] if by_col else t["c"]) == want:
                hit = i
                break
        if hit is None:
            pending.append(ta)
            continue
        used[hit] = True
        res["exact"] += 1
        sym = truth_symbol(ta["printed"])
        if sym:
            res["symbol_total"] += 1
            if toks[hit]["symbol"] == sym or (sym == "NT$" and toks[hit]["symbol"] == "$" and "NT" in toks[hit]["raw"]):
                res["symbol_ok"] += 1
            else:
                res["misses"].append({"printed": ta["printed"], "class": "currency_symbol", "ocr": toks[hit]["raw"]})
    for ta in pending:
        tabs = canon(ta["value"].lstrip("-"))
        tdig = re.sub(r"\D", "", ta["printed"].split(" ")[0] if False else re.sub(r"[^\d.,]", "", ta["printed"]))
        best, bi = None, None
        for i, t in enumerate(toks):
            if used[i]:
                continue
            if t["ca"] == tabs:
                best, bi = "sign", i
                break
        if bi is None:
            for i, t in enumerate(toks):
                if not used[i] and t["digits"].lstrip("0") == tdig.replace(".", "").replace(",", "").replace(" ", "").lstrip("0"):
                    best, bi = "decimal", i
                    break
        if bi is None:
            td = tdig.replace(".", "").replace(",", "")
            cand = [(Levenshtein.distance(td, t["digits"]), i) for i, t in enumerate(toks) if not used[i] and len(t["digits"]) >= max(1, len(td) - 2)]
            if cand:
                d, i = min(cand)
                if d <= max(1, len(td) // 4):
                    best, bi = "digit", i
        if bi is None:
            best = "dropped"
        else:
            used[bi] = True
        res[best] += 1
        res["misses"].append({"printed": ta["printed"], "class": best, "ocr": toks[bi]["raw"] if bi is not None else None})
    return res


# ------------------------------------------------------------------ fields
DATE_PATTERNS = {
    "en": (r"(\d{1,2})\s*/\s*(\d{1,2})\s*/\s*(\d{4})", "mdy"),
    "es": (r"(\d{1,2})\s*/\s*(\d{1,2})\s*/\s*(\d{4})", "dmy"),
    "fr": (r"(\d{1,2})\s*/\s*(\d{1,2})\s*/\s*(\d{4})", "dmy"),
    "de": (r"(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})", "dmy"),
    "zh-Hans": (r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", "ymd"),
    "zh-Hant": (r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", "ymd"),
    "ja": (r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", "ymd"),
    "ko": (r"(\d{4})\s*\.\s*(\d{1,2})\s*\.\s*(\d{1,2})", "ymd"),
}
SHORT_DATE = {"en": (r"^(\d{2})/(\d{2})\b", "md"), "es": (r"^(\d{2})/(\d{2})\b", "dm"), "fr": (r"^(\d{2})/(\d{2})\b", "dm"),
              "de": (r"^(\d{2})\.(\d{2})\.", "dm"), "zh-Hans": (r"^(\d{2})-(\d{2})\b", "md"), "zh-Hant": (r"^(\d{2})/(\d{2})\b", "md"),
              "ja": (r"^(\d{2})/(\d{2})\b", "md"), "ko": (r"^(\d{2})\.(\d{2})\b", "md")}

TOTAL_KEYWORDS = [  # priority order; generic financial words per language, not taken from truth
    r"closing balance", r"statement balance", r"current balance", r"total value", r"\btotal\b",
    r"saldo final", r"saldo del extracto", r"saldo actual", r"valor total",
    r"solde final", r"solde du relevé", r"solde actuel", r"valeur totale",
    r"endsaldo", r"rechnungsbetrag", r"aktueller kontostand", r"gesamtwert", r"\bsumme\b",
    r"期末余额", r"本期账单金额", r"当前余额", r"总资产", r"合计",
    r"期末餘額", r"本期帳單金額", r"目前餘額", r"總資產", r"總計",
    r"次月繰越", r"ご請求金額", r"現在の残高", r"資産合計", r"合計",
    r"차월 ?이월", r"청구 ?금액", r"현재 ?잔액", r"총 ?자산", r"합계",
]


def extract_fields(pages, lang):
    rows = [" ".join(l["text"] for l in row) for p in pages for row in rows_of(p["lines"])]
    nrows = [unicodedata.normalize("NFKC", r) for r in rows]
    merchant = next((r for r in nrows if len(re.findall(r"[^\W\d_]", r)) >= 3), None)
    pat, order = DATE_PATTERNS[lang]
    date = None
    for r in nrows:
        ms = list(re.finditer(pat, r))
        if ms:
            g = ms[-1].groups()
            y, m, d = {"mdy": (g[2], g[0], g[1]), "dmy": (g[2], g[1], g[0]), "ymd": g}[order]
            try:
                date = f"{int(y):04d}-{int(m):02d}-{int(d):02d}"
            except ValueError:
                date = None
            break
    text = "\n".join(nrows)
    counts = {}
    for code, pats in {"TWD": [r"NT\$"], "USD": [r"(?<!NT)\$", r"\bUSD\b"], "EUR": ["€", r"\bEUR\b"], "GBP": ["£"], "KRW": ["₩", "원", r"\bKRW\b"],
                       "CNY": ["元", r"\bCNY\b", r"\bRMB\b"] + (["¥"] if lang == "zh-Hans" else []), "JPY": ["円", r"\bJPY\b"] + (["¥"] if lang != "zh-Hans" else [])}.items():
        n = sum(len(re.findall(p, text)) for p in pats)
        if n:
            counts[code] = n
    currency = max(counts, key=counts.get) if counts else None
    total = None
    low = [r.lower() for r in nrows]
    for kw in TOTAL_KEYWORDS:
        idx = [i for i, r in enumerate(low) if re.search(kw, r)]
        if not idx:
            continue
        i = idx[-1]
        toks = amount_tokens(nrows[i], lang)
        toks = [t for t in toks if not re.fullmatch(r"\d{1,2}", t["abs"])]
        if not toks and i + 1 < len(nrows):
            toks = amount_tokens(nrows[i + 1], lang)
        if toks:
            total = canon(toks[-1]["value"])
        break
    return {"merchant": merchant, "date": date, "currency": currency, "total": total}


def squash(s):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", s or "")).casefold()


def field_scores(truth_fields, got):
    out = {}
    for k in ("merchant", "date", "currency", "total"):
        t = truth_fields.get(k)
        if t is None:
            continue
        g = got.get(k)
        if k == "merchant":
            out[k] = bool(g) and squash(g) == squash(t)
        elif k == "total":
            out[k] = g is not None and canon(g) == canon(t)
        else:
            out[k] = g == t
    return out


# ------------------------------------------------------------------ statement rows
def statement_rows(pages, lang, truth_rows, by_column):
    pat, order = SHORT_DATE[lang]
    found = []
    for p in pages:
        for row in rows_of(p["lines"]):
            text = unicodedata.normalize("NFKC", " ".join(l["text"] for l in row)).strip()
            m = re.match(pat, text)
            if not m:
                continue
            a, b = m.groups()
            mo, d = (a, b) if order == "md" else (b, a)
            toks = amount_tokens(text[m.end():], lang)
            toks = [t for t in toks if "." in t["value"] or "," in t["raw"] or len(t["abs"]) >= 3]
            if len(toks) >= 2:
                found.append({"md": f"{int(mo):02d}-{int(d):02d}", "amount": toks[-2], "balance": canon(toks[-1]["value"])})
    used = [False] * len(found)
    ok = 0
    for tr in truth_rows:
        md = tr["date"][5:]
        for i, f in enumerate(found):
            if used[i] or f["md"] != md or f["balance"] != canon(tr["balance"]):
                continue
            amt = canon(f["amount"]["abs"]) if by_column else canon(f["amount"]["value"])
            want = canon(tr["amount"].lstrip("-")) if by_column else canon(tr["amount"])
            if amt == want:
                used[i] = True
                ok += 1
                break
    return ok, len(truth_rows), len(found)
