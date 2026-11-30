// All sheets below are made up for these tests (invented titles and lyrics).
import { describe, expect, it } from 'vitest';
import { parseChordToken, toVocabLabel, transposeLabel } from './chordToken';
import { detectCapo, parseChordLine, parseSheet } from './parseSheet';

const names = (s: ReturnType<typeof parseSheet>) => s.sections.map((x) => x.name);
const labels = (s: ReturnType<typeof parseSheet>, i: number) => s.sections[i].chords.map((c) => c.label);

describe('chord grammar', () => {
  it.each([
    ['C', 'C'],
    ['Am', 'Am'],
    ['Amin', 'Am'],
    ['A-', 'Am'],
    ['Bb', 'A#'],
    ['Ebm', 'D#m'],
    ['F#m7', 'F#m7'],
    ['Gbmaj7', 'F#maj7'],
    ['CM7', 'Cmaj7'],
    ['CΔ7', 'Cmaj7'],
    ['Cm7', 'Cm7'],
    ['G7', 'G7'],
    ['Dsus2', 'D'],
    ['Asus4', 'A'],
    ['Esus', 'E'],
    ['Cadd9', 'C'],
    ['C(add9)', 'C'],
    ['Bdim', 'Bm'],
    ['B°', 'Bm'],
    ['Caug', 'C'],
    ['C+', 'C'],
    ['A6', 'A'],
    ['Am6', 'Am'],
    ['C6/9', 'C'],
    ['E9', 'E7'],
    ['A11', 'A7'],
    ['D13', 'D7'],
    ['Em9', 'Em7'],
    ['Fmaj9', 'Fmaj7'],
    ['Bm7b5', 'Bm7'],
    ['E5', 'E'],
    ['G/B', 'G'],
    ['D/F#', 'D'],
    ['Am7/G', 'Am7'],
    ['Bb/D', 'A#'],
    ['N.C.', 'N'],
    ['NC', 'N'],
    ['(N.C.)', 'N'],
    ['(G)', 'G'],
    ['Am,', 'Am'],
    ['C*', 'C'],
    ['E♭', 'D#'],
    ['F♯m', 'F#m'],
    ['CMAJ7', 'Cmaj7'],
    ['Dsus4', 'D'],
    ['A7sus4', 'A7'],
  ])('%s → %s', (written, label) => {
    expect(toVocabLabel(written)).toBe(label);
  });

  it.each(['am', 'Hello', 'I', 'Go', 'Do', 'x2', 'Hx7', 'Cmaj7#11b13x', '', 'And', 'Em-'])('rejects %j', (w) => {
    expect(parseChordToken(w)).toBeNull();
  });

  it('keeps the written text and quality, flags simplification but not slash basses', () => {
    const t = parseChordToken('Bbsus4/F')!;
    expect(t).toMatchObject({ written: 'Bbsus4/F', root: 10, quality: 'sus4', bass: 5, vocab: '', simplified: true });
    expect(parseChordToken('G/B')!.simplified).toBe(false);
    expect(parseChordToken('Fmaj7')!.simplified).toBe(false);
  });

  it('transposes labels with sharps', () => {
    expect(transposeLabel('A#m7', 2)).toBe('Cm7');
    expect(transposeLabel('B', 1)).toBe('C');
    expect(transposeLabel('C', -1)).toBe('B');
    expect(transposeLabel('N', 3)).toBe('N');
  });
});

describe('capo detection', () => {
  it.each([
    ['Capo 2', 2],
    ['Capo: 3', 3],
    ['capo on 3rd fret', 3],
    ['CAPO 1st fret', 1],
    ['Capo on fret 4', 4],
    ['Capo IV', 4],
    ['(capo 5)', 5],
    ['No capo', 0],
    ['Capo: none', 0],
    ['Tuning: standard', null],
  ])('%s → %s', (line, capo) => {
    expect(detectCapo(line)).toBe(capo);
  });
});

