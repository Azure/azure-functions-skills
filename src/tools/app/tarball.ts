import { gunzipSync } from 'node:zlib';

export interface ArchiveFile {
  /** Forward-slash path relative to the extracted folder. */
  path: string;
  content: Buffer;
}

const BLOCK = 512;
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
const MAX_FILES = 5000;

function readString(block: Buffer, offset: number, length: number): string {
  const slice = block.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf-8');
}

function readOctal(block: Buffer, offset: number, length: number): number {
  const text = readString(block, offset, length).trim();
  return text ? parseInt(text, 8) : 0;
}

function paxPath(data: Buffer): string | undefined {
  let offset = 0;
  let path: string | undefined;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number(data.subarray(offset, space).toString('utf-8'));
    if (!Number.isInteger(length) || length <= 0) break;
    const record = data.subarray(space + 1, offset + length - 1).toString('utf-8');
    const eq = record.indexOf('=');
    if (eq !== -1 && record.slice(0, eq) === 'path') path = record.slice(eq + 1);
    offset += length;
  }
  return path;
}

function safeRelative(path: string): string {
  const parts = path.split('/').filter(part => part !== '' && part !== '.');
  if (path.startsWith('/') || path.includes('\\') || /^[a-zA-Z]:/.test(path) || parts.some(part => part === '..')) {
    throw new Error(`Unsafe path in template archive: ${path}`);
  }
  return parts.join('/');
}

/**
 * Extracts regular files from a GitHub tarball. Drops the top folder GitHub adds,
 * keeps only `folder` (`.` for the whole repository), and skips links.
 */
export function extractTarGz(archive: Buffer, folder: string): ArchiveFile[] {
  const tar = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
  const prefix = safeRelative(folder);
  const files: ArchiveFile[] = [];
  let offset = 0;
  let nextPath: string | undefined;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every(byte => byte === 0)) break;
    const size = readOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);
    const data = tar.subarray(offset + BLOCK, offset + BLOCK + size);
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x') { nextPath = paxPath(data); continue; }
    if (type === 'L') { nextPath = readString(data, 0, data.length); continue; }
    if (type === 'g') continue;

    const ustarPrefix = readString(header, 345, 155);
    const name = nextPath ?? (ustarPrefix ? `${ustarPrefix}/${readString(header, 0, 100)}` : readString(header, 0, 100));
    nextPath = undefined;
    if (type !== '0' && type !== '7') continue;

    const withoutTop = name.split('/').slice(1).join('/');
    const relative = safeRelative(withoutTop);
    if (!relative) continue;
    let path = relative;
    if (prefix) {
      if (!relative.startsWith(`${prefix}/`)) continue;
      path = relative.slice(prefix.length + 1);
    }
    files.push({ path, content: Buffer.from(data) });
    if (files.length > MAX_FILES) throw new Error(`The template archive has more than ${MAX_FILES} files.`);
  }
  return files;
}
