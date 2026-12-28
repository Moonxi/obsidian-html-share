# SHARE-05：设置页全量配置项与已分享文档管理台

- **所属域**：`SHARE`
- **当前基线状态**：`GAP`（现有 6 项设置与已分享列表可用，但缺少 `enableMicroSounds` 开关、原地复制反馈与一键远端对账入口）
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 在 Obsidian 设置页集中提供清晰、零废话的全量插件配置与活跃分享总览管理台。
- 对标 Obsidian 原生 SettingTab 规范：每一项配置语义明确、即时生效，底部已分享文档列表支持快速复制、管理、打开/重绑与撤销。

## 2. 精确交互与状态定义
- **7 项核心配置（与 `HtmlShareSettings` 1:1 对齐）**：
  1. `endpointUrl`（文本）：分享服务地址，示例 `https://docs.example.com`。
  2. `apiToken`（密码框 + 「测试连接」按钮）：Bearer 密钥，点击测试连接依次探测 `/_health` 与 `/_api/shares/probe_auth_check/status` 并反馈结果。
  3. `autoSyncOnSave`（开关，默认 `true`）：保存时自动防抖同步。
  4. `embedShareIdInHtml`（开关，默认 `true`）：在 HTML 中写入 `<meta name="moonxi-share-id">`。
  5. `strictSandbox`（开关，默认 `false`）：严格沙箱模式，切换后立即调用 `refreshAllHtmlViews()`。
  6. `enableMicroSounds`（开关，默认 `true`，**新增**）：开启交互微拟音（代码实时合成），打开开关时可轻播一次 `playClick()` 供即时试听。
  7. `externalEditorCommand`（文本，选填）：外部编辑器命令或 macOS `.app` 路径，留空使用系统默认应用。
- **已分享文档管理台**：
  - 标题行附轻量「对账远端」按钮（触发 `SYNC-02` 远端 `GET /_api/shares` 双向对账并刷新列表）。
  - 列表项展示：文档路径、状态胶囊（`本地暂缺` / `口令保护` / `待补推`）、主分享链接及 `aliases` 自动跳转旧链列表。
  - 行操作按钮：「复制链接」（原地切换「已复制 ✓」2 秒回弹 + 轻叮拟音）、「管理」（打开 `ShareManageModal`，关闭后自动刷新列表）、「打开文档」（正常态）或「重新绑定」（`missingLocally` 态）、「撤销」（撤销后刷新列表）。

## 3. 涉及文件
- `plugin/src/settingsTab.ts`
- `plugin/src/types.ts`（已锁定）
- `plugin/src/main.ts`
- `plugin/src/microSounds.ts`
- `plugin/styles.css`

## 4. 性能/安全/零限制红线
- `apiToken` 输入框固定 `type="password"`，日志与列表中绝不明文回显。
- 设置项描述精炼为 1 行短语，零冗长废话。

## 5. 可追溯验收标准
1. 设置页完整渲染 7 项配置且每次改动均持久化至 `data.json`，重启后保持生效。
2. 切换 `enableMicroSounds` 即时控制全局微拟音启停；点击「测试连接」准确区分网络异常、401 Token 错误与连接正常。
3. 管理台准确展示所有活跃分享、状态徽章与远端对账后的 `aliases`，原地复制反馈与撤销刷新正常。
