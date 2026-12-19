import azure.functions as func

app = func.FunctionApp()

@app.route(route="returns/window", methods=["GET"])
def returns_window(req: func.HttpRequest) -> func.HttpResponse:
    return func.HttpResponse('{"calendarDays":30}', mimetype="application/json")
