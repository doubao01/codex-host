# 模型网关稳定性与协议桥接方案

> 实施状态：阶段一（稳定身份）与阶段二（协议桥接）已实现；阶段三已接入 OpenCode、Qwen Code、Pi、OMP、Kimi Code、Grok 与 Claude Code，并支持可选的 Magpie 上游。

本方案解决两个独立问题：Harness 进程持有的网关坐标在 Host 重启后失效，以及只认 Anthropic 协议的 Harness 无法使用 OpenAI 兼容来源。分阶段实施，每阶段可独立验收。

## 背景

模型服务页配置的来源统一经由本地 Model Gateway 转发，Harness 进程通过 `adapter.open()` 的 `environment` 收到网关坐标。当前实现有三个事实需要区分：

1. 网关持有 registry 活引用，每次请求实时 `getProvider`，因此**改配置后网关立即用新来源**。
2. Harness 进程在 `spawn` 时复制环境，操作系统不允许从外部修改运行中进程的环境，因此**老进程永远拿不到新 env**。
3. 网关按协议分组路由（`wireFormatsCompatible` 要求同为 OpenAI 组或同为 Anthropic），**两组之间不做格式转换**。

由此产生两个问题：

- 网关 token 与端口每次 Host 启动重新随机生成，重启后老进程的坐标全部失效，必须重建会话。
- 只认 Anthropic 协议的 Harness（如 Claude Code）无法使用 OpenAI 兼容的中转来源。

## 阶段一：稳定网关身份

### 目标

同一份数据目录下，网关的 token 与监听端口跨重启保持不变，使已启动的 Harness 进程继续有效。

### 设计

新增 `packages/host-runtime/src/gateway/model-gateway-identity.ts`，在数据目录下持久化两项：

| 文件 | 内容 | 权限 |
| --- | --- | --- |
| `model-gateway-token` | 64 位十六进制 token | `0o600`，目录 `0o700` |
| `model-gateway-port` | 监听端口 | `0o600` |

读取规则：

- token 文件存在且匹配 `^[0-9a-f]{64}$` 时复用，否则重新生成并覆写；每次读取顺带修正权限。
- 端口文件存在、在合法区间且当前空闲时复用，否则重新分配空闲回环端口并覆写。
- 端口被占用时不阻断启动：重新分配并覆盖文件，由 `syncCodexGatewayProvider` 让新进程拿到新坐标；老进程会收到连接错误，这是无法消除的边界。

`startModelGateway` 增加可选 `identity` 参数。缺省时保持现有行为（随机 token + 随机端口），使测试与一次性场景不受影响。绑定固定端口失败时回退到随机端口重试一次。

### 验收

- 连续两次启动 Host，读到的 token 与端口一致。
- token 文件被写坏后自动恢复为合法值。
- 固定端口被占用时仍能启动，并写入新端口。
- 不传 `identity` 时行为与现状一致。

## 阶段二：协议桥接层

### 目标

入站协议与来源协议不一致时，在网关内部完成格式转换，使一个 OpenAI 兼容来源同时服务 Anthropic 协议的 Harness。

### 现状限制

`candidatesFor` 只挑选与入站协议同组的来源。桥接开启后，候选选择需要先尝试同组，无可用来源时再跨组挑选可转换的来源。

### 转换矩阵

| 入站 | 来源 | 处理 |
| --- | --- | --- |
| `openai-chat` | `openai-chat` | 直通 |
| `openai-responses` | `openai-responses` | 直通 |
| `anthropic` | `anthropic` | 直通 |
| `anthropic` | `openai-chat` | 转换 |

反向（`openai-chat` → `anthropic`）保留接口但不作为首期目标。

### 请求映射（Anthropic → OpenAI Chat）

| Anthropic | OpenAI Chat | 说明 |
| --- | --- | --- |
| `system`（顶层） | `messages[0]` role=system | 多个文本块拼接 |
| `content` 字符串 | `content` 字符串 | 直通 |
| `content: [{type:"text"}]` | `content` 字符串 | 多块拼接 |
| `content: [{type:"image",source}]` | `{type:"image_url"}` | base64 转 data URL |
| `content: [{type:"tool_use"}]` | `tool_calls[]` | id / name / arguments |
| `content: [{type:"tool_result"}]` | role="tool" 独立消息 | `tool_call_id` |
| `tools[].input_schema` | `tools[].function.parameters` | 直通 |
| `max_tokens` / `temperature` / `top_p` | 同名 | 直通 |
| `stop_sequences` | `stop` | 数组直通 |
| `thinking` / `metadata` / `cache_control` | — | 丢弃 |

