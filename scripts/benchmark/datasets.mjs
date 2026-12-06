/**
 * Dataset preparation: find the files in the Zenodo record, pick the fixed subset, fetch/extract
 * what is missing from the cache, and turn annotations into reference segments (+ .lab files).
 *
 * Each preparer returns { items, notes, info } where an item is
 *   { id, audioPath, references: { <name>: LabeledSegment[] }, primary: <name>, annotationEnd }
 */
import { readFile } from 'node:fs/promises';
import { ArchiveSource, archiveKind } from './archive.mjs';

export const DATASETS = {
  guitarset: {
    name: 'GuitarSet',
    record: '3371780',
    licenses: ['cc-by-4.0'],
    defaultLimit: 0, // all 180 comping takes
    citation:
      'Q. Xi, R. M. Bittner, J. Pauwels, X. Ye, J. P. Bello, "GuitarSet: A Dataset for Guitar Transcription", ISMIR 2018',
  },
  aam: {
    name: 'AAM (Artificial Audio Multitracks)',
    record: '5794629',
    licenses: ['cc-by-4.0'],
    defaultLimit: 100,
    citation:
      'F. Ostermann, I. Vatolkin, M. Ebeling, "AAM: a dataset of Artificial Audio Multitracks for diverse music information retrieval tasks", EURASIP J. Audio, Speech, and Music Processing, 2023',
  },
};

function source(ctx, file) {
  return new ArchiveSource({ file, cacheDir: ctx.cacheDir, http: ctx.http, lib: ctx.lib, log: ctx.log, policy: ctx.policy });
}

async function readText(path) {
  return readFile(path, 'utf8');
}

function annotationEnd(segs) {
  return segs.reduce((m, s) => Math.max(m, s.end), 0);
}

/** Fail when most reference time can't be read at all (wrong label syntax), listing examples. */
function auditReferences(ctx, datasetName, items) {
  let total = 0;
  let unparseable = 0;
  let excluded = 0;
  const examples = new Set();
  for (const it of items) {
    const a = ctx.lib.auditLabels(it.references[it.primary], ctx.metrics.parseEvalLabel);
    total += a.total;
    unparseable += a.unparseable;
    excluded += a.excludedMajmin;
    a.unparseableExamples.forEach((x) => examples.size < 15 && examples.add(x));
  }
  const share = total > 0 ? unparseable / total : 1;
  ctx.log(`[bench] ${datasetName} references: ${(total / 60).toFixed(1)} min annotated, ${(100 * share).toFixed(1)}% unreadable labels, ${(100 * (total ? excluded / total : 0)).toFixed(1)}% outside maj/min (excluded from majmin)`);
  if (share > 0.5) {
    throw new Error(`${datasetName}: ${(100 * share).toFixed(0)}% of the annotated time has chord labels the benchmark cannot read. Examples: ${[...examples].join(', ')}`);
  }
  if (unparseable > 0) ctx.warn(`${datasetName}: ${(100 * share).toFixed(1)}% of annotated time has unreadable labels (excluded), e.g. ${[...examples].slice(0, 8).join(', ')}`);
  return { annotatedSeconds: total, unreadableShare: share, outsideMajminShare: total ? excluded / total : 0 };
}

// -------------------------------------------------------------------------------------------------
// GuitarSet
// -------------------------------------------------------------------------------------------------

