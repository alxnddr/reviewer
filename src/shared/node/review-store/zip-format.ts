export const TYPE_FILE = 0o100_000;
export const TYPE_DIRECTORY = 0o040_000;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) === 0 ? value >>> 1 : 0xed_b8_83_20 ^ (value >>> 1);
  }
  return value;
});

const ALL_ONES = 0xff_ff_ff_ff;
const UINT32_RANGE = 2 ** 32;

export function crc32(bytes: Uint8Array): number {
  let crc = ALL_ONES;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  const signed = crc ^ ALL_ONES;
  return signed < 0 ? signed + UINT32_RANGE : signed;
}
