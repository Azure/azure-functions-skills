import json
import os
from urllib.parse import quote

import azure.functions as func
import requests

app = func.FunctionApp(http_auth_level=func.AuthLevel.FUNCTION)

processed_items = []

@app.route(route="process", methods=["POST"])
async def process_data(req: func.HttpRequest) -> func.HttpResponse:
    try:
        item_id = req.get_json()["id"]
    except (ValueError, KeyError, TypeError):
        return func.HttpResponse("Expected an item id", status_code=400)
    if not isinstance(item_id, str) or not item_id:
        return func.HttpResponse("Expected an item id", status_code=400)
    key = quote(item_id, safe="")
    source = requests.get(f"{os.environ['CatalogUrl']}/items/{key}", timeout=10)
    source.raise_for_status()
    with requests.Session() as inventory:
        saved = inventory.put(
            f"{os.environ['InventoryUrl']}/items/{key}", json=source.json(), timeout=10
        )
        saved.raise_for_status()
    processed_items.append(item_id)
    return func.HttpResponse(status_code=204)


@app.route(route="stats", methods=["GET"])
async def get_stats(req: func.HttpRequest) -> func.HttpResponse:
    return func.HttpResponse(
        json.dumps({"processed": len(processed_items)}), mimetype="application/json"
    )
