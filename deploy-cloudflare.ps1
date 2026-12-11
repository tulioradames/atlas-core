<#
.SYNOPSIS
  Publica um pacote estatico do Atlas (Workers Static Assets) no Cloudflare,
  sem depender de wrangler/node - so PowerShell + a REST API do Cloudflare.

.DESCRIPTION
  Enumera os arquivos web reais do app (nao os arquivos internos do
  repositorio - ver $IncludeDirs/$IncludeFiles), calcula o hash de cada um,
  abre uma sessao de upload de assets, envia so os arquivos cujo hash ainda
  nao existe no Cloudflare, e publica uma nova versao do Worker apontando
  para o manifest resultante.

  Config do assets (html_handling/not_found_handling/serve_directly) e
  compatibility_date replicam exatamente o que ja estava publicado nos dois
  Workers em 2026-08 (confirmado via GET .../versions/{id} antes de escrever
  este script) - nao mude sem antes confirmar contra o Worker real.

.PARAMETER Target
  "homolog" (padrao, seguro) ou "producao". Resolve SourceDir/ScriptName
  automaticamente. Publicar em producao SEMPRE pede confirmacao explicita,
  mesmo com -Target producao passado.

.PARAMETER SourceDir
  Sobrescreve a pasta de origem (normalmente nao precisa - use -Target).

.PARAMETER ScriptName
  Sobrescreve o nome do Worker (normalmente nao precisa - use -Target).

.PARAMETER SkipTests
  Pula a bateria de testes automaticos que roda ANTES de publicar (V2.4.2).
  Existe so para emergencia (ex.: hotfix com o VS Code indisponivel na
  maquina). O uso fica registrado em destaque na saida do deploy - se voce
  esta usando isso numa publicacao normal, o problema e outro.

.PARAMETER Confirm
  Obrigatorio quando -Target producao: precisa ser exatamente a frase
  'publicar em producao'. Nao usa Read-Host de proposito - prompts
  interativos nao funcionam em shells nao-interativos (inclusive o do
  proprio Claude Code), entao a confirmacao e sempre um parametro explicito,
  digitado por uma pessoa ou passado por um agente depois de um "sim" real
  em conversa - nunca com um valor padrao.

.EXAMPLE
  .\deploy-cloudflare.ps1
  Publica Atlas_Core_V2_2_0_DEV_HOMOLOGACAO em SEU-WORKER-HOMOLOG (padrao seguro).

.EXAMPLE
  .\deploy-cloudflare.ps1 -Target producao -Confirm "publicar em producao"
  Publica Atlas_Core_V2_2_0_DEV em atlas (produção oficial).
