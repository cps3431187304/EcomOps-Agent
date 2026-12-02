@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo.
echo   运策 · 电商运营智能体
echo   ----------------------------------------
where node >nul 2>nul
if errorlevel 1 (
  echo   [错误] 未检测到 Node.js，请先安装 Node 18 或更高版本：
  echo   https://nodejs.org/
  pause
  exit /b 1
)

if not exist ".env" (
  if exist ".env.example" (
    copy ".env.example" ".env" >nul
    echo   已生成 .env（默认离线模式，可直接使用）
  )
)

echo   正在启动，浏览器将自动打开 http://127.0.0.1:8787
echo   关闭此窗口即停止服务
echo.

start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8787"
node src\server.js
pause
