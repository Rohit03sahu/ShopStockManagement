// Invoice AI reader: reads supplier, date, lines and total from an invoice photo.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface Line {
  item_name: string;
  quantity: number;
  unit: string;
  rate: number;
  line_total: number;
}

function extractText(json: unknown): string {
  const obj = json as Record<string, unknown>;
  try {
    const choices = obj?.choices as Array<Record<string, unknown>> | undefined;
    const msg = choices?.[0]?.message as Record<string, unknown> | undefined;
    if (msg?.content) return String(msg.content);
    const content = obj?.content;
    if (Array.isArray(content)) {
      return content
        .map((c) => {
          const part = c as Record<string, unknown>;
          if (typeof part.text === "string") return part.text;
          return "";
        })
        .join("");
    }
    if (typeof obj?.response === "string") return obj.response;
    if (typeof obj?.result === "string") return obj.result;
    if (typeof obj?.text === "string") return obj.text;
  } catch {
    // fall through
  }
  return "";
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

function num(v: unknown): number {
  const n = Number(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const body = await req.json();
    const base64: string = body?.image_base64;
    const mimeType: string = body?.mime_type ?? "image/jpeg";
    if (!base64) {
      return new Response(JSON.stringify({ error: "image_base64 is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const apiKey = Deno.env.get("OPENAI_API_KEY");
    const anthApiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey && !anthApiKey) {
      return new Response(
        JSON.stringify({ error: "No vision AI key configured. Add OPENAI_API_KEY or ANTHROPIC_API_KEY as an Edge Function secret." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const prompt = `You are reading a photo of a supplier invoice / delivery note for a small shop. Extract the data as JSON with this exact shape:
{
  "supplier_name": string or null,
  "invoice_date": "YYYY-MM-DD" or null,
  "invoice_number": string or null,
  "total_amount": number or null,
  "lines": [
    { "item_name": string, "quantity": number, "unit": string ("bottle"/"crate"/"carton"/etc), "rate": number, "line_total": number }
  ]
}
Rules: copy item names exactly as written; if quantity or rate is missing use 0; if line_total is missing compute quantity * rate; "total_amount" is the grand total payable on the invoice. Return ONLY the JSON, no commentary.`;

    let content = "";
    if (anthApiKey) {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": anthApiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "claude-sonnet-4-20250514",
          max_tokens: 2000,
          messages: [
            {
              role: "user",
              content: [
                { type: "image", source: { type: "base64", media_type: mimeType, data: base64 } },
                { type: "text", text: prompt },
              ],
            },
          ],
        }),
      });
      if (!res.ok) {
        const errText = await res.text();
        return new Response(JSON.stringify({ error: `AI service error (${res.status})` }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      content = extractText(await res.json());
    } else {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: `data:${mimeType};base64,${base64}` } },
              ],
            },
          ],
          max_tokens: 2000,
        }),
      });
      if (!res.ok) {
        return new Response(JSON.stringify({ error: `AI service error (${res.status})` }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      content = extractText(await res.json());
    }

    const parsed = extractJson(content);
    if (!parsed || typeof parsed !== "object") {
      return new Response(JSON.stringify({ error: "Could not read the invoice photo. Try a clearer photo." }), {
        status: 422,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const obj = parsed as Record<string, unknown>;
    const lines: Line[] = Array.isArray(obj.lines)
      ? (obj.lines as Array<Record<string, unknown>>).map((l) => {
          const quantity = num(l.quantity);
          const rate = num(l.rate);
          const line_total = num(l.line_total) || quantity * rate;
          return {
            item_name: String(l.item_name ?? "").trim(),
            quantity,
            unit: String(l.unit ?? "bottle").trim().toLowerCase() || "bottle",
            rate,
            line_total,
          };
        })
      : [];

    return new Response(
      JSON.stringify({
        supplier_name: obj.supplier_name ? String(obj.supplier_name) : null,
        invoice_date: /^\d{4}-\d{2}-\d{2}$/.test(String(obj.invoice_date ?? "")) ? String(obj.invoice_date) : null,
        total_amount: num(obj.total_amount),
        lines,
        raw: parsed,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : "Unexpected error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
