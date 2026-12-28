// Using modern Deno.serve API
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { 
  checkRateLimit, 
  getClientIp, 
  rateLimitExceededResponse,
  maybeCleanup 
} from "../_shared/rateLimiter.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Rate limit config: 20 requests per minute per IP (more generous for chat)
const RATE_LIMIT_CONFIG = {
  windowMs: 60 * 1000, // 1 minute
  maxRequests: 20,
};

// Input validation schema
const BursaryAssistantSchema = z.object({
  messages: z.array(z.object({
    // Callers may only speak as the visitor or replay the assistant's replies.
    // Instructions for the assistant are set on the server and nowhere else.
    role: z.enum(['user', 'assistant']),
    content: z.string().max(2000),
  })).max(50),
  type: z.enum(['faq', 'form']).optional().default('faq'),
});

const SYSTEM_PROMPTS = {
  faq: `You are a helpful assistant for the Kenya Bursary Application Portal. You answer questions about:
- Bursary eligibility requirements (Kenyan citizen, enrolled in recognized institution, financial need)
- Application process (fill form, submit documents, get tracking number)
- Required documents (national ID, school admission letter, income declaration, death certificates if applicable)
- Poverty assessment and tiers (Low, Medium, High based on household income and dependents)
- Application status tracking using tracking number and parent ID
- Disbursement timelines (typically 4-8 weeks after approval)
- Secondary school vs university applications

Keep answers clear, concise, and helpful. Use bullet points for lists. If you don't know something specific, suggest contacting the Bursary Office.`,

  form: `You are a form assistant helping users fill out the Kenya Bursary Application form correctly. You help with:
- Explaining what each field requires
- Validating input formats (phone numbers, IDs, emails)
- Providing examples of correct entries
- Explaining the poverty questionnaire scoring
- Clarifying institution name and student ID requirements

Be concise and practical. Give specific examples when helpful.`
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  // Apply rate limiting
  const clientIp = getClientIp(req);
  const rateLimitResult = checkRateLimit(clientIp, RATE_LIMIT_CONFIG);
  maybeCleanup(RATE_LIMIT_CONFIG.windowMs);

  if (!rateLimitResult.allowed) {
    return rateLimitExceededResponse(corsHeaders, rateLimitResult, RATE_LIMIT_CONFIG);
  }

  try {
    // AI help is paid for by the project, so only signed-in accounts may use it.
    // The public (anon) key is not a user session and is rejected here.
    const token = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    const authClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
    );
    const { data: userData, error: userError } = token
      ? await authClient.auth.getUser(token)
      : { data: { user: null }, error: null };
    if (userError || !userData?.user) {
      return new Response(
        JSON.stringify({ error: "Sign in to use AI help." }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Parse and validate input
    const rawBody = await req.json();
    const parseResult = BursaryAssistantSchema.safeParse(rawBody);
    
    if (!parseResult.success) {
      return new Response(
        JSON.stringify({ error: 'Invalid input', details: parseResult.error.errors }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { messages, type } = parseResult.data;
    
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) {
      throw new Error("LOVABLE_API_KEY is not configured");
    }

    const systemPrompt = SYSTEM_PROMPTS[type as keyof typeof SYSTEM_PROMPTS] || SYSTEM_PROMPTS.faq;

    const AI_GATEWAY_URL = Deno.env.get("AI_GATEWAY_URL") ?? "https://ai.gateway.lovable.dev/v1/chat/completions";
    const AI_MODEL = Deno.env.get("AI_MODEL") ?? "google/gemini-3-flash-preview";

    const response = await fetch(AI_GATEWAY_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${LOVABLE_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: AI_MODEL,
        messages: [
          { role: "system", content: systemPrompt },
          ...messages,
        ],
        stream: true,
      }),
    });

    if (!response.ok) {
      if (response.status === 429) {
        return new Response(
          JSON.stringify({ error: "Too many requests. Please try again in a moment." }),
          { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      if (response.status === 402) {
        return new Response(
          JSON.stringify({ error: "AI service temporarily unavailable. Please try again later." }),
          { status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      const errorText = await response.text();
      console.error("AI gateway error:", response.status, errorText);
      return new Response(
        JSON.stringify({ error: "Failed to get AI response" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(response.body, {
      headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
    });
  } catch (error: unknown) {
    console.error("Bursary assistant error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
