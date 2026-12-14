import "server-only";
import { normalizeLoginEmail, studentFacingLoginError } from "@/lib/auth/login-errors";
import { createAuthOnlyClient } from "@/lib/db/client";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import {
  reconcileOrphanCertificatesForEmail,
  syncStudentCourseAccess,
} from "@/lib/admin-student-onboarding";

export type LoginSession = {
  access_token: string;
  refresh_token: string;
};


export async function runStudentLogin(params: {
  email: string;
  password: string;
}): Promise<
  | { ok: true; session: LoginSession; userId: string; role: string }
  | { ok: false; error: string }
> {
  const email = normalizeLoginEmail(params.email);
  const password = params.password;
  if (!email || !password) {
    return { ok: false, error: "Email and password are required." };
  }

  const authClient = createAuthOnlyClient();

  const { data, error } = await authClient.auth.signInWithPassword({ email, password });
  if (error) return { ok: false, error: studentFacingLoginError(error.message) };
  if (!data.session) { console.error("[auth/login] no session returned"); return { ok: false, error: studentFacingLoginError("no session") }; }

  try {
    const admin = await createAdminClientAsync();
    const fullName =
      (data.user.user_metadata?.full_name as string | undefined) ??
      (data.user.user_metadata?.name as string | undefined) ??
      email.split("@")[0];

    const { data: existing, error: existingError } = await admin
      .from("profiles")
      .select("id, is_suspended, role")
      .eq("id", data.user.id)
      .maybeSingle();
    if (existingError) throw new Error(existingError.message);

    if (existing?.is_suspended) {
      return {
        ok: false,
        error: studentFacingLoginError("account suspended"),
      };
    }

    if (!existing) {
      const { error: insertError } = await admin.from("profiles").insert({
        id: data.user.id,
        email,
        full_name: fullName,
        role: "student",
        is_suspended: false,
      });
      if (insertError) throw new Error(insertError.message);
    } else {
      // Never overwrite role / is_suspended on login — that would unsuspend banned students.
      const { error: updateError } = await admin
        .from("profiles")
        .update({
          email,
          full_name: fullName,
        })
        .eq("id", data.user.id);
      if (updateError) throw new Error(updateError.message);
    }

    await admin
      .from("profiles")
      .update({ last_active_at: new Date().toISOString() })
      .eq("id", data.user.id);

    const { data: verified, error: verifyError } = await admin
      .from("profiles")
      .select("id, is_suspended, role")
      .eq("id", data.user.id)
      .maybeSingle();
    if (verifyError) throw new Error(verifyError.message);
    if (!verified) throw new Error("Profile was not created.");
    if (verified.is_suspended) {
      return {
        ok: false,
        error: studentFacingLoginError("account suspended"),
      };
    }

    // Account maintenance must not turn a valid password into a failed login.
    // These idempotent repairs also run from dashboard/course reads, so a
    // transient data-plane error can safely be retried after the session starts.
    try {
      await syncStudentCourseAccess(admin, {
        authUserId: data.user.id,
        profileEmail: email,
      });
    } catch (repairError) {
      console.error("[auth/login] course access reconciliation failed", repairError);
    }

    try {
      const { data: authUserData } = await admin.auth.admin.getUserById(data.user.id);
      const authEmail = authUserData.user?.email?.trim().toLowerCase() ?? email;
      await reconcileOrphanCertificatesForEmail(admin, {
        authUserId: data.user.id,
        email: authEmail,
      });
      if (authEmail !== email) {
        await reconcileOrphanCertificatesForEmail(admin, {
          authUserId: data.user.id,
          email,
        });
      }
    } catch (repairError) {
      console.error("[auth/login] certificate reconciliation failed", repairError);
    }

    return {
      ok: true,
      userId: data.user.id,
      role: verified.role,
      session: {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
      },
    };
  } catch (err) {
    console.error("[auth/login] profile load failed", err);
    return { ok: false, error: studentFacingLoginError(err instanceof Error ? err.message : "") };
  }
}
