param(
    [string] $ScriptPath,
    [string] $Mode = 'run',
    [string] $AppName = 'sample-app',
    [string] $ResourceGroup = '',
    [string] $SubscriptionId = '',
    [string] $Failure = '',
    [string] $ResourceIdOverride = '',
    [string] $PlanIdOverride = '',
    [string] $AiIdOverride = '',
    [string] $WorkspaceIdOverride = '',
    [string] $CustomerIdOverride = '',
    [string] $MetadataSubscriptionId = '',
    [string] $MetadataResourceGroup = '',
    [int] $Hours = 24
)

$global:DiagnosticCalls = [System.Collections.Generic.List[object]]::new()
$global:DiagnosticBodies = [System.Collections.Generic.List[object]]::new()
$global:DiagnosticResourceGroup = if ($ResourceGroup) { $ResourceGroup } else { 'rg_(qa).eu-01' }
$global:DiagnosticApp = $AppName
$global:DiagnosticFailure = $Failure

function Write-Response($Value) {
    Write-Output (ConvertTo-Json -InputObject $Value -Depth 20 -Compress)
}

function global:az {
    $global:DiagnosticCalls.Add([string[]]@($args))
    $global:LASTEXITCODE = 0

    $command = $args -join ' '
    $failure = $global:DiagnosticFailure
    if (($failure -eq 'graph' -and $command -like 'graph query*') -or
        ($failure -eq 'list' -and $command -like 'resource list --name*') -or
        ($failure -eq 'site' -and $command -like 'rest --method get*' -and $command -like "*/sites/$global:DiagnosticApp?*") -or
        ($failure -eq 'account' -and $command -like 'account set*') -or
        ($failure -eq 'metrics' -and $command -like 'monitor metrics list*') -or
        ($failure -eq 'activity' -and $command -like 'monitor activity-log list*') -or
        ($failure -eq 'functions' -and $command -like 'functionapp function list*') -or
        ($failure -eq 'private' -and $command -like 'network private-endpoint-connection list*')) {
        $global:LASTEXITCODE = 17
        Write-Response @{ data = @(@{ name = 'not-used-on-failure' }) }
        return
    }
    if ($failure -eq 'invalid-site' -and $command -like 'rest --method get*' -and $command -like "*/sites/$global:DiagnosticApp?*") {
        Write-Output 'not-json'
        return
    }

    $resourceGroup = $global:DiagnosticResourceGroup
    $app = $global:DiagnosticApp
    $resource = @{
        id = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/$resourceGroup/providers/Microsoft.Web/sites/$app"
        name = $app
        resourceGroup = $resourceGroup
        subscriptionId = '11111111-2222-3333-4444-555555555555'
        location = 'eastus'
        kind = 'functionapp'
    }
    $planId = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/$resourceGroup/providers/Microsoft.Web/serverfarms/plan-qa"
    $aiId = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/$resourceGroup/providers/Microsoft.Insights/components/ai-qa"
    $workspaceId = "/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/$resourceGroup/providers/Microsoft.OperationalInsights/workspaces/logs-qa"
    $customerId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    if ($ResourceIdOverride) { $resource.id = $ResourceIdOverride }
    if ($PlanIdOverride) { $planId = $PlanIdOverride }
    if ($AiIdOverride) { $aiId = $AiIdOverride }
    if ($WorkspaceIdOverride) { $workspaceId = $WorkspaceIdOverride }
    if ($CustomerIdOverride) { $customerId = $CustomerIdOverride }
    if ($MetadataSubscriptionId) { $resource.subscriptionId = $MetadataSubscriptionId }
    if ($MetadataResourceGroup) { $resource.resourceGroup = $MetadataResourceGroup }
    $site = @{
        id = $resource.id
        location = 'eastus'
        kind = 'functionapp'
        properties = @{
            serverFarmId = $planId
            state = 'Running'
            enabled = $true
            defaultHostName = 'sample.example.test'
        }
        tags = @{ 'hidden-link: /app-insights-resource-id' = $aiId }
    }

    if ($command -like 'graph query*') {
        if ($failure -eq 'empty-graph' -or $failure -eq 'missing' -or $failure -eq 'missing-fields') { Write-Response @{ data = @() } }
        else { Write-Response @{ data = @($resource) } }
    } elseif ($command -like 'resource list --name*') {
        if ($failure -eq 'missing') { Write-Response @() }
        elseif ($failure -eq 'missing-fields') { Write-Response @(@{ id = $resource.id; name = $resource.name }) }
        else { Write-Response @($resource) }
    } elseif ($command -like 'resource list -g*' -or $command -like 'resource list --resource-group=*') {
        Write-Response @(@{ name = 'related'; type = 'Microsoft.Storage/storageAccounts' })
    } elseif ($command -like 'functionapp show*') {
        Write-Response $site
    } elseif ($command -like 'rest --method get*') {
        $url = $args[4]
        if ($url -like '*/config/web?*') {
            Write-Response @{ properties = @{ minTlsVersion = '1.2' } }
        } elseif ($url -like '*/providers/Microsoft.ResourceHealth/*') {
            Write-Response @{ properties = @{ availabilityState = 'Available'; summary = 'Available' } }
        } elseif ($url -like '*/serverfarms/*') {
            Write-Response @{ id = $planId; name = 'plan-qa'; properties = @{ status = 'Ready' } }
        } else {
            Write-Response $site
        }
    } elseif ($command -like 'functionapp config appsettings list*') {
        Write-Response @(
            @{ name = 'FUNCTIONS_WORKER_RUNTIME'; value = 'node' },
            @{ name = 'AzureWebJobsStorage'; value = 'example-value' }
        )
    } elseif ($command -like 'functionapp function list*') {
        Write-Response @(@{
            name = "$app/hello"
            config = @{ bindings = @(@{ direction = 'In'; type = 'httpTrigger' }) }
            isDisabled = $false
        })
    } elseif ($command -like 'webapp vnet-integration list*' -or $command -like 'network private-endpoint-connection list*') {
        Write-Response @()
    } elseif ($command -like 'monitor metrics list*') {
        Write-Response @{ value = @(@{
            name = @{ value = 'InstanceCount' }
            unit = 'Count'
            timeseries = @(@{ data = @(@{ total = 2; average = 1 }) })
        }) }
    } elseif ($command -like 'monitor activity-log list*') {
        Write-Response @(@{ eventTimestamp = '2026-01-01'; operationName = @{ value = 'write' }; status = @{ value = 'Succeeded' } })
    } elseif ($command -like 'resource show --ids*') {
        Write-Response @{ properties = @{ WorkspaceResourceId = $workspaceId } }
    } elseif ($command -like 'monitor log-analytics workspace show*') {
        Write-Response @{ customerId = $customerId }
    } elseif ($command -like 'rest --method post*') {
        $bodyFile = $args[6].Substring(1)
        $body = Get-Content -Raw -Path $bodyFile | ConvertFrom-Json
        $global:DiagnosticBodies.Add([pscustomobject]@{ url = $args[4]; query = $body.query })
        Write-Response @{ tables = @(@{ rows = @(@('AppRequests', 1)) }) }
    }
}

