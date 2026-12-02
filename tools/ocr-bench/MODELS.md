# Models

All weights are PaddleOCR models (Apache-2.0) in the ONNX export published by RapidAI for RapidOCR 3.10.0.
They are downloaded to `models/` (gitignored) by `bench/fetch_models.py`, which refuses a file whose SHA-256 differs.
Machine-readable copy: `models.lock.json`. Character lists: `models/<name>.dict.txt` (`bench/export_dicts.py`).

| File | Bytes | SHA-256 | URL |
| --- | ---: | --- | --- |
| `PP-OCRv6_det_small.onnx` | 9,929,594 | `090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f` | https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6/det/PP-OCRv6_det_small.onnx |
| `PP-OCRv6_det_tiny.onnx` | 1,829,618 | `f42c0fbd294d95eac1a550e131b277dac97462c8025fa4b6c3cec1b7894bd3d5` | https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6/det/PP-OCRv6_det_tiny.onnx |
| `PP-OCRv6_rec_small.onnx` | 21,234,383 | `6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884` | https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx |
| `PP-OCRv6_rec_tiny.onnx` | 4,489,813 | `e16e242de5937ad92609223f19bc2aff3727ee40b095f996907c24749bad251b` | https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6/rec/PP-OCRv6_rec_tiny.onnx |
| `ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx` | 1,018,508 | `54379ae5174d026780215fc748a7f31910dee36818e63d49e17dc598ecc82df7` | https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/cls/ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx |
| `ch_PP-OCRv5_det_mobile.onnx` | 4,819,576 | `4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae` | https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx |
| `ch_PP-OCRv5_rec_mobile.onnx` | 16,631,306 | `5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5` | https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile.onnx |
| `ch_ppocr_mobile_v2.0_cls_mobile.onnx` | 585,532 | `e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c` | https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx |
| `korean_PP-OCRv5_rec_mobile.onnx` | 13,488,748 | `cd6e2ea50f6943ca7271eb8c56a877a5a90720b7047fe9c41a2e541a25773c9b` | https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/korean_PP-OCRv5_rec_mobile.onnx |
| `latin_PP-OCRv5_rec_mobile.onnx` | 7,904,513 | `b20bd37c168a570f583afbc8cd7925603890efbcdc000a59e22c269d160b5f5a` | https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/latin_PP-OCRv5_rec_mobile.onnx |

## Dictionary coverage of financial symbols

A character absent from a recogniser's dictionary can never be output.

| Recogniser | Characters | Hangul | Kana | Missing (of $ € £ ¥ ￥ ₩ 円 元 원 − － ( ) , . % + and Latin accents) |
| --- | ---: | ---: | ---: | --- |
| `PP-OCRv6_rec_small.onnx` | 18,708 | 0 | 180 | 원 ¡ |
| `PP-OCRv6_rec_tiny.onnx` | 6,904 | 0 | 0 | 円 원 ¡ |
| `ch_PP-OCRv5_rec_mobile.onnx` | 18,383 | 2 | 180 | 원 Œ œ Ñ ¡ ¿ |
| `korean_PP-OCRv5_rec_mobile.onnx` | 11,945 | 11,172 | 0 | ￥ ₩ 円 元 － ß Œ œ |
| `latin_PP-OCRv5_rec_mobile.onnx` | 502 | 0 | 0 | ￥ ₩ 円 元 원 － |

Other runtimes (not model files): tesseract.js 7.0.0 + `@tesseract.js-data/{eng,chi_sim,chi_tra}` 4.0.0_best_int from `clients/universal/node_modules` (the app's copies); Apple Vision is part of macOS.
