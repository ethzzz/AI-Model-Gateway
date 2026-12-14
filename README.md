# 模型网关

集中管理大模型供应商和密钥，为每个业务项目提供独立的 OpenAI 与 Anthropic 兼容 API Key。应用使用固定的模型别名（例如 `chat-default`、`claude-default`），支持主备 Fallback 容灾切换、项目级 RPM 限流与日/月 Token 预算控制、流式 TTFT 与调用排障分析，以及拓扑配置安全导入导出。

## Docker 启动

启动支持 Linux 容器的 Docker Desktop 或 Docker Engine，然后在项目目录运行。镜像构建阶段会编译 React 管理台。

```powershell
docker compose up -d --build --wait
docker compose exec -T model-gateway cat /app/data/admin.token
```

打开 [管理台](http://127.0.0.1:4178)，使用上面读到的令牌登录。接口地址为 `http://127.0.0.1:4178/v1`。默认端口仅绑定宿主机的回环地址。同一 Compose 网络内的业务容器可使用 `http://model-gateway:4178/v1`。宿主机端口冲突时，在运行 Compose 前设置 `GATEWAY_PORT`，例如在 PowerShell 中运行 `$env:GATEWAY_PORT = "4180"`。

SQLite 数据库和自动生成的密钥保存在独立的 Docker 命名卷中，`docker compose down` 停止服务后仍会保留。通过环境变量提供 `GATEWAY_ADMIN_TOKEN` 时，使用该值登录。需要复用数据库时，同时复用初始化时使用的主密钥。

```powershell
docker compose ps
docker compose logs -f model-gateway
docker compose down
```

也可以直接构建镜像并使用 `docker run` 启动。

```powershell
docker build -t model-gateway:local .
docker run -d --name model-gateway -p 127.0.0.1:4178:4178 -v model-gateway-data:/app/data model-gateway:local
docker exec model-gateway cat /app/data/admin.token
```

### 经反向代理挂载子路径

示例项目 API 地址为 `https://api.example.com/ai-gateway/v1`。将 [项目 API 代理片段](ops/nginx-api.example.conf) 放入对应的 HTTPS 站点，替换示例域名。代理会剥掉路径前缀、保留 Bearer 鉴权并关闭响应缓冲以透传 SSE。

### 独立域名的管理台会话

管理台需要独立的 HTTPS 域名。可参考 [HTTP 跳转模板](ops/nginx-admin-http.example.conf) 和 [HTTPS 代理模板](ops/nginx-admin-https.example.conf)，将 `admin.example.com` 和证书路径换成实际配置。设置 `GATEWAY_ADMIN_SESSION_ORIGIN=https://admin.example.com` 启用登录会话。代理需要保留管理域名的 Host 并转发 Cookie。构建时通过 `VITE_GATEWAY_PROJECT_API_URL=https://api.example.com/ai-gateway/v1` 设置管理台展示的项目 API 地址。

使用 Docker Compose 时，可复制 [.env.example](.env.example) 为 `.env` 后按需修改。直接运行 Node.js 时，请在启动前设置相应的环境变量。

管理员令牌用于首次登录。会话有效期为 8 小时，刷新会恢复会话。退出登录、到期或网关进程重启会清除会话。Cookie 仅在配置的独立域名有效。项目 API 继续使用项目密钥。

## Node.js 启动

需要 Node.js 24 或更新版本。Vite 构建 React 管理台，Node.js 同时提供管理台和网关 API。

```powershell
npm ci
npm run build
npm start
```

打开 [管理台](http://127.0.0.1:4178)，使用首次启动生成的管理员令牌登录。本地可另开一个 PowerShell 窗口读取令牌。

```powershell
Get-Content -LiteralPath .\data\admin.token
```

## 开发 React 管理台

启动 Docker 或 Node.js 网关后，在项目目录运行 `npm ci` 和 `npm run dev`，打开 [Vite 开发地址](http://127.0.0.1:5173)。编辑 `src/` 下的组件和样式时，Vite 会自动更新页面。

Vite 默认将 `/admin/`、`/v1/` 和 `/healthz` 转发给 `http://127.0.0.1:4178`。网关使用其他端口时，在运行 `npm run dev` 前设置 `GATEWAY_DEV_TARGET` 指向网关地址。使用所连接网关的管理员令牌登录开发页面。

项目支持 JavaScript 与 TypeScript 混合开发。运行 `npm run typecheck` 单独检查类型，`npm run build` 与 `npm test` 均包含此步骤。已迁移的 TS 和 TSX 模块启用严格检查。Node.js 24 直接运行后端 TS，使用显式文件扩展名、`import type` 和可擦除类型语法。前端 TSX 由 Vite 构建。

后端采用零外部运行时依赖的模块化结构，React 管理台与测试目录如下：

```text
server/
├── core.mjs             领域常量、HttpError 与通用校验
├── config.mjs           环境变量加载与校验
├── crypto.mjs           AES-256-GCM 加解密与摘要
├── logger.mjs           结构化 JSON 日志
├── auth/                管理台独立域名会话
├── db/                  SQLite 连接与版本化迁移（PRAGMA user_version）
├── store/               供应商、路由、项目、用量、调用记录与拓扑导入导出
├── proxy/               协议适配器（OpenAI / Anthropic）、限流预算守卫、健康冷却与 SSE 管线
└── http/                静态资源加载、/admin/* 管理接口与 /v1/* 代理入口

src/
├── main.jsx             挂载 React 应用
├── app/                 会话、管理台布局、页面和弹窗切换
├── features/
│   ├── auth/            登录页
│   ├── overview/        网关概览与拓扑导入/导出
│   ├── providers/       供应商列表、自定义请求头与上游模型列表
│   ├── routes/          模型别名与主备 Fallback 路由配置
│   ├── projects/        项目授权、RPM/Token 配额、密钥轮换和接入示例
│   ├── playground/      多轮对话、双模型 A/B 对比与高级 JSON 调试台
│   └── activity/        调用筛选分页、Token 拆分、TTFT 与错误诊断
└── shared/              API 请求、导航信息、样式和通用组件

test/                    按模块拆分的单元与端到端集成测试
```

## 接入第一个项目

1. 在「供应商」中选择 **DeepSeek**，填入你的 API Key。预设已填好官方地址。点击「模型列表」可以校验凭据并读取模型 ID。 [DeepSeek 官方接入文档](https://api-docs.deepseek.com/)
2. 在「模型路由」中创建别名 `chat-default`，选择 **Chat Completions**，把它关联到 DeepSeek 的模型，例如 `deepseek-flash`。
3. 在「项目密钥」中创建项目，授权 `chat-default`，复制完整密钥。在业务项目的服务端环境设置 `GATEWAY_PROJECT_KEY`，并使用下方示例调用。
4. 切换模型时，先配置目标供应商，然后在「模型路由」编辑 `chat-default` 的目标供应商和真实模型 ID。所有授权使用该别名的项目会在下一次请求时使用新映射。项目之间需要单独切换时，可用不同别名。

使用 OpenAI Python SDK 的项目可以这样接入。

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:4178/v1",
    api_key=os.environ["GATEWAY_PROJECT_KEY"],
)

response = client.chat.completions.create(
    model="chat-default",
    messages=[{"role": "user", "content": "你好，请用一句话介绍你自己。"}],
)
print(response.choices[0].message.content)
```

「项目密钥」提供每个已授权别名的接入示例，并支持配置每分钟请求数（RPM）及每日/每月 Token 预算。「调试台」支持多轮对话、双模型并行 A/B 对比以及高级 JSON 调试；调试记录带有「调试」标记，不计入项目生产配额限制。

调试台在当前管理台页面内按项目保留多轮对话和各模型的 JSON 草稿，切换项目会取消上一项目进行中的请求。失败或停止的轮次可以用原模型、参数和上下文重试，原地更新该条回复。调试请求使用独立的上游冷却状态。调试台显示 HTTP 状态、请求 ID、上游供应商与模型、备选切换和完成状态；流式首字延迟从发送请求计到首段可见文本，非流式显示总耗时。

双模型对比可用当时的请求重试失败的一侧，同时保留另一侧结果。每侧的「复现请求」提供 Bash cURL 命令，调用项目 API。将 `<PROJECT_API_KEY>` 替换为获准使用对应模型别名的项目密钥。

多轮对话和双模型对比可填写 Temperature、Top P 和最大输出 Token，并预览发送到管理接口的 JSON。高级 JSON 提供三个对话协议的流式工具调用示例。函数调用的名称、参数和相关 SSE 事件单独显示，便于检查完整参数和流式片段。调试台展示模型返回的调用信息，工具执行由客户端处理。

在双模型对比中选择项目，即可将当前请求保存为 A/B 回归用例。重跑使用保存时的提示词、模型别名和参数，并按当前路由实际发起调用。用例视图可并排查看最近运行与基线，比较回答、首字延迟、Token、实际承接模型和备选切换；还可手动标记通过或失败，将最近运行设为基线。明确保存的用例和运行回答会存入 SQLite，长回答保留前 16,000 个字符。

展开「批量回归」可多选当前项目的用例并一键运行。用例按顺序运行，每个用例的 A/B 两侧并行；结果按侧展示调用状态变化，以及总耗时、首字延迟和 Token 相对各自基线的差值。缺少可比数据时显示「—」。中途停止会取消当前用例尚未结束的调用和后续用例，已完成的结果会保存到原用例。

批次历史按项目保存。点击「复查」可查看批次启动时的基线和该次回答。任一侧从基线成功变为未成功时，该用例计入新增失败。「重跑新增失败」按当前基线创建新批次。已停止或尚无结果的用例不计入新增失败。

在项目用例的「断言与性能阈值」中保存规则，单次和批量运行都会逐侧检查完整回答。支持区分大小写的关键词、JSON 字段路径（如 `items.0.name`）及可选的 JSON 标量期望值、工具函数名精确匹配。总耗时、首字延迟和 Token 的增幅超过设定百分比时标红。调用未成功时跳过检查，缺少成功基线、指标缺失或基线为零时跳过对应的增幅检查。批次启动时固定规则，复查时展示当次判定。

回归质量看板显示所选批次的模型成功率、断言通过率、性能退化率和耗时、首字延迟、Token 均值。选择指标可查看本项目最近 10 批的趋势，点击批次可复查结果。「重跑规则未通过」仅对存在失败检查的用例新建批次，按当前规则与基线运行。

## 接口和兼容性

| 网关接口 | 用途 |
| --- | --- |
| `GET /v1/models` | 返回当前项目获准访问的模型别名 |
| `GET /v1/models/{alias}` | 查询当前项目有权访问的单个别名 |
| `POST /v1/chat/completions` | OpenAI 聊天补全，支持 JSON 和 SSE |
| `POST /v1/responses` | OpenAI Responses 接口，支持 JSON 和 SSE |
| `POST /v1/embeddings` | 生成向量 |
| `POST /v1/messages` | Anthropic Messages 接口，支持 JSON 和 SSE（兼容 `x-api-key` 与 `Bearer` 鉴权） |

供应商预设包括 DeepSeek、OpenAI、Google Gemini、Anthropic，以及自定义 OpenAI 兼容 / Anthropic 兼容地址。所有供应商均支持配置自定义上游请求头（例如 `HTTP-Referer`、`X-Title`、`anthropic-beta`）。 [OpenAI Chat Completions 接口](https://developers.openai.com/api/reference/resources/chat) · [Gemini 兼容接口](https://ai.google.dev/gemini-api/docs/openai) · [Anthropic Messages 接口](https://docs.anthropic.com/en/api/messages)

同一个别名绑定一种接口，可配置主上游及最多 5 个有序备用上游（Fallback）。当主上游出现 `429`、`5xx`、超时或连接故障时，网关会在首包返回前自动切换备用上游（附带响应头 `X-Gateway-Fallback: 1`）并对连续失败节点短暂冷却。工具调用、图片、推理参数等能力由所选模型及接口决定。切换 Embeddings 模型时，核对向量维度并用新模型重建原有索引。

## 限流、预算与可观测性

- **项目配额**：可按项目配置 RPM（60 秒滑动窗口）和 UTC 日/月 Token 预算。超限时返回 `429` 及 `Retry-After`、`X-RateLimit-*`、`X-Quota-*` 标准响应头；项目累计用量独立持久化在 `project_usage` 表中，不受调用日志条数截断影响。
- **项目用量趋势**：「项目密钥」页可查看每个项目近 30 个 UTC 自然日的请求数和 Token 用量（`GET /admin/projects/{id}/usage`），统计包含当天，数据来自持久化项目用量。
- **调用诊断**：记录每次调用的实际承接模型、输入/输出 Token 拆分、流式首字延迟（TTFT）、Fallback 标记与不含上游敏感凭据的错误码/摘要；管理台支持按项目、别名、状态码与备选切换筛选和服务端分页（`GET /admin/calls`）。
- **上游状态**：「模型路由」页每 5 秒读取主备上游的可重试失败次数和冷却截止时间（`GET /admin/route-health`）。状态来自当前网关进程的转发记录。配置了备用链时，冷却中的上游排在未冷却的上游之后。
- **拓扑备份**：概览页支持导出和导入 JSON 拓扑配置（`GET /admin/export`、`POST /admin/import`）。新版导出文件（`version: 2`）省略供应商密钥、项目密钥和自定义请求头。重新导入时，网关按 ID 保留已有项目密钥，并为上游来源相同的供应商保留已有 API Key 和自定义请求头。迁移到新环境后，请补填所需的供应商凭据和请求头。网关仍支持导入版本 1 的文件，请妥善保管其中可能包含凭据的自定义请求头。

## 凭据与运行配置

- 供应商 API Key 使用 AES-256-GCM 加密后保存在 SQLite 中。项目密钥仅保存哈希，创建或轮换时会显示一次完整密钥。项目停用、删除或轮换后，旧密钥无法发起新请求。
- 调用记录最多保留 2,000 条已转发请求的元数据与安全错误摘要，支持在管理台按条件筛选与分页查看。保存后的 A/B 回归用例及运行结果单独存储。
- 默认仅向宿主机本地开放。跨服务器访问时，应通过 HTTPS 反向代理访问，并在代理上按需限制管理台和 `/admin/` 的访问。使用流式接口时，关闭代理对 SSE 的响应缓冲。

| 环境变量 | 默认值或用途 |
| --- | --- |
| `PORT` | `4178` |
| `GATEWAY_HOST` | 直接运行时为 `127.0.0.1`，容器内为 `0.0.0.0` |
| `GATEWAY_DATA_DIR` | 直接运行时为项目目录下的 `data`，容器内为 `/app/data` |
| `GATEWAY_PORT` | Compose 发布到宿主机的端口，默认 `4178` |
| `GATEWAY_ADMIN_TOKEN` | 从数据目录的 `admin.token` 读取，本地首次启动自动生成 |
| `GATEWAY_MASTER_KEY` | 64 位十六进制字符串，默认由数据目录的 `master.key` 提供 |
| `GATEWAY_TIMEOUT_MS` | 上游请求总时限，默认 `180000` 毫秒 |

备份时保留 SQLite 数据库和对应的加密主密钥。可以先停止服务再备份数据目录，或使用 SQLite 的备份机制。长期运行时可从独立的密钥管理方式注入管理员令牌和主密钥，避免将密钥与数据库存放在一起。

在开发环境运行 `npm test`。测试通过临时 SQLite 数据库和本地模拟供应商验证转发、流式响应、切换、授权、密钥轮换和持久化。
