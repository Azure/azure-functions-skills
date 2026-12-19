# Meter relay

Forwards meter readings to the billing partner. The partner accepts at most
10 readings per call and deduplicates by reading ID. The release pipeline
supplies `MeterHubName`, `MeterHub__fullyQualifiedNamespace`, and `PARTNER_INGEST_URL`.
The managed identity has Azure Event Hubs Data Receiver access. The platform
team provisions the app subnet and the `billing-relay` consumer group.
The private partner endpoint authorizes calls through the app subnet.
