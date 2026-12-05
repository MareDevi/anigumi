# anigumi

双向同步 [Bangumi](https://bgm.tv) 与 [AniList](https://anilist.co) 的动画及漫画/轻小说进度列表。

基于同一份无状态 TypeScript 核心，支持以下运行方式：

- **Cloudflare Workers**：通过 Cron Trigger 定时自动同步，可选开启受 Bearer Token 保护的 `POST /sync` 手动触发接口。
- **本地 CLI**：适合首次全量同步、本地 `DRY_RUN` 预览或手动触发。
- **GitHub Actions**（可选）：仓库内附带 `.github/workflows/sync.yml`，按需启用即可。

## 同步规则

| 场景               | 行为                                                                 |
| ------------------ | -------------------------------------------------------------------- |
| 两边均有条目       | 状态与评分按策略取一方；进度取两边较大值                             |
| 仅一边有条目       | 在另一边创建收藏，复制状态、进度与评分                               |
| 任一边删除条目     | 不删除另一边的收藏                                                   |
| 观看进度           | 只增不减（避免因时间戳不可靠误降进度）                               |
| 状态与评分         | 默认 `newest`（按 `updated_at` 较新一方），可用 `SYNC_STRATEGY` 固定 |
| 评分精度           | 按目标服务与 AniList `scoreFormat` 精度比较，避免有损格式反复写回    |
| 评论 / 标签 / 私密 | 不同步                                                               |

细节说明：

- Bangumi 官方注明收藏的 `updated_at` 在修改评分或章节状态时并不可靠，因此**进度**不依赖时间戳，始终取两边较大值。
- Bangumi 进度写入：
  - **动画**：通过正片章节收藏（`episode_type=0`）将前 N 集标记为看过，并以 Bangumi 实际正片章节数为上限，避免因特别篇计入集数或 0 正片剧场版导致反复无效写入。
  - **漫画 / 轻小说**：直接通过书籍收藏接口写入话进度（`ep_status` ↔ AniList `progress`）与卷进度（`vol_status` ↔ AniList `progressVolumes`），两个维度独立按较大值单调递增。
  - 仅同步 Bangumi `platform` 为 `漫画` / `小说` 的书籍（对应 AniList `MANGA` / `ONE_SHOT` / `NOVEL`），自动跳过画集等非对应条目，并严格区分漫画与轻小说避免同名改编作品串台。
- AniList 的 `REPEATING` 折叠为内部状态 `doing`，与 Bangumi 的“在看”一致时不会互相覆盖。
- 评分 `0` 表示未评分，不会用未评分（或四舍五入后为 `0` 的极低分）清空另一边评分。
- AniList 小数评分（`POINT_10_DECIMAL` / `POINT_100`）按 Bangumi 整数精度比较，例如 `7.1` 不会被 Bangumi 的 `7` 覆盖；若 AniList 使用 `POINT_5` / `POINT_3`，也会按对应档位比较避免往复写入。
- 内置自适应限流队列（读取 `X-RateLimit-*` 与 `Retry-After`）与失败重试。

## 条目匹配策略

1. **ID 映射优先**：使用 [bangumi-data](https://github.com/bangumi-data/bangumi-data) 的 Bangumi ↔ AniList ID 映射（约 8300 条）。
   - Node CLI 运行时在线拉取最新数据。
   - Cloudflare Worker 使用打包内置的紧凑快照 [`src/generated/mapping.json`](src/generated/mapping.json)（约 116 KB），降低冷启动 CPU 开销；部署前可运行 `pnpm mapping:update` 刷新快照。
2. **标题搜索兜底**：未收录在映射表中的条目会按各语言标题依次搜索。精确标题需年份（或集数）一致，模糊匹配需相似度 ≥ 0.9 且年份与集数同时一致，出现多个相近候选时宁缺毋滥直接跳过。

## 准备 Access Token

1. **Bangumi**：打开 <https://next.bgm.tv/demo/access-token> 生成 Access Token。
2. **AniList**：
   - 打开 <https://anilist.co/settings/developer> 创建 API Client，Redirect URL 填写 `https://anilist.co/api/v2/oauth/pin`。
   - 浏览器访问 `https://anilist.co/api/v2/oauth/authorize?client_id=<CLIENT_ID>&response_type=token` 授权。
   - 从跳转地址的 `#access_token=...`（或页面文本框）中复制 Token。有效期约 1 年，过期后重新授权并更新 Secret 即可。

## 部署到 Cloudflare Workers

```bash
pnpm install
pnpm exec wrangler login
pnpm exec wrangler secret put BANGUMI_TOKEN
pnpm exec wrangler secret put ANILIST_TOKEN
pnpm deploy
```

- 定时策略在 [`wrangler.toml`](wrangler.toml) 的 `[triggers]` 中配置，默认每 6 小时第 17 分钟运行一次（`17 */6 * * *`）。
- 仅配置上述两个 Secret 时，Worker 仅通过 Cron 自动同步，`POST /sync` 默认返回 `403`（禁用）。
- 如需开启 HTTP 手动触发接口，额外配置 `TRIGGER_TOKEN`：

  ```bash
  pnpm exec wrangler secret put TRIGGER_TOKEN
  curl -X POST 'https://anigumi.<your-subdomain>.workers.dev/sync' \
    -H "Authorization: Bearer $TRIGGER_TOKEN"
  ```
- 健康检查：`GET /` 或 `GET /health` 返回 `{"ok": true, "service": "anigumi"}`。
- **免费版注意事项**：Cloudflare Workers 免费计划单次调用有 50 subrequests 与 10 ms CPU 限制，适合日常小批量增量同步；**首次全量同步**建议先在本地用 CLI 跑完。

## 本地运行（CLI）

```bash
mise install            # Node 24 / pnpm 10 / hk
pnpm install
cp .dev.vars.example .dev.vars   # 填入 BANGUMI_TOKEN 与 ANILIST_TOKEN
```

先预览计划改动（不写入任何数据）：

```bash
DRY_RUN=true pnpm exec tsx --env-file=.dev.vars src/cli.ts
```

确认无误后执行同步：

```bash
pnpm exec tsx --env-file=.dev.vars src/cli.ts
```

也可以直接通过环境变量运行：

```bash
BANGUMI_TOKEN='...' ANILIST_TOKEN='...' pnpm sync
```

## GitHub Actions（可选）

仓库附带 [`.github/workflows/sync.yml`](.github/workflows/sync.yml) 与 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)。如果你希望用 GitHub Actions 运行定时同步而非 Cloudflare Workers，只需在仓库 **Settings → Secrets and variables → Actions** 配置 `BANGUMI_TOKEN` 和 `ANILIST_TOKEN` 并启用 Actions 即可（注意：仓库连续 60 天无活动时 GitHub 会自动暂停定时任务）。

## 环境变量

| 变量             | 默认值                               | 说明                                                          |
| ---------------- | ------------------------------------ | ------------------------------------------------------------- |
| `BANGUMI_TOKEN`  | 必填                                 | Bangumi Access Token                                          |
| `ANILIST_TOKEN`  | 必填                                 | AniList Access Token                                          |
| `SYNC_MEDIA`     | `all`                                | 同步范围：`all` 或逗号分隔 `anime`、`book`（`manga`/`novel`） |
| `SYNC_DIRECTION` | `both`                               | `both` / `bangumi-to-anilist` / `anilist-to-bangumi`          |
| `SYNC_STRATEGY`  | `newest`                             | 状态与评分冲突策略：`newest` / `bangumi` / `anilist`          |
| `SYNC_SCORE`     | `true`                               | 是否同步评分                                                  |
| `DRY_RUN`        | `false`                              | 仅计算并输出计划，不执行写入                                  |
| `MAPPING_URL`    | jsDelivr `bangumi-data@0.3`          | 映射数据地址（仅 Node CLI）                                   |
| `USER_AGENT`     | `anigumi/0.1 (Bangumi-AniList sync)` | Bangumi API 要求的 User-Agent                                 |
| `TRIGGER_TOKEN`  | 未设置                               | 仅 Worker：配置后才启用 `POST /sync`                          |

## 开发

```bash
pnpm test                # 运行单元测试
pnpm typecheck           # TypeScript 类型检查
pnpm lint                # Biome 代码检查
pnpm format              # Biome 自动格式化
pnpm build               # Wrangler 打包预检
pnpm mapping:update      # 刷新 Worker 内置映射快照
mise exec -- hk check --all --slow   # 完整检查（biome + tsc + vitest）
```

代码结构：

```text
src/
  domain/      纯领域逻辑：状态映射、评分换算、标题匹配、合并计划
  clients/     Bangumi / AniList / 映射索引 / HTTP 重试 / 限流器
  sync.ts      配对、搜索兜底、章节上限校验、执行与报告
  config.ts    环境变量解析与校验
  cli.ts       Node CLI 入口
  index.ts     Cloudflare Worker 入口（Cron + HTTP）
  generated/   Worker 打包使用的紧凑 ID 映射快照
scripts/       映射快照构建脚本
tests/         单元测试
```

## 已知限制

- 不处理条目删除、评论、标签与私密状态。
- 进度只增不减；Bangumi 跳集观看时仅会将前 N 集标记为看过，不回退已看章节。
- 未被 `bangumi-data` 收录的同名续作或剧场版可能会保守跳过，可向 `bangumi-data` 补充映射后重试。

## 数据来源

条目映射来自 [bangumi-data](https://github.com/bangumi-data/bangumi-data)，采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 协议；`src/generated/mapping.json` 为其精简衍生快照。
