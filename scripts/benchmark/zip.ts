/**
 * Minimal ZIP reader over a byte-range reader (pure; Node-free). Lets the benchmark pull a few
 * members out of a multi-gigabyte Zenodo archive with HTTP Range requests instead of downloading
 * it, and read fully downloaded archives the same way. Supports stored (0) and deflated (8)
 * members (the inflater is injected), ZIP64, and checks every member's CRC-32.
 */

export interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc32: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
  /** Central-directory name + extra length: lower bound of the local header size beyond 30 bytes. */
  headerHint: number;
}

/** Reads bytes [start, end) of the archive. */
export type ReadRange = (start: number, end: number) => Promise<Uint8Array>;
export type InflateRaw = (data: Uint8Array) => Uint8Array;

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX_EOCD_SEARCH = 22 + 0xffff + 20;
/** Extra bytes requested after a member's expected end, for local extra fields longer than the central ones. */
const LOCAL_SLACK = 1024;

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u64 = (dv: DataView, o: number) => Number(dv.getBigUint64(o, true));

let CRC_TABLE: Uint32Array | null = null;
export function crc32(bytes: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

interface CentralDirectoryLocation {
  offset: number;
  size: number;
  entries: number;
}

/** Locate the central directory from the archive tail (handles ZIP64 and archive comments). */
export async function locateCentralDirectory(read: ReadRange, fileSize: number): Promise<CentralDirectoryLocation> {
  if (fileSize < 22) throw new Error(`ZIP: file too small (${fileSize} bytes)`);
  const tailStart = Math.max(0, fileSize - MAX_EOCD_SEARCH);
  const tail = await read(tailStart, fileSize);
  const dv = view(tail);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === SIG_EOCD && i + 22 + dv.getUint16(i + 20, true) <= tail.length) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new Error('ZIP: end-of-central-directory record not found (not a zip, or truncated download)');
  let entries = dv.getUint16(at + 10, true);
  let size = dv.getUint32(at + 12, true);
  let offset = dv.getUint32(at + 16, true);
  if (entries === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    const loc = at - 20;
    if (loc < 0 || dv.getUint32(loc, true) !== SIG_ZIP64_LOCATOR) throw new Error('ZIP: ZIP64 archive without a ZIP64 locator');
    const z64Offset = u64(dv, loc + 8);
    const rec = z64Offset >= tailStart && z64Offset + 56 <= fileSize && z64Offset - tailStart + 56 <= tail.length
      ? tail.subarray(z64Offset - tailStart, z64Offset - tailStart + 56)
      : await read(z64Offset, z64Offset + 56);
    const rv = view(rec);
    if (rv.getUint32(0, true) !== SIG_ZIP64_EOCD) throw new Error('ZIP: bad ZIP64 end-of-central-directory record');
    entries = u64(rv, 32);
    size = u64(rv, 40);
    offset = u64(rv, 48);
  }
  if (offset + size > fileSize) throw new Error(`ZIP: central directory (${offset}+${size}) beyond end of file (${fileSize})`);
  return { offset, size, entries };
}

/** Parse central-directory bytes into entries. */
export function parseCentralDirectory(cd: Uint8Array, expectedEntries?: number): ZipEntry[] {
  const dv = view(cd);
  const out: ZipEntry[] = [];
  const dec = new TextDecoder('utf-8');
  let o = 0;
  while (o + 46 <= cd.length && dv.getUint32(o, true) === SIG_CENTRAL) {
    const flags = dv.getUint16(o + 8, true);
    const method = dv.getUint16(o + 10, true);
    const crc = dv.getUint32(o + 16, true);
    let compressedSize = dv.getUint32(o + 20, true);
    let size = dv.getUint32(o + 24, true);
    const nameLen = dv.getUint16(o + 28, true);
    const extraLen = dv.getUint16(o + 30, true);
    const commentLen = dv.getUint16(o + 32, true);
    let localHeaderOffset = dv.getUint32(o + 42, true);
    const name = dec.decode(cd.subarray(o + 46, o + 46 + nameLen));
    // ZIP64 extended information extra field: only the fields that overflowed, in this order.
    let e = o + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = dv.getUint16(e, true);
      const len = dv.getUint16(e + 2, true);
      if (id === 0x0001) {
        let p = e + 4;
        if (size === 0xffffffff) {
          size = u64(dv, p);
          p += 8;
        }
        if (compressedSize === 0xffffffff) {
          compressedSize = u64(dv, p);
          p += 8;
        }
        if (localHeaderOffset === 0xffffffff) localHeaderOffset = u64(dv, p);
      }
      e += 4 + len;
    }
    out.push({ name, method, flags, crc32: crc, compressedSize, size, localHeaderOffset, headerHint: nameLen + extraLen });
    o = extraEnd + commentLen;
  }
  if (expectedEntries !== undefined && out.length !== expectedEntries) {
    throw new Error(`ZIP: central directory lists ${out.length} entries, end record says ${expectedEntries}`);
  }
  return out;
}