describe('chord lines', () => {
  it('tells chord lines from lyrics by token ratio', () => {
    expect(parseChordLine('G        D/F#      Em     C')?.chords.map((c) => c.tok.written)).toEqual(['G', 'D/F#', 'Em', 'C']);
    expect(parseChordLine('Am I the only one awake tonight')).toBeNull();
    expect(parseChordLine('A lantern in the window')).toBeNull();
    expect(parseChordLine('Go go go, the night is young')).toBeNull();
  });

  it('bar notation counts beats', () => {
    const r = parseChordLine('| C . . . | G . Am . | F | Dm G |')!;
    expect(r.chords.map((c) => [c.tok.written, c.beats])).toEqual([
      ['C', 4],
      ['G', 2],
      ['Am', 2],
      ['F', 4],
      ['Dm', 2],
      ['G', 2],
    ]);
  });

  it('expands line repeats, repeat signs and % bars', () => {
    expect(parseChordLine('Am  F  C  G   (x2)')!.chords.map((c) => c.tok.written)).toEqual(['Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G']);
    expect(parseChordLine('||: Em | C :||')!.chords.map((c) => c.tok.written)).toEqual(['Em', 'C', 'Em', 'C']);
    expect(parseChordLine('||: D | A :|| x3')!.chords.length).toBe(6);
    expect(parseChordLine('| G | % | C | % |')!.chords.map((c) => c.tok.written)).toEqual(['G', 'G', 'C', 'C']);
    expect(parseChordLine('C-G-Am-F')!.chords.map((c) => c.tok.written)).toEqual(['C', 'G', 'Am', 'F']);
  });
});

