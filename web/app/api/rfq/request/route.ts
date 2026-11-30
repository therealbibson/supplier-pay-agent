import { NextResponse } from "next/server";
import { TEXTILE_API } from "@/lib/config";

/**
 * POST /api/rfq/request — firm Textile quote.
 * The firm request can block up to ~70 s while makers answer, so this
 * route runs long (maxDuration 75) and the client waits up to 75 s.
 * Sends unsigned first; if Textile answers 401 proof_of_control_required,
 * the client signs the TakerControl message and retries with takerProof.
 */
export const maxDuration = 75;

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const res = await fetch(`${TEXTILE_API}/rfq/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(75_000),
    });
    const json = await res.json().catch(() => ({}));
    if (res.status === 401) {
      const reason = (json as { error?: { details?: { reason?: string } } })
        .error?.details?.reason;
      if (reason === "proof_of_control_required") {
        return NextResponse.json(
          { error: "proof_of_control_required", reason },
          { status: 401 },
        );
      }
    }
    if (!res.ok) {
      // Forward Textile's real error (code/message/reason) instead of only
      // the HTTP status — a bare "Textile quote failed: 400" hides whether
      // it was insufficient_funds, an invalid proof, or something else,
      // and the UI can only show what this route returns.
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
        `Textile quote failed: ${res.status}`;
      return NextResponse.json(
        {
          error: detail,
          reason: (textileError?.details as { reason?: string } | undefined)
            ?.reason,
          // The full details carry the numbers that explain the failure
          // (e.g. required/available for insufficient_funds) — the UI
          // shows them so a rejection can be diagnosed, not just retried.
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
        ? "Textile is taking too long to quote — please try again."
        : "Could not reach Textile — please try again.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
