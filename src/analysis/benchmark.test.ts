/**
 * Offline tests for the real-audio chord benchmark helpers (scripts/benchmark/*.ts). The benchmark
 * itself downloads datasets and only runs in CI (.github/workflows/benchmark.yml).
 */
import { describe, expect, it } from 'vitest';
import jamsText from '../../scripts/benchmark/fixtures/guitarset-tiny.jams?raw';
import recordFixture from '../../scripts/benchmark/fixtures/zenodo-record.json';
import aamBeatinfo from '../../scripts/benchmark/fixtures/aam-beatinfo.arff?raw';
import aamSegments from '../../scripts/benchmark/fixtures/aam-segments.arff?raw';
import aamOnsets from '../../scripts/benchmark/fixtures/aam-onsets.arff?raw';
import aamBeatinfoCi from '../../scripts/benchmark/fixtures/aam-beatinfo-ci.arff?raw';
import { parseEvalLabel, parseLab, type Wcsr } from './evalMetrics';
import {
  arffDataPreview,
  BEGIN_MARKER,
  compactSong,
  END_MARKER,
  extractFeatureBlocks,
  parseGuitarSetId,
  quantizeChroma,
  quantizeLogLik,
  wrapLines,
  arffHeaderLines,
  arffToSegments,
  parseArffDataLine,
  splitCsvLine,
  assertLicense,
  chordsFromAnnotationFiles,
  fileKind,
  findArffChordColumns,
  mergeSameLabel,
  normalizeChordLabel,
  UNNEEDED_ARCHIVE_RE,
  auditLabels,
  checkMinMajmin,
  crc32,
  delimitedToSegments,
  extractEntries,
  harteToVocab,
  listZip,
  matchGuitarSet,
  matchNumberedTracks,
  parseArff,
  parseChordAnnotation,
  parseHarte,
  parseJamsChords,
  parseThreshold,
  parseZenodoRecord,
  pickGuitarSetArchives,
  pickGuitarSetChords,
  planRanges,
  recordFingerprint,
  renderMarkdown,
  seededSample,
  segmentsToLab,
  segmentsToVocab,
  summarize,
  trackIdOf,
  type SongResult,
  type ZipEntry,
} from '../../scripts/benchmark';

describe('benchmark: Harte -> game vocabulary', () => {
  it('keeps the five vocabulary qualities and N', () => {
    expect(harteToVocab('C:maj')).toBe('C');
    expect(harteToVocab('A:min')).toBe('Am');
    expect(harteToVocab('G:7')).toBe('G7');
    expect(harteToVocab('Eb:maj7')).toBe('D#maj7');
    expect(harteToVocab('B:min7')).toBe('Bm7');
    expect(harteToVocab('N')).toBe('N');
  });

  it('reduces other qualities with the chord-sheet rules', () => {
    expect(harteToVocab('B:dim')).toBe('Bm');
    expect(harteToVocab('B:hdim7')).toBe('Bm7');
    expect(harteToVocab('C#:dim7')).toBe('C#m');
    expect(harteToVocab('F:aug')).toBe('F');
    expect(harteToVocab('D:sus4')).toBe('D');
    expect(harteToVocab('D:sus2')).toBe('D');
    expect(harteToVocab('G:9')).toBe('G7');
    expect(harteToVocab('G:13')).toBe('G7');
    expect(harteToVocab('C:maj9')).toBe('Cmaj7');
    expect(harteToVocab('A:min9')).toBe('Am7');
    expect(harteToVocab('A:min11')).toBe('Am7');
    expect(harteToVocab('C:maj6')).toBe('C');
    expect(harteToVocab('A:min6')).toBe('Am');
    expect(harteToVocab('A:minmaj7')).toBe('Am');
    expect(harteToVocab('E:5')).toBe('E');
    expect(harteToVocab('E:1')).toBe('E');
  });

  it('drops basses and added degrees, reads degree lists, flats and double accidentals', () => {
    expect(harteToVocab('C:maj/3')).toBe('C');
    expect(harteToVocab('G/5')).toBe('G');
    expect(harteToVocab('Bb:7(b9)')).toBe('A#7');
    expect(harteToVocab('C:(1,b3,5)')).toBe('Cm');
    expect(harteToVocab('C:(1,3,5,b7)')).toBe('C7');
    expect(harteToVocab('C:(1,b3,b5)')).toBe('Cm');
    expect(harteToVocab('Cb:maj')).toBe('B');
    expect(harteToVocab('Dbb:min')).toBe('Cm');
    expect(parseHarte('A:min7/b3')).toEqual({ root: 9, shorthand: 'min7', degrees: [], bass: 'b3' });
  });

  it('accepts plain chord symbols and rejects X / garbage', () => {
    expect(harteToVocab('Am7')).toBe('Am7');
    expect(harteToVocab('Bb')).toBe('A#');
    expect(harteToVocab('X')).toBeNull();
    expect(harteToVocab('C:weird')).toBeNull();
    expect(harteToVocab('hello')).toBeNull();
  });
});

