import json
import os

import azure.functions as func
import requests

app = func.FunctionApp()

@app.event_hub_message_trigger(
    arg_name="readings", event_hub_name="%MeterHubName%",
    connection="MeterHub", consumer_group="billing-relay", cardinality=func.Cardinality.MANY,
)
def relay_readings(readings: list[func.EventHubEvent]) -> None:
    batch = [json.loads(reading.get_body()) for reading in readings]
    result = requests.post(os.environ["PARTNER_INGEST_URL"], json=batch, timeout=15)
    result.raise_for_status()
