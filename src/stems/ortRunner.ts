/**
 * Adapts an ONNX Runtime session (onnxruntime-web in the browser Worker, onnxruntime-node in the CI
 * smoke test — same JS API) to the pipeline's SegmentRunner.
 *
 * Contract of the htdemucs_6s export: input `mix` float32 [1, 2, 343980] (raw 44.1 kHz stereo
 * samples, planar), output `stems` float32 [1, 6, 2, 343980] in STEM_NAMES order.
 */
import type * as Ort from 'onnxruntime-web';
import type { SegmentRunner } from './pipeline';
import { SEGMENT_SAMPLES, STEM_NAMES } from './types';

export interface OrtLike {
  Tensor: typeof Ort.Tensor;
}

export function makeOrtRunner(ort: OrtLike, session: Ort.InferenceSession): SegmentRunner {
  const inName = session.inputNames[0];
  const outName = session.outputNames[0];
  const expected = STEM_NAMES.length * 2 * SEGMENT_SAMPLES;
  return async (mix) => {
    const input = new ort.Tensor('float32', mix, [1, 2, SEGMENT_SAMPLES]);
    const result = await session.run({ [inName]: input });
    const out = result[outName];
    if (!out) throw new Error(`Model has no output "${outName}"`);
    const dims = out.dims.join(', ');
    if (out.type !== 'float32' || dims !== `1, ${STEM_NAMES.length}, 2, ${SEGMENT_SAMPLES}`) {
      throw new Error(`Unexpected model output ${out.type} [${dims}] (expected float32 [1, ${STEM_NAMES.length}, 2, ${SEGMENT_SAMPLES}])`);
    }
    const data = (out.location === undefined || out.location === 'cpu' ? out.data : await out.getData(true)) as Float32Array;
    if (data.length !== expected) throw new Error(`Model output has ${data.length} values, expected ${expected}`);
    return data;
  };
}
