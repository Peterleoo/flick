# Flick MCP Server

`mcp/flick-mcp.mjs` 是 Flick 的本机 MCP（Model Context Protocol）stdio 服务端，基于 Node.js ESM 与原生内置模块实现（零外部依赖），供 Antigravity 等 MCP 客户端直接调用本机 Flick daemon 操作桌面。

- 协议版本：`2024-11-05`（newline-delimited JSON-RPC 2.0 over stdio）
- Server 标识：`flick`
- 运行要求：Node.js 22+（已启动本机 Flick daemon）

---

## 一、Antigravity MCP 配置示例

在你的 Antigravity MCP 配置文件（例如 `mcp_config.json`）中添加 `flick` 服务项，将 `args` 中的路径替换为本机实际的 `flick-mcp.mjs` 绝对路径：

```json
{
  "mcpServers": {
    "flick": {
      "command": "node",
      "args": [
        "/绝对路径/flick/mcp/flick-mcp.mjs"
      ],
      "env": {
        "FLICK_TARGET_HOST": "127.0.0.1",
        "FLICK_PORT": "17890"
      }
    }
  }
}
```

Windows 路径示例（注意反斜杠转义）：

```json
{
  "mcpServers": {
    "flick": {
      "command": "node",
      "args": [
        "C:\\path\\to\\flick\\mcp\\flick-mcp.mjs"
      ],
      "env": {
        "FLICK_TARGET_HOST": "127.0.0.1",
        "FLICK_PORT": "17890"
      }
    }
  }
}
```

### 环境变量说明

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `FLICK_TARGET_HOST` | `127.0.0.1` | 目标 Flick daemon 主机地址（如本机 `127.0.0.1` 或 Tailscale 私网 IP `100.x.x.x`） |
| `FLICK_PORT` | `17890` | 目标 Flick daemon 监听端口 |
| `FLICK_TOKEN` | *(无)* | 可选。Bearer 认证 token，优先级高于 token 文件 |
| `FLICK_TIMEOUT_MS` | `30000` | 可选。单次请求 daemon 超时时间（毫秒） |

---

## 二、Token 配置方式

MCP server **绝不硬编码 token**，也**绝不将 token 输出到 stdout / stderr 日志**。读取顺序如下：

1. **优先读取环境变量 `FLICK_TOKEN`**（适合在受控环境中临时注入，或在客户端配置的 `env` 中提供）。
2. **推荐：写入本地文件 `~/.config/flick/token`**（避免将密钥直接明文写进 MCP 配置 JSON）：

Linux / macOS：

```bash
mkdir -p ~/.config/flick
chmod 700 ~/.config/flick
printf '%s\n' '<你的配对token>' > ~/.config/flick/token
chmod 600 ~/.config/flick/token
```

Windows PowerShell：

```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.config\flick" | Out-Null
Set-Content -Path "$env:USERPROFILE\.config\flick\token" -Value "<你的配对token>" -NoNewline
```

> 配对 token 可在首次启动 Flick daemon 时从控制台输出或 `daemon/token.txt` 中获取。

---

## 三、提供的工具面

| 工具名 | 对应 daemon API | 风险与安全语义 |
| --- | --- | --- |
| `flick_status` | `GET /v1/status` | 只读低风险：查看版本、忙碌/急停状态、待审批数、显示校准与运行时长 |
| `flick_observe` | `POST /v1/observe` | 只读低风险：获取 UIA 控件树（自动过滤无名空容器，支持 `interactiveOnly` / `nameContains`，密码控件脱敏），可选附带 PNG 截图 |
| `flick_act` | `POST /v1/act` | 批量执行键鼠动作（≤32 步，支持 `expect` 上下文断言与动作后短 settle）；高风险整批返回 202 挂起并提示 `batchId`，**绝不自动批准** |
| `flick_window` | `POST /v1/window` | 窗口 `list`/`focus`/`launch`/`close`；`close` 高风险返回 202 挂起待审批 |
| `flick_approve` | `POST /v1/approve` | 人工确认后按 `batchId` 与 `approved`（`true`/`false`）批准或拒绝挂起批次（也可在桌面右下角审批卡原地点击） |
| `flick_draw` | `POST /v1/draw*` | 屏幕透明叠加标注（`draw` / `measure` / `save` / `clear`），支持平滑铅笔动画与 `persist` 常驻保存 |
| `flick_stop` | `POST /v1/stop` | 远程急停（直通 daemon），立即中止当前批并置急停状态 |
| `flick_resume` | `POST /v1/resume` | 解除急停状态（直通 daemon） |

---

## 四、测试与握手验证

运行单元测试：

```bash
node --test mcp/test/flick-mcp.test.mjs
```

手动通过 stdio 验证 MCP 握手与工具列表：

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"0.1.0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"ping"}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/list"}' \
| node mcp/flick-mcp.mjs
```
