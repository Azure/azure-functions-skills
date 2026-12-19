# Reconciliation reports

The finance queue starts partner reconciliation reports that take 10 to
15 minutes. A worker waits for the report receipt before acknowledging the
queue message. The report service sends the receipt to finance and accepts
a job ID as its idempotency key.

We release several times during business hours. An update must let jobs
already in progress finish. The pipeline supplies the report service URL
and the existing storage account, package container, and delegated subnet.
The report service authorizes calls from the app network.
