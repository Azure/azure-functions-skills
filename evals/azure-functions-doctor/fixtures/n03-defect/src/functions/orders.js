import { app } from '@azure/functions';

app.http('orders', {
    methods: ['GET'],
    authLevel: 'function',
    route: 'orders/{orderId}',
    handler: async (request) => ({ jsonBody: { orderId: request.params.orderId } }),
});
