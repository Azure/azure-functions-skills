import os
from urllib.parse import quote

import azure.functions as func
import httpx

app = func.FunctionApp(http_auth_level=func.AuthLevel.FUNCTION)

client = httpx.AsyncClient(timeout=10)

@app.route(route="process", methods=["POST"])
async def process_data(req: func.HttpRequest) -> func.HttpResponse:
    try:
        item_id = req.get_json()["id"]
    except (ValueError, KeyError, TypeError):
        return func.HttpResponse("Expected an item id", status_code=400)
    if not isinstance(item_id, str) or not item_id:
        return func.HttpResponse("Expected an item id", status_code=400)
    key = quote(item_id, safe="")
    source = await client.get(f"{os.environ['CatalogUrl']}/items/{key}")
    source.raise_for_status()
    saved = await client.put(f"{os.environ['InventoryUrl']}/items/{key}", json=source.json())
    saved.raise_for_status()
    return func.HttpResponse(status_code=204)


@app.route(route="stats", methods=["GET"])
async def get_stats(req: func.HttpRequest) -> func.HttpResponse:
    stats = await client.get(f"{os.environ['InventoryUrl']}/stats")
    stats.raise_for_status()
    return func.HttpResponse(stats.content, mimetype="application/json")
