# Agent 桌面手 MVP 规格（第 1 期，家里电脑）

日期：2026-12-26。依据：方案-agent桌面手-v1.md、审计报告-第0期.md、总经理批复（高风险停批、Valen-Decision 默认关不接、密码控件脱敏先行）。
代码走 agy 出实现，程序开发给规格/审代码/跑测试/集成。登录凭据不进 agy 提示词。

## 目录

~/workspace/desktop-hand/
  daemon/          Node daemon（跑在 Peter 家里 Windows 电脑）
    package.json   依赖仅 koffi 3.5.0；engines node>=22.12；type module
    src/main.mjs       入口：读配置、DPI 感知、起 HTTP 服务
    src/config.mjs     配置：bind 地址、端口、token 文件、日志路径
    src/server.mjs     HTTP 路由 + Bearer 鉴权
    src/native.mjs     koffi 绑定：user32/kernel32/dwmapi/gdi32（SendInput、GetLastInputInfo、窗口枚举、BitBlt）
    src/uia.mjs        UIA 控件树读取（借 ax-windows.mjs 方法：CacheRequest 不缓存 Name/Value、密码脱敏、预算）
    src/inject.mjs     输入注入（借 windows.mjs 守卫：焦点守卫、忙碌让行、合成宽限、部分失败释放、Unicode 分片）
    src/capture.mjs    BitBlt 区域/窗口截图 -> JPEG base64（无第三方编码库时输出 BMP base64 亦可，注明格式）
    src/observe.mjs    observe 组装：控件树 + 编号 + diff
    src/act.mjs        act 批量执行器：步间本地等待/轮询、失败停步
    src/window.mjs     window list/focus/launch/close
    src/safety.mjs     风险分级 + 高风险挂起审批 + Esc 急停 + 动作日志
    test/*.test.mjs    纯逻辑单测（native 层可注入 stub，VM 上能跑）
  helper/          VM 侧 Python 连接器
    desktop_hand.py    客户端：经 Tailscale 隧道代理（socat PROXY 模式，同 wechat_socks.py）连 daemon
    test_desktop_hand.py  mock HTTP 单测
  deploy/
    start.bat          Peter 双击启动：查 node -> npm install koffi（首次）-> 起 daemon 并显示 token 与地址
    README-部署.md     一页说明

借用上游模式的文件（inject.mjs、uia.mjs、safety.mjs 的鉴权部分）文件头注明：
"Adapted from Valen-Team/open-skydive (Apache License 2.0)" 并保留许可证声明行。

## daemon 通用规则

- 只绑 Tailscale 地址：配置 bind 必须是 100.64.0.0/10 段地址或 127.0.0.1（本机调试），拒绝 0.0.0.0 与公网地址，绑错直接退出报错。默认端口 17890。
- Bearer token 鉴权：首次启动生成随机 token 存 daemon 目录 token.txt（仅当前用户可读的 ACL 尽力而为），控制台打印一次供配对；请求无 token 或错 token 一律 401。token 不进日志。
- 全程物理像素坐标。进程启动设 DPI 感知（SetProcessDpiAwarenessContext -4，失败回退 SetProcessDPIAware）。
- 截图不落盘（只回 base64）；动作日志追加 JSONL（时间/工具/目标摘要/结果），不记 token、不记密码控件内容、不记 type 的全文（只记长度）。
- Valen-Decision 不接；无任何截图外发。

## API

GET /v1/status -> {ok, version, busy, stopped, pendingApprovals, uptimeSec}
POST /v1/observe {window?: "hwnd:pid"|"foreground", region?: {x,y,width,height}, screenshot?: bool, maxNodes?: int}
  -> {ok, observationId, window:{hwnd,pid,title,process,rect}, controls:[{id,role,name,rect,enabled,focused,selected?,checked?,expanded?,sensitive?}], screenshot?: {format,data}, truncated: bool}
  - 控件编号 id 在本次观察内唯一、稳定排序；密码/敏感控件 name 脱敏为 "" 并标 sensitive:true，永不读其 Value/Text。
  - 默认不带截图；screenshot:true 才截（region 或窗口区域）。
  - 预算：默认 150ms/120 节点（可调 maxNodes 上限 400），超限 truncated:true。
POST /v1/act {actions:[...], goal?: string, dryRun?: bool}
  动作：{type:"click"|"doubleClick"|"rightClick", target:{control:"c12"}|{x,y}}
        {type:"type", text} {type:"key", keys:"ctrl+s"} {type:"scroll", dy, dx?, target?}
        {type:"drag", from:{x,y}, to:{x,y}} {type:"wait", ms} {type:"waitFor", controlName?: string, timeoutMs}
  -> {ok, results:[{index, ok, error?}], stoppedAt?: index, observation?: 同 observe 结构（动作后控件树 diff 摘要：changed:[...], removed:[ids]）}
  - 一次最多 32 步；步间本地等待（waitFor 轮询控件出现，默认超时 5000ms）。
  - target 用 control 编号时，执行前复核控件仍在原位（rect 容差 4px），位移则按 name+role 重新定位，找不到停步报错，不盲点。
  - dryRun:true 只校验不执行，回报每步将做什么与风险等级。
  - 高风险步（见安全闸）整批挂起：返回 202 {ok:false, pendingApproval:{batchId, goal, steps:[摘要], highRiskSteps:[index...]}}，不执行任何一步（整批报备、这类单独批）。
POST /v1/approve {batchId, approve: bool} -> 批准则执行整批并回 act 结果；拒绝则丢弃整批。
POST /v1/window {op:"list"|"focus"|"launch"|"close", target?: "hwnd:pid", path?: string, args?: [string]}
  -> list: [{hwnd,pid,title,process,rect,foreground}]；focus/launch/close 回结果。close 属高风险，走挂起审批。
POST /v1/stop {clear?: bool} -> 停当前执行、取消挂起审批、置 stopped 状态（status 可见），POST /v1/resume 恢复。

## 安全闸（safety.mjs）

- 风险分级：
  - 低：observe、scroll、move、wait、waitFor、window list/focus。
  - 中：click/doubleClick/rightClick 普通控件、type、key（非危险组合）、drag、window launch。整批报备（日志+goal）后自动执行。
  - 高：目标控件 name 命中关键词（发送|删除|付款|支付|提交|确认支付|send|delete|pay|submit|remove，大小写不敏感）、window close、key 含 delete 且焦点在文件管理器类窗口（MVP 先按关键词+close 两条，宁严勿松）。高风险整批挂起等 /v1/approve。
  - 调用方可显式标 risk:"high" 升级，不可降级 daemon 判定。
- Esc 急停：daemon 轮询 GetAsyncKeyState(VK_ESCAPE)，按下立即中止当前批、取消挂起、置 stopped；/v1/resume 才恢复。注入前若 Esc 或修饰键被按住，拒绝注入。
- 忙碌让行：GetLastInputInfo 检测到非合成的手动输入（借 windows.mjs 合成宽限模式），act 暂停并回报 {busy:true}，不抢前台；type/key 前焦点守卫（前台窗口+子焦点双核对）不过则停步报错。
- 密码脱敏：observe 永不返回密码控件的 name/value；type 到敏感控件允许（登录场景），但日志只记长度。

## helper（Python，VM 侧）

- 连接：复用 wechat_socks.py 的 socat PROXY 隧道模式，本地转发口 17891 -> 100.64.1.2:17890；token 从环境变量 DESKTOP_HAND_TOKEN 或 ~/.config/desktop-hand/token 读，不硬编码、不打印。
- 函数：status()/observe(...)/act(actions, goal)/approve(batch_id, ok)/window(op,...)/stop()/resume()，返回 dict；超时与错误抛 DesktopHandError 带状态码。
- CLI：python3 desktop_hand.py status|observe|window-list，输出 JSON。

## 测试（VM 上可跑）

- daemon 纯逻辑：风险分级（关键词命中/不命中、close 高风险、显式升级不可降级）、act 校验（步数上限、未知动作、dryRun 不执行）、observe diff、bind 地址拒绝 0.0.0.0、token 鉴权 401。native 层全部注入 stub。
- helper：mock HTTP 服务验请求形状、202 挂起透传、错误抛错。
- 真机验收（家里电脑，部署后）：任务 A Chrome 打开指定页填三字段截图核对；任务 B 本地应用十步操作；同任务对比现桌面控制耗时 ≤1/3、点错 0；安全三项：高风险确实挂起、Esc 确实停、非 tailnet 连不上（绑地址校验+VM 外网不可达）。

## 部署

- deploy/start.bat：cd 到 daemon 目录；where node 查不到则提示装 Node 22+ 并暂停；node_modules 无 koffi 则 npm install --omit=dev；node src/main.mjs（bind 默认自动取本机 100.x Tailscale 地址，取不到则报错提示先开 Tailscale）。
- 打包：daemon+deploy 打 zip 放 ~/workspace/desktop-hand/deploy/desktop-hand-mvp.zip，文件经设备 files 写入家里电脑，Peter 双击 start.bat 一次，控制台显示 token 后配对 helper。
