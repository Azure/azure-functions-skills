import { app, type InvocationContext } from '@azure/functions';

interface PaymentEvent {
    readonly eventId: string;
    readonly orderId: string;
    readonly amount: number;
    readonly currency: string;
}

export async function processPayment(event: PaymentEvent, context: InvocationContext): Promise<void> {
    const result = await fetch(`${process.env.PaymentApiUrl}/charge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            orderId: event.orderId,
            amount: event.amount,
            currency: event.currency,
        }),
        signal: AbortSignal.timeout(10_000),
    });
    if (!result.ok) throw new Error(`Payment service returned ${result.status} for ${event.orderId}`);
    context.log(`Payment processed for order ${event.orderId}`);
}

app.eventHub('processPayment', {
    connection: 'EventHubConnection',
    eventHubName: 'payments',
    cardinality: 'one',
    handler: processPayment,
});
