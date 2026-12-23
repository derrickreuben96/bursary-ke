import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import {
  checkRateLimit,
  getClientIp,
  rateLimitExceededResponse,
  maybeCleanup,
} from "../_shared/rateLimiter.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Rate limit config: 15 requests per minute per IP
const RATE_LIMIT_CONFIG = {
  windowMs: 60 * 1000,
  maxRequests: 15,
};

const CODE_TTL_MS = 15 * 60 * 1000;
const RESEND_WAIT_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

const Contact = {
  contactValue: z.string().trim().min(3).max(255),
  contactType: z.enum(["phone", "email"]),
};
const Code = z.string().regex(/^\d{6}$/, "Enter the 6-digit code");

const RequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("request_code"), ...Contact }),
  z.object({ action: z.literal("lookup"), ...Contact, code: Code }),
  z.object({
    action: z.literal("delete"),
    subscriptionId: z.string().uuid(),
    ...Contact,
    code: Code,
  }),
]);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function maskContact(value: string, type: "phone" | "email"): string {
  if (type === "email") {
    const [local, domain] = value.split("@");
    if (!local || !domain) return "****";
    return local.substring(0, 2) + "****@" + domain;
  }
  if (value.length < 6) return "****";
  return value.substring(0, 6) + "****";
}

/** Returns the contact in its canonical form, or null when it is not a real phone/email. */
function normaliseContact(value: string, type: "phone" | "email"): string | null {
  if (type === "email") {
    const email = value.trim().toLowerCase();
    return z.string().email().safeParse(email).success ? email : null;
  }
  let phone = value.replace(/[\s-]/g, "");
  if (phone.startsWith("0")) phone = "+254" + phone.substring(1);
  else if (phone.startsWith("254")) phone = "+" + phone;
  else if (!phone.startsWith("+")) phone = "+254" + phone;
  // Digits only after the prefix: nothing that could be read as filter syntax.
  return /^\+254\d{9}$/.test(phone) ? phone : null;
}

