import json
import logging

def main(delivery: str) -> None:
    receipt = json.loads(delivery)
    logging.info("Dispatch receipt recorded for %s", receipt["dispatchId"])
