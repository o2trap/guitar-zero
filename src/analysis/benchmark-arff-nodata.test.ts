import { describe, expect, it } from 'vitest';
import { arffDataPreview, parseArff } from '../../scripts/benchmark/annotations';

// AAM v1.1.0 beatinfo files (seen in CI): header lines, then data rows with no @DATA marker.
const NO_DATA_MARKER = [
  "@RELATION 'Beat information of 0001'",
  "@ATTRIBUTE 'Start time in seconds' NUMERIC",
  "@ATTRIBUTE 'Bar count' NUMERIC",
  "@ATTRIBUTE 'Quarter count' NUMERIC",
  "@ATTRIBUTE 'Chord name' STRING",
  "0.0,1,1,'C:maj'",
  "0.5,1,2,'C:maj'",
  "1.0,1,3,'A:min'",
].join('\n');

describe('ARFF without an @DATA line', () => {
  it('reads the rows after the attributes as data', () => {
    const arff = parseArff(NO_DATA_MARKER);
    expect(arff.rows).toHaveLength(3);
    expect(arff.rows[2][3]).toBe('A:min');
    expect(arffDataPreview(NO_DATA_MARKER, 2)).toEqual(["0.0,1,1,'C:maj'", "0.5,1,2,'C:maj'"]);
  });
});
