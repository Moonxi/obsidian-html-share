# SYNC-01：内嵌固定链接标识写入与完整头部扫描（防大样式截断）

- **所属域**：`SYNC`
- **当前基线状态**：`FAIL`（实机缺陷：`manifestStore.ts` `EMBEDDED_ID_SCAN_BYTES = 8192` 仅读前 8 KB，真实大型自包含 HTML 常见 `10–30 KB` 内联 `<style>` 在 `<meta name="moonxi-share-id">` 之前，导致截断漏扫、丢失固定 ID 识别）
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 确保任意包含大段内联 `<style>` 或长 `<head>` 的真实工程 HTML 文档，在启动扫描与新建认领时 100% 准确识别 `<meta name="moonxi-share-id">`，零截断漏扫。
- 对标工业级静态扫描实践：按块渐进读取直至命中 `</head>` 或 `<body` 边界（安全上限如 `256 KB`），兼顾小文件 O(1) 低开销与大内联样式文档的完整覆盖。

## 2. 精确交互与状态定义
- **写入与清理（`htmlHelpers.ts`）**：
  - `embedShareIdIntoHtml(rawHtml, shareId)`：幂等写入 `<meta name="moonxi-share-id" content="...">`，优先插在 `<meta charset=...>` 之后（其次 `<head>` 之后），若已存在则原地更新并去重，忽略注释/`<script>`/`<style>`/`<pre>`/`<code>` 内伪标签。
  - `removeEmbeddedShareIdFromHtml(rawHtml)`：人工撤销时整行无痕移除，不留空行残留。
- **修复头部读取截断（`manifestStore.ts` `readEmbeddedShareIdFromDisk`）**：
  - 将固定 `8192` 字节单次截断改为**分块递增读取**（首块 `16 KB`，未命中且未遇到 `</head>`/`<body` 时继续读取，直至发现有效 `moonxi-share-id`、遇到 `</head>`/`<body` 边界或达到安全上限 `256 KB`）。
  - 注意 UTF-8 多字节字符切分边界：累积原始 `Buffer` 切片后统一 `toString("utf8")` 解析，避免中文注释跨块乱码。
  - 保留 `maxBytes` 可选参数供单测覆盖边界场景。
- **对账触发点**：`onload()`、`onLayoutReady()`、`onCreate()`、`onDelete()` 均走修复后的 `readEmbeddedShareIdFromDisk()` 与 `reconcileEmbeddedIds()`。

## 3. 涉及文件
- `plugin/src/manifestStore.ts`
- `plugin/src/htmlHelpers.ts`
- `tests/plugin.test.ts`

## 4. 性能/安全/零限制红线
- 对常规 HTML 文件（`<meta>` 在前 16 KB 内）首次读块即命中返回，不读入多 MB 正文（含 base64 图片），保证 Vault 扫描毫秒级完成。
- 必须安全处理 `>= 30 KB` 内联 `<style>` 位于 `<meta name="moonxi-share-id">` 之前的大型 HTML 文档。
- `fd` 必须在 `finally` 中严格关闭，防止文件描述符泄漏。

## 5. 可追溯验收标准
1. 构造 `<head>` 内含 `32 KB` 内联 `<style>` 后再放置 `<meta name="moonxi-share-id" content="doc-32k-test">` 的 HTML，调用 `readEmbeddedShareIdFromDisk()` 与 `reconcileEmbeddedIds()` 100% 准确识别。
2. 构造 `5 MB` 带 base64 大图的 HTML（`<meta>` 在顶部），扫描仅读取首块即退出，内存无峰值飙升。
3. `tests/plugin.test.ts` 新增 30KB+ 内联样式防截断回归用例并通过。
