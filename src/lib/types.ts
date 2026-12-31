export type Role = 'owner' | 'staff'

export interface Profile {
  id: string
  email: string
  full_name: string | null
  role: Role
  created_at: string
}

export interface Supplier {
  id: string
  name: string
  phone: string | null
  notes: string | null
  created_at: string
}

export interface Category {
  id: string
  name: string
}

export interface UnitConversion {
  id: string
  item_id: string
  from_unit: string
  multiplier: number
}

export interface Item {
  id: string
  name: string
  category_id: string | null
  unit: string
  selling_price: number
  reorder_level: number
  supplier_id: string | null
  active: boolean
  created_at: string
  categories?: { name: string } | null
  suppliers?: { name: string } | null
}

export interface InvoiceLine {
  id?: string
  invoice_id?: string
  item_id: string | null
  item_name: string
  quantity: number
  unit: string
  rate: number
  line_total: number
}

export interface Invoice {
  id: string
  supplier_id: string | null
  supplier_name: string | null
  invoice_date: string | null
  total_amount: number
  photo_path: string | null
  ai_raw: unknown
  status: 'draft' | 'confirmed'
  invoice_fingerprint: string | null
  created_by: string | null
  created_at: string
}

export type MovementType =
  | 'opening'
  | 'sale'
  | 'purchase'
  | 'waste'
  | 'damage'
  | 'expiry'
  | 'return_in'
  | 'return_out'
  | 'count_correction'

export interface StockMovement {
  id: string
  movement_date: string
  movement_type: MovementType
  item_id: string
  quantity: number
  unit: string
  quantity_base: number
  note: string | null
  invoice_id: string | null
  recorded_by: string | null
  recorded_at: string
  items?: { name: string; unit: string } | null
  profiles?: { full_name: string | null; email: string } | null
}

export interface AuditEntry {
  id: string
  table_name: string
  record_id: string | null
  action: string
  changes: unknown
  actor: string | null
  actor_name: string | null
  at: string
}

export interface BackupRow {
  id: string
  backup_date: string
  table_name: string
  row_count: number
  created_at: string
}

export const MOVEMENT_LABELS: Record<MovementType, string> = {
  opening: 'Opening stock',
  sale: 'Sale',
  purchase: 'Purchase',
  waste: 'Waste',
  damage: 'Damage',
  expiry: 'Expiry',
  return_in: 'Return from customer',
  return_out: 'Return to supplier',
  count_correction: 'Count correction',
}
