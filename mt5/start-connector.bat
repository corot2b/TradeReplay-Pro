@echo off
title TradeReplay Pro - MetaTrader 5 read-only connector
cd /d "%~dp0"
echo Checking Python...
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3 was not found. Install it from https://www.python.org/downloads/
  echo and tick "Add python.exe to PATH" during setup, then run this file again.
  pause
  exit /b 1
)
echo Installing the read-only MT5 packages (first run only)...
python -m pip install --quiet --disable-pip-version-check MetaTrader5 requests
if errorlevel 1 (
  echo Could not install the packages. Check the internet connection and try again.
  pause
  exit /b 1
)
echo Starting. Keep this window open while you use TradeReplay Pro's Live Trade view.
echo Account login: TradeReplay Pro -> Live Trade -> Add account. The connector picks it up by itself.
python connector.py
echo.
echo Connector stopped.
pause
