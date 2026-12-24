[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet("Help", "Preflight", "Render", "Fframes")]
    [string]$Action = "Help",

    [string]$Target,

    [ValidateSet("16:9", "9:16")]
    [string]$Aspect = "16:9",

    [string]$Output,

    [string]$ModulePath,

    [switch]$WithVoice,

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$ModuleArgs
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Continue"
$root = $PSScriptRoot

function Show-Help {
    @"
Video Production helper

  .\Start-VideoProduction.ps1
  .\Start-VideoProduction.ps1 -Action Preflight
  .\Start-VideoProduction.ps1 -Action Render -Target out\my-video\scene\index.html -Aspect 16:9 -Output out\my-video\my-video.mp4
  .\Start-VideoProduction.ps1 -Action Fframes -ModulePath D:\tools\fframes\path\to\module.mjs -ModuleArgs "--help"

Help and Preflight do not render video or access the network.
Render uses the existing core/build-film.mjs renderer. It is narration-free unless -WithVoice is explicit;
-WithVoice may make a narration provider network request.
Fframes runs only the local module you explicitly supply with -ModulePath; nothing is downloaded or installed.
Use CHROME_PATH to select Chrome and EXPLAINER_PYTHON or PYTHON to select Python,
for example .venv\Scripts\python.exe if that environment contains the required packages.
"@ | Write-Host
}

function Get-CommandVersion {
    param([string]$Name, [string[]]$ArgumentList = @("--version"))

    $command = Get-Command $Name -ErrorAction SilentlyContinue
    if ($null -eq $command) {
        return [pscustomobject]@{ Name = $Name; Passed = $false; Detail = "Not found on PATH."; Path = $null }
    }

    $version = ""
    $exitCode = $null
    $previousErrorAction = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $versionLines = @(& $command.Source @ArgumentList 2>$null)
        $exitCode = $LASTEXITCODE
        if ($versionLines.Count -gt 0 -and $null -ne $versionLines[0]) { $version = $versionLines[0].ToString().Trim() }
        if ($exitCode -ne 0) {
            return [pscustomobject]@{ Name = $Name; Passed = $false; Detail = "Version check exited with code $exitCode."; Path = $command.Source }
        }
        $detail = if ($version) { $version } else { "Found; version command returned no output." }
        return [pscustomobject]@{ Name = $Name; Passed = $true; Detail = $detail; Path = $command.Source }
    }
    catch {
        return [pscustomobject]@{ Name = $Name; Passed = $false; Detail = "Found, but its version check failed: $($_.Exception.Message)"; Path = $command.Source }
    }
    finally {
        $ErrorActionPreference = $previousErrorAction
    }
}