export async function prepareGuitarSet(ctx) {
  const { lib, record, opts } = ctx;
  const files = lib.pickGuitarSetArchives(record.files, opts.gsAudio, record.id);
  ctx.log(`[bench] GuitarSet: annotations from ${files.annotations.key}, audio from ${files.audio.key}`);
  const annSrc = source(ctx, files.annotations);
  const audioSrc = source(ctx, files.audio);
  try {
    const [annList, audioList] = [await annSrc.list(), await audioSrc.list()];
    const pairs = lib.matchGuitarSet(annList, audioList);
    const chosen = lib.seededSample(pairs, opts.limit, opts.seed, (p) => p.id);
    ctx.log(`[bench] GuitarSet: ${pairs.length} comping takes with audio + JAMS; using ${chosen.length} (limit ${opts.limit || 'all'}, seed ${opts.seed})`);
    const annPaths = await annSrc.extract(chosen.map((p) => p.annotation));
    const audioPaths = await audioSrc.extract(chosen.map((p) => p.audio));

    const items = [];
    const rules = new Map();
    let shownDescriptors = false;
    for (const p of chosen) {
      const jams = lib.parseJamsChords(await readText(annPaths.get(p.annotation)));
      const pick = lib.pickGuitarSetChords(jams, p.annotation);
      rules.set(pick.rule, (rules.get(pick.rule) ?? 0) + 1);
      if (!shownDescriptors) {
        shownDescriptors = true;
        ctx.log(`[bench] GuitarSet chord annotations in ${p.annotation} (told apart by ${pick.rule}):`);
        ctx.log(`[bench]   lead sheet [#${pick.leadsheet.index}] ${pick.leadsheet.descriptor.slice(0, 300)}`);
        ctx.log(`[bench]     first chords: ${pick.leadsheet.segments.slice(0, 6).map((s) => `${s.start.toFixed(2)} ${s.label}`).join(' | ')}`);
        ctx.log(`[bench]   performed  [#${pick.performed.index}] ${pick.performed.descriptor.slice(0, 300)}`);
        ctx.log(`[bench]     first chords: ${pick.performed.segments.slice(0, 6).map((s) => `${s.start.toFixed(2)} ${s.label}`).join(' | ')}`);
      }
      const references = { performed: pick.performed.segments, leadsheet: pick.leadsheet.segments };
      items.push({
        id: p.id,
        meta: lib.parseGuitarSetId(p.id),
        audioPath: audioPaths.get(p.audio),
        references,
        primary: opts.gsChords,
        annotationEnd: jams.duration ?? annotationEnd(references[opts.gsChords]),
      });
    }
    const audit = auditReferences(ctx, 'GuitarSet', items);
    const secondary = opts.gsChords === 'performed' ? 'leadsheet' : 'performed';
    return {
      items,
      info: {
        archives: [files.annotations, files.audio].map((f) => ({ key: f.key, size: f.size, md5: f.md5 })),
        takes: pairs.length,
        audio: opts.gsAudio,
        primaryReference: opts.gsChords,
        chordAnnotationRule: Object.fromEntries(rules),
        audit,
      },
      primaryLabel: `${opts.gsChords === 'performed' ? 'performed (inferred from the played notes)' : 'lead-sheet (instructed)'} chords`,
      title: `GuitarSet: ${chosen.length} comping takes, mono ${opts.gsAudio === 'mic' ? 'microphone' : 'pickup mix'}`,
      notes: [`secondary reference: ${secondary === 'leadsheet' ? 'lead-sheet (instructed)' : 'performed'} chords, reported as "majmin against ${secondary}"`],
    };
  } finally {
    await annSrc.close();
    await audioSrc.close();
  }
}

// -------------------------------------------------------------------------------------------------
// AAM
// -------------------------------------------------------------------------------------------------

/** Log the members of documentation archives (info.zip) and the start of any text files in them. */
async function logInfoArchives(ctx, record) {
  const { lib } = ctx;
  for (const f of record.files.filter((x) => archiveKind(x.key) === 'zip' && lib.INFO_ARCHIVE_RE.test(x.key) && !lib.UNNEEDED_ARCHIVE_RE.test(x.key))) {
    const src = source(ctx, f);
    try {
      const members = await src.list();
      ctx.log(`[bench] ${f.key}: ${members.length} members: ${members.join(', ')}`);
      const texts = members.filter((m) => /\.(txt|md|conf|csv|json)$/i.test(m)).slice(0, 6);
      if (!texts.length || f.size > 64 * 1048576) continue;
      const paths = await src.extract(texts);
      for (const m of texts) {
        const lines = (await readText(paths.get(m))).split(/\r?\n/).filter((l) => l.trim()).slice(0, 25);
        ctx.log(`[bench]   ${m} (first ${lines.length} lines):\n${lines.map((l) => `      ${l.slice(0, 200)}`).join('\n')}`);
      }
    } catch (e) {
      ctx.warn(`could not read ${f.key}: ${e.message}`);
    } finally {
      await src.close();
    }
  }
}

