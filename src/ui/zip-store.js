import { crc32 } from '../case-file.js';

// A ZIP archive holding one file, stored without compression, and the way back. Used where
// the page may only hand out files of a few common types (a published Artifact): an STL or a
// case file then travels inside a .zip.

const encoder = new TextEncoder();

// `data`: ArrayBuffer, typed array or string. Returns a Uint8Array.
export function zipStore(name, data) {
  const bytes =
      typeof data === 'string'
        ? encoder.encode(data)
        : data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    file = encoder.encode(name),
    crc = crc32(bytes),
    out = new Uint8Array(30 + file.length + bytes.length + 46 + file.length + 22),
    view = new DataView(out.buffer);
  // The fields a local header and a central directory entry share, from `at`.
  const common = (at) => {
    view.setUint16(at, 20, true); // version needed
    view.setUint16(at + 2, 0x0800, true); // the name is UTF-8
    view.setUint16(at + 4, 0, true); // stored
    view.setUint16(at + 6, 0, true); // time
    view.setUint16(at + 8, 0x21, true); // date: 1980-01-01
    view.setUint32(at + 10, crc, true);
    view.setUint32(at + 14, bytes.length, true);
    view.setUint32(at + 18, bytes.length, true);
    view.setUint16(at + 22, file.length, true);
  };
  view.setUint32(0, 0x04034b50, true);
  common(4);
  out.set(file, 30);
  out.set(bytes, 30 + file.length);
  const directory = 30 + file.length + bytes.length;
  view.setUint32(directory, 0x02014b50, true);
  view.setUint16(directory + 4, 20, true); // version made by
  common(directory + 6);
  out.set(file, directory + 46);
  const end = directory + 46 + file.length;
  view.setUint32(end, 0x06054b50, true);
  view.setUint16(end + 8, 1, true);
  view.setUint16(end + 10, 1, true);
  view.setUint32(end + 12, 46 + file.length, true);
  view.setUint32(end + 16, directory, true);
  return out;
}

// The file inside an archive made by zipStore: { name, data: ArrayBuffer }. null when the
// buffer is not a ZIP whose first entry is stored uncompressed with its size in the header.
export function unzipStored(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 30 || view.getUint32(0, true) !== 0x04034b50) return null;
  const flags = view.getUint16(6, true),
    size = view.getUint32(18, true),
    nameLength = view.getUint16(26, true),
    start = 30 + nameLength + view.getUint16(28, true);
  if (view.getUint16(8, true) !== 0 || flags & 8 || start + size > buffer.byteLength) return null;
  const data = buffer.slice(start, start + size);
  if (crc32(new Uint8Array(data)) !== view.getUint32(14, true)) return null;
  return { name: new TextDecoder().decode(new Uint8Array(buffer, 30, nameLength)), data };
}
