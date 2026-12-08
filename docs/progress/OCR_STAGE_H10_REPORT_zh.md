# OCR 阶段 H10 报告：隐私与安全架构

日期：2026-12-08　分支：`ocr-h3-h10`　提交：`84f9e5aa`（文档、测试、一处修复）、`c47ca4fb`（引擎加固）
审查与测试：Sonnet 子代理；引擎修复与日志过滤修复：Fable

## 结论

完成了覆盖 OCR 全生命周期的威胁模型、对明文 `finance_receipts.ocr_text` 的审查与九步可回退保护方案、文档引擎的畸形输入与
模糊测试。发现一处高严重度问题（识别出的文字进入 Rails 请求日志）并已修复；发现引擎三处健壮性问题并已修复。
凡涉及 Production 数据、密钥或迁移的措施都只写成方案，未执行，等待所有者授权。

## 发现（按严重度）

| 级别 | 发现 | 状态 |
| --- | --- | --- |
| 高 | 收据识别文字以 `receipt.lines[].text` 和顶层 `text` 参数提交时不在 Rails `filter_parameters` 中，会明文进入请求日志（`config/initializers/filter_parameter_logging.rb`） | **已修复**：加入 `:lines` 和精确匹配的 `text`；用真实过滤器类在该列表上验证过；对应的 Rails 测试已扩展但**未能运行**（本机没有测试数据库） |
| 中 | `finance_receipts.ocr_text` 明文存储（写入点 `receipt_ingestion.rb:51-53`），而 `app/`、`lib/` 中没有任何代码读取它，只有写入和管理员账户迁移目录在用 | 方案第 2–5、9 步，需所有者授权（D-4） |
| 中 | 收据的查看、更新、文件、API 没有租户隔离测试 | 测试已写在方案第 8 步里，未加入代码库：本机无法运行 Rails 测试（D-6） |
| 低 | `ocr_text` 与 `extraction` 随管理员账户迁移传输（`official_account_sync/catalog.rb:32`） | 方案第 6 步 |
| 低 | 文档引擎没有输入规模上限；对不符合类型的识别结果会抛异常；长空白串导致平方级耗时 | **已修复**（`c47ca4fb`）：入口校验结构、压缩空白、超过 12 000 行拒绝分析 |
| 低 | 移动端插件对 base64 输入没有长度检查；ONNX worker 不在运行时重新校验模型哈希（构建时与 Service Worker 会校验）；收据接口的限流只按 IP；Tauri 文件权限依赖默认范围 | 记录，未改 |

没有发现把 OCR 文字或文件内容发送给任何外部 AI 提供方的路径：服务器端 AI 只读收据数量；客户端只在用户逐次预览后发送清洗过的
商户名（去掉数字和邮箱，最多 80 字符）。设备上没有图片临时文件（标准输入/IPC/base64）；服务器端用 `Tempfile.create` 块自动清理。

## 实际执行的验证

| 验证 | 结果 |
| --- | --- |
| 文档引擎模糊与畸形输入测试（种子 0x48313，61 个测试，522 次记录运行，四个入口 × 五种文档类型提示） | 通过；0 次抛出；0 次 `ledgerWriteAuthorized: true`；17 类病态正则输入在 2k–16k 字符下均为线性 |
| 日志检查（客户端、Rust、Swift、Kotlin、Rails） | 客户端与原生路径没有记录 OCR 内容；Rails 有上述一处，已修复 |
| 模型完整性 | `ocr-models/` 下 4 个文件与 `models.lock.json` 的 SHA-256 一致 |
| Tauri 命令面静态检查 | `ocr_recognize_image` 只接收字节，不接收路径，无路径穿越；大小限制 1 B–40 MB；被攻陷的 WebView 无法通过这些命令读盘 |
| `npm audit`（`clients/universal`） | 0 个漏洞 |
| Rails 租户隔离测试 | **未运行**：本机没有测试数据库（`NoDatabaseError`） |
| `cargo audit`、`bundler-audit` | **未运行**：未安装 |

## `ocr_text` 保护方案（`docs/architecture/ocr/OCR_TEXT_PROTECTION_PLAN.md`）

九步，按顺序，每步可单独回退；方案里给出了每一步的具体差异，但除第 1 步外都**没有应用**：

1. 日志过滤 `lines` 与 `text`（已应用）。2. 新行最小化存储。3. 存储开关，试用后默认关闭。4. 用 Active Record `encrypts`
加字段级加密，过渡期 `support_unencrypted_data`。5. 回填既有行。6. 从管理员迁移目录移除。7. 保留期与清理。
8. 租户隔离与日志测试。9. 最后可选：删除该列（不可逆，需备份）。

需要所有者授权的：任何 Production 部署；在 Cloud Run 上设置存储开关；在 Production 启用加密；回填既有行；保留期清理；删除列。

## 未完成

- 没有对 Production 做任何操作，也没有做破坏性测试。
- Rails 端的测试与第 2、3、4、6 步的代码未加入：没有本地测试数据库就无法验证，未经验证的 Rails 改动不应进入 `main`。
- 威胁模型基于代码阅读和合成数据，不是渗透测试。

文档：`docs/architecture/ocr/OCR_THREAT_MODEL.md`、`docs/architecture/ocr/OCR_TEXT_PROTECTION_PLAN.md`；
结果：`tools/ocr-bench/results/h10-security.json`。
