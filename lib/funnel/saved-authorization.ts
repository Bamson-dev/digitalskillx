/**
 * Saved reusable card authorization capture (pure core, no server-only
 * imports so unit tests can import this module directly).
 *
 * Rules:
 * - The payment is re-verified with Paystack by the caller-supplied verify
 *   function; the webhook payload alone never saves an authorization.
 * - Only a verified successful payment with a reusable authorization from a
 *   card channel is saved. Bank transfer, USSD and every other non-card
 *   channel are skipped, as are non-reusable authorizations.
 * - Saving is an idempotent upsert keyed by student (one row per student),
 *   so webhook retries and duplicate deliveries converge on one row.
 * - Outcomes are logged with the reference and channel only: never the
 *   authorization code, card digits, email or any secret.
 * - Capturing never enables one-click charging; that stays behind its own
 *   default-OFF setting and explicit buyer tap.
 */

export type VerifiedAuthorizationLike = {
  authorization_code?: string | null;
  last4?: string | null;
  reusable?: boolean | null;
  channel?: string | null;
};

export type VerifiedPaymentLike = {
  status?: string | null;
  authorization?: VerifiedAuthorizationLike | null;
} | null;

export type SavedAuthorizationRow = {
  student_id: string;
  email: string;
  authorization_code: string;
  last4: string | null;
  reusable: boolean;
  channel: string | null;
  updated_at: string;
};

export type CaptureOutcome =
  | "saved"
  | "skipped_not_success"
  | "skipped_no_authorization"
  | "skipped_not_reusable"
  | "skipped_channel"
  | "skipped_no_student"
  | "error";

export type CaptureResult = {
  last4: string | null;
  reusable: boolean;
  outcome: CaptureOutcome;
};

/** Channels whose authorization may be reused for a later one-click charge. */
const REUSABLE_CHANNELS = new Set(["card"]);

export function decideSavedAuthorization(args: {
  verified: VerifiedPaymentLike;
  studentId: string | null;
  email: string;
  now?: Date;
}): { outcome: CaptureOutcome; row: SavedAuthorizationRow | null; last4: string | null; reusable: boolean; channel: string | null } {
  const verified = args.verified;
  if (!verified || verified.status !== "success") {
    return { outcome: "skipped_not_success", row: null, last4: null, reusable: false, channel: null };
  }
  const auth = verified.authorization;
  const channel = auth?.channel ? String(auth.channel).trim().toLowerCase() : null;
  if (!auth?.authorization_code) {
    return { outcome: "skipped_no_authorization", row: null, last4: null, reusable: false, channel };
  }
  if (channel && !REUSABLE_CHANNELS.has(channel)) {
    // Bank transfer, USSD, bank, QR and similar authorizations must never
    // be saved for one-click, even if a payload claims reusable.
    return { outcome: "skipped_channel", row: null, last4: null, reusable: false, channel };
  }
  if (!auth.reusable) {
    return {
      outcome: "skipped_not_reusable",
      row: null,
      last4: auth.last4 ?? null,
      reusable: false,
      channel,
    };
  }
  if (!args.studentId) {
    return {
      outcome: "skipped_no_student",
      row: null,
      last4: auth.last4 ?? null,
      reusable: true,
      channel,
    };
  }
  return {
    outcome: "saved",
    row: {
      student_id: args.studentId,
      email: args.email.trim().toLowerCase(),
      authorization_code: auth.authorization_code,
      last4: auth.last4 ?? null,
      reusable: true,
      channel,
      updated_at: (args.now ?? new Date()).toISOString(),
    },
    last4: auth.last4 ?? null,
    reusable: true,
    channel,
  };
}

export type CaptureLog = (
  level: "info" | "warn" | "error",
  outcome: CaptureOutcome,
  meta: { reference: string; channel: string | null },
) => void;

export async function captureSavedAuthorizationWithDeps(args: {
  reference: string;
  studentId: string | null;
  email: string;
  verify: (reference: string) => Promise<VerifiedPaymentLike>;
  upsert: (row: SavedAuthorizationRow) => Promise<{ error: { message?: string } | null }>;
  log: CaptureLog;
  now?: Date;
}): Promise<CaptureResult> {
  try {
    const verified = await args.verify(args.reference);
    const decision = decideSavedAuthorization({
      verified,
      studentId: args.studentId,
      email: args.email,
      now: args.now,
    });
    if (decision.outcome !== "saved" || !decision.row) {
      args.log("info", decision.outcome, { reference: args.reference, channel: decision.channel });
      return { last4: decision.last4, reusable: decision.reusable, outcome: decision.outcome };
    }
    const { error } = await args.upsert(decision.row);
    if (error) {
      args.log("error", "error", { reference: args.reference, channel: decision.channel });
      return { last4: null, reusable: false, outcome: "error" };
    }
    args.log("info", "saved", { reference: args.reference, channel: decision.channel });
    return { last4: decision.last4, reusable: true, outcome: "saved" };
  } catch {
    args.log("error", "error", { reference: args.reference, channel: null });
    return { last4: null, reusable: false, outcome: "error" };
  }
}
