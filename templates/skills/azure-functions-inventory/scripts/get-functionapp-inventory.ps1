param(
    [Parameter(Mandatory=$true)] [string] $AppName,
    [string] $SubscriptionId,
    [string] $ResourceGroup
)

$ErrorActionPreference = 'Continue'

function Test-FunctionAppName([string] $Name) {
    if ($Name.Length -lt 2 -or $Name.Length -gt 60) { return $false }
    $ascii = $Name
    if ($Name -notmatch '\A[A-Za-z0-9-]+\z') {
        try {
            $idn = New-Object System.Globalization.IdnMapping
            $idn.UseStd3AsciiRules = $true
            $ascii = $idn.GetAscii($Name)
        } catch { return $false }
    }
    return $ascii.Length -ge 2 -and $ascii.Length -le 60 -and $ascii -match '\A[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9]\z'
}

function Test-ResourceGroupName([string] $Name) {
    return $Name.Length -ge 1 -and $Name.Length -le 90 -and $Name -notmatch '\.\z' -and $Name -match '\A[-\p{L}\p{Nd}_.()]+\z'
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
if (-not (Get-Command az -ErrorAction SilentlyContinue)) {
    [pscustomobject]@{ error = 'Azure CLI (az) is required'; appName = $AppName } | ConvertTo-Json -Depth 5
    exit 1
}

if ($SubscriptionId) {
    $subscriptionExitCode = Set-AzSubscription $SubscriptionId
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

$ResourceId = $resource.id
if ($resource.subscriptionId) { $SubscriptionId = $resource.subscriptionId }
elseif (-not $SubscriptionId -and $ResourceId -match '\A/subscriptions/([^/]+)/') { $SubscriptionId = $Matches[1] }
if ($resource.resourceGroup) { $ResourceGroup = $resource.resourceGroup }
elseif (-not $ResourceGroup -and $ResourceId -match '/resourceGroups/([^/]+)/') { $ResourceGroup = $Matches[1] }
$subscriptionExitCode = Set-AzSubscription $SubscriptionId
if ($subscriptionExitCode -ne 0) {
    [pscustomobject]@{ error = 'Unable to select Azure subscription'; subscriptionId = $SubscriptionId } | ConvertTo-Json -Depth 5
    exit 1
}
$resourceGroupArgs = @('-g', $ResourceGroup)
if ($ResourceGroup -and $ResourceGroup.StartsWith('-')) { $resourceGroupArgs = @("--resource-group=$ResourceGroup") }

$siteUrl = 'https://management.azure.com' + $ResourceId + '?api-version=2023-12-01'
$site = Invoke-AzJson @('rest', '--method', 'get', '--url', $siteUrl)
if (-not $site) { $site = Invoke-AzJson (@('functionapp', 'show') + $resourceGroupArgs + @('-n', $AppName)) }

$planId = $site.properties.serverFarmId
if (-not $planId) { $planId = $site.serverFarmId }
$plan = if ($planId) {
    $planUrl = 'https://management.azure.com' + $planId + '?api-version=2023-12-01'
    Invoke-AzJson @('rest', '--method', 'get', '--url', $planUrl)
} else { $null }

$webConfigUrl = 'https://management.azure.com' + $ResourceId + '/config/web?api-version=2023-12-01'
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