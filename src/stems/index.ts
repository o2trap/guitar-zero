/**
 * Public surface of the stems core for the UI (loaded lazily by src/screens/stems/stemsApi.ts).
 * Shape: CONTRACTS.md "Stage 4" / src/screens/stems/stems-module.d.ts.
 */
export { getStemSupport } from './support';
export { modelInfo, ensureModel, deleteModel, isModelDownloaded, getStoredModel } from './model';
export { separateStems, separateBacking } from './separate';
export { makeBacking, encodeBacking, backingKey } from './backing';
