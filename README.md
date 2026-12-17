# AI Quota · Übersicht

在 macOS 桌面查看 Codex 和 Gemini 聊天订阅的 **5 小时与每周剩余额度**。鼠标悬停向下展开，移开收起，拖动卡片可记住位置。可选接入自己的 VPN 开关。

> 源码公开，仅限非商业使用。禁止销售、付费部署、集成到商业产品或用于营利企业内部业务。修改和再分发须保留许可并注明改动。商业用途需事先取得书面授权。完整条款见 [LICENSE](LICENSE)。

## 安装

先启动 [Übersicht](https://tracesof.net/uebersicht/)，使用默认 widgets 目录。准备 Python 3.9+（终端和 Übersicht 都能找到 python3）、Node.js 18+，以及：

- Codex：登录 Codex 桌面版或 CLI，脚本通过本地 app-server 读取额度。
- Gemini：安装支持 Gemini App Web 的 [CodexBar CLI](https://github.com/steipete/CodexBar)，命令名为 codexbar，放在 /opt/homebrew/bin 或 /usr/local/bin。也支持在 Übersicht 数据目录放置 CodexBarCLI-版本号/CodexBarCLI，优先选择其中最高的纯数字版本。请在自己的 Mac 上完成登录和必要的钥匙串授权。

```sh
git clone https://github.com/HuangAsh/ubersicht-ai-quota.git
cd ubersicht-ai-quota
python3 sync_gemini_quota.py --check
python3 install.py --dry-run
python3 install.py
```

检查命令只显示额度及时间，不写缓存。安装会复制组件和脚本、覆盖本项目同名文件并加载两个用户级 LaunchAgent，无需 sudo。若已有其他程序写入相同缓存，请先处理冲突。更新时拉取新版后重新安装。

| 来源 | 间隔 | 本地缓存 |
| --- | --- | --- |
| Codex | 60 秒 | ~/.codex-quota.json |
| Gemini App | 300 秒 | ~/Library/Application Support/Übersicht/gemini-quota.json |

桌面每秒读取本地数据。Gemini 使用网页订阅额度，不是 API 或 CLI 配额；按北京时间显示重置时间，Codex 使用系统时区。Gemini 同步失败保留旧值，超过 20 分钟显示“上次同步”。网页接口可能变化，失败时检查登录状态与 CodexBar 版本，查看 Übersicht 数据目录中的 gemini-sync.err 或 codex-sync.err。请勿公开本地日志、缓存或登录信息。第三方应用和浏览器会话不随仓库分发。

## 可选 VPN

默认不显示开关。要启用，请自行提供可执行文件 `~/Library/Application Support/Übersicht/vpn-control`，只由当前用户维护。组件每秒传入 `status`，要求 0.8 秒以内成功输出 `on` 或 `off`；点击独立开关才传入 `up` 或 `down`。失败应返回非零退出码。请使用自己的 VPN 客户端，不要把密钥放进组件。

## 卸载

```sh
for provider in codex gemini; do
  label="io.github.huangash.ai-quota.$provider"
  launchctl bootout "gui/$(id -u)/$label"
  rm -f "$HOME/Library/LaunchAgents/$label.plist"
done
base="$HOME/Library/Application Support/Übersicht"
rm -f "$base/widgets/ai-quota.jsx" "$base/sync_codex.mjs" "$base/sync_gemini_quota.py"
```

缓存、日志和自定义 VPN 控制器保留，确认不再使用后可自行移除。
