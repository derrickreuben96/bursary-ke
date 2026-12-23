import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") ?? "*";
const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function sanitizeForEmail(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
}

const MIN_PASSWORD_LENGTH = 10;
const LEGACY_DEFAULT_PASSWORD = "123" + "456";

/** Unique, unguessable password for one account. Never shared between accounts. */
function generatePassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}-${out.slice(12)}`;
}

function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== "string" || pw.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (/^\d+$/.test(pw)) return "Password cannot be numbers only";
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: "Invalid token" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: roleData } = await adminClient
      .from("user_roles").select("role")
      .eq("user_id", user.id).eq("role", "admin").maybeSingle();

    if (!roleData) {
      return new Response(JSON.stringify({ error: "Admin role required" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const { action } = body;

    if (action === "create_user") {
      const { email, password, role, displayName, assignedCounty, assignedWard } = body;

      if (!email || !password || !role) {
        return new Response(JSON.stringify({ error: "Missing required fields" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      if (!["county_commissioner", "county_treasury"].includes(role)) {
        return new Response(JSON.stringify({ error: "Invalid role" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const createPwProblem = passwordProblem(password);
      if (createPwProblem) {
        return new Response(JSON.stringify({ error: createPwProblem }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      if (role === "county_commissioner" && !assignedWard) {
        return new Response(JSON.stringify({ error: "Commissioner must be assigned a ward" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (role === "county_treasury" && !assignedCounty) {
        return new Response(JSON.stringify({ error: "Treasury user must be assigned a county" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: newUser, error: createError } = await adminClient.auth.admin.createUser({
        email, password, email_confirm: true,
      });

      if (createError) {
        return new Response(JSON.stringify({ error: createError.message }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      await adminClient.from("user_roles").insert({ user_id: newUser.user.id, role });
      await adminClient.from("profiles").insert({
        user_id: newUser.user.id, email,
        display_name: displayName || email,
        assigned_county: assignedCounty || null,
        assigned_ward: assignedWard || null,
        password_changed_at: new Date().toISOString(),
      });

      return new Response(JSON.stringify({
        success: true, userId: newUser.user.id,
        message: `${role} account created for ${email}`,
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "bulk_create") {
      const { accounts } = body;
      if (!Array.isArray(accounts) || accounts.length === 0) {
        return new Response(JSON.stringify({ error: "No accounts provided" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      if (accounts.length > 25) {
        return new Response(JSON.stringify({ error: "At most 25 accounts per request" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const results: { email: string; success: boolean; error?: string }[] = [];
      // One-time credentials, returned to the admin for secure hand-over.
      const credentials: { email: string; password: string }[] = [];

      for (const acc of accounts) {
        const { email, role, displayName, assignedCounty, assignedWard } = acc;
        // Any password supplied by the caller is ignored: each account gets its own.
        const password = generatePassword();
        try {
          if (!email || !["county_commissioner", "county_treasury"].includes(role)) {
            results.push({ email, success: false, error: "Invalid account" });
            continue;
          }
          // Check if email already exists in profiles
          const { data: existing } = await adminClient
            .from("profiles").select("id").eq("email", email).maybeSingle();
          if (existing) {
            results.push({ email, success: false, error: "Already exists" });
            continue;
          }

          const { data: newUser, error: createError } = await adminClient.auth.admin.createUser({
            email, password, email_confirm: true,
          });

          if (createError) {
            results.push({ email, success: false, error: createError.message });
            continue;
          }

          await adminClient.from("user_roles").insert({ user_id: newUser.user.id, role });
          await adminClient.from("profiles").insert({
            user_id: newUser.user.id, email,
            display_name: displayName || email,
            assigned_county: assignedCounty || null,
            assigned_ward: assignedWard || null,
            password_changed_at: new Date().toISOString(),
          });

          results.push({ email, success: true });
          credentials.push({ email, password });
        } catch (e) {
          results.push({ email, success: false, error: e instanceof Error ? e.message : "Unknown error" });
        }
      }

      const created = results.filter(r => r.success).length;
      const skipped = results.filter(r => !r.success).length;

      return new Response(JSON.stringify({
        success: true, created, skipped, total: accounts.length, results, credentials,
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "rotate_default_passwords") {
      // Finds staff accounts that still accept the old shared default password
      // and gives each one its own new password.
      const { userIds } = body;
      if (!Array.isArray(userIds) || userIds.length === 0 || userIds.length > 25) {
        return new Response(JSON.stringify({ error: "Provide between 1 and 25 userIds" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: targets } = await adminClient
        .from("profiles").select("user_id, email").in("user_id", userIds);
      const { data: adminRows } = await adminClient
        .from("user_roles").select("user_id").eq("role", "admin").in("user_id", userIds);
      const adminIds = new Set((adminRows || []).map((r) => r.user_id));

      const credentials: { email: string; password: string }[] = [];
      let checked = 0;
      let rateLimited = false;

      for (const t of targets || []) {
        if (adminIds.has(t.user_id) || t.user_id === user.id) continue;
        const probe = createClient(supabaseUrl, anonKey, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const { data: signIn, error: signInErr } = await probe.auth.signInWithPassword({
          email: t.email, password: LEGACY_DEFAULT_PASSWORD,
        });
        if (signInErr && signInErr.status === 429) { rateLimited = true; break; }
        checked++;
        if (signInErr || !signIn?.session) continue;
        await probe.auth.signOut();

        const password = generatePassword();
        const { error: pwError } = await adminClient.auth.admin.updateUserById(t.user_id, { password });
        if (pwError) continue;
        await adminClient.from("profiles").update({
          password_changed_at: new Date().toISOString(),
        }).eq("user_id", t.user_id);
        credentials.push({ email: t.email, password });
      }

      return new Response(JSON.stringify({
        success: true, checked, rotated: credentials.length, rateLimited, credentials,
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "list_users") {
      const { data: profiles, error: profileError } = await adminClient
        .from("profiles").select("*").order("created_at", { ascending: false });

      if (profileError) {
        return new Response(JSON.stringify({ error: profileError.message }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const userIds = (profiles || []).map(p => p.user_id);
      const { data: roles } = await adminClient
        .from("user_roles").select("user_id, role")
        .in("user_id", userIds);

      const rolesMap = new Map<string, string>();
      (roles || []).forEach(r => rolesMap.set(r.user_id, r.role));

      const result = (profiles || []).map(p => ({
        ...p,
        role: rolesMap.get(p.user_id) || "unknown",
      }));

      return new Response(JSON.stringify({ success: true, users: result }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "update_user") {
      const { userId, displayName, assignedCounty, assignedWard, newPassword } = body;
      if (!userId) {
        return new Response(JSON.stringify({ error: "userId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const updates: Record<string, unknown> = {};
      if (displayName !== undefined) updates.display_name = displayName;
      if (assignedCounty !== undefined) updates.assigned_county = assignedCounty;
      if (assignedWard !== undefined) updates.assigned_ward = assignedWard;

      if (Object.keys(updates).length > 0) {
        await adminClient.from("profiles").update(updates).eq("user_id", userId);
      }

      if (newPassword) {
        const updatePwProblem = passwordProblem(newPassword);
        if (updatePwProblem) {
          return new Response(JSON.stringify({ error: updatePwProblem }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
        }
        const { error: pwError } = await adminClient.auth.admin.updateUserById(userId, {
          password: newPassword,
        });
        if (pwError) {
          return new Response(JSON.stringify({ error: pwError.message }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        await adminClient.from("profiles").update({
          password_changed_at: new Date().toISOString(),
        }).eq("user_id", userId);
      }

      return new Response(JSON.stringify({ success: true, message: "User updated" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "reset_password") {
      const { userId, newPassword } = body;
      if (!userId || !newPassword) {
        return new Response(JSON.stringify({ error: "userId and newPassword required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const resetPwProblem = passwordProblem(newPassword);
      if (resetPwProblem) {
        return new Response(JSON.stringify({ error: resetPwProblem }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { error: pwError } = await adminClient.auth.admin.updateUserById(userId, {
        password: newPassword,
      });
      if (pwError) {
        return new Response(JSON.stringify({ error: pwError.message }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      await adminClient.from("profiles").update({
        password_changed_at: new Date().toISOString(),
      }).eq("user_id", userId);

      return new Response(JSON.stringify({ success: true, message: "Password reset" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "delete_user") {
      const { userId } = body;
      if (!userId) {
        return new Response(JSON.stringify({ error: "userId required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (userId === user.id) {
        return new Response(JSON.stringify({ error: "Cannot delete your own account" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      await adminClient.from("profiles").delete().eq("user_id", userId);
      await adminClient.from("user_roles").delete().eq("user_id", userId);
      await adminClient.auth.admin.deleteUser(userId);

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "invite_user") {
      // Automated onboarding: send Supabase email invite + provision role/profile
      // + record provisioning_invites row. No manual password handoff required.
      const { email, role, displayName, assignedCounty, assignedWard, redirectTo } = body;
      if (!email || !role) {
        return new Response(JSON.stringify({ error: "email and role required" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (!["admin", "county_commissioner", "county_treasury"].includes(role)) {
        return new Response(JSON.stringify({ error: "Invalid role" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (role === "county_commissioner" && !assignedWard) {
        return new Response(JSON.stringify({ error: "Commissioner must be assigned a ward" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (role === "county_treasury" && !assignedCounty) {
        return new Response(JSON.stringify({ error: "Treasury user must be assigned a county" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: existing } = await adminClient
        .from("profiles").select("user_id").eq("email", email).maybeSingle();

      let invitedUserId: string;
      if (existing?.user_id) {
        invitedUserId = existing.user_id;
      } else {
        const { data: invited, error: inviteErr } = await adminClient.auth.admin.inviteUserByEmail(
          email,
          redirectTo ? { redirectTo } : undefined,
        );
        if (inviteErr || !invited?.user) {
          return new Response(JSON.stringify({ error: inviteErr?.message ?? "invite failed" }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        invitedUserId = invited.user.id;
        await adminClient.from("profiles").insert({
          user_id: invitedUserId, email,
          display_name: displayName || email,
          assigned_county: assignedCounty || null,
          assigned_ward: assignedWard || null,
        });
      }

      // Idempotent role assignment (unique on user_id+role)
      await adminClient.from("user_roles")
        .upsert({ user_id: invitedUserId, role }, { onConflict: "user_id,role" });

      await adminClient.from("provisioning_invites").insert({
        email, role,
        assigned_county: assignedCounty || null,
        assigned_ward: assignedWard || null,
        invited_by: user.id, status: "pending",
      });

      return new Response(JSON.stringify({
        success: true, userId: invitedUserId,
        message: `Invitation sent to ${email}. They will set their password via the email link.`,
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    return new Response(JSON.stringify({ error: "Unknown action" }), {
      status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return new Response(JSON.stringify({ error: message }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
