// Shared list commands. The studio and every later transport run them through
// `execute`, so validation and what a response may contain are decided here once.
import type { Call, Core, Row } from './core.js';
import { categories, createItem, getItem, searchItems, updateItem } from './items.js';
import { check, flag, object, optional, type Schema, ServiceError, text, whole } from './schema.js';

export interface Operation {
  name: string;
  description: string;
  input: Schema;
  /** Top-level response fields. Anything else a handler returns is dropped. */
  returns: readonly string[];
  run(core: Core, call: Call, args: Row): Row;
}

const id = text('Identifier returned by an earlier call', 80, { minLength: 1 });
const words = (description: string, max: number): Schema => ({ type: 'object', description, values: text('Value', 200, { minLength: 1 }), maxProperties: max });
const category = { ...text('Kind of clothing'), enum: categories } satisfies Schema;
const paging = {
  limit: { ...whole('Results per page', 1, 100), default: 25 },
  cursor: text('next_cursor from the previous page of the same query', 200),
};
const receipt = ['id', 'revision', 'replayed'] as const;
const summary = ['id', 'revision', 'name', 'brand', 'category', 'url', 'retailer_ids', 'options', 'size_hint', 'note', 'wanted', 'owned', 'liked', 'archived', 'updated_at'];

const itemFields: Record<string, Schema> = {
  brand: optional(text('Brand')),
  category: optional(category),
  url: optional(text('Exact listing link, with its variant parameters. It is never fetched on save.', 2048)),
  retailer_ids: optional(words('Identifiers used by the store, such as sku or product_id', 10)),
  options: optional(words('Chosen options exactly as the store names them, such as Color and Size', 12)),
  size_hint: optional(text('A size someone mentioned. Not verified fit advice.', 80)),
  note: optional(text('Short note. Visible to connected agents.', 2000)),
  wanted: flag('The person wants this'),
  owned: flag('The person has this now. null means unknown.', true),
  liked: flag('The person likes this. Says nothing about fit.'),
};

export const operations: readonly Operation[] = [
  {
    name: 'search_items',
    description: 'Search the clothing list. Filters combine. Archived items are left out unless asked for.',
    input: object({
      q: text('Matches name, brand or retailer identifier'), category, url: text('Exact listing link', 2048), options: words('Match chosen options', 12),
      wanted: flag('Wanted'), owned: { ...text('Ownership'), enum: ['yes', 'no', 'unknown'] }, liked: flag('Liked'),
      archived: { ...text('Archived items: any, or only archived ones'), enum: ['any', 'only'] }, ...paging,
    }),
    returns: ['items', 'next_cursor'], run: searchItems,
  },
  {
    name: 'get_item', description: 'One item with its recent activity.',
    input: object({ id }, ['id']), returns: [...summary, 'created_at', 'activity'], run: (core, _call, args) => getItem(core, args.id as string),
  },
  {
    name: 'create_item', description: 'Add one garment choice or idea. Only a name is required. Likely duplicates are reported instead of saved.',
    input: object({ name: text('Name', 200, { minLength: 1 }), ...itemFields, allow_duplicate: flag('Save even though a similar item exists') }, ['name']),
    returns: receipt, run: createItem,
  },
  {
    name: 'update_item', description: 'Set the given fields and leave the rest alone. null clears a field that may be empty.',
    input: object({ id, name: text('Name', 200, { minLength: 1 }), ...itemFields, archived: flag('Hide from normal searches, or restore') }, ['id']),
    returns: receipt, run: updateItem,
  },
];

/** Validate, run and project one command. */
export function execute(core: Core, name: string, call: Call, raw: unknown): Row {
  const op = operations.find((o) => o.name === name);
  if (!op) throw new ServiceError(404, 'unknown_operation', 'No such operation');
  if (!core.ready) throw new ServiceError(409, 'not_started', 'The shared list has not been started');
  const result = op.run(core, call, check(raw ?? {}, op.input) as Row);
  return Object.fromEntries(op.returns.filter((k) => result[k] !== undefined).map((k) => [k, result[k]]));
}