/** List every entry of an archive (directories included; filter on `name.endsWith('/')`). */
export async function listZip(read: ReadRange, fileSize: number): Promise<ZipEntry[]> {
  const loc = await locateCentralDirectory(read, fileSize);
  const cd = loc.size ? await read(loc.offset, loc.offset + loc.size) : new Uint8Array(0);
  return parseCentralDirectory(cd, loc.entries);
}

export interface RangeGroup {
  start: number;
  end: number;
  entries: ZipEntry[];
}

/** Bytes we fetch for one member (local header + data + slack), clipped to the file. */
function entrySpan(e: ZipEntry, fileSize: number): [number, number] {
  return [e.localHeaderOffset, Math.min(fileSize, e.localHeaderOffset + 30 + e.headerHint + e.compressedSize + LOCAL_SLACK)];
}

/**
 * Group members into as few Range requests as possible: neighbours closer than `maxGap` bytes share
 * one request, as long as the request stays under `maxSpan` bytes.
 */
export function planRanges(entries: readonly ZipEntry[], fileSize: number, maxGap = 1 << 20, maxSpan = 256 << 20): RangeGroup[] {
  const sorted = [...entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  const groups: RangeGroup[] = [];
  for (const e of sorted) {
    const [s, en] = entrySpan(e, fileSize);
    const g = groups[groups.length - 1];
    if (g && s - g.end <= maxGap && Math.max(g.end, en) - g.start <= maxSpan) {
      g.end = Math.max(g.end, en);
      g.entries.push(e);
    } else groups.push({ start: s, end: en, entries: [e] });
  }
  return groups;
}

/** Decompress one member given bytes starting at its local header. Verifies size and CRC-32. */
export async function readEntryAt(
  e: ZipEntry,
  bytesFromHeader: Uint8Array,
  read: ReadRange,
  inflateRaw: InflateRaw,
): Promise<Uint8Array> {
  if (e.flags & 1) throw new Error(`ZIP: ${e.name} is encrypted`);
  if (bytesFromHeader.length < 30) bytesFromHeader = await read(e.localHeaderOffset, e.localHeaderOffset + 30 + e.headerHint);
  const dv = view(bytesFromHeader);
  if (dv.getUint32(0, true) !== SIG_LOCAL) throw new Error(`ZIP: ${e.name}: no local header at offset ${e.localHeaderOffset}`);
  const dataStart = 30 + dv.getUint16(26, true) + dv.getUint16(28, true);
  let data: Uint8Array;
  if (dataStart + e.compressedSize <= bytesFromHeader.length) data = bytesFromHeader.subarray(dataStart, dataStart + e.compressedSize);
  else data = await read(e.localHeaderOffset + dataStart, e.localHeaderOffset + dataStart + e.compressedSize);
  let out: Uint8Array;
  if (e.method === 0) out = data;
  else if (e.method === 8) out = inflateRaw(data);
  else throw new Error(`ZIP: ${e.name}: unsupported compression method ${e.method} (only stored/deflate)`);
  if (out.length !== e.size) throw new Error(`ZIP: ${e.name}: size ${out.length} != ${e.size} from central directory`);
  const c = crc32(out);
  if (c !== e.crc32) throw new Error(`ZIP: ${e.name}: CRC-32 mismatch (${c.toString(16)} != ${e.crc32.toString(16)}); corrupt transfer`);
  return out;
}

/**
 * Extract the given members with as few reads as possible, calling `onEntry` for each (in offset
 * order). `onGroup` is told about every read before it is made (for progress logs).
 */
export async function extractEntries(
  read: ReadRange,
  fileSize: number,
  entries: readonly ZipEntry[],
  inflateRaw: InflateRaw,
  onEntry: (e: ZipEntry, data: Uint8Array) => void | Promise<void>,
  opts: { maxGap?: number; maxSpan?: number; onGroup?: (g: RangeGroup, index: number, count: number) => void } = {},
): Promise<void> {
  const groups = planRanges(entries, fileSize, opts.maxGap, opts.maxSpan);
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    opts.onGroup?.(g, gi, groups.length);
    const buf = await read(g.start, g.end);
    for (const e of g.entries) {
      const rel = e.localHeaderOffset - g.start;
      await onEntry(e, await readEntryAt(e, buf.subarray(rel), read, inflateRaw));
    }
  }
}
