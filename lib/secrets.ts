import { createHash, timingSafeEqual } from "node:crypto";

// Compares secrets in constant time (hashing first equalises lengths).
export function safeEqual(a: string, b: string) {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
}
