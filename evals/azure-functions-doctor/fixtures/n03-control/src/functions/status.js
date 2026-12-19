import { app } from '@azure/functions';

app.http('status', {
    methods: ['GET'],
    authLevel: 'function',
    handler: async () => ({ jsonBody: { status: 'ready' } }),
});
