# IPTV 自动维护说明

在 fork 的仓库里新增了一套「探活剔除 + 资源站爬取 + 微信通知」的自动化，与官方文件分离，方便你日后同步上游。

## 文件结构

| 文件 | 作用 |
|---|---|
| `IPTV-auto.m3u` | **自动维护清单**，你的播放器订阅这个文件。6h 探活剔除死链、12h 爬取写入新频道都改它。官方 `IPTV.m3u` 不动。 |
| `automation/config.json` | 配置：清单路径、爬取来源、探活参数、安全阈值。 |
| `automation/lib.mjs` | 公共库：M3U 解析、深度探活（HLS 下分片 / RTMP 握手）、去重指纹。 |
| `automation/aggregate.mjs` | **在用**：单脚本双模式。`refresh`=12h 拉多个公开源+探活+全量重建清单；`health`=6h 探活剔除失效。 |
| `automation/healthcheck.mjs` | 旧版 6h 深度探活（保留备用，当前 workflow 已改用 aggregate）。 |
| `automation/refresh.mjs` | 旧版 12h 本地来源爬取（保留备用，当前 workflow 已改用 aggregate）。 |
| `automation/notify.mjs` | 把结果通过 WxPusher / 企业微信 / PushPlus 等推到微信。 |
| `.github/workflows/iptv-healthcheck.yml` | 6 小时定时任务。 |
| `.github/workflows/iptv-refresh.yml` | 12 小时定时任务。 |

## 订阅地址

在你的播放器（如 IPTV 盒子 / VLC / 播放器 App）里添加这个订阅直链即可：

```
https://raw.githubusercontent.com/litan1016/iptv-landing/main/IPTV-auto.m3u
```

> raw.githubusercontent.com 有约 5 分钟的 CDN 缓存；工作流更新后若没立刻看到变化，稍等几分钟即可。

## 微信通知渠道（已配置 WxPusher 极简推送，完全免费）

仓库 → Settings → Secrets and variables → Actions → New repository secret。
配哪个就发哪个渠道，可同时配多个：

| Secret | 说明 |
|---|---|
| `WXPUSHER_SPT` | **推荐**。WxPusher 极简推送 SPT：打开 https://wxpusher.zjiecode.com/docs/ 找到「极简推送 → 获取SPT」→ 微信扫码 → 复制 `SPT_` 开头的串。免费、无需实名、无需注册建应用，消息发到普通微信/手机 App。 |
| `WECOM_WEBHOOK` | 企业微信群机器人 Webhook 完整 URL。企业微信 → 建一个只有自己的群 → 群设置 → 群机器人 → 添加 → 复制 Webhook 地址。免费无实名、无条数上限，消息发在「企业微信」App。 |
| `WXPUSHER_TOKEN` | WxPusher 标准推送 appToken（备选，需注册建应用），配 `WXPUSHER_UIDS` 使用 |
| `WXPUSHER_UIDS` | 配合 `WXPUSHER_TOKEN`，接收 UID（关注应用后获得），多个用英文逗号分隔 |
| `PUSHPLUS_TOKEN` | PushPlus token（www.pushplus.plus，实名需付费，不推荐） |
| `SERVERCHAN_KEY` | Server酱 SendKey（免费版每天 5 条，偏少） |

> 最省事的是 `WXPUSHER_SPT`：扫一次码即可，消息直接发到普通微信。

## 时间与机制

- **6 小时探活**（`iptv-healthcheck.yml`）：cron `0 */6 * * *`，即北京时间 08:00 / 14:00 / 20:00 / 02:00。运行 `aggregate.mjs health`，**宽容探活**：只剔除 HTTP 4xx/5xx 和 HTML 错误页，超时/网络抖动一律保留（GH 海外节点对大陆源误判严重）。带安全阀：存活率低于 `minKeepRatio`（默认 30%）时判定为 runner 网络异常，跳过写回。
- **12 小时聚合**（`iptv-refresh.yml`）：cron `30 */12 * * *`，即北京时间 08:30 / 20:30。运行 `aggregate.mjs refresh`，从 `config.json` 的 `remoteSources`（多个公开源仓库，合计 3000+ 条）拉取，与现有清单取并集，宽容探活后**全量重建**清单（按分组排序、去重）。
- 两个任务各带 `workflow_dispatch`，可在 Actions 页面手动触发测试。
- 任务提交使用内置 `GITHUB_TOKEN`（workflow 已声明 `contents: write`），无需额外 PAT。

## 手动测试（本地 / Actions 均可）

```bash
cd iptv
DRY_RUN=1 node automation/aggregate.mjs health   # 6h 探活，只报告不写回
DRY_RUN=1 node automation/aggregate.mjs refresh  # 12h 聚合，只报告不写入
```

本地想快速验证可缩小超时/加大并发：`PROBE_TIMEOUT=2500 CONCURRENCY=32 DRY_RUN=1 node automation/aggregate.mjs refresh`。

## 注意事项

- GitHub Actions 是海外节点，大陆直连源会被判失效；`from-the-web` 里的海外源在海外节点探活较准。要按大陆网络判活，需自建 self-hosted runner 改 `runs-on`。
- 删除操作只针对 `IPTV-auto.m3u`，官方 `IPTV.m3u` / `IPTV-overseas.m3u` 永远不会被这两个任务修改。
- 首次使用前需在 Actions 页面启用工作流（fork 后默认可能禁用 Actions）。
