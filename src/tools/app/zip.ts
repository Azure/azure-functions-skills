export interface ZipEntry {
  name: string;
  size: number;
  compressedSize: number;
  /** Byte offset of the local file header. */
  offset: number;
  /** Raw central-directory record, reused when filtering. */
  record: Buffer;
}

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const DESCRIPTOR_SIGNATURE = 0x08074b50;
const END_MIN = 22;

function fail(message: string): never {
  throw new Error(`Invalid zip: ${message}`);
}

/** Reads the central directory. ZIP64 archives (over 4 GB or 65535 entries) are not supported. */
export function readZip(zip: Buffer): ZipEntry[] {
  let end = -1;
  for (let i = zip.length - END_MIN; i >= Math.max(0, zip.length - END_MIN - 0xffff); i--) {
    if (zip.readUInt32LE(i) === END_SIGNATURE) {
      end = i;
      break;
    }
  }
  if (end < 0) fail('no end of central directory record.');
  const count = zip.readUInt16LE(end + 10);
  let position = zip.readUInt32LE(end + 16);
  if (count === 0xffff || position === 0xffffffff) fail('ZIP64 is not supported.');
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (position + 46 > zip.length || zip.readUInt32LE(position) !== CENTRAL_SIGNATURE) fail('broken central directory.');
    const nameLength = zip.readUInt16LE(position + 28);
    const length = 46 + nameLength + zip.readUInt16LE(position + 30) + zip.readUInt16LE(position + 32);
    entries.push({
      name: zip.toString('utf-8', position + 46, position + 46 + nameLength).replaceAll('\\', '/'),
      compressedSize: zip.readUInt32LE(position + 20),
      size: zip.readUInt32LE(position + 24),
      offset: zip.readUInt32LE(position + 42),
      record: zip.subarray(position, position + length),
    });
    position += length;
  }
  return entries;
}

/** Copies the kept entries byte for byte (no recompression) into a new archive. */
export function filterZip(zip: Buffer, entries: readonly ZipEntry[], keep: (entry: ZipEntry) => boolean): Buffer {
  const locals: Buffer[] = [];
  const records: Buffer[] = [];
  let offset = 0;
  for (const entry of entries.filter(keep)) {
    const start = entry.offset;
    if (zip.readUInt32LE(start) !== LOCAL_SIGNATURE) fail(`broken local header for ${entry.name}.`);
    const flags = zip.readUInt16LE(start + 6);
    let length = 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28) + entry.compressedSize;
    if (flags & 0x08) length += zip.readUInt32LE(start + length) === DESCRIPTOR_SIGNATURE ? 16 : 12;
    if (start + length > zip.length) fail(`${entry.name} runs past the end of the archive.`);
    locals.push(zip.subarray(start, start + length));
    const record = Buffer.from(entry.record);
    record.writeUInt32LE(offset, 42);
    records.push(record);
    offset += length;
  }
  const directory = Buffer.concat(records);
  const end = Buffer.alloc(END_MIN);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(records.length, 8);
  end.writeUInt16LE(records.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
