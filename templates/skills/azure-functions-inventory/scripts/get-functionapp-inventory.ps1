param(
    [Parameter(Mandatory=$true)] [string] $AppName,
    [string] $SubscriptionId,
    [string] $ResourceGroup
)

$ErrorActionPreference = 'Continue'

function Get-FunctionAppNameKey([string] $Name) {
    if ($Name.Length -lt 2 -or $Name.Length -gt 60) { return $null }
    $ascii = $Name
    if ($Name -notmatch '\A[A-Za-z0-9-]+\z') {
        try {
            $idn = New-Object System.Globalization.IdnMapping
            $idn.UseStd3AsciiRules = $true
            $ascii = $idn.GetAscii($Name)
        } catch { return $null }
    }
    if ($ascii.Length -lt 2 -or $ascii.Length -gt 60 -or $ascii -notmatch '\A[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9]\z') { return $null }
    return $ascii.ToLowerInvariant()
}

function Test-FunctionAppName([string] $Name) {
    return $null -ne (Get-FunctionAppNameKey $Name)
}

function Test-ResourceGroupName([string] $Name) {
    return $Name.Length -ge 1 -and $Name.Length -le 90 -and $Name -notmatch '\.\z' -and $Name -match '\A[-\w.()]+\z'
}

function Test-ArmGuid([string] $Value) {
    return $Value -match '\A[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\z'
}

function Test-SubscriptionInput([string] $Value) {
    return -not [string]::IsNullOrWhiteSpace($Value) -and $Value.Length -le 256 -and $Value -notmatch '\p{Cc}'
}

function Test-ArmResourceId([string] $ResourceId, [string] $Provider, [string] $ResourceType) {
    if ($ResourceId.Length -gt 2048 -or $ResourceId -notmatch '\A/(?:[^/]+/)*[^/]+\z') { return $false }
    $segments = $ResourceId.Substring(1).Split('/')
    if ($segments.Count -lt 8 -or $segments.Count % 2 -ne 0) { return $false }
    if ($segments[0] -ine 'subscriptions' -or $segments[2] -ine 'resourceGroups' -or $segments[4] -ine 'providers') { return $false }
    if (-not (Test-ArmGuid $segments[1]) -or -not (Test-ResourceGroupName $segments[3])) { return $false }
    if ($Provider -and $segments[5] -ine $Provider) { return $false }
    if ($ResourceType -and ($segments.Count -ne 8 -or $segments[6] -ine $ResourceType)) { return $false }
    for ($i = 5; $i -lt $segments.Count; $i++) {
        $segment = $segments[$i]
        if ($segment -eq '.' -or $segment -eq '..' -or $segment.Trim() -ne $segment -or $segment -notmatch '\A[-\w.()~ +\[\]]+\z') { return $false }
        if (($i -eq 5 -or $i % 2 -eq 0) -and $segment -notmatch '\A[A-Za-z][A-Za-z0-9.]*\z') { return $false }
    }
    return $true
}

function Get-ArmRestUrl([string] $ResourceId, [string] $Suffix) {
    $path = ($ResourceId.Substring(1).Split('/') | ForEach-Object { [uri]::EscapeDataString($_).Replace('%28', '(').Replace('%29', ')') }) -join '/'
    return "https://management.azure.com/${path}${Suffix}"
}

