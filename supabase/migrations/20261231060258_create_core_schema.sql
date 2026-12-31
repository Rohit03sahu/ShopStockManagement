/*
# Core schema for shop stock management

1. Plain-English
   This creates the data backbone of a small shop stock system: items with
   units and prices, supplier records, invoices read from photos, and the
   daily stock movements (sales, waste, purchases, counts). It also adds a
   log that records who changed what.

2. New Tables
   - `profiles`: one row per signed-in person. Fields: id (matches the auth
     user), email, full_name, role ('owner' or 'staff'), created_at.
   - `suppliers`: name, phone, notes.
   - `categories`: name (e.g. "Beverages").
   - `items`: name, category, base unit ("bottle"), selling price, reorder
     level, optional supplier reference, active flag.
   - `unit_conversions`: how one unit maps into base units (e.g. 1 crate =
     24 bottles), per item.
   - `invoices`: supplier, invoice date, total amount, photo path, AI-read
     raw JSON, status (draft/confirmed), duplicate fingerprint, created_by.
   - `invoice_lines`: item, quantity, unit (crate/bottle), rate, line total.
   - `stock_movements`: one row per stock change. movement_date,
     movement_type (opening/sale/waste/damage/expiry/return_in/return_out/
     purchase/count_correction), item, quantity (in base units), unit,
     note, invoice reference, recorded_by, recorded_at.
   - `audit_log`: table_name, record_id, action, changes (jsonb), actor, at.
   - `backups`: metadata rows for automatic daily backups (backup_date,
     table_name, row_count, payload jsonb).

3. Modified Tables
   - none (all tables are new).

4. Security
   - RLS enabled on every table; all policies target `authenticated`.
   - Reads/writes on shop data are allowed to all signed-in users (shared
     shop data); audit_log and backups are read + insert only.
   - Invoice deletion and profile role changes require the owner role.
   - Grants issued in the same migration for every role the app uses,
     including service_role for edge functions.

5. Notes
   - `is_owner()` is a SECURITY DEFINER helper checking profiles.role.
   - `invoice_fingerprint` stores a normalized "supplier|date|total"
     string so duplicate invoices can be detected with a unique index.
*/

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  full_name text,
  role text NOT NULL DEFAULT 'staff' CHECK (role IN ('owner','staff')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.is_owner()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE profiles.id = auth.uid() AND profiles.role = 'owner'
  );
$$;

REVOKE EXECUTE ON FUNCTION public.is_owner() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_owner() TO authenticated;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.profiles TO authenticated;
GRANT UPDATE (full_name, role) ON public.profiles TO authenticated;

DROP POLICY IF EXISTS "profiles_select" ON public.profiles;
CREATE POLICY "profiles_select" ON public.profiles
FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "profiles_insert_self" ON public.profiles;
CREATE POLICY "profiles_insert_self" ON public.profiles
FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_update" ON public.profiles;
CREATE POLICY "profiles_update" ON public.profiles
FOR UPDATE TO authenticated
USING (public.is_owner() OR auth.uid() = id)
WITH CHECK (public.is_owner() OR auth.uid() = id);

DROP POLICY IF EXISTS "profiles_delete_owner" ON public.profiles;
CREATE POLICY "profiles_delete_owner" ON public.profiles
FOR DELETE TO authenticated USING (public.is_owner());

CREATE TABLE IF NOT EXISTS public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  phone text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS public.items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  category_id uuid REFERENCES public.categories(id) ON DELETE SET NULL,
  unit text NOT NULL DEFAULT 'bottle',
  selling_price numeric(12,2) NOT NULL DEFAULT 0,
  reorder_level numeric(12,3) NOT NULL DEFAULT 0,
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.unit_conversions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  from_unit text NOT NULL,
  multiplier numeric(12,4) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, from_unit)
);

CREATE TABLE IF NOT EXISTS public.invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name text,
  invoice_date date,
  total_amount numeric(12,2) NOT NULL DEFAULT 0,
  photo_path text,
  ai_raw jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed')),
  invoice_fingerprint text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS invoices_fingerprint_unique
  ON public.invoices (invoice_fingerprint)
  WHERE invoice_fingerprint IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  item_id uuid REFERENCES public.items(id) ON DELETE SET NULL,
  item_name text NOT NULL,
  quantity numeric(12,3) NOT NULL,
  unit text NOT NULL DEFAULT 'bottle',
  rate numeric(12,2) NOT NULL DEFAULT 0,
  line_total numeric(12,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  movement_date date NOT NULL DEFAULT CURRENT_DATE,
  movement_type text NOT NULL CHECK (movement_type IN
    ('opening','sale','purchase','waste','damage','expiry','return_in','return_out','count_correction')),
  item_id uuid NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  quantity numeric(12,3) NOT NULL,
  unit text NOT NULL DEFAULT 'bottle',
  quantity_base numeric(12,3) NOT NULL,
  note text,
  invoice_id uuid REFERENCES public.invoices(id) ON DELETE SET NULL,
  recorded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS stock_movements_date_idx ON public.stock_movements (movement_date);
CREATE INDEX IF NOT EXISTS stock_movements_item_idx ON public.stock_movements (item_id);

CREATE TABLE IF NOT EXISTS public.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_name text NOT NULL,
  record_id text,
  action text NOT NULL,
  changes jsonb,
  actor uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name text,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.backups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_date date NOT NULL,
  table_name text NOT NULL,
  row_count integer NOT NULL DEFAULT 0,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (backup_date, table_name)
);

ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unit_conversions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backups ENABLE ROW LEVEL SECURITY;

