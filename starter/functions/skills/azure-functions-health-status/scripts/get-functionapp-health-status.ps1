param(
    [Parameter(Mandatory=$true)] [string] $AppName,
    [string] $SubscriptionId,
    [string] $ResourceGroup,
    [int] $Hours = 24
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
        if ($i -eq 7 -and $Provider -ieq 'Microsoft.Insights' -and $ResourceType -ieq 'components') {
            if ($segment.Length -gt 260 -or $segment -match '[%&\\?\p{Cc}]|[ .]\z') { return $false }
            continue
        }
        if ($segment -eq '.' -or $segment -eq '..' -or $segment.Trim() -ne $segment -or $segment -notmatch '\A[-\w.()~ ]+\z') { return $false }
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

function Invoke-LogAnalyticsRest([string] $WorkspaceCustomerId, [string] $Kql) {
    if (-not $WorkspaceCustomerId) { return $null }
    $tempDirectory = if ($env:TEMP) { $env:TEMP } elseif ($env:TMPDIR) { $env:TMPDIR } else { [System.IO.Path]::GetTempPath() }
    $tmp = Join-Path $tempDirectory ("la-query-{0}.json" -f ([guid]::NewGuid().ToString('N')))
    try {
        @{ query = $Kql } | ConvertTo-Json -Compress | Set-Content -Path $tmp -Encoding utf8
        $result = Invoke-AzJson @('rest', '--method', 'post', '--url', "https://api.loganalytics.io/v1/workspaces/$WorkspaceCustomerId/query", '--body', "@$tmp", '--headers', 'Content-Type=application/json')
        if ($result.tables -and $result.tables.Count -gt 0) { return $result.tables[0].rows }
        return $null
    } catch {
        return $null
    } finally {
        Remove-Item -Path $tmp -ErrorAction SilentlyContinue
    }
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
if ($Hours -le 0) {
    [pscustomobject]@{ error = 'Hours must be a positive integer'; hours = $Hours } | ConvertTo-Json -Depth 5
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

$healthUrl = Get-ArmRestUrl "$ResourceId" '/providers/Microsoft.ResourceHealth/availabilityStatuses/current?api-version=2022-10-01'
$health = Invoke-AzJson @('rest', '--method', 'get', '--url', $healthUrl)

$funcs = Invoke-AzJson (@('functionapp', 'function', 'list') + $resourceGroupArgs + @('-n', $AppName))
$functionSummary = @($funcs | Where-Object { $null -ne $_ } | ForEach-Object {
    $binding = $_.config.bindings | Where-Object { $_.direction -eq 'In' } | Select-Object -First 1
    [pscustomobject]@{ function=($_.name -replace '^.*/',''); trigger=$binding.type; disabled=$_.isDisabled }
})
$triggerCounts = @($functionSummary | Group-Object trigger, disabled | ForEach-Object {
    [pscustomobject]@{ trigger=$_.Group[0].trigger; disabled=$_.Group[0].disabled; count=$_.Count }
} | Sort-Object trigger, disabled)

$metricNames = 'InstanceCount,CpuPercentage,AverageMemoryWorkingSet,OnDemandFunctionExecutionCount,OnDemandFunctionExecutionUnits,AlwaysReadyFunctionExecutionCount,AlwaysReadyFunctionExecutionUnits,AlwaysReadyUnits'
$metricsRaw = Invoke-AzJson @('monitor', 'metrics', 'list', '--resource', "$ResourceId", '--metric', $metricNames, '--interval', 'PT1H', '--aggregation', 'Average', 'Total')
$metrics = @()
if ($metricsRaw -and $metricsRaw.value) {
    $metrics = @($metricsRaw.value | ForEach-Object {
        $totals = @()
        $averages = @()
        foreach ($series in $_.timeseries) {
            foreach ($point in $series.data) {
                if ($null -ne $point.total) { $totals += [double]$point.total }
                if ($null -ne $point.average) { $averages += [double]$point.average }
            }
        }
        [pscustomobject]@{
            name = $_.name.value
            unit = $_.unit
            totalSum = if ($totals.Count) { ($totals | Measure-Object -Sum).Sum } else { $null }
            averageMax = if ($averages.Count) { ($averages | Measure-Object -Maximum).Maximum } else { $null }
            nonZeroTotalBucketCount = @($totals | Where-Object { $_ -ne 0 }).Count
            nonZeroAverageBucketCount = @($averages | Where-Object { $_ -ne 0 }).Count
        }
    })
}

$activityRaw = Invoke-AzJson @('monitor', 'activity-log', 'list', '--resource-id', "$ResourceId", '--offset', "$($Hours)h", '--max-events', '20')
$activity = @($activityRaw | Where-Object { $null -ne $_ } | ForEach-Object {
    [pscustomobject]@{
        time = $_.eventTimestamp
        operation = $_.operationName.value
        status = $_.status.value
        caller = $_.caller
        level = $_.level
        correlationId = $_.correlationId
    }
})

[string] $aiResourceId = $null
if ($site.tags) { $aiResourceId = $site.tags.'hidden-link: /app-insights-resource-id' }
[string] $workspaceResourceId = $null
[string] $workspaceCustomerId = $null
if ($aiResourceId) {
    if (-not (Test-ArmResourceId $aiResourceId 'Microsoft.Insights' 'components')) {
        [pscustomobject]@{ error = 'Invalid ARM Application Insights ID'; resourceId = $aiResourceId } | ConvertTo-Json -Depth 5
        exit 1
    }
    $ai = Invoke-AzJson @('resource', 'show', '--ids', "$aiResourceId")
    $workspaceResourceId = $ai.properties.WorkspaceResourceId
    if (-not $workspaceResourceId) { $workspaceResourceId = $ai.properties.workspaceResourceId }
    if ($workspaceResourceId) {
        if (-not (Test-ArmResourceId $workspaceResourceId 'Microsoft.OperationalInsights' 'workspaces')) {
            [pscustomobject]@{ error = 'Invalid ARM workspace ID'; resourceId = $workspaceResourceId } | ConvertTo-Json -Depth 5
            exit 1
        }
        $workspace = Invoke-AzJson @('monitor', 'log-analytics', 'workspace', 'show', '--ids', "$workspaceResourceId")
        $workspaceCustomerId = $workspace.customerId
        if ($workspaceCustomerId -and -not (Test-ArmGuid $workspaceCustomerId)) {
            [pscustomobject]@{ error = 'Invalid Log Analytics workspace ID'; workspaceCustomerId = $workspaceCustomerId } | ConvertTo-Json -Depth 5
            exit 1
        }
    }
}

$telemetry = $null
if ($workspaceCustomerId) {
    $telemetry = [pscustomobject]@{
        workspaceResourceId = $workspaceResourceId
        tableCounts7d = Invoke-LogAnalyticsRest "$workspaceCustomerId" "union withsource=TableName AppRequests, AppExceptions, AppTraces, AppDependencies | where TimeGenerated > ago(7d) | summarize Count=count(), Latest=max(TimeGenerated) by TableName | order by TableName"
        requests = Invoke-LogAnalyticsRest "$workspaceCustomerId" "AppRequests | where TimeGenerated > ago($($Hours)h) | summarize Count=count(), Failed=countif(Success == false), AvgDurationMs=avg(DurationMs), P95DurationMs=percentile(DurationMs,95), Latest=max(TimeGenerated) by OperationName | order by Count desc | take 30"
        exceptions = Invoke-LogAnalyticsRest "$workspaceCustomerId" "AppExceptions | where TimeGenerated > ago($($Hours)h) | summarize Count=count(), Latest=max(TimeGenerated) by OperationName, ProblemId, Type, OuterMessage | order by Count desc | take 20"
        errorTraces = Invoke-LogAnalyticsRest "$workspaceCustomerId" "AppTraces | where TimeGenerated > ago($($Hours)h) | where SeverityLevel >= 2 | summarize Count=count(), Latest=max(TimeGenerated) by SeverityLevel, Message | order by Count desc | take 20"
        dependencies = Invoke-LogAnalyticsRest "$workspaceCustomerId" "AppDependencies | where TimeGenerated > ago($($Hours)h) | summarize Count=count(), Failed=countif(Success == false), AvgDurationMs=avg(DurationMs), P95DurationMs=percentile(DurationMs,95), Latest=max(TimeGenerated) by Type, Target, Name | order by Failed desc, Count desc | take 20"
    }
}

[pscustomobject]@{
    resource = [pscustomobject]@{
        id = $ResourceId
        name = $AppName
        resourceGroup = $ResourceGroup
        subscriptionId = $SubscriptionId
        location = $site.location
        kind = $site.kind
    }
    currentStatus = [pscustomobject]@{
        enabled = $site.properties.enabled
        state = $site.properties.state
        availabilityState = $site.properties.availabilityState
        runtimeAvailabilityState = $site.properties.runtimeAvailabilityState
        planStatus = $plan.properties.status
    }
    resourceHealth = if ($health) { [pscustomobject]@{ availabilityState=$health.properties.availabilityState; summary=$health.properties.summary; reasonType=$health.properties.reasonType; reportedTime=$health.properties.reportedTime; title=$health.properties.title } } else { $null }
    triggers = [pscustomobject]@{ counts=$triggerCounts; functions=$functionSummary }
    metrics = $metrics
    applicationInsights = $telemetry
    activityLog = $activity
    gaps = [pscustomobject]@{
        applicationInsightsResourceFound = [bool]$aiResourceId
        workspaceFound = [bool]$workspaceCustomerId
        resourceHealthReturned = [bool]$health
    }
} | ConvertTo-Json -Depth 30
exit 0
