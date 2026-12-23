CREATE OR REPLACE FUNCTION public.get_user_assigned_county(p_user_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT assigned_county FROM public.profiles
   WHERE user_id = p_user_id
     AND (p_user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'::app_role))
   LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.get_user_assigned_ward(p_user_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT assigned_ward FROM public.profiles
   WHERE user_id = p_user_id
     AND (p_user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'::app_role))
   LIMIT 1;
$function$;

CREATE TABLE public.subscription_verification_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_hash text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscription_verification_codes_contact_idx
  ON public.subscription_verification_codes (contact_hash, created_at DESC);
REVOKE ALL ON public.subscription_verification_codes FROM anon, authenticated;
GRANT ALL ON public.subscription_verification_codes TO service_role;
ALTER TABLE public.subscription_verification_codes ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.subscription_verification_codes IS
  'One-time codes proving control of a phone/email before alert subscriptions are shown or removed. Backend-only: no client policies on purpose.';