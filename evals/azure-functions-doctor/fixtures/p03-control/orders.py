import json

import azure.functions as func

bp = func.Blueprint()

@bp.route(route="orders/{order_id}/receipt", methods=["GET"])
def receipt(req: func.HttpRequest) -> func.HttpResponse:
    order_id = req.route_params["order_id"]
    return func.HttpResponse(
        json.dumps({"orderId": order_id, "receiptPath": f"/receipts/{order_id}"}),
        mimetype="application/json",
    )
