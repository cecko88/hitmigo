-- Draft migration. Apply manually in Supabase SQL Editor after review.
-- Blocked accounts cannot create/update ads or send messages.
CREATE TABLE IF NOT EXISTS public.hitmigo_blocked_users (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_at timestamptz NOT NULL DEFAULT now(),
  blocked_by uuid REFERENCES auth.users(id),
  reason text
);
ALTER TABLE public.hitmigo_blocked_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hitmigo_blocked_users FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.hitmigo_enforce_user_block()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF TG_OP = 'UPDATE' AND public.is_hitmigo_admin() THEN
    RETURN NEW;
  END IF;
  IF auth.uid() IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'Invalid account for ad operation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hitmigo_blocked_users WHERE user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Account is blocked';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS hitmigo_block_ads_insert_update ON public.ads;
CREATE TRIGGER hitmigo_block_ads_insert_update
BEFORE INSERT OR UPDATE ON public.ads
FOR EACH ROW EXECUTE FUNCTION public.hitmigo_enforce_user_block();

CREATE OR REPLACE FUNCTION public.hitmigo_enforce_message_block()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM NEW.sender_id THEN
    RAISE EXCEPTION 'Invalid message sender';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hitmigo_blocked_users
             WHERE user_id IN (NEW.sender_id, NEW.recipient_id)) THEN
    RAISE EXCEPTION 'Messaging is disabled for this account';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS hitmigo_block_message_insert ON public.private_messages;
CREATE TRIGGER hitmigo_block_message_insert
BEFORE INSERT ON public.private_messages
FOR EACH ROW EXECUTE FUNCTION public.hitmigo_enforce_message_block();

CREATE OR REPLACE FUNCTION public.admin_list_hitmigo_users()
RETURNS TABLE(user_id uuid, email text, is_blocked boolean, ad_count bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_hitmigo_admin() THEN
    RAISE EXCEPTION 'Admin only';
  END IF;
  RETURN QUERY
  SELECT u.id, u.email::text,
    EXISTS(SELECT 1 FROM public.hitmigo_blocked_users b WHERE b.user_id = u.id),
    (SELECT count(*) FROM public.ads a WHERE a.user_id = u.id)
  FROM auth.users u ORDER BY u.created_at DESC LIMIT 200;
END $$;

CREATE OR REPLACE FUNCTION public.admin_set_hitmigo_user_blocked(
  p_user_id uuid, p_blocked boolean
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_hitmigo_admin() THEN
    RAISE EXCEPTION 'Admin only';
  END IF;
  IF p_user_id IS NULL OR p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Cannot block self or empty user';
  END IF;
  IF EXISTS (SELECT 1 FROM public.hitmigo_admins WHERE user_id = p_user_id) THEN
    RAISE EXCEPTION 'Cannot block another administrator';
  END IF;
  IF p_blocked THEN
    INSERT INTO public.hitmigo_blocked_users(user_id,blocked_by)
    VALUES(p_user_id,auth.uid())
    ON CONFLICT (user_id) DO NOTHING;
    UPDATE public.ads SET is_hidden = true WHERE user_id = p_user_id;
  ELSE
    DELETE FROM public.hitmigo_blocked_users WHERE user_id = p_user_id;
    -- Previously hidden ads remain hidden; admin restores individually.
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.admin_list_hitmigo_users() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_set_hitmigo_user_blocked(uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_hitmigo_users() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_hitmigo_user_blocked(uuid,boolean) TO authenticated;
