/**
 * Zenodo REST API record parsing (pure). Handles both the legacy record JSON and the InvenioRDM
 * one Zenodo serves since late 2023:
 *   files:   `files: [...]` or `files: {entries: [...]}` (entries may be an object keyed by name)
 *   file:    {key | filename, size | filesize, checksum: "md5:<hex>", links: {self | content | download}}
 *   licence: `metadata.license.id` (legacy) or `metadata.rights[].id` (RDM); ids like "cc-by-4.0"
 */

export const DEFAULT_ZENODO_API = 'https://zenodo.org/api';

export interface ZenodoFile {
  key: string;
  size: number;
  /** Lower-case hex md5, or null if the record didn't give one. */
  md5: string | null;
  url: string;
}

export interface ZenodoRecord {
  id: string;
  title: string;
  version: string | null;
  doi: string | null;
  /** Licence ids, lower-cased ("cc-by-4.0"). */
  licenses: string[];
  /** Human-readable licence titles when present. */
  licenseTitles: string[];
  creators: string[];
  publicationDate: string | null;
  files: ZenodoFile[];
  /** File count the record declares (InvenioRDM `files.count`), when given; may exceed `files.length` if the list was truncated. */
  declaredFileCount: number | null;
}

type Json = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);

function titleOf(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    const o = v as Json;
    return str(o.en) ?? str(Object.values(o)[0]);
  }
  return null;
}

export function fileContentUrl(apiBase: string, recordId: string, key: string): string {
  return `${apiBase.replace(/\/$/, '')}/records/${encodeURIComponent(recordId)}/files/${encodeURIComponent(key)}/content`;
}

function pidDoi(pids: unknown): string | null {
  const doi = pids && typeof pids === 'object' ? (pids as Json).doi : null;
  return doi && typeof doi === 'object' ? str((doi as Json).identifier) : null;
}

/** Parse a record JSON from `GET /api/records/<id>`. Throws with the top-level keys when it doesn't look like one. */
export function parseZenodoRecord(json: unknown, apiBase = DEFAULT_ZENODO_API): ZenodoRecord {
  if (!json || typeof json !== 'object') throw new Error('Zenodo: record response is not a JSON object');
  const r = json as Json;
  const id = str(r.id) ?? str(r.recid);
  if (!id) throw new Error(`Zenodo: record has no id (top-level keys: ${Object.keys(r).join(', ')})`);
  const md = (r.metadata ?? {}) as Json;

  const licenses: string[] = [];
  const licenseTitles: string[] = [];
  const addLicense = (l: unknown) => {
    if (typeof l === 'string') licenses.push(l.toLowerCase());
    else if (l && typeof l === 'object') {
      const o = l as Json;
      const lid = str(o.id);
      if (lid) licenses.push(lid.toLowerCase());
      const t = titleOf(o.title);
      if (t) licenseTitles.push(t);
    }
  };
  addLicense(md.license);
  if (Array.isArray(md.rights)) md.rights.forEach(addLicense);

  const rawFiles = r.files ?? (Array.isArray(r.entries) ? { entries: r.entries } : undefined);
  const declared = rawFiles && typeof rawFiles === 'object' && !Array.isArray(rawFiles) ? Number((rawFiles as Json).count) : NaN;
  let list: unknown[] = [];
  if (Array.isArray(rawFiles)) list = rawFiles;
  else if (rawFiles && typeof rawFiles === 'object') {
    const entries = (rawFiles as Json).entries;
    if (Array.isArray(entries)) list = entries;
    else if (entries && typeof entries === 'object') list = Object.values(entries as Json);
  }
  const files: ZenodoFile[] = [];
  for (const f of list) {
    if (!f || typeof f !== 'object') continue;
    const o = f as Json;
    const key = str(o.key) ?? str(o.filename);
    if (!key) continue;
    const size = Number(o.size ?? o.filesize);
    const checksum = str(o.checksum);
    const md5 = checksum ? (/^(?:md5:)?([0-9a-f]{32})$/i.exec(checksum)?.[1]?.toLowerCase() ?? null) : null;
    const links = (o.links ?? {}) as Json;
    const url = str(links.content) ?? str(links.self) ?? str(links.download) ?? fileContentUrl(apiBase, id, key);
    files.push({ key, size: Number.isFinite(size) ? size : -1, md5, url });
  }
  files.sort((a, b) => a.key.localeCompare(b.key));

  const creators = Array.isArray(md.creators)
    ? (md.creators as Json[]).map((c) => str(c?.name) ?? str((c?.person_or_org as Json | undefined)?.name) ?? '?')
    : [];
  return {
    id,
    title: str(md.title) ?? '(untitled)',
    version: str(md.version),
    doi: str(r.doi) ?? str(md.doi) ?? pidDoi(r.pids),
    licenses,
    licenseTitles,
    creators,
    publicationDate: str(md.publication_date),
    files,
    declaredFileCount: Number.isFinite(declared) ? declared : null,
  };
}

/** Throws unless the record carries one of the allowed licence ids (case-insensitive). */
export function assertLicense(rec: ZenodoRecord, allowed: readonly string[]): string {
  const ok = rec.licenses.find((l) => allowed.includes(l));
  if (!ok) {
    throw new Error(
      `Zenodo record ${rec.id} ("${rec.title}") licence is [${rec.licenses.join(', ') || 'none found'}]` +
        `${rec.licenseTitles.length ? ` (${rec.licenseTitles.join('; ')})` : ''}; the benchmark only uses [${allowed.join(', ')}]. ` +
        'Check the record and update docs/BENCHMARK.md + THIRD_PARTY_NOTICES.md before allowing it.',
    );
  }
  return ok;
}

/** Text that identifies a record's content for cache keys: id + every file's name, size and md5. */
export function recordFingerprint(rec: ZenodoRecord): string {
  return [`record ${rec.id}`, ...rec.files.map((f) => `${f.key}\t${f.size}\t${f.md5 ?? '-'}`)].join('\n');
}

/** Human-readable size. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '?';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
}

/** Markdown/console table of a record's files. */
export function describeFiles(rec: ZenodoRecord): string {
  return rec.files.map((f) => `  ${f.key.padEnd(48)} ${formatBytes(f.size).padStart(10)}  md5:${f.md5 ?? '?'}`).join('\n');
}
