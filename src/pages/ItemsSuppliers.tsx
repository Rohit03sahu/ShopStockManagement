import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { logAudit } from '../lib/audit'
import type { Category, Item, Profile, Supplier, UnitConversion } from '../lib/types'
import { Badge, Button, Card, Empty, ErrorMsg, Input, PageHeader, Select } from '../components/ui'


interface ItemRow extends Item {
  category_name?: string
  supplier_name?: string
}

const emptyItem = {
  name: '',
  category_id: '',
  unit: 'bottle',
  selling_price: 0,
  reorder_level: 0,
  supplier_id: '',
}

export default function ItemsSuppliers() {
  const { profile } = useAuth()
  const [items, setItems] = useState<ItemRow[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [conversions, setConversions] = useState<UnitConversion[]>([])
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [tab, setTab] = useState<'items' | 'suppliers'>('items')
  const [showItemForm, setShowItemForm] = useState(false)
  const [showSupplierForm, setShowSupplierForm] = useState(false)
  const [editingItem, setEditingItem] = useState<ItemRow | null>(null)
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null)
  const [form, setForm] = useState({ ...emptyItem })
  const [supplierForm, setSupplierForm] = useState({ name: '', phone: '', notes: '' })
  const [convForm, setConvForm] = useState({ item_id: '', from_unit: '', multiplier: 24 })

  useEffect(() => {
    load()
  }, [])

  async function load() {
    const [itemsRes, suppliersRes, categoriesRes, conversionsRes] = await Promise.all([
      supabase.from('items').select('*, categories(name), suppliers(name)').order('name'),
      supabase.from('suppliers').select('*').order('name'),
      supabase.from('categories').select('*').order('name'),
      supabase.from('unit_conversions').select('*'),
    ])
    if (itemsRes.error) setError(itemsRes.error.message)
    setItems((itemsRes.data as ItemRow[]) ?? [])
    setSuppliers(suppliersRes.data ?? [])
    setCategories(categoriesRes.data ?? [])
    setConversions((conversionsRes.data as UnitConversion[]) ?? [])
  }

  const filtered = useMemo(
    () =>
      items.filter(
        (i) =>
          i.name.toLowerCase().includes(search.toLowerCase()) ||
          (i.category_name ?? '').toLowerCase().includes(search.toLowerCase())
      ),
    [items, search]
  )

  function openNewItem() {
    setEditingItem(null)
    setForm({ ...emptyItem, category_id: categories[0]?.id ?? '', supplier_id: '' })
    setShowItemForm(true)
  }

  function openEditItem(item: ItemRow) {
    setEditingItem(item)
    setForm({
      name: item.name,
      category_id: item.category_id ?? '',
      unit: item.unit,
      selling_price: item.selling_price,
      reorder_level: item.reorder_level,
      supplier_id: item.supplier_id ?? '',
    })
    setShowItemForm(true)
  }

  async function saveItem() {
    setError(null)
    if (!form.name.trim()) {
      setError('Item name is required.')
      return
    }
    const payload = {
      name: form.name.trim(),
      category_id: form.category_id || null,
      unit: form.unit.trim() || 'bottle',
      selling_price: Number(form.selling_price) || 0,
      reorder_level: Number(form.reorder_level) || 0,
      supplier_id: form.supplier_id || null,
    }
    let res
    if (editingItem) {
      res = await supabase.from('items').update(payload).eq('id', editingItem.id)
    } else {
      res = await supabase.from('items').insert(payload)
    }
    if (res.error) {
      setError(res.error.message)
      return
    }
    await logAudit(
      profile,
      editingItem ? 'update' : 'insert',
      'items',
      editingItem?.id ?? null,
      payload
    )
    setShowItemForm(false)
    load()
  }

  async function saveSupplier() {
    setError(null)
    if (!supplierForm.name.trim()) {
      setError('Supplier name is required.')
      return
    }
    const payload = {
      name: supplierForm.name.trim(),
      phone: supplierForm.phone.trim() || null,
      notes: supplierForm.notes.trim() || null,
    }
    const res = editingSupplier
      ? await supabase.from('suppliers').update(payload).eq('id', editingSupplier.id)
      : await supabase.from('suppliers').insert(payload)
    if (res.error) {
      setError(res.error.message)
      return
    }
    await logAudit(
      profile,
      editingSupplier ? 'update' : 'insert',
      'suppliers',
      editingSupplier?.id ?? null,
      payload
    )
    setShowSupplierForm(false)
    setEditingSupplier(null)
    setSupplierForm({ name: '', phone: '', notes: '' })
    load()
  }

  async function addConversion() {
    setError(null)
    if (!convForm.item_id || !convForm.from_unit.trim() || !Number(convForm.multiplier)) {
      setError('Pick an item, enter a unit name and a multiplier (e.g. crate = 24).')
      return
    }
    const { error: convError } = await supabase.from('unit_conversions').upsert({
      item_id: convForm.item_id,
      from_unit: convForm.from_unit.trim().toLowerCase(),
      multiplier: Number(convForm.multiplier),
    }, { onConflict: 'item_id,from_unit' })
    if (convError) {
      setError(convError.message)
      return
    }
    await logAudit(profile, 'upsert', 'unit_conversions', null, convForm)
    setConvForm({ item_id: '', from_unit: '', multiplier: 24 })
    load()
  }

  async function removeConversion(id: string) {
    await supabase.from('unit_conversions').delete().eq('id', id)
    await logAudit(profile, 'delete', 'unit_conversions', id, null)
    load()
  }

  const canManageRoles = profile?.role === 'owner'

  return (
    <div>
      <PageHeader
        title="Items & Suppliers"
        subtitle="Manage your product list, unit conversions and supplier contacts."
        actions={
          <>
            <Button variant="secondary" onClick={() => { setEditingSupplier(null); setSupplierForm({ name: '', phone: '', notes: '' }); setShowSupplierForm(true) }}>
              Add supplier
            </Button>
            <Button onClick={openNewItem}>Add item</Button>
          </>
        }
      />
      <ErrorMsg message={error} />

      <div className="flex gap-1 mb-6 bg-slate-200/60 rounded-lg p-1 w-fit">
        {(['items', 'suppliers'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-1.5 rounded-md text-sm font-medium capitalize transition-colors ${
              tab === t ? 'bg-white shadow text-slate-900' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === 'items' && (
        <div className="space-y-6">
          <Card className="p-4">
            <Input placeholder="Search items or categories..." value={search} onChange={(e) => setSearch(e.target.value)} className="!w-full sm:!w-80" />
          </Card>
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-left">
                  <tr>
                    <th className="px-4 py-3 font-medium">Item</th>
                    <th className="px-4 py-3 font-medium">Category</th>
                    <th className="px-4 py-3 font-medium">Unit</th>
                    <th className="px-4 py-3 font-medium text-right">Selling price</th>
                    <th className="px-4 py-3 font-medium text-right">Reorder level</th>
                    <th className="px-4 py-3 font-medium">Supplier</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-4 py-3 font-medium text-slate-900">{item.name}</td>
                      <td className="px-4 py-3 text-slate-600">{item.category_name ?? '—'}</td>
                      <td className="px-4 py-3 text-slate-600">{item.unit}</td>
                      <td className="px-4 py-3 text-right text-slate-900">{Number(item.selling_price).toFixed(2)}</td>
                      <td className="px-4 py-3 text-right text-slate-600">{item.reorder_level}</td>
                      <td className="px-4 py-3 text-slate-600">{item.supplier_name ?? '—'}</td>
                      <td className="px-4 py-3 text-right">
                        <Button variant="ghost" onClick={() => openEditItem(item)}>Edit</Button>
                      </td>
                    </tr>
                  ))}
                  {filtered.length === 0 && (
                    <tr><td colSpan={7}><Empty message="No items yet. Click 'Add item' to create your first product." /></td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          <Card className="p-6">
            <h2 className="font-semibold text-slate-900 mb-1">Unit conversions</h2>
            <p className="text-sm text-slate-500 mb-4">
              Tell the app how a bigger unit converts to the base unit, e.g. 1 crate = 24 bottles. Then you can record sales or purchases in crates.
            </p>
            <div className="flex flex-col sm:flex-row gap-2 sm:items-end mb-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Item</label>
                <Select value={convForm.item_id} onChange={(e) => setConvForm({ ...convForm, item_id: e.target.value })} className="!w-48">
                  <option value="">Choose item...</option>
                  {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Larger unit</label>
                <Input placeholder="crate" value={convForm.from_unit} onChange={(e) => setConvForm({ ...convForm, from_unit: e.target.value })} className="!w-32" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Equals base units</label>
                <Input type="number" min="0" step="any" value={convForm.multiplier} onChange={(e) => setConvForm({ ...convForm, multiplier: Number(e.target.value) })} className="!w-24" />
              </div>
              <Button onClick={addConversion}>Save conversion</Button>
            </div>
            <div className="flex flex-wrap gap-2">
              {conversions.map((c) => {
                const item = items.find((i) => i.id === c.item_id)
                return (
                  <span key={c.id} className="inline-flex items-center gap-2 bg-emerald-50 text-emerald-800 text-sm rounded-full pl-3 pr-1 py-1">
                    1 {c.from_unit} = {Number(c.multiplier)} {item?.unit ?? 'base'} ({item?.name})
                    <button onClick={() => removeConversion(c.id)} className="w-5 h-5 rounded-full hover:bg-emerald-200 text-emerald-700" aria-label="Remove conversion">×</button>
                  </span>
                )
              })}
              {conversions.length === 0 && <span className="text-sm text-slate-400">No conversions yet.</span>}
            </div>
          </Card>

          {canManageRoles && <StaffManagement />}
        </div>
      )}

      {tab === 'suppliers' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500 text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Name</th>
                  <th className="px-4 py-3 font-medium">Phone</th>
                  <th className="px-4 py-3 font-medium">Notes</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {suppliers.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-3 font-medium text-slate-900">{s.name}</td>
                    <td className="px-4 py-3 text-slate-600">{s.phone ?? '—'}</td>
                    <td className="px-4 py-3 text-slate-600">{s.notes ?? '—'}</td>
                    <td className="px-4 py-3 text-right">
                      <Button variant="ghost" onClick={() => { setEditingSupplier(s); setSupplierForm({ name: s.name, phone: s.phone ?? '', notes: s.notes ?? '' }); setShowSupplierForm(true) }}>Edit</Button>
                    </td>
                  </tr>
                ))}
                {suppliers.length === 0 && (
                  <tr><td colSpan={4}><Empty message="No suppliers yet." /></td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {showItemForm && (
        <Modal title={editingItem ? 'Edit item' : 'Add item'} onClose={() => setShowItemForm(false)}>
          <div className="space-y-4">
            <Field label="Item name">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Coca-Cola 500ml" />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Category">
                <Select value={form.category_id} onChange={(e) => setForm({ ...form, category_id: e.target.value })}>
                  <option value="">None</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
              <Field label="New category (optional)">
                <Input
                  placeholder="e.g. Beverages"
                  onKeyDown={async (e) => {
                    if (e.key === 'Enter') {
                      const name = (e.target as HTMLInputElement).value.trim()
                      if (!name) return
                      const { data } = await supabase.from('categories').insert({ name }).select().maybeSingle()
                      if (data) {
                        setCategories((prev) => [...prev, data as Category])
                        setForm((f) => ({ ...f, category_id: data.id }))
                        ;(e.target as HTMLInputElement).value = ''
                      }
                    }
                  }}
                />
              </Field>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <Field label="Base unit">
                <Input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} placeholder="bottle" />
              </Field>
              <Field label="Selling price">
                <Input type="number" min="0" step="any" value={form.selling_price} onChange={(e) => setForm({ ...form, selling_price: Number(e.target.value) })} />
              </Field>
              <Field label="Reorder level">
                <Input type="number" min="0" step="any" value={form.reorder_level} onChange={(e) => setForm({ ...form, reorder_level: Number(e.target.value) })} />
              </Field>
            </div>
            <Field label="Default supplier">
              <Select value={form.supplier_id} onChange={(e) => setForm({ ...form, supplier_id: e.target.value })}>
                <option value="">None</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setShowItemForm(false)}>Cancel</Button>
              <Button onClick={saveItem}>{editingItem ? 'Save changes' : 'Add item'}</Button>
            </div>
          </div>
        </Modal>
      )}

      {showSupplierForm && (
        <Modal title={editingSupplier ? 'Edit supplier' : 'Add supplier'} onClose={() => setShowSupplierForm(false)}>
          <div className="space-y-4">
            <Field label="Supplier name">
              <Input value={supplierForm.name} onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })} placeholder="e.g. Fresh Drinks Ltd" />
            </Field>
            <Field label="Phone">
              <Input value={supplierForm.phone} onChange={(e) => setSupplierForm({ ...supplierForm, phone: e.target.value })} placeholder="Phone number" />
            </Field>
            <Field label="Notes">
              <Input value={supplierForm.notes} onChange={(e) => setSupplierForm({ ...supplierForm, notes: e.target.value })} placeholder="Delivery days, payment terms..." />
            </Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setShowSupplierForm(false)}>Cancel</Button>
              <Button onClick={saveSupplier}>{editingSupplier ? 'Save changes' : 'Add supplier'}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

function StaffManagement() {
  const [staff, setStaff] = useState<Profile[]>([])
  const { refreshProfile } = useAuth()

  useEffect(() => {
    loadStaff()
  }, [])

  async function loadStaff() {
    const { data } = await supabase.from('profiles').select('*').order('created_at')
    setStaff((data as Profile[]) ?? [])
  }

  async function setRole(id: string, role: 'owner' | 'staff') {
    await supabase.from('profiles').update({ role }).eq('id', id)
    await loadStaff()
    await refreshProfile()
  }

  return (
    <Card className="p-6">
      <h2 className="font-semibold text-slate-900 mb-1">Staff roles</h2>
      <p className="text-sm text-slate-500 mb-4">Owners can delete invoices and manage roles. Staff record daily activity.</p>
      <div className="space-y-2">
        {staff.map((s) => (
          <div key={s.id} className="flex items-center justify-between bg-slate-50 rounded-lg px-4 py-2">
            <div>
              <div className="text-sm font-medium text-slate-900">{s.full_name || s.email}</div>
              <div className="text-xs text-slate-500">{s.email}</div>
            </div>
            <div className="flex items-center gap-2">
              <Badge color={s.role === 'owner' ? 'amber' : 'slate'}>{s.role === 'owner' ? 'Owner' : 'Staff'}</Badge>
              {s.role === 'staff' && (
                <Button variant="secondary" onClick={() => setRole(s.id, 'owner')}>Make owner</Button>
              )}
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}

export function Modal({ title, children, onClose, wide }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 p-4 overflow-y-auto" onClick={onClose}>
      <div
        className={`bg-white rounded-2xl shadow-xl w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} my-8`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 sticky top-0 bg-white rounded-t-2xl">
          <h2 className="font-semibold text-slate-900">{title}</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 text-xl leading-none" aria-label="Close">×</button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  )
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-sm font-medium text-slate-700 mb-1">{label}</label>
      {children}
    </div>
  )
}