async function hmac(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sendSms(phone: string, message: string): Promise<boolean> {
  const username = Deno.env.get("AFRICASTALKING_USERNAME");
  const apiKey = Deno.env.get("AFRICASTALKING_API_KEY");
  if (!username || !apiKey) return false;
  const sandbox = username === "sandbox";
  const res = await fetch(
    sandbox
      ? "https://api.sandbox.africastalking.com/version1/messaging"
      : "https://api.africastalking.com/version1/messaging",
    {
      method: "POST",
      headers: {
        apiKey,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        username, to: phone, message,
        ...(sandbox ? {} : { from: "BursaryKE" }),
      }).toString(),
    },
  );
  const body = await res.json().catch(() => ({}));
  return body?.SMSMessageData?.Recipients?.[0]?.status === "Success";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const clientIp = getClientIp(req);
  const rateLimitResult = checkRateLimit(clientIp, RATE_LIMIT_CONFIG);
  maybeCleanup(RATE_LIMIT_CONFIG.windowMs);
  if (!rateLimitResult.allowed) {
    return rateLimitExceededResponse(corsHeaders, rateLimitResult, RATE_LIMIT_CONFIG);
  }

  try {
    const parseResult = RequestSchema.safeParse(await req.json().catch(() => null));
    if (!parseResult.success) {
      return json({ success: false, error: "Invalid input", details: parseResult.error.flatten().fieldErrors }, 400);
    }
    const data = parseResult.data;

    const contact = normaliseContact(data.contactValue, data.contactType);
    if (!contact) {
      return json({
        success: false,
        error: data.contactType === "phone" ? "Enter a valid Kenyan phone number." : "Enter a valid email address.",
      }, 400);
    }

    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabaseAdmin = createClient(Deno.env.get("SUPABASE_URL")!, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const contactHash = await hmac(serviceRoleKey, `contact:${data.contactType}:${contact}`);
    const hashCode = (code: string) => hmac(serviceRoleKey, `code:${contactHash}:${code}`);

    const findSubscriptions = () => {
      const query = supabaseAdmin
        .from("bursary_subscriptions")
        .select("id, county, email, phone, is_active, created_at");
      return data.contactType === "email"
        ? query.eq("email", contact)
        // Every stored spelling of the same number, passed as values (never as filter text).
        : query.in("phone", [contact, contact.slice(1), "0" + contact.slice(4)]);
    };

    /** True only when the caller presents the code we sent to this contact. */
    const verifyCode = async (code: string): Promise<boolean> => {
      const { data: row } = await supabaseAdmin
        .from("subscription_verification_codes")
        .select("id, code_hash, attempts")
        .eq("contact_hash", contactHash)
        .gt("expires_at", new Date().toISOString())
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!row || row.attempts >= MAX_ATTEMPTS) return false;
      if (row.code_hash === await hashCode(code)) return true;
      await supabaseAdmin
        .from("subscription_verification_codes")
        .update({ attempts: row.attempts + 1 })
        .eq("id", row.id);
      return false;
    };

    const badCode = () =>
      json({ success: false, error: "That code is wrong or has expired. Request a new one." }, 403);

    if (data.action === "request_code") {
      // Same answer whether or not this contact has alerts, so the page
      // cannot be used to find out who is subscribed.
      const sent = json({
        success: true,
        message: "If this contact has bursary alerts, we have sent it a 6-digit code.",
      });

      const { data: subs, error } = await findSubscriptions();
      if (error) {
        console.error("[SUBSCRIPTION] Lookup error:", error.message);
        return json({ success: false, error: "Something went wrong. Please try again." }, 500);
      }
      if (!subs || subs.length === 0) return sent;

      const { data: recent } = await supabaseAdmin
        .from("subscription_verification_codes")
        .select("id")
        .eq("contact_hash", contactHash)
        .gt("created_at", new Date(Date.now() - RESEND_WAIT_MS).toISOString())
        .limit(1)
        .maybeSingle();
      if (recent) return sent;

      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
      await supabaseAdmin.from("subscription_verification_codes").delete().eq("contact_hash", contactHash);
      const { data: row, error: insertError } = await supabaseAdmin
        .from("subscription_verification_codes")
        .insert({
          contact_hash: contactHash,
          code_hash: await hashCode(code),
          expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
        })
        .select("id")
        .single();
      if (insertError || !row) {
        console.error("[SUBSCRIPTION] Could not store code:", insertError?.message);
        return json({ success: false, error: "Something went wrong. Please try again." }, 500);
      }

      let delivered = false;
      try {
        if (data.contactType === "phone") {
          delivered = await sendSms(
            contact,
            `Bursary KE: your verification code is ${code}. It expires in 15 minutes. If you did not ask for it, ignore this message.`,
          );
        } else {
          const { data: mail, error: mailError } = await supabaseAdmin.functions.invoke(
            "send-transactional-email",
            {
              body: {
                templateName: "subscription-verification-code",
                recipientEmail: contact,
                idempotencyKey: `subscription-code-${row.id}`,
                templateData: { code },
              },
            },
          );
          delivered = !mailError && mail?.success === true;
        }
      } catch (e) {
        console.error("[SUBSCRIPTION] Code delivery error:", (e as Error).message);
      }

      if (!delivered) {
        await supabaseAdmin.from("subscription_verification_codes").delete().eq("id", row.id);
        console.error("[SUBSCRIPTION] Code could not be delivered via", data.contactType);
        return json({ success: false, error: "We could not send the code right now. Please try again later." }, 502);
      }
      return sent;
    }

    if (!(await verifyCode(data.code))) return badCode();

    if (data.action === "lookup") {
      const { data: subscriptions, error } = await findSubscriptions();
      if (error) {
        console.error("[SUBSCRIPTION] Lookup error:", error.message);
        return json({ success: false, error: "Failed to lookup subscriptions" }, 500);
      }
      return json({
        success: true,
        subscriptions: (subscriptions || []).map((sub) => ({
          id: sub.id,
          county: sub.county,
          contact: sub.email
            ? maskContact(sub.email, "email")
            : sub.phone
              ? maskContact(sub.phone, "phone")
              : "N/A",
          isActive: sub.is_active,
          createdAt: sub.created_at,
        })),
      });
    }

    // delete: the subscription must belong to the verified contact.
    const { data: owned, error: ownedError } = await findSubscriptions();
    if (ownedError || !(owned || []).some((s) => s.id === data.subscriptionId)) {
      return json({ success: false, error: "Subscription not found" }, 404);
    }

    const { error: deleteError } = await supabaseAdmin
      .from("bursary_subscriptions")
      .delete()
      .eq("id", data.subscriptionId);
    if (deleteError) {
      console.error("[SUBSCRIPTION] Delete error:", deleteError.message);
      return json({ success: false, error: "Failed to delete subscription" }, 500);
    }
    return json({ success: true, message: "Subscription deleted successfully" });
  } catch (error) {
    console.error("[SUBSCRIPTION] Error:", (error as Error)?.message);
    return json({ success: false, error: "Something went wrong. Please try again." }, 500);
  }
});
