import "server-only";
import { cookies } from "next/headers";
import { signPayload, verifySignedToken } from "@/lib/course-continuity/crypto";
import { createAdminClientAsync } from "@/lib/supabase/admin";

export const IMPERSONATE_COOKIE = "dsx_impersonate";
export const IMPERSONATE_MAX_AGE = 60 * 60 * 2;

export type Impersonation = { adminId: string; studentId: string; studentName: string; exp: number };

export async function createImpersonationToken(adminId: string, studentId: string, studentName: string) {
  const payload: Impersonation = {
    adminId,
    studentId,
    studentName,
    exp: Math.floor(Date.now() / 1000) + IMPERSONATE_MAX_AGE,
  };
  return signPayload(JSON.stringify(payload));
}

export async function readImpersonation(): Promise<Impersonation | null> {
  try {
    const token = cookies().get(IMPERSONATE_COOKIE)?.value;
    if (!token) return null;
    const json = await verifySignedToken(token);
    if (!json) return null;
    const p = JSON.parse(json) as Impersonation;
    if (!p.adminId || !p.studentId || p.exp * 1000 < Date.now()) return null;
    return p;
  } catch {
    return null;
  }
}

export async function logImpersonation(adminId: string, studentId: string, action: string) {
  try {
    const admin = await createAdminClientAsync();
    await admin.from("admin_impersonation_log").insert({ admin_id: adminId, student_id: studentId, action });
  } catch {
    // logging must never break the session
  }
}

/** Closest email matches: edit distance <= 3 on full address. */
export function closestEmails(target: string, candidates: string[], limit = 5): string[] {
  const t = target.trim().toLowerCase();
  const dist = (a: string, b: string) => {
    const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = dp[0];
      dp[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const cur = dp[j];
        dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = cur;
      }
    }
    return dp[b.length];
  };
  return candidates
    .map((c) => ({ c, d: dist(t, c.toLowerCase()) }))
    .filter((x) => x.d <= 3)
    .sort((a, b) => a.d - b.d)
    .slice(0, limit)
    .map((x) => x.c);
}

/** True when auth user is the admin impersonating exactly this student. */
export async function isImpersonatingStudent(authUserId: string, studentId: string) {
  const imp = await readImpersonation();
  return Boolean(imp && imp.adminId === authUserId && imp.studentId === studentId);
}
