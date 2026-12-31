# Project memory

## Product intent & audience

- Single-shop stock management app for a small retail team (owner + staff).
- Core flows: setup (items, unit conversions, suppliers, opening stock), AI-read supplier invoices, daily stock movements (sales, waste, damage, expiry, returns, closing counts), and reports (shortage list by supplier, daily summary, audit log, backups).
- Roles: first registered account becomes Owner (can promote staff, delete invoices); others join as Staff.

## Brand personality & voice

- Practical, plain-language tools for shop-floor use; copy avoids jargon (e.g. "1 crate = 24 bottles" phrasing).

## Visual design & UX direction

- Touch-friendly item-tap entry for sales; photo capture/upload as a first-class input for invoices and sales slips.
- Review-before-confirm pattern for AI-extracted data (editable, addable, removable line items with item matching).
- Warnings inline for total mismatches and duplicate invoices; movement history and audit trail surfaced to users.
- Search over current stock; shortage report grouped by supplier with suggested order quantities.

## Decisions, constraints & rationale

- Framework: Vite + React.
- Auth required (email/password); anonymous visitors locked out of all data — signed-in staff/owners only. Shared write policies accepted intentionally for a single-shop team app; function permissions tightened for security.
- AI invoice parsing (supplier, date, items, quantities, rates, total) requires a vision AI key; photos still save without it, with a setup message shown instead of parsed data.
- Automatic daily backup runs on app open, with a manual "run now" option.
- Stock recorded via unit conversions (e.g. crates ↔ bottles) with a base unit per item.
- Closing count flow records corrections for every counted difference.

## Open questions & assumptions

- Assumed single shop / shared data across staff; multi-location support not addressed.
- Vision AI key configuration status for the deployment is unconfirmed.
- Exact item-matching behavior for unrecognized AI item names may need refinement based on real invoices.