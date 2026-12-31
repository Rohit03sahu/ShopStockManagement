import type { Item, UnitConversion } from './types'

// Convert a quantity in a larger unit (e.g. crate) to base units (e.g. bottle)
export function toBaseUnits(
  quantity: number,
  unit: string,
  item: Item | undefined,
  conversions: UnitConversion[]
): number {
  if (unit === item?.unit) return quantity
  const conv = conversions.find(
    (c) => c.item_id === item?.id && c.from_unit === unit
  )
  return conv ? quantity * Number(conv.multiplier) : quantity
}

export function unitsForItem(
  item: Item | undefined,
  conversions: UnitConversion[]
): string[] {
  if (!item) return ['unit']
  const extra = conversions
    .filter((c) => c.item_id === item.id)
    .map((c) => c.from_unit)
  return [item.unit, ...extra]
}