export async function prepareAam(ctx) {
  const { lib, record, opts } = ctx;
  const sources = new Map();
  const cands = [];
  const skipped = [];
  const unneeded = [];
  try {
    for (const f of record.files) {
      const kind = archiveKind(f.key);
      if (kind === 'unsupported') {
        skipped.push(f.key);
        continue;
      }
      if (lib.UNNEEDED_ARCHIVE_RE.test(f.key) || lib.INFO_ARCHIVE_RE.test(f.key)) {
        unneeded.push(f.key);
        continue;
      }
      // Loose files only matter if they could be audio or annotations.
      if (kind === 'file' && !(lib.AUDIO_EXT_RE.test(f.key) || lib.ANNOTATION_EXT_RE.test(f.key))) continue;
      const src = source(ctx, f);
      sources.set(f.key, src);
      for (const path of await src.list()) cands.push({ path, source: f.key });
    }
    if (unneeded.length) ctx.log(`[bench] AAM: not reading ${unneeded.join(', ')} (MIDI / multitracks; info archives are only listed below)`);
    if (skipped.length) ctx.warn(`AAM: skipped files in unsupported archive formats: ${skipped.join(', ')}`);
    await logInfoArchives(ctx, record);
    ctx.group('AAM layout');
    ctx.log(lib.describeListing(cands));
    ctx.endGroup();

    const tracks = lib.matchNumberedTracks(cands, 'AAM');
    const chosen = lib.seededSample(tracks, opts.limit, opts.seed, (p) => p.id);
    ctx.log(`[bench] AAM: ${tracks.length} tracks with a mix + annotation files; using ${chosen.length} (limit ${opts.limit || 'all'}, seed ${opts.seed})`);

    // Extract members, grouped by archive; returns `${source}\0${path}` -> local path.
    const local = new Map();
    const fetchMembers = async (cs) => {
      const bySource = new Map();
      for (const c of cs) {
        if (local.has(`${c.source}\u0000${c.path}`)) continue;
        if (!bySource.has(c.source)) bySource.set(c.source, []);
        bySource.get(c.source).push(c.path);
      }
      for (const [key, members] of bySource) {
        const paths = await sources.get(key).extract([...new Set(members)]);
        for (const [m, path] of paths) local.set(`${key}\u0000${m}`, path);
      }
    };
    const readFiles = async (cs) => Promise.all(cs.map(async (c) => ({ name: c.path, text: await readText(local.get(`${c.source}\u0000${c.path}`)) })));

    // 1. Schema probe: every annotation file of track 0001 (or the first track), headers logged each run.
    const probe = tracks.find((t) => t.id === '0001') ?? tracks[0];
    await fetchMembers(probe.annotations);
    const probeFiles = await readFiles(probe.annotations);
    ctx.log(`[bench] AAM: annotation schema of track ${probe.id}:`);
    for (const f of probeFiles) {
      const isArff = /\.arff$/i.test(f.name);
      const header = isArff ? lib.arffHeaderLines(f.text) : f.text.split(/\r\n|\r|\n/).slice(0, 3);
      const data = isArff ? lib.arffDataPreview(f.text, 5) : [];
      const eol = f.text.includes('\r\n') ? 'CRLF' : f.text.includes('\r') ? 'CR' : 'LF';
      ctx.log(`[bench]   ${f.name} (${f.text.length} chars, ${eol} line endings):\n${header.map((l) => `      ${l}`).join('\n')}`);
      if (isArff) ctx.log(`      first ${data.length} @DATA lines (raw):\n${data.map((l) => `        ${JSON.stringify(l)}`).join('\n') || '        (none)'}`);
    }
    const probeChords = lib.chordsFromAnnotationFiles(probeFiles, `AAM track ${probe.id}`); // throws with all headers
    const chordKind = lib.fileKind(probeChords.file);
    ctx.log(`[bench] AAM: chords come from "${chordKind}" files (columns: ${probeChords.columns}); track ${probe.id}: ${probeChords.segments.length} segments: ` +
      probeChords.segments.slice(0, 8).map((s) => `${s.start.toFixed(2)}-${s.end.toFixed(2)} ${s.label}`).join(' | '));

    // 2. For the subset, fetch only that kind of file (all annotation files if a track lacks it) + the mixes.
    const annFor = (t) => {
      const same = t.annotations.filter((c) => lib.fileKind(c.path) === chordKind);
      return same.length ? same : t.annotations;
    };
    await fetchMembers(chosen.flatMap(annFor));
    await fetchMembers(chosen.map((t) => t.audio));
    for (const s of sources.values()) await s.close();

    const items = [];
    const parseErrors = [];
    for (const t of chosen) {
      let segs;
      try {
        segs = lib.chordsFromAnnotationFiles(await readFiles(annFor(t)), `track ${t.id}`).segments;
      } catch (e) {
        parseErrors.push({ id: t.id, error: e.message });
        continue;
      }
      items.push({
        id: t.id,
        audioPath: local.get(`${t.audio.source}\u0000${t.audio.path}`),
        references: { primary: segs },
        primary: 'primary',
        annotationEnd: annotationEnd(segs),
      });
    }
    if (parseErrors.length > chosen.length / 2) {
      throw new Error(`AAM: ${parseErrors.length}/${chosen.length} chord annotations could not be read. First: ${parseErrors[0].error}`);
    }
    const audit = items.length ? auditReferences(ctx, 'AAM', items) : null;
    const used = [...new Set(chosen.flatMap((t) => [t.audio.source, ...annFor(t).map((c) => c.source)]))].sort();
    return {
      items,
      preErrors: parseErrors,
      info: {
        archives: used.map((k) => {
          const f = record.files.find((x) => x.key === k);
          return { key: f.key, size: f.size, md5: f.md5 };
        }),
        tracks: tracks.length,
        chordSource: { kind: chordKind, columns: probeChords.columns },
        audit,
      },
      primaryLabel: `AAM chord annotations (${chordKind}, ${probeChords.columns})`,
      title: `AAM: ${chosen.length} full-band mixes (seed ${opts.seed})`,
      notes: [],
    };
  } finally {
    for (const s of sources.values()) await s.close();
  }
}