#>
param(
  [ValidateSet("homolog", "producao")]
  [string]$Target = "homolog",
  [string]$SourceDir,
  [string]$ScriptName,
  [string]$Confirm = "",
  [switch]$SkipTests
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Net.Http

$AccountId = ""   # descoberto pela API a partir do proprio token (ver abaixo)
$CloudflareTokenPath = Join-Path $HOME ".atlas-secrets\cloudflare_token.txt"

$presets = @{
  homolog  = @{
    SourceDir  = $PSScriptRoot
    ScriptName = "SEU-WORKER-HOMOLOG"
    Backend    = "https://homolog.seu-backend.exemplo.com.br"
    PublicUrl  = "https://SEU-WORKER-HOMOLOG.workers.dev"
  }
  producao = @{
    SourceDir  = $PSScriptRoot
    ScriptName = "SEU-WORKER-PRODUCAO"
    Backend    = "https://seu-backend.exemplo.com.br"
    PublicUrl  = "https://SEU-WORKER-PRODUCAO.workers.dev"
  }
}

if (-not $SourceDir) { $SourceDir = $presets[$Target].SourceDir }
if (-not $ScriptName) { $ScriptName = $presets[$Target].ScriptName }

if ($ScriptName -ne $presets[$Target].ScriptName) {
  throw "Worker incompatível com o ambiente '$Target'. Esperado: $($presets[$Target].ScriptName)."
}

if (($Target -eq "producao" -or $ScriptName -eq $presets.producao.ScriptName) -and $Confirm -ne "publicar em producao") {
  Write-Warning "Voce esta publicando em PRODUCAO OFICIAL (Worker '$ScriptName')."
  Write-Warning "SourceDir: $SourceDir"
  Write-Output "Cancelado - passe -Confirm 'publicar em producao' para seguir (nao ha prompt interativo, ver ajuda do script)."
  exit 1
}

if (-not (Test-Path $SourceDir)) { throw "Pasta de origem nao encontrada: $SourceDir" }
if (-not (Test-Path $CloudflareTokenPath)) { throw "Token do Cloudflare nao encontrado em $CloudflareTokenPath" }

$configPath = Join-Path $SourceDir "config\config.js"
$appPath = Join-Path $SourceDir "js\v2.js"
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { throw "Configuracao ausente: $configPath" }
if (-not (Test-Path -LiteralPath $appPath -PathType Leaf)) { throw "Aplicacao ausente: $appPath" }
$configSource = [System.IO.File]::ReadAllText($configPath)
# A trava compara a URL inteira da API propria para impedir que um pacote de
# homologacao seja publicado em producao, ou vice-versa.
$backendEsperado = $presets[$Target].PublicUrl
if ($backendEsperado) {
  $backendMatch = [regex]::Match($configSource, 'API_URL:\s*"([^"]+)"', 'IgnoreCase')
  if (-not $backendMatch.Success -or $backendMatch.Groups[1].Value.TrimEnd('/') -ne $backendEsperado) {
    $achado = if ($backendMatch.Success) { $backendMatch.Groups[1].Value } else { '(nao encontrado)' }
    throw "A origem da API configurada no pacote ($achado) nao e a do ambiente '$Target' ($backendEsperado)."
  }
}
if ($configSource -match 'supabase\.co') { throw "O pacote ainda aponta para um backend legado no config.js." }
$appSource = [System.IO.File]::ReadAllText($appPath)
$buildMatch = [regex]::Match($appSource, "const ATLAS_BUILD = '([^']+)'", 'IgnoreCase')
if (-not $buildMatch.Success) { throw "ATLAS_BUILD nao encontrado em js\v2.js." }
$ExpectedBuild = $buildMatch.Groups[1].Value

# ---------------------------------------------------------------------------
# V2.4.2 - Bateria de testes ANTES de publicar.
#
# Ate a V2.4.1 este script conferia o ambiente, o backend e a saude
# do site depois de publicar - mas nunca rodava um teste sequer. Dava para
# publicar em producao um pacote que falharia na auditoria estatica, desde que
# a versao e o ambiente estivessem certos. "Rodar os testes" era um passo
# escrito no AGENTS.md, dependente de alguem lembrar.
#
# Esta maquina nao tem Node instalado: o Electron embutido no VS Code roda
# como Node quando recebe ELECTRON_RUN_AS_NODE=1. A funcao abaixo tenta o node
# do PATH primeiro e cai para o VS Code em seguida.
# ---------------------------------------------------------------------------
function Resolve-AtlasNode {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if ($node) { return [pscustomobject]@{ Exe = $node.Source; Electron = $false; Label = "node do PATH" } }
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA "Programs\Microsoft VS Code\Code.exe"),
    (Join-Path ${env:ProgramFiles} "Microsoft VS Code\Code.exe")
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
      return [pscustomobject]@{ Exe = $candidate; Electron = $true; Label = "Electron do VS Code" }
    }
  }
  return $null
}

