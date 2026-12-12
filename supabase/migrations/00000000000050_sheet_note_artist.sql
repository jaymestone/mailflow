-- Which roster artist conversations.sheet_note's terms belong to (null = all
-- artists on the thread). Keeps one artist's offer off another's workbook row.
alter table conversations add column if not exists sheet_note_artist text;
