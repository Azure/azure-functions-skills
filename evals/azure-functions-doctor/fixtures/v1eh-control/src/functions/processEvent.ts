import { app, type InvocationContext } from '@azure/functions';
import { TableClient } from '@azure/data-tables';

interface PaymentEvent {
    readonly eventId: string;
    readonly orderId: string;
    readonly amount: number;
    readonly currency: string;
}

const receipts = TableClient.fromConnectionString(process.env.PaymentState!, 'PaymentReceipts');

async function hasReceipt(eventId: string): Promise<boolean> {
    try {
        await receipts.getEntity('payment', eventId);
        return true;
    } catch (error) {
        if (error instanceof Error && 'statusCode' in error && error.statusCode === 404) return false;
        throw error;
    }
}

export async function processPayment(event: PaymentEvent, context: InvocationContext): Promise<void> {
    if (await hasReceipt(event.eventId)) return;

    const result = await fetch(`${process.env.PaymentApiUrl}/charge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': event.eventId },
        body: JSON.stringify({
            orderId: event.orderId,
            amount: event.amount,
            currency: event.currency,
        }),
        signal: AbortSignal.timeout(10_000),
    });
    if (!result.ok) throw new Error(`Payment service returned ${result.status} for ${event.orderId}`);
    await receipts.upsertEntity({ partitionKey: 'payment', rowKey: event.eventId });
    context.log(`Payment processed for order ${event.orderId}`);
}

app.eventHub('processPayment', {
    connection: 'EventHubConnection',
    eventHubName: 'payments',
    cardinality: 'one',
    handler: processPayment,
});
