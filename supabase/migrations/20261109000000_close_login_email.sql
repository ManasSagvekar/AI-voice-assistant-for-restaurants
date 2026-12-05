-- Closes the public username-to-email lookup. Anyone with the public key could turn a restaurant's
-- username into its owner's email address.
--
-- Apply this only after the Admin app is running the /api/restaurant-session route and every restaurant
-- computer has ADMIN_URL set: until then, connecting a computer still uses this function.
-- To undo: grant execute on function public.login_email(text) to anon, authenticated;

revoke execute on function public.login_email(text) from public, anon, authenticated;