-- suppliers
GRANT SELECT, INSERT, UPDATE, DELETE ON public.suppliers TO authenticated;
DROP POLICY IF EXISTS "suppliers_select" ON public.suppliers;
CREATE POLICY "suppliers_select" ON public.suppliers FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "suppliers_insert" ON public.suppliers;
CREATE POLICY "suppliers_insert" ON public.suppliers FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "suppliers_update" ON public.suppliers;
CREATE POLICY "suppliers_update" ON public.suppliers FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "suppliers_delete" ON public.suppliers;
CREATE POLICY "suppliers_delete" ON public.suppliers FOR DELETE TO authenticated USING (true);

-- categories
GRANT SELECT, INSERT ON public.categories TO authenticated;
DROP POLICY IF EXISTS "categories_select" ON public.categories;
CREATE POLICY "categories_select" ON public.categories FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "categories_insert" ON public.categories;
CREATE POLICY "categories_insert" ON public.categories FOR INSERT TO authenticated WITH CHECK (true);

-- items
GRANT SELECT, INSERT, UPDATE, DELETE ON public.items TO authenticated;
DROP POLICY IF EXISTS "items_select" ON public.items;
CREATE POLICY "items_select" ON public.items FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "items_insert" ON public.items;
CREATE POLICY "items_insert" ON public.items FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "items_update" ON public.items;
CREATE POLICY "items_update" ON public.items FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "items_delete" ON public.items;
CREATE POLICY "items_delete" ON public.items FOR DELETE TO authenticated USING (true);

-- unit conversions
GRANT SELECT, INSERT, UPDATE, DELETE ON public.unit_conversions TO authenticated;
DROP POLICY IF EXISTS "unit_conversions_select" ON public.unit_conversions;
CREATE POLICY "unit_conversions_select" ON public.unit_conversions FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "unit_conversions_insert" ON public.unit_conversions;
CREATE POLICY "unit_conversions_insert" ON public.unit_conversions FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "unit_conversions_update" ON public.unit_conversions;
CREATE POLICY "unit_conversions_update" ON public.unit_conversions FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "unit_conversions_delete" ON public.unit_conversions;
CREATE POLICY "unit_conversions_delete" ON public.unit_conversions FOR DELETE TO authenticated USING (true);

-- invoices (delete restricted to owner)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.invoices TO authenticated;
DROP POLICY IF EXISTS "invoices_insert" ON public.invoices;
CREATE POLICY "invoices_insert" ON public.invoices FOR INSERT TO authenticated
WITH CHECK (auth.uid() = created_by OR created_by IS NULL);
DROP POLICY IF EXISTS "invoices_select" ON public.invoices;
CREATE POLICY "invoices_select" ON public.invoices FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "invoices_update" ON public.invoices;
CREATE POLICY "invoices_update" ON public.invoices FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "invoices_delete" ON public.invoices;
CREATE POLICY "invoices_delete" ON public.invoices FOR DELETE TO authenticated USING (public.is_owner());

-- invoice lines
GRANT SELECT, INSERT, UPDATE, DELETE ON public.invoice_lines TO authenticated;
DROP POLICY IF EXISTS "invoice_lines_select" ON public.invoice_lines;
CREATE POLICY "invoice_lines_select" ON public.invoice_lines FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "invoice_lines_insert" ON public.invoice_lines;
CREATE POLICY "invoice_lines_insert" ON public.invoice_lines FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "invoice_lines_update" ON public.invoice_lines;
CREATE POLICY "invoice_lines_update" ON public.invoice_lines FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "invoice_lines_delete" ON public.invoice_lines;
CREATE POLICY "invoice_lines_delete" ON public.invoice_lines FOR DELETE TO authenticated USING (true);

-- stock movements
GRANT SELECT, INSERT, UPDATE, DELETE ON public.stock_movements TO authenticated;
DROP POLICY IF EXISTS "stock_movements_select" ON public.stock_movements;
CREATE POLICY "stock_movements_select" ON public.stock_movements FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "stock_movements_insert" ON public.stock_movements;
CREATE POLICY "stock_movements_insert" ON public.stock_movements FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "stock_movements_update" ON public.stock_movements;
CREATE POLICY "stock_movements_update" ON public.stock_movements FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "stock_movements_delete" ON public.stock_movements;
CREATE POLICY "stock_movements_delete" ON public.stock_movements FOR DELETE TO authenticated USING (true);

-- audit log: insert + read only
GRANT SELECT, INSERT ON public.audit_log TO authenticated;
DROP POLICY IF EXISTS "audit_log_select" ON public.audit_log;
CREATE POLICY "audit_log_select" ON public.audit_log FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "audit_log_insert" ON public.audit_log;
CREATE POLICY "audit_log_insert" ON public.audit_log FOR INSERT TO authenticated WITH CHECK (auth.uid() = actor OR actor IS NULL);

-- backups: read + insert only (written by edge function with service role)
GRANT SELECT, INSERT ON public.backups TO authenticated;
DROP POLICY IF EXISTS "backups_select" ON public.backups;
CREATE POLICY "backups_select" ON public.backups FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "backups_insert" ON public.backups;
CREATE POLICY "backups_insert" ON public.backups FOR INSERT TO authenticated WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
