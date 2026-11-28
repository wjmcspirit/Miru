' Starts Miru Server in the tray, with no console window.
' Double-click this file, or let Windows run it at sign-in from the tray menu.
' An installed server has its own executable beside this file; a source checkout is run by Node.
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(fso.BuildPath(here, "tray"), "miru.ps1")
exe = fso.BuildPath(here, "Miru Server.exe")
args = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & script & """"
If fso.FileExists(exe) Then args = args & " -Exe """ & exe & """"
shell.CurrentDirectory = here
shell.Run "powershell.exe " & args, 0, False
