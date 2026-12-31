/*
# New-user profile trigger + invoice photo storage bucket

1. Plain-English
   Every person who signs up gets a profile row automatically, with the
   first registered user made "owner" and everyone after that "staff"
   (staff can be promoted by the owner in the app). Also creates a private
   storage bucket where invoice photos are uploaded.

2. Changes
   - Trigger function `handle_new_user`: inserts into profiles on signup.
   - Trigger `on_auth_user_created` on auth.users.
   - Storage bucket `invoice-photos` (private).

3. Security
   - The insert into profiles happens as the service role during signup.
   - Storage policies: signed-in users can upload and read invoice photos;
     owner can delete.
*/

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  user_count bigint;
BEGIN
  SELECT count(*) INTO user_count FROM public.profiles;
  INSERT INTO public.profiles (id, email, full_name, role)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    COALESCE(NEW.raw_user_meta_data->>'full_name', ''),
    CASE WHEN user_count = 0 THEN 'owner' ELSE 'staff' END
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

INSERT INTO storage.buckets (id, name, public)
VALUES ('invoice-photos', 'invoice-photos', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "invoice photos read" ON storage.objects;
CREATE POLICY "invoice photos read" ON storage.objects
FOR SELECT TO authenticated USING (bucket_id = 'invoice-photos');

DROP POLICY IF EXISTS "invoice photos upload" ON storage.objects;
CREATE POLICY "invoice photos upload" ON storage.objects
FOR INSERT TO authenticated WITH CHECK (bucket_id = 'invoice-photos');

DROP POLICY IF EXISTS "invoice photos delete" ON storage.objects;
CREATE POLICY "invoice photos delete" ON storage.objects
FOR DELETE TO authenticated USING (bucket_id = 'invoice-photos' AND public.is_owner());
