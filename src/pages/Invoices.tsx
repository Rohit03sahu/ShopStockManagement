import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { logAudit } from '../lib/audit'
import type { Invoice, InvoiceLine, Item, Supplier, UnitConversion } from '../lib/types'
import { Badge, Button, Card, Empty, ErrorMsg, Input, PageHeader, Select } from '../components/ui'
import { Modal, Field } from './ItemsSuppliers'

interface DraftLine extends InvoiceLine {
  matched: boolean
  matchedName?: string
}

interface Draft {
  supplierName: string
  invoiceDate: string
  totalAmount: number
  lines: DraftLine[]
}

export default function Invoices() {
  const { profile } = useAuth()
  const [tab, setTab] = useState<'history' | 'review'>('history')
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [items, setItems] = useState<Item[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [conversions, setConversions] = useState<UnitConversion[]>([])
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [processing, setProcessing] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [photoPath, setPhotoPath] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [duplicateIds, setDuplicateIds] = useState<string[]>([])
  const [viewing, setViewing] = useState<Invoice | null>(null)
  const [viewLines, setViewLines] = useState<InvoiceLine[]>([])
  const [viewUrl, setViewUrl] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    load()
  }, [])

  async function load() {
    const [invRes, itemsRes, supRes, convRes] = await Promise.all([
      supabase.from('invoices').select('*').order('created_at', { ascending: false }),
      supabase.from('items').select('*').order('name'),
      supabase.from('suppliers').select('*').order('name'),
      supabase.from('unit_conversions').select('*'),
    ])
    if (invRes.error) setError(invRes.error.message)
    setInvoices((invRes.data as Invoice[]) ?? [])
    setItems((itemsRes.data as Item[]) ?? [])
    setSuppliers(supRes.data ?? [])
    setConversions((convRes.data as UnitConversion[]) ?? [])
  }

  async function handlePhoto(file: File) {
    setError(null)
    setInfo(null)
    setProcessing(true)
    try {
      // 1. Upload the photo
      const ext = file.name.split('.').pop() || 'jpg'
      const path = `${profile!.id}/${Date.now()}.${ext}`
      const { error: uploadError } = await supabase.storage
        .from('invoice-photos')
        .upload(path, file)
      if (uploadError) throw uploadError
      setPhotoPath(path)

      // 2. Ask AI to read it
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve((reader.result as string).split(',')[1])
        reader.onerror = () => reject(new Error('Could not read the photo file.'))
        reader.readAsDataURL(file)
      })

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/read-invoice`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ image_base64: base64, mime_type: file.type || 'image/jpeg' }),
        }
      )
      const body = await res.json()
      if (!res.ok) throw new Error(body?.error || `Reading failed (${res.status})`)

      // 3. Match items by name
      const lines: DraftLine[] = (body.lines ?? []).map((l: Record<string, unknown>) => {
        const name = String(l.item_name ?? '')
        const lower = name.toLowerCase()
        const match = items.find((i) => i.name.toLowerCase() === lower)
          ?? items.find((i) => lower.includes(i.name.toLowerCase()) || i.name.toLowerCase().includes(lower))
        return {
          item_id: match?.id ?? null,
          item_name: name,
          matched: !!match,
          matchedName: match?.name,
          quantity: Number(l.quantity) || 0,
          unit: String(l.unit ?? 'bottle'),
          rate: Number(l.rate) || 0,
          line_total: Number(l.line_total) || 0,
        }
      })

      const sum = lines.reduce((acc, l) => acc + Number(l.line_total || 0), 0)

      // 4. Duplicate check: same supplier + date + total already saved?
      const dupes: string[] = []
      const existingMatch = invoices.find(
        (inv) =>
          inv.status === 'confirmed' &&
          (body.supplier_name ? (inv.supplier_name ?? '').toLowerCase() === String(body.supplier_name).toLowerCase() : false) &&
          inv.invoice_date === (body.invoice_date ?? null) &&
          Number(inv.total_amount) === Number(body.total_amount ?? 0)
      )
      if (existingMatch) {
        dupes.push(
          `An invoice from ${body.supplier_name} dated ${body.invoice_date} for ${Number(body.total_amount).toFixed(2)} was already saved. It may be a duplicate.`
        )
      }
      // Lines already on a confirmed invoice for the same supplier recently
      const confirmed = invoices.filter((i) => i.status === 'confirmed')
      for (const line of lines) {
        const lname = (line.matchedName ?? line.item_name).toLowerCase()
        const already = confirmed.some(
          (inv) =>
            inv.id !== existingMatch?.id &&
            inv.invoice_date === (body.invoice_date ?? null) &&
            line.item_id &&
            lineNames(inv.id).some((n) => n.toLowerCase() === lname)
        )
        if (already && !dupes.some((d) => d.includes(line.item_name))) {
          dupes.push(`"${line.item_name}" appears on another confirmed invoice with the same date.`)
        }
      }

      setDuplicateIds(existingMatch ? [existingMatch.id] : [])
      setWarnings(dupes)
      setDraft({
        supplierName: body.supplier_name ?? '',
        invoiceDate: body.invoice_date ?? '',
        totalAmount: Number(body.total_amount) || sum,
        lines,
      })
      setTab('review')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong reading the invoice.')
    } finally {
      setProcessing(false)
    }
  }

  const lineNamesCache = useRef<Record<string, string[]>>({})
  function lineNames(invoiceId: string): string[] {
    if (lineNamesCache.current[invoiceId]) return lineNamesCache.current[invoiceId]
    return []
  }

  useEffect(() => {
    // preload line names for duplicate detection
    async function preload() {
      const { data } = await supabase.from('invoice_lines').select('invoice_id, item_name')
      const cache: Record<string, string[]> = {}
      for (const row of (data as { invoice_id: string; item_name: string }[]) ?? []) {
        ;(cache[row.invoice_id] ??= []).push(row.item_name)
      }
      lineNamesCache.current = cache
    }
    preload()
  }, [invoices.length])

  function updateDraftLine(index: number, patch: Partial<DraftLine>) {
    setDraft((d) => {
      if (!d) return d
      const lines = [...d.lines]
      const line = { ...lines[index], ...patch }
      if (patch.quantity !== undefined || patch.rate !== undefined) {
        line.line_total = (Number(line.quantity) || 0) * (Number(line.rate) || 0)
      }
      lines[index] = line
      return { ...d, lines }
    })
  }

  const draftTotal = useMemo(
    () => draft?.lines.reduce((acc, l) => acc + (Number(l.line_total) || 0), 0) ?? 0,
    [draft]
  )

  async function confirmInvoice() {
    if (!draft || !profile) return
    setError(null)
    const total = draftTotal
    if (Math.abs(total - draft.totalAmount) > 0.01) {
      const proceed = window.confirm(
        `The lines add up to ${total.toFixed(2)} but the invoice total reads ${Number(draft.totalAmount).toFixed(2)}. Save anyway?`
      )
      if (!proceed) return
    }
    // Find or create supplier
    let supplierId: string | null = null
    if (draft.supplierName.trim()) {
      const name = draft.supplierName.trim()
      const existing = suppliers.find((s) => s.name.toLowerCase() === name.toLowerCase())
      if (existing) {
        supplierId = existing.id
      } else {
        const { data: newSup } = await supabase
          .from('suppliers')
          .insert({ name })
          .select()
          .maybeSingle()
        if (newSup) supplierId = (newSup as Supplier).id
      }
    }

    const fingerprint = draft.supplierName && draft.invoiceDate
      ? `${draft.supplierName.trim().toLowerCase()}|${draft.invoiceDate}|${Number(draft.totalAmount).toFixed(2)}`
      : null

    const { data: invoice, error: invError } = await supabase
      .from('invoices')
      .insert({
        supplier_id: supplierId,
        supplier_name: draft.supplierName.trim() || null,
        invoice_date: draft.invoiceDate || null,
        total_amount: Number(draft.totalAmount) || total,
        photo_path: photoPath,
        status: 'confirmed',
        invoice_fingerprint: fingerprint,
        created_by: profile.id,
      })
      .select()
      .maybeSingle()
    if (invError || !invoice) {
      setError(invError?.message ?? 'Could not save the invoice.')
      return
    }

    const lineRows = draft.lines.map((l) => ({
      invoice_id: invoice.id,
      item_id: l.item_id,
      item_name: l.item_name,
      quantity: Number(l.quantity) || 0,
      unit: l.unit,
      rate: Number(l.rate) || 0,
      line_total: Number(l.line_total) || 0,
    }))
    const { error: linesError } = await supabase.from('invoice_lines').insert(lineRows)
    if (linesError) {
      setError(linesError.message)
      return
    }

    // Record purchase movements
    const movements = draft.lines
      .filter((l) => l.item_id && Number(l.quantity) > 0)
      .map((l) => {
        const item = items.find((i) => i.id === l.item_id)
        const conv = conversions.find((c) => c.item_id === l.item_id && c.from_unit === l.unit)
        const base = l.unit === item?.unit ? Number(l.quantity) : conv ? Number(l.quantity) * Number(conv.multiplier) : Number(l.quantity)
        return {
          movement_date: draft.invoiceDate || new Date().toISOString().slice(0, 10),
          movement_type: 'purchase' as const,
          item_id: l.item_id,
          quantity: Number(l.quantity),
          unit: l.unit,
          quantity_base: base,
          invoice_id: invoice.id,
          recorded_by: profile.id,
        }
      })
    if (movements.length > 0) {
      await supabase.from('stock_movements').insert(movements)
    }

    await logAudit(profile, 'insert', 'invoices', invoice.id, {
      supplier: draft.supplierName,
      date: draft.invoiceDate,
      total: draft.totalAmount,
      lines: draft.lines.length,
    })

    setDraft(null)
    setPhotoPath(null)
    setWarnings([])
    setTab('history')
    setInfo('Invoice saved and stock updated.')
    load()
  }

  async function viewInvoice(inv: Invoice) {
    setViewing(inv)
    setViewUrl(null)
    const { data: lines } = await supabase.from('invoice_lines').select('*').eq('invoice_id', inv.id)
    setViewLines((lines as InvoiceLine[]) ?? [])
    if (inv.photo_path) {
      const { data } = await supabase.storage.from('invoice-photos').createSignedUrl(inv.photo_path, 3600)
      setViewUrl(data?.signedUrl ?? null)
    }
  }

  async function deleteInvoice(inv: Invoice) {
    if (profile?.role !== 'owner') {
      setError('Only the owner can delete invoices.')
      return
    }
    if (!window.confirm('Delete this invoice? Purchases it recorded will also be removed.')) return
    await supabase.from('stock_movements').delete().eq('invoice_id', inv.id)
    await supabase.from('invoices').delete().eq('id', inv.id)
    await logAudit(profile, 'delete', 'invoices', inv.id, { supplier: inv.supplier_name })
    load()
  }

  return (
    <div>
      <PageHeader
        title="Invoices"
        subtitle="Photograph a supplier invoice, let AI read it, review the lines, and save."
        actions={
          <>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) handlePhoto(f)
                e.target.value = ''
              }}
            />
            <Button onClick={() => fileRef.current?.click()} disabled={processing}>
              {processing ? 'Reading invoice...' : 'Take or upload invoice photo'}
            </Button>
          </>
        }
      />
      <ErrorMsg message={error} />
      {info && <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm rounded-lg px-4 py-3 mb-4">{info}</div>}
      {processing && (
        <div className="flex items-center gap-3 bg-white border border-slate-200 rounded-xl px-4 py-3 mb-4 text-sm text-slate-600">
          <div className="w-5 h-5 border-2 border-emerald-200 border-t-emerald-600 rounded-full animate-spin" />
          Uploading photo and reading the invoice with AI...
        </div>
      )}

      <div className="flex gap-1 mb-6 bg-slate-200/60 rounded-lg p-1 w-fit">
        {(['history', 'review'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-1.5 rounded-md text-sm font-medium capitalize transition-colors ${
              tab === t ? 'bg-white shadow text-slate-900' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            {t === 'review' ? `Review${draft ? ' (1)' : ''}` : 'History'}
          </button>
        ))}
      </div>

      {tab === 'history' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500 text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Date</th>
                  <th className="px-4 py-3 font-medium">Supplier</th>
                  <th className="px-4 py-3 font-medium text-right">Total</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Photo</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.map((inv) => (
                  <tr key={inv.id} className={`hover:bg-slate-50 transition-colors ${duplicateIds.includes(inv.id) ? 'bg-amber-50' : ''}`}>
                    <td className="px-4 py-3 text-slate-900">{inv.invoice_date ?? '—'}</td>
                    <td className="px-4 py-3 text-slate-600">{inv.supplier_name ?? '—'}</td>
                    <td className="px-4 py-3 text-right text-slate-900">{Number(inv.total_amount).toFixed(2)}</td>
                    <td className="px-4 py-3">
                      <Badge color={inv.status === 'confirmed' ? 'green' : 'amber'}>{inv.status}</Badge>
                    </td>
                    <td className="px-4 py-3">{inv.photo_path ? <Badge color="blue">Saved</Badge> : '—'}</td>
                    <td className="px-4 py-3 text-right space-x-1 whitespace-nowrap">
                      <Button variant="ghost" onClick={() => viewInvoice(inv)}>View</Button>
                      {profile?.role === 'owner' && (
                        <Button variant="ghost" onClick={() => deleteInvoice(inv)} className="!text-red-600">Delete</Button>
                      )}
                    </td>
                  </tr>
                ))}
                {invoices.length === 0 && (
                  <tr><td colSpan={6}><Empty message="No invoices yet. Take a photo of a supplier invoice to get started." /></td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'review' && !draft && <Empty message="Nothing to review. Take a photo of an invoice first." />}

      {tab === 'review' && draft && (
        <div className="space-y-4">
          {warnings.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-xl px-4 py-3 space-y-1">
              <div className="font-medium">Please check before confirming:</div>
              <ul className="list-disc list-inside">
                {warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}
          <Card className="p-6">
            <h2 className="font-semibold text-slate-900 mb-4">Invoice details</h2>
            <div className="grid sm:grid-cols-3 gap-4">
              <Field label="Supplier">
                <Input value={draft.supplierName} onChange={(e) => setDraft({ ...draft, supplierName: e.target.value })} placeholder="Supplier name" />
              </Field>
              <Field label="Invoice date">
                <Input type="date" value={draft.invoiceDate} onChange={(e) => setDraft({ ...draft, invoiceDate: e.target.value })} />
              </Field>
              <Field label="Total on invoice">
                <Input type="number" step="any" value={draft.totalAmount} onChange={(e) => setDraft({ ...draft, totalAmount: Number(e.target.value) })} />
              </Field>
            </div>
            {Math.abs(draftTotal - draft.totalAmount) > 0.01 && (
              <div className="mt-3 text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                Lines add up to <strong>{draftTotal.toFixed(2)}</strong>, but the invoice total reads <strong>{Number(draft.totalAmount).toFixed(2)}</strong>.
              </div>
            )}
          </Card>

          <Card className="overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-semibold text-slate-900">Lines</h2>
              <Button
                variant="secondary"
                onClick={() => setDraft({ ...draft, lines: [...draft.lines, { item_id: null, item_name: '', quantity: 0, unit: 'bottle', rate: 0, line_total: 0, matched: false }] })}
              >
                Add line
              </Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-left">
                  <tr>
                    <th className="px-4 py-2 font-medium">Item</th>
                    <th className="px-4 py-2 font-medium w-24">Qty</th>
                    <th className="px-4 py-2 font-medium w-24">Unit</th>
                    <th className="px-4 py-2 font-medium w-28">Rate</th>
                    <th className="px-4 py-2 font-medium w-28 text-right">Line total</th>
                    <th className="px-4 py-2 w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {draft.lines.map((line, idx) => (
                    <tr key={idx}>
                      <td className="px-4 py-2">
                        <div className="flex items-center gap-2">
                          <Select
                            value={line.item_id ?? ''}
                            onChange={(e) => {
                              const item = items.find((i) => i.id === (e.target as HTMLSelectElement).value)
                              updateDraftLine(idx, { item_id: (e.target as HTMLSelectElement).value || null, matched: !!item, matchedName: item?.name, item_name: item?.name ?? line.item_name })
                            }}
                            className="!w-48"
                          >
                            <option value="">Not matched — pick item</option>
                            {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                          </Select>
                          <Input value={line.item_name} onChange={(e) => updateDraftLine(idx, { item_name: e.target.value })} className="!w-44" placeholder="Name on invoice" />
                          {line.matched && <Badge color="green">Matched</Badge>}
                        </div>
                      </td>
                      <td className="px-4 py-2">
                        <Input type="number" step="any" min="0" value={line.quantity} onChange={(e) => updateDraftLine(idx, { quantity: Number(e.target.value) })} />
                      </td>
                      <td className="px-4 py-2">
                        <Input value={line.unit} onChange={(e) => updateDraftLine(idx, { unit: e.target.value })} />
                      </td>
                      <td className="px-4 py-2">
                        <Input type="number" step="any" min="0" value={line.rate} onChange={(e) => updateDraftLine(idx, { rate: Number(e.target.value) })} />
                      </td>
                      <td className="px-4 py-2 text-right">
                        <Input type="number" step="any" value={line.line_total} onChange={(e) => updateDraftLine(idx, { line_total: Number(e.target.value) })} className="text-right" />
                      </td>
                      <td className="px-4 py-2 text-center">
                        <button
                          onClick={() => setDraft({ ...draft, lines: draft.lines.filter((_, i) => i !== idx) })}
                          className="text-slate-400 hover:text-red-600"
                          aria-label="Remove line"
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                  {draft.lines.length === 0 && (
                    <tr><td colSpan={6}><Empty message="No lines. Add lines manually or re-take the photo." /></td></tr>
                  )}
                </tbody>
                <tfoot className="bg-slate-50 font-medium text-slate-900">
                  <tr>
                    <td className="px-4 py-3" colSpan={4}>Sum of lines</td>
                    <td className="px-4 py-3 text-right">{draftTotal.toFixed(2)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </Card>

          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setDraft(null)
                setPhotoPath(null)
                setWarnings([])
                setTab('history')
              }}
            >
              Discard
            </Button>
            <Button onClick={confirmInvoice}>Confirm and save invoice</Button>
          </div>
        </div>
      )}

      {viewing && (
        <Modal title={`Invoice — ${viewing.supplier_name ?? 'Unknown supplier'}`} onClose={() => setViewing(null)} wide>
          <div className="grid sm:grid-cols-2 gap-6">
            <div>
              <div className="space-y-2 text-sm mb-4">
                <div><span className="text-slate-500">Date:</span> {viewing.invoice_date ?? '—'}</div>
                <div><span className="text-slate-500">Total:</span> {Number(viewing.total_amount).toFixed(2)}</div>
                <div><span className="text-slate-500">Status:</span> <Badge color={viewing.status === 'confirmed' ? 'green' : 'amber'}>{viewing.status}</Badge></div>
              </div>
              <table className="w-full text-sm border border-slate-200 rounded-lg overflow-hidden">
                <thead className="bg-slate-50 text-slate-500 text-left text-xs">
                  <tr>
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2">Unit</th>
                    <th className="px-3 py-2 text-right">Rate</th>
                    <th className="px-3 py-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {viewLines.map((l) => (
                    <tr key={l.id}>
                      <td className="px-3 py-2">{l.item_name}</td>
                      <td className="px-3 py-2 text-right">{l.quantity}</td>
                      <td className="px-3 py-2">{l.unit}</td>
                      <td className="px-3 py-2 text-right">{Number(l.rate).toFixed(2)}</td>
                      <td className="px-3 py-2 text-right">{Number(l.line_total).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <div className="text-sm font-medium text-slate-700 mb-2">Original photo</div>
              {viewUrl ? (
                <img src={viewUrl} alt="Invoice" className="rounded-lg border border-slate-200 w-full" />
              ) : (
                <Empty message="No photo stored for this invoice." />
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
