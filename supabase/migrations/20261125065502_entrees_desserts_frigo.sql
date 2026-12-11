create extension if not exists http with schema extensions;
do $$
declare s text;
begin
  select content into s from extensions.http_get('https://raw.githubusercontent.com/JulienTom33/tandem-forme/bc5175bbaa8330298067e8baf5e7c3005842fc80/data/recettes_lot3.sql');
  if s is null or length(s) < 50000 then raise exception 'téléchargement incomplet'; end if;
  execute s;
end $$;
drop extension http;
alter table public.meals drop constraint meals_slot_check;
alter table public.meals add constraint meals_slot_check check (slot in ('midi','soir','extra','midi_entree','midi_dessert','soir_entree','soir_dessert'));