function Test-Preflight {
    $checks = @(
        (Get-CommandVersion -Name "node"),
        (Get-CommandVersion -Name "ffmpeg" -ArgumentList @("-version")),
        (Get-CommandVersion -Name "ffprobe" -ArgumentList @("-version"))
    )

    $python = if ($env:EXPLAINER_PYTHON) { $env:EXPLAINER_PYTHON } elseif ($env:PYTHON) { $env:PYTHON } else { "python" }
    $pythonArguments = @("-c", "import sys, numpy, scipy, PIL; assert sys.version_info[0] >= 3; print(sys.version.split()[0])")
    $pythonCheck = Get-CommandVersion -Name $python -ArgumentList $pythonArguments
    if (-not $pythonCheck.Passed -and -not $env:EXPLAINER_PYTHON -and -not $env:PYTHON -and $python -eq "python") {
        $pythonCheck = Get-CommandVersion -Name "py" -ArgumentList (@("-3") + $pythonArguments)
    }
    $checks += $pythonCheck

    $chrome = $env:CHROME_PATH
    if (-not $chrome) {
        $programFiles = if ($env:PROGRAMFILES) { $env:PROGRAMFILES } else { "C:\Program Files" }
        $programFilesX86 = if (${env:PROGRAMFILES(X86)}) { ${env:PROGRAMFILES(X86)} } else { "C:\Program Files (x86)" }
        $localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { "" }
        $candidates = @(
            (Join-Path $programFiles "Google\Chrome\Application\chrome.exe"),
            (Join-Path $programFilesX86 "Google\Chrome\Application\chrome.exe"),
            (Join-Path $localAppData "Google\Chrome\Application\chrome.exe"),
            (Join-Path $programFiles "Microsoft\Edge\Application\msedge.exe")
        )
        $chrome = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
    }
    $checks += [pscustomobject]@{
        Name = "Chrome/Chromium"
        Passed = [bool]$chrome -and (Test-Path -LiteralPath $chrome -PathType Leaf)
        Detail = if ($chrome) { "Set CHROME_PATH if you use a different browser." } else { "Not found. Set CHROME_PATH to Chrome, Chromium, or Edge." }
        Path = $chrome
    }

    $dependencies = Join-Path $root "node_modules\playwright-core\package.json"
    $checks += [pscustomobject]@{
        Name = "Node dependencies"
        Passed = Test-Path -LiteralPath $dependencies -PathType Leaf
        Detail = if (Test-Path -LiteralPath $dependencies -PathType Leaf) { "playwright-core is installed." } else { "Run npm install in $root." }
        Path = $dependencies
    }

    $renderer = Join-Path $root "core\build-film.mjs"
    $checks += [pscustomobject]@{
        Name = "Existing renderer"
        Passed = Test-Path -LiteralPath $renderer -PathType Leaf
        Detail = "The existing renderer is left unchanged."
        Path = $renderer
    }

    $checks | ForEach-Object {
        $status = if ($_.Passed) { "PASS" } else { "CHECK" }
        Write-Host ("[{0}] {1}: {2}" -f $status, $_.Name, $_.Detail)
        if ($_.Path) { Write-Host ("     {0}" -f $_.Path) }
    }

    if ($checks | Where-Object { -not $_.Passed }) {
        Write-Host "Some requirements need attention. No files were changed and nothing was rendered."
        return $false
    }

    Write-Host "Basic requirements passed, including Python packages used by renderer QA and audio."
    return $true
}

function Invoke-ExistingRenderer {
    if (-not $Target) { throw "Render requires -Target with a style ID or scene HTML path." }
    if (-not $Output) { throw "Render requires -Output with an .mp4 path to prevent accidental writes." }
    if ($Output -notmatch "\.mp4$") { throw "Render output must end in .mp4." }

    $arguments = @((Join-Path $root "core\build-film.mjs"), $Target, "--aspect", $Aspect, "--out", $Output)
    if (-not $WithVoice) { $arguments += "--no-voice" }
    if ($WithVoice) {
        Write-Host "Running the existing renderer with narration. This may make a narration provider network request."
    } else {
        Write-Host "Running the existing renderer without narration or narration provider requests."
    }
    & node @arguments
    if ($LASTEXITCODE -ne 0) { throw "Renderer exited with code $LASTEXITCODE." }
}

function Invoke-LocalFframesModule {
    if (-not $ModulePath) {
        throw "Fframes is optional and is not bundled. Supply an existing local module explicitly with -ModulePath; no download will be attempted."
    }

    $resolvedModule = (Resolve-Path -LiteralPath $ModulePath -ErrorAction Stop).Path
    if (-not (Test-Path -LiteralPath $resolvedModule -PathType Leaf)) { throw "ModulePath must point to a file." }
    if ([System.IO.Path]::GetExtension($resolvedModule) -ne ".mjs") {
        throw "This pilot accepts only an explicit local .mjs module. No fframes renderer is bundled."
    }

    Write-Host "Running only the explicitly supplied local module: $resolvedModule"
    & node $resolvedModule @ModuleArgs
    if ($LASTEXITCODE -ne 0) { throw "Module exited with code $LASTEXITCODE." }
}

$exitCode = 0
try {
    switch ($Action) {
        "Help" { Show-Help }
        "Preflight" {
            if (-not (Test-Preflight)) { $exitCode = 2 }
        }
        "Render" { Invoke-ExistingRenderer }
        "Fframes" { Invoke-LocalFframesModule }
    }
}
catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    $exitCode = 1
}
exit $exitCode
