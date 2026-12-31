/*
# Tighten function execute permissions

1. Plain-English
   Two helper functions were callable by anyone through the API even though
   the app never calls them directly. This change removes that access. The
   functions still work internally (the signup trigger and security
   policies keep working as before).

2. Changes
   - REVOKE EXECUTE on `handle_new_user` from PUBLIC, anon, authenticated.
   - REVOKE EXECUTE on `is_owner` from PUBLIC, anon, authenticated.
     (Policies evaluate is_owner as the definer, so no grant is needed.)

3. Security
   - Neither function is reachable via /rest/v1/rpc any more.
*/

REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.is_owner() FROM PUBLIC, anon, authenticated;
