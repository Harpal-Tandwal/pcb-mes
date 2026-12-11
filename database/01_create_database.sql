-- =====================================================================
--  Step 1: create the database (run as a PostgreSQL superuser, connected to "postgres")
--      psql -U postgres -f database/01_create_database.sql
--  If the database already exists this fails with "already exists" - that is fine, go to step 2.
-- =====================================================================
CREATE DATABASE pcb_mes
  WITH ENCODING 'UTF8'
       TEMPLATE template0;