function ConvertTo-KqlStringLiteral {
    param([string] $Value)
    $escaped = $Value.Replace('\', '\\').Replace("'", "\'")
    $escaped = [regex]::Replace($escaped, '[\x00-\x1f\x7f]', {
        param($match)
        switch ([int][char]$match.Value) {
            9 { return '\t' }
            10 { return '\n' }
            13 { return '\r' }
            default { return '\u{0:x4}' -f [int][char]$match.Value }
        }
    })
    return "'$escaped'"
}

function Invoke-AzJson([string[]] $Arguments) {
    Get-Command az -ErrorAction Stop | Out-Null
    $out = & az @Arguments -o json 2>$null
    $exitCode = $LASTEXITCODE
    if ($null -eq $exitCode -or $exitCode -ne 0) { return $null }
    $text = $out -join "`n"
    if ([string]::IsNullOrWhiteSpace($text)) { return $null }
    try { return $text | ConvertFrom-Json } catch { return $null }
}

function Set-AzSubscription([string] $Subscription) {
    $arguments = @('account', 'set')
    if ($Subscription.StartsWith('-')) { $arguments += "--subscription=$Subscription" }
    else { $arguments += @('--subscription', $Subscription) }
    try {
        Get-Command az -ErrorAction Stop | Out-Null
        & az @arguments | Out-Null
        $exitCode = $LASTEXITCODE
    } catch { return 1 }
    if ($null -eq $exitCode) { return 1 }
    return $exitCode
}

function Redact-Setting([string] $name, $value) {
    if ($name -match 'CONNECTION|Storage|KEY|SECRET|INSIGHTS|TOKEN|PASSWORD|SAS|ACCOUNT') { return '***redacted***' }
    return $value
}

if (-not (Test-FunctionAppName $AppName)) {
    [pscustomobject]@{ error = 'Invalid Function App name'; appName = $AppName } | ConvertTo-Json -Depth 5
    exit 1
}
if ($ResourceGroup -and -not (Test-ResourceGroupName $ResourceGroup)) {
    [pscustomobject]@{ error = 'Invalid resource group name'; resourceGroup = $ResourceGroup } | ConvertTo-Json -Depth 5
    exit 1
}
if ($SubscriptionId -and -not (Test-SubscriptionInput $SubscriptionId)) {
    [pscustomobject]@{ error = 'Invalid Azure subscription input'; subscriptionId = $SubscriptionId } | ConvertTo-Json -Depth 5
    exit 1
}
if (-not (Get-Command az -ErrorAction SilentlyContinue)) {
    [pscustomobject]@{ error = 'Azure CLI (az) is required'; appName = $AppName } | ConvertTo-Json -Depth 5
    exit 1
}

if ($SubscriptionId) {
    $subscriptionExitCode = Set-AzSubscription "$SubscriptionId"
    if ($subscriptionExitCode -ne 0) {
        [pscustomobject]@{ error = 'Unable to select Azure subscription'; subscriptionId = $SubscriptionId } | ConvertTo-Json -Depth 5
        exit 1
    }
}

$resource = $null
try {
    az config set extension.use_dynamic_install=yes_without_prompt | Out-Null
    az extension add --name resource-graph --upgrade --only-show-errors | Out-Null
    $where = "type =~ 'microsoft.web/sites' and name =~ $(ConvertTo-KqlStringLiteral $AppName)"
    if ($ResourceGroup) { $where += " and resourceGroup =~ $(ConvertTo-KqlStringLiteral $ResourceGroup)" }
    $query = "Resources | where $where | project name, id, resourceGroup, subscriptionId, location, kind, properties"
    $graph = Invoke-AzJson @('graph', 'query', '-q', $query)
    if ($graph -and $graph.data -and $graph.data.Count -gt 0) { $resource = $graph.data[0] }
} catch { }

if (-not $resource -and $SubscriptionId) {
    $list = Invoke-AzJson @('resource', 'list', '--name', $AppName, '--resource-type', 'Microsoft.Web/sites')
    if ($list -and $list.Count -gt 0) { $resource = $list[0] }
}

if (-not $resource) {
    [pscustomobject]@{ error = 'Function App not found'; appName = $AppName } | ConvertTo-Json -Depth 5
    exit 1
}

[string] $ResourceId = $resource.id
if (-not (Test-ArmResourceId $ResourceId 'Microsoft.Web' 'sites')) {
    [pscustomobject]@{ error = 'Invalid ARM resource ID'; resourceId = $ResourceId } | ConvertTo-Json -Depth 5
    exit 1
}
$idSegments = $ResourceId.Substring(1).Split('/')
if ((Get-FunctionAppNameKey $idSegments[7]) -ine (Get-FunctionAppNameKey $AppName)) {
    [pscustomobject]@{ error = 'ARM resource ID does not match the requested Function App'; resourceId = $ResourceId; appName = $AppName } | ConvertTo-Json -Depth 5
    exit 1
}
if ((Test-ArmGuid $SubscriptionId) -and $SubscriptionId -ine $idSegments[1]) {
    [pscustomobject]@{ error = 'ARM subscription ID does not match resource ID'; subscriptionId = $SubscriptionId; resourceId = $ResourceId } | ConvertTo-Json -Depth 5
    exit 1
}
if ($resource.subscriptionId) {
    if (-not (Test-ArmGuid $resource.subscriptionId)) {
        [pscustomobject]@{ error = 'Invalid ARM subscription ID'; subscriptionId = $resource.subscriptionId } | ConvertTo-Json -Depth 5
        exit 1
    }
    if ($resource.subscriptionId -ine $idSegments[1]) {
        [pscustomobject]@{ error = 'ARM subscription ID does not match resource ID'; subscriptionId = $resource.subscriptionId; resourceId = $ResourceId } | ConvertTo-Json -Depth 5
        exit 1
    }
    $SubscriptionId = $resource.subscriptionId
}
elseif (-not $SubscriptionId) { $SubscriptionId = $idSegments[1] }
if ($resource.resourceGroup) {
    if (-not (Test-ResourceGroupName $resource.resourceGroup)) {
        [pscustomobject]@{ error = 'Invalid resource group name'; resourceGroup = $resource.resourceGroup } | ConvertTo-Json -Depth 5
        exit 1
    }
    if ($resource.resourceGroup -ine $idSegments[3]) {
        [pscustomobject]@{ error = 'ARM resource group does not match resource ID'; resourceGroup = $resource.resourceGroup; resourceId = $ResourceId } | ConvertTo-Json -Depth 5
        exit 1
    }
    $ResourceGroup = $resource.resourceGroup
}
elseif (-not $ResourceGroup) { $ResourceGroup = $idSegments[3] }
if ($ResourceGroup -ine $idSegments[3]) {
    [pscustomobject]@{ error = 'ARM resource group does not match resource ID'; resourceGroup = $ResourceGroup; resourceId = $ResourceId } | ConvertTo-Json -Depth 5
    exit 1
}
$subscriptionExitCode = Set-AzSubscription $SubscriptionId
if ($subscriptionExitCode -ne 0) {
    [pscustomobject]@{ error = 'Unable to select Azure subscription'; subscriptionId = $SubscriptionId } | ConvertTo-Json -Depth 5
    exit 1
}
$resourceGroupArgs = @('-g', "$ResourceGroup")
if ($ResourceGroup -and $ResourceGroup.StartsWith('-')) { $resourceGroupArgs = @("--resource-group=$ResourceGroup") }

$siteUrl = Get-ArmRestUrl "$ResourceId" '?api-version=2023-12-01'
$site = Invoke-AzJson @('rest', '--method', 'get', '--url', $siteUrl)
if (-not $site) { $site = Invoke-AzJson (@('functionapp', 'show') + $resourceGroupArgs + @('-n', $AppName)) }

[string] $planId = $site.properties.serverFarmId
if (-not $planId) { $planId = $site.serverFarmId }
if ($planId -and -not (Test-ArmResourceId $planId 'Microsoft.Web' 'serverfarms')) {
    [pscustomobject]@{ error = 'Invalid ARM plan ID'; planId = $planId } | ConvertTo-Json -Depth 5
    exit 1
}
$plan = if ($planId) {
    $planUrl = Get-ArmRestUrl "$planId" '?api-version=2023-12-01'
    Invoke-AzJson @('rest', '--method', 'get', '--url', $planUrl)
} else { $null }

$webConfigUrl = Get-ArmRestUrl "$ResourceId" '/config/web?api-version=2023-12-01'
$webConfig = Invoke-AzJson @('rest', '--method', 'get', '--url', $webConfigUrl)

$settingsRaw = Invoke-AzJson (@('functionapp', 'config', 'appsettings', 'list') + $resourceGroupArgs + @('-n', $AppName))
$settingsWanted = @(
    'FUNCTIONS_EXTENSION_VERSION',
    'FUNCTIONS_WORKER_RUNTIME',
    'APPLICATIONINSIGHTS_CONNECTION_STRING',
    'APPINSIGHTS_INSTRUMENTATIONKEY',
    'AzureWebJobsStorage',
    'AzureWebJobsStorage__accountName',
    'AzureWebJobsStorage__credential',
    'WEBSITE_RUN_FROM_PACKAGE',
    'WEBSITE_CONTENTSHARE',
    'WEBSITE_CONTENTAZUREFILECONNECTIONSTRING'
)
$settings = @($settingsRaw | Where-Object { $settingsWanted -contains $_.name } | ForEach-Object {
    [pscustomobject]@{ name=$_.name; hasValue=($null -ne $_.value -and $_.value -ne ''); value=(Redact-Setting $_.name $_.value) }
})

$funcs = Invoke-AzJson (@('functionapp', 'function', 'list') + $resourceGroupArgs + @('-n', $AppName))
$functionSummary = @($funcs | Where-Object { $null -ne $_ } | ForEach-Object {
    $binding = $_.config.bindings | Where-Object { $_.direction -eq 'In' } | Select-Object -First 1
    [pscustomobject]@{ function=($_.name -replace '^.*/',''); trigger=$binding.type; disabled=$_.isDisabled }
})
$triggerCounts = @($functionSummary | Group-Object trigger, disabled | ForEach-Object {
    [pscustomobject]@{ trigger=$_.Group[0].trigger; disabled=$_.Group[0].disabled; count=$_.Count }
} | Sort-Object trigger, disabled)

$vnetIntegration = Invoke-AzJson (@('webapp', 'vnet-integration', 'list') + $resourceGroupArgs + @('-n', $AppName))
$privateEndpoints = Invoke-AzJson (@('network', 'private-endpoint-connection', 'list') + $resourceGroupArgs + @('-n', $AppName, '--type', 'Microsoft.Web/sites'))
$relatedResources = Invoke-AzJson (@('resource', 'list') + $resourceGroupArgs + @('--query', '[].{name:name,type:type,location:location,sku:sku.name}'))

[pscustomobject]@{
    resource = [pscustomobject]@{
        id = $ResourceId
        name = $AppName
        resourceGroup = $ResourceGroup
        subscriptionId = $SubscriptionId
        location = $site.location
        kind = $site.kind
        defaultHostName = $site.properties.defaultHostName
        hostNames = $site.properties.hostNames
    }
    app = [pscustomobject]@{
        enabled = $site.properties.enabled
        state = $site.properties.state
        sku = $site.properties.sku
        functionAppConfig = $site.properties.functionAppConfig
        lastModifiedTimeUtc = $site.properties.lastModifiedTimeUtc
    }
    plan = if ($plan) { [pscustomobject]@{ id=$plan.id; name=$plan.name; sku=$plan.sku; status=$plan.properties.status; location=$plan.location; reserved=$plan.properties.reserved; zoneRedundant=$plan.properties.zoneRedundant } } else { $null }
    network = [pscustomobject]@{
        virtualNetworkSubnetId = $site.properties.virtualNetworkSubnetId
        publicNetworkAccess = $site.properties.publicNetworkAccess
        httpsOnly = $site.properties.httpsOnly
        minTlsVersion = $webConfig.properties.minTlsVersion
        ftpsState = $webConfig.properties.ftpsState
        vnetRouteAllEnabled = $site.properties.vnetRouteAllEnabled
        vnetContentShareEnabled = $site.properties.vnetContentShareEnabled
        vnetImagePullEnabled = $site.properties.vnetImagePullEnabled
        vnetIntegration = $vnetIntegration
        privateEndpointConnectionCount = @($privateEndpoints | Where-Object { $null -ne $_ }).Count
    }
    identity = $site.identity
    selectedSettings = $settings
    triggers = [pscustomobject]@{ counts=$triggerCounts; functions=$functionSummary }
    relatedResources = $relatedResources
} | ConvertTo-Json -Depth 30
exit 0