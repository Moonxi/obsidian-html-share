# SHARE-04：240Hz+ 连续微动效与 Web Audio API 实时合成微拟音

- **所属域**：`SHARE`
- **当前基线状态**：`GAP`（当前 `styles.css` 无微动效定义，代码库无 Web Audio 实时合成微拟音模块）
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 为高频交互（弹窗展开、按钮按压、复制成功、发布完成、撤销确认）注入克制精致的触感与听觉反馈。
- 对标 macOS / Linear / Arc 旗舰动效与触觉反馈标准：仅使用 GPU 合成层属性（`transform`/`opacity`）实现 240Hz+ 零锁帧连续动效，零外置音频素材包，纯代码 Web Audio API 实时合成极轻微拟音。

## 2. 精确交互与状态定义
- **连续微动效（`plugin/styles.css`）**：
  - 弹窗展开：`.modal:has(.moonxi-share-modal)` 或 `.moonxi-share-modal` 从 `scale(0.95) translateY(4px); opacity: 0` 以弹簧曲线（如 `cubic-bezier(0.22, 1, 0.36, 1)`，180ms）平滑展开至 `scale(1) translateY(0); opacity: 1`。
  - 按钮微按压：`.moonxi-share-modal button:active:not(:disabled)` 缩放 `scale(0.97)`（80ms 快速响应，松开平滑回弹）。
  - 分段切换与渐进展开：口令区展开、主按钮「复制链接 → 已复制 ✓」状态切换、页内查找条/缩放角标显隐均采用轻盈过渡。
  - 无障碍降级：`@media (prefers-reduced-motion: reduce)` 下全面禁用缩放/位移动画与过渡时长（设为 `0.01ms`）。
- **Web Audio API 实时合成微拟音（新增 `plugin/src/microSounds.ts`）**：
  - **零外置素材**：纯 `AudioContext` + `OscillatorNode` + `GainNode` 指数包络实时合成。
  - **按需懒初始化**：仅在首次用户交互触发且 `settings.enableMicroSounds === true` 时创建/resume `AudioContext`；环境不支持或受限时静默降级零抛错。
  - **4 种克制音效**（总音量极轻，峰值增益 `<= 0.06`）：
    1. `playClick()`：轻触哒声（正弦/三角波短促包络，~15ms，用于分段切换/生成口令）。
    2. `playCopy()`：复制轻叮（清脆短高频正弦双泛音，~45ms，用于复制链接）。
    3. `playPublish()`：发布落定（柔和上行双音和弦，~110ms，用于首次发布/绑定/短链生效）。
    4. `playRevoke()`：撤销低沉提示（柔和下行低频短音，~90ms，用于撤销分享）。
  - **独立开关**：绑定 `settings.enableMicroSounds`（默认 `true`），关闭后立即静默且可安全 `close()` 释放音频上下文；插件 `onunload()` 必须调用 `dispose()` 释放 `AudioContext`。

## 3. 涉及文件
- `plugin/src/microSounds.ts`（新增）
- `plugin/src/types.ts`（已锁定 `enableMicroSounds`）
- `plugin/src/styles.css`（即 `plugin/styles.css`）
- `plugin/src/shareModal.ts`
- `plugin/src/main.ts`
- `plugin/src/settingsTab.ts`

## 4. 性能/安全/零限制红线
- **240Hz+ 零锁帧**：严禁动画化 `width`/`height`/`top`/`left`/`margin` 等触发布局重排的属性，仅限 `transform` 与 `opacity`。
- **零外置资源**：严禁打包 `.mp3`/`.wav`/`.ogg` 或请求外部音频 URL。
- **零内存泄漏**：每个合成音节点播放结束后自动断开并回收，`plugin.onunload()` 显式关闭 `AudioContext`。

## 5. 可追溯验收标准
1. 打开分享弹窗可见顺滑 `0.95 -> 1` 弹簧展开，按压按钮有 `scale(0.97)` 轻反馈；系统开启「减少动态效果」时动画自动静默。
2. `enableMicroSounds = true` 时，切换分段、复制链接、发布、撤销分别触发对应极轻合成微拟音；关闭开关后完全静音。
3. 连续快速点击 20 次不出现爆音、卡顿或 `AudioContext` 泄漏报错。
