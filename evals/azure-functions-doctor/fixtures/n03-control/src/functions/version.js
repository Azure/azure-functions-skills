import { app } from '@azure/functions';

app.http('version', {
    methods: ['GET'],
    authLevel: 'function',
    handler: async () => ({ jsonBody: { api: '2026-01' } }),
});
