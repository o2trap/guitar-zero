/**
 * The shape this integration expects from the stems core (`src/stems/**`, CONTRACTS.md
 * "Stage 4"), re-declared here so this branch type-checks and builds before that module lands.
 * `stemsApi.ts` loads the real module lazily and hands it out as `StemsModule`.
 *
 * Keep in sync with CONTRACTS.md. Once both branches are merged, `stemsApi.ts` can import the
 * module statically (see the note there) so the compiler checks it against this shape.
 */

export type StemName = 'drums' | 'bass' | 'other' | 'vocals' | 'guitar' | 'piano';

export interface StereoPcm {
  left: Float32Array;
  right: Float32Array;
}

/** Separated stems at 44.1 kHz (src/stems/separate.ts). */
export type Stems = Record<StemName, StereoPcm>;

/** src/stems/support.ts */
export interface StemSupport {
  ok: boolean;
  backend: 'webgpu' | 'wasm' | null;
  reason?: string;
  /** Estimated processing seconds per minute of audio on this device. */
  estSecondsPerMinute?: number;
}

/** src/stems/model.ts `modelInfo`. */
export interface ModelInfo {
  url: string;
  bytes: number;
  sha256?: string;
  /** Where the weights come from, e.g. "Hugging Face". */
  source: string;
  /** Licence status of the weights (unverified; the maintainer accepted the risk). */
  licenceNote: string;
}

/** Opaque handle from `ensureModel` (cached by the core). */
export type ModelHandle = unknown;

export interface StemInput {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

export interface SeparateProgress {
  done: number;
  total: number;
  etaSec: number;
}

/** src/stems/backing.ts `makeBacking` result: every stem except the guitar. */
export interface BackingPcm {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

export interface StemsModule {
  getStemSupport(): Promise<StemSupport>;
  modelInfo: ModelInfo;
  ensureModel(onProgress?: (p: { loaded: number; total: number }) => void, signal?: AbortSignal): Promise<ModelHandle>;
  deleteModel(): Promise<void>;
  separateStems(input: StemInput, onProgress?: (p: SeparateProgress) => void, signal?: AbortSignal): Promise<Stems>;
  makeBacking(stems: Stems): BackingPcm;
  /** Optional (core has it): separation that only keeps backing + guitar — a third of the memory. */
  separateBacking?(input: StemInput, onProgress?: (p: SeparateProgress) => void, signal?: AbortSignal): Promise<{ backing: BackingPcm; guitar: StereoPcm }>;
  encodeBacking(b: BackingPcm): Promise<Blob>;
  backingKey(songId: string): string;
}
