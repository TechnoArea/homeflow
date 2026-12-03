begin;

-- Only the Edge Function writes or signs these household photos.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recipe-photos', 'recipe-photos', false, 2097152, array['image/webp'])
on conflict (id) do nothing;

commit;
