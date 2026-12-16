import { connection } from "next/server";
import { currentTraceparent } from "./server";

// Web Monitor kit for Next.js: links browser errors on this page to the
// server request that rendered it. The browser script finds the tag
// anywhere in the page, including when it streams in after a Suspense
// boundary.
//
// It reads the current request, so the page renders per request; a static
// or cached page would otherwise keep the trace id of the request that built
// it. With cacheComponents, wrap it in <Suspense fallback={null}>.
export async function TraceMeta() {
  await connection();
  const traceparent = currentTraceparent();
  return traceparent ? <meta name="traceparent" content={traceparent} /> : null;
}
