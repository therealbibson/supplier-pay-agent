import { NextResponse } from "next/server";
import { TEXTILE_API } from "@/lib/config";

/** POST /api/rfq/preview — free Textile estimate, no wallet or signature. */
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const res = await fetch(`${TEXTILE_API}/rfq/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      // Textile has no corridor for this pair at all (e.g. local→local
      // or CELO→local: "No RFQ corridor for this pair"). Report it as a
      // plain no-quote so the UI can explain the pair is unavailable
      // instead of showing a raw error.
      const reason = (
        json as { error?: { details?: { reason?: string } } }
      ).error?.details?.reason;
      if (reason === "corridor_unavailable") {
        return NextResponse.json({
          data: { status: "no_quote", reason },
        });
      }
      // Forward Textile's real error (message/code/reason) instead of
      // only the HTTP status — a bare "Textile preview failed: 400"
      // hides whether it was an invalid pair, a bad amount, or
      // something else, and the UI can only show what this route
      // returns. (The firm-quote route already does this.)
      const textileError = (
        json as {
          error?: {
            code?: string;
            message?: string;
            details?: Record<string, unknown>;
          };
        }
      ).error;
      const detail =
        textileError?.message ??
        textileError?.code ??
        `Textile preview failed: ${res.status}`;
      return NextResponse.json(
        {
          error: detail,
          reason: (textileError?.details as { reason?: string } | undefined)
            ?.reason,
          details: textileError?.details,
          status: res.status,
        },
        { status: res.status === 429 ? 429 : 502 },
      );
    }
    return NextResponse.json(json);
  } catch (err) {
    const message =
      err instanceof Error && err.name === "TimeoutError"
        ? "Textile preview timed out — please try again."
        : "Could not reach Textile — please try again.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
