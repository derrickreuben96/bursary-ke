-- 1. get_or_create_household: internal only (called by the link_parent_app_to_household trigger)
REVOKE EXECUTE ON FUNCTION public.get_or_create_household(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_or_create_household(text, jsonb) TO service_role;

-- 2. audit_logs: no direct client inserts; SECURITY DEFINER triggers/functions and service role still write
DROP POLICY IF EXISTS "audit_logs_insert_any_auth" ON public.audit_logs;
REVOKE INSERT ON public.audit_logs FROM authenticated, anon;

-- 3. get_household_summary: staff access bound to assigned jurisdiction
CREATE OR REPLACE FUNCTION public.get_household_summary(_lookup text, _verifier text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_household public.households%ROWTYPE;
  v_apps jsonb;
  v_notifs jsonb;
  v_audit jsonb;
  v_clean text;
  v_match boolean;
  v_is_admin boolean;
  v_uid uuid := auth.uid();
  v_county text;
  v_ward text;
BEGIN
  IF _lookup IS NULL OR length(_lookup) = 0 THEN RETURN NULL; END IF;

  SELECT * INTO v_household FROM public.households
   WHERE household_tracking_id = upper(_lookup) OR parent_national_id = _lookup
   LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Staff view: admins everywhere; commissioners only in their assigned ward;
  -- treasury only in their assigned county. Everyone else must verify.
  v_is_admin := false;
  IF v_uid IS NOT NULL THEN
    IF public.has_role(v_uid, 'admin'::app_role) THEN
      v_is_admin := true;
    ELSE
      SELECT assigned_county, assigned_ward INTO v_county, v_ward
        FROM public.profiles WHERE user_id = v_uid LIMIT 1;
      IF public.has_role(v_uid, 'county_commissioner'::app_role)
         AND v_county IS NOT NULL AND v_ward IS NOT NULL
         AND v_household.parent_county = v_county
         AND v_household.parent_ward = v_ward THEN
        v_is_admin := true;
      ELSIF public.has_role(v_uid, 'county_treasury'::app_role)
         AND v_county IS NOT NULL
         AND v_household.parent_county = v_county THEN
        v_is_admin := true;
      END IF;
    END IF;
  END IF;

  IF NOT v_is_admin THEN
    -- public lookup requires verifier (national id or phone)
    v_clean := regexp_replace(COALESCE(_verifier,''),'[^0-9]','','g');
    v_match := false;
    IF v_household.parent_national_id = _verifier THEN v_match := true; END IF;
    IF v_clean <> '' AND (
         v_household.parent_phone = v_clean
      OR v_household.parent_phone = '0' || right(v_clean,9)
      OR v_household.parent_phone = '+254' || right(v_clean,9)
      OR v_household.parent_phone = '254' || right(v_clean,9)
    ) THEN v_match := true; END IF;
    IF NOT v_match THEN
      RETURN jsonb_build_object('error','verification_failed');
    END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.created_at), '[]'::jsonb)
    INTO v_apps
  FROM (
    SELECT pa.id AS parent_application_id, pa.tracking_number, pa.status, pa.current_stage,
           pa.total_students, pa.created_at, pa.updated_at, pa.released_to_treasury,
           pa.advert_id,
           (
             SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', sb.id,
               'student_full_name', CASE WHEN v_is_admin THEN sb.student_full_name
                 ELSE split_part(sb.student_full_name,' ',1)||' '||COALESCE(left(split_part(sb.student_full_name,' ',2),1),'')||'***' END,
               'education_category', sb.education_category,
               'student_type', sb.student_type,
               'institution_name', sb.institution_name,
               'class_form', sb.class_form,
               'year_of_study', sb.year_of_study,
               'status', sb.status,
               'allocated_amount', sb.allocated_amount,
               'released_to_treasury', sb.released_to_treasury,
               'fraud_score', sb.fraud_score
             ) ORDER BY sb.created_at), '[]'::jsonb)
             FROM public.student_beneficiaries sb
             WHERE sb.parent_application_id = pa.id
           ) AS students
      FROM public.parent_applications pa
     WHERE pa.parent_national_id = v_household.parent_national_id
  ) x;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', n.id, 'event_type', n.event_type, 'title', n.title,
      'body', n.body, 'channel', n.channel, 'read_at', n.read_at,
      'created_at', n.created_at
    ) ORDER BY n.created_at DESC), '[]'::jsonb)
  INTO v_notifs
  FROM public.notification_history n
  WHERE n.household_id = v_household.id;

  v_audit := '[]'::jsonb;
  IF v_is_admin THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', a.id, 'event_type', a.event_type, 'entity_type', a.entity_type,
      'entity_id', a.entity_id, 'details', a.details, 'created_at', a.created_at
    ) ORDER BY a.created_at DESC), '[]'::jsonb)
    INTO v_audit
    FROM public.audit_logs a
    WHERE a.entity_type = 'household' AND a.entity_id = v_household.id::text
       OR a.entity_type = 'parent_application' AND a.entity_id IN (
            SELECT id::text FROM public.parent_applications WHERE parent_national_id = v_household.parent_national_id
          );
  END IF;

  RETURN jsonb_build_object(
    'household_id', v_household.id,
    'household_tracking_id', v_household.household_tracking_id,
    'parent_full_name', CASE WHEN v_is_admin THEN v_household.parent_full_name
      ELSE split_part(v_household.parent_full_name,' ',1)||' ***' END,
    'parent_county', v_household.parent_county,
    'parent_ward', v_household.parent_ward,
    'applications', COALESCE(v_apps,'[]'::jsonb),
    'notifications', COALESCE(v_notifs,'[]'::jsonb),
    'audit_log', v_audit
  );
END
$function$;