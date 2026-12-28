# `moonxi-html-share` 全功能逐点 SOTA 规格与 v0.1.2 核销台账

- **范围**：覆盖 `VIEW`（阅读与编辑）、`SHARE`（分享交互与视觉拟音）、`SYNC`（防丢链与性能引擎）、`CLOUD`（Worker 公网与安全）4 大域，共 **18** 项功能点，逐按钮、逐状态、逐设置项零遗漏。
- **G0 基线 → v0.1.2 核销进展**：G0 基线为 `PASS` 5 项 / `GAP` 7 项 / `FAIL` 6 项；v0.1.1 清零 Obsidian 官方审查 Error 并接入 GitHub Artifact Attestations；v0.1.2（`minAppVersion: "1.8.7"`）新增 `HtmlFileView.onPaneMenu` 支持面板顶部右侧 `•••` 更多选项菜单与右键标签页菜单、统一仓库根目录可复现字节一致构建 `main.js`、通过 `overrides` 升级间接依赖 `minimatch`、并将 `settingsTab.ts` 剩余 3 处 `this.display()` 整页重绘全部替换为局部 `renderSharedRows` 刷新，压绿 Obsidian Scorecard 全部剩余 Warning / Recommendation。全部 **18 / 18** 项均已完成实现并纳入核销台账（严格区分「实机/浏览器交互验收」「线上 HTTPS E2E」「自动化单测/静态门禁」，零幻觉、零越级宣称）。
- **共享类型契约**：已锁定 `plugin/src/types.ts`（`enableMicroSounds`、`SyncShareResult.skipped`、`RemoteReconcileResult`、`RemoteShareStatus.aliases`），双端 `tsc --noEmit` 退出码 `0`。

## 0. v0.1.2 核验汇总与未覆盖项透明声明

### 0.1 已核实证据汇总
1. **自动化质量门禁（实测通过）**
   - `worker` 与 `plugin` 双端 `tsc --noEmit`：0 错误。
   - `eslint . --max-warnings=0`（`eslint-plugin-obsidianmd@0.6.0`）：**0 errors / 0 warnings**（`isDesktopOnly: false`，0 `node:*` 导入，0 `require("electron")`，0 硬编码 `.obsidian`，0 `this.display()` 递归调用，严格英文 Sentence Case）。
   - `esbuild` 可复现构建：标准 `build` 脚本输出仓库根目录 `main.js`（`platform: "browser"`，与 GitHub Release 工作流执行同一构建入口），根目录 `manifest.json` / `styles.css` 与 `plugin/` 字节一致。
   - `bun test`：**24 pass / 0 fail**（`tests/plugin.test.ts` 14 用例 + `tests/worker.test.ts` 10 用例，新增 `HtmlFileView.onPaneMenu` 对 `more-options` 与 `tab-header` 双来源及中英双语菜单回归单测）。
2. **云端生产部署与线上 HTTPS E2E（实测通过）**
   - Cloudflare Worker `moonxi-html-share` 已部署至生产环境（`deployed production Worker`，示例站点 `https://docs.example.com`）。
   - 线上 HTTPS E2E 实测通过：`CLOUD-01` 公开 HTML 温和注入 `og:title`、`304` 协商、`PATCH /meta` 修改标题使 ETag 失效返回 `200`；`CLOUD-02` 口令页 HTTP `401` 零标题泄露、`X-Robots-Tag: noindex`、`Cache-Control: no-store`；临时测试分享清理后确认 `404`。
   - 浏览器可视化实测通过：访问临时口令分享路由 `/s/tmp-verify-gate/`，确认磨砂居中卡片与通用标题「受保护的文档」（零泄露原文档敏感标题），提交口令成功解锁展示原文，随后删除并确认 `404`。
3. **本机 Obsidian `1.16.2` 桌面实机交互验收（实测通过）**
   - 覆盖 1.26 MB 真实大型 HTML 文档渲染与页内关键词搜索、`ShareManageModal` 完整交互与截图复验、`接管已有链接` 面板展开、启动自动对账清理历史幽灵条目、点击状态胶囊触发 SHA-256 哈希短路去重，以及重启后清单持久化核验；v0.1.2 针对实机 DevTools 定位的 `FileView.onPaneMenu` 未触发 `file-menu` 导致顶部 `•••` 按钮无响应问题完成覆写闭环。

