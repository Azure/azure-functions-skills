# Payment processor

Build with `npm run build`. Configure `EventHubConnection` for the `payments` hub
and `PaymentApiUrl` for the payments service root. Producers send a stable UUID
as `eventId`. Set `PaymentState` to the storage connection for the `PaymentReceipts` table.