describe('parseSheet: realistic formats (all invented)', () => {
  it('1. chord-over-lyrics with [Section] headers, capo and repeat chorus', () => {
    const sheet = `Paper Lanterns - The Invented Band
Capo 2

[Intro]
G  D  Em  C

[Verse 1]
G                D
Paper lanterns floating slow
Em               C
Over rooftops white with snow

[Chorus]
C         G         D
Hold the light, hold the light
C         G         D
Till the morning finds us

[Verse 2]
G                D
Second verse with words that rhyme
Em               C
Somewhere else in another time

[Chorus]
Hold the light, hold the light
Till the morning finds us`;
    const s = parseSheet(sheet);
    expect(s.detectedCapo).toBe(2);
    expect(s.capo).toBe(2);
    expect(names(s)).toEqual(['Intro', 'Verse 1', 'Chorus', 'Verse 2', 'Chorus']);
    expect(s.sections[0].chords.map((c) => c.written)).toEqual(['G', 'D', 'Em', 'C']);
    // Capo 2: G shape sounds A.
    expect(s.sections[0].chords.map((c) => c.sounding)).toEqual(['A', 'E', 'F#m', 'D']);
    expect(labels(s, 0)).toEqual(['A', 'E', 'F#m', 'D']);
    expect(s.sections[4].ref).toBe(true);
    expect(labels(s, 4)).toEqual(labels(s, 2));
    expect(s.sequence).toHaveLength(4 + 4 + 6 + 4 + 6);
    expect(s.warnings).toEqual([]);
  });

  it('2. inline ChordPro with directives, {soc}/{eoc}, comments and a chorus reference', () => {
    const sheet = `{title: Copper Kettle Morning}
{artist: Nobody Real}
{capo: 3}
# arranged for the test-suite

{c: Verse 1}
[Am]Copper kettle [F]singing low
[C]Steam is rising [G]soft and slow

{soc}
[F]Wake up, [G]wake up, [Am]sun is [Em]here
{eoc}

{c: Verse 2}
[Am]Bread is warming [F]on the stone
[C]Nobody here is [G]on their own

{c: Chorus}`;
    const s = parseSheet(sheet);
    expect(s.title).toBe('Copper Kettle Morning');
    expect(s.capo).toBe(3);
    expect(names(s)).toEqual(['Verse 1', 'Chorus', 'Verse 2', 'Chorus']);
    expect(s.sections[1].chords.map((c) => c.written)).toEqual(['F', 'G', 'Am', 'Em']);
    expect(s.sections[1].chords.map((c) => c.sounding)).toEqual(['G#', 'A#', 'Cm', 'Gm']);
    expect(s.sections[3]).toMatchObject({ name: 'Chorus', ref: true });
    expect(s.sequence).toHaveLength(16);
  });

  it('3. bar notation with plain headers, section repeats and N.C.', () => {
    const sheet = `INTRO:
| Em . . . | C . . . | G . . . | D . . . |

VERSE 1:
| Em | C | G | D |
| Em | C | G D | Em |

CHORUS x2:
| C | G | D | Em |

OUTRO
| N.C. | Em |`;
    const s = parseSheet(sheet);
    expect(names(s)).toEqual(['Intro', 'Verse 1', 'Chorus', 'Outro']);
    expect(s.sections[0].chords.map((c) => c.beats)).toEqual([4, 4, 4, 4]);
    expect(s.sections[1].chords.map((c) => c.label)).toEqual(['Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em']);
    expect(s.sections[1].chords.slice(6, 8).map((c) => c.beats)).toEqual([2, 2]);
    expect(s.sections[2].repeat).toBe(2);
    expect(labels(s, 3)).toEqual(['N', 'Em']);
    expect(s.sequence).toEqual(['Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'N', 'Em']);
  });

  it('4. "Verse 1:" headers, inline line repeats, standalone (x2) and "Repeat chorus x2"', () => {
    const sheet = `Verse 1:
Dm        Bb        F        C
Walking down a road of chalk and string
Dm        Bb        F        C
Every pebble has a song to sing
(x2)

Chorus:
Bb   C   F   Dm    x2

Bridge:
Gm7          C7
Somewhere quiet, somewhere new
Fmaj7        Bbmaj7
Waiting there for me and you

Repeat chorus x2`;
    const s = parseSheet(sheet);
    expect(names(s)).toEqual(['Verse 1', 'Chorus', 'Bridge', 'Chorus']);
    expect(labels(s, 0)).toEqual(['Dm', 'A#', 'F', 'C', 'Dm', 'A#', 'F', 'C', 'Dm', 'A#', 'F', 'C', 'Dm', 'A#', 'F', 'C']);
    expect(labels(s, 1)).toEqual(['A#', 'C', 'F', 'Dm', 'A#', 'C', 'F', 'Dm']);
    expect(labels(s, 2)).toEqual(['Gm7', 'C7', 'Fmaj7', 'A#maj7']);
    expect(s.sections[3]).toMatchObject({ ref: true, repeat: 2 });
    expect(s.sequence).toHaveLength(16 + 8 + 4 + 16);
  });

  it('5. messy copy-paste: site chrome, tab block, tabs/nbsp, UG markup, metadata', () => {
    const sheet = `Glass Harbor chords by Totally Fictional
Rate this tab   ★★★★☆  (12 ratings)
Key: D\u00a0\u00a0Tuning: E A D G B E
Difficulty: novice

[Intro]
e|-----2-----3-----|
B|---3-----3-------|
G|-2-----0---------|
D|0----------------|

[Verse]
[ch]D[/ch]\t\t[ch]A/C#[/ch]   [ch]Bm[/ch]
Glass harbor lights are blinking blue
\u00a0G\u00a0\u00a0\u00a0\u00a0A
Every boat is coming home to you

Print  Report bad tab  Share`;
    const s = parseSheet(sheet);
    expect(names(s)).toEqual(['Verse']);
    expect(s.sections[0].chords.map((c) => c.written)).toEqual(['D', 'A/C#', 'Bm', 'G', 'A']);
    expect(s.sequence).toEqual(['D', 'A', 'Bm', 'G', 'A']);
    expect(s.warnings.some((w) => /slash/i.test(w))).toBe(true);
  });

  it('6. extended chords are simplified with a warning, originals kept for display', () => {
    const sheet = `Verse
Cadd9   Dsus4   Em9   Bdim   Gaug   A13
Some words here that nobody wrote before`;
    const s = parseSheet(sheet);
    expect(s.sections[0].chords.map((c) => c.written)).toEqual(['Cadd9', 'Dsus4', 'Em9', 'Bdim', 'Gaug', 'A13']);
    expect(s.sequence).toEqual(['C', 'D', 'Em7', 'Bm', 'G', 'A7']);
    expect(s.warnings.join(' ')).toMatch(/Simplified.*Cadd9 → C.*Bdim → Bm/);
  });

  it('7. headerless chords with lyrics and a capo phrased "capo on 3rd fret"', () => {
    const sheet = `Play this with capo on 3rd fret

Em          G
Lemon trees and paper planes
D           A
Racing down the window panes
Em          G           D       A
Nobody knows the way back home`;
    const s = parseSheet(sheet);
    expect(s.capo).toBe(3);
    expect(names(s)).toEqual(['']);
    expect(s.sections[0].chords.map((c) => c.written)).toEqual(['Em', 'G', 'D', 'A', 'Em', 'G', 'D', 'A']);
    expect(s.sequence).toEqual(['Gm', 'A#', 'F', 'C', 'Gm', 'A#', 'F', 'C']);
  });

  it('8. "Intro: chords" header lines, verse 2 reusing verse 1, (Repeat Chorus)', () => {
    const sheet = `Intro: C  G  Am  F
Verse 1:
C              G
Tin roof drumming in the rain
Am             F
Counting raindrops on the pane
Chorus:
F    G    C    Am
F    G    C
Verse 2:
Words for the second verse go here
And another line of made-up lyric
(Repeat Chorus)
Outro: F G C`;
    const s = parseSheet(sheet);
    expect(names(s)).toEqual(['Intro', 'Verse 1', 'Chorus', 'Verse 2', 'Chorus', 'Outro']);
    expect(labels(s, 0)).toEqual(['C', 'G', 'Am', 'F']);
    expect(labels(s, 3)).toEqual(labels(s, 1));
    expect(s.sections[3].ref).toBe(true);
    expect(s.warnings.some((w) => /Verse 2.*Verse 1/.test(w))).toBe(true);
    expect(labels(s, 4)).toEqual(['F', 'G', 'C', 'Am', 'F', 'G', 'C']);
    expect(labels(s, 5)).toEqual(['F', 'G', 'C']);
  });

  it('9. flats, Pre-Chorus, numbered roman headers, hyphen lists and "Chorus (repeat)"', () => {
    const sheet = `Verse I
Bb - Eb - F - Gm
Pre-Chorus
Eb   F
Chorus
Bb   F/A   Gm   Eb
Verse II
Bb - Eb - F - Gm
Chorus (repeat)`;
    const s = parseSheet(sheet);
    expect(names(s)).toEqual(['Verse I', 'Pre-Chorus', 'Chorus', 'Verse II', 'Chorus']);
    expect(labels(s, 0)).toEqual(['A#', 'D#', 'F', 'Gm']);
    expect(labels(s, 2)).toEqual(['A#', 'F', 'Gm', 'D#']);
    expect(s.sections[4].ref).toBe(true);
  });

  it('10. capo + transpose options override and shift the sounding chords', () => {
    const sheet = `Capo 2\n[Verse]\nG C D`;
    expect(parseSheet(sheet).sequence).toEqual(['A', 'D', 'E']);
    expect(parseSheet(sheet, { capo: 0 }).sequence).toEqual(['G', 'C', 'D']);
    const t = parseSheet(sheet, { capo: 0, transpose: -2 });
    expect(t.sequence).toEqual(['F', 'A#', 'C']);
    expect(t.sections[0].chords[0]).toEqual({ written: 'G', sounding: 'F', label: 'F' });
  });

  it('11. junk, empty and lyric-only input', () => {
    expect(parseSheet('').sequence).toEqual([]);
    expect(parseSheet('').warnings[0]).toMatch(/No chords found/);
    const lyrics = parseSheet('Just some words\nAm I dreaming\nA song without chords');
    expect(lyrics.sequence).toEqual([]);
    // Lyric lines that start with a section word are not headers.
    const tricky = parseSheet('[Verse]\nC    G\nBridge over the river tonight\nEnd of the line for me\nAm   F');
    expect(names(tricky)).toEqual(['Verse']);
    expect(tricky.sequence).toEqual(['C', 'G', 'Am', 'F']);
    const unknownRef = parseSheet('Repeat solo');
    expect(unknownRef.warnings.some((w) => /no earlier/.test(w))).toBe(true);
  });

  it('12. standalone repeat marker repeats only what came since the last marker', () => {
    const s = parseSheet(`[Verse]\nC G\nx2\nAm F\n(x3)`);
    expect(s.sequence).toEqual(['C', 'G', 'C', 'G', 'Am', 'F', 'Am', 'F', 'Am', 'F']);
  });

  it('13. CRLF, chord-only sheet in commas, unknown chord words are reported', () => {
    const s = parseSheet('[Chorus]\r\nG, Em, C, D\r\nG Hm7 C D\r\n');
    expect(s.sequence).toEqual(['G', 'Em', 'C', 'D', 'G', 'C', 'D']);
    expect(s.warnings.join(' ')).toMatch(/Couldn't read: Hm7/);
  });
});

describe('example sheet', () => {
  it('parses the built-in example', async () => {
    const { EXAMPLE_SHEET } = await import('./example');
    const s = parseSheet(EXAMPLE_SHEET);
    expect(s.capo).toBe(2);
    expect(s.sections.map((x) => x.name)).toEqual(['Intro', 'Verse 1', 'Chorus', 'Verse 2', 'Chorus']);
    expect(s.sections[2].chords).toHaveLength(14);
    expect(s.sequence.length).toBe(4 + 9 + 14 + 9 + 14);
  });
});
