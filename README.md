# DSH 微信语音

**按住说，松开发。** 把 DeepSeek Harness 的输入框变成一条微信式语音进度条。

不用先转成草稿，也不用再点一次发送：松开手，语音消息直接发进当前会话。聊天区里看到的是一条真正的语音气泡——能听、能看时长，转写可以按需展开。

> 模型收到的仍然是「转写文字 + WAV 文件」，不是直接的音频输入。这个插件做的是把「发语音消息」这件事做顺，不改 DSH 的模型能力边界。

## 为什么用它

- **少一步操作**：录音 → 转写 → 上传 → 发送，松开后一次完成。
- **发出去的是语音**：带波形和时长的语音气泡，不再是输入框里的一段转写文字。
- **听和读都在**：原声可回放，转写文字点击展开，也能复制。
- **不抢官方输入**：新增独立语音按钮，DSH 自带的语音输入照常使用。
- **键盘也行**：Windows / macOS 下按 `Ctrl+Shift+Space` 开始录音，再按一次结束并发送。

## 安装

从 GitHub 安装并启用本插件：

```sh
dsh plugin --profile <profile> add github:crazzyHuang/dsh-wechat-voice
```

其中 `<profile>` 是目标 Profile 的名称（DSH Desktop 默认为 `desktop`）。也可以在 DSH Desktop 的插件页启用本地开发版本。

需要 DSH `0.3.0-rc.1` 或更高版本（`< 0.4.0`）。

## 快速上手

1. 在任意会话中，点击输入框里的**新麦克风按钮**。它在模型选择器左侧，与官方语音按钮并存。
2. **按住说话，松开**。界面提示「正在识别语音…」，完成后自动发送。
3. 点击气泡的播放键试听，或点「转文字」展开、复制转写。

### 快捷键

| 平台 | 默认快捷键 |
| --- | --- |
| Windows / macOS 桌面端 | `Ctrl+Shift+Space`（macOS 为 `Cmd+Shift+Space`） |
| Web / Linux | 不设默认键，可在 DSH 快捷键设置中绑定 |

- 第一次按：开始录音（界面显示 `0:01` 和剩余提示）。
- 再按一次：结束录音并进入转写、发送流程。
- 录音中按 `Esc`：取消本次录音。
- 快捷键命令名为「语音消息输入」，可在设置里搜索「语音输入」重新绑定。

## 适用范围

- 录音最短 **350 ms**，最长 **60 秒**。
- 需要 DSH 提供可用的语音转写服务，以及浏览器 / 桌面端的麦克风权限。
- 复用 DSH 自带的 speech、file-upload、session 能力，**不需要额外 API Key**。
- 仅当用户消息恰好包含一个 `dsh-voice-<N>s.wav` 附件和一段文字时，渲染为语音气泡；其他消息走 DSH 原生界面。
- 气泡波形由附件引用生成的固定视觉节奏，**不是实时频谱**。
- 暂不支持语音回复（TTS）。

## 开发

```sh
npm run check
npm test
```

| 文件 | 作用 |
| --- | --- |
| `lib/client.js` | 录音、WAV 编码、转写、上传、发送、气泡界面 |
| `lib/index.js` | 带鉴权的音频读取路由（GET / HEAD / Range） |
| `cordis.patch.yml` | DSH bundle 入口 |
| `tests/host.test.mjs` | 主机路由测试 |

## 链接

- 仓库：<https://github.com/crazzyHuang/dsh-wechat-voice>
- 问题反馈：<https://github.com/crazzyHuang/dsh-wechat-voice/issues>

MIT License
