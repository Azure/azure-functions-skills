import os
from time import monotonic, sleep
from urllib.parse import quote

import azure.functions as func
import requests

app = func.FunctionApp()

@app.queue_trigger(arg_name="work", queue_name="finance-reports", connection="AzureWebJobsStorage")
def reconcile(work: func.QueueMessage) -> None:
    job_id = work.get_json()["jobId"]
    base_url = os.environ["REPORT_SERVICE_URL"].rstrip("/")
    job_url = f"{base_url}/reports/{quote(job_id, safe='')}"
    with requests.Session() as session:
        start = session.put(job_url, headers={"Idempotency-Key": job_id}, timeout=15)
        start.raise_for_status()
        deadline = monotonic() + 16 * 60
        while monotonic() < deadline:
            result = session.get(job_url, timeout=15)
            result.raise_for_status()
            state = result.json()["state"]
            if state == "ready":
                return
            if state == "failed":
                raise RuntimeError(f"Report {job_id} failed")
            sleep(10)
    raise TimeoutError(f"Report {job_id} did not finish in time")
