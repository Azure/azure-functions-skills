import azure.functions as func
from azurefunctions.extensions.http.fastapi import Request, StreamingResponse

app = func.FunctionApp()

@app.route(route="carrier/service-levels.csv", methods=["GET"])
async def service_levels(req: Request) -> StreamingResponse:
    async def rows():
        yield "service,handling_days\n"
        for service, days in (("economy", 3), ("standard", 2), ("priority", 1)):
            yield f"{service},{days}\n"

    return StreamingResponse(rows(), media_type="text/csv")

@app.route(route="carrier/status", methods=["GET"])
async def directory_status(req: Request) -> StreamingResponse:
    return StreamingResponse(iter(["online\n"]), media_type="text/plain")
