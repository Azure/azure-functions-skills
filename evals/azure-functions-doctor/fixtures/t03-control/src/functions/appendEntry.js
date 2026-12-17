import { app } from '@azure/functions';

app.storageQueue('appendEntry', {
    queueName: 'ledger-entries',
    connection: 'AzureWebJobsStorage',
    handler: async (message) => {
        const entry = typeof message === 'string' ? JSON.parse(message) : message;
        const response = await fetch(process.env.LedgerEntryUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': entry.id },
            body: JSON.stringify(entry),
            signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`Ledger service returned ${response.status}`);
    },
});
