import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { logAudit } from '../lib/audit'
import { toBaseUnits, unitsForItem } from '../lib/stock'
import type { Item, MovementType, StockMovement, UnitConversion } from '../lib/types'
import { MOVEMENT_LABELS } from '../lib/types'
import { Badge, Button, Card, Empty, ErrorMsg, Input, PageHeader, Select } from '../components/ui'
import { Modal } from './ItemsSuppliers'


const ENTRY_TYPES: { type: MovementType; label: string; sign: number }[] = [
  { type: 'sale', label: 'Sales', sign: -1 },
  { type: 'waste', label: 'Waste', sign: -1 },
  { type: 'damage', label: 'Damage', sign: -1 },
  { type: 'expiry', label: 'Expiry', sign: -1 },
  { type: 'return_in', label: 'Customer returns', sign: 1 },
  { type: 'return_out', label: 'Return to supplier', sign: -1 },
  { type: 'opening', label: 'Opening stock', sign: 1 },
]

type Tab = 'entry' | 'stock' | 'movements' | 'closing'

export default function DailyStock() {
  const { profile } = useAuth()
  const [tab, setTab] = useState<Tab>('entry')
  const [items, setItems] = useState<Item[]>([])
  const [conversions, setConversions] = useState<UnitConversion[]>([])
  const [movements, setMovements] = useState<StockMovement[]>([])
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [search, setSearch] = useState('')

  // Entry state: which entry type, and quantities per item+unit
  const [entryType, setEntryType] = useState<MovementType>('sale')
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [saving, setSaving] = useState(false)

  // Closing count state
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [showCountModal, setShowCountModal] = useState(false)

  // Sales slip upload state
  const slipRef = useRef<HTMLInputElement>(null)
  const [readingSlip, setReadingSlip] = useState(false)
  const [slipLines, setSlipLines] = useState<{ item_id: string | null; item_name: string; quantity: number; matched: boolean }[] | null>(null)

  useEffect(() => {
    load()
  }, [])

  async function load() {
    const [itemsRes, convRes, movRes] = await Promise.all([
      supabase.from('items').select('*').eq('active', true).order('name'),
      supabase.from('unit_conversions').select('*'),
      supabase.from('stock_movements')
        .select('*, items(name, unit), profiles(full_name, email)')
        .order('recorded_at', { ascending: false })
        .limit(500),
    ])
    if (itemsRes.error) setError(itemsRes.error.message)
    setItems((itemsRes.data as Item[]) ?? [])
    setConversions((convRes.data as UnitConversion[]) ?? [])
    setMovements((movRes.data as StockMovement[]) ?? [])
  }

  // Current stock per item: opening + purchases + returns_in - sales - waste - damage - expiry - return_out
  const stockByItem = useMemo(() => {
    const map: Record<string, number> = {}
    for (const item of items) map[item.id] = 0
    for (const m of movements) {
      if (!(m.item_id in map)) continue
      switch (m.movement_type) {
        case 'opening':
        case 'purchase':
        case 'return_in':
          map[m.item_id] += Number(m.quantity_base)
          break
        case 'sale':
        case 'waste':
        case 'damage':
        case 'expiry':
        case 'return_out':
          map[m.item_id] -= Number(m.quantity_base)
          break
        case 'count_correction':
          map[m.item_id] += Number(m.quantity_base)
          break
      }
    }
    return map
  }, [items, movements])

  const filteredItems = useMemo(
    () => items.filter((i) => i.name.toLowerCase().includes(search.toLowerCase())),
    [items, search]
  )

  function setQty(itemId: string, unit: string, value: number) {
    setQuantities((q) => ({ ...q, [`${itemId}|${unit}`]: value }))
  }

  async function saveEntry() {
    if (!profile) return
    setError(null)
    setInfo(null)
    const sign = ENTRY_TYPES.find((t) => t.type === entryType)?.sign ?? -1
    const rows = Object.entries(quantities)
      .filter(([, qty]) => Number(qty) > 0)
      .map(([key, qty]) => {
        const [itemId, unit] = key.split('|')
        const item = items.find((i) => i.id === itemId)
        return {
          movement_date: date,
          movement_type: entryType,
          item_id: itemId,
          quantity: Number(qty),
          unit,
          quantity_base: sign * toBaseUnits(Number(qty), unit, item, conversions),
          recorded_by: profile.id,
        }
      })
    if (rows.length === 0) {
      setError('Enter at least one quantity above zero.')
      return
    }
    setSaving(true)
    const { error: insError } = await supabase.from('stock_movements').insert(rows)
    setSaving(false)
    if (insError) {
      setError(insError.message)
      return
    }
    await logAudit(profile, 'insert', 'stock_movements', null, {
      type: entryType,
      date,
      lines: rows.length,
    })
    setQuantities({})
    setInfo(`${MOVEMENT_LABELS[entryType]} saved for ${rows.length} item${rows.length > 1 ? 's' : ''}.`)
    load()
  }

  async function handleSlipUpload(file: File) {
    setError(null)
    setReadingSlip(true)
    try {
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
      const lines = ((body.lines ?? []) as Record<string, unknown>[]).map((l) => {
        const name = String(l.item_name ?? '')
        const lower = name.toLowerCase()
        const match = items.find((i) => i.name.toLowerCase() === lower)
          ?? items.find((i) => lower.includes(i.name.toLowerCase()) || i.name.toLowerCase().includes(lower))
        return {
          item_id: match?.id ?? null,
          item_name: name,
          quantity: Number(l.quantity) || 0,
          matched: !!match,
        }
      }).filter((l) => l.quantity > 0)
      if (lines.length === 0) {
        throw new Error('No items with quantities were found on that slip. Try a clearer photo or enter sales by tapping the items.')
      }
      setSlipLines(lines)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong reading the sales slip.')
    } finally {
      setReadingSlip(false)
    }
  }

  async function saveSlipSales() {
    if (!profile || !slipLines) return
    setError(null)
    const rows = slipLines
      .filter((l) => l.item_id && Number(l.quantity) > 0)
      .map((l) => {
        const item = items.find((i) => i.id === l.item_id)
        return {
          movement_date: date,
          movement_type: 'sale' as MovementType,
          item_id: l.item_id,
          quantity: Number(l.quantity),
          unit: item?.unit ?? 'bottle',
          quantity_base: -Number(l.quantity),
          note: 'From uploaded sales slip',
          recorded_by: profile.id,
        }
      })
    if (rows.length === 0) {
      setError('Match at least one line to an item before saving.')
      return
    }
    const { error: insError } = await supabase.from('stock_movements').insert(rows)
    if (insError) {
      setError(insError.message)
      return
    }
    await logAudit(profile, 'insert', 'stock_movements', null, { type: 'sale', date, source: 'slip', lines: rows.length })
    setSlipLines(null)
    setInfo(`Sales from slip saved for ${rows.length} item${rows.length > 1 ? 's' : ''}.`)
    load()
  }

  // Closing count
  const countedItems = useMemo(
    () =>
      items
        .map((item) => {
          const expected = stockByItem[item.id] ?? 0
          const counted = counts[item.id]
          const diff = counted === undefined || Number.isNaN(counted) ? null : Number(counted) - expected
          return { item, expected, counted: counted === undefined || Number.isNaN(counted) ? null : Number(counted), diff }
        })
        .filter((r) => r.counted !== null && r.diff !== 0),
    [items, counts, stockByItem]
  )

  async function saveClosingCount() {
    if (!profile) return
    setError(null)
    const rows = countedItems
      .filter((r) => r.diff !== null)
      .map((r) => ({
        movement_date: date,
        movement_type: 'count_correction' as MovementType,
        item_id: r.item.id,
        quantity: r.diff!,
        unit: r.item.unit,
        quantity_base: r.diff!,
        note: `Closing count: expected ${r.expected}, counted ${r.counted}`,
        recorded_by: profile.id,
      }))
    if (rows.length === 0) {
      setError('No differences to correct. Enter counted quantities first.')
      return
    }
    const { error: insError } = await supabase.from('stock_movements').insert(rows)
    if (insError) {
      setError(insError.message)
      return
    }
    await logAudit(profile, 'insert', 'stock_movements', null, {
      type: 'count_correction',
      date,
      lines: rows.length,
    })
    setCounts({})
    setShowCountModal(false)
    setInfo(`Closing count saved — ${rows.length} correction${rows.length > 1 ? 's' : ''} recorded.`)
    load()
  }

  return (
    <div>
      <PageHeader
        title="Daily Stock"
        subtitle="Record sales and losses, check current stock, review movements, and close the day with a count."
        actions={
          <div className="flex items-center gap-2">
            <label className="text-sm text-slate-600">Date</label>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="!w-40" />
          </div>
        }
      />
      <ErrorMsg message={error} />
      {info && <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm rounded-lg px-4 py-3 mb-4">{info}</div>}

      <div className="flex gap-1 mb-6 bg-slate-200/60 rounded-lg p-1 w-fit overflow-x-auto">
        {(['entry', 'stock', 'movements', 'closing'] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-1.5 rounded-md text-sm font-medium capitalize whitespace-nowrap transition-colors ${
              tab === t ? 'bg-white shadow text-slate-900' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            {t === 'entry' ? 'Entry' : t === 'stock' ? 'Current stock' : t === 'movements' ? 'Movement history' : 'Closing count'}
          </button>
        ))}
      </div>

      {tab === 'entry' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {ENTRY_TYPES.map((t) => (
              <button
                key={t.type}
                onClick={() => setEntryType(t.type)}
                className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors ${
                  entryType === t.type
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-700 border-slate-300 hover:border-emerald-400'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {entryType === 'sale' && (
            <Card className="p-4 flex items-center justify-between gap-4 flex-wrap">
              <div>
                <div className="text-sm font-medium text-slate-900">Upload a sales slip instead</div>
                <div className="text-xs text-slate-500">Photograph the sales slip and the app reads the items and quantities for you.</div>
              </div>
              <input
                ref={slipRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) handleSlipUpload(f)
                  e.target.value = ''
                }}
              />
              <Button variant="secondary" onClick={() => slipRef.current?.click()} disabled={readingSlip}>
                {readingSlip ? 'Reading slip...' : 'Upload sales slip photo'}
              </Button>
            </Card>
          )}

          <Card className="p-4">
            <Input placeholder="Search items..." value={search} onChange={(e) => setSearch(e.target.value)} className="!w-full sm:!w-72 mb-4" />
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredItems.map((item) => {
                const units = unitsForItem(item, conversions)
                return (
                  <div key={item.id} className="border border-slate-200 rounded-xl p-3 hover:border-emerald-300 transition-colors">
                    <div className="flex items-center justify-between mb-2">
                      <div>
                        <div className="text-sm font-medium text-slate-900">{item.name}</div>
                        <div className="text-xs text-slate-500">
                          In stock: {stockByItem[item.id] ?? 0} {item.unit}
                        </div>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      {units.map((u) => (
                        <div key={u} className="flex items-center gap-1">
                          <input
                            type="number"
                            min="0"
                            step="any"
                            placeholder={`0 ${u}`}
                            value={quantities[`${item.id}|${u}`] ?? ''}
                            onChange={(e) => setQty(item.id, u, Number(e.target.value))}
                            className="w-20 px-2 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })}
              {filteredItems.length === 0 && <Empty message="No active items found." />}
            </div>
          </Card>

          <div className="flex justify-end">
            <Button onClick={saveEntry} disabled={saving}>
              {saving ? 'Saving...' : `Save ${MOVEMENT_LABELS[entryType].toLowerCase()}`}
            </Button>
          </div>
        </div>
      )}

      {tab === 'stock' && (
        <Card className="overflow-hidden">
          <div className="p-4 border-b border-slate-200">
            <Input placeholder="Search items..." value={search} onChange={(e) => setSearch(e.target.value)} className="!w-full sm:!w-72" />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500 text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Item</th>
                  <th className="px-4 py-3 font-medium text-right">In stock</th>
                  <th className="px-4 py-3 font-medium">Unit</th>
                  <th className="px-4 py-3 font-medium text-right">Reorder level</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredItems.map((item) => {
                  const qty = stockByItem[item.id] ?? 0
                  const low = qty <= Number(item.reorder_level)
                  return (
                    <tr key={item.id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-4 py-3 font-medium text-slate-900">{item.name}</td>
                      <td className={`px-4 py-3 text-right font-medium ${qty < 0 ? 'text-red-600' : 'text-slate-900'}`}>{qty}</td>
                      <td className="px-4 py-3 text-slate-600">{item.unit}</td>
                      <td className="px-4 py-3 text-right text-slate-600">{item.reorder_level}</td>
                      <td className="px-4 py-3">
                        {low ? <Badge color="red">Reorder</Badge> : <Badge color="green">OK</Badge>}
                      </td>
                    </tr>
                  )
                })}
                {filteredItems.length === 0 && (
                  <tr><td colSpan={5}><Empty message="No items." /></td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'movements' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500 text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Date</th>
                  <th className="px-4 py-3 font-medium">Item</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium text-right">Change</th>
                  <th className="px-4 py-3 font-medium">Note</th>
                  <th className="px-4 py-3 font-medium">By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {movements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{m.movement_date}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">{m.items?.name ?? '—'}</td>
                    <td className="px-4 py-3">
                      <Badge color={
                        m.movement_type === 'sale' ? 'blue'
                        : m.movement_type === 'purchase' || m.movement_type === 'opening' ? 'green'
                        : 'amber'
                      }>
                        {MOVEMENT_LABELS[m.movement_type]}
                      </Badge>
                    </td>
                    <td className={`px-4 py-3 text-right font-medium ${Number(m.quantity_base) < 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                      {Number(m.quantity_base) > 0 ? '+' : ''}{m.quantity_base} {m.items?.unit ?? m.unit}
                    </td>
                    <td className="px-4 py-3 text-slate-500 text-xs">{m.note ?? '—'}</td>
                    <td className="px-4 py-3 text-slate-500 text-xs">{m.profiles?.full_name || m.profiles?.email || '—'}</td>
                  </tr>
                ))}
                {movements.length === 0 && (
                  <tr><td colSpan={6}><Empty message="No stock movements yet." /></td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'closing' && (
        <div className="space-y-4">
          <Card className="p-6">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div>
                <h2 className="font-semibold text-slate-900">Closing count</h2>
                <p className="text-sm text-slate-500 mt-1 max-w-xl">
                  Count what is physically on the shelf for each item. The app compares your count with the
                  expected stock and records a correction for every difference, so the records match reality.
                </p>
              </div>
              <Button onClick={() => setShowCountModal(true)}>Start counting</Button>
            </div>
          </Card>
          <Card className="overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h3 className="font-medium text-slate-900">Expected stock for {date}</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-left">
                  <tr>
                    <th className="px-4 py-3 font-medium">Item</th>
                    <th className="px-4 py-3 font-medium text-right">Expected</th>
                    <th className="px-4 py-3 font-medium">Unit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((item) => (
                    <tr key={item.id}>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{item.name}</td>
                      <td className="px-4 py-2.5 text-right">{stockByItem[item.id] ?? 0}</td>
                      <td className="px-4 py-2.5 text-slate-600">{item.unit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {showCountModal && (
        <Modal title={`Count for ${date}`} onClose={() => setShowCountModal(false)} wide>
          <div className="space-y-4">
            <div className="max-h-96 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
              {items.map((item) => {
                const expected = stockByItem[item.id] ?? 0
                const counted = counts[item.id]
                const diff = counted === undefined || Number.isNaN(counted) ? null : Number(counted) - expected
                return (
                  <div key={item.id} className="flex items-center justify-between px-4 py-2.5 gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-slate-900 truncate">{item.name}</div>
                      <div className="text-xs text-slate-500">Expected: {expected} {item.unit}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min="0"
                        step="any"
                        placeholder="counted"
                        value={counts[item.id] ?? ''}
                        onChange={(e) => setCounts((c) => ({ ...c, [item.id]: Number(e.target.value) }))}
                        className="w-24 px-2 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                      {diff !== null && counted !== undefined && (
                        <span className={`text-xs font-medium w-16 text-right ${diff === 0 ? 'text-slate-400' : diff > 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                          {diff > 0 ? '+' : ''}{diff} {item.unit}
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-slate-500">{countedItems.length} difference{countedItems.length !== 1 ? 's' : ''} found</span>
              <div className="flex gap-2">
                <Button variant="secondary" onClick={() => setShowCountModal(false)}>Cancel</Button>
                <Button onClick={saveClosingCount}>Save corrections</Button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {slipLines && (
        <Modal title="Review sales from slip" onClose={() => setSlipLines(null)} wide>
          <div className="space-y-4">
            <p className="text-sm text-slate-500">
              Check the items the app read from the slip. Match anything it could not recognise, then save.
            </p>
            <div className="max-h-96 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
              {slipLines.map((line, idx) => (
                <div key={idx} className="flex items-center justify-between px-4 py-2.5 gap-3 flex-wrap">
                  <div className="flex-1 min-w-40">
                    <div className="text-sm font-medium text-slate-900">{line.item_name}</div>
                    <div className="text-xs text-slate-500">Qty: {line.quantity}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Select
                      value={line.item_id ?? ''}
                      onChange={(e) => {
                        const val = (e.target as HTMLSelectElement).value
                        setSlipLines((lines) =>
                          lines
                            ? lines.map((l, i) =>
                                i === idx
                                  ? { ...l, item_id: val || null, matched: !!val, item_name: val ? (items.find((it) => it.id === val)?.name ?? l.item_name) : l.item_name }
                                  : l
                              )
                            : lines
                        )
                      }}
                      className="!w-56"
                    >
                      <option value="">Not matched — pick item</option>
                      {items.map((i) => (
                        <option key={i.id} value={i.id}>{i.name}</option>
                      ))}
                    </Select>
                    {line.matched ? <Badge color="green">Matched</Badge> : <Badge color="red">Unmatched</Badge>}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setSlipLines(null)}>Discard</Button>
              <Button onClick={saveSlipSales}>Save sales</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
