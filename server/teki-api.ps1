# teki-api.ps1 - TEKI SUPPORT API helpers. Load with:  . .\teki-api.ps1

function Set-TekiEnv {
  param([Parameter(Mandatory)][string]$Name, [switch]$Secret)
  if ($Secret) {
    $s = Read-Host "Paste $Name (hidden)" -AsSecureString
    $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR(
      [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
  } else {
    $value = Read-Host "Enter $Name"
  }
  $path  = Join-Path (Get-Location) '.env'
  $lines = @(if (Test-Path $path) { Get-Content $path })
  $found = $false
  $lines = @(foreach ($l in $lines) {
    if ($l -match "^$Name=") { $found = $true; "$Name=$value" } else { $l }
  })
  if (-not $found) { $lines += "$Name=$value" }
  [IO.File]::WriteAllLines($path, [string[]]$lines)   # UTF-8, no BOM
  Set-Item -Path "Env:$Name" -Value $value
  Write-Host "$Name saved to .env" -ForegroundColor Green
}

function Import-TekiEnv {
  Get-Content .env | ForEach-Object {
    if ($_ -match '^\s*([A-Za-z0-9_]+)\s*=(.*)$' -and $Matches[2].Trim()) {
      Set-Item -Path ("Env:" + $Matches[1]) -Value $Matches[2].Trim()
    }
  }
  Write-Host 'Loaded .env into this PowerShell window' -ForegroundColor Green
}

function Invoke-TekiApi {
  param([string]$Uri, [hashtable]$Headers = @{}, $Body, [string]$Method = 'Post')
  try {
    $bytes = $null
    if ($Body) { $bytes = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 10)) }
    Invoke-RestMethod -Method $Method -Uri $Uri -Headers $Headers `
      -ContentType 'application/json' -Body $bytes -TimeoutSec 60
  } catch {
    Write-Host "FAILED: $($_.Exception.Message)" -ForegroundColor Red
    if ($_.ErrorDetails.Message) { Write-Host $_.ErrorDetails.Message -ForegroundColor Yellow }
  }
}
