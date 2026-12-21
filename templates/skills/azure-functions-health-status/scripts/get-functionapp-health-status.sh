#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 -a <app-name> [-s <subscription-id-or-name>] [-g <resource-group>] [-H <hours>]" >&2
}

APP_NAME=""
SUBSCRIPTION_ID=""
RESOURCE_GROUP=""
HOURS="24"

while getopts ":a:s:g:H:h" opt; do
  case "$opt" in
    a) APP_NAME="$OPTARG" ;;
    s) SUBSCRIPTION_ID="$OPTARG" ;;
    g) RESOURCE_GROUP="$OPTARG" ;;
    H) HOURS="$OPTARG" ;;
    h) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done

if [[ -z "$APP_NAME" ]]; then
  usage
  exit 2
fi

PYTHON_BIN="${PYTHON_BIN:-}"
if [[ -z "$PYTHON_BIN" ]]; then
  for candidate in python3 python; do
    if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import json' >/dev/null 2>&1; then
      PYTHON_BIN="$candidate"
      break
    fi
  done
fi
if [[ -z "$PYTHON_BIN" ]] || ! "$PYTHON_BIN" -c 'import json' >/dev/null 2>&1; then
  echo "A working python3 or python executable is required for JSON shaping" >&2
  exit 2
fi

az_json() {
  local output
  if output="$(az "$@" -o json 2>/dev/null)"; then
    printf '%s' "$output"
  fi
  return 0
}

json_get() {
  "$PYTHON_BIN" -c 'import json,sys; text=sys.stdin.read(); data=json.loads(text) if text.strip() else {}; path=sys.argv[1].split("."); cur=data
for p in path:
    if cur in (None, "") or not isinstance(cur, (dict, list)):
        cur=None; break
    cur = cur[int(p)] if isinstance(cur, list) else cur.get(p)
print("" if cur is None else cur)' "$1"
}

diagnostic_input() {
  "$PYTHON_BIN" -c '
import re, sys, unicodedata
from urllib.parse import quote

def group(value):
    return 1 <= len(value) <= 90 and not value.endswith(".") and all(
        char in "-_.()" or unicodedata.category(char) in ("Ll", "Lu", "Lt", "Lo", "Lm", "Mn", "Nd", "Pc") for char in value)

def app(value):
    if not 2 <= len(value) <= 60:
        return None
    try:
        ascii_value = value.encode("idna").decode("ascii")
    except UnicodeError:
        return None
    if not 2 <= len(ascii_value) <= 60 or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9]", ascii_value):
        return None
    return ascii_value.lower()

