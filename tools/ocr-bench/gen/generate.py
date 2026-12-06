#!/usr/bin/env python3
"""Deterministic generator of synthetic financial documents with exact ground truth.

    .venv/bin/python -I gen/generate.py --out fixtures [--seed 20261201] [--tiers clean,multilingual,degraded,complex]

Every document is invented (content.py). Each fixture is one or more PNG/JPEG page images plus,
for PDF fixtures, the PDF itself. truth.json maps fixture id -> {
  tier, kind, lang, degradation, number_format, theme, files: [page image paths],
  pages: [{width, height, geometric (bool), segments: [{text, box:[x0,y0,x1,y1], row, amount?}]}],
  text: reading-order text (rows joined by newline, segments within a row by one space),
  fields: {merchant, date (ISO), currency (ISO code), total (signed decimal string)},
  amounts: [{printed, value, currency}], rows: [{date, description, amount, balance}] (statements)
}
Boxes are tight ink boxes in pixels of the page image (top-left origin). For geometric
degradations (rotation, skew) boxes are the axis-aligned hull of the transformed box and
`geometric` is true: detection/reading-order metrics skip those pages.
"""
import argparse
import hashlib
import io
import json
import math
import os
import random
import sys
from decimal import Decimal

from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from content import CURRENCY, FALLBACK, FONTS, LANG, TICKERS  # noqa: E402

_font_cache = {}


def font(spec, size):
    key = (spec, size)
    if key not in _font_cache:
        _font_cache[key] = ImageFont.truetype(spec[0], size, index=spec[1])
    return _font_cache[key]


_glyph_cache = {}


def missing_glyph(f, ch):
    """True when the font has no glyph for ch (empty mask, or the same bitmap as an unassigned code point)."""
    if ch.isspace():
        return False
    key = (f.path, f.index, f.size, ch)
    if key not in _glyph_cache:
        mask = f.getmask(ch)
        notdef = f.getmask("\U000e0fff")
        _glyph_cache[key] = mask.getbbox() is None or (mask.size == notdef.size and bytes(mask) == bytes(notdef) and notdef.getbbox() is not None)
    return _glyph_cache[key]


# ---------------------------------------------------------------- money and dates
def fmt_number(minor, cur, grouping=True):
    sym, pos, dec, th, ds = CURRENCY[cur]
    units, frac = divmod(abs(minor), 10 ** dec) if dec else (abs(minor), 0)
    whole = f"{units:,}" if grouping else str(units)
    whole = whole.replace(",", th)
    return whole + (ds + f"{frac:0{dec}d}" if dec else "")


def value_str(minor, cur):
    dec = CURRENCY[cur][2]
    return str((Decimal(minor) / (10 ** dec)).quantize(Decimal(1) / (10 ** dec)) if dec else Decimal(minor))


def fmt_amount(minor, cur, symbol=True, neg="minus", plus=False):
    """Printed amount and its normalized signed value. neg: minus | paren | trail | crdr."""
    sym, pos, dec, th, ds = CURRENCY[cur]
    body = fmt_number(minor, cur)
    if symbol:
        body = f"{sym}{body}" if pos == "pre" else f"{body} {sym}"
    if minor < 0:
        text = {"minus": f"-{body}", "paren": f"({body})", "trail": f"{body}-", "crdr": f"{body} DR"}[neg]
    else:
        text = f"+{body}" if plus else (f"{body} CR" if neg == "crdr" else body)
    return text, value_str(minor, cur)


def iso_code(cur):
    return cur.split("_")[0]


def fmt_date(lang, y, m, d, short=False):
    return LANG[lang]["short" if short else "date"].format(y=y, m=m, d=d)


# ---------------------------------------------------------------- page with truth
class Page:
    def __init__(self, width, height, bg="white", fg="black"):
        self.image = Image.new("RGB", (width, height), bg)
        self.draw = ImageDraw.Draw(self.image)
        self.fg = fg
        self.segments = []
        self.row = 0

    def newrow(self):
        self.row += 1

    def text(self, x, y, s, f, anchor="la", fill=None, amount=None, field=None):
        if not s:
            return None
        if any(missing_glyph(f, ch) for ch in s):
            # the chosen font cannot draw every character (e.g. Songti SC Black has no ¥): the whole
            # run is drawn with Arial Unicode at the same size, so truth never names an invisible glyph
            f = font(FALLBACK, f.size)
            assert not any(missing_glyph(f, ch) for ch in s), s
        self.draw.text((x, y), s, font=f, fill=fill or self.fg, anchor=anchor)
        box = list(self.draw.textbbox((x, y), s, font=f, anchor=anchor))
        seg = {"text": s, "box": box, "row": self.row}
        if amount is not None:
            seg["amount"] = amount
        if field:
            seg["field"] = field
        self.segments.append(seg)
        return seg

    def crop_height(self, height):
        self.image = self.image.crop((0, 0, self.image.width, height))
        self.draw = ImageDraw.Draw(self.image)


def amount_seg(page, x, y, minor, cur, f, anchor="ra", symbol=True, neg="minus", plus=False, fill=None):
    text, value = fmt_amount(minor, cur, symbol, neg, plus)
    return page.text(x, y, text, f, anchor=anchor, fill=fill, amount={"value": value, "currency": iso_code(cur), "printed": text})


def pick_font(rng, lang, family):
    if lang in ("zh-Hans", "zh-Hant", "ja", "ko"):
        return rng.choice(FONTS[lang])
    return rng.choice(FONTS[family])


def random_date(rng):
    return 2026, rng.randint(1, 11), rng.randint(1, 28)