### 响应映射（OpenAI Chat → Anthropic）

| OpenAI | Anthropic | 说明 |
| --- | --- | --- |
| `choices[0].message.content` | `content: [{type:"text"}]` | |
| `choices[0].message.tool_calls` | `content: [{type:"tool_use"}]` | |
| `finish_reason: "stop"` | `stop_reason: "end_turn"` | |
| `finish_reason: "length"` | `stop_reason: "max_tokens"` | |
| `finish_reason: "tool_calls"` | `stop_reason: "tool_use"` | |
| `usage.prompt_tokens` | `usage.input_tokens` | |
| `usage.completion_tokens` | `usage.output_tokens` | |

### 流式转换

OpenAI 的增量 chunk 需要展开为 Anthropic 的事件序列：

```
首个 chunk        → message_start + content_block_start(index=0, text)
delta.content     → content_block_delta(index=0, text_delta)
delta.tool_calls  → 分配 block index；首个增量发 content_block_start(tool_use)，
                    后续发 content_block_delta(input_json_delta)
finish_reason     → 关闭所有开启的 block + message_delta(stop_reason, usage) + message_stop
[DONE]            → 未发送 message_stop 时补发
```

必须处理的边界：

- 客户端提前断开：监听 `response.on("close")` 释放状态。
- 上游断流且没有 `finish_reason`：补发 `message_stop`，`stop_reason` 记为 `end_turn`。
- 只含 role 的空 delta：跳过，不产生事件。
- 多个 `tool_calls` 交错：按 `index` 维护映射表。
- `thinking` 块：无对应字段，丢弃。

## 阶段三：扩展 Harness 覆盖面

网关坐标已注入所有 Harness 进程，但只有理解这些坐标的 adapter 才会使用。逐家接入的候选顺序按证据强度排列：

| Harness | 接入机制 | 证据 |
| --- | --- | --- |
| OpenCode | `OPENCODE_CONFIG_CONTENT` 内嵌 provider | 已实现 |
| Claude Code | `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` | SDK 读取该变量 |
| Qwen Code | `--openai-base-url` / `--openai-api-key`，或 `OPENAI_BASE_URL` / `OPENAI_API_KEY` | CLI 参数定义 |
| ZCode | `ZCODE_BASE_URL` | adapter 源码注释 |
| Qoder | `QODER_SDK_CUSTOM_BASE_URL_BYOK` | adapter 源码 |
| DeepSeek Harness | `DEEPSEEK_BASE_URL` | 需确认是模型路由还是仅额度查询 |

其余 Harness 尚未发现端点覆盖能力，需要逐家阅读 CLI 文档后才能判断。

## 开源实现调研

检索 GitHub 上可复用的协议转换实现：

| 项目 | 星数 | 语言 | 许可 | 判断 |
| --- | --- | --- | --- | --- |
| BerriAI/litellm | 64.6k | Python | 自定义（NOASSERTION） | 功能完整但依赖重，不适合嵌入 Node 进程 |
| router-for-me/CLIProxyAPI | 60.2k | Go | MIT | 方向相反：把 CLI 包装成 API |
| 1rgs/claude-code-proxy | 3.8k | Python | 无许可声明 | 映射逻辑最贴近本需求，但无许可不得复制代码 |
| maxnowack/anthropic-proxy | 416 | JavaScript | 无许可声明 | 思路正确，已停更且无许可 |

结论：没有许可干净、体量合适、方向一致的现成库。桥接层自研，映射规则参考上述项目的行为（阅读实现理解边界，不复制代码）。

## 可选上游：Magpie 网关

