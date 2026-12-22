#!/usr/bin/env python3
import json
import os
import sys

args = sys.argv[1:]
with open(os.environ["DIAGNOSTIC_CALLS"], "a", encoding="utf-8") as calls:
    calls.write(json.dumps(args) + "\n")

def response(value):
    print(json.dumps(value))

def override(name, default):
    return os.environ.get(name) or default

group = override("MOCK_RESOURCE_GROUP", "rg_(qa).eu-01")
app = override("MOCK_APP_NAME", "sample-app")
subscription = "11111111-2222-3333-4444-555555555555"
base = f"/subscriptions/{subscription}/resourceGroups/{group}/providers"
resource = {
    "id": override("MOCK_RESOURCE_ID", f"{base}/Microsoft.Web/sites/{app}"),
    "name": app,
    "resourceGroup": override("MOCK_METADATA_GROUP", group),
    "subscriptionId": override("MOCK_METADATA_SUBSCRIPTION", subscription),
    "location": "eastus",
    "kind": "functionapp",
}
plan = override("MOCK_PLAN_ID", f"{base}/Microsoft.Web/serverfarms/plan-qa")
ai = override("MOCK_AI_ID", f"{base}/Microsoft.Insights/components/ai-qa")
workspace = override("MOCK_WORKSPACE_ID", f"{base}/Microsoft.OperationalInsights/workspaces/logs-qa")
customer = override("MOCK_CUSTOMER_ID", "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")
site = {
    "id": resource["id"],
    "location": "eastus",
    "kind": "functionapp",
    "properties": {"serverFarmId": plan, "state": "Running", "enabled": True},
    "tags": {"hidden-link: /app-insights-resource-id": ai},
}

if args[:2] == ["graph", "query"]:
    response({"data": [resource]})
elif args[:3] == ["resource", "list", "--name"]:
    response([resource])
elif args[:2] == ["resource", "list"]:
    response([{"name": "related", "type": "Microsoft.Storage/storageAccounts"}])
elif args[:2] == ["functionapp", "show"]:
    response(site)
elif args[:3] == ["rest", "--method", "get"]:
    url = args[4]
    if "/config/web?" in url:
        response({"properties": {"minTlsVersion": "1.2"}})
    elif "/providers/Microsoft.ResourceHealth/" in url:
        response({"properties": {"availabilityState": "Available"}})
    elif "/serverfarms/" in url:
        response({"id": plan, "name": "plan-qa", "properties": {"status": "Ready"}})
    else:
        response(site)
elif args[:4] == ["functionapp", "config", "appsettings", "list"]:
    response([{"name": "FUNCTIONS_WORKER_RUNTIME", "value": "node"}])
elif args[:3] == ["functionapp", "function", "list"]:
    response([{"name": f"{app}/hello", "config": {"bindings": [{"direction": "In", "type": "httpTrigger"}]}, "isDisabled": False}])
elif args[:3] == ["webapp", "vnet-integration", "list"] or args[:3] == ["network", "private-endpoint-connection", "list"]:
    response([])
elif args[:3] == ["monitor", "metrics", "list"]:
    response({"value": [{"name": {"value": "InstanceCount"}, "unit": "Count", "timeseries": [{"data": [{"total": 2, "average": 1}]}]}]})
elif args[:3] == ["monitor", "activity-log", "list"]:
    response([])
elif args[:2] == ["resource", "show"]:
    response({"properties": {"WorkspaceResourceId": workspace}})
elif args[:4] == ["monitor", "log-analytics", "workspace", "show"]:
    response({"customerId": customer})
elif args[:3] == ["rest", "--method", "post"]:
    with open(args[6][1:], encoding="utf-8") as body:
        query = json.load(body)["query"]
    with open(os.environ["DIAGNOSTIC_BODIES"], "a", encoding="utf-8") as bodies:
        bodies.write(json.dumps({"url": args[4], "query": query}) + "\n")
    response({"tables": [{"rows": [["AppRequests", 1]]}]})