### 0.2 明确未覆盖项（如实声明）
- **iOS / Android Obsidian Mobile 真机运行态：`UNVERIFIED`**。代码层已清零全部 `node:*` / `electron` 依赖、`isDesktopOnly: false`、`platform: "browser"` 且 `eslint-plugin-obsidianmd` 0 错误 0 警告，但尚未在物理手机 Obsidian Mobile 上安装实跑。
- **桌面端局部未单独点击/截图复核项**：`VIEW-04`（外链与相对链接本次实机未额外点击）、`VIEW-05`（顶栏打印按钮实机可见，缩放快捷键与打印动作未单独实机触发）、`SHARE-05`（Obsidian 设置标签页本次未单独截图，待用户手点复核）。上述条目均已通过自动化单测/静态门禁，并在下表如实降级标注核验级别。

## 1. 全功能总表（v0.1.2 核销台账）

| ID | 名称 | 所属域 | v0.1.2 实施状态 | 规格文档链接 | 核验级别与状态 | 核验依据摘要 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| VIEW-01 | HTML 同源预览渲染、热重载与视图自愈 | VIEW | DONE | [VIEW-01-preview-render-and-self-heal.md](item-specs/view/VIEW-01-preview-render-and-self-heal.md) | 桌面实机交互验收 PASS + 自动化门禁 PASS | Obsidian `1.16.2` Stacked Tabs 实机清晰完整渲染 1.26 MB 真实大型 HTML 文档，无白屏，顶栏 5 枚原生操作图标正常；v0.1.2 新增 `HtmlFileView.onPaneMenu` 支持 `•••` 更多选项与右键标签菜单；双端 `tsc` / `eslint` / `bun test` 全过。 |
| VIEW-02 | 源码编辑模式与外部编辑器联动 | VIEW | DONE | [VIEW-02-source-editor-and-external-open.md](item-specs/view/VIEW-02-source-editor-and-external-open.md) | 桌面实机可见 PASS + 自动化单测/静态门禁 PASS | Obsidian `1.16.2` 顶栏「默认应用打开」「切换源码编辑」按钮及 `•••` 面板菜单切换项完备；`Platform.isDesktopApp` 保护与单测/静态门禁通过（移动端真机 `UNVERIFIED`）。 |
| VIEW-03 | 页内查找（Cmd+F / Ctrl+F，预览与源码双模式） | VIEW | DONE | [VIEW-03-in-page-find.md](item-specs/view/VIEW-03-in-page-find.md) | 桌面实机交互验收 PASS + 自动化门禁 PASS | 浮动磨砂 `findBar` 默认完全隐藏（零常驻横栏）；触发后输入关键词搜索显示 `2 / 13` 并在 1.26 MB 预览 iframe 内橙/黄双色高亮，按 `Esc` 干净清除高亮并收起。 |
| VIEW-04 | 外链安全拦截与同库相对链接跳转 | VIEW | DONE | [VIEW-04-link-interception-and-vault-nav.md](item-specs/view/VIEW-04-link-interception-and-vault-nav.md) | 自动化单测/静态审计 PASS（桌面未额外点测） | 代码与静态审计确认 `http`/`https`/`mailto` 外链系统打开、`data:`/`blob:`/`javascript:`/`about:` 拦截 `preventDefault()`、同库相对链接库内打开；本次实机未额外点击外链。 |
| VIEW-05 | 阅读器缩放（Cmd+= / Cmd+- / Cmd+0）与打印/导出 PDF | VIEW | DONE | [VIEW-05-zoom-and-print-export.md](item-specs/view/VIEW-05-zoom-and-print-export.md) | 桌面实机可见 + 单测/类型/Lint PASS | 顶栏「打印或导出 PDF」按钮实机可见，v0.1.2 `•••` 更多选项菜单补齐放大/缩小/重置缩放/重新加载/打印入口并通过 `onPaneMenu` 单测；缩放快捷键（`Cmd+=`/`-`/`0`）与瞬态缩放胶囊代码及 CSS 已通过 `tsc` 与 `eslint` 检查。 |
| SHARE-01 | 一键分享乐观剪贴板写入与多入口触发 | SHARE | DONE | [SHARE-01-optimistic-one-click-share.md](item-specs/share/SHARE-01-optimistic-one-click-share.md) | 桌面实机命令核验 PASS + 自动化单测 PASS | Obsidian `1.16.2` 命令面板实机确认插件命令全部注册，v0.1.2 `onPaneMenu` 联动 `file-menu` 使 `•••` 与标签页右键直接展示分享菜单项；乐观剪贴板与 `inFlightPublishes`/`inFlightEnsures` 防重入锁通过 `bun test` 单测。 |
| SHARE-02 | ShareManageModal 极简重构与一键随机安全口令 | SHARE | DONE | [SHARE-02-manage-modal-ux-and-password-gen.md](item-specs/share/SHARE-02-manage-modal-ux-and-password-gen.md) | 桌面实机交互验收 PASS + 回归单测 PASS | 实机截图验收 `ShareManageModal`：零冗余解释文案、顶部绿色 `● 已同步 · 2 天前` 胶囊（已修复首次打开误显 `● 同步中` 的真实 Bug 并复验通过）、`复制链接 → 已复制 ✓` 原地反馈、`公开链接 / 口令保护` 分段切换、随机强口令生成（`已生成强口令并复制`）、内联短链编辑（`https://docs.example.com` + `/s/<slug>`）、折叠式 `接管已有链接`、底部 `↗ old-al…` 旧链别名胶囊、二段式 `撤销分享`。 |
| SHARE-03 | 已有固定链接绑定与失联文件重绑弹窗 | SHARE | DONE | [SHARE-03-bind-and-rebind-modals.md](item-specs/share/SHARE-03-bind-and-rebind-modals.md) | 桌面实机交互验收 PASS + 自动化单测 PASS | 实机展开 `接管已有链接` 面板与候选下拉框确认正常；防丢链状态机通过 `bun test` 单测。 |
| SHARE-04 | 240Hz+ 连续微动效与 Web Audio API 实时合成微拟音 | SHARE | DONE | [SHARE-04-motion-and-micro-sounds.md](item-specs/share/SHARE-04-motion-and-micro-sounds.md) | 桌面实机可视化验收 PASS + 自动化单测/静态 PASS | 实机截图确认弹窗与浮动查找栏磨砂动效质感；`MicroSoundEngine` 通过无头环境单测；`styles.css` 合规实现 240Hz+ GPU 合成属性与 `prefers-reduced-motion`。 |
| SHARE-05 | 设置页全量配置项与已分享文档管理台 | SHARE | DONE | [SHARE-05-settings-tab-and-shared-list.md](item-specs/share/SHARE-05-settings-tab-and-shared-list.md) | 自动化单测/静态门禁 PASS（桌面设置页待手点复核） | `settingsTab.ts` 通过 `eslint-plugin-obsidianmd`（0 错 0 警），v0.1.2 彻底消除全部 3 处 `this.display()` 整页重绘，改用 `renderSharedRows` 局部刷新并联动 `searchWrap.toggle` 保持滚动位置；Obsidian 设置标签页本次未单独截图，待用户手点复核。 |
| SYNC-01 | 内嵌固定链接标识写入与完整头部扫描（防大样式截断） | SYNC | DONE | [SYNC-01-embedded-id-full-head-scan.md](item-specs/sync/SYNC-01-embedded-id-full-head-scan.md) | 自动化单测 PASS + 桌面实机启动核验 PASS | 36 KB `<style>` 后置 `<meta name="moonxi-share-id">` 完整头部扫描单测通过 + 本机 Vault 启动内嵌 ID 校验通过。 |
| SYNC-02 | 远端 D1 别名与幽灵条目启动双向对账 | SYNC | DONE | [SYNC-02-remote-alias-reconciliation.md](item-specs/sync/SYNC-02-remote-alias-reconciliation.md) | 桌面实机启动自动对账 PASS + 自动化单测 PASS | 单测通过 + 本机 Obsidian 启动实机自动对账生效（`share-manifest.json` 自动清理历史幽灵条目 `old-alias-1` / `old-alias-2` 并同步至对应活跃文档 `aliases`）。 |
| SYNC-03 | 内容 SHA-256 哈希短路去重与离线防抖补推队列 | SYNC | DONE | [SYNC-03-hash-dedup-and-sync-queue.md](item-specs/sync/SYNC-03-hash-dedup-and-sync-queue.md) | 桌面实机交互验收 PASS + 回归单测 PASS | 单测通过（含 `ShareSyncQueue.isSyncing()` 未初始化槽位误判及 `kickWorker` 复位时序修复回归测试）+ 本机 Obsidian 实机点击 `● 已同步 · 2 天前` 触发 SHA-256 哈希短路跳过冗余上传并保持绿色已同步态。 |
| SYNC-04 | 防丢链铁律、文件生命周期自愈与原子持久化 | SYNC | DONE | [SYNC-04-anti-link-rot-lifecycle.md](item-specs/sync/SYNC-04-anti-link-rot-lifecycle.md) | 自动化单测 PASS + 桌面实机重启核验 PASS | 防丢链状态机与原子持久化单测通过 + Obsidian 重启后 `share-manifest.json` 清单完好。 |
| CLOUD-01 | 公网文档/静态资源流式分发与隐私安全 OpenGraph 卡片 | CLOUD | DONE | [CLOUD-01-public-serving-and-opengraph.md](item-specs/cloud/CLOUD-01-public-serving-and-opengraph.md) | 线上 HTTPS E2E PASS + 自动化单测 PASS | `deployed production Worker`（`https://docs.example.com`）实测公开 HTML 温和注入 `og:title`、`304` 协商、`PATCH /meta` 修改标题使 ETag 失效返回 `200`；Worker 全量单测通过。 |
| CLOUD-02 | 公网口令验证页质感精修与防泄露隐私门禁 | CLOUD | DONE | [CLOUD-02-password-gate-and-privacy-og.md](item-specs/cloud/CLOUD-02-password-gate-and-privacy-og.md) | 线上 HTTPS E2E PASS + 浏览器可视化验收 PASS + 单测 PASS | 线上实测口令页 HTTP `401` 零标题泄露、`X-Robots-Tag: noindex`、`Cache-Control: no-store`；浏览器访问临时口令分享路由 `/s/tmp-verify-gate/` 确认磨砂居中卡片与通用标题「受保护的文档」，提交口令解锁展示原文，随后删除并确认 `404`。 |
| CLOUD-03 | Worker 管理 API、D1 分片版本原子切换与别名管理 | CLOUD | DONE | [CLOUD-03-api-storage-and-alias-mgmt.md](item-specs/cloud/CLOUD-03-api-storage-and-alias-mgmt.md) | 线上 HTTPS E2E PASS + 自动化单测 PASS | Worker 全量单测（10 用例）+ `deployed production Worker`（`https://docs.example.com`）管理 API（含 `PATCH /meta`、临时分享清理后 `404`）实测通过。 |
| CLOUD-04 | 全局安全响应头、防爬虫隔离、路径穿越防护与 CORS | CLOUD | DONE | [CLOUD-04-security-headers-and-cors.md](item-specs/cloud/CLOUD-04-security-headers-and-cors.md) | 线上 HTTPS E2E PASS + 自动化单测 PASS | Worker 全量单测（10 用例）+ `deployed production Worker`（`https://docs.example.com`）全局安全响应头与 `X-Robots-Tag: noindex` / `Cache-Control: no-store` 实测通过。 |