[yetone/magpie](https://github.com/yetone/magpie)（MIT）在本机 `127.0.0.1:3425` 提供一个网关，同时说 OpenAI Chat、OpenAI Responses、Anthropic Messages 和 Gemini 四种协议并互相转换（含流式、工具调用、推理），另有账号池、配额耗尽自动切换、路由组与密钥掩码。它的覆盖面明显超过本仓库自研的网关（后者只做 Anthropic ⇄ OpenAI Chat）。

### 为什么不做成硬依赖

Magpie 是独立桌面应用，需要用户自行安装并启动，Host 无法代为安装。若模型配置完全依赖它，未安装的用户会失去全部模型能力。因此采用双轨：

```
已配置 Magpie 来源  →  注入四组环境变量，跳过自研网关
无 Magpie 来源      →  走自研网关（阶段一、二的实现照常）
```

### 接入方式

设置 → 模型服务 → **检测 Magpie 网关**：探测 `127.0.0.1:3425/v1/models`，有响应则把该网关登记为一个 `openai-chat` 来源（key 为 Magpie 对回环调用约定的字面量 `magpie`）。

当某个来源的地址指向该回环端点时，Host 向每个 Harness 进程注入：

```
OPENAI_BASE_URL=http://127.0.0.1:3425/v1     OPENAI_API_KEY=magpie
ANTHROPIC_BASE_URL=http://127.0.0.1:3425     ANTHROPIC_AUTH_TOKEN=magpie
GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:3425 GEMINI_API_KEY=magpie
```

协议转换、账号池与路由随后由 Magpie 承担，自研网关的坐标不再注入。未配置 Magpie 来源时行为与阶段二完全一致。

### 由 Magpie 生成客户端配置

Magpie 掌握各 agent 的配置格式。除了注入环境变量，Host 还会请求它的 `POST /v1/magpie/agent-config`，把返回的文件按路径写入用户目录：

```
POST /v1/magpie/agent-config
{"agent":"opencode","gateway":"http://127.0.0.1:3425","key_env":"...","models":[...]}
→ {"files":[{"path":".config/opencode/opencode.json","content":"…","mode":"0644"}]}
```

只有 Magpie 能生成的 agent 走这条路径（`codex`、`claude-code`、`opencode`、`dsh`）。其余 agent 保留本仓库自己的配置生成器：Pi 写 `models.json`、OMP 写 `models.yml`、Kimi Code 写 `config.toml`。Qwen Code 与 Grok 只需环境变量，不涉及配置文件。

该请求是 fire-and-forget：环境变量已覆盖常见场景，Magpie 拒绝该 agent（422）或不可达时既不延迟也不阻断会话。写入路径限制在用户主目录内，越界条目被跳过。

### 边界

- 探测失败（未安装、未启动、端口被占）不报错，界面提示未找到，用户可继续使用自研网关。
- 端口固定为 `3425`；Magpie 改端口后需要按实际地址手动添加来源。
- Magpie 的桌面应用、订阅账号发现与隐私掩码均由它自己管理，本仓库不读取其配置目录。

## 代码结构

```
packages/host-runtime/src/gateway/
├── model-gateway-server.ts         # 现有，增加 identity 与桥接分支
├── model-gateway-identity.ts       # 阶段一：token / 端口持久化
├── magpie-discovery.ts             # 可选上游：Magpie 探测与端点识别
├── magpie-agent-config.ts          # 可选上游：向 Magpie 索取并写入客户端配置
└── protocol-bridge/
    ├── index.ts                    # WireBridge 接口与注册表
    ├── anthropic-openai.ts         # 双向转换器
    ├── stream-state.ts             # 流式状态机
    └── mappings.ts                 # 枚举与字段映射
```

## 配置形态

来源地址与密钥由使用方填写，方案不绑定具体服务：

```jsonc
{
  "version": 2,
  "providers": [
    {
      "id": "primary",
      "name": "<来源名称>",
      "wireFormat": "openai-chat",
      "baseUrl": "<自定义地址>",
      "apiKey": "<密钥>"
    }
  ],
  "pool": [
    { "modelId": "<模型 ID>", "providerId": "primary", "wireFormat": "openai-chat" }
  ]
}
```

阶段二完成后，只提供 OpenAI 兼容格式的来源即可同时服务 Anthropic 协议的 Harness，无需另配来源。

## 风险

| 风险 | 说明 | 对策 |
| --- | --- | --- |
| 流式转换的正确性 | 工具调用、断流、提前断开都容易出错 | 以真实 Harness 会话验收，而非只跑单元测试 |
| 工具调用语义差异 | Anthropic 的 content block 与 OpenAI 的 tool_calls 结构不同 | 单独维护双向映射，不合并到文本路径 |
| 故障表现间接 | 转换出错通常表现为 Harness 行为异常，而非明确报错 | 桥接层输出诊断日志，记录入站与上游协议 |
| 固定端口被占用 | 同机其他程序抢占端口 | 重新分配并覆盖端口文件，接受老进程失效 |
| token 文件泄漏 | 同用户其他进程可读 | 文件 `0o600`、目录 `0o700`，不写入日志 |
