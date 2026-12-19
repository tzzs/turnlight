param([Parameter(Mandatory)][string]$Scratch,[string]$PackagedExe)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path -LiteralPath "$PSScriptRoot\..").Path
$root=[IO.Path]::GetFullPath($Scratch)
if(Test-Path -LiteralPath $root){throw 'Use a new scratch directory'}
New-Item -ItemType Directory -Path $root | Out-Null
$nonce=[Guid]::NewGuid().ToString('N')
$env:TURNLIGHT_SMOKE_PRIVATE_DESKTOP=$nonce
$env:TURNLIGHT_SMOKE_NODE=(Get-Command node.exe).Source
$env:TURNLIGHT_SMOKE_REPO=$repo
$env:TURNLIGHT_SMOKE_OUTPUT=$root
$env:TURNLIGHT_SMOKE_PACKAGED_EXE=$PackagedExe
$worker=@'
$ErrorActionPreference='Stop'
$node=$env:TURNLIGHT_SMOKE_NODE
$repo=$env:TURNLIGHT_SMOKE_REPO
$out=$env:TURNLIGHT_SMOKE_OUTPUT
if($env:TURNLIGHT_SMOKE_PACKAGED_EXE) {
  & $node "$repo\scripts\smoke-packaged.cjs" $env:TURNLIGHT_SMOKE_PACKAGED_EXE "$out\captures" *> "$out\receipt.txt"
} else {
  & $node "$repo\scripts\smoke-runner.cjs" "$out\runs" *> "$out\receipt.txt"
}
exit $LASTEXITCODE
'@
$workerPath=Join-Path $root 'synthetic-worker.ps1'
$worker | Set-Content -Encoding utf8 -LiteralPath $workerPath
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class TurnlightSmokeDesktop {
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
 struct Start { public uint cb; public string reserved,desktop,title; public uint x,y,w,h,xch,ych,fill,flags; public ushort show,r2; public IntPtr r,stdin,stdout,stderr; }
 [StructLayout(LayoutKind.Sequential)]
 struct Info { public IntPtr process,thread; public uint pid,tid; }
 [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
 [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetUserObjectInformationW(IntPtr h,int i,StringBuilder s,uint n,out uint needed);
 [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateDesktopW(string n,IntPtr d,IntPtr dm,uint f,uint access,IntPtr sa);
 [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessW(string a,StringBuilder c,IntPtr pa,IntPtr ta,bool inh,uint f,IntPtr e,string wd,ref Start s,out Info pi);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h,out uint c);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h,uint e);
 public static int Run(string executable,string command,string cwd,string name) {
  var station=new StringBuilder(256); uint size;
  if(!GetUserObjectInformationW(GetProcessWindowStation(),2,station,512,out size)) throw new Win32Exception(Marshal.GetLastWin32Error());
  IntPtr desktop=CreateDesktopW(name,IntPtr.Zero,IntPtr.Zero,0,0x000F01FF,IntPtr.Zero);
  if(desktop==IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
  try {
   var startup=new Start(); startup.cb=(uint)Marshal.SizeOf<Start>(); startup.desktop=station.ToString()+"\\"+name;
   Info child;
   if(!CreateProcessW(executable,new StringBuilder(command),IntPtr.Zero,IntPtr.Zero,false,0x08000000,IntPtr.Zero,cwd,ref startup,out child))
    throw new Win32Exception(Marshal.GetLastWin32Error());
   try {
    if(WaitForSingleObject(child.process,115000)!=0){TerminateProcess(child.process,124);return 124;}
    uint code;if(!GetExitCodeProcess(child.process,out code)) throw new Win32Exception(Marshal.GetLastWin32Error());
    return (int)code;
   } finally {CloseHandle(child.thread);CloseHandle(child.process);}
  } finally {CloseDesktop(desktop);}
 }
}
'@
$shell=(Get-Process -Id $PID).Path
$line='"'+$shell+'" -NoProfile -File "'+$workerPath+'"'
$code=[TurnlightSmokeDesktop]::Run($shell,$line,$repo,"TurnlightSmoke_$nonce")
if(Test-Path -LiteralPath "$root\receipt.txt"){Get-Content -LiteralPath "$root\receipt.txt"}
"Evidence: $root"
exit $code
