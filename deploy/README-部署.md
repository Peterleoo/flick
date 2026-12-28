# Flick 家里电脑部署说明

本工具用于让 VM 侧的 Muse 通过 Tailscale 私网安全操作本机桌面（只监听 Tailscale 地址，不开放公网）。

## 一、环境准备

1. 已安装并登录 **Tailscale**（确保本机已分配 `100.x.x.x` 地址）。
2. 已安装 **Node.js 22+**（若未安装，双击脚本会提示前往 `https://nodejs.org` 下载安装）。

## 二、解压与启动

1. 将安装包解压到本机任意目录，保持目录结构如下：
   ```text
   flick/
     daemon/
     deploy/
       start.bat
       README-部署.md
   ```
2. 打开 `flick\deploy`，**双击 `start.bat`** 启动（窗口标题为 `Flick daemon`）。
3. **首次运行需联网**：脚本检测到未安装原生绑定库 `koffi` 时，会自动执行 `npm install --omit=dev` 安装依赖，之后无需重复安装。

## 三、配对 Muse

启动成功后，黑色控制台窗口会打印监听地址与配对 Token，例如：

```text
[desktop-hand] 监听地址: http://100.64.1.2:17890
[desktop-hand] 配对 Token: <一串随机十六进制字符>
```

- 将控制台显示的 **配对 Token** 发给 Muse 完成配对（Token 会自动保存在 `daemon\token.txt`，后续重启继续有效，无需重复配对）。
- 请勿将该 Token 公开分享；Token 不会写入动作日志。

## 四、日常使用与安全保障

- **只监听 Tailscale 私网**：daemon 启动时会自动检测本机 `100.64.0.0/10` 段 Tailscale 地址并仅监听该地址，拒绝绑定 `0.0.0.0` 或任何公网地址。若未开 Tailscale，启动会直接报错提示。
- **Esc 急停**：运行期间随时按键盘 **`Esc`** 键，daemon 会立即中止当前动作、取消所有待审批任务并进入急停状态，需手动恢复后才能继续操作。
- **高风险拦截**：发送、删除、付款、提交及关闭窗口等高风险操作会自动挂起，必须人工批准后才会执行。
- **无黑框静默常驻**：首次通过 `start.bat` 安装完 `koffi` 并完成配对后，日常可直接双击 `deploy\start-silent.vbs` 无黑框后台启动（日志写入 `daemon\daemon.log`）。
- **托盘一键控制**：右键系统托盘图标可一键禁用/启用、打开标注保存目录或动作日志目录、或优雅退出 Flick。
- **关闭即停**：若使用 `start.bat` 启动，关闭控制台窗口（或按 `Ctrl+C`）即停止；若使用 `start-silent.vbs` 启动，右键托盘选择「退出 Flick」即可完全停止 daemon。
