# IPTV 自动维护说明

在 fork 的仓库里新增了一套「探活剔除 + 资源站爬取 + 微信通知」的自动化，与官方文件分离，方便你日后同步上游。

## 文件结构

| 文件 | 作用 |
|---|---|
| `IPTV-auto.m3u` | **自动维护清单**，你的播放器订阅这个文件。6h 探活剔除死链、12h 爬取写入新频道都改它。官方 `IPTV.m3u` 不动。 |
| `automation/config.json` | 配置：清单路径、爬取来源、探活参数、安全阈值。 |
| `automation/lib.mjs` | 公共库：M3U 解析、深度探活（HLS 下分片 / RTMP 握手）、去重指纹。 |
| `automation/healthcheck.mjs` | 6 小时任务：探活 `IPTV-auto.m3u`，剔除失效频道。 |
| `automation/refresh.mjs` | 12 小时任务：爬取来源清单，探活后把可用新频道合并进 `IPTV-auto.m3u`。 |
| `automation/notify.mjs` | 把结果通过 PushPlus / Server酱 推到微信。 |
| `.github/workflows/iptv-healthcheck.yml` | 6 小时定时任务。 |
| `.github/workflows/iptv-refresh.yml` | 12 小时定时任务。 |

## 订阅地址

部署后，在播放器里订阅 fork 仓库的这个直链：

```
https://raw.githubusercontent.com/<你的用户名>/iptv/main/IPTV-auto.m3u
```

## 需要配置的 GitHub Secrets

仓库 → Settings → Secrets and variables → Actions → New repository secret：

| Secret | 说明 |
|---|---|
| `PUSHPLUS_TOKEN` | PushPlus token（www.pushplus.plus 微信扫码登录后在首页复制） |
| `SERVERCHAN_KEY` | Server酱 SendKey（sct.ftqq.com，GitHub 登录后复制，SCT 开头） |

二选一即可，都填则都发。

## 时间与机制

- **6 小时探活**（`iptv-healthcheck.yml`）：cron `0 */6 * * *`，即北京时间 08:00 / 14:00 / 20:00 / 02:00。逐条深度探活（拉清单 + 下分片，RTMP 走握手），失效直接剔除并微信通知。带安全阀：存活率低于 `minKeepRatio`（默认 50%）时判定为 runner 网络异常，跳过写回，避免误删。
- **12 小时爬取**（`iptv-refresh.yml`）：cron `30 */12 * * *`，即北京时间 08:30 / 20:30。读取 `sources` 里的清单（默认 `from-the-web/from-the-web.m3u` + `IPTV-overseas.m3u`），逐条探活，把可用且未在清单中的频道按 URL/名称去重后追加。
- 两个任务各带 `workflow_dispatch`，可在 Actions 页面手动触发测试。
- 任务提交使用内置 `GITHUB_TOKEN`（workflow 已声明 `contents: write`），无需额外 PAT。

## 手动测试（本地 / Actions 均可）

```bash
cd iptv
DRY_RUN=1 node automation/healthcheck.mjs   # 只报告不写回
DRY_RUN=1 node automation/refresh.mjs       # 只报告不写入
```

## 注意事项

- GitHub Actions 是海外节点，大陆直连源会被判失效；`from-the-web` 里的海外源在海外节点探活较准。要按大陆网络判活，需自建 self-hosted runner 改 `runs-on`。
- 删除操作只针对 `IPTV-auto.m3u`，官方 `IPTV.m3u` / `IPTV-overseas.m3u` 永远不会被这两个任务修改。
- 首次使用前需在 Actions 页面启用工作流（fork 后默认可能禁用 Actions）。
