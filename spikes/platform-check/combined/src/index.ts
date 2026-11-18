import { createLab } from '@origin-spike/lab';

const app = createLab({
  fixture: {
    // require() keeps the JSON out of the type checker and lets the first load be timed.
    bundled: () => require('../fixtures/history-5mb.json') as unknown,
    extraFile: 'fixtures/history-5mb.json',
  },
});

export const lab = app.lab;
export const ingestStatic = app.ingestStatic;
export const resolver = app.resolver;
export const onPrFulfilled = app.onPrFulfilled;
export const probeConsumer = app.probeConsumer;
export const labConsumer = app.labConsumer;
export const chainConsumer = app.chainConsumer;
export const mcpLookup = app.mcpLookup;
