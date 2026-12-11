-- =====================================================================
--  OPTIONAL step 3: master data exported from the development machine
--  (machines, routes, route steps, models, line running models).
--  No production data (boards, PCBs, events) and no users are included.
--      psql -U postgres -d pcb_mes -f database/03_master_data.sql
--  Rows that already exist are skipped (ON CONFLICT DO NOTHING).
-- =====================================================================



INSERT INTO public.routes (id, name, description, created_at) VALUES (1, 'SMT + Test standard', 'Full SMT and test flow', '2026-12-11 03:57:13.386996+05:30') ON CONFLICT DO NOTHING;
INSERT INTO public.routes (id, name, description, created_at) VALUES (2, 'SMT + Test (mapping at AOI)', 'Board ID at laser, union at SPI, mapping at AOI, PCB-level tests', '2026-12-11 04:52:53.867761+05:30') ON CONFLICT DO NOTHING;
INSERT INTO public.routes (id, name, description, created_at) VALUES (3, 'Default', 'SPI->MOUNTER->AOI->ICT->FCT', '2026-12-11 05:04:04.125651+05:30') ON CONFLICT DO NOTHING;

INSERT INTO public.models (id, name, description, pcbs_per_panel, route_id, created_at) VALUES (2, 'CTRL-4UP-B', 'Controller board, 4 up panel, mapping at AOI', 4, 2, '2026-12-11 04:52:53.90397+05:30') ON CONFLICT DO NOTHING;
INSERT INTO public.models (id, name, description, pcbs_per_panel, route_id, created_at) VALUES (3, 'TEST', 'TEST FLOW INTERLINKING', 4, 3, '2026-12-11 05:10:06.188721+05:30') ON CONFLICT DO NOTHING;
INSERT INTO public.models (id, name, description, pcbs_per_panel, route_id, created_at) VALUES (1, 'CTRL-4UP', 'Controller board, 4 up panel', 3, 1, '2026-12-11 03:57:13.425104+05:30') ON CONFLICT DO NOTHING;

INSERT INTO public.lines (name, running_model_id, updated_at) VALUES ('SMT-L1', 2, '2026-12-11 04:52:53.911966+05:30') ON CONFLICT DO NOTHING;
INSERT INTO public.lines (name, running_model_id, updated_at) VALUES ('TEST-L1', 2, '2026-12-11 04:52:53.920748+05:30') ON CONFLICT DO NOTHING;

INSERT INTO public.machines (id, machine_code, name, line, machine_type, active, created_at, ref_type) VALUES (1, 'LM', 'Laser marking', '1', 'LASER', true, '2026-12-11 03:57:13.319678+05:30', 'BOARD_ID') ON CONFLICT DO NOTHING;
INSERT INTO public.machines (id, machine_code, name, line, machine_type, active, created_at, ref_type) VALUES (7, 'Mounter L3', 'Mounter L3', '3', 'Pick and Place', true, '2026-12-11 05:02:48.209237+05:30', 'BOARD_ID') ON CONFLICT DO NOTHING;
INSERT INTO public.machines (id, machine_code, name, line, machine_type, active, created_at, ref_type) VALUES (2, 'SPI03', 'Solder paste inspection', '3', 'SPI', true, '2026-12-11 03:57:13.345458+05:30', 'BOARD_ID') ON CONFLICT DO NOTHING;
INSERT INTO public.machines (id, machine_code, name, line, machine_type, active, created_at, ref_type) VALUES (3, 'AOI03', 'AOI post reflow (mapping)', '3', 'AOI', true, '2026-12-11 03:57:13.351214+05:30', 'ALL') ON CONFLICT DO NOTHING;
INSERT INTO public.machines (id, machine_code, name, line, machine_type, active, created_at, ref_type) VALUES (5, 'FCT03', 'Functional test', '3', 'FCT', true, '2026-12-11 03:57:13.362489+05:30', 'PCB_BARCODE') ON CONFLICT DO NOTHING;
INSERT INTO public.machines (id, machine_code, name, line, machine_type, active, created_at, ref_type) VALUES (6, 'FQC', 'Final quality check', 'FQC-L3', 'QC', true, '2026-12-11 03:57:13.367574+05:30', 'PCB_BARCODE') ON CONFLICT DO NOTHING;
INSERT INTO public.machines (id, machine_code, name, line, machine_type, active, created_at, ref_type) VALUES (4, 'ICT01', 'In-circuit test', 'ICT-01', 'ICT', true, '2026-12-11 03:57:13.356719+05:30', 'UNION_BARCODE') ON CONFLICT DO NOTHING;

INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (1, 1, 1, 1, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (2, 1, 2, 2, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (3, 1, 3, 3, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (4, 1, 4, 4, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (5, 1, 5, 5, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (6, 1, 6, 6, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (7, 2, 1, 1, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (8, 2, 2, 2, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (9, 2, 3, 3, NULL, true) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (10, 2, 4, 4, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (11, 2, 5, 5, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (12, 2, 6, 6, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (17, 3, 1, 2, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (18, 3, 2, 7, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (19, 3, 3, 3, NULL, false) ON CONFLICT DO NOTHING;
INSERT INTO public.route_steps (id, route_id, seq, machine_id, step_name, is_mapping) VALUES (20, 3, 4, 4, NULL, false) ON CONFLICT DO NOTHING;

SELECT pg_catalog.setval('public.machines_id_seq', 7, true);

SELECT pg_catalog.setval('public.models_id_seq', 3, true);

SELECT pg_catalog.setval('public.route_steps_id_seq', 20, true);

SELECT pg_catalog.setval('public.routes_id_seq', 3, true);


