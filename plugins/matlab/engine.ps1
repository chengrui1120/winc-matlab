# Windows PowerShell 5.1 bridge. stdin carries only action codes and request
# numbers. MATLAB code, paths, and replies stay on the authenticated socket.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$root = $env:WINC_ML_ROOT
$bridge = Join-Path $PSScriptRoot 'matlab'
$libs = Join-Path $root 'extern\dotnet\netstandard2.0'
$native = Join-Path $root 'extern\bin\win64'
$env:PATH = "$native;$root\bin\win64;$env:PATH"
[Environment]::CurrentDirectory = $native
Set-Location -LiteralPath $native
foreach ($name in @('Types','Runtime','Engine')) {
    $null = [Reflection.Assembly]::LoadFrom((Join-Path $libs "MathWorks.MATLAB.$name.dll"))
}

# Console.In is a synchronized reader on .NET Framework. An independent
# stream keeps cancellation available during an asynchronous MATLAB call.
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.Encoding]::ASCII)
$read = $reader.ReadLineAsync()
$engine = $null
try {
    $engine = [MathWorks.MATLAB.Engine.MATLABEngine]::StartMATLAB()
    $sync = [MathWorks.MATLAB.Types.RunOptions]::new([Console]::Out,[Console]::Error,0,$false)
    $null = $engine.cd($sync,"$bridge")
    # Resolve the worker once, before a project can change the search path.
    $worker = $engine.str2func('wm_session')
    $null = $engine.feval($sync,$worker,'open')
    while ($true) {
        if (-not $read.Wait(150)) {
            $null = $engine.feval($sync,$worker,'idle')
            continue
        }
        $command = $read.Result
        if ($null -eq $command -or $command -eq 'X') { break }
        $read = $reader.ReadLineAsync()
        if ($command -eq 'D') {
            $null = $engine.feval($sync,$worker,'one')
            continue
        }
        # A late cancellation must never interrupt a later request.
        if ($command -notmatch '^R([0-9]+)$') { continue }
        $cancel = 'C' + $Matches[1]
        $null = $engine.feval($sync,$worker,'fetch')
        $cts = [Threading.CancellationTokenSource]::new()
        $closing = $false
        try {
            $opts = [MathWorks.MATLAB.Types.RunOptions]::new([Console]::Out,[Console]::Error,$cts.Token,0)
            $run = $engine.feval($opts,$worker,'execute')
            while (-not $run.IsCompleted) {
                $index = [Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($run,$read))
                if ($index -eq 0) { break }
                $command = $read.Result
                $closing = $null -eq $command -or $command -eq 'X'
                if ($closing -or $command -eq $cancel) { $cts.Cancel() }
                if ($closing) { break }
                $read = $reader.ReadLineAsync()
            }
            $status = 'finish'
            try {
                $null = $run.GetAwaiter().GetResult()
            } catch {
                if (-not $cts.IsCancellationRequested) { throw }
                $status = 'interrupted'
            }
        } finally {
            $cts.Dispose()
        }
        if ($closing) { break }
        $null = $engine.feval($sync,$worker,$status)
    }
} finally {
    if ($null -ne $engine) { $engine.Dispose() }
    [MathWorks.MATLAB.Engine.MATLABEngine]::TerminateEngineClient()
    $reader.Dispose()
}
