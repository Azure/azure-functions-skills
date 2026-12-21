param(
    [Parameter(Mandatory=$true)] [string] $AppName,
    [string] $SubscriptionId,
    [string] $ResourceGroup,
    [int] $Hours = 24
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

$healthUrl = 'https://management.azure.com' + $ResourceId + '/providers/Microsoft.ResourceHealth/availabilityStatuses/current?api-version=2022-10-01'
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
$metricsRaw = Invoke-AzJson @('monitor', 'metrics', 'list', '--resource', $ResourceId, '--metric', $metricNames, '--interval', 'PT1H', '--aggregation', 'Average', 'Total')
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

$activityRaw = Invoke-AzJson @('monitor', 'activity-log', 'list', '--resource-id', $ResourceId, '--offset', "$($Hours)h", '--max-events', '20')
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

$aiResourceId = $null
if ($site.tags) { $aiResourceId = $site.tags.'hidden-link: /app-insights-resource-id' }
$workspaceResourceId = $null
$workspaceCustomerId = $null
if ($aiResourceId) {
    $ai = Invoke-AzJson @('resource', 'show', '--ids', $aiResourceId)
    $workspaceResourceId = $ai.properties.WorkspaceResourceId
    if (-not $workspaceResourceId) { $workspaceResourceId = $ai.properties.workspaceResourceId }
    if ($workspaceResourceId) {
        $workspace = Invoke-AzJson @('monitor', 'log-analytics', 'workspace', 'show', '--ids', $workspaceResourceId)
        $workspaceCustomerId = $workspace.customerId
    }
}

$telemetry = $null
if ($workspaceCustomerId) {
    $telemetry = [pscustomobject]@{
        workspaceResourceId = $workspaceResourceId
        tableCounts7d = Invoke-LogAnalyticsRest $workspaceCustomerId "union withsource=TableName AppRequests, AppExceptions, AppTraces, AppDependencies | where TimeGenerated > ago(7d) | summarize Count=count(), Latest=max(TimeGenerated) by TableName | order by TableName"
        requests = Invoke-LogAnalyticsRest $workspaceCustomerId "AppRequests | where TimeGenerated > ago($($Hours)h) | summarize Count=count(), Failed=countif(Success == false), AvgDurationMs=avg(DurationMs), P95DurationMs=percentile(DurationMs,95), Latest=max(TimeGenerated) by OperationName | order by Count desc | take 30"
        exceptions = Invoke-LogAnalyticsRest $workspaceCustomerId "AppExceptions | where TimeGenerated > ago($($Hours)h) | summarize Count=count(), Latest=max(TimeGenerated) by OperationName, ProblemId, Type, OuterMessage | order by Count desc | take 20"
        errorTraces = Invoke-LogAnalyticsRest $workspaceCustomerId "AppTraces | where TimeGenerated > ago($($Hours)h) | where SeverityLevel >= 2 | summarize Count=count(), Latest=max(TimeGenerated) by SeverityLevel, Message | order by Count desc | take 20"
        dependencies = Invoke-LogAnalyticsRest $workspaceCustomerId "AppDependencies | where TimeGenerated > ago($($Hours)h) | summarize Count=count(), Failed=countif(Success == false), AvgDurationMs=avg(DurationMs), P95DurationMs=percentile(DurationMs,95), Latest=max(TimeGenerated) by Type, Target, Name | order by Failed desc, Count desc | take 20"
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