describe('benchmark: JAMS -> .lab', () => {
  it('reads both GuitarSet chord annotations and picks performed vs lead sheet by position', () => {
    const j = parseJamsChords(jamsText);
    expect(j.duration).toBe(8);
    expect(j.namespaces).toEqual(['beat_position', 'chord', 'chord', 'key_mode']);
    expect(j.chords).toHaveLength(2);
    const pick = pickGuitarSetChords(j);
    expect(pick.rule).toBe('position');
    expect(pick.leadsheet.segments.map((s) => s.label)).toEqual(['Eb:maj7', 'C:min7', 'F:7', 'Bb:7(b9)']);
    expect(pick.performed.segments.at(-1)).toEqual({ start: 7.5, end: 8, label: 'N' });
  });

  it('uses annotation metadata when it names the two versions', () => {
    const doc = JSON.parse(jamsText);
    const [a, b] = doc.annotations.filter((x: { namespace: string }) => x.namespace === 'chord');
    a.annotation_metadata.data_source = 'inferred from the transcription';
    b.annotation_metadata.data_source = 'lead sheet';
    const pick = pickGuitarSetChords(parseJamsChords(JSON.stringify(doc)));
    expect(pick.rule).toBe('metadata');
    expect(pick.performed.index).toBe(0);
    expect(pick.leadsheet.index).toBe(1);
  });

  it('fails loudly when the chord annotations are not the expected pair', () => {
    const doc = JSON.parse(jamsText);
    doc.annotations = doc.annotations.filter((x: { namespace: string }, i: number) => x.namespace !== 'chord' || i === 1);
    expect(() => pickGuitarSetChords(parseJamsChords(JSON.stringify(doc)), 'x.jams')).toThrow(/x\.jams: expected exactly 2 "chord" annotations.*found 1.*beat_position, chord, key_mode/);
  });

  it('accepts the dict-of-arrays JAMS data layout', () => {
    const doc = { annotations: [{ namespace: 'chord', data: { time: [0, 1], duration: [1, 1], value: ['C:maj', 'G:7'], confidence: [1, 1] } }] };
    expect(parseJamsChords(JSON.stringify(doc)).chords[0].segments).toEqual([
      { start: 0, end: 1, label: 'C:maj' },
      { start: 1, end: 2, label: 'G:7' },
    ]);
  });

  it('round-trips through .lab and maps to the vocabulary', () => {
    const segs = pickGuitarSetChords(parseJamsChords(jamsText)).leadsheet.segments;
    const lab = segmentsToLab(segs);
    expect(lab.split('\n')[0]).toBe('0.000\t2.000\tEb:maj7');
    expect(parseLab(lab)).toEqual(segs);
    expect(segmentsToVocab(segs).map((s) => s.label)).toEqual(['D#maj7', 'Cm7', 'F7', 'A#7']);
    expect(segmentsToVocab([{ start: 0, end: 1, label: 'X' }])[0].label).toBe('X');
  });

  it('audits how much reference time each metric can score', () => {
    const a = auditLabels(
      [
        { start: 0, end: 1, label: 'N' },
        { start: 1, end: 3, label: 'C:maj' },
        { start: 3, end: 4, label: 'D:sus4' },
        { start: 4, end: 5, label: 'X' },
      ],
      parseEvalLabel,
    );
    expect(a).toMatchObject({ total: 5, noChord: 1, excludedMajmin: 2, unparseable: 1, unparseableExamples: ['X'] });
  });
});

