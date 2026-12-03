@echo off
rem 传动比编辑台 · Windows 启动脚本
cd /d "%~dp0"
set PORT=8123
echo.
echo   传动比编辑台 · 五挡齿轮组 + 赛道试车台
echo   五挡齿轮组: http://localhost:%PORT%/index.html#gearbox
echo   赛道试车台: http://localhost:%PORT%/index.html#bench
echo.
start "" cmd /c "timeout /t 2 >nul & start """" http://localhost:%PORT%/index.html#gearbox"
where python >nul 2>nul && (
  python -m http.server %PORT%
) || (
  node tools\serve.mjs --port %PORT%
)
