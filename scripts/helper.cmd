@echo off
rem Builds vantage-helper.exe for both architectures. Static CRT and subsystem
rem 6.01: the file must run on a clean Windows 7 without redistributables.
setlocal
cd /d "%~dp0.."
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set VS=%%i
call :one x64 x64 || exit /b 1
call :one x64_x86 ia32 || exit /b 1
exit /b 0

:one
setlocal
call "%VS%\VC\Auxiliary\Build\vcvarsall.bat" %1 >nul || exit /b 1
if not exist resources\core\%2 mkdir resources\core\%2
rc /nologo /fo native\helper.res native\helper.rc || exit /b 1
cl /nologo /O1 /MT /W3 /utf-8 /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0601 /Fonative\ native\helper.c native\helper.res /Fe:resources\core\%2\vantage-helper.exe /link /SUBSYSTEM:WINDOWS,6.01 /ENTRY:wmainCRTStartup wininet.lib advapi32.lib shell32.lib user32.lib || exit /b 1
exit /b 0