# ---------------------------------------------------------------- documents
def receipt(rng, lang, kind, neg="minus", fonts=None):
    L = LANG[lang]
    cur = L["currency"]
    dec = CURRENCY[cur][2]
    W = 640
    page = Page(W, 2400)
    family = fonts or rng.choice(["mono", "sans"])
    fbig = font(pick_font(rng, lang, family), 34)
    fspec = pick_font(rng, lang, family)
    f = font(fspec, 25)
    merchant = rng.choice(L[kind])
    y = 40
    page.text(W // 2, y, merchant, fbig, anchor="ma", field="merchant")
    y += 56
    for line in L["address"]:
        page.newrow(); page.text(W // 2, y, line, f, anchor="ma"); y += 36
    yy, mm, dd = random_date(rng)
    hh, mi = rng.randint(8, 21), rng.randint(0, 59)
    page.newrow()
    page.text(30, y + 14, f"{L['date_label']}: {fmt_date(lang, yy, mm, dd)}", f, field="date")
    page.text(W - 30, y + 14, f"{hh:02d}:{mi:02d}", f, anchor="ra")
    y += 50
    page.newrow(); page.text(30, y, f"{L['receipt_no']} {rng.randint(100000, 999999)}", f); y += 46
    page.draw.line((30, y, W - 30, y), fill="black", width=2); y += 18
    items = rng.sample(L[f"{kind}_items"], rng.randint(4, 7))
    scale = 1
    subtotal = 0
    for name in items:
        if dec == 2:
            price = rng.randint(99, 4999) if cur not in ("EUR_es", "EUR_de", "EUR_fr") else rng.randint(89, 2999)
        else:
            price = rng.randint(1, 60) * (100 if cur != "KRW" else 1000) if cur != "TWD" else rng.randint(2, 90) * 10
        qty = rng.choice([1, 1, 1, 2, 3])
        line = price * qty * scale
        subtotal += line
        page.newrow()
        label = f"{qty} x {name}" if qty > 1 else name
        page.text(30, y, label, f)
        amount_seg(page, W - 30, y, line, cur, f, symbol=False)
        y += 38
    if rng.random() < 0.5:
        disc = -max(1, subtotal // 20) if dec == 2 else -(subtotal // 20 // 10 * 10 or 10)
        subtotal += disc
        page.newrow(); page.text(30, y, {"en": "Coupon", "es": "Descuento", "fr": "Remise", "de": "Rabatt", "zh-Hans": "优惠", "zh-Hant": "折扣", "ja": "割引", "ko": "할인"}[lang], f)
        amount_seg(page, W - 30, y, disc, cur, f, symbol=False, neg=neg if neg != "crdr" else "minus")
        y += 38
    y += 10
    page.draw.line((30, y, W - 30, y), fill="black", width=1); y += 16
    tax = round(subtotal * (0.08 if lang == "en" else 0.1)) if dec == 2 else (round(subtotal * 0.1) // 10 * 10 if cur != "KRW" else round(subtotal * 0.1) // 100 * 100)
    tip = 0
    if kind == "restaurant" and lang in ("en",):
        tip = round(subtotal * 0.18)
    total = subtotal + tax + tip
    page.newrow(); page.text(30, y, L["subtotal"], f); amount_seg(page, W - 30, y, subtotal, cur, f); y += 38
    page.newrow(); page.text(30, y, L["tax"], f); amount_seg(page, W - 30, y, tax, cur, f); y += 38
    if tip:
        page.newrow(); page.text(30, y, L["tip"], f); amount_seg(page, W - 30, y, tip, cur, f); y += 38
    fb = font(fspec, 30)
    page.newrow(); page.text(30, y + 6, L["total"], fb); amount_seg(page, W - 30, y + 6, total, cur, fb); y += 56
    page.newrow(); page.text(30, y, L["paid"], f); y += 46
    page.newrow(); page.text(W // 2, y + 10, L["thanks"], f, anchor="ma"); y += 70
    page.crop_height(y + 30)
    fields = {"merchant": merchant, "date": f"{yy:04d}-{mm:02d}-{dd:02d}", "currency": iso_code(cur), "total": value_str(total, cur)}
    return [page], fields, []


def screen(rng, lang, kind, theme="light"):
    L = LANG[lang]
    cur = L["currency"]
    dec = CURRENCY[cur][2]
    W, H = 1170, 2532
    bg, fg, muted, card = (("#ffffff", "#111111", "#6b6b70", "#f2f2f7") if theme == "light" else ("#000000", "#f5f5f7", "#98989f", "#1c1c1e"))
    green, red = ("#1a7f37", "#c62828") if theme == "light" else ("#4cd964", "#ff6961")
    page = Page(W, H, bg=bg, fg=fg)
    fs = pick_font(rng, lang, "ui")
    f, fsm, fbig, fh = font(fs, 44), font(fs, 38), font(fs, 96), font(fs, 52)
    page.text(90, 40, "9:41", font(fs, 42))
    page.draw.rounded_rectangle((W - 170, 48, W - 80, 84), 8, outline=fg, width=3)
    page.draw.rectangle((W - 164, 54, W - 110, 78), fill=fg)
    bank = rng.choice(L["banks"])
    y = 170
    page.newrow(); page.text(70, y, bank, fh, field="merchant"); y += 110
    acct = {"bank": L["account"], "card": L["card"], "invest": L["invest"]}[kind]
    page.newrow(); page.text(70, y, f"{acct} ••{rng.randint(1000, 9999)}", fsm, fill=muted); y += 80
    unit = 10 ** dec if dec else (1000 if cur == "KRW" else 100 if cur == "JPY" else 10)
    yy, mm, dd = random_date(rng)
    fields = {"merchant": bank, "date": f"{yy:04d}-{mm:02d}-{dd:02d}", "currency": iso_code(cur)}
    page.newrow(); page.text(70, y, {"bank": L["balance"], "card": L["statement_balance"], "invest": L["total_value"]}[kind], fsm, fill=muted); y += 70
    balance = rng.randint(500, 250000) * unit // (1 if dec else 10)
    page.newrow(); amount_seg(page, 70, y, balance, cur, fbig, anchor="la"); y += 150
    fields["total"] = value_str(balance, cur)
    page.newrow(); page.text(70, y, fmt_date(lang, yy, mm, dd), fsm, fill=muted, field="date"); y += 90
    if kind == "bank":
        page.newrow(); page.text(70, y, L["available"], fsm, fill=muted); amount_seg(page, W - 70, y, balance - rng.randint(0, 50) * unit, cur, fsm); y += 90
    elif kind == "card":
        page.newrow(); page.text(70, y, L["minimum"], fsm, fill=muted); amount_seg(page, W - 70, y, max(unit, balance // 30), cur, fsm); y += 70
        page.newrow(); page.text(70, y, L["due"], fsm, fill=muted); page.text(W - 70, y, fmt_date(lang, yy, min(12, mm + 1), dd, short=True), fsm, anchor="ra"); y += 90
    else:
        change = rng.choice([-1, 1]) * rng.randint(100, 900000) * unit // 1000
        pct = abs(change) / balance * 100
        page.newrow(); page.text(70, y, L["day_change"], fsm, fill=muted)
        seg = amount_seg(page, W - 330, y, change, cur, fsm, plus=True, fill=green if change > 0 else red)
        page.text(W - 70, y, f"({'+' if change > 0 else '-'}{pct:.2f}%)", fsm, anchor="ra", fill=green if change > 0 else red)
        y += 90
    page.draw.rounded_rectangle((40, y, W - 40, H - 60), 36, fill=card)
    y += 40
    if kind == "invest":
        page.newrow(); page.text(80, y, L["holdings"], fh); y += 100
        cols = [(80, "la"), (520, "ra"), (800, "ra"), (W - 80, "ra")]
        page.newrow()
        for (x, a), t in zip(cols, L["cols_hold"]):
            page.text(x, y, t, fsm, anchor=a, fill=muted)
        y += 80
        for t in rng.sample(TICKERS, 7):
            shares = rng.randint(1, 400)
            price = rng.randint(500, 60000) * (unit // 100 if dec == 2 else max(1, unit // 10))
            page.newrow()
            page.text(80, y, t, f)
            page.text(520, y, f"{shares:,}".replace(",", CURRENCY[cur][3]), f, anchor="ra")
            amount_seg(page, 800, y, price, cur, f, symbol=False)
            amount_seg(page, W - 80, y, price * shares, cur, f, symbol=False)
            y += 92
    else:
        page.newrow(); page.text(80, y, L["recent"], fh); y += 110
        for i in range(8):
            desc = rng.choice(L["tx"])
            sign = 1 if any(k in desc for k in ("Payroll", "Deposit", "Refund", "Interest", "工资", "薪資", "Nómina", "給与", "급여", "Salaire", "Gehalt", "Ingreso", "Dépôt", "Gutschrift", "入金", "转入", "轉入", "利息", "Intereses", "Intérêts", "Zins", "이자", "환불", "退款", "返金", "Devolución", "Remboursement", "Erstattung")) else -1
            amt = sign * rng.randint(100, 25000) * (unit // 100 if dec == 2 else max(1, unit // 10))
            if kind == "card":
                amt = -amt  # card apps show purchases as positive and payments as negative
            dy, dm = rng.randint(1, 28), mm
            page.newrow()
            page.text(80, y, desc, f)
            amount_seg(page, W - 80, y, amt, cur, f, plus=amt > 0 and kind == "bank", fill=green if amt > 0 and kind == "bank" else fg)
            y += 58
            page.newrow(); page.text(80, y, fmt_date(lang, yy, dm, dy, short=True), fsm, fill=muted, field=None); y += 88
            if y > H - 200:
                break
    return [page], fields, []


STATEMENT_NEG = ["columns", "minus", "paren", "trail", "crdr"]


def statement_pages(rng, lang, neg="columns", n_pages=1, dpi=200, rows_per_page=16, fonts=None):
    """A4 statement at `dpi`. neg='columns' -> separate withdrawal/deposit columns, else a single
    signed Amount column using that negative style."""
    L = LANG[lang]
    cur = L["currency"]
    dec = CURRENCY[cur][2]
    W, H = int(8.27 * dpi), int(11.69 * dpi)
    s = dpi / 200
    fs = pick_font(rng, lang, fonts or rng.choice(["sans", "serif", "mono"]))
    f, fb, fh = font(fs, int(26 * s)), font(fs, int(30 * s)), font(fs, int(44 * s))
    bank = rng.choice(L["banks"])
    unit = 10 ** dec if dec else (1000 if cur == "KRW" else 100 if cur == "JPY" else 10)
    yy, mm = 2026, rng.randint(1, 10)
    balance = rng.randint(2000, 90000) * unit
    opening = balance
    acct = f"****{rng.randint(1000, 9999)}"
    total_rows = rows_per_page * n_pages
    days = sorted(rng.randint(1, 28) for _ in range(total_rows))
    truth_rows = []
    pages = []
    if neg == "columns":
        cols = [(int(110 * s), "la"), (int(330 * s), "la"), (int(1060 * s), "ra"), (int(1300 * s), "ra"), (W - int(110 * s), "ra")]
        headers = L["cols"]
    else:
        cols = [(int(110 * s), "la"), (int(330 * s), "la"), (int(1240 * s), "ra"), (W - int(110 * s), "ra")]
        headers = [L["cols"][0], L["cols"][1], {"en": "Amount", "es": "Importe", "fr": "Montant", "de": "Betrag", "zh-Hans": "金额", "zh-Hant": "金額", "ja": "金額", "ko": "금액"}[lang], L["cols"][4]]
    k = 0
    for p in range(n_pages):
        page = Page(W, H)
        y = int(90 * s)
        page.text(int(110 * s), y, bank, fh, field="merchant" if p == 0 else None); y += int(80 * s)
        page.newrow(); page.text(int(110 * s), y, L["statement"], fb)
        page.text(W - int(110 * s), y, f"{L['page']} {p + 1}/{n_pages}", f, anchor="ra"); y += int(56 * s)
        if p == 0:
            page.newrow(); page.text(int(110 * s), y, f"{L['holder']}: {L['holder_name']}", f); y += int(44 * s)
            page.newrow(); page.text(int(110 * s), y, f"{L['account_no']}: {acct}", f); y += int(44 * s)
            last = fmt_date(lang, yy, mm, 28)
            page.newrow(); page.text(int(110 * s), y, f"{L['period']}: {fmt_date(lang, yy, mm, 1)} - {last}", f, field="date"); y += int(44 * s)
            page.newrow(); page.text(int(110 * s), y, L["opening"], f); amount_seg(page, W - int(110 * s), y, opening, cur, f, symbol=False); y += int(60 * s)
        y += int(20 * s)
        page.newrow()
        for (x, a), t in zip(cols, headers):
            page.text(x, y, t, fb, anchor=a)
        y += int(50 * s)
        page.draw.line((int(100 * s), y - int(8 * s), W - int(100 * s), y - int(8 * s)), fill="black", width=max(1, int(2 * s)))
        for _ in range(rows_per_page):
            desc = L["tx"][k % len(L["tx"])] if rng.random() < 0.6 else rng.choice(L["tx"])
            incoming = any(t in desc for t in ("Payroll", "Deposit", "Refund", "Interest", "工资", "薪資", "Nómina", "給与", "급여", "Salaire", "Gehalt", "Ingreso", "Dépôt", "Gutschrift", "入金", "转入", "轉入", "利息", "Intereses", "Intérêts", "Zins", "이자", "환불", "退款", "返金", "Devolución", "Remboursement", "Erstattung", "振込入金", "모바일"))
            if dec == 2:
                amt = rng.randint(150, 300000) if incoming else -rng.randint(150, 60000)
            else:
                step = {"KRW": 100, "JPY": 10, "TWD": 1}[cur]
                amt = rng.randint(50, 30000) * step * (1 if incoming else -1) // (1 if incoming else 4)
            balance += amt
            day = days[k]
            dtext = fmt_date(lang, yy, mm, day, short=True)
            page.newrow()
            page.text(cols[0][0], y, dtext, f)
            page.text(cols[1][0], y, desc, f)
            if neg == "columns":
                amount_seg(page, cols[2 if amt < 0 else 3][0], y, abs(amt) if amt < 0 else amt, cur, f, symbol=False)
                page.segments[-1]["amount"]["value"] = value_str(amt, cur)  # signed by column
                page.segments[-1]["amount"]["by_column"] = True
                amount_seg(page, cols[4][0], y, balance, cur, f, symbol=False)
            else:
                amount_seg(page, cols[2][0], y, amt, cur, f, symbol=False, neg=neg)
                amount_seg(page, cols[3][0], y, balance, cur, f, symbol=False)
            truth_rows.append({"date": f"{yy:04d}-{mm:02d}-{day:02d}", "description": desc, "amount": value_str(amt, cur), "balance": value_str(balance, cur), "page": p + 1})
            y += int(48 * s)
            k += 1
        if p == n_pages - 1:
            y += int(20 * s)
            page.newrow(); page.text(int(110 * s), y, L["closing"], fb); amount_seg(page, W - int(110 * s), y, balance, cur, fb, symbol=True)
        pages.append(page)
    fields = {"merchant": bank, "date": f"{yy:04d}-{mm:02d}-28", "currency": iso_code(cur), "total": value_str(balance, cur)}
    return pages, fields, truth_rows


def table(rng, lang, fonts=None):
    """Dense financial table: monthly spending by category, many numeric columns, totals."""
    L = LANG[lang]
    cur = L["currency"]
    dec = CURRENCY[cur][2]
    W, H = 1600, 900
    page = Page(W, H)
    fs = pick_font(rng, lang, fonts or "sans")
    f, fb = font(fs, 24), font(fs, 28)
    unit = 10 ** dec if dec else (1000 if cur == "KRW" else 100 if cur == "JPY" else 10)
    title = {"en": "Monthly Spending Summary", "es": "Resumen de gastos mensuales", "fr": "Synthèse des dépenses mensuelles", "de": "Monatliche Ausgabenübersicht", "zh-Hans": "月度支出汇总", "zh-Hant": "月度支出彙總", "ja": "月別支出サマリー", "ko": "월별 지출 요약"}[lang]
    page.text(60, 40, title, font(fs, 36), field="merchant")
    months = [fmt_date(lang, 2026, m, 1, short=True)[:5] if lang not in ("zh-Hans", "zh-Hant", "ja") else f"{m}月" for m in (7, 8, 9, 10)]
    if lang == "ko":
        months = [f"{m}월" for m in (7, 8, 9, 10)]
    elif lang not in ("zh-Hans", "zh-Hant", "ja"):
        months = [f"2026-{m:02d}" for m in (7, 8, 9, 10)]
    xs = [60, 560, 760, 960, 1160, W - 60]
    y = 120
    page.newrow(); page.text(xs[0], y, {"en": "Category"}.get(lang, L["cols"][1]), fb)
    for x, mth in zip(xs[1:5], months):
        page.text(x + 150, y, mth, fb, anchor="ra")
    page.text(xs[5], y, L["total"], fb, anchor="ra")
    y += 56
    totals = [0] * 4
    cats = rng.sample(L["tx"], 9)
    for c in cats:
        page.newrow(); page.text(xs[0], y, c, f)
        row = 0
        for i, x in enumerate(xs[1:5]):
            v = rng.randint(1, 900) * unit // (1 if dec else 1)
            if dec == 2:
                v = rng.randint(100, 120000)
            if rng.random() < 0.08:
                v = -v
            totals[i] += v
            row += v
            amount_seg(page, x + 150, y, v, cur, f, symbol=False, neg="paren")
        amount_seg(page, xs[5], y, row, cur, f, symbol=False, neg="paren")
        y += 50
    page.draw.line((50, y, W - 50, y), fill="black", width=2); y += 14
    page.newrow(); page.text(xs[0], y, L["total"], fb)
    for i, x in enumerate(xs[1:5]):
        amount_seg(page, x + 150, y, totals[i], cur, fb, symbol=False, neg="paren")
    amount_seg(page, xs[5], y, sum(totals), cur, fb, symbol=True, neg="paren")
    page.crop_height(y + 70)
    fields = {"merchant": title, "date": None, "currency": iso_code(cur), "total": value_str(sum(totals), cur)}
    return [page], fields, []


# ---------------------------------------------------------------- degradations
def seeded_noise(size, sigma, rng):
    """Seeded Gaussian noise image (PIL's effect_noise is not seedable)."""
    import numpy as np
    w, h = size
    a = np.random.default_rng(rng.getrandbits(32)).normal(128, sigma, (h, w))
    return Image.fromarray(np.clip(a, 0, 255).astype("uint8"), "L")


def transform_boxes(page, fn, geometric=False):
    for seg in page.segments:
        x0, y0, x1, y1 = seg["box"]
        pts = [fn(x, y) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
        seg["box"] = [min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts)]
    if geometric:
        page.geometric = True


# Stage F A5 perspective: destination of the corners TL, TR, BR, BL as fractions of (w, h)
KEYSTONES = {
    "keystone": ((0.08, 0.0), (0.92, 0.0), (1.0, 1.0), (0.0, 1.0)),          # camera tilted up: top narrower
    "keystone-side": ((0.0, 0.07), (1.0, 0.0), (1.0, 1.0), (0.0, 0.93)),     # camera turned: left edge shorter
    "keystone-combo": ((0.06, 0.05), (0.97, 0.0), (1.0, 0.97), (0.0, 1.0)),  # both, plus a slight turn
}
CURVES = {"curve": 0.012, "curveheavy": 0.03}


def _homography(src, dst):
    """3x3 H with dst ~ H @ src for four point pairs."""
    import numpy as np
    a, b = [], []
    for (x, y), (u, v) in zip(src, dst):
        a.append([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.append(u)
        a.append([0, 0, 0, x, y, 1, -v * x, -v * y]); b.append(v)
    h = np.linalg.solve(np.array(a, dtype=float), np.array(b, dtype=float))
    return np.append(h, 1.0).reshape(3, 3)


def perspective(img, corners):
    w, h = img.size
    src = [(0, 0), (w, 0), (w, h), (0, h)]
    dst = [(fx * w, fy * h) for fx, fy in corners]
    inv = _homography(dst, src)  # PIL maps output pixels to input pixels
    out = img.transform((w, h), Image.PERSPECTIVE, tuple(inv.flatten()[:8] / inv[2, 2]), Image.BICUBIC, fillcolor="white")
    fwd = _homography(src, dst)

    def fn(x, y):
        u, v, s = fwd @ [x, y, 1.0]
        return (float(u / s), float(v / s))
    return out, fn


def curve(img, amp_fraction):
    """Bow: output(x, y) = input(x, y - a * sin(pi * x / w)), on a page taller by a; bilinear."""
    import numpy as np
    w, h = img.size
    a = amp_fraction * w
    nh = int(math.ceil(h + a))
    src = np.asarray(img.convert("RGB"), dtype=np.float32)
    xs = np.arange(w)
    shift = a * np.sin(np.pi * (xs + 0.5) / w)
    ys = np.arange(nh)[:, None] - shift[None, :]
    y0 = np.floor(ys).astype(int)
    t = (ys - y0)[..., None]
    valid0 = (y0 >= 0) & (y0 < h)
    valid1 = (y0 + 1 >= 0) & (y0 + 1 < h)
    cols = np.broadcast_to(xs[None, :], ys.shape)
    white = np.full(3, 255.0, dtype=np.float32)
    p0 = np.where(valid0[..., None], src[np.clip(y0, 0, h - 1), cols], white)
    p1 = np.where(valid1[..., None], src[np.clip(y0 + 1, 0, h - 1), cols], white)
    out = Image.fromarray(np.clip(np.rint(p0 * (1 - t) + p1 * t), 0, 255).astype("uint8"), "RGB")

    def fn(x, y):
        return (x, y + a * math.sin(math.pi * min(max(x, 0), w) / w))
    return out, fn


def degrade(page, kind, rng):
    img = page.image
    w, h = img.size
    if kind in ("rot90", "rot180", "rot270"):
        deg = int(kind[3:])
        img = img.rotate(-deg, expand=True)  # clockwise
        if deg == 90:
            transform_boxes(page, lambda x, y: (h - y, x), True)
        elif deg == 180:
            transform_boxes(page, lambda x, y: (w - x, h - y), True)
        else:
            transform_boxes(page, lambda x, y: (y, w - x), True)
    elif kind.startswith("skew"):
        deg = float(kind[4:])
        img = img.rotate(-deg, expand=True, fillcolor="white", resample=Image.BICUBIC)
        nw, nh = img.size
        a = math.radians(deg)
        cx, cy = w / 2, h / 2

        def fn(x, y):
            dx, dy = x - cx, y - cy
            return (dx * math.cos(a) - dy * math.sin(a) + nw / 2, dx * math.sin(a) + dy * math.cos(a) + nh / 2)
        transform_boxes(page, fn, True)
    elif kind == "blur":
        img = img.filter(ImageFilter.GaussianBlur(2.2))
    elif kind.startswith("blur"):
        # Stage F A4: other blur radii ("blur1.8", "blur2.6"); "blur" itself stays the main set's 2.2
        img = img.filter(ImageFilter.GaussianBlur(float(kind[4:])))
    elif kind in KEYSTONES:
        # Stage F A5: a camera photo of a flat page (perspective). The page corners move to the given
        # fractions of the page size; boxes are the hull of their transformed corners.
        img, fn = perspective(img, KEYSTONES[kind])
        transform_boxes(page, fn, True)
    elif kind in CURVES:
        # Stage F A5: a curled page or receipt: every column moves down by amp * sin(pi * x / w)
        # (a bow), so text lines become arcs. amp is a fraction of the page width.
        img, fn = curve(img, CURVES[kind])
        transform_boxes(page, fn, True)
    elif kind == "lowres":
        img = img.resize((w // 2, h // 2), Image.BILINEAR)
        transform_boxes(page, lambda x, y: (x / 2, y / 2))
    elif kind == "thermal":
        g = img.convert("L")
        fade = Image.linear_gradient("L").resize((w, h)).rotate(90, expand=False).resize((w, h))
        g = Image.eval(g, lambda v: 255 - int((255 - v) * 0.42))
        paper = Image.new("L", (w, h), 236)
        g = Image.composite(g, paper, Image.eval(fade, lambda v: 255 - v // 3))
        noise = seeded_noise((w, h), 14, rng).filter(ImageFilter.GaussianBlur(0.6))
        g = Image.blend(g, noise, 0.10)
        img = Image.merge("RGB", (g, g, Image.eval(g, lambda v: max(0, v - 6))))
    elif kind in ("faded", "fadedheavy"):
        # Stage F3: a low-contrast thermal receipt (worn print, greyish paper, uneven fade, sensor
        # noise and a slight blur). "fadedheavy" leaves about 12 % of the ink contrast.
        heavy = kind == "fadedheavy"
        paper_level = 222 if heavy else 228
        keep = 0.12 if heavy else 0.22
        # ink keeps `keep` of its contrast against greyish paper
        g = Image.eval(img.convert("L"), lambda v: int(paper_level - (255 - v) * keep * paper_level / 255))
        fade = Image.linear_gradient("L").resize((w, h))
        if rng.random() < 0.5:
            fade = fade.transpose(Image.FLIP_TOP_BOTTOM)
        lighter = Image.eval(g, lambda v: min(255, v + (14 if heavy else 10)))
        g = Image.composite(lighter, g, fade)
        noise = seeded_noise((w, h), 22 if heavy else 18, rng).filter(ImageFilter.GaussianBlur(0.7))
        g = Image.blend(g, noise, 0.12)
        g = g.filter(ImageFilter.GaussianBlur(0.8 if heavy else 0.6))
        img = Image.merge("RGB", (g, g, Image.eval(g, lambda v: max(0, v - 8))))
    elif kind == "crop":
        rows = sorted({s["row"] for s in page.segments})
        cut_row = rows[int(len(rows) * 0.72)]
        cut = min(s["box"][1] for s in page.segments if s["row"] == cut_row) - 6
        img = img.crop((0, 0, w, cut))
        page.segments = [s for s in page.segments if s["box"][3] <= cut]
        page.cropped = True
    elif kind == "damage":
        d = ImageDraw.Draw(img, "RGBA")
        y = int(h * rng.uniform(0.35, 0.6))
        d.line((0, y, w, y + rng.randint(-20, 20)), fill=(150, 150, 150, 160), width=5)
        cx, cy = int(w * rng.uniform(0.3, 0.7)), int(h * rng.uniform(0.2, 0.8))
        r = int(min(w, h) * 0.18)
        d.ellipse((cx - r, cy - r // 1.3, cx + r, cy + r // 1.3), fill=(150, 110, 60, 70))
        d.ellipse((cx - r // 2, cy - r // 3, cx + r // 2 + 20, cy + r // 3), outline=(120, 80, 40, 110), width=6)
    elif kind == "jpeg":
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=30)
        img = Image.open(io.BytesIO(buf.getvalue())).convert("RGB")
    elif kind == "scan":
        g = img.convert("L")
        g = Image.eval(g, lambda v: int(30 + v * 0.82))
        noise = seeded_noise((w, h), 25, rng)
        g = Image.blend(g, noise, 0.08)
        img = g.rotate(-0.6, expand=True, fillcolor=235, resample=Image.BICUBIC).convert("RGB")
        nw, nh = img.size
        a = math.radians(0.6)

        def fn(x, y):
            dx, dy = x - w / 2, y - h / 2
            return (dx * math.cos(a) - dy * math.sin(a) + nw / 2, dx * math.sin(a) + dy * math.cos(a) + nh / 2)
        transform_boxes(page, fn, True)
    elif kind == "background":
        pad = int(max(w, h) * 0.12)
        bw, bh = w + 2 * pad, h + 2 * pad
        base = seeded_noise((bw // 8, bh // 8), 60, rng).resize((bw, bh), Image.BICUBIC).convert("RGB")
        tint = Image.new("RGB", (bw, bh), rng.choice([(120, 84, 50), (60, 90, 120), (90, 110, 70)]))
        bgimg = Image.blend(base, tint, 0.65)
        d = ImageDraw.Draw(bgimg)
        for _ in range(25):
            x0, y0 = rng.randint(0, bw), rng.randint(0, bh)
            d.line((x0, y0, x0 + rng.randint(-400, 400), y0 + rng.randint(-60, 60)), fill=tuple(rng.randint(30, 200) for _ in range(3)), width=rng.randint(2, 8))
        d.text((20, 20), "", fill="white")
        shadow = Image.new("RGBA", (w, h), (0, 0, 0, 110))
        bgimg.paste(shadow, (pad + 18, pad + 22), shadow)
        bgimg = bgimg.filter(ImageFilter.GaussianBlur(1))
        bgimg.paste(img, (pad, pad))
        img = bgimg
        transform_boxes(page, lambda x, y: (x + pad, y + pad))
    else:
        raise ValueError(kind)
    page.image = img
    return page


# ---------------------------------------------------------------- PDFs
def write_pdf(pages, path, mixed_overlay=None):
    """Image-only PDF (one page per image, A4)."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas
    c = canvas.Canvas(path, pagesize=A4, invariant=1)
    for p in pages:
        buf = io.BytesIO()
        p.image.convert("L").save(buf, "JPEG", quality=80)  # a scanner's greyscale JPEG
        buf.seek(0)
        c.drawImage(ImageReader(buf), 0, 0, width=A4[0], height=A4[1])
        c.showPage()
    c.save()


def mixed_pdf(rng, lang, path):
    """Page with a vector text layer (bank letter + table) and an embedded receipt photo.
    Truth is computed in the 300-dpi raster space used by rasterize()."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen import canvas
    L = LANG[lang]
    cur = L["currency"]
    dpi = 300
    k = dpi / 72
    W, H = int(A4[0] * k), int(A4[1] * k)
    spec = (FONTS["sans"][1] if lang in ("en", "es", "fr", "de") else ("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", 0))  # Arial; Arial Unicode for CJK
    fname = "Bench" + ("Arial" if spec[0].endswith("/Arial.ttf") else "ArialUnicode")
    pdfmetrics.registerFont(TTFont(fname, spec[0]))  # re-registered per document
    truth_page = Page(W, H)  # used only for measuring boxes in raster space
    c = canvas.Canvas(path, pagesize=A4, invariant=1)
    c.setFont(fname, 1)

    def vtext(x_pt, y_top_pt, s, size, anchor="la", amount=None, field=None):
        fpx = font(spec, int(round(size * k)))
        x_px, y_px = x_pt * k, y_top_pt * k
        seg = truth_page.text(x_px, y_px, s, fpx, anchor=anchor, amount=amount, field=field)
        # same anchor semantics in PDF: baseline = top + ascent
        asc = fpx.getmetrics()[0] / k
        c.setFont(fname, size)
        draw_x = x_pt - (pdfmetrics.stringWidth(s, fname, size) if anchor[0] == "r" else 0)
        c.drawString(draw_x, A4[1] - y_top_pt - asc, s)
        return seg
    bank = rng.choice(L["banks"])
    vtext(50, 40, bank, 20, field="merchant")
    truth_page.newrow(); vtext(50, 75, L["statement"], 13)
    yy, mm = 2026, rng.randint(1, 10)
    truth_page.newrow(); vtext(50, 95, f"{L['period']}: {fmt_date(lang, yy, mm, 1)} - {fmt_date(lang, yy, mm, 28)}", 11, field="date")
    y = 130
    bal = rng.randint(20000, 900000)
    for i in range(6):
        amt = -rng.randint(150, 40000) if i % 3 else rng.randint(10000, 200000)
        bal += amt
        truth_page.newrow()
        vtext(50, y, fmt_date(lang, yy, mm, 3 + i * 4, short=True), 10)
        vtext(120, y, L["tx"][i * 2], 10)
        t, v = fmt_amount(amt, cur, symbol=False)
        vtext(420, y, t, 10, anchor="ra", amount={"value": v, "currency": iso_code(cur), "printed": t})
        t, v = fmt_amount(bal, cur, symbol=False)
        vtext(545, y, t, 10, anchor="ra", amount={"value": v, "currency": iso_code(cur), "printed": t})
        y += 18
    # embedded receipt image (photographed): placed below the table, scaled
    pages, rfields, _ = receipt(rng, lang, "grocery")
    rp = pages[0]
    degrade(rp, "jpeg", rng)
    place_x_pt, place_y_pt, width_pt = 60, y + 30, 220
    sc = width_pt / rp.image.width
    height_pt = rp.image.height * sc
    if place_y_pt + height_pt > A4[1] - 40:
        width_pt = width_pt * (A4[1] - 40 - place_y_pt) / height_pt
        sc = width_pt / rp.image.width
        height_pt = rp.image.height * sc
    buf = io.BytesIO()
    rp.image.save(buf, "JPEG", quality=85)
    buf.seek(0)
    c.drawImage(ImageReader(buf), place_x_pt, A4[1] - place_y_pt - height_pt, width=width_pt, height=height_pt)
    c.showPage()
    c.save()
    base_row = truth_page.row + 1
    for seg in rp.segments:
        x0, y0, x1, y1 = seg["box"]
        s = dict(seg)
        s["box"] = [(place_x_pt + x0 * sc) * k, (place_y_pt + y0 * sc) * k, (place_x_pt + x1 * sc) * k, (place_y_pt + y1 * sc) * k]
        s["row"] = base_row + seg["row"]
        s.pop("field", None)
        truth_page.segments.append(s)
    fields = {"merchant": bank, "date": f"{yy:04d}-{mm:02d}-28", "currency": iso_code(cur), "total": None}
    return truth_page, fields


def rasterize(pdf_path, dpi):
    import pypdfium2 as pdfium
    doc = pdfium.PdfDocument(pdf_path)
    out = []
    for i in range(len(doc)):
        bitmap = doc[i].render(scale=dpi / 72)
        out.append(bitmap.to_pil().convert("RGB"))
    doc.close()
    return out


# ---------------------------------------------------------------- truth assembly
def page_truth(page):
    segs = sorted(page.segments, key=lambda s: (s["row"], s["box"][0]))
    rows = {}
    for s in segs:
        rows.setdefault(s["row"], []).append(s["text"])
    w, h = page.image.size
    return {"width": w, "height": h, "geometric": bool(getattr(page, "geometric", False)), "cropped": bool(getattr(page, "cropped", False)),
            "segments": [{k: (([round(v, 1) for v in s[k]]) if k == "box" else s[k]) for k in s} for s in segs],
            "text": "\n".join(" ".join(t) for _, t in sorted(rows.items()))}


def save(page, path, fmt):
    if fmt == "jpg":
        page.image.save(path, "JPEG", quality=88)
    else:
        page.image.save(path, "PNG", optimize=True)


# ---------------------------------------------------------------- catalogue
LANGS_OTHER = ["zh-Hans", "zh-Hant", "es", "ja", "ko", "fr", "de"]


def catalogue():
    """(id, tier, builder-args). Ordered and deterministic."""
    items = []
    # clean (English)
    for kind in ("retail", "restaurant", "grocery"):
        for i, neg in enumerate(["minus", "paren"]):
            items.append((f"en-receipt-{kind}-{i + 1}", "clean", dict(doc="receipt", lang="en", kind=kind, neg=neg)))
    for kind in ("bank", "card", "invest"):
        for theme in ("light", "dark"):
            items.append((f"en-screen-{kind}-{theme}", "clean", dict(doc="screen", lang="en", kind=kind, theme=theme)))
    for neg in STATEMENT_NEG:
        items.append((f"en-statement-{neg}", "clean", dict(doc="statement", lang="en", neg=neg)))
    items.append(("en-table-1", "clean", dict(doc="table", lang="en")))
    # multilingual (clean renders)
    for lang in LANGS_OTHER:
        items.append((f"{lang}-receipt-grocery", "multilingual", dict(doc="receipt", lang=lang, kind="grocery")))
        items.append((f"{lang}-receipt-restaurant", "multilingual", dict(doc="receipt", lang=lang, kind="restaurant")))
        items.append((f"{lang}-screen-bank-light", "multilingual", dict(doc="screen", lang=lang, kind="bank", theme="light")))
        items.append((f"{lang}-screen-card-dark", "multilingual", dict(doc="screen", lang=lang, kind="card", theme="dark")))
        items.append((f"{lang}-statement", "multilingual", dict(doc="statement", lang=lang, neg="columns")))
    # degraded: each degradation is its own labelled sub-tier
    bases = [
        ("en-receipt-retail", dict(doc="receipt", lang="en", kind="retail")),
        ("en-receipt-grocery", dict(doc="receipt", lang="en", kind="grocery")),
        ("en-screen-bank", dict(doc="screen", lang="en", kind="bank", theme="light")),
        ("en-statement", dict(doc="statement", lang="en", neg="minus")),
        ("zh-Hans-receipt", dict(doc="receipt", lang="zh-Hans", kind="grocery")),
        ("es-receipt", dict(doc="receipt", lang="es", kind="restaurant")),
    ]
    for deg in ("rot90", "rot180", "skew3", "blur", "lowres", "thermal", "crop", "damage", "jpeg"):
        for bid, args in bases:
            if deg == "thermal" and args["doc"] != "receipt":
                continue
            if deg == "lowres" and args["doc"] == "screen":
                pass
            items.append((f"{bid}-{deg}", "degraded", dict(args, degradation=deg)))
    items.append(("en-statement-scan", "degraded", dict(doc="statement", lang="en", neg="columns", degradation="scan")))
    items.append(("zh-Hant-statement-scan", "degraded", dict(doc="statement", lang="zh-Hant", neg="columns", degradation="scan")))
    # complex
    for bid, args in bases[:2] + bases[4:]:
        items.append((f"{bid}-background", "complex", dict(args, degradation="background")))
    items.append(("en-receipt-serif", "complex", dict(doc="receipt", lang="en", kind="retail", fonts="serif")))
    items.append(("en-statement-mono", "complex", dict(doc="statement", lang="en", neg="trail", fonts="mono")))
    items.append(("en-statement-pdf-2p", "complex", dict(doc="statement_pdf", lang="en", neg="crdr", pages=2)))
    items.append(("de-statement-pdf-2p", "complex", dict(doc="statement_pdf", lang="de", neg="minus", pages=2)))
    items.append(("en-mixed-pdf", "complex", dict(doc="mixed_pdf", lang="en")))
    items.append(("ja-mixed-pdf", "complex", dict(doc="mixed_pdf", lang="ja")))
    for lang in ("en", "de", "zh-Hans", "ja"):
        items.append((f"{lang}-table", "complex" if lang != "en" else "complex", dict(doc="table", lang=lang)))
    return items


def catalogue_f3():
    """Stage F3 stress set (tier "stress"): quarter turns the main set lacks (270), other skew angles
    and directions, and low-contrast thermal receipts. Separate ids, so the 121-document set is unchanged."""
    items = []
    rot = [
        ("en-statement-rot270", dict(doc="statement", lang="en", neg="minus", degradation="rot270")),
        ("en-statement-crdr-rot90", dict(doc="statement", lang="en", neg="crdr", degradation="rot90")),
        ("de-statement-rot180", dict(doc="statement", lang="de", neg="columns", degradation="rot180")),
        ("en-receipt-retail-rot270", dict(doc="receipt", lang="en", kind="retail", degradation="rot270")),
        ("zh-Hans-receipt-rot270", dict(doc="receipt", lang="zh-Hans", kind="grocery", degradation="rot270")),
        ("es-receipt-rot270", dict(doc="receipt", lang="es", kind="restaurant", degradation="rot270")),
        ("en-screen-bank-rot270", dict(doc="screen", lang="en", kind="bank", theme="light", degradation="rot270")),
    ]
    skew = [
        ("en-statement-skew-2", dict(doc="statement", lang="en", neg="minus", degradation="skew-2")),
        ("en-statement-skew5", dict(doc="statement", lang="en", neg="paren", degradation="skew5")),
        ("en-statement-skew8", dict(doc="statement", lang="en", neg="columns", degradation="skew8")),
        ("fr-statement-skew-4", dict(doc="statement", lang="fr", neg="columns", degradation="skew-4")),
        ("en-receipt-retail-skew5", dict(doc="receipt", lang="en", kind="retail", degradation="skew5")),
        ("zh-Hans-receipt-skew-4", dict(doc="receipt", lang="zh-Hans", kind="grocery", degradation="skew-4")),
    ]
    faded = []
    for deg in ("faded", "fadedheavy"):
        for bid, args in (("en-receipt-retail", dict(doc="receipt", lang="en", kind="retail")),
                          ("en-receipt-grocery", dict(doc="receipt", lang="en", kind="grocery")),
                          ("en-receipt-restaurant", dict(doc="receipt", lang="en", kind="restaurant", neg="paren")),
                          ("zh-Hans-receipt", dict(doc="receipt", lang="zh-Hans", kind="grocery")),
                          ("ja-receipt", dict(doc="receipt", lang="ja", kind="restaurant")),
                          ("es-receipt", dict(doc="receipt", lang="es", kind="restaurant"))):
            faded.append((f"{bid}-{deg}", dict(args, degradation=deg)))
    for item_id, args in rot + skew + faded:
        items.append((item_id, "stress", args))
    return items


def catalogue_a():
    """Stage F Agent A set (tier "stressA"): blur radii around the main set's 2.2 (A4) and camera
    perspective / curled pages (A5). Separate ids and output directory; the other sets are unchanged."""
    items = []
    blur_bases = [
        ("en-statement", dict(doc="statement", lang="en", neg="minus")),
        ("en-statement-paren", dict(doc="statement", lang="en", neg="paren")),
        ("de-statement", dict(doc="statement", lang="de", neg="columns")),
        ("fr-statement", dict(doc="statement", lang="fr", neg="columns")),
        ("en-receipt-retail", dict(doc="receipt", lang="en", kind="retail")),
        ("es-receipt", dict(doc="receipt", lang="es", kind="restaurant")),
    ]
    for deg in ("blur1.8", "blur2.6"):
        for bid, args in blur_bases:
            items.append((f"{bid}-{deg}", "stressA", dict(args, degradation=deg)))
    geo_bases = [
        ("en-statement", dict(doc="statement", lang="en", neg="minus")),
        ("de-statement", dict(doc="statement", lang="de", neg="columns")),
        ("en-receipt-retail", dict(doc="receipt", lang="en", kind="retail")),
        ("en-receipt-grocery", dict(doc="receipt", lang="en", kind="grocery")),
        ("zh-Hans-receipt", dict(doc="receipt", lang="zh-Hans", kind="grocery")),
    ]
    for deg in ("keystone", "keystone-side", "keystone-combo", "curve", "curveheavy"):
        for bid, args in geo_bases:
            items.append((f"{bid}-{deg}", "stressA", dict(args, degradation=deg)))
    return items


NUMBER_FORMAT = {"en": "1,234.56", "zh-Hans": "1,234.56", "zh-Hant": "1,234 (no decimals)", "ja": "1,234 (no decimals)", "ko": "1,234 (no decimals)",
                 "es": "1.234,56", "de": "1.234,56", "fr": "1 234,56"}


def build(item_id, tier, args, seed, out):
    rng = random.Random(f"{seed}:{item_id}")
    doc, lang = args["doc"], args["lang"]
    rows = []
    pdf = None
    if doc == "receipt":
        pages, fields, rows = receipt(rng, lang, args["kind"], neg=args.get("neg", "minus"), fonts=args.get("fonts"))
    elif doc == "screen":
        pages, fields, rows = screen(rng, lang, args["kind"], args.get("theme", "light"))
    elif doc == "statement":
        pages, fields, rows = statement_pages(rng, lang, neg=args.get("neg", "columns"), fonts=args.get("fonts"))
    elif doc == "table":
        pages, fields, rows = table(rng, lang)
    elif doc == "statement_pdf":
        pages, fields, rows = statement_pages(rng, lang, neg=args["neg"], n_pages=args["pages"], dpi=200)
        for p in pages:
            degrade(p, "scan", rng)
        pdf = f"{item_id}.pdf"
        write_pdf(pages, os.path.join(out, pdf))
        # Engines read the PDF rasterised by PDFium at 300 dpi (the app renders scanned PDFs at ~300 dpi).
        rasters = rasterize(os.path.join(out, pdf), 300)
        for p, r in zip(pages, rasters):
            sx, sy = r.width / p.image.width, r.height / p.image.height
            transform_boxes(p, lambda x, y, sx=sx, sy=sy: (x * sx, y * sy))
            p.image = r
    elif doc == "mixed_pdf":
        pdf = f"{item_id}.pdf"
        tp, fields = mixed_pdf(rng, lang, os.path.join(out, pdf))
        r = rasterize(os.path.join(out, pdf), 300)[0]
        tp.image = r
        pages = [tp]
    else:
        raise ValueError(doc)
    deg = args.get("degradation")
    if deg and doc != "statement_pdf":
        for p in pages:
            degrade(p, deg, rng)
    files = []
    fmt = "jpg" if deg in ("jpeg", "background", "scan") or doc in ("statement_pdf", "mixed_pdf") else "png"
    for i, p in enumerate(pages):
        name = f"{item_id}.png" if len(pages) == 1 and fmt == "png" else f"{item_id}.p{i + 1}.{fmt}" if len(pages) > 1 else f"{item_id}.{fmt}"
        save(p, os.path.join(out, name), fmt)
        files.append(name)
    pts = [page_truth(p) for p in pages]
    amounts = [dict(s["amount"]) for pt in pts for s in pt["segments"] if "amount" in s]
    if deg == "crop":
        fields = dict(fields)
        kept = {a["value"] for a in amounts}
        if fields.get("total") not in kept:
            fields["total"] = None  # the total was cut off
        printed = " ".join(s["text"] for pt in pts for s in pt["segments"])
        if not any(sym in printed for sym in ("$", "€", "£", "¥", "₩", "元", "円", "원")):
            fields["currency"] = None  # no currency marker left on the page
    return item_id, {
        "tier": tier, "kind": doc if doc not in ("receipt", "screen") else f"{doc}_{args['kind']}", "lang": lang,
        "degradation": deg or "none", "theme": args.get("theme"), "number_format": NUMBER_FORMAT[lang],
        "negative_style": args.get("neg"), "files": files, "pdf": pdf,
        "pages": pts, "text": "\n\n".join(p["text"] for p in pts), "fields": fields, "amounts": amounts,
        "rows": [r for r in rows if not (deg == "crop")] if rows else [],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "fixtures"))
    ap.add_argument("--seed", default="20261201")
    ap.add_argument("--tiers", default="clean,multilingual,degraded,complex")
    ap.add_argument("--only", default="")
    ap.add_argument("--catalogue", default="main", choices=["main", "f3", "a"], help="f3: the Stage F3 stress set (tier stress); a: the Stage F Agent A set (tier stressA)")
    a = ap.parse_args()
    if a.catalogue == "f3" and a.tiers == "clean,multilingual,degraded,complex":
        a.tiers = "stress"
    if a.catalogue == "a" and a.tiers == "clean,multilingual,degraded,complex":
        a.tiers = "stressA"
    os.makedirs(a.out, exist_ok=True)
    tiers = set(a.tiers.split(","))
    truth = {}
    for item_id, tier, args in {"f3": catalogue_f3, "a": catalogue_a}.get(a.catalogue, catalogue)():
        if tier not in tiers or (a.only and a.only not in item_id):
            continue
        k, v = build(item_id, tier, args, a.seed, a.out)
        truth[k] = v
    manifest = {}
    for k, v in truth.items():
        for name in v["files"] + ([v["pdf"]] if v["pdf"] else []):
            with open(os.path.join(a.out, name), "rb") as fh:
                manifest[name] = hashlib.sha256(fh.read()).hexdigest()
    with open(os.path.join(a.out, "truth.json"), "w", encoding="utf-8") as fh:
        json.dump({"seed": a.seed, "generator": "tools/ocr-bench/gen/generate.py", "documents": truth}, fh, ensure_ascii=False, indent=1, sort_keys=True)
    with open(os.path.join(a.out, "manifest.sha256.json"), "w") as fh:
        json.dump(manifest, fh, indent=1, sort_keys=True)
    print(f"{len(truth)} documents, {len(manifest)} files -> {a.out}")


if __name__ == "__main__":
    main()
