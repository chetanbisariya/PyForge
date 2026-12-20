/**
 * Minimal ZIP writer (STORE method, no compression) so the web build can
 * download the workspace as a .zip without a dependency. Pure and
 * unit-tested; archives are readable by standard unzip tools.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export function createZip(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  const u16 = (v: number) => new Uint8Array([v & 0xff, (v >>> 8) & 0xff]);
  const u32 = (v: number) =>
    new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
  const push = (chunk: Uint8Array) => {
    chunks.push(chunk);
    offset += chunk.length;
  };

  for (const entry of entries) {
    const name = encoder.encode(entry.name.replace(/\\/g, "/"));
    const crc = crc32(entry.data);
    const localOffset = offset;
    // Local file header
    push(u32(0x04034b50));
    push(u16(20)); // version needed
    push(u16(0x0800)); // UTF-8 filename flag
    push(u16(0)); // STORE
    push(u16(0)); // mod time
    push(u16(0x21)); // mod date (1980-01-01)
    push(u32(crc));
    push(u32(entry.data.length));
    push(u32(entry.data.length));
    push(u16(name.length));
    push(u16(0)); // extra length
    push(name);
    push(entry.data);

    // Central directory entry (assembled separately, appended at the end)
    const cd: Uint8Array[] = [];
    const cdPush = (chunk: Uint8Array) => cd.push(chunk);
    cdPush(u32(0x02014b50));
    cdPush(u16(20)); // version made by
    cdPush(u16(20)); // version needed
    cdPush(u16(0x0800));
    cdPush(u16(0));
    cdPush(u16(0));
    cdPush(u16(0x21));
    cdPush(u32(crc));
    cdPush(u32(entry.data.length));
    cdPush(u32(entry.data.length));
    cdPush(u16(name.length));
    cdPush(u16(0)); // extra
    cdPush(u16(0)); // comment
    cdPush(u16(0)); // disk number
    cdPush(u16(0)); // internal attrs
    cdPush(u32(0)); // external attrs
    cdPush(u32(localOffset));
    cdPush(name);
    central.push(...cd);
  }

  const centralStart = offset;
  for (const chunk of central) push(chunk);
  const centralSize = offset - centralStart;
  push(u32(0x06054b50));
  push(u16(0));
  push(u16(0));
  push(u16(entries.length));
  push(u16(entries.length));
  push(u32(centralSize));
  push(u32(centralStart));
  push(u16(0)); // comment length

  const out = new Uint8Array(offset);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