$result = $null
$scriptExit = 0
if ($Mode -eq 'missing-cli') {
    Remove-Item Function:\az -Force
    $env:PATH = Join-Path (Split-Path $ScriptPath) 'missing-directory'
}
if ($Mode -eq 'literal') {
    $tokens = $null
    $parseErrors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($ScriptPath, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { throw $parseErrors[0] }
    $definition = $ast.Find({
        param($node)
        $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'ConvertTo-KqlStringLiteral'
    }, $true)
    if (-not $definition) { throw 'KQL literal helper not found' }
    Set-Item -Path Function:global:ConvertTo-KqlStringLiteral -Value $definition.Body.GetScriptBlock()
    $result = ConvertTo-KqlStringLiteral "O'Brien\logs`r`n`tend"
} else {
    $parameters = @{ AppName = $AppName; Hours = $Hours }
    if ($ResourceGroup) { $parameters.ResourceGroup = $ResourceGroup }
    if ($SubscriptionId) { $parameters.SubscriptionId = $SubscriptionId }
    if ($ScriptPath -like '*inventory*') { $parameters.Remove('Hours') }
    try {
        $result = & $ScriptPath @parameters
    } catch {
        $scriptExit = 1
        $result = $_.ToString()
    }
    if ($LASTEXITCODE -ne 0) { $scriptExit = $LASTEXITCODE }
}

$payload = [ordered]@{
    output = if ($null -eq $result) { '' } else { $result -join "`n" }
    exitCode = $scriptExit
    calls = @($global:DiagnosticCalls.ToArray())
    bodies = @($global:DiagnosticBodies.ToArray())
}
Write-Output ('DIAGNOSTIC_RESULT=' + (ConvertTo-Json -InputObject $payload -Depth 20 -Compress))
exit $scriptExit