def guid(value):
    return bool(re.fullmatch(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", value))

def arm(value, provider="", kind=""):
    if len(value) > 2048 or not value.startswith("/") or "//" in value or value.endswith("/"):
        return False
    parts = value[1:].split("/")
    if len(parts) < 8 or len(parts) % 2 or parts[0].casefold() != "subscriptions" or parts[2].casefold() != "resourcegroups" or parts[4].casefold() != "providers":
        return False
    if not guid(parts[1]) or not group(parts[3]):
        return False
    if provider and parts[5].casefold() != provider.casefold():
        return False
    if kind and (len(parts) != 8 or parts[6].casefold() != kind.casefold()):
        return False
    for index, part in enumerate(parts[5:], 5):
        if index == 7 and provider.casefold() == "microsoft.insights" and kind.casefold() == "components":
            if len(part) > 260 or part.endswith((" ", ".")) or any(char in "%&\\?" or unicodedata.category(char) == "Cc" for char in part):
                return False
            continue
        if part in (".", "..") or part.strip() != part or not part:
            return False
        if not all(char.isalnum() or unicodedata.category(char) in ("Mn", "Mc", "Pc") or char in "-_.()~ " for char in part):
            return False
        if (index == 5 or index % 2 == 0) and not re.fullmatch(r"[A-Za-z][A-Za-z0-9.]*", part):
            return False
    return True

def kql(value):
    escapes = {"\\": "\\\\", chr(39): "\\" + chr(39), "\t": "\\t", "\n": "\\n", "\r": "\\r"}
    result = []
    for char in value:
        if char in escapes:
            result.append(escapes[char])
        elif ord(char) < 32 or ord(char) == 127:
            result.append("\\u%04x" % ord(char))
        else:
            result.append(char)
    return chr(39) + "".join(result) + chr(39)

mode, value = sys.argv[1:3]
if mode == "app":
    result = app(value)
    if result is None:
        sys.exit(1)
    print(result)
elif mode == "group":
    sys.exit(0 if group(value) else 1)
elif mode == "guid":
    sys.exit(0 if guid(value) else 1)
elif mode == "subscription":
    sys.exit(0 if value.strip() and len(value) <= 256 and not any(unicodedata.category(char) == "Cc" for char in value) else 1)
elif mode == "hours":
    if len(value) > 10 or not re.fullmatch(r"[0-9]+", value) or not 0 < int(value) <= 2147483647:
        sys.exit(1)
    print(int(value))
elif mode == "arm":
    sys.exit(0 if arm(value, sys.argv[3] if len(sys.argv) > 3 else "", sys.argv[4] if len(sys.argv) > 4 else "") else 1)
elif mode == "equal":
    sys.exit(0 if value.casefold() == sys.argv[3].casefold() else 1)
elif mode == "kql":
    print(kql(value))
elif mode == "url":
    if not arm(value):
        sys.exit(1)
    print("https://management.azure.com/" + "/".join(quote(part, safe="()~") for part in value[1:].split("/")) + sys.argv[3])
else:
    sys.exit(2)
' "$@"
}

diagnostic_error() {
  "$PYTHON_BIN" -c 'import json,sys; print(json.dumps({"error":sys.argv[1],sys.argv[2]:sys.argv[3]}, indent=2))' "$1" "$2" "$3"
  exit 1
}

set_subscription() {
  if [[ "$1" == -* ]]; then
    az account set "--subscription=$1" >/dev/null
  else
    az account set --subscription "$1" >/dev/null
  fi
}

log_analytics_query() {
  local workspace_id="$1"
  local kql="$2"
  if [[ -z "$workspace_id" ]]; then
    echo "null"
    return
  fi
  local body
  body="$(mktemp)"
  "$PYTHON_BIN" -c 'import json,sys; open(sys.argv[1],"w",encoding="utf-8").write(json.dumps({"query":sys.argv[2]}))' "$body" "$kql"
  local result
  result="$(az_json rest --method post --url "https://api.loganalytics.io/v1/workspaces/${workspace_id}/query" --body "@$body" --headers "Content-Type=application/json")"
  rm -f "$body"
  if [[ -z "$result" ]]; then
    echo "null"
    return
  fi
  printf '%s' "$result" | "$PYTHON_BIN" -c 'import json,sys; data=json.load(sys.stdin); tables=data.get("tables") or []; print(json.dumps((tables[0].get("rows") if tables else None)))' 2>/dev/null || echo "null"
}

if ! diagnostic_input app "$APP_NAME" >/dev/null; then
  diagnostic_error 'Invalid Function App name' appName "$APP_NAME"
fi
if [[ -n "$RESOURCE_GROUP" ]] && ! diagnostic_input group "$RESOURCE_GROUP"; then
  diagnostic_error 'Invalid resource group name' resourceGroup "$RESOURCE_GROUP"
fi
if [[ -n "$SUBSCRIPTION_ID" ]] && ! diagnostic_input subscription "$SUBSCRIPTION_ID"; then
  diagnostic_error 'Invalid Azure subscription input' subscriptionId "$SUBSCRIPTION_ID"
fi
if ! NORMALIZED_HOURS="$(diagnostic_input hours "$HOURS")"; then
  diagnostic_error 'Hours must be a positive integer' hours "$HOURS"
fi
HOURS="$NORMALIZED_HOURS"
if ! command -v az >/dev/null 2>&1; then
  diagnostic_error 'Azure CLI (az) is required' appName "$APP_NAME"
fi
if [[ -n "$SUBSCRIPTION_ID" ]]; then
  if ! set_subscription "$SUBSCRIPTION_ID"; then
    diagnostic_error 'Unable to select Azure subscription' subscriptionId "$SUBSCRIPTION_ID"
  fi
fi

az config set extension.use_dynamic_install=yes_without_prompt >/dev/null 2>&1 || true
az extension add --name resource-graph --upgrade --only-show-errors >/dev/null 2>&1 || true

WHERE="type =~ 'microsoft.web/sites' and name =~ $(diagnostic_input kql "$APP_NAME")"
if [[ -n "$RESOURCE_GROUP" ]]; then
  WHERE="$WHERE and resourceGroup =~ $(diagnostic_input kql "$RESOURCE_GROUP")"
fi
QUERY="Resources | where $WHERE | project name, id, resourceGroup, subscriptionId, location, kind, properties | take 1"
GRAPH_JSON="$(az_json graph query -q "$QUERY")"
RESOURCE_JSON="$(printf '%s' "$GRAPH_JSON" | "$PYTHON_BIN" -c 'import json,sys; data=json.load(sys.stdin) if not sys.stdin.isatty() else {}; rows=data.get("data") or []; print(json.dumps(rows[0] if rows else None))' 2>/dev/null || echo null)"

if [[ "$RESOURCE_JSON" == "null" || -z "$RESOURCE_JSON" ]]; then
  if [[ -n "$SUBSCRIPTION_ID" ]]; then
    LIST_JSON="$(az_json resource list --name "$APP_NAME" --resource-type Microsoft.Web/sites)"
    RESOURCE_JSON="$(printf '%s' "$LIST_JSON" | "$PYTHON_BIN" -c 'import json,sys; rows=json.load(sys.stdin); print(json.dumps(rows[0] if rows else None))' 2>/dev/null || echo null)"
  fi
fi

if [[ "$RESOURCE_JSON" == "null" || -z "$RESOURCE_JSON" ]]; then
  "$PYTHON_BIN" -c 'import json,sys; print(json.dumps({"error":"Function App not found","appName":sys.argv[1]}, indent=2))' "$APP_NAME"
  exit 1
fi

META_SUBSCRIPTION="$(printf '%s' "$RESOURCE_JSON" | json_get subscriptionId)"
META_RESOURCE_GROUP="$(printf '%s' "$RESOURCE_JSON" | json_get resourceGroup)"
RESOURCE_ID="$(printf '%s' "$RESOURCE_JSON" | json_get id)"
if ! diagnostic_input arm "$RESOURCE_ID" Microsoft.Web sites; then
  diagnostic_error 'Invalid ARM resource ID' resourceId "$RESOURCE_ID"
fi
IFS='/' read -r -a ID_PARTS <<< "$RESOURCE_ID"
if [[ "$(diagnostic_input app "${ID_PARTS[8]}")" != "$(diagnostic_input app "$APP_NAME")" ]]; then
  diagnostic_error 'ARM resource ID does not match the requested Function App' resourceId "$RESOURCE_ID"
fi
if diagnostic_input guid "$SUBSCRIPTION_ID" && ! diagnostic_input equal "$SUBSCRIPTION_ID" "${ID_PARTS[2]}"; then
  diagnostic_error 'ARM subscription ID does not match resource ID' subscriptionId "$SUBSCRIPTION_ID"
fi
if [[ -n "$META_SUBSCRIPTION" ]]; then
  if ! diagnostic_input guid "$META_SUBSCRIPTION"; then
    diagnostic_error 'Invalid ARM subscription ID' subscriptionId "$META_SUBSCRIPTION"
  fi
  if ! diagnostic_input equal "$META_SUBSCRIPTION" "${ID_PARTS[2]}"; then
    diagnostic_error 'ARM subscription ID does not match resource ID' subscriptionId "$META_SUBSCRIPTION"
  fi
  SUBSCRIPTION_ID="$META_SUBSCRIPTION"
elif [[ -z "$SUBSCRIPTION_ID" ]]; then
  SUBSCRIPTION_ID="${ID_PARTS[2]}"
fi
if [[ -n "$META_RESOURCE_GROUP" ]]; then
  if ! diagnostic_input group "$META_RESOURCE_GROUP"; then
    diagnostic_error 'Invalid resource group name' resourceGroup "$META_RESOURCE_GROUP"
  fi
  if ! diagnostic_input equal "$META_RESOURCE_GROUP" "${ID_PARTS[4]}"; then
    diagnostic_error 'ARM resource group does not match resource ID' resourceGroup "$META_RESOURCE_GROUP"
  fi
  RESOURCE_GROUP="$META_RESOURCE_GROUP"
elif [[ -z "$RESOURCE_GROUP" ]]; then
  RESOURCE_GROUP="${ID_PARTS[4]}"
fi
if ! diagnostic_input equal "$RESOURCE_GROUP" "${ID_PARTS[4]}"; then
  diagnostic_error 'ARM resource group does not match resource ID' resourceGroup "$RESOURCE_GROUP"
fi
if ! set_subscription "$SUBSCRIPTION_ID"; then
  diagnostic_error 'Unable to select Azure subscription' subscriptionId "$SUBSCRIPTION_ID"
fi
RG_ARGS=(-g "$RESOURCE_GROUP")
if [[ "$RESOURCE_GROUP" == -* ]]; then
  RG_ARGS=("--resource-group=$RESOURCE_GROUP")
fi

SITE_JSON="$(az_json rest --method get --url "$(diagnostic_input url "$RESOURCE_ID" '?api-version=2023-12-01')")"
if [[ -z "$SITE_JSON" || "$SITE_JSON" == "null" ]]; then
  SITE_JSON="$(az_json functionapp show "${RG_ARGS[@]}" -n "$APP_NAME")"
fi
PLAN_ID="$(printf '%s' "$SITE_JSON" | json_get properties.serverFarmId)"
if [[ -z "$PLAN_ID" ]]; then
  PLAN_ID="$(printf '%s' "$SITE_JSON" | json_get serverFarmId)"
fi
PLAN_JSON="null"
if [[ -n "$PLAN_ID" ]]; then
  if ! diagnostic_input arm "$PLAN_ID" Microsoft.Web serverfarms; then
    diagnostic_error 'Invalid ARM plan ID' planId "$PLAN_ID"
  fi
  PLAN_JSON="$(az_json rest --method get --url "$(diagnostic_input url "$PLAN_ID" '?api-version=2023-12-01')")"
fi
HEALTH_JSON="$(az_json rest --method get --url "$(diagnostic_input url "$RESOURCE_ID" '/providers/Microsoft.ResourceHealth/availabilityStatuses/current?api-version=2022-10-01')")"
FUNCS_JSON="$(az_json functionapp function list "${RG_ARGS[@]}" -n "$APP_NAME")"
METRICS_JSON="$(az_json monitor metrics list --resource "$RESOURCE_ID" --metric "InstanceCount,CpuPercentage,AverageMemoryWorkingSet,OnDemandFunctionExecutionCount,OnDemandFunctionExecutionUnits,AlwaysReadyFunctionExecutionCount,AlwaysReadyFunctionExecutionUnits,AlwaysReadyUnits" --interval PT1H --aggregation Average Total)"
ACTIVITY_JSON="$(az_json monitor activity-log list --resource-id "$RESOURCE_ID" --offset "${HOURS}h" --max-events 20)"

AI_RESOURCE_ID="$(printf '%s' "$SITE_JSON" | "$PYTHON_BIN" -c 'import json,sys; s=json.load(sys.stdin); print((s.get("tags") or {}).get("hidden-link: /app-insights-resource-id") or "")')"
WORKSPACE_RESOURCE_ID=""
WORKSPACE_CUSTOMER_ID=""
if [[ -n "$AI_RESOURCE_ID" ]]; then
  if ! diagnostic_input arm "$AI_RESOURCE_ID" Microsoft.Insights components; then
    diagnostic_error 'Invalid ARM Application Insights ID' resourceId "$AI_RESOURCE_ID"
  fi
  AI_JSON="$(az_json resource show --ids "$AI_RESOURCE_ID")"
  WORKSPACE_RESOURCE_ID="$(printf '%s' "$AI_JSON" | "$PYTHON_BIN" -c 'import json,sys; a=json.load(sys.stdin); p=a.get("properties") or {}; print(p.get("WorkspaceResourceId") or p.get("workspaceResourceId") or "")' 2>/dev/null || true)"
  if [[ -n "$WORKSPACE_RESOURCE_ID" ]]; then
    if ! diagnostic_input arm "$WORKSPACE_RESOURCE_ID" Microsoft.OperationalInsights workspaces; then
      diagnostic_error 'Invalid ARM workspace ID' resourceId "$WORKSPACE_RESOURCE_ID"
    fi
    WORKSPACE_JSON="$(az_json monitor log-analytics workspace show --ids "$WORKSPACE_RESOURCE_ID")"
    WORKSPACE_CUSTOMER_ID="$(printf '%s' "$WORKSPACE_JSON" | "$PYTHON_BIN" -c 'import json,sys; print((json.load(sys.stdin) or {}).get("customerId") or "")' 2>/dev/null || true)"
    if [[ -n "$WORKSPACE_CUSTOMER_ID" ]] && ! diagnostic_input guid "$WORKSPACE_CUSTOMER_ID"; then
      diagnostic_error 'Invalid Log Analytics workspace ID' workspaceCustomerId "$WORKSPACE_CUSTOMER_ID"
    fi
  fi
fi

TABLE_COUNTS_JSON="$(log_analytics_query "$WORKSPACE_CUSTOMER_ID" "union withsource=TableName AppRequests, AppExceptions, AppTraces, AppDependencies | where TimeGenerated > ago(7d) | summarize Count=count(), Latest=max(TimeGenerated) by TableName | order by TableName")"
REQUESTS_JSON="$(log_analytics_query "$WORKSPACE_CUSTOMER_ID" "AppRequests | where TimeGenerated > ago(${HOURS}h) | summarize Count=count(), Failed=countif(Success == false), AvgDurationMs=avg(DurationMs), P95DurationMs=percentile(DurationMs,95), Latest=max(TimeGenerated) by OperationName | order by Count desc | take 30")"
EXCEPTIONS_JSON="$(log_analytics_query "$WORKSPACE_CUSTOMER_ID" "AppExceptions | where TimeGenerated > ago(${HOURS}h) | summarize Count=count(), Latest=max(TimeGenerated) by OperationName, ProblemId, Type, OuterMessage | order by Count desc | take 20")"
ERROR_TRACES_JSON="$(log_analytics_query "$WORKSPACE_CUSTOMER_ID" "AppTraces | where TimeGenerated > ago(${HOURS}h) | where SeverityLevel >= 2 | summarize Count=count(), Latest=max(TimeGenerated) by SeverityLevel, Message | order by Count desc | take 20")"
DEPENDENCIES_JSON="$(log_analytics_query "$WORKSPACE_CUSTOMER_ID" "AppDependencies | where TimeGenerated > ago(${HOURS}h) | summarize Count=count(), Failed=countif(Success == false), AvgDurationMs=avg(DurationMs), P95DurationMs=percentile(DurationMs,95), Latest=max(TimeGenerated) by Type, Target, Name | order by Failed desc, Count desc | take 20")"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
printf '%s' "$SITE_JSON" > "$TMP_DIR/site.json"
printf '%s' "$PLAN_JSON" > "$TMP_DIR/plan.json"
printf '%s' "$HEALTH_JSON" > "$TMP_DIR/health.json"
printf '%s' "$FUNCS_JSON" > "$TMP_DIR/functions.json"
printf '%s' "$METRICS_JSON" > "$TMP_DIR/metricsRaw.json"
printf '%s' "$ACTIVITY_JSON" > "$TMP_DIR/activityRaw.json"
printf '%s' "$TABLE_COUNTS_JSON" > "$TMP_DIR/tableCounts.json"
printf '%s' "$REQUESTS_JSON" > "$TMP_DIR/requests.json"
printf '%s' "$EXCEPTIONS_JSON" > "$TMP_DIR/exceptions.json"
printf '%s' "$ERROR_TRACES_JSON" > "$TMP_DIR/errorTraces.json"
printf '%s' "$DEPENDENCIES_JSON" > "$TMP_DIR/dependencies.json"

"$PYTHON_BIN" - "$TMP_DIR" "$APP_NAME" "$RESOURCE_GROUP" "$SUBSCRIPTION_ID" "$RESOURCE_ID" "$WORKSPACE_RESOURCE_ID" "$WORKSPACE_CUSTOMER_ID" <<'PY'
import json, os, sys

base, app_name, resource_group, subscription_id, resource_id, workspace_resource_id, workspace_customer_id = sys.argv[1:8]

def load(name, default=None):
    path = os.path.join(base, name)
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read().strip()
        return json.loads(text) if text else default
    except Exception:
        return default

site = load("site.json", {}) or {}
plan = load("plan.json", {}) or {}
health = load("health.json", None)
funcs = load("functions.json", []) or []
metrics_raw = load("metricsRaw.json", {}) or {}
activity_raw = load("activityRaw.json", []) or []

functions = []
for func in funcs:
    bindings = ((func.get("config") or {}).get("bindings") or [])
    binding = next((b for b in bindings if b.get("direction") == "In"), {})
    functions.append({
        "function": (func.get("name") or "").split("/")[-1],
        "trigger": binding.get("type"),
        "disabled": func.get("isDisabled"),
    })
counts = {}
for func in functions:
    key = (func.get("trigger"), func.get("disabled"))
    counts[key] = counts.get(key, 0) + 1
trigger_counts = [
    {"trigger": trigger, "disabled": disabled, "count": count}
    for (trigger, disabled), count in sorted(counts.items(), key=lambda x: (str(x[0][0]), str(x[0][1])))
]

metrics = []
for metric in metrics_raw.get("value") or []:
    totals, averages = [], []
    for series in metric.get("timeseries") or []:
        for point in series.get("data") or []:
            if point.get("total") is not None:
                totals.append(float(point["total"]))
            if point.get("average") is not None:
                averages.append(float(point["average"]))
    metrics.append({
        "name": (metric.get("name") or {}).get("value"),
        "unit": metric.get("unit"),
        "totalSum": sum(totals) if totals else None,
        "averageMax": max(averages) if averages else None,
        "nonZeroTotalBucketCount": len([x for x in totals if x != 0]),
        "nonZeroAverageBucketCount": len([x for x in averages if x != 0]),
    })

activity = [{
    "time": item.get("eventTimestamp"),
    "operation": (item.get("operationName") or {}).get("value"),
    "status": (item.get("status") or {}).get("value"),
    "caller": item.get("caller"),
    "level": item.get("level"),
    "correlationId": item.get("correlationId"),
} for item in activity_raw]

telemetry = None
if workspace_customer_id:
    telemetry = {
        "workspaceResourceId": workspace_resource_id or None,
        "tableCounts7d": load("tableCounts.json", None),
        "requests": load("requests.json", None),
        "exceptions": load("exceptions.json", None),
        "errorTraces": load("errorTraces.json", None),
        "dependencies": load("dependencies.json", None),
    }

props = site.get("properties") or {}
plan_props = plan.get("properties") or {}
health_props = (health or {}).get("properties") or {}
output = {
    "resource": {
        "id": resource_id,
        "name": app_name,
        "resourceGroup": resource_group,
        "subscriptionId": subscription_id,
        "location": site.get("location"),
        "kind": site.get("kind"),
    },
    "currentStatus": {
        "enabled": props.get("enabled"),
        "state": props.get("state"),
        "availabilityState": props.get("availabilityState"),
        "runtimeAvailabilityState": props.get("runtimeAvailabilityState"),
        "planStatus": plan_props.get("status"),
    },
    "resourceHealth": None if not health else {
        "availabilityState": health_props.get("availabilityState"),
        "summary": health_props.get("summary"),
        "reasonType": health_props.get("reasonType"),
        "reportedTime": health_props.get("reportedTime"),
        "title": health_props.get("title"),
    },
    "triggers": {"counts": trigger_counts, "functions": functions},
    "metrics": metrics,
    "applicationInsights": telemetry,
    "activityLog": activity,
    "gaps": {
        "applicationInsightsResourceFound": bool((site.get("tags") or {}).get("hidden-link: /app-insights-resource-id")),
        "workspaceFound": bool(workspace_customer_id),
        "resourceHealthReturned": bool(health),
    },
}
print(json.dumps(output, indent=2))
PY