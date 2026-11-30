/**
 * Minimal structural types for the parts of essentia.js 0.1.3 we use.
 * essentia.js ships no usable typings for its ES builds, so we describe only what we call.
 * The same shapes are produced by the CommonJS build (used in Node tests) and the ES builds
 * (used in the Web Worker).
 */

/** An Embind std::vector wrapper. Must be `.delete()`d to free WASM memory. */
export interface WasmVector<T> {
  size(): number;
  get(i: number): T;
  push_back(v: T): void;
  delete(): void;
}

export type VectorFloat = WasmVector<number>;
export type VectorString = WasmVector<string>;
export type VectorVectorFloat = WasmVector<VectorFloat>;

/** The Emscripten module object (`EssentiaWASM`). */
export interface EssentiaWASMModule {
  VectorVectorFloat: new () => VectorVectorFloat;
}

/** An instance of the `Essentia` core JS class. */
export interface EssentiaInstance {
  arrayToVector(input: Float32Array): VectorFloat;
  vectorToArray(input: VectorFloat): Float32Array;
  Windowing(
    frame: VectorFloat,
    normalized?: boolean,
    size?: number,
    type?: string,
    zeroPadding?: number,
    zeroPhase?: boolean,
  ): { frame: VectorFloat };
  Spectrum(frame: VectorFloat, size?: number): { spectrum: VectorFloat };
  SpectralPeaks(
    spectrum: VectorFloat,
    magnitudeThreshold?: number,
    maxFrequency?: number,
    maxPeaks?: number,
    minFrequency?: number,
    orderBy?: string,
    sampleRate?: number,
  ): { frequencies: VectorFloat; magnitudes: VectorFloat };
  HPCP(
    frequencies: VectorFloat,
    magnitudes: VectorFloat,
    bandPreset?: boolean,
    bandSplitFrequency?: number,
    harmonics?: number,
    maxFrequency?: number,
    maxShifted?: boolean,
    minFrequency?: number,
    nonLinear?: boolean,
    normalized?: string,
    referenceFrequency?: number,
    sampleRate?: number,
    size?: number,
    weightType?: string,
    windowSize?: number,
  ): { hpcp: VectorFloat };
  ChordsDetection(
    pcp: VectorVectorFloat,
    hopSize?: number,
    sampleRate?: number,
    windowSize?: number,
  ): { chords: VectorString; strength: VectorFloat };
  Key(
    pcp: VectorFloat,
    numHarmonics?: number,
    pcpSize?: number,
    profileType?: string,
    slope?: number,
    useMajMin?: boolean,
    usePolyphony?: boolean,
    useThreeChords?: boolean,
  ): { key: string; scale: string; strength: number; firstToSecondRelativeStrength: number };
  RhythmExtractor2013(
    signal: VectorFloat,
    maxTempo?: number,
    method?: string,
    minTempo?: number,
  ): {
    bpm: number;
    ticks: VectorFloat;
    confidence: number;
    estimates: VectorFloat;
    bpmIntervals: VectorFloat;
  };
}

export type EssentiaConstructor = new (wasm: unknown, isDebug?: boolean) => EssentiaInstance;
