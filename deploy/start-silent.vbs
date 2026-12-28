' Flick daemon 无黑框静默后台启动脚本
' 双击即可在系统托盘常驻运行；右键托盘图标可禁用/启用、打开目录或退出。
Option Explicit

Dim fso, shell, scriptDir, daemonDir, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
daemonDir = fso.GetAbsolutePathName(scriptDir & "\..\daemon")

If Not fso.FolderExists(daemonDir) Then
  MsgBox "未找到 daemon 目录：" & daemonDir, vbCritical, "Flick"
  WScript.Quit 1
End If

If Not fso.FolderExists(daemonDir & "\node_modules\koffi") Then
  MsgBox "首次运行请先双击 start.bat 安装原生依赖 koffi。", vbInformation, "Flick"
  WScript.Quit 1
End If

shell.CurrentDirectory = daemonDir
cmd = "cmd.exe /c node src\main.mjs >> daemon.log 2>&1"
shell.Run cmd, 0, False
