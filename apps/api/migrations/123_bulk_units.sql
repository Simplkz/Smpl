-- TAP-181: tonnes, cubic metres and litres. "5 tonnes of cement" had no unit to go to and became 5 pieces.
INSERT INTO rfq_units (code, scale, sort, name_ru, name_kk, name_en) VALUES
  ('t', 3, 8, 'т', 'т', 't'),
  ('m3', 3, 9, 'м³', 'м³', 'm³'),
  ('l', 3, 10, 'л', 'л', 'l');
