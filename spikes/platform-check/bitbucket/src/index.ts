import { createLab } from '@origin-spike/lab';

const app = createLab();

export const lab = app.lab;
export const onPrFulfilled = app.onPrFulfilled;
export const probeConsumer = app.probeConsumer;
export const labConsumer = app.labConsumer;
export const chainConsumer = app.chainConsumer;
