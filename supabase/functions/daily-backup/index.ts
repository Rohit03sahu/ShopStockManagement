// Automatic daily backup: copies all shop tables into the backups table once per day.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

import { createClient } from "npm:@supabase/supabase-js@2";

const BACKUP_TABLES = [
  "suppliers",
  "categories",
  "items",
  "unit_conversions",
  "invoices",
  "invoice_lines",
  "stock_movements",
] as const;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const today = new Date().toISOString().slice(0, 10);

    // Skip if today's backup already ran
    const { data: existing } = await supabase
      .from("backups")
      .select("id")
      .eq("backup_date", today)
      .limit(1);
    if (existing && existing.length > 0) {
      return new Response(JSON.stringify({ ok: true, skipped: "already backed up today" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const results: Record<string, number> = {};
    for (const table of BACKUP_TABLES) {
      const { data, error } = await supabase.from(table).select("*");
      if (error) throw error;
      const rows = data ?? [];
      results[table] = rows.length;
      const { error: insertError } = await supabase.from("backups").upsert({
        backup_date: today,
        table_name: table,
        row_count: rows.length,
        payload: rows,
      }, { onConflict: "backup_date,table_name" });
      if (insertError) throw insertError;
    }

    return new Response(JSON.stringify({ ok: true, date: today, results }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : "Unexpected error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