## 2. 核验级别与判定标准

- **实机/浏览器交互验收 PASS**：在本机 Obsidian `1.16.2` 桌面客户端或真实浏览器中完成可观察的交互操作/截图核验。
- **线上 HTTPS E2E PASS**：针对已部署的 Cloudflare Worker 生产环境（`deployed production Worker`，示例站点 `https://docs.example.com`）执行真实 HTTPS 请求并核验响应状态码、响应头与正文，测试数据已清理确认 `404`。
- **自动化单测/静态门禁 PASS**：实测通过 `tsc --noEmit`（0 错）、`eslint . --max-warnings=0`（`eslint-plugin-obsidianmd@0.6.0`，0 错 0 警）、`esbuild` 根目录 `main.js` 可复现产物一致性校验与 `bun test`（24 pass / 0 fail）。
- **UNVERIFIED**：尚未在目标运行环境实跑（当前明确为 iOS / Android Obsidian Mobile 物理真机运行态）。

## 3. 代码边界与产物核对记录

- **共享锁定层**：`plugin/src/types.ts`（双端类型契约零错误）。
- **Stream A（阅读器 + 分享 UX/动效/拟音）**：`plugin/src/htmlView.ts`、`plugin/src/findBar.ts`、`plugin/src/shareModal.ts`、`plugin/src/settingsTab.ts`、`plugin/src/sound.ts`、`plugin/src/i18n.ts`、`plugin/styles.css`。
- **Stream B（防丢链引擎 + 性能同步 + Worker 公网）**：`plugin/src/manifestStore.ts`、`plugin/src/syncQueue.ts`、`plugin/src/provider.ts`、`plugin/src/htmlHelpers.ts`、`worker/src/passwordPage.ts`、`worker/src/index.ts`。
- **集成与交付产物**：`plugin/src/main.ts`、`tests/plugin.test.ts`（14 用例）、`tests/worker.test.ts`（10 用例）；打包产物为仓库根目录 `main.js`（`platform: "browser"`），根目录 `manifest.json` / `styles.css` 与 `plugin/` 字节一致。