function Invoke-AtlasTests {
  param([string]$PackageDir)

  $testsDir = Join-Path $PackageDir "tests"
  if (-not (Test-Path -LiteralPath $testsDir -PathType Container)) {
    throw "Pasta de testes ausente em $PackageDir - publicacao abortada."
  }

  $runner = Resolve-AtlasNode
  if (-not $runner) {
    throw "Nenhum interpretador Node encontrado (nem 'node' no PATH, nem o VS Code). Instale o Node ou use -SkipTests por sua conta e risco."
  }

  # A lista oficial fica em package.json. Arquivos auxiliares, ensaios manuais
  # e testes de integracao com navegador/banco nao devem entrar por acidente
  # apenas porque terminam em .cjs.
  $packagePath = Join-Path $PackageDir "package.json"
  if (-not (Test-Path -LiteralPath $packagePath -PathType Leaf)) {
    throw "package.json ausente em $PackageDir - publicacao abortada."
  }
  $package = Get-Content -LiteralPath $packagePath -Raw | ConvertFrom-Json
  $testCommand = [string]$package.scripts.'test:all'
  $suiteMatches = [regex]::Matches($testCommand, 'node\s+tests/([A-Za-z0-9._-]+\.cjs)')
  $suites = @($suiteMatches | ForEach-Object {
    $suitePath = Join-Path $testsDir $_.Groups[1].Value
    if (-not (Test-Path -LiteralPath $suitePath -PathType Leaf)) {
      throw "Suite declarada em test:all nao encontrada: $suitePath"
    }
    Get-Item -LiteralPath $suitePath
  })

  if (-not $suites) { throw "Nenhuma suite de teste encontrada em $testsDir - publicacao abortada." }

  Write-Output "Rodando verificacao antes de publicar ($($runner.Label)): $($suites.Count) suite(s) + checagem de sintaxe."

  $previousElectron = $env:ELECTRON_RUN_AS_NODE
  if ($runner.Electron) { $env:ELECTRON_RUN_AS_NODE = "1" }
  try {
    & $runner.Exe "--check" (Join-Path $PackageDir "js\v2.js")
    if ($LASTEXITCODE -ne 0) { throw "Checagem de sintaxe de js/v2.js falhou - publicacao abortada." }

    foreach ($suite in $suites) {
      & $runner.Exe $suite.FullName
      if ($LASTEXITCODE -ne 0) {
        throw "Teste reprovado: tests/$($suite.Name) - publicacao abortada."
      }
    }

    $apiSecuritySuite = Join-Path $PackageDir "server\atlas-api\tests\security.test.cjs"
    if (-not (Test-Path -LiteralPath $apiSecuritySuite -PathType Leaf)) {
      throw "Teste de seguranca da API Atlas ausente - publicacao abortada."
    }
    $apiTestPaths = @(Get-ChildItem -LiteralPath (Split-Path $apiSecuritySuite) -Filter '*.test.cjs' -File | ForEach-Object FullName)
    & $runner.Exe "--test" @apiTestPaths
    if ($LASTEXITCODE -ne 0) { throw "Teste de seguranca da API Atlas reprovado - publicacao abortada." }
  } finally {
    if ($runner.Electron) { $env:ELECTRON_RUN_AS_NODE = $previousElectron }
  }

  Write-Output "Verificacao aprovada: $($suites.Count) suite(s) sem falha."
}

if ($SkipTests) {
  Write-Warning "ATENCAO: publicando SEM rodar os testes (-SkipTests). Isso deveria ser excecao de emergencia, nunca rotina."
} else {
  Invoke-AtlasTests -PackageDir $SourceDir
}

$token = [System.IO.File]::ReadAllText($CloudflareTokenPath).Trim()

