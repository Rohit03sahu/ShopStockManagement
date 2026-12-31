import { supabase } from './supabase'
import type { Profile } from './types'

export async function logAudit(
  actor: Profile | null,
  action: string,
  tableName: string,
  recordId: string | null,
  changes: unknown
) {
  const { error } = await supabase.from('audit_log').insert({
    table_name: tableName,
    record_id: recordId,
    action,
    changes,
    actor: actor?.id ?? null,
    actor_name: actor?.full_name || actor?.email || null,
  })
  if (error) console.error('Audit log failed:', error.message)
}
