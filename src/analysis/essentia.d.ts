// Module declarations for essentia.js 0.1.3 entry points (the package ships no typings for them).
// Shapes verified against node_modules/essentia.js/dist/*.es.js and index.js:
//  - essentia-wasm.es.js ends with `export { Module as EssentiaWASM }` (wasm embedded as base64,
//    instantiated synchronously at import time).
//  - essentia.js-core.es.js ends with `export default Essentia` (class taking the WASM module).
//  - index.js (CommonJS, used in Node tests) exports `{ EssentiaWASM, Essentia, ... }`.
// Callers cast the `unknown`s to the structural types in ./essentiaTypes.ts.

declare module 'essentia.js/dist/essentia-wasm.es.js' {
  export const EssentiaWASM: unknown;
}

declare module 'essentia.js/dist/essentia.js-core.es.js' {
  const Essentia: new (wasm: unknown, isDebug?: boolean) => unknown;
  export default Essentia;
}

declare module 'essentia.js' {
  const pkg: {
    EssentiaWASM: unknown;
    Essentia: new (wasm: unknown, isDebug?: boolean) => unknown;
  };
  export default pkg;
}
