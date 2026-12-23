import { createHash } from "node:crypto";

/** The same parts always give the same salt. It is a positive bigint for Postgres. */
export function saltFrom(...parts: (string | number)[]): string {
  const hash = createHash("sha256").update(JSON.stringify(parts)).digest();
  return (hash.readBigUInt64BE() >> 1n).toString();
}

/** Numbers from 0 to 1, always the same ones for the same parts (mulberry32). */
export function randomFrom(...parts: (string | number)[]): () => number {
  let state = Number(BigInt(saltFrom(...parts)) & 0xffffffffn);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function shuffle<T>(items: T[], random: () => number): T[] {
  const shuffled = [...items];
  for (let last = shuffled.length - 1; last > 0; last--) {
    const other = Math.floor(random() * (last + 1));
    [shuffled[last], shuffled[other]] = [shuffled[other]!, shuffled[last]!];
  }
  return shuffled;
}
