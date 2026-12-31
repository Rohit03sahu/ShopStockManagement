import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import type { AuditEntry, BackupRow, Item, StockMovement, Supplier } from '../lib/types'
import { Badge, Button, Card, Empty, ErrorMsg, PageHeader } from '../components/ui'

type Tab = 'orders' | 'summary' | 'audit' | 'backup'

export default function Reports() {
  const [tab, setTab] = useState<Tab>('orders')
  const [items, setItems] = useState<Item[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [movements, setMovements] = useState<StockMovement[]>([])
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [audit, setAudit] = useState<AuditEntry[]>([])
  const [backups, setBackups] = useState<BackupRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [runningBackup, setRunningBackup] = useState(false)

  useEffect(() => {
    load()
  }, [])

  async function load() {
    const [itemsRes, supRes, movRes, invRes, auditRes, backupRes] = await Promise.all([
      supabase.from('items').select('*').eq('active', true).order('name'),
      supabase.from('suppliers').select('*').order('name'),
      supabase.from('stock_movements').select('*, items(name, unit), profiles(full_name, email)').order('movement_date').order('recorded_at'),
      supabase.from('invoices').select('*').order('created_at', { ascending: false }),
      supabase.from('audit_log').select('*').order('at', { ascending: false }).limit(200),
      supabase.from('backups').select('id, backup_date, table_name, row_count, created_at').order('backup_date', { ascending: false }).limit(100),
    ])
    if (itemsRes.error) setError(itemsRes.error.message)
    setItems((itemsRes.data as Item[]) ?? [])
    setSuppliers(supRes.data ?? [])
    setMovements((movRes.data as StockMovement[]) ?? [])
    setInvoices((invRes.data as Invoice[]) ?? [])
    setAudit((auditRes.data as AuditEntry[]) ?? [])
    setBackups((backupRes.data as BackupRow[]) ?? [])
  }

  const stockByItem = useMemo(() => {
    const map: Record<string, number> = {}
    for (const item of items) map[item.id] = 0
    for (const m of movements) {
      if (!(m.item_id in map)) continue
      const qty = Number(m.quantity_base)
      if (m.movement_type === 'opening' || m.movement_type === 'purchase' || m.movement_type === 'return_in' || m.movement_type === 'count_correction') {
        map[m.item_id] += qty
      } else {
        map[m.item_id] -= qty
      }
    }
    return map
  }, [items, movements])

  // Shortage list grouped by supplier
  const shortages = useMemo(() => {
    const list = items
      .filter((i) => (stockByItem[i.id] ?? 0) <= Number(i.reorder_level))
      .map((i) => {
        const suggested = Math.max(Number(i.reorder_level) * 2 - (stockByItem[i.id] ?? 0), Number(i.reorder_level))
        return {
          item: i,
          current: stockByItem[i.id] ?? 0,
          suggested: Math.ceil(suggested),
        }
      })
    const bySupplier: Record<string, typeof list> = {}
    for (const s of list) {
      const supplier = suppliers.find((sup) => sup.id === s.item.supplier_id)
      const key = supplier?.name ?? s.item.supplier_id ? (supplier?.name ?? 'No supplier set') : 'No supplier set'
      ;(bySupplier[key] ??= []).push(s)
    }
    return bySupplier
  }, [items, suppliers, stockByItem])

  const shortageCount = useMemo(
    () => Object.values(shortages).reduce((acc, arr) => acc + arr.length, 0),
    [shortages]
  )

  // Daily summaries for the last 14 days that have activity
  const summaries = useMemo(() => {
    const byDate: Record<string, { purchases: number; sales: number; waste: number; corrections: number; salesValue: number }> = {}
    const today = new Date().toISOString().slice(0, 10)
    for (const m of movements) {
      const d = m.movement_date
      byDate[d] ??= { purchases: 0, sales: 0, waste: 0, corrections: 0, salesValue: 0 }
      const qty = Number(m.quantity_base)
      const item = items.find((i) => i.id === m.item_id)
      switch (m.movement_type) {
        case 'purchase':
          byDate[d].purchases += 1
          break
        case 'sale':
          byDate[d].sales += 1
          byDate[d].salesValue += Math.abs(qty) * Number(item?.selling_price ?? 0)
          break
        case 'waste':
        case 'damage':
        case 'expiry':
          byDate[d].waste += 1
          break
        case 'count_correction':
          byDate[d].corrections += 1
          break
      }
    }
    void today
    return Object.entries(byDate)
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .slice(0, 14)
  }, [movements, items])

  function movementCount(date: string, types: string[]) {
    return movements
      .filter((m) => m.movement_date === date && types.includes(m.movement_type))
      .reduce((acc, m) => acc + Math.abs(Number(m.quantity_base)), 0)
  }

  async function runBackup() {
    setRunningBackup(true)
    setError(null)
    try {
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/daily-backup`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
        },
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body?.error || `Backup failed (${res.status})`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup failed.')
    } finally {
      setRunningBackup(false)
    }
  }

  const backupDays = useMemo(() => {
    const byDate: Record<string, BackupRow[]> = {}
    for (const b of backups) (byDate[b.backup_date] ??= []).push(b)
    return Object.entries(byDate)
  }, [backups])

  return (
    <div>
      <PageHeader
        title="Reports & Safety"
        subtitle="What to reorder, what happened each day, who changed what, and your backups."
      />
      <ErrorMsg message={error} />

      <div className="flex gap-1 mb-6 bg-slate-200/60 rounded-lg p-1 w-fit overflow-x-auto">
        {([
          ['orders', `Order list${shortageCount ? ` (${shortageCount})` : ''}`],
          ['summary', 'Daily summary'],
          ['audit', 'Change log'],
          ['backup', 'Backups'],
        ] as [Tab, string][]).map(([t, label]) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-1.5 rounded-md text-sm font-medium whitespace-nowrap transition-colors ${
              tab === t ? 'bg-white shadow text-slate-900' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'orders' && (
        <div className="space-y-4">
          {shortageCount === 0 && (
            <Card className="p-6"><Empty message="Nothing to reorder — all items are above their reorder level." /></Card>
          )}
          {Object.entries(shortages).map(([supplier, list]) => (
            <Card key={supplier} className="overflow-hidden">
              <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <h2 className="font-semibold text-slate-900">{supplier}</h2>
                <Badge color="amber">{list.length} item{list.length > 1 ? 's' : ''} to order</Badge>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-slate-500 text-left">
                    <tr>
                      <th className="px-6 py-2 font-medium">Item</th>
                      <th className="px-6 py-2 font-medium text-right">In stock</th>
                      <th className="px-6 py-2 font-medium text-right">Reorder level</th>
                      <th className="px-6 py-2 font-medium text-right">Suggested order</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {list.map(({ item, current, suggested }) => (
                      <tr key={item.id}>
                        <td className="px-6 py-2.5 font-medium text-slate-900">{item.name}</td>
                        <td className={`px-6 py-2.5 text-right ${current <= 0 ? 'text-red-600 font-medium' : 'text-slate-700'}`}>{current} {item.unit}</td>
                        <td className="px-6 py-2.5 text-right text-slate-500">{item.reorder_level}</td>
                        <td className="px-6 py-2.5 text-right font-medium text-emerald-700">{suggested} {item.unit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}
        </div>
      )}

      {tab === 'summary' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500 text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Date</th>
                  <th className="px-4 py-3 font-medium text-right">Purchases (items)</th>
                  <th className="px-4 py-3 font-medium text-right">Sales (items)</th>
                  <th className="px-4 py-3 font-medium text-right">Sales value</th>
                  <th className="px-4 py-3 font-medium text-right">Waste/damage/expiry</th>
                  <th className="px-4 py-3 font-medium text-right">Count corrections</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {summaries.map(([date, s]) => (
                  <tr key={date} className="hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-3 font-medium text-slate-900">{date}</td>
                    <td className="px-4 py-3 text-right">{movementCount(date, ['purchase', 'opening'])}</td>
                    <td className="px-4 py-3 text-right">{movementCount(date, ['sale'])}</td>
                    <td className="px-4 py-3 text-right">{s.salesValue.toFixed(2)}</td>
                    <td className="px-4 py-3 text-right">{movementCount(date, ['waste', 'damage', 'expiry', 'return_out'])}</td>
                    <td className="px-4 py-3 text-right">{movementCount(date, ['count_correction'])}</td>
                  </tr>
                ))}
                {summaries.length === 0 && (
                  <tr><td colSpan={6}><Empty message="No activity recorded yet." /></td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'audit' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500 text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">When</th>
                  <th className="px-4 py-3 font-medium">Who</th>
                  <th className="px-4 py-3 font-medium">Action</th>
                  <th className="px-4 py-3 font-medium">What</th>
                  <th className="px-4 py-3 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {audit.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{new Date(a.at).toLocaleString()}</td>
                    <td className="px-4 py-3 text-slate-900">{a.actor_name ?? '—'}</td>
                    <td className="px-4 py-3">
                      <Badge color={a.action === 'delete' ? 'red' : a.action === 'insert' ? 'green' : 'slate'}>{a.action}</Badge>
                    </td>
                    <td className="px-4 py-3 text-slate-600 capitalize">{a.table_name.replace(/_/g, ' ')}</td>
                    <td className="px-4 py-3 text-slate-500 text-xs max-w-md truncate">
                      {a.changes ? JSON.stringify(a.changes) : '—'}
                    </td>
                  </tr>
                ))}
                {audit.length === 0 && (
                  <tr><td colSpan={5}><Empty message="No changes recorded yet." /></td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'backup' && (
        <div className="space-y-4">
          <Card className="p-6">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div>
                <h2 className="font-semibold text-slate-900">Automatic daily backup</h2>
                <p className="text-sm text-slate-500 mt-1 max-w-xl">
                  A copy of all items, suppliers, invoices and stock movements is saved every day.
                  You can also run a backup right now.
                </p>
              </div>
              <Button onClick={runBackup} disabled={runningBackup}>
                {runningBackup ? 'Backing up...' : 'Run backup now'}
              </Button>
            </div>
          </Card>
          {backupDays.map(([date, rows]) => (
            <Card key={date} className="p-6">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-semibold text-slate-900">{date}</h3>
                <Badge color="green">{rows.reduce((acc, r) => acc + r.row_count, 0)} rows</Badge>
              </div>
              <div className="flex flex-wrap gap-2">
                {rows.map((r) => (
                  <span key={r.id} className="bg-slate-100 text-slate-700 text-xs rounded-full px-3 py-1">
                    {r.table_name.replace(/_/g, ' ')}: {r.row_count}
                  </span>
                ))}
              </div>
            </Card>
          ))}
          {backupDays.length === 0 && <Card className="p-6"><Empty message="No backups yet. Click 'Run backup now' to create the first one." /></Card>}
        </div>
      )}
    </div>
  )
}
