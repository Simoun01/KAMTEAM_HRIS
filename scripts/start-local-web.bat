@echo off
REM KAM TEAM HRIS - web edition, local development server.
REM Copy .env.example to .env and fill in your Supabase settings first.
cd /d "%~dp0.."
if not exist ".env" (
  echo No .env file found. Copy .env.example to .env and fill in your Supabase settings.
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo Installing dependencies...
  call npm install --omit=dev --ignore-scripts
)
set NODE_ENV=development
node src/server.js
pause
