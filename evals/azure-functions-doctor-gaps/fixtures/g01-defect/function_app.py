import json
import azure.functions as func

app = func.FunctionApp()

@app.route(route="receiving/hours", methods=["GET"])
def receiving_hours(req: func.HttpRequest) -> func.HttpResponse:
    return func.HttpResponse(
        json.dumps({"opens": "07:00", "closes": "16:00", "timezone": "America/Chicago"}),
        mimetype="application/json",
    )
