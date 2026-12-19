import { app } from '@azure/functions';

app.mcpTool('palletDimensions', {
    toolName: 'pallet_dimensions',
    description: 'Read the footprint of approved warehouse pallets in millimeters.',
    handler: async () => 'Standard: 1200 x 1000 mm. Euro: 1200 x 800 mm.',
});
