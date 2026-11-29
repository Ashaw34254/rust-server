@echo off
rem Runs RustDeck in this window (for testing, or if you don't use the boot task).
rem Close the window or press Ctrl+C to stop RustDeck. A running Rust server keeps running.
title RustDeck
cd /d "%~dp0"
"%~dp0node\node.exe" "%~dp0backend\dist\index.js"
echo.
echo RustDeck stopped.
pause
