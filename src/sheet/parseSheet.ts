/**
 * Parse a chord sheet pasted from a chord website into an ordered chord sequence (pure).
 *
 * Understands, in any mix:
 *  - chord-over-lyrics: a line is a chord line when >= 60% of its words are chord symbols
 *    (lyric lines, blank lines and tablature are ignored);
 *  - inline ChordPro brackets: "[C]Hello [G]world" (a bracket that is not a chord is a section header);
 *  - ChordPro directives: {title:}, {capo: 2}, {c: Chorus}, {soc}/{eoc}, {sov}, {sob}, {sot}…{eot};
 *  - section headers: "[Chorus]", "Verse 1:", "CHORUS", "Pre-Chorus x2", "Intro: C G Am F";
 *  - bar notation: "| C . . . | G | Am F |" ("." "/" "-" = one more beat of the chord, "%" = repeat bar,
 *    "||: … :||" = play twice);
 *  - repeat markers: "x2" / "(x4)" / "2x" / "twice" at the end of a line repeat that line; on a line of
 *    their own they repeat the section so far; "Chorus x2" repeats a section; "Repeat chorus",
 *    "(Repeat Chorus x2)" or a bare "Chorus" header with no chords re-plays an earlier section;
 *  - "Capo 2", "Capo: 3rd fret", "capo on 3rd fret", "Capo IV", "No capo".
 *
 * With a capo, chord sheets show SHAPES; the song SOUNDS `capo` semitones higher. Every chord keeps
 * both: `written` (the shape, as pasted) and `sounding` (+ capo + transpose, spelled with sharps).
 * `label` is the sounding chord mapped onto the game's vocabulary (see chordToken.ts).
 */
import type { ChordLabel } from '../types';
import { labelTransposed, parseChordToken, spellTransposed, type ChordToken } from './chordToken';

export interface SheetChord {
  /** As written on the sheet (the shape you finger when a capo is used), e.g. "Em7/D". */
  written: string;
  /** What it sounds like: written + capo + transpose, sharps only, e.g. "F#m7/E". */
  sounding: string;
  /** Sounding chord in the game's vocabulary ("F#m7"; "N" for N.C.). */
  label: ChordLabel;
  /** Beats, when the sheet says (bar notation). A hint for aligners. */
  beats?: number;
}

export interface SheetSection {
  /** "Verse 1", "Chorus"… ('' for chords before any header). */
  name: string;
  /** In order, with line repeats ("Am F x2") already expanded. */
  chords: SheetChord[];
  /** How many times the whole section is played ("Chorus x2" → 2). */
  repeat: number;
  /** True when this section re-plays an earlier one ("Repeat chorus", or a bare "Chorus" header). */
  ref?: boolean;
}

export interface ParsedSheet {
  sections: SheetSection[];
  /** Every chord label in playing order, all repeats expanded. */
  sequence: ChordLabel[];
  /** Capo fret used for `sounding` (option override, else detected, else 0). */
  capo: number;
  /** Capo found in the text (null = none mentioned). */
  detectedCapo: number | null;
  /** Extra semitones applied on top of the capo. */
  transpose: number;
  title?: string;
  warnings: string[];
}

export interface ParseSheetOptions {
  /** Override the detected capo. */
  capo?: number;
  /** Shift every sounding chord by this many semitones (key change between sheet and recording). */
  transpose?: number;
}

/** Minimum share of chord symbols among a line's words for it to count as a chord line. */
export const CHORD_LINE_RATIO = 0.6;

interface RawChord {
  tok: ChordToken;
  beats?: number;
}

interface RawSection {
  name: string;
  chords: RawChord[];
  repeat: number;
  /** Chords collected since the section start or the last standalone repeat marker. */
  markFrom: number;
  hasLyrics: boolean;
  /** Explicit "Repeat chorus" directive. */
  refTo?: string;
}

const SECTION_WORDS =
  'intro|verse|pre[- ]?chorus|post[- ]?chorus|chorus|bridge|middle\\s*(?:8|eight)|outro|guitar\\s+solo|solo|interlude|instrumental|refrain|hook|coda|tag|breakdown|break|ending|end|riff|link|turnaround|vamp|fade[- ]?out|pre';