describe('benchmark: AAM header-driven chords', () => {
  it('turns a per-beat table with a chord column into merged chord segments', () => {
    expect(arffHeaderLines(aamBeatinfo)).toEqual([
      "@RELATION 'Beat info'",
      "@ATTRIBUTE 'Onset Time (s)' NUMERIC",
      "@ATTRIBUTE 'Bar' NUMERIC",
      "@ATTRIBUTE 'Beat Position' NUMERIC",
      "@ATTRIBUTE 'Chord' STRING",
    ]);
    const cols = findArffChordColumns(parseArff(aamBeatinfo), true);
    expect(cols).toMatchObject({ start: 0, label: 3, end: -1, dur: -1 });
    expect(arffToSegments(parseArff(aamBeatinfo), 'b', true)).toEqual([
      { start: 0, end: 2, label: 'C:maj' },
      { start: 2, end: 3, label: 'A:min' },
      { start: 3, end: 3.5, label: 'F:maj7' },
      { start: 3.5, end: 4, label: 'G:7' },
    ]);
  });

  it('reads the beatinfo layout seen in CI (uppercase, single quotes, CRLF, comments, ?)', () => {
    const expected = [
      { start: 0, end: 2, label: 'C:maj' },
      { start: 2, end: 3, label: 'A:min' },
      { start: 3, end: 3.5, label: 'F:maj7' },
      { start: 3.5, end: 4, label: 'G:7' },
    ];
    const arff = parseArff(aamBeatinfoCi);
    expect(arff.relation).toBe('Beat information of 0001');
    expect(arff.attributes.map((a) => a.name)).toEqual(['Start time in seconds', 'Bar count', 'Quarter count', 'Chord name']);
    expect(arff.dataLineCount).toBe(8);
    expect(arff.rows[1]).toEqual(['0.5', '1', '2', 'C:maj']);
    expect(arffToSegments(arff, 'ci', true)).toEqual(expected);
    expect(chordsFromAnnotationFiles([{ name: '0001_beatinfo.arff', text: aamBeatinfoCi }]).columns).toBe(
      'time=Start time in seconds end=- dur=- chord=Chord name',
    );
    expect(arffDataPreview(aamBeatinfoCi, 2)).toEqual(["0.0,1,1,'C:maj'", "0.5, 1, 2, 'C:maj'"]);
    // Same file with CRLF forced (in case git normalised the fixture), CR-only and LF-only endings, and a BOM.
    const lf = aamBeatinfoCi.replace(/\r\n/g, '\n');
    for (const variant of [lf.replace(/\n/g, '\r\n'), lf.replace(/\n/g, '\r'), lf, `\uFEFF${lf}`]) {
      expect(arffToSegments(parseArff(variant), 'v', true)).toEqual(expected);
    }
  });

  it('reads sparse, tab/space-separated and inline @DATA rows, and doubled quotes', () => {
    expect(parseArffDataLine("{0 1.5, 3 'C:maj'}", 4)).toEqual(['1.5', '0', '0', 'C:maj']);
    expect(parseArffDataLine("1.5\t1\t2\t'C:maj'", 4)).toEqual(['1.5', '1', '2', 'C:maj']);
    expect(parseArffDataLine("1.5 1 2 'C maj'", 4)).toEqual(['1.5', '1', '2', 'C maj']);
    expect(splitCsvLine("1,'it''s',\"a\\\"b\"")).toEqual(['1', "it's", 'a"b']);
    const inline = parseArff("@relation x\n@attribute t numeric\n@attribute chord string\n@data 0,'C'\n1,'G'\n");
    expect(arffToSegments(inline, 'i', true)).toEqual([
      { start: 0, end: 1, label: 'C' },
      { start: 1, end: 2, label: 'G' },
    ]);
  });

  it('explains unusable rows with the raw @DATA lines', () => {
    const bad = parseArff("@RELATION r\n@ATTRIBUTE 'Start time in seconds' NUMERIC\n@ATTRIBUTE 'Chord name' STRING\n@DATA\nabc,'C:maj'\n");
    expect(() => arffToSegments(bad, 'b.arff', true)).toThrow(
      /no usable rows \(1 without a numeric time in "Start time in seconds"\(#0\), 0 without a label in "Chord name"\(#1\)\).*1 @DATA lines.*first raw lines: "abc,'C:maj'"/,
    );
  });

  it('reads a segment table with start + duration and "C_maj"-style names', () => {
    expect(arffToSegments(parseArff(aamSegments), 's', true)).toEqual([
      { start: 0, end: 2, label: 'C:maj' },
      { start: 2, end: 3, label: 'A:min' },
      { start: 3, end: 3.5, label: 'F:maj7' },
      { start: 3.5, end: 4, label: 'G:7' },
    ]);
  });

  it('picks the file whose header has a chord attribute', () => {
    const fromBeats = chordsFromAnnotationFiles([
      { name: '0001_onsets.arff', text: aamOnsets },
      { name: '0001_beatinfo.arff', text: aamBeatinfo },
      { name: '0001_segments.arff', text: aamSegments },
    ]);
    expect(fromBeats.file).toBe('0001_beatinfo.arff');
    expect(fromBeats.columns).toBe('time=Onset Time (s) end=- dur=- chord=Chord');
    expect(fromBeats.segments).toHaveLength(4);
    const fromSegments = chordsFromAnnotationFiles([
      { name: '0001_onsets.arff', text: aamOnsets },
      { name: '0001_segments.arff', text: aamSegments },
    ]);
    expect(fromSegments.columns).toBe('time=Start end=- dur=Duration chord=ChordName');
  });

  it('prints every header when no file has chords', () => {
    expect(() => chordsFromAnnotationFiles([{ name: '0001_onsets.arff', text: aamOnsets }], 'AAM track 0001')).toThrow(
      /AAM track 0001: no annotation file has a chord attribute. Headers:\n {2}0001_onsets\.arff: @RELATION onsets \| @ATTRIBUTE 'Onset Time' NUMERIC \| @ATTRIBUTE Instrument STRING/,
    );
  });

  it('normalises separators and merges repeated labels', () => {
    expect(normalizeChordLabel('C_maj')).toBe('C:maj');
    expect(normalizeChordLabel('bb min7')).toBe('Bb:min7');
    expect(normalizeChordLabel('A:min')).toBe('A:min');
    expect(normalizeChordLabel('N')).toBe('N');
    expect(harteToVocab('C:major')).toBe('C');
    expect(mergeSameLabel([
      { start: 0, end: 1, label: 'C' },
      { start: 1, end: 2, label: 'C' },
      { start: 2.5, end: 3, label: 'C' },
    ])).toEqual([
      { start: 0, end: 2, label: 'C' },
      { start: 2.5, end: 3, label: 'C' },
    ]);
  });
});

describe('benchmark: other annotation formats', () => {
  it('reads ARFF with start-only rows (ends from the next start)', () => {
    const arff = parseArff(`% AMUSE-style\n@RELATION 'chords'\n@ATTRIBUTE 'Start Time' NUMERIC\n@ATTRIBUTE Chord STRING\n@DATA\n0.0,'C:maj'\n2.0,'A:min'\n4.0,'F:maj'\n`);
    expect(arff.attributes).toEqual([
      { name: 'Start Time', type: 'numeric' },
      { name: 'Chord', type: 'string' },
    ]);
    expect(arffToSegments(arff)).toEqual([
      { start: 0, end: 2, label: 'C:maj' },
      { start: 2, end: 4, label: 'A:min' },
      { start: 4, end: 6, label: 'F:maj' },
    ]);
  });

  it('reads ARFF with start/end and with separate root/type columns', () => {
    const se = parseArff('@relation c\n@attribute onset numeric\n@attribute offset numeric\n@attribute label {C,G}\n@data\n0,1.5,C\n1.5,3,G\n');
    expect(arffToSegments(se)).toEqual([
      { start: 0, end: 1.5, label: 'C' },
      { start: 1.5, end: 3, label: 'G' },
    ]);
    const rt = parseArff('@relation c\n@attribute time numeric\n@attribute duration numeric\n@attribute root string\n@attribute type string\n@data\n0,2,"D","min"\n');
    expect(arffToSegments(rt)).toEqual([{ start: 0, end: 2, label: 'D:min' }]);
  });

  it('explains what it found when ARFF columns are not recognised', () => {
    const bad = parseArff('@relation beats\n@attribute bar string\n@data\nx\n');
    expect(() => arffToSegments(bad, 'b.arff')).toThrow(/b\.arff: relation "beats", attributes \[bar:string\]/);
  });

  it('reads .lab, CSV and start-label text', () => {
    expect(delimitedToSegments('0 1 C:maj\n1 2 G')).toEqual([
      { start: 0, end: 1, label: 'C:maj' },
      { start: 1, end: 2, label: 'G' },
    ]);
    expect(delimitedToSegments('start,end,chord\n0,1.5,"A:min"\n1.5,3,"E:7"\n')).toEqual([
      { start: 0, end: 1.5, label: 'A:min' },
      { start: 1.5, end: 3, label: 'E:7' },
    ]);
    expect(delimitedToSegments('0.0\tC\n2.0\tG\n')).toEqual([
      { start: 0, end: 2, label: 'C' },
      { start: 2, end: 4, label: 'G' },
    ]);
    expect(parseChordAnnotation('0001_chords.txt', '0 1 C:maj\n')).toHaveLength(1);
    expect(() => parseChordAnnotation('0001_chords.txt', 'nothing useful here')).toThrow(/no chord segments found. First lines: nothing useful/);
  });
});

const W = (root: number, majmin: number, sevenths: number, seconds: number): Wcsr => ({
  root,
  majmin,
  sevenths,
  totals: { root: seconds, majmin: seconds, sevenths: seconds },
});

describe('benchmark: summary and thresholds', () => {
  const results: SongResult[] = [
    { id: 'a', duration: 100, wcsr: W(0.95, 0.9, 0.8, 100), wcsrVocab: W(0.95, 0.88, 0.8, 100), extra: { leadsheet: W(0.9, 0.85, 0.7, 100) }, analysisMs: 6000, nEst: 10, nRef: 10 },
    { id: 'b', duration: 50, wcsr: W(0.8, 0.8, 0.6, 50), wcsrVocab: W(0.8, 0.8, 0.6, 50), analysisMs: 3000 },
    { id: 'c', duration: 50, wcsr: W(0.6, 0.55, 0.4, 50), wcsrVocab: W(0.6, 0.5, 0.4, 50), analysisMs: 3000 },
    { id: 'd', duration: 100, wcsr: W(0.3, 0.2, 0.1, 100), wcsrVocab: W(0.3, 0.2, 0.1, 100), analysisMs: 6000 },
    { id: 'silent', duration: 10, wcsr: { root: 1, majmin: 0, sevenths: 0, totals: { root: 10, majmin: 0, sevenths: 0 } }, analysisMs: 600 },
    { id: 'broken', duration: 0, error: 'ffmpeg failed' },
  ];

  it('computes weighted and per-song WCSR and "songs accurate" shares', () => {
    const s = summarize(results);
    expect(s).toMatchObject({ songs: 6, evaluated: 4, errors: 1, notEvaluable: 1, audioSeconds: 310 });
    expect(s.weighted.majmin).toBeCloseTo((90 + 40 + 27.5 + 20) / 300, 6);
    expect(s.mean.majmin).toBeCloseTo((0.9 + 0.8 + 0.55 + 0.2) / 4, 6);
    expect(s.medianMajmin).toBeCloseTo((0.8 + 0.55) / 2, 6);
    expect(s.atLeast).toEqual([
      { threshold: 0.8, count: 2, fraction: 0.5 },
      { threshold: 0.7, count: 2, fraction: 0.5 },
      { threshold: 0.5, count: 3, fraction: 0.75 },
    ]);
    expect(s.worst.map((r) => r.id)).toEqual(['d', 'c', 'b', 'a']);
    expect(s.extraWeightedMajmin.leadsheet).toBeCloseTo(0.85, 6);
    expect(s.weightedVocabMajmin).toBeCloseTo((88 + 40 + 25 + 20) / 300, 6);
    expect(s.msPerAudioMinute).toBeCloseTo(18600 / (310 / 60), 6);
  });

  it('parses BENCH_MIN_MAJMIN as a fraction or a percentage', () => {
    expect(parseThreshold(undefined)).toBeNull();
    expect(parseThreshold('')).toBeNull();
    expect(parseThreshold('0.6')).toBe(0.6);
    expect(parseThreshold('60')).toBe(0.6);
    expect(parseThreshold('60%')).toBe(0.6);
    expect(parseThreshold('1')).toBe(1);
    expect(() => parseThreshold('abc')).toThrow(/BENCH_MIN_MAJMIN/);
    expect(() => parseThreshold('150')).toThrow(/at most 100%/);
  });

  it('gates only when a minimum is set', () => {
    const s = summarize(results);
    expect(checkMinMajmin(s, null).ok).toBe(true);
    expect(checkMinMajmin(s, 0.5)).toMatchObject({ ok: true });
    expect(checkMinMajmin(s, 0.7)).toMatchObject({ ok: false, message: expect.stringContaining('FAIL') });
  });

  it('renders the Markdown summary', () => {
    const s = summarize(results);
    const md = renderMarkdown(s, results, {
      title: 'Chord benchmark — test',
      datasetLine: 'Test set, CC-BY-4.0',
      analyserLine: 'ANALYSIS_VERSION 2',
      primaryReference: 'test chords',
      wallSeconds: 75,
      downloadSeconds: 10,
      jobs: 4,
      gate: checkMinMajmin(s, null),
      warnings: ['one warning'],
    });
    expect(md).toContain('## Chord benchmark — test');
    expect(md).toContain('| ≥ 80% | 2 / 4 | **50.0%** |');
    expect(md).toContain('| ≥ 50% | 3 / 4 | **75.0%** |');
    expect(md).toContain('**1 failed**');
    expect(md).toContain('`broken`: ffmpeg failed');
    expect(md).toContain('majmin against leadsheet: 85.0%');
    expect(md).toContain('Runtime: 1m15s total');
    expect(md).toContain('one warning');
  });
});

describe('benchmark: Zenodo records and dataset layout', () => {
  it('parses the legacy record layout', () => {
    const rec = parseZenodoRecord(recordFixture);
    expect(rec).toMatchObject({ id: '3371780', title: 'GuitarSet', version: '1.1.0', doi: '10.5281/zenodo.3371780', licenses: ['cc-by-4.0'] });
    expect(rec.creators).toEqual(['Xi, Qingyang', 'Bittner, Rachel']);
    expect(rec.files.map((f) => f.key)).toEqual(['annotation.zip', 'audio_hex-pickup_debleeded.zip', 'audio_mono-mic.zip', 'audio_mono-pickup_mix.zip']);
    expect(rec.files[0]).toEqual({
      key: 'annotation.zip',
      size: 39000000,
      md5: 'fedcba9876543210fedcba9876543210',
      url: 'https://zenodo.org/api/records/3371780/files/annotation.zip/content',
    });
    expect(assertLicense(rec, ['cc-by-4.0'])).toBe('cc-by-4.0');
    expect(rec.declaredFileCount).toBeNull();
    expect(recordFingerprint(rec)).toBe(recordFingerprint(parseZenodoRecord(JSON.parse(JSON.stringify(recordFixture)))));
  });

  it('parses the InvenioRDM layout and builds missing download links', () => {
    const rec = parseZenodoRecord(
      {
        id: '5794629',
        pids: { doi: { identifier: '10.5281/zenodo.5794629' } },
        metadata: { title: 'AAM', rights: [{ id: 'CC-BY-4.0', title: { en: 'Creative Commons Attribution 4.0 International' } }], creators: [{ person_or_org: { name: 'Ostermann, Fabian' } }] },
        files: { count: 2, entries: { 'a b.zip': { key: 'a b.zip', size: 10, checksum: 'md5:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } } },
      },
      'http://localhost:9/api/',
    );
    expect(rec).toMatchObject({ id: '5794629', doi: '10.5281/zenodo.5794629', licenses: ['cc-by-4.0'], creators: ['Ostermann, Fabian'] });
    expect(rec.licenseTitles).toEqual(['Creative Commons Attribution 4.0 International']);
    expect(rec.declaredFileCount).toBe(2); // truncated inline list: run.mjs then asks the files endpoint
    expect(rec.files).toEqual([{ key: 'a b.zip', size: 10, md5: 'a'.repeat(32), url: 'http://localhost:9/api/records/5794629/files/a%20b.zip/content' }]);
  });

  it('refuses records without an allowed licence and explains why', () => {
    const rec = parseZenodoRecord({ ...recordFixture, metadata: { ...recordFixture.metadata, license: { id: 'cc-by-nc-4.0' } } });
    expect(() => assertLicense(rec, ['cc-by-4.0'])).toThrow(/licence is \[cc-by-nc-4\.0\].*only uses \[cc-by-4\.0\]/);
    expect(() => parseZenodoRecord({ hits: [] })).toThrow(/top-level keys: hits/);
  });

  it('finds the GuitarSet archives, or lists what the record holds', () => {
    const rec = parseZenodoRecord(recordFixture);
    expect(pickGuitarSetArchives(rec.files, 'mic', rec.id)).toMatchObject({ annotations: { key: 'annotation.zip' }, audio: { key: 'audio_mono-mic.zip' } });
    expect(pickGuitarSetArchives(rec.files, 'mix', rec.id).audio.key).toBe('audio_mono-pickup_mix.zip');
    const noAnn = rec.files.filter((f) => f.key !== 'annotation.zip');
    expect(() => pickGuitarSetArchives(noAnn, 'mic', rec.id)).toThrow(/GuitarSet annotations: no file matching.*Files found:\n {2}- audio_hex-pickup_debleeded\.zip/s);
  });

  it('pairs GuitarSet comping takes with their audio', () => {
    const pairs = matchGuitarSet(
      ['annotation/00_BN1-129-Eb_comp.jams', 'annotation/00_BN1-129-Eb_solo.jams', 'annotation/05_SS3-98-C_comp.jams', '__MACOSX/annotation/._00_BN1-129-Eb_comp.jams'],
      ['audio_mono-mic/00_BN1-129-Eb_comp_mic.wav', 'audio_mono-mic/00_BN1-129-Eb_solo_mic.wav', 'audio_mono-mic/05_SS3-98-C_comp_mic.wav'],
    );
    expect(pairs).toEqual([
      { id: '00_BN1-129-Eb_comp', annotation: 'annotation/00_BN1-129-Eb_comp.jams', audio: 'audio_mono-mic/00_BN1-129-Eb_comp_mic.wav' },
      { id: '05_SS3-98-C_comp', annotation: 'annotation/05_SS3-98-C_comp.jams', audio: 'audio_mono-mic/05_SS3-98-C_comp_mic.wav' },
    ]);
    expect(() => matchGuitarSet(['a/x.jams'], ['b/y.wav'])).toThrow(/\.jams files \(1\): a\/x\.jams\n {2}audio files \(1\): b\/y\.wav/);
  });

  it('pairs numbered mixes with all their annotation files (AAM layout) and explains failures', () => {
    expect(trackIdOf('AAM/0001_mix.flac')).toBe('0001');
    expect(trackIdOf('annotations/0042/chords.arff')).toBe('0042');
    expect(trackIdOf('readme.txt')).toBeNull();
    const tracks = matchNumberedTracks([
      { path: '0001_mix.flac', source: '0001-1000-audio-mixes.zip' },
      { path: '0002_mix.flac', source: '0001-1000-audio-mixes.zip' },
      { path: '0001_segments.arff', source: '0001-1000-annotations-v1.1.0.zip' },
      { path: '0001_beatinfo.arff', source: '0001-1000-annotations-v1.1.0.zip' },
      { path: '0001_onsets.arff', source: '0001-1000-annotations-v1.1.0.zip' },
      { path: '0003_beatinfo.arff', source: '0001-1000-annotations-v1.1.0.zip' },
    ]);
    expect(tracks).toHaveLength(1);
    expect(tracks[0].id).toBe('0001');
    expect(tracks[0].audio.path).toBe('0001_mix.flac');
    expect(tracks[0].annotations.map((c) => c.path)).toEqual(['0001_beatinfo.arff', '0001_onsets.arff', '0001_segments.arff']);
    // A file named "chord" goes first.
    const withChord = matchNumberedTracks([
      { path: 'm/0001_mix.flac', source: 'a' },
      { path: 'x/0001_beatinfo.arff', source: 'a' },
      { path: 'x/0001_chords.lab', source: 'a' },
    ]);
    expect(withChord[0].annotations[0].path).toBe('x/0001_chords.lab');
    expect(() => matchNumberedTracks([{ path: 'x/0001.flac', source: 'a.zip' }, { path: 'x/0002_key.arff', source: 'a.zip' }])).toThrow(
      /found 1 mix audio files \(1 track ids\) and 1 numbered annotation files \(1 track ids\) but no track has both.*by extension: flac=1, arff=1/s,
    );
  });

  it('skips archives the benchmark does not need', () => {
    expect(['0001-1000-midis.zip', '0001-1000-audio-multitracks.zip', 'stems.zip'].every((k) => UNNEEDED_ARCHIVE_RE.test(k))).toBe(true);
    expect(['0001-1000-annotations-v1.1.0.zip', '0001-1000-audio-mixes.zip', 'info.zip'].some((k) => UNNEEDED_ARCHIVE_RE.test(k))).toBe(false);
    expect(fileKind('AAM/0042_beatinfo.arff')).toBe('#_beatinfo.arff');
  });

  it('draws the same seeded subset every time', () => {
    const ids = Array.from({ length: 50 }, (_, i) => String(i).padStart(4, '0'));
    const a = seededSample(ids, 10, 7, (x) => x);
    expect(a).toHaveLength(10);
    expect(seededSample([...ids].reverse(), 10, 7, (x) => x)).toEqual(a);
    expect(seededSample(ids, 10, 8, (x) => x)).not.toEqual(a);
    expect(seededSample(ids, 0, 7, (x) => x)).toEqual(ids);
    expect([...a].sort()).toEqual(a);
  });
});

/** A stored (uncompressed) zip archive, for exercising the reader. */
function buildZip(files: Array<{ name: string; data: Uint8Array }>, comment = ''): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, f.data.length, true);
    lv.setUint32(22, f.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, f.data.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cd.set(name, 46);
    parts.push(local, f.data);
    central.push(cd);
    offset += local.length + f.data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const c = enc.encode(comment);
  const eocd = new Uint8Array(22 + c.length);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, c.length, true);
  eocd.set(c, 22);
  const all = [...parts, ...central, eocd];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of all) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

describe('benchmark: zip reader', () => {
  const enc = new TextEncoder();
  const files = [
    { name: 'annotation/00_BN1-129-Eb_comp.jams', data: enc.encode(jamsText) },
    { name: 'annotation/', data: new Uint8Array(0) },
    { name: 'audio/00_BN1-129-Eb_comp_mic.wav', data: Uint8Array.from({ length: 5000 }, (_, i) => (i * 31) & 0xff) },
  ];
  const zip = buildZip(files, 'archive comment');
  const reads: Array<[number, number]> = [];
  const read = async (s: number, e: number) => {
    reads.push([s, e]);
    return zip.slice(s, e);
  };
  const noInflate = () => {
    throw new Error('not deflated');
  };

  it('computes CRC-32', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926);
  });

  it('lists members and extracts them with verified CRCs', async () => {
    const entries = await listZip(read, zip.length);
    expect(entries.map((e) => e.name)).toEqual(files.map((f) => f.name));
    const got = new Map<string, Uint8Array>();
    await extractEntries(read, zip.length, [entries[2], entries[0]], noInflate, (e, d) => {
      got.set(e.name, d);
    });
    expect(new TextDecoder().decode(got.get(files[0].name))).toBe(jamsText);
    expect(got.get(files[2].name)).toEqual(files[2].data);
  });

  it('detects corrupt data', async () => {
    const entries = await listZip(read, zip.length);
    const bad: ZipEntry = { ...entries[2], crc32: (entries[2].crc32 ^ 1) >>> 0 };
    await expect(extractEntries(read, zip.length, [bad], noInflate, () => {})).rejects.toThrow(/CRC-32 mismatch/);
    await expect(listZip(async (s, e) => new Uint8Array(e - s), 100)).rejects.toThrow(/end-of-central-directory record not found/);
  });

  it('groups nearby members into one range read', () => {
    const e = (off: number, size: number): ZipEntry => ({ name: String(off), method: 0, flags: 0, crc32: 0, compressedSize: size, size, localHeaderOffset: off, headerHint: 10 });
    const groups = planRanges([e(0, 100), e(2000, 100), e(10_000_000, 100)], 20_000_000, 1 << 20);
    expect(groups.map((g) => g.entries.length)).toEqual([2, 1]);
    expect(groups[0].start).toBe(0);
  });
});

describe('benchmark: feature dump', () => {
  it('quantises chroma per frame to 0..255 with the frame max kept', () => {
    const m = new Float32Array(24);
    m[0] = 2;
    m[4] = 1;
    const q = quantizeChroma(m, 2);
    expect(q.max).toEqual([2, 0]);
    expect(q.q.slice(0, 5)).toEqual([255, 0, 0, 0, 128]);
    expect(q.q.slice(12)).toEqual(new Array(12).fill(0));
  });

  it('quantises log-likelihoods relative to the frame max (int16 steps)', () => {
    const q = quantizeLogLik(Float32Array.from([-1, -2, -1.5, 0, -50, -5000]), 2, 3);
    expect(q.max).toEqual([-1, 0]);
    expect(q.q).toEqual([0, -20, -10, 0, -1000, -32767]);
  });

  it('builds a compact song record with references and decoded labels', () => {
    const vocab = ['N', 'C', 'Cm'];
    const song = compactSong({
      id: '00_BN1-129-Eb_comp',
      meta: parseGuitarSetId('00_BN1-129-Eb_comp'),
      duration: 2.00049,
      beat: { bpm: 120.123, beats: [0, 0.5, 1, 1.5], confidence: 0.81234 },
      scores: {
        frames: [
          { start: 0, end: 1 },
          { start: 1, end: 2 },
        ],
        vocab,
        logLik: Float32Array.from([-3, -1, -2, 0, -50, -50]),
        key: { tonic: 3, minor: false, strength: 0.5 },
        features: {
          treble: new Float32Array(24).fill(0.5),
          bass: new Float32Array(24),
          rms: Float32Array.from([0.1234567, 0]),
          silent: Uint8Array.from([0, 1]),
          salience: Float32Array.from([1.234, 0]),
          labels: ['C', 'N'],
        },
      },
      chords: [{ time: 0, duration: 1, chord: 'C' }],
      references: { performed: [{ start: 0, end: 2, label: 'C:maj' }], leadsheet: [{ start: 0, end: 2, label: 'C:maj7' }] },
      wcsr: { root: 0.5, majmin: 0.5, sevenths: 0.25 },
    });
    expect(song).toMatchObject({
      id: '00_BN1-129-Eb_comp',
      meta: { player: '00', style: 'BN', progression: 1, tempo: 129, key: 'Eb', mode: 'comp' },
      duration: 2,
      bpm: 120.12,
      beatConfidence: 0.812,
      bounds: [0, 1, 2],
      silent: [0, 1],
      salience: [1.23, 0],
      rms: [0.1235, 0],
      tMax: [0.5, 0.5],
      bMax: [0, 0],
      llMax: [-1, 0],
      ll: [-40, 0, -20, 0, -1000, -1000],
      decoded: [1, 0],
      chords: [[0, 1, 'C']],
      refs: { performed: [[0, 2, 'C:maj']], leadsheet: [[0, 2, 'C:maj7']] },
      vocab,
    });
    expect(parseGuitarSetId('0001')).toBeUndefined();
  });

  it('round-trips through wrapped log lines with Actions timestamps', () => {
    const payload = 'QUJD'.repeat(2500); // 10000 chars
    const lines = [BEGIN_MARKER('guitarset'), ...wrapLines(payload, 4000), END_MARKER];
    expect(lines.slice(1, -1).map((l) => l.length)).toEqual([4000, 4000, 2000]);
    const log = ['2026-11-30T22:10:00.0000000Z ##[group]Run node scripts/benchmark/print-features.mjs', ...lines.map((l, i) => `2026-11-30T22:10:0${i % 10}.1234567Z ${l}`), '2026-11-30T22:10:09.9Z done'].join('\r\n');
    expect(extractFeatureBlocks(`\uFEFF${log}`)).toEqual([{ dataset: 'guitarset', base64: payload }]);
  });
});
