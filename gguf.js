// Reads <arch>.block_count from a GGUF header. Only the first 16 MB is read.
const fs = require('fs');

const SIZES = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

// Parse a buffer; returns block_count or null.
function parse(b) {
  let p = 0;
  const u32 = () => { const v = b.readUInt32LE(p); p += 4; return v; };
  const u64 = () => { const v = Number(b.readBigUInt64LE(p)); p += 8; return v; };
  const str = () => { const n = u64(); const s = b.toString('utf8', p, p + n); p += n; return s; };
  // returns value for u32/i32/u64/i64 (numbers), skips everything else
  const value = (t) => {
    if (t === 8) { str(); return undefined; }
    if (t === 9) {
      const et = u32(), n = u64();
      if (et === 8) { for (let i = 0; i < n; i++) str(); }
      else if (et === 9) { for (let i = 0; i < n; i++) value(9); } // nested arrays: rare
      else p += n * SIZES[et];
      return undefined;
    }
    const sz = SIZES[t];
    if (sz === undefined) throw new Error('bad type ' + t);
    let v;
    if (t === 4 || t === 5) v = t === 4 ? b.readUInt32LE(p) : b.readInt32LE(p);
    else if (t === 10 || t === 11) v = Number(b.readBigUInt64LE(p));
    p += sz;
    return v;
  };
  try {
    if (b.toString('latin1', 0, 4) !== 'GGUF') return null;
    p = 4;
    const ver = u32();
    if (ver < 2) return null;
    u64(); // tensor_count
    const kv = u64();
    for (let i = 0; i < kv; i++) {
      const key = str(), t = u32(), v = value(t);
      if (key.endsWith('.block_count') && typeof v === 'number') return v;
    }
  } catch (e) { /* truncated buffer or unknown type */ }
  return null;
}

function blockCount(file) {
  // ponytail: if a huge tokenizer array pushes block_count past 16 MB we just return null (caller falls back to 99)
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(16 * 1024 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return parse(buf.subarray(0, n));
  } catch (e) { return null; } finally { fs.closeSync(fd); }
}

module.exports = { blockCount, parse };

if (require.main === module) {
  const assert = require('assert');
  const parts = [];
  const u32 = (n) => { const x = Buffer.alloc(4); x.writeUInt32LE(n); return x; };
  const u64 = (n) => { const x = Buffer.alloc(8); x.writeBigUInt64LE(BigInt(n)); return x; };
  const str = (s) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  parts.push(Buffer.from('GGUF'), u32(3), u64(0), u64(3));
  parts.push(str('general.name'), u32(8), str('tiny'));                       // string kv
  parts.push(str('tokenizer.tokens'), u32(9), u32(8), u64(2), str('a'), str('bcd')); // array of strings
  parts.push(str('llama.block_count'), u32(4), u32(36));                      // target
  assert.strictEqual(parse(Buffer.concat(parts)), 36);
  console.log('gguf self-check OK');
}
