/** Accept a transport BOM and leading PDF whitespace without changing source offsets or hashes. */
export function hasPdfHeader(bytes: Uint8Array): boolean {
  let at = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (
    at < Math.min(bytes.length, 1024) &&
    [0, 9, 10, 12, 13, 32].includes(bytes[at]!)
  )
    at++;
  return (
    at < 1024 &&
    bytes[at] === 0x25 &&
    bytes[at + 1] === 0x50 &&
    bytes[at + 2] === 0x44 &&
    bytes[at + 3] === 0x46 &&
    bytes[at + 4] === 0x2d
  );
}
