revoke execute on function public.parent_portal_update_photo(text, text) from public, anon, authenticated;
drop policy if exists "student-photos anon upload" on storage.objects;
drop policy if exists "student-photos anon overwrite" on storage.objects;
