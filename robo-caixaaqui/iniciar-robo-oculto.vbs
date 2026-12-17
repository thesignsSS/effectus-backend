' Abre o robo sem janela: fechar terminais ou o Prompt de Comando nao desliga o robo.
' O que ele mostraria vai para logs\robo.log (ver-log-robo.bat). Para desligar: parar-robo.bat.
Option Explicit
Dim shell, fso, pasta, wmi, processos, p
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
pasta = fso.GetParentFolderName(WScript.ScriptFullName)

' Um robo so: se ja esta rodando, nao abre outro.
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set processos = wmi.ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name = 'cmd.exe'")
For Each p In processos
  If Not IsNull(p.CommandLine) Then
    If InStr(1, p.CommandLine, "iniciar-robo.bat", vbTextCompare) > 0 Then
      WScript.Quit 0
    End If
  End If
Next

shell.CurrentDirectory = pasta
shell.Run "cmd /c """"" & pasta & "\iniciar-robo.bat"" oculto""", 0, False