# O AccountId era uma constante no script. Depois da saida da nuvem o pacote
# passou a ser gerado a partir do repositorio publico, onde esse valor nao pode
# ficar - entao ele e descoberto pelo proprio token. Um token da Cloudflare
# pertence a uma conta; nao ha o que adivinhar.
if (-not $AccountId) {
  $contas = Invoke-RestMethod -Uri "https://api.cloudflare.com/client/v4/accounts" `
    -Headers @{ Authorization = "Bearer $token" } -Method Get
  if (-not $contas.success) { throw "Nao consegui listar as contas da Cloudflare com este token." }
  if ($contas.result.Count -eq 0) { throw "O token nao da acesso a nenhuma conta da Cloudflare." }
  if ($contas.result.Count -gt 1) {
    $nomes = ($contas.result | ForEach-Object { "$($_.name) [$($_.id)]" }) -join ", "
    throw "O token alcanca mais de uma conta ($nomes). Preencha `$AccountId no topo do script."
  }
  $AccountId = $contas.result[0].id
  Write-Output "Conta da Cloudflare: $($contas.result[0].name)"
}
$base = "https://api.cloudflare.com/client/v4/accounts/$AccountId"

# So os arquivos web REAIS do app - nunca a pasta inteira do repositorio (que
# tem appscript/ com refs internas, SQL de migracao, tests/,
# docs/, package.json etc. - nada disso deve ficar publicamente acessivel
# pela URL do Worker). Confirmado contra o Worker real (curl direto nas
# rotas) antes de fixar esta lista - ver reference_atlas_paths na memoria.
$IncludeDirs = @("assets", "config", "css", "js", "public-forms")
$IncludeFiles = @("index.html", "manifest.webmanifest", "manual.html", "service-worker.js", "v2.html", "_headers")
$WorkerModuleName = "worker-security.js"
$WorkerModulePath = Join-Path $SourceDir $WorkerModuleName
if (-not (Test-Path -LiteralPath $WorkerModulePath -PathType Leaf)) {
  throw "Modulo de seguranca obrigatorio ausente no pacote: $WorkerModulePath"
}

$mimeMap = @{
  ".html" = "text/html"; ".js" = "application/javascript"; ".css" = "text/css"
  ".webmanifest" = "application/manifest+json"; ".json" = "application/json"
  ".png" = "image/png"; ".jpg" = "image/jpeg"; ".jpeg" = "image/jpeg"; ".svg" = "image/svg+xml"
  ".ico" = "image/x-icon"; ".woff" = "font/woff"; ".woff2" = "font/woff2"; ".txt" = "text/plain"
  ".map" = "application/json"
}
function Get-MimeType($ext) {
  if ($mimeMap.ContainsKey($ext)) { return $mimeMap[$ext] }
  return "application/octet-stream"
}

Write-Output "Alvo: $Target | Worker: $ScriptName | Origem: $SourceDir"
Write-Output "Enumerando arquivos..."
$files = @()
foreach ($f in $IncludeFiles) {
  $p = Join-Path $SourceDir $f
  if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "Arquivo obrigatorio ausente no pacote: $p" }
  $files += Get-Item -LiteralPath $p
}
foreach ($d in $IncludeDirs) {
  $p = Join-Path $SourceDir $d
  if (-not (Test-Path -LiteralPath $p -PathType Container)) { throw "Pasta obrigatoria ausente no pacote: $p" }
  $dirFiles = @(Get-ChildItem -LiteralPath $p -Recurse -File)
  if (-not $dirFiles.Count) { throw "Pasta obrigatoria vazia no pacote: $p" }
  $files += $dirFiles
}
if (-not $files.Count) { throw "Nenhum arquivo foi encontrado para publicacao." }
Write-Output "Total de arquivos: $($files.Count)"

$sha256 = [System.Security.Cryptography.SHA256]::Create()
$manifest = @{}
$fileInfoByHash = @{}