const HEADER_RE = new RegExp(`^(?:\\d+\\s*[.)]\\s*)?(${SECTION_WORDS})(?![a-z])\\s*(\\d+|(?:iv|ix|vi{0,3}|i{1,3})(?=$|[\\s:.)\\]]))?\\s*(.*)$`, 'i');
const REPEAT_COUNT_SRC = '(?:[x×]\\s*(\\d+)|(\\d+)\\s*[x×]|(twice)|(three times))';
const REPEAT_TAIL_RE = new RegExp(`[\\s(\\[]*${REPEAT_COUNT_SRC}[\\s)\\]]*$`, 'i');
const REPEAT_ONLY_RE = new RegExp(`^[\\s(\\[]*(?:repeat\\s*)?${REPEAT_COUNT_SRC}[\\s)\\]]*$|^[\\s(\\[]*repeat[\\s)\\]!.]*$`, 'i');
const REPEAT_DIRECTIVE_RE = /^[\s([]*(?:repeat|play)\s+(?:the\s+)?(.+?)[\s)\]:.!]*$/i;
const META_RE = /^(?:key|tuning|tempo|bpm|time(?:\s+signature)?|artist|title|album|year|chords?(?:\s+used)?|difficulty|strumming(?:\s+pattern)?|author|composer|words|music|lyrics|transcribed\s+by|tabbed\s+by|tab\s+by|written\s+by|by)\s*[:=-]/i;
const TAB_RE = /^[eBGDAEbgda]\s*[|:]?[-–\d|hpbrsx/\\~().*^\s]{5,}$/;
const ROMAN: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12 };

function repeatCount(m: RegExpExecArray): number {
  if (m[1] ?? m[2]) return Math.max(1, Math.min(16, Number(m[1] ?? m[2])));
  if (m[3]) return 2;
  if (m[4]) return 3;
  return 2;
}

