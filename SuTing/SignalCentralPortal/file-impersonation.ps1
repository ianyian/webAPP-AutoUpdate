$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$context = $null
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class FileImpersonation {
    [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern bool LogonUser(string user, string domain, string password, int type, int provider, out IntPtr token);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool CloseHandle(IntPtr handle);
    public static WindowsImpersonationContext Start(string user, string domain, string password) {
        IntPtr token;
        if (!LogonUser(user, domain, password, 2, 0, out token))
            throw new UnauthorizedAccessException("Windows logon failed. Win32 error=" + Marshal.GetLastWin32Error());
        try { return new WindowsIdentity(token).Impersonate(); }
        finally { CloseHandle(token); }
    }
}
'@
    $user = [string]$request.username
    $domain = ''
    if ($user.Contains('\')) {
        $parts = $user.Split('\', 2)
        $domain = $parts[0]
        $user = $parts[1]
    }
    $context = [FileImpersonation]::Start($user, $domain, [string]$request.password)
    if ($request.operation -eq 'list') {
        $items = @([System.IO.Directory]::EnumerateFileSystemEntries([string]$request.path) | ForEach-Object {
            $info = Get-Item -LiteralPath $_ -Force -ErrorAction Stop
            [ordered]@{
                name = $info.Name
                directory = ($info -is [System.IO.DirectoryInfo] -and -not ($info.Attributes -band [IO.FileAttributes]::ReparsePoint))
                file = ($info -is [System.IO.FileInfo] -and -not ($info.Attributes -band [IO.FileAttributes]::ReparsePoint))
                birthtimeMs = if ($info -is [System.IO.FileInfo]) { [DateTimeOffset]$info.CreationTimeUtc | ForEach-Object { $_.ToUnixTimeMilliseconds() } } else { 0 }
                modifiedMs = if ($info -is [System.IO.FileInfo]) { [DateTimeOffset]$info.LastWriteTimeUtc | ForEach-Object { $_.ToUnixTimeMilliseconds() } } else { 0 }
                size = if ($info -is [System.IO.FileInfo]) { $info.Length } else { 0 }
            }
        })
        [Console]::Out.Write((ConvertTo-Json -InputObject @{ items = $items } -Depth 4 -Compress))
    } elseif ($request.operation -eq 'read') {
        $bytes = [System.IO.File]::ReadAllBytes([string]$request.path)
        [Console]::Out.Write((ConvertTo-Json -InputObject @{ content = [Convert]::ToBase64String($bytes) } -Compress))
    } else {
        throw 'Unsupported file operation.'
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($context) { $context.Undo(); $context.Dispose() }
}