foreach ($file in $files) {
  $rel = $file.FullName.Substring($SourceDir.Length).Replace("\", "/")
  if (-not $rel.StartsWith("/")) { $rel = "/$rel" }
  $bytes = [System.IO.File]::ReadAllBytes($file.FullName)
  $hashBytes = $sha256.ComputeHash($bytes)
  $hashHex = ([System.BitConverter]::ToString($hashBytes) -replace "-", "").ToLower().Substring(0, 32)
  $manifest[$rel] = @{ hash = $hashHex; size = $bytes.Length }
  $fileInfoByHash[$hashHex] = @{ path = $file.FullName; rel = $rel; bytes = $bytes }
}

$manifestJson = @{ manifest = $manifest } | ConvertTo-Json -Depth 12 -Compress

Write-Output "Abrindo sessao de upload de assets..."
$sessionResp = Invoke-RestMethod -Uri "$base/workers/scripts/$ScriptName/assets-upload-session" `
  -Headers @{ Authorization = "Bearer $token" } -Method Post -ContentType "application/json" -Body $manifestJson

if (-not $sessionResp.success) {
  Write-Output ($sessionResp | ConvertTo-Json -Depth 12 -Compress)
  throw "Falha ao abrir sessao de upload."
}

$uploadJwt = $sessionResp.result.jwt
$buckets = $sessionResp.result.buckets
Write-Output "Sessao aberta. Buckets pendentes de upload: $($buckets.Count)"

$completionJwt = $uploadJwt

if ($buckets.Count -gt 0) {
  $httpClient = New-Object System.Net.Http.HttpClient
  $httpClient.DefaultRequestHeaders.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", $uploadJwt)

  foreach ($bucket in $buckets) {
    $content = New-Object System.Net.Http.MultipartFormDataContent
    foreach ($hash in $bucket) {
      $info = $fileInfoByHash[$hash]
      $ext = [System.IO.Path]::GetExtension($info.path)
      $mime = Get-MimeType $ext
      $b64 = [System.Convert]::ToBase64String($info.bytes)
      $partBytes = [System.Text.Encoding]::UTF8.GetBytes($b64)
      $part = New-Object System.Net.Http.ByteArrayContent(,$partBytes)
      $part.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse($mime)
      $part.Headers.Add("Content-Encoding", "base64")
      $content.Add($part, $hash, $hash)
    }
    $uploadResp = $httpClient.PostAsync("$base/workers/assets/upload?base64=true", $content).Result
    $uploadBody = $uploadResp.Content.ReadAsStringAsync().Result
    if (-not $uploadResp.IsSuccessStatusCode) {
      Write-Output $uploadBody
      throw "Falha ao enviar bucket de assets."
    }
    $parsed = $uploadBody | ConvertFrom-Json
    if ($parsed.success -eq $false) {
      Write-Output $uploadBody
      throw "Cloudflare recusou o upload do bucket."
    }
    if ($parsed.result -and $parsed.result.jwt) {
      $completionJwt = $parsed.result.jwt
    }
    Write-Output "Bucket de $($bucket.Count) arquivo(s) enviado."
  }
  $httpClient.Dispose()
} else {
  Write-Output "Todos os arquivos ja existem no Cloudflare (mesmo hash); nenhum upload de conteudo necessario."
}

Write-Output "Publicando nova versao do worker com o manifest de assets..."
$metadataTable = @{
  main_module = $WorkerModuleName
  compatibility_date = "2026-07-30"
  bindings = @(
    @{ name = "ASSETS"; type = "assets" }
  )
  # Mantem os segredos ja cadastrados no Worker (ex.: ATLAS_PROXY_SECRET,
  # criado no painel ou com "wrangler secret put"); sem isto a publicacao os
  # apagaria.
  keep_bindings = @("secret_text")
  assets = @{
    jwt = $completionJwt
    config = @{
      html_handling = "auto-trailing-slash"
      not_found_handling = "none"
      run_worker_first = $true
    }
  }
}
$metadataJson = $metadataTable | ConvertTo-Json -Depth 12 -Compress

$httpClient2 = New-Object System.Net.Http.HttpClient
$httpClient2.DefaultRequestHeaders.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", $token)
$multipart = New-Object System.Net.Http.MultipartFormDataContent
$metaPart = New-Object System.Net.Http.StringContent($metadataJson, [System.Text.Encoding]::UTF8, "application/json")
$multipart.Add($metaPart, "metadata")
$workerSource = [System.IO.File]::ReadAllText($WorkerModulePath)
$workerTemplates = @{
  'SEU-WORKER-HOMOLOG.' = "$($presets.homolog.ScriptName)."
  'https://homolog.seu-backend.exemplo.com.br' = $presets.homolog.Backend
  'https://seu-backend.exemplo.com.br' = $presets.producao.Backend
}
foreach ($template in $workerTemplates.Keys) {
  if (-not $workerSource.Contains($template)) {
    throw "Marcador obrigatorio ausente no modulo de seguranca: $template"
  }
  $workerSource = $workerSource.Replace($template, $workerTemplates[$template])
}
if ($Target -eq 'homolog' -and -not $workerSource.Contains("url.hostname.startsWith('$($presets.homolog.ScriptName).')")) {
  throw 'O modulo de homologacao nao ativou o bloqueio de indexacao.'
}
$workerPart = New-Object System.Net.Http.StringContent($workerSource, [System.Text.Encoding]::UTF8, "application/javascript+module")
$multipart.Add($workerPart, $WorkerModuleName, $WorkerModuleName)

$putResp = $httpClient2.PutAsync("$base/workers/scripts/$ScriptName", $multipart).Result
$putBody = $putResp.Content.ReadAsStringAsync().Result
Write-Output "Status do deploy: $($putResp.StatusCode)"
Write-Output $putBody
$httpClient2.Dispose()

if (-not $putResp.IsSuccessStatusCode) {
  throw "Falha ao publicar o worker."
}
$putResult = $putBody | ConvertFrom-Json
if ($putResult.success -eq $false) { throw "A API do Cloudflare recusou a publicacao." }

Write-Output "Validando a versao publicada no endereco do ambiente..."
$healthOk = $false
$healthError = ""
for ($attempt = 1; $attempt -le 8; $attempt++) {
  try {
    $cacheToken = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $rootResponse = Invoke-WebRequest -UseBasicParsing -Uri "$($presets[$Target].PublicUrl)/?atlas-health=$cacheToken" -Headers @{ "Cache-Control" = "no-cache" }
    $configResponse = Invoke-WebRequest -UseBasicParsing -Uri "$($presets[$Target].PublicUrl)/config/config.js?atlas-health=$cacheToken" -Headers @{ "Cache-Control" = "no-cache" }
    $appResponse = Invoke-WebRequest -UseBasicParsing -Uri "$($presets[$Target].PublicUrl)/js/v2.js?atlas-health=$cacheToken" -Headers @{ "Cache-Control" = "no-cache" }
    if ($rootResponse.StatusCode -ne 200 -or $configResponse.StatusCode -ne 200 -or $appResponse.StatusCode -ne 200) {
      throw "Uma das rotas de saude nao respondeu HTTP 200."
    }
    if ($configResponse.Content -notmatch [regex]::Escape($presets[$Target].Backend)) {
      throw "O Worker publicado aponta para outro backend."
    }
    if ($appResponse.Content -notmatch [regex]::Escape("const ATLAS_BUILD = '$ExpectedBuild'")) {
      throw "O Worker ainda nao esta servindo o build $ExpectedBuild."
    }
    if (($rootResponse.Headers['X-Content-Type-Options'] -join ',') -notmatch 'nosniff') {
      throw "Cabecalho X-Content-Type-Options ausente."
    }
    if ($Target -eq 'homolog' -and ($rootResponse.Headers['X-Robots-Tag'] -join ',') -notmatch 'noindex') {
      throw "A homologacao foi publicada sem bloqueio de indexacao."
    }
    $healthOk = $true
    break
  } catch {
    $healthError = $_.Exception.Message
    if ($attempt -lt 8) { Start-Sleep -Seconds 2 }
  }
}
if (-not $healthOk) { throw "Deploy aceito, mas a verificacao remota falhou: $healthError" }
Write-Output "DEPLOY_OK ($Target -> $ScriptName | build $ExpectedBuild verificado)"