function titleCase(s: string): string {
  return s
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/(^|[\s-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
}

function sectionKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function sectionBase(name: string): string {
  return sectionKey(name).replace(/\s*(?:\d+|[ivx]+)$/, '').trim();
}

/** Capo fret mentioned in a line, or null. "No capo" / "Capo: none" → 0. */
export function detectCapo(line: string): number | null {
  if (/\bno\s+capo\b|\bcapo\s*[:=-]?\s*(?:none|no|off)\b/i.test(line)) return 0;
  const m = /\bcapo\b\s*[:=-]?\s*(?:on\s+)?(?:the\s+)?(?:fret\s*)?(?:(\d{1,2})(?:st|nd|rd|th)?\b|([ivx]{1,4})\b)/i.exec(line);
  if (!m) return null;
  const n = m[1] !== undefined ? Number(m[1]) : ROMAN[m[2].toLowerCase()];
  return n !== undefined && n >= 0 && n <= 12 ? n : null;
}

interface ChordLineResult {
  chords: RawChord[];
  /** Words that look like chords but aren't in the grammar ("Hm7", "Cmaj7#11b13"). */
  unknown: string[];
}

const CONTINUATION = new Set(['.', '..', '...', '/', '//', '///', '-', '–', '—', '_']);
const IGNORABLE = /^[()[\]{}*~<>=+:,;!?"'‘’“”]+$/;

function tokenChords(word: string): ChordToken[] | null {
  const whole = parseChordToken(word);
  if (whole) return [whole];
  // "C-G-Am" hyphen lists.
  if (word.includes('-')) {
    const parts = word.split('-').filter(Boolean);
    if (parts.length > 1) {
      const toks = parts.map(parseChordToken);
      if (toks.every((t): t is ChordToken => t !== null)) return toks;
    }
  }
  return null;
}

/**
 * Parse a line as a chord line. Returns null when it's lyrics (fewer than CHORD_LINE_RATIO of the
 * words are chords, or no chords at all).
 */
export function parseChordLine(line: string): ChordLineResult | null {
  let text = line.trim();
  if (!text) return null;
  let repeat = 1;
  const tail = REPEAT_TAIL_RE.exec(text);
  if (tail && tail.index > 0) {
    repeat = repeatCount(tail);
    text = text.slice(0, tail.index);
  }
  const hasRepeatSigns = /\|\|?:|:\|\|?/.test(text);
  if (hasRepeatSigns && !tail) repeat = 2;
  const spaced = text.replace(/\|\|?:|:\|\|?|\|\|/g, ' | ').replace(/\|/g, ' | ');
  const words = spaced.split(/\s+/).filter(Boolean);

  const bars: { items: (ChordToken | 'cont' | 'same')[] }[] = [{ items: [] }];
  let chordCount = 0;
  let wordCount = 0;
  let barred = false;
  const unknown: string[] = [];
  for (const w of words) {
    if (w === '|') {
      barred = true;
      bars.push({ items: [] });
      continue;
    }
    if (CONTINUATION.has(w) || /^[./]+$/.test(w)) {
      bars[bars.length - 1].items.push('cont');
      continue;
    }
    if (w === '%') {
      bars[bars.length - 1].items.push('same');
      continue;
    }
    if (IGNORABLE.test(w)) continue;
    const toks = tokenChords(w);
    if (toks) {
      chordCount += toks.length;
      bars[bars.length - 1].items.push(...toks);
      continue;
    }
    wordCount++;
    if (/^\(?[A-H][#b]?[a-zA-Z0-9#+°ø()/-]{0,10}\)?$/.test(w) && /\d|#|sus|maj|dim|aug|add/.test(w)) unknown.push(w);
  }
  if (chordCount === 0 || chordCount / (chordCount + wordCount) < CHORD_LINE_RATIO) return null;

  const once: RawChord[] = [];
  let prevBar: RawChord[] = [];
  for (const bar of bars) {
    if (bar.items.length === 0) continue;
    if (bar.items.every((x) => x === 'same')) {
      once.push(...prevBar.map((c) => ({ ...c })));
      continue;
    }
    const inBar: RawChord[] = [];
    for (const item of bar.items) {
      if (item === 'same') continue;
      if (item === 'cont') {
        const last = inBar[inBar.length - 1];
        if (last) last.beats = (last.beats ?? 1) + 1;
        continue;
      }
      inBar.push({ tok: item, beats: barred ? 1 : undefined });
    }
    if (barred && inBar.length > 0) {
      const explicit = bar.items.includes('cont');
      if (!explicit) for (const c of inBar) c.beats = 4 / inBar.length; // 4/4 assumed
    }
    if (inBar.length > 0) prevBar = inBar;
    once.push(...inBar);
  }
  const chords: RawChord[] = [];
  for (let r = 0; r < repeat; r++) chords.push(...once.map((c) => ({ ...c })));
  return { chords, unknown };
}

/** Inline ChordPro chords: "[Am]Some [F]words". Null when the line has no bracketed chord. */
function inlineChords(line: string): RawChord[] | null {
  const out: RawChord[] = [];
  for (const m of line.matchAll(/\[([^\]\n]{1,16})\]/g)) {
    const tok = parseChordToken(m[1]);
    if (tok) out.push({ tok });
  }
  return out.length > 0 ? out : null;
}

interface HeaderInfo {
  name: string;
  repeat: number;
  /** "(repeat)" with no count: re-play an earlier section of that name. */
  isRef: boolean;
  /** Text after the header (may hold chords: "Intro: C G"). */
  rest: string;
}

/** Recognise a section header. `strict` (plain text lines) requires a colon or nothing/markers after the name. */
function parseHeader(text: string, strict: boolean): HeaderInfo | null {
  const m = HEADER_RE.exec(text.trim());
  if (!m) return null;
  let rest = m[3] ?? '';
  const colon = /^\s*[:.\-–]/.test(rest);
  rest = rest.replace(/^\s*[:.\-–]\s*/, '');
  let repeat = 1;
  let isRef = false;
  const lead = new RegExp(`^[\\s(\\[]*${REPEAT_COUNT_SRC}[\\s)\\]]*:?\\s*`, 'i').exec(rest);
  if (lead) {
    repeat = repeatCount(lead);
    rest = rest.slice(lead[0].length);
  }
  const refM = /^\(?\s*repeat(?:ed)?\s*(?:[x×]\s*(\d+))?\s*\)?\s*:?\s*/i.exec(rest);
  if (refM && refM[0].trim()) {
    isRef = true;
    if (refM[1]) repeat = Number(refM[1]);
    rest = rest.slice(refM[0].length);
  }
  // Drop a parenthetical remark: "Verse 1 (soft)".
  rest = rest.replace(/^\([^)]*\)\s*:?\s*/, '').trim();
  const tailM = rest ? REPEAT_TAIL_RE.exec(rest) : null;
  if (strict && rest && !colon) {
    // "Bridge over troubled water" is a lyric; "Intro C G Am F" or "Chorus x2" are headers.
    if (!parseChordLine(rest) && !(tailM && tailM.index === 0)) return null;
  }
  const num = m[2] ? ` ${/^\d+$/.test(m[2]) ? m[2] : m[2].toUpperCase()}` : '';
  return { name: titleCase(m[1]).replace(/^Pre Chorus$/i, 'Pre-Chorus').replace(/^Post Chorus$/i, 'Post-Chorus') + num, repeat, isRef, rest };
}

function cleanText(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b\ufeff]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\t/g, '    ')
    .replace(/\[\/?(?:ch|tab)\]/gi, '') // Ultimate-Guitar style markup
    .split('\n');
}

export function parseSheet(text: string, opts: ParseSheetOptions = {}): ParsedSheet {
  const warnings: string[] = [];
  const raw: RawSection[] = [];
  let detectedCapo: number | null = null;
  let title: string | undefined;
  let inTab = false;
  const unknownWords = new Set<string>();

  const newSection = (name: string, repeat = 1): RawSection => {
    const s: RawSection = { name, chords: [], repeat, markFrom: 0, hasLyrics: false };
    raw.push(s);
    return s;
  };
  const current = (): RawSection => raw[raw.length - 1] ?? newSection('');
  const addChords = (chords: RawChord[]) => {
    const s = current();
    s.chords.push(...chords);
  };
  const repeatSoFar = (n: number) => {
    const s = current();
    const block = s.chords.slice(s.markFrom);
    for (let r = 1; r < n; r++) s.chords.push(...block.map((c) => ({ ...c })));
    s.markFrom = s.chords.length;
  };
  const addRef = (target: string, n: number) => {
    raw.push({ name: titleCase(target), chords: [], repeat: n, markFrom: 0, hasLyrics: false, refTo: target });
  };
  const startHeader = (h: HeaderInfo) => {
    const s = newSection(h.name, h.repeat);
    if (h.isRef) s.refTo = h.name;
    if (h.rest) {
      const cl = parseChordLine(h.rest) ?? (inlineChords(h.rest) ? { chords: inlineChords(h.rest)!, unknown: [] } : null);
      if (cl) {
        s.chords.push(...cl.chords);
        cl.unknown.forEach((u) => unknownWords.add(u));
      } else s.hasLyrics = true;
    }
  };

  for (const rawLine of cleanText(text)) {
    const line = rawLine.trim();
    if (!line) continue;

    // ChordPro directives.
    const dir = /^\{\s*([a-z_]+)\s*(?::\s*(.*?))?\s*\}$/i.exec(line);
    if (dir) {
      const name = dir[1].toLowerCase();
      const value = (dir[2] ?? '').trim();
      if (name === 'sot' || name === 'start_of_tab') inTab = true;
      else if (name === 'eot' || name === 'end_of_tab') inTab = false;
      else if (inTab) continue;
      else if (name === 't' || name === 'title') title = value || title;
      else if (name === 'capo') detectedCapo = detectCapo(`capo ${value}`) ?? detectedCapo;
      else if (name === 'soc' || name === 'start_of_chorus') newSection(value || 'Chorus');
      else if (name === 'sov' || name === 'start_of_verse') newSection(value || 'Verse');
      else if (name === 'sob' || name === 'start_of_bridge') newSection(value || 'Bridge');
      else if (['c', 'comment', 'ci', 'comment_italic', 'cb', 'comment_box', 'highlight'].includes(name)) {
        const rep = REPEAT_DIRECTIVE_RE.exec(value);
        const h = parseHeader(value, false);
        if (rep && parseHeader(rep[1], false)) {
          const target = parseHeader(rep[1], false)!;
          addRef(target.name, target.repeat);
        } else if (h) startHeader(h);
        else if (detectCapo(value) !== null) detectedCapo = detectCapo(value);
      }
      continue;
    }
    if (inTab) continue;
    if (line.startsWith('#')) continue; // ChordPro comment
    if (TAB_RE.test(line) && (line.match(/-/g)?.length ?? 0) >= 3) continue;

    const capo = /\bcapo\b/i.test(line) && line.length <= 60 ? detectCapo(line) : null;
    if (capo !== null) {
      detectedCapo = capo;
      continue;
    }
    if (META_RE.test(line)) continue;

    // Repeat markers on their own line: "x2", "(x4)", "Repeat x2".
    const only = REPEAT_ONLY_RE.exec(line);
    if (only) {
      repeatSoFar(only[1] || only[2] || only[3] || only[4] ? repeatCount(only) : 2);
      continue;
    }

    // "Repeat chorus", "(Repeat Verse 1 x2)", "Play chorus twice".
    const rep = REPEAT_DIRECTIVE_RE.exec(line);
    if (rep) {
      let target = rep[1];
      let n = 1;
      const t = REPEAT_TAIL_RE.exec(target);
      if (t && t.index > 0) {
        n = repeatCount(t);
        target = target.slice(0, t.index);
      }
      const h = parseHeader(target, false);
      if (h) {
        addRef(h.name, n * h.repeat);
        continue;
      }
    }

    // "[Chorus]", "[Verse 2 x2]" — or "[Am]" alone.
    const bracket = /^\[([^\]]+)\]\s*:?\s*(.*)$/.exec(line);
    if (bracket && !parseChordToken(bracket[1])) {
      const inner = bracket[1];
      const repIn = REPEAT_DIRECTIVE_RE.exec(inner);
      const hRep = repIn ? parseHeader(repIn[1].replace(REPEAT_TAIL_RE, ''), false) : null;
      if (hRep) {
        const t = REPEAT_TAIL_RE.exec(repIn![1]);
        addRef(hRep.name, t ? repeatCount(t) : 1);
        continue;
      }
      const h = parseHeader(inner, false) ?? { name: titleCase(inner.replace(/:$/, '')), repeat: 1, isRef: false, rest: '' };
      startHeader({ ...h, rest: [h.rest, bracket[2]].filter(Boolean).join(' ') });
      continue;
    }

    const header = parseHeader(line, true);
    if (header) {
      startHeader(header);
      continue;
    }

    const inline = inlineChords(line);
    if (inline) {
      addChords(inline);
      continue;
    }

    const cl = parseChordLine(line);
    if (cl) {
      addChords(cl.chords);
      cl.unknown.forEach((u) => unknownWords.add(u));
      continue;
    }
    current().hasLyrics = true;
  }

  // ---- resolve references and empty sections ----
  const capoUsed = clampCapo(opts.capo ?? detectedCapo ?? 0);
  const transpose = Math.round(opts.transpose ?? 0);
  const shift = capoUsed + transpose;
  const resolved: { name: string; chords: RawChord[]; repeat: number; ref?: boolean }[] = [];
  const findEarlier = (name: string): { name: string; chords: RawChord[] } | undefined => {
    const key = sectionKey(name);
    const base = sectionBase(name);
    const withChords = resolved.filter((s) => s.chords.length > 0 && !s.ref);
    return (
      [...withChords].reverse().find((s) => sectionKey(s.name) === key) ??
      withChords.find((s) => sectionBase(s.name) === base)
    );
  };
  for (const s of raw) {
    if (s.refTo !== undefined && s.chords.length === 0) {
      const src = findEarlier(s.refTo);
      if (src) resolved.push({ name: src.name, chords: src.chords.map((c) => ({ ...c })), repeat: s.repeat, ref: true });
      else warnings.push(`“Repeat ${s.name}”: there is no earlier “${s.name}” with chords — skipped.`);
      continue;
    }
    if (s.chords.length > 0) {
      resolved.push({ name: s.name, chords: s.chords, repeat: s.repeat });
      continue;
    }
    if (!s.name) continue;
    const src = findEarlier(s.name);
    if (src) {
      resolved.push({ name: s.name, chords: src.chords.map((c) => ({ ...c })), repeat: s.repeat, ref: true });
      if (s.hasLyrics && sectionKey(src.name) !== sectionKey(s.name)) warnings.push(`“${s.name}” has no chords — used the chords of “${src.name}”.`);
    } else if (s.hasLyrics) {
      warnings.push(`“${s.name}” has lyrics but no chords — skipped.`);
    }
  }

  const simplified = new Map<string, string>();
  let slash = false;
  const sections: SheetSection[] = resolved.map((s) => ({
    name: s.name,
    repeat: s.repeat,
    ...(s.ref ? { ref: true } : {}),
    chords: s.chords.map(({ tok, beats }) => {
      const sounding = spellTransposed(tok, shift);
      const label = labelTransposed(tok, shift);
      if (tok.simplified) simplified.set(tok.written, labelTransposed(tok, 0));
      if (tok.bass !== null) slash = true;
      return { written: tok.written, sounding, label, ...(beats !== undefined ? { beats } : {}) };
    }),
  }));
  const sequence: ChordLabel[] = [];
  for (const s of sections) for (let r = 0; r < s.repeat; r++) for (const c of s.chords) sequence.push(c.label);

  if (sequence.length === 0) warnings.unshift('No chords found. Paste the whole sheet, including the lines with the chord names.');
  if (simplified.size > 0) {
    const list = [...simplified].slice(0, 6).map(([w, l]) => `${w} → ${l}`);
    warnings.push(`Simplified to chords the game knows: ${list.join(', ')}${simplified.size > 6 ? ', …' : ''}.`);
  }
  if (slash) warnings.push('Bass notes of slash chords (like G/B) are ignored: the game plays the chord above the slash.');
  if (unknownWords.size > 0) warnings.push(`Couldn't read: ${[...unknownWords].slice(0, 6).join(', ')} — skipped.`);
  return { sections, sequence, capo: capoUsed, detectedCapo, transpose, ...(title ? { title } : {}), warnings };
}

function clampCapo(n: number): number {
  return Number.isFinite(n) ? Math.max(0, Math.min(12, Math.round(n))) : 0;
}
