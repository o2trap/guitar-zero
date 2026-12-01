/**
 * The ONLY place the UI touches the stems core (`src/stems/**`, CONTRACTS.md "Stage 4").
 *
 * The core is loaded lazily (it pulls in onnxruntime-web) and may not exist in this build at all:
 * `import.meta.glob` resolves to an empty map when `src/stems/index.ts` is missing, so the app
 * still builds and "Full scan" says it's unavailable. When it exists, Vite bundles it as a lazy
 * chunk. Without an index, the four contract modules (support/model/separate/backing) are
 * assembled instead.
 *
 * After the stems core is merged, you may replace the glob with
 *   `const m: StemsModule = await import('../../stems/index');`
 * so the compiler checks the module against `stems-module.d.ts`.
 *
 * Dev/tests swap in a fake with `setStemsApi()` (see youtube/devMock.ts `?mock-stems`).
 */
import type { StemsModule } from './stems-module';

export type {
  BackingPcm,
  ModelHandle,
  ModelInfo,
  SeparateProgress,
  StemInput,
  StemName,
  StemSupport,
  Stems,
  StemsModule,
  StereoPcm,
} from './stems-module';

/** What the screens use. Same as the module shape. */
export type StemsApi = StemsModule;

export class StemsUnavailableError extends Error {
  constructor(message = 'Full scan is unavailable in this build.') {
    super(message);
    this.name = 'StemsUnavailableError';
  }
}

type Loader = () => Promise<unknown>;

const INDEX = import.meta.glob('../../stems/index.ts');
// The core is merged: type-check the real module against the UI's expected shape.
type AssertTrue<T extends true> = T;
export type StemsIndexMatchesContract = AssertTrue<typeof import('../../stems/index') extends StemsModule ? true : false>;
const PARTS = import.meta.glob(['../../stems/support.ts', '../../stems/model.ts', '../../stems/separate.ts', '../../stems/backing.ts']);

const REQUIRED: (keyof StemsModule)[] = ['getStemSupport', 'modelInfo', 'ensureModel', 'deleteModel', 'separateStems', 'makeBacking', 'encodeBacking', 'backingKey'];

function check(m: Record<string, unknown>): StemsModule {
  const missing = REQUIRED.filter((k) => m[k] === undefined);
  if (missing.length) throw new StemsUnavailableError(`Full scan is unavailable in this build (stems module lacks ${missing.join(', ')}).`);
  return m as unknown as StemsModule;
}

async function loadReal(index: Record<string, Loader>, parts: Record<string, Loader>): Promise<StemsModule> {
  const idx = Object.values(index)[0];
  if (idx) return check((await idx()) as Record<string, unknown>);
  const loaders = Object.values(parts);
  if (loaders.length < 4) throw new StemsUnavailableError();
  const mods = (await Promise.all(loaders.map((l) => l()))) as Record<string, unknown>[];
  return check(Object.assign({}, ...mods) as Record<string, unknown>);
}

let override: StemsApi | null = null;
let cached: Promise<StemsApi> | null = null;

/**
 * Load the stems core once. Rejects with `StemsUnavailableError` when this build has none (or it
 * failed to load: the next call retries).
 */
export function loadStemsApi(): Promise<StemsApi> {
  if (override) return Promise.resolve(override);
  if (!cached) {
    cached = loadReal(INDEX, PARTS).catch((err: unknown) => {
      cached = null;
      if (err instanceof StemsUnavailableError) throw err;
      throw new StemsUnavailableError(`Full scan couldn't load (${err instanceof Error ? err.message : String(err)}).`);
    });
  }
  return cached;
}

/** True when this build contains the stems core (or a dev/test fake is installed). */
export function stemsBuilt(): boolean {
  return !!override || Object.keys(INDEX).length > 0 || Object.keys(PARTS).length >= 4;
}

/** Dev/test only: use a fake stems API (null restores the real one). */
export function setStemsApi(api: StemsApi | null): void {
  override = api;
  cached = null;
}

/** Exposed for tests. */
export const __test = { loadReal };
