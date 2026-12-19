begin;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values (
  'portfolio',
  'portfolio',
  true,
  104857600,
  array[
    'image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','image/avif',
    'video/mp4','video/x-m4v','video/webm','video/quicktime','video/3gpp','video/3gpp2',
    'video/x-matroska','video/x-msvideo','video/mpeg','video/mp2t','video/x-flv',
    'video/x-ms-wmv','video/x-ms-asf','video/ogg',
    'audio/mpeg','audio/mp4','audio/aac','audio/wav','audio/ogg','audio/webm'
  ]
)
on conflict (id) do update
set
  public = true,
  file_size_limit = 104857600,
  allowed_mime_types = excluded.allowed_mime_types;

notify pgrst, 'reload schema';

commit;
