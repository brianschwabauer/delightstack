import type {
	AnySearchSchema,
	IndexedDocument,
	SearchableType,
	SearchFieldOptions,
	SearchQuery as CoreSearchQuery,
	SearchQueryResults as CoreSearchQueryResults,
} from '../search/core/types.js';
import { DelightError } from '@delightstack/utilities';
import type {
	AddQuestionMarks,
	ArrayField,
	DatabaseField,
	FieldType,
	Flatten,
	FormFieldProps,
	FormStandardSchema,
	GenericFormFieldProps,
	HasPrimaryKeyField,
	IndexFieldType,
	IsDerived,
	IsForeignKey,
	IsIndexable,
	IsOptional,
	IsPrimaryKey,
	IsReadOnly,
	IsCarried,
	IsServerOnly,
	IsSearchable,
	IsSortable,
	IsUnique,
	OmitNeverProperties,
	SqliteForeignKeyAction,
	StorageType,
} from './field-types.js';
import { DatabaseGenerator, type FieldGenerator } from './generators.js';
import { whereContext } from '../search/server/engine.js';
import { MAX_TABLE_COLUMNS, planGeneratedColumns } from '../search/server/sql_where.js';
import {
	buildServerSearchTable,
	type SearchTableSource,
} from '../search/server/table_config.js';

/**
 * TODO:
 * - Add support for 'currency' fields which would have a separate function db.currency()
 *   - It would save the value in the format `<amount><currency_code>` (like '19.99USD')
 *   - This allows for easy sorting and searching by amount, while still storing the currency code
 *   - It is also easy to parse out the amount and currency code when displaying the value
 */

/* -------------------------------------------------------------------------- */
/* Runtime helpers                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Converts a field name into a human-readable Title Case label
 * ('first_name' → 'First Name'). Labels are titles, so every word is
 * capitalized — if a humanized string is ever needed for sentence-style text
 * (like a placeholder or description), only capitalize the first word.
 */
function humanizeFieldName(name: string): string {
	const last = name.split('.').pop() ?? name;
	const words = last
		.replace(/[_-]+/g, ' ')
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.trim();
	if (!words) return name;
	return words
		.split(' ')
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
		.join(' ');
}

/**
 * Reads a (possibly dot-notation) field name from form data. Flat keys win
 * ('address.city' as a literal key), then the nested path is walked — so the
 * same form schema validates both flat Form data records and nested entity
 * values.
 */
function getFormValueAtPath(data: Record<string, unknown>, name: string): unknown {
	if (name in data) return data[name];
	if (!name.includes('.')) return undefined;
	let current: unknown = data;
	for (const part of name.split('.')) {
		if (!current || typeof current !== 'object') return undefined;
		current = (current as Record<string, unknown>)[part];
	}
	return current;
}

/** Coerces a timestamp value to an epoch number (ms). Accepts numbers, ISO strings, or Date objects. */
function toEpoch(value: unknown): number {
	if (typeof value === 'number') return value;
	if (typeof value === 'string') return new Date(value).getTime();
	if (value instanceof Date) return value.getTime();
	return 0;
}

/**
 * Recursively builds the search schema for a field, pushing any searchable /
 * sortable / carried (dot-notation) paths it finds into the provided arrays.
 *
 * The three arrays are three different answers to "what happens to this
 * value": `searchable_fields` is synced *and* indexed, `carried_fields` is
 * synced *only*, and a path in neither is dropped at the projection.
 */
function recursivelyBuildSearchSchema(
	subfield: DatabaseField,
	path: string,
	searchable_fields: string[],
	sortable_fields: string[],
	carried_fields: string[],
	file_fields: Record<string, { store: string; stores?: string[]; key_prefix?: string }>,
	server_indexed_fields: string[],
	search_options: Record<string, SearchFieldOptions>,
): AnySearchSchema | SearchableType | undefined {
	// Collected here rather than in the column loop so a `file()` nested inside
	// an `object()` is recorded too, at its dot path. The column loop only sees
	// top-level fields, and a nested reference that syncs (carried handles
	// nesting) but never enqueues for deletion is an invisible storage leak.
	if (subfield.type === 'file' && path) {
		file_fields[path] = {
			store: subfield.store,
			...(subfield.stores ? { stores: subfield.stores } : {}),
			...(subfield.key_prefix ? { key_prefix: subfield.key_prefix } : {}),
		};
	}
	// The "carried, not indexed" tier, tested before anything else so it wins
	// over the per-type branches below. Recording the path
	// is all that happens: `toSparse()` copies the value into the sparse
	// document — and so into every sync payload — while returning `undefined`
	// keeps the field out of `index_schema` entirely. A carried subtree is
	// carried whole; we deliberately do not descend into it.
	if ('carried' in subfield && subfield.carried) {
		if (
			('searchable' in subfield && subfield.searchable) ||
			('sortable' in subfield && subfield.sortable)
		) {
			throw new DelightError({
				message: `Field '${path}' is both carried and searchable/sortable. A carried field reaches the client but is never indexed, so the two are mutually exclusive — drop one.`,
				status: 400,
				code: 'invalid_schema',
			});
		}
		if ('server_only' in subfield && subfield.server_only) {
			throw new DelightError({
				message: `Field '${path}' is both carried and serverOnly(). Carried means the client gets the value and the index does not; serverOnly means the reverse — a field cannot be both.`,
				status: 400,
				code: 'invalid_schema',
			});
		}
		if (path) carried_fields.push(path);
		return;
	}

	// The "indexed, not synced" tier — the mirror of carried, and checked right
	// after it. Recorded *in addition to* the normal searchable bookkeeping
	// below, never instead of it: the server indexes the field exactly as it
	// always did, and this list is what the wire and the client index subtract.
	if ('server_only' in subfield && subfield.server_only) {
		if (!('searchable' in subfield) || !subfield.searchable) {
			throw new DelightError({
				message: `Field '${path}' is serverOnly() but not searchable(). A field that is neither synced nor indexed is the default tier — add .searchable(), or drop .serverOnly().`,
				status: 400,
				code: 'invalid_schema',
			});
		}
		if ('sortable' in subfield && subfield.sortable) {
			throw new DelightError({
				message: `Field '${path}' is both sortable and serverOnly(). A server-only field never reaches the client, so the client index cannot order by it — drop one.`,
				status: 400,
				code: 'invalid_schema',
			});
		}
		if (path) server_indexed_fields.push(path);
	}

	// An object contributes only whichever leaves are themselves searchable —
	// searchability is never inherited from the enclosing object. That is sound
	// only because `ObjectFieldGenerator` exposes no `.searchable()`, so an
	// object field can never carry the flag in the first place. If that ever
	// changes, this recursion has to start propagating the parent's flag down
	// again (there was such a parameter here once; it was removed as provably
	// redundant, never decisive across the whole suite).
	if (subfield.type === 'object') {
		const child = Object.entries(subfield.properties).reduce(
			(acc, [childFieldName, childFieldDef]) => {
				const childField = childFieldDef?._ as DatabaseField;
				if (!childField) return acc;
				const childSchema = recursivelyBuildSearchSchema(
					childField,
					[path, childFieldName].filter(Boolean).join('.'),
					searchable_fields,
					sortable_fields,
					carried_fields,
					file_fields,
					server_indexed_fields,
					search_options,
				);
				if (!childSchema) return acc;
				acc[childFieldName] = childSchema;
				return acc;
			},
			{} as Record<string, AnySearchSchema | SearchableType>,
		);
		if (Object.keys(child).length === 0) return undefined;
		return child;
	}

	if (subfield.type === 'array') {
		if (!subfield.searchable || !('items' in subfield)) return;
		const itemType = subfield.items._;
		let arrayType: SearchableType | undefined;
		if (itemType.type === 'string') {
			if (
				subfield.keyword ||
				itemType.keyword ||
				(itemType.format && KEYWORD_FORMATS.has(itemType.format))
			) {
				arrayType = 'enum[]';
			} else {
				guardTextField(path, subfield.search_options);
				recordSearchOptions(path, subfield.search_options, search_options);
				arrayType = 'string[]';
			}
		} else if (itemType.type === 'number') {
			arrayType = 'number[]';
		} else if (itemType.type === 'boolean') {
			arrayType = 'boolean[]';
		} else if (itemType.type === 'enum') {
			arrayType = 'enum[]';
		}
		if (!arrayType) return;
		// The field must be listed in searchable_fields or toSparse() will
		// never copy it into the indexed document
		if (path) searchable_fields.push(path);
		return arrayType;
	}

	// Raw bytes have nothing to tokenize, so a blob never enters the index.
	// Returning here with nothing pushed to either array also keeps it out of
	// `toSparse`, and therefore out of every sync payload: a blob is the one
	// field type that reaches neither tier.
	//
	// This is deliberately NOT symmetric with `file`. A `file()` reference is a
	// tiny `{ key, size, mime }` descriptor the client needs in order to build a
	// URL, so it is carried (handled by the `carried` branch at the top of this
	// function); a `blob()` is the payload itself, and broadcasting megabytes to
	// every connected client on every change is never what anyone wants.
	if (subfield.type === 'blob') return;
	// A `file()` that opted out of `carried` lands here. Like a blob it reaches
	// neither tier: stored on the row, read with `db.get()`, never synced to a
	// client and never indexed. (A carried file exits at the `carried` branch
	// above, so this is only ever the `carried: false` case.)
	if (subfield.type === 'file') return;
	if (!subfield.searchable) return;
	if (path) searchable_fields.push(path);
	if ('sortable' in subfield && subfield.sortable) {
		sortable_fields.push(path);
	}
	if (subfield.type === 'boolean') return 'boolean';
	if (subfield.type === 'number') return 'number';
	if (subfield.type === 'geopoint') return 'geopoint';
	if (subfield.type === 'vector') return `vector[${subfield.dimensions}]`;
	if (subfield.type === 'enum') return 'enum';
	if (subfield.type === 'string') {
		// Opaque values (ids, keys, timestamps, URLs) match whole: see
		// `.keyword()`. Same `enum` index type the ids below use.
		const format = 'format' in subfield ? subfield.format : undefined;
		if (subfield.keyword || (format && KEYWORD_FORMATS.has(format))) return 'enum';
		guardTextField(path, subfield.search_options);
		recordSearchOptions(path, subfield.search_options, search_options);
		return 'string';
	}
	// Ids index as exact-match `enum`, never as tokenized text. A random id
	// tokenizes into 5–8 meaningless fragments (camelCase and digit splits),
	// each a posting row plus a dictionary row written on every create —
	// about a third of a create's billed writes — and a dictionary that grows
	// with every row forever, which typo/prefix expansion then has to scan.
	// `where: { id }` / `{ deal_id }` filters and sorting work the same.
	if (subfield.type === 'foreign_key') {
		return subfield.foreign_key.type === 'number' ? 'number' : 'enum';
	}
	if (subfield.type === 'primary_key') {
		return subfield.primary_key.type === 'number' ? 'number' : 'enum';
	}
	return;
}

/**
 * String formats whose values are opaque — matched whole, never split into
 * words. A datetime tokenizes into `2026`, `11`, `07t09`…; a URL into
 * `https`, `com` and path fragments that then match unrelated searches.
 */
const KEYWORD_FORMATS: ReadonlySet<string> = new Set([
	'datetime',
	'date',
	'time',
	'uuid',
	'url',
]);

/**
 * Field names that almost always hold an identifier, key, hash, token, URL or
 * timestamp rather than words. Full-text indexing one splits every value into
 * meaningless fragments — each a billed index row on every write, a dictionary
 * that grows with every row, and junk matches for real searches — which is the
 * mistake this catches at table definition.
 */
const IDENTIFIER_NAME =
	/(?:^|_)(?:ids?|keys?|urls?|uris?|hash(?:es)?|tokens?|uuids?|guids?|etag|sha\d*|checksum)$|_at$/;

/** Throw for a full-text field whose name says it is not text (see IDENTIFIER_NAME). */
function guardTextField(
	path: string,
	options: SearchFieldOptionsInput | undefined,
): void {
	if (!path || options?.text === true) return;
	const name = path.split('.').pop() ?? path;
	if (!IDENTIFIER_NAME.test(name)) return;
	throw new DelightError({
		message: `Field '${path}' looks like an identifier, key or timestamp, but .searchable() indexes it as full text, splitting every value into meaningless fragments (a random id becomes 5–8 index rows). Use .keyword() to filter and sort on the exact value, .carried() if it only needs to reach the client, or .searchable({ text: true }) if it really holds words people search for.`,
		status: 400,
		code: 'invalid_schema',
	});
}

/** The options `.searchable({ … })` accepts, as stored on the field. */
type SearchFieldOptionsInput = { weight?: number; max_tokens?: number; text?: true };

/** Validate and record a text field's ranking/size options under its path. */
function recordSearchOptions(
	path: string,
	options: SearchFieldOptionsInput | undefined,
	search_options: Record<string, SearchFieldOptions>,
): void {
	if (!path || !options) return;
	const recorded: SearchFieldOptions = {};
	if (options.weight !== undefined) {
		if (
			typeof options.weight !== 'number' ||
			!Number.isFinite(options.weight) ||
			options.weight <= 0
		) {
			throw new DelightError({
				message: `Field '${path}': searchable({ weight }) must be a positive number.`,
				status: 400,
				code: 'invalid_schema',
			});
		}
		recorded.weight = options.weight;
	}
	if (options.max_tokens !== undefined) {
		const max = options.max_tokens;
		if (
			typeof max !== 'number' ||
			!(max === Infinity || (Number.isInteger(max) && max > 0))
		) {
			throw new DelightError({
				message: `Field '${path}': searchable({ max_tokens }) must be a positive integer or Infinity.`,
				status: 400,
				code: 'invalid_schema',
			});
		}
		recorded.max_tokens = max;
	}
	if (Object.keys(recorded).length) search_options[path] = recorded;
}

/**
 * Recursively builds the form field props for a field, writing the props for
 * each (dot-notation) editable field path into `form_field`.
 */
function recursivelyBuildFormFieldProps(
	subfield: DatabaseField,
	path: string,
	inherited: {
		optional?: boolean;
		readonly?: boolean;
		array?: ArrayField<FieldGenerator>;
	},
	form_field: Record<string, GenericFormFieldProps>,
): void {
	if (subfield.type === 'object') {
		for (const [childFieldName, childFieldDef] of Object.entries(subfield.properties)) {
			const childField = childFieldDef?._ as DatabaseField;
			if (!childField) continue;
			recursivelyBuildFormFieldProps(
				childField,
				[path, childFieldName].filter(Boolean).join('.'),
				{
					optional: inherited.optional || !!subfield.optional,
					readonly: inherited.readonly || !!subfield.readonly,
				},
				form_field,
			);
		}
		return;
	}
	if (subfield.type === 'array') {
		if (subfield.items && subfield.items._) {
			const itemField = subfield.items._ as DatabaseField;
			recursivelyBuildFormFieldProps(
				itemField,
				path,
				{
					optional: inherited.optional,
					readonly: inherited.readonly,
					array: subfield,
				},
				form_field,
			);
		}
		return;
	}
	if (
		subfield.type !== 'string' &&
		subfield.type !== 'number' &&
		subfield.type !== 'boolean' &&
		subfield.type !== 'enum'
	) {
		return;
	}

	// For array items, the field-level flags (required/readonly/label/placeholder/
	// helper) come from the ARRAY field itself - the item field only provides the
	// value-level props (type, minlength, options, ...)
	const flag_field: DatabaseField = inherited.array ?? subfield;
	const is_multiple = !!inherited.array;
	const label: string =
		('label' in flag_field && (flag_field.label as string)) || humanizeFieldName(path);
	const has_default = 'has_default' in flag_field && !!flag_field.has_default;
	const required =
		!inherited.optional &&
		!('optional' in flag_field && flag_field.optional) &&
		!has_default;

	/** The field's .default() value, resolved from the field's validator */
	function schemaDefault(): unknown {
		if (!has_default || !('schema' in subfield) || !subfield.schema) {
			return undefined;
		}
		const result = subfield.schema.safeParse(undefined);
		return result.success ? result.data : undefined;
	}
	const readonly = inherited.readonly || flag_field.readonly;

	function parseSingleValue(value: unknown): unknown {
		if ('schema' in subfield && subfield.schema) {
			try {
				return subfield.schema.parse(value);
			} catch (error) {
				throw DelightError.badRequest(DelightError.from(error).message);
			}
		}
		return value;
	}

	const field_props: GenericFormFieldProps = {
		name: path,
		type: 'text',
		readonly,
		required,
		label,
		placeholder:
			'placeholder' in flag_field ? (flag_field.placeholder as string) : undefined,
		description:
			'description' in flag_field ? (flag_field.description as string) : undefined,
		parse: (value) => {
			// Treat empty input ('', null, undefined, empty array) as "not provided"
			const is_empty =
				value === undefined ||
				value === null ||
				value === '' ||
				(is_multiple && Array.isArray(value) && value.length === 0);
			if (is_empty) {
				if (required) throw DelightError.badRequest(`${label} is required`);
				// Defaulted fields resolve empty input to their default, so the
				// saved draft matches what the table would store anyway
				const default_value = schemaDefault();
				if (default_value !== undefined) return default_value;
				return undefined;
			}
			if (is_multiple) {
				const array_field = inherited.array!;
				const values = Array.isArray(value) ? value : [value];
				if (typeof array_field.min === 'number' && values.length < array_field.min) {
					throw DelightError.badRequest(
						`${label} must have at least ${array_field.min} item${array_field.min === 1 ? '' : 's'}`,
					);
				}
				if (typeof array_field.max === 'number' && values.length > array_field.max) {
					throw DelightError.badRequest(
						`${label} must have at most ${array_field.max} item${array_field.max === 1 ? '' : 's'}`,
					);
				}
				return values.map(parseSingleValue);
			}
			return parseSingleValue(value);
		},
	};
	if (is_multiple) field_props.multiple = true;
	if (subfield.type === 'string') {
		if ('minlength' in subfield && typeof subfield.minlength === 'number') {
			field_props.minlength = subfield.minlength;
		}
		if ('maxlength' in subfield && typeof subfield.maxlength === 'number') {
			field_props.maxlength = subfield.maxlength;
		}
		if ('pattern' in subfield && typeof subfield.pattern === 'string') {
			field_props.pattern = subfield.pattern;
		}
		if ('textarea' in subfield && subfield.textarea) {
			field_props.type = 'textarea';
		} else if ('format' in subfield && typeof subfield.format === 'string') {
			if (subfield.format === 'email') {
				field_props.type = 'email';
			} else if (subfield.format === 'url') {
				field_props.type = 'url';
			} else if (subfield.format === 'date') {
				field_props.type = 'date';
			} else if (subfield.format === 'datetime') {
				field_props.type = 'datetime-local';
			} else if (subfield.format === 'color') {
				field_props.type = 'color';
			} else if (subfield.format === 'password') {
				field_props.type = 'password';
			} else if (subfield.format === 'phone') {
				field_props.type = 'tel';
			} else if (subfield.format === 'time') {
				field_props.type = 'time';
			}
		}
	}
	if (subfield.type === 'number') {
		field_props.type = 'number';
		if ('min' in subfield && typeof subfield.min === 'number') {
			field_props.min = subfield.min;
		}
		if ('max' in subfield && typeof subfield.max === 'number') {
			field_props.max = subfield.max;
		}
		if ('step' in subfield && typeof subfield.step === 'number') {
			field_props.step = subfield.step;
		}
	}
	if (subfield.type === 'boolean') {
		field_props.type = 'boolean';
		if (has_default) {
			const default_value = schemaDefault();
			if (typeof default_value === 'boolean') {
				field_props.default_checked = default_value;
			}
		} else if (!required) {
			// Optional with no default: tri-state — null/undefined mean
			// "unanswered" and display as indeterminate
			field_props.tristate = true;
		}
	}
	if (subfield.type === 'enum') {
		field_props.options = subfield.options.map((option) => ({
			value: option,
			label: subfield.option_labels?.[option] ?? humanizeFieldName(option),
		}));
	}
	form_field[path] = field_props;
}

/**
 * Recursively parses & validates a single field's value, pushing any
 * validation problems into `issues` (and returning the parsed value).
 */
function recursivelyParseField(
	field: DatabaseField,
	value: unknown,
	path: string[],
	issues: Array<{ path: string[]; message: string }>,
): unknown {
	// Lazy: only issue messages need the label, so don't compute it per field per row
	function label(): string {
		if ('label' in field && field.label) return field.label as string;
		if ('placeholder' in field && field.placeholder) return field.placeholder as string;
		return path.join('.');
	}
	if (value === undefined || value === null) {
		// Apply .default() declared on the field — the validator fills it in for
		// `undefined` input (an explicit null is an intentional clear and does
		// NOT receive the default)
		if (value === undefined && 'schema' in field && field.schema) {
			try {
				const result = field.schema.safeParse(undefined);
				if (result?.success && result.data !== undefined) return result.data;
			} catch {
				// fall through to the required-field check
			}
		}
		if (!('optional' in field && field.optional)) {
			issues.push({
				message: `Field '${label()}' is required but was not provided.`,
				path,
			});
		}
		return;
	}

	// Recursively parse/validate object fields
	if (field.type === 'object') {
		if (typeof value !== 'object' || value === null || Array.isArray(value)) {
			issues.push({
				message: `Field '${label()}' must be an object.`,
				path,
			});
			return;
		}
		const parsedObject: Record<string, unknown> = {};
		for (const [childFieldName, childFieldDef] of Object.entries(field.properties)) {
			const childField = childFieldDef?._ as DatabaseField;
			if (!childField) continue;
			const childValue = (value as Record<string, unknown>)[childFieldName];
			parsedObject[childFieldName] = recursivelyParseField(
				childField,
				childValue,
				[...path, childFieldName],
				issues,
			);
		}
		return parsedObject;
	}

	// Recursively parse/validate array fields
	if (field.type === 'array') {
		if (!Array.isArray(value)) {
			issues.push({
				message: `Field '${label()}' must be an array.`,
				path,
			});
			return;
		}
		if (!field.items || !field.items._) return value;
		const itemField = field.items._ as DatabaseField;
		// Length constraints belong to the ARRAY field itself — the item
		// field's min/max constrain each item's value and are enforced by
		// recursivelyParseField below
		if ('min' in field && typeof field.min === 'number' && value.length < field.min) {
			issues.push({
				message:
					'max' in field && typeof field.max === 'number'
						? `Field '${label()}' must have between ${field.min} and ${field.max} items.`
						: `Field '${label()}' must have at least ${field.min} items.`,
				path,
			});
		}
		if ('max' in field && typeof field.max === 'number' && value.length > field.max) {
			issues.push({
				message:
					'min' in field && typeof field.min === 'number'
						? `Field '${label()}' must have between ${field.min} and ${field.max} items.`
						: `Field '${label()}' must have at most ${field.max} items.`,
				path,
			});
		}
		return value.map((itemValue, index) =>
			recursivelyParseField(itemField, itemValue, [...path, `[${index}]`], issues),
		);
	}

	// Geopoint, boolean, enum, and vector fields fall through to the shared
	// FieldValidator below — its coercion stage covers the liberal inputs the
	// old inline branches accepted (boolean form tokens, numeric-string
	// coordinates and vector items, typed arrays, {latitude, longitude})

	// Foreign key fields are either strings or numbers and have no validator
	if (field.type === 'foreign_key') {
		if (field.foreign_key.type === 'number') {
			const parsedNumber = Number(value);
			if (isNaN(parsedNumber)) {
				issues.push({
					message: `Field '${label()}' must be a number.`,
					path,
				});
				return;
			}
			return parsedNumber;
		} else {
			return String(value);
		}
	}

	// Primary fields are either strings or numbers and have no validator
	if (field.type === 'primary_key') {
		if (field.primary_key.type === 'number') {
			const parsedNumber = Number(value);
			if (isNaN(parsedNumber)) {
				issues.push({
					message: `Field '${label()}' must be a number.`,
					path,
				});
				return;
			}
			return parsedNumber;
		} else {
			return String(value);
		}
	}

	// Use the field validator if provided (this should be provided in most cases)
	if ('schema' in field && field.schema) {
		try {
			return field.schema.parse(value);
		} catch (err) {
			issues.push({
				message: `Field '${label()}' is invalid: ${DelightError.from(err).message}`,
				path,
			});
			return;
		}
	}

	return value;
}

/* -------------------------------------------------------------------------- */
/* The Database namespace                                                     */
/* -------------------------------------------------------------------------- */

export namespace Database {
	/** Infer the shape of an entity stored in the database (created via the `table` function) */
	export type Entity<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
	> = Flatten<
		AddQuestionMarks<
			OmitNeverProperties<
				{
					// Mark readonly fields as readonly in the resulting type (exclude derived fields)
					readonly [Key in keyof Table['_'] as IsDerived<Table['_'][Key]> extends true
						? never
						: IsReadOnly<Table['_'][Key]> extends true
							? Key
							: never]: FieldType<Table['_'][Key]> extends infer FieldTypeValue
						? IsOptional<Table['_'][Key]> extends true
							? FieldTypeValue | undefined | null
							: FieldTypeValue
						: never;
				} & {
					// Keep non-readonly fields as normal (exclude derived fields)
					[Key in keyof Table['_'] as IsDerived<Table['_'][Key]> extends true
						? never
						: IsReadOnly<Table['_'][Key]> extends true
							? never
							: Key]: FieldType<Table['_'][Key]> extends infer FieldTypeValue
						? IsOptional<Table['_'][Key]> extends true
							? FieldTypeValue | undefined | null
							: FieldTypeValue
						: never;
				}
			>
		> &
			// Auto-add 'id' primary key if no primary key is defined in the table schema
			(true extends HasPrimaryKeyField<Table['_']> ? {} : { readonly id: string }) & {
				// Auto-managed timestamp fields (set by the server on create/update)
				readonly created_at: number;
				readonly updated_at: number;
			}
	>;

	/**
	 * One row of the table exactly as SQLite returns it from a raw `SELECT *` —
	 * the type to give `db.exec<Row>()`.
	 *
	 * This is the storage shape, not the entity shape ({@link Entity}):
	 * booleans are `0 | 1`, objects and arrays are JSON text, optional columns
	 * are `| null` (never `undefined`), and `created_at` / `updated_at` are
	 * epoch milliseconds. `json` is the overflow column (FK-derived search
	 * values and keys from older schemas); app code should not need it.
	 *
	 * Pick only what you select: `Pick<Database.Row<typeof table>, 'id' | 'name'>`.
	 *
	 * @example
	 * type DocumentRow = Database.Row<typeof documentTable>;
	 * const rows = db.exec<Pick<DocumentRow, 'id' | 'status'>>(
	 * 	`SELECT id, status FROM document WHERE deal_id = ?`, deal_id,
	 * );
	 */
	export type Row<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
	> = Flatten<
		{
			[Key in keyof Table['_'] as IsDerived<Table['_'][Key]> extends true
				? never
				: Key]: IsOptional<Table['_'][Key]> extends true
				? StorageType<Table['_'][Key]> | null
				: StorageType<Table['_'][Key]>;
		} & (true extends HasPrimaryKeyField<Table['_']> ? {} : { id: string }) & {
				created_at: number;
				updated_at: number;
				json: string | null;
			}
	>;

	/** Infers the type of the schema the search engine indexes this table with */
	export type SearchSchema<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
	> = Flatten<
		OmitNeverProperties<{
			[Key in keyof Table['_']]: IndexFieldType<Table['_'][Key]>;
		}> & {
			/** Timestamps are stored as epoch numbers in the search index */
			created_at: 'number';
			updated_at: 'number';
		}
	>;

	/** Infers the shape of the documents returned by the search library */
	export type SearchEntity<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
		IndexSchemaConfig extends AnySearchSchema = SearchSchema<Table>,
		PrimaryKeyColumn extends keyof Table['_'] = {
			[Key in keyof Table['_']]: IsPrimaryKey<Table['_'][Key]> extends true ? Key : never;
		}[keyof Table['_']],
	> = (string extends keyof Table['_']
		? // Typed only as `Table` (what `defineImageTable()` returns): the fields
			// aren't known, so any key may be there and none has a known type
			{ id?: string | number; [field: string]: unknown }
		: Partial<IndexedDocument<IndexSchemaConfig>>) &
		// For a table typed only as `Table` the key is any `string`, and mapping
		// that would say every field is a string, which no real table satisfies
		(string extends PrimaryKeyColumn ? {} : { [Key in PrimaryKeyColumn]: string }) &
		(true extends HasPrimaryKeyField<Table['_']> ? {} : { id: string }) & {
			created_at: number;
			updated_at: number;
		} & CarriedEntity<Table> &
		ServerOnlyEntity<Table>;

	/** The field names of a table, or `never` for one typed only as `Table`. */
	type KnownKeys<Fields> = string extends keyof Fields ? never : keyof Fields;

	/**
	 * The server-only half of a {@link SearchEntity} — the fields that are
	 * indexed on the server and never put on the wire, typed as `never` so
	 * reading one from a synced document is a compile error rather than `any`.
	 *
	 * They stay in {@link SearchSchema}, which describes what the *server*
	 * indexes. This describes what comes back over the wire.
	 *
	 * Typed as absent rather than removed with `Omit`, because
	 * {@link IndexedDocument} carries an open index signature — it deliberately
	 * admits dot-notation child paths — so subtracting a key does nothing while
	 * intersecting one still narrows it.
	 *
	 * Only top-level fields are covered, matching {@link CarriedEntity}'s limit:
	 * a server-only field nested inside an object is stripped at runtime (it is
	 * in `config.server_indexed_fields`) but is not expressible here.
	 */
	export type ServerOnlyEntity<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
	> = {
		[Key in KnownKeys<Table['_']> as IsServerOnly<Table['_'][Key]> extends true
			? Key
			: never]?: never;
	};

	/**
	 * The carried half of a {@link SearchEntity} — the fields that ride along in
	 * the sparse/sync document without being indexed.
	 *
	 * Optional, because a carried field is copied only when the row actually has
	 * a value: `toSparse` never materializes a key for `null`/`undefined`.
	 *
	 * Only top-level carried fields are typed. A field carried from *inside* an
	 * object is projected at runtime (it is in `config.carried_fields`) but is
	 * not expressible here, because the nested shape would have to be rebuilt
	 * around a single leaf.
	 */
	export type CarriedEntity<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
	> = {
		[Key in KnownKeys<Table['_']> as IsCarried<Table['_'][Key]> extends true
			? Key
			: never]?: FieldType<Table['_'][Key]>;
	};

	/**
	 * A name of a field that is carried but not indexed — present in the sparse
	 * document and every sync payload, absent from the search index.
	 *
	 * Deliberately disjoint from {@link SearchableField} and
	 * {@link SortableField}: a name in this union is exactly a name that cannot
	 * be filtered, ordered or searched on.
	 */
	export type CarriedField<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
	> = Table extends object
		? {
				[Key in keyof Table['_'] & string]: IsCarried<Table['_'][Key]> extends true
					? Key
					: Table['_'][Key] extends {
								readonly _: {
									type: 'object';
									properties: infer Properties extends Record<string, FieldGenerator>;
								};
						  }
						? CarriedField<{ readonly _: Properties }> extends never
							? never
							: `${Key}.${CarriedField<{ readonly _: Properties }>}`
						: never;
			}[keyof Table['_'] & string]
		: never;

	/**
	 * A name of a field that is searchable in the database table.
	 * This includes all fields marked as 'searchable', as well as nested fields within objects.
	 * For nested fields, the path is represented using dot notation (e.g., 'address.city').
	 */
	export type SearchableField<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
		ForceSearchable extends boolean = false,
	> = Table extends object
		? {
				[Key in keyof Table['_'] & string]: Table['_'][Key] extends {
					readonly _: {
						type: 'object';
						properties: infer Properties extends Record<string, FieldGenerator>;
					};
				}
					? SearchableField<
							{ readonly _: Properties },
							IsSearchable<Table['_'][Key]> extends true ? true : ForceSearchable
						> extends never
						? never
						: `${Key}.${SearchableField<{ readonly _: Properties }, IsSearchable<Table['_'][Key]> extends true ? true : ForceSearchable>}`
					: // A carried field is excluded even under `ForceSearchable`: being
						// inside a searchable object does not index it, so it must not be
						// offerable as a `where` / `fields` name either.
						IsCarried<Table['_'][Key]> extends true
						? never
						: ForceSearchable extends true
							? Key
							: IsSearchable<Table['_'][Key]> extends true
								? Key
								: never;
			}[keyof Table['_'] & string]
		: never;

	/**
	 * A name of a field that is sortable in the database table.
	 * This includes all fields marked as 'sortable'
	 * For nested fields, the path is represented using dot notation (e.g., 'address.city').
	 */
	export type SortableField<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
	> = Table extends object
		? {
				[Key in keyof Table['_'] & string]: Table['_'][Key] extends {
					readonly _: {
						type: 'object';
						properties: infer Properties extends Record<string, FieldGenerator>;
					};
				}
					? SortableField<{ readonly _: Properties }> extends never
						? never
						: `${Key}.${SortableField<{ readonly _: Properties }>}`
					: IsSortable<Table['_'][Key]> extends true
						? Key
						: never;
			}[keyof Table['_'] & string]
		: never;

	/**
	 * The type used to define the search query parameters for a database table
	 * This is the direct input of the `list`/`search` methods.
	 */
	export type SearchQuery<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
		IndexSchemaConfig extends AnySearchSchema = SearchSchema<Table>,
	> = CoreSearchQuery<IndexSchemaConfig> & {
		/**
		 * Where this query is answered (client routing only; the server ignores
		 * it). `'auto'` (default) routes by coverage, `'server'` forces the
		 * server, `'client'` forces the local index even mid-backfill. Overrides
		 * the entity's `search_mode`. `'client'` cannot be combined with
		 * `vector` — vector search is server-only.
		 */
		source?: 'auto' | 'client' | 'server';
	};

	/**
	 * The type returned by the search query for a database table
	 * If the 'sparse' option in the query is false, the full Entity type is returned.
	 * If the 'sparse' option in the query is true, only the SearchEntity type is returned.
	 */
	export type SearchQueryResults<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
		Query extends SearchQuery<Table> = {},
		Data extends Query['sparse'] extends false ? Entity<Table> : SearchEntity<Table> =
			Query['sparse'] extends false ? Entity<Table> : SearchEntity<Table>,
	> = Pick<CoreSearchQueryResults<Data>, 'count' | 'elapsed' | 'facets' | 'hits'> & {
		/**
		 * A cursor that can be used to fetch the next set of results.
		 * If this is null/undefined, there are no more results to fetch.
		 */
		cursor: string | null;
	};

	/**
	 * Infers the SQL shape of a database table (created via the `table` function).
	 * This differs from the Entity type since object and array fields are stored in the 'json' column as strings.
	 */
	export type SqlEntity<
		Table extends {
			readonly _: Record<string, FieldGenerator>;
		},
	> = Flatten<
		OmitNeverProperties<{
			[Key in keyof Table['_'] | 'json' | 'created_at' | 'updated_at']: Key extends 'json'
				? string
				: Key extends 'created_at' | 'updated_at'
					? number
					: IsDerived<Table['_'][Key]> extends true
						? never
						: FieldType<Table['_'][Key]> extends infer FieldTypeValue
							? FieldTypeValue extends string | boolean | number
								? FieldTypeValue
								: never
							: never;
		}>
	>;

	/**
	 * The SQLite table definition for a database table (created via the `table`
	 * function): each column name mapped to its SQL column definition string.
	 * This is used to create or update the actual table columns in SQLite.
	 * @example { id: 'TEXT PRIMARY KEY', name: 'TEXT NOT NULL', age: 'INTEGER' }
	 */
	export type SqlTableConfig<
		_Table extends {
			readonly _: Record<string, FieldGenerator>;
		} = { readonly _: Record<string, FieldGenerator> },
	> = Record<string, string>;

	/** The type used to define the indexes for a database table (created via the `table` function) */
	export type SqlIndexes = Array<{
		/** The name of the index that will be created. @example 'idx_person_name' */
		name: string;
		/** The name of the table in sqlite that will be indexed */
		table: string;
		/**
		 * The list of columns (ordered) that the rows should be indexed by.
		 * This will always have at least one column (the main indexed column defined by .indexable()),
		 * but may have additional columns for covering indexes (by adding additional_columns in the indexable() options).
		 */
		columns: {
			/** The name of the column to be indexed */
			column: string;
			/** The direction of the items will be indexed. @default 'ASC' */
			direction: 'ASC' | 'DESC';
		}[];
		/** Whether the index should be unique (no duplicates) */
		unique: boolean;
		/**
		 * A partial index's condition, as raw SQL (`WHERE` is added for you).
		 * Only rows matching it are indexed. Declared through the table's
		 * `indexes` option; field-level `.indexable()` indexes never have one.
		 */
		where?: string;
	}>;

	/**
	 * One index declared in a table's `indexes` option — the way to index
	 * several columns at once, an enum column, or only some rows (partial).
	 *
	 * @example
	 * Database.table('audit_event', (s) => ({ ... }), {
	 * 	indexes: [
	 * 		// The chain-head lookup: WHERE document_id = ? ORDER BY created_at DESC, id DESC
	 * 		{ columns: ['document_id', { column: 'created_at', direction: 'DESC' }, { column: 'id', direction: 'DESC' }] },
	 * 		// Only undispatched rows, the only ones the drain ever looks at
	 * 		{ columns: ['next_attempt_at'], where: 'dispatched_at IS NULL' },
	 * 	],
	 * });
	 */
	export interface TableIndex<Column extends string = string> {
		/** Defaults to `idx_<table>_<column>_<column>…` */
		name?: string;
		/** The indexed columns, in order. A bare name sorts ascending. */
		columns: (Column | { column: Column; direction?: 'ASC' | 'DESC' })[];
		/** Refuse duplicate values across the indexed columns. @default false */
		unique?: boolean;
		/**
		 * Raw SQL condition for a partial index, without the `WHERE` keyword.
		 * It must only reference this table's columns.
		 */
		where?: string;
	}

	/** The name of the primary-key field declared in a table config (never when auto-injected) */
	type PrimaryKeyColumnName<TableConfig extends Record<string, FieldGenerator>> = {
		[Key in keyof TableConfig & string]: IsPrimaryKey<TableConfig[Key]> extends true
			? Key
			: never;
	}[keyof TableConfig & string];

	/** The names of the fields declared indexable in a table config */
	type IndexableColumnName<TableConfig extends Record<string, FieldGenerator>> = {
		[Key in keyof TableConfig & string]: IsIndexable<TableConfig[Key]> extends true
			? Key
			: never;
	}[keyof TableConfig & string];

	/** The names of the fields declared unique in a table config */
	type UniqueColumnName<TableConfig extends Record<string, FieldGenerator>> = {
		[Key in keyof TableConfig & string]: IsUnique<TableConfig[Key]> extends true
			? Key
			: never;
	}[keyof TableConfig & string];

	/** The foreign-key config record computed from a table config */
	type ForeignKeysConfig<TableConfig extends Record<string, FieldGenerator>> = Flatten<
		OmitNeverProperties<{
			[Key in keyof TableConfig & string]: IsForeignKey<TableConfig[Key]> extends true
				? {
						type: 'string' | 'number';
						table: string;
						column: string;
						on_update?: SqliteForeignKeyAction | undefined;
						on_delete?: SqliteForeignKeyAction | undefined;
					}
				: never;
		}>
	>;

	/** The concrete instance type returned by `table()` for a specific table config */
	export interface TableInstance<
		TableName extends string,
		TableConfig extends Record<string, FieldGenerator>,
	> {
		/** @private A reference to the table's shape (used only for typescript types) */
		readonly _: TableConfig;

		/** The name of the table. Can only contain alphanumeric characters and underscores. */
		name: TableName;

		/**
		 * Parses & validates the given data against the table's shape
		 * @throws an error if the data is invalid
		 */
		parse(data: unknown): Entity<{ readonly _: TableConfig }>;

		/** Converts the given entity data to a sparse search entity used by the search index */
		toSparse(
			data: Entity<{ readonly _: TableConfig }>,
		): SearchEntity<{ readonly _: TableConfig }>;

		/** The form properties for the table used when editing a table record in an html form */
		form: {
			/** The form properties for each field that can be spread onto an html element for that field */
			field: FormFieldProps<TableConfig>;
			/**
			 * A Standard Schema (v1) validator over the table's form fields.
			 * Pass it to a Form component's `schema` prop to validate the whole form at once.
			 * The validated data is keyed by the same (dot-notation) names used in form.field.
			 */
			schema: FormStandardSchema;
		};

		/** The table's config used to setup sqlite and the search index */
		config: {
			/** The primary key for the table */
			primary_key: PrimaryKeyColumnName<TableConfig>;
			/** The type of the primary key ('string' for TEXT, 'number' for INTEGER) */
			primary_key_type: 'string' | 'number';
			/** The list of fields that will have indexes created in sqlite */
			indexable_fields: IndexableColumnName<TableConfig>[];
			/** The list of fields that must be unique */
			unique_fields: UniqueColumnName<TableConfig>[];
			/** The list of fields that cannot be changed after creation (enforced on update) */
			readonly_fields: string[];
			/** The list of fields that can be searched */
			searchable_fields: SearchableField<{ readonly _: TableConfig }>[];
			/** The list of fields that can be used for sorting results */
			sortable_fields: SortableField<{ readonly _: TableConfig }>[];
			/**
			 * The list of fields carried into the sparse/sync document without
			 * being indexed. Disjoint from `searchable_fields` — a name here can
			 * never be filtered, ordered or searched on.
			 */
			carried_fields: CarriedField<{ readonly _: TableConfig }>[];
			/**
			 * Searchable paths declared `.serverOnly()`: indexed in the
			 * Durable Object, never put on the wire. A subset of
			 * `searchable_fields` — the server treats them like any other
			 * searchable field, and this list is what the sync payload and the
			 * client's index subtract.
			 */
			server_indexed_fields: string[];
			/** A record of fields that are foreign keys and reference a different table */
			foreign_keys: ForeignKeysConfig<TableConfig>;
			/**
			 * The search schema for the table — every indexed field path mapped to
			 * its declared search type. If no searchable fields are defined, this
			 * will be an empty object.
			 */
			index_schema: AnySearchSchema;
			/**
			 * The SQLite table schema definition for the generated table.
			 * Fields of type 'object' or 'array' are omitted since they are stored in the 'json' column.
			 * @example { id: 'TEXT PRIMARY KEY', name: 'TEXT', age: 'INTEGER' }
			 */
			table_definition: Record<string, string>;
			/** The list of indexes to create for the table */
			indexes: SqlIndexes;
			/** A record of derived fields and their FK dependencies (for FK-aware reindexing) */
			derived_fields: Record<string, { foreign_keys?: string[] }>;
			/** The names of `blob()` fields (real `BLOB` columns, never indexed) */
			blob_fields: string[];
			/** Top-level fields stored as JSON text in their own column */
			json_fields: string[];
			/** `file()` fields mapped to the store binding their objects live in */
			file_fields: Record<
				string,
				{ store: string; stores?: string[]; key_prefix?: string }
			>;
			/** The table's change-log settings (see `TableOptions.history`) */
			history: TableHistoryConfig;
			/** Whether raw SQL writes are caught up (see `TableOptions.capture_raw_writes`) */
			capture_raw_writes: boolean;
			/** Per-field `.searchable({ weight, max_tokens })` options, by dot path */
			search_options: Record<string, SearchFieldOptions>;
		};
	}

	/** The resolved per-table change-log settings */
	export interface TableHistoryConfig {
		/** Whether every create/update/delete is appended to `_change_log` */
		enabled: boolean;
		/**
		 * How long change-log rows are kept, in days. `0` keeps them forever.
		 * Swept by the Durable Object's retention alarm.
		 */
		retention_days: number;
	}

	/** The third argument of {@link table} */
	export interface TableOptions<Column extends string = string> {
		/**
		 * Record every `create`/`update`/`delete` of this table in the shared
		 * `_change_log` table, readable through `db.history()` /
		 * `db.changesSince()` and reversible through `db.revert()`.
		 *
		 * Off by default: history roughly doubles the write cost of an update
		 * and stores a copy of every changed field, so it is opt-in per table.
		 */
		history?: boolean;
		/**
		 * How long this table's change-log rows are kept, in days.
		 * Defaults to 365; `0` keeps them forever. Ignored unless `history`.
		 */
		history_retention_days?: number;
		/**
		 * Indexes beyond the single-column ones `.indexable()` declares: several
		 * columns, enum columns, sort direction, partial (`where`) and unique.
		 * They are created and kept in step with this list on every wake, like
		 * field-level indexes, and appear in `Database.schemaSql()`.
		 */
		indexes?: TableIndex<Column>[];
		/**
		 * Catch up raw SQL writes to this table (`exec()`, `ctx.storage.sql`,
		 * foreign-key cascades): re-index, re-stamp `updated_at` for sync,
		 * record history, broadcast. On by default.
		 *
		 * Set `false` for an internal ledger (a job outbox, a dedup table) that
		 * only raw SQL writes and nothing searches, syncs or subscribes to.
		 * Each raw write then costs exactly its own rows, with no trigger, no
		 * catch-up and no broadcast, as in v2. Writes through the library are
		 * unaffected.
		 */
		capture_raw_writes?: boolean;
	}

	/** The default change-log retention, in days, for a table that opts into history */
	export const DEFAULT_HISTORY_RETENTION_DAYS = 365;

	/**
	 * A database table produced by `table()`.
	 *
	 * This is the widened shape every concrete table satisfies — use it as the
	 * generic constraint wherever a table of any shape is accepted. Concrete
	 * tables keep their narrow per-field types (via `TableInstance`), and
	 * TypeScript preserves those through generic inference against this
	 * constraint because every member here is a supertype of the instance's.
	 */
	export interface Table {
		readonly _: Record<string, FieldGenerator>;
		name: string;
		parse(data: unknown): Record<string, unknown>;
		toSparse(data: Record<string, unknown>): Record<string, unknown>;
		form: {
			field: Record<string, GenericFormFieldProps>;
			schema: FormStandardSchema;
		};
		config: {
			primary_key: string;
			primary_key_type: 'string' | 'number';
			indexable_fields: string[];
			unique_fields: string[];
			readonly_fields: string[];
			searchable_fields: string[];
			sortable_fields: string[];
			carried_fields: string[];
			server_indexed_fields: string[];
			foreign_keys: Record<
				string,
				{
					type: 'string' | 'number';
					table: string;
					column: string;
					on_update?: SqliteForeignKeyAction | undefined;
					on_delete?: SqliteForeignKeyAction | undefined;
				}
			>;
			index_schema: AnySearchSchema;
			table_definition: Record<string, string>;
			indexes: SqlIndexes;
			derived_fields: Record<string, { foreign_keys?: string[] }>;
			blob_fields: string[];
			/** Top-level fields stored as JSON text in their own column */
			json_fields: string[];
			file_fields: Record<
				string,
				{ store: string; stores?: string[]; key_prefix?: string }
			>;
			history: TableHistoryConfig;
			capture_raw_writes: boolean;
			search_options: Record<string, SearchFieldOptions>;
		};
	}

	/** @deprecated Use `Database.Table` — the two types are now identical. */
	export type AnyTable = Table;

	/**
	 * Field names that can never be table columns: `created_at`/`updated_at`
	 * are auto-managed, `and`/`or`/`not` are `where`-grammar composites (a
	 * field with one of those names would be unfilterable), and `$derived` is
	 * the reserved search sub-object of the `json` column.
	 */
	type ReservedFieldName =
		| 'created_at'
		| 'updated_at'
		| 'and'
		| 'or'
		| 'not'
		| '$derived';
	const RESERVED_FIELD_NAMES: readonly ReservedFieldName[] = [
		'created_at',
		'updated_at',
		'and',
		'or',
		'not',
		'$derived',
	];

	/** Defines a database table schema using the provided callback function */
	export function table<
		TableName extends string,
		TableConfig extends Record<string, FieldGenerator> & {
			[K in ReservedFieldName]?: never;
		},
	>(
		rawTableName: TableName,
		callback: (tableSchema: DatabaseGenerator) => TableConfig,
		options?: TableOptions<
			(keyof TableConfig & string) | 'id' | 'created_at' | 'updated_at'
		>,
	): TableInstance<TableName, TableConfig> {
		if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTableName)) {
			throw new DelightError({
				message:
					'Table name must only contain alphanumeric characters and underscores, and cannot start with a number',
				status: 400,
			});
		}
		const tableName: TableName = rawTableName;

		type Instance = TableInstance<TableName, TableConfig>;
		type InstanceEntity = Entity<{ readonly _: TableConfig }>;
		type InstanceSearchEntity = SearchEntity<{ readonly _: TableConfig }>;

		let primary_key: string | undefined;
		let primary_key_type: 'string' | 'number' = 'string';
		const indexable_fields: string[] = [];
		const unique_fields: string[] = [];
		const readonly_fields: string[] = [];
		const searchable_fields: string[] = [];
		const sortable_fields: string[] = [];
		const carried_fields: string[] = [];
		/** Searchable paths declared `.serverOnly()` — indexed, never synced. */
		const server_indexed_fields: string[] = [];
		const foreign_keys: Record<string, unknown> = {};
		const derived_fields: Record<string, { foreign_keys?: string[] }> = {};
		const blob_fields: string[] = [];
		/** Top-level fields stored as JSON text in their own column. */
		const json_fields: string[] = [];
		const file_fields: Record<
			string,
			{ store: string; stores?: string[]; key_prefix?: string }
		> = {};
		const search_options: Record<string, SearchFieldOptions> = {};
		const history_enabled = options?.history === true;
		const raw_retention = options?.history_retention_days;
		if (
			raw_retention !== undefined &&
			(typeof raw_retention !== 'number' ||
				!Number.isFinite(raw_retention) ||
				raw_retention < 0)
		) {
			throw new DelightError({
				message: `'history_retention_days' must be a non-negative number (0 keeps history forever).`,
				status: 400,
			});
		}
		const history: TableHistoryConfig = {
			enabled: history_enabled,
			retention_days: Math.trunc(raw_retention ?? DEFAULT_HISTORY_RETENTION_DAYS),
		};
		const indexes: SqlIndexes = [];
		const form_field: Record<string, GenericFormFieldProps> = {};
		const table_definition: Record<string, string> = {};
		const index_schema: AnySearchSchema = {};

		const generator = new DatabaseGenerator();
		const table_config = callback(generator);

		if (
			typeof table_config !== 'object' ||
			!table_config ||
			!Object.keys(table_config).length ||
			Array.isArray(table_config)
		) {
			throw new Error('Table schema callback must return a non-empty object');
		}

		// Validate reserved field names (also a compile-time error via the
		// `[K in ReservedFieldName]?: never` constraint on TableConfig)
		for (const reserved of RESERVED_FIELD_NAMES) {
			if (!(reserved in table_config)) continue;
			const reason =
				reserved === 'created_at' || reserved === 'updated_at'
					? 'auto-managed by the database'
					: reserved === '$derived'
						? 'reserved for derived search values'
						: 'a reserved word in the where-clause grammar';
			throw new DelightError({
				message: `'${reserved}' is a reserved field name (${reason}). Rename it in your table schema.`,
				status: 400,
			});
		}

		// Auto-inject 'id' primary key if none is defined
		const has_explicit_primary_key = Object.values(table_config).some(
			(f: FieldGenerator) => f?._?.type === 'primary_key',
		);
		if (!has_explicit_primary_key) {
			(table_config as Record<string, FieldGenerator>)['id'] = generator.primaryKey();
		}

		// Collect primary key, indexable fields, etc.
		for (const [fieldName, fieldDef] of Object.entries(table_config)) {
			if (!fieldDef['_']) {
				throw new Error(
					`Field '${fieldName}' is not a valid field definition. Did you forget to call a field generator method?`,
				);
			}
			const field = fieldDef['_'] as DatabaseField;

			// Handle primary key field
			if (field.type === 'primary_key') {
				if (primary_key) {
					throw new Error(
						`Table can only have one primary key defined. Fields ${fieldName} and ${primary_key} are both defined as primary keys.`,
					);
				}
				primary_key = fieldName;
				primary_key_type = field.primary_key.type;
				table_definition[fieldName] =
					field.primary_key.type === 'string'
						? 'TEXT PRIMARY KEY'
						: 'INTEGER PRIMARY KEY AUTOINCREMENT';
				// `enum`, not `string`: see recursivelyBuildSearchSchema
				index_schema[fieldName] = field.primary_key.type === 'number' ? 'number' : 'enum';
				searchable_fields.push(fieldName);
				if ('sortable' in field && field.sortable) {
					sortable_fields.push(fieldName);
				}
				continue;
			}

			// Derived fields: search-only, skip SQLite column/indexes/form but build the search schema
			// derived() always marks the field as searchable
			if ('derived' in field && field.derived) {
				searchable_fields.push(fieldName);
				if ('sortable' in field && field.sortable) {
					sortable_fields.push(fieldName);
				}
				let derived_type: string | undefined;
				if (field.type === 'string') derived_type = 'string';
				else if (field.type === 'number') derived_type = 'number';
				else if (field.type === 'boolean') derived_type = 'boolean';
				else if (field.type === 'enum') derived_type = 'enum';
				if (derived_type) index_schema[fieldName] = derived_type as SearchableType;
				// Store FK dependency metadata for cross-table derived fields
				const fk_deps = (field as { derived_foreign_keys?: unknown })
					.derived_foreign_keys;
				if (Array.isArray(fk_deps) && fk_deps.length > 0) {
					derived_fields[fieldName] = { foreign_keys: fk_deps };
				}
				continue;
			}

			// Build the indexable fields for sqlite
			if ('indexable' in field && field.indexable) {
				indexable_fields.push(fieldName);
				let unique = false;
				const direction: 'ASC' | 'DESC' =
					'index' in field && field.index?.descending ? 'DESC' : 'ASC';
				let name = `idx_${tableName}_${fieldName}`;
				const columns = [{ column: fieldName, direction }];
				if ('index' in field && field.index) {
					unique = field.index.unique ?? false;
					name = field.index.name ?? name;
					const additional_columns = (field.index.additional_columns || []).filter(
						Boolean,
					);
					if (additional_columns.length) {
						columns.push(
							...additional_columns.map((col) => ({
								column: col.column,
								direction: (col.descending ? 'DESC' : 'ASC') as 'ASC' | 'DESC',
							})),
						);
						if (!field.index.name) {
							name = `idx_${tableName}_${[fieldName, ...additional_columns.map((col) => col.column)].join('_')}`;
						}
					}
				}
				indexes.push({
					name,
					table: tableName,
					columns,
					unique,
				});
			}

			// Build the sqlite table definition
			let sqliteColumnDef: string = 'TEXT';
			if (field.type === 'blob') {
				sqliteColumnDef = 'BLOB';
				blob_fields.push(fieldName);
			} else if (field.type === 'boolean') {
				sqliteColumnDef = 'BOOLEAN';
			} else if (field.type === 'number') {
				if ('integer' in field && field.integer) {
					sqliteColumnDef = 'INTEGER';
				} else {
					sqliteColumnDef = 'NUMERIC';
				}
			} else if (field.type === 'foreign_key') {
				if (field.foreign_key.type === 'number') {
					sqliteColumnDef = 'INTEGER';
				} else {
					sqliteColumnDef = 'TEXT';
				}
			}
			if ('unique' in field && field.unique) {
				unique_fields.push(fieldName);
				sqliteColumnDef += ' UNIQUE';
			} else if (!field.optional) {
				sqliteColumnDef += ' NOT NULL';
			}
			if ('readonly' in field && field.readonly) {
				readonly_fields.push(fieldName);
			}
			if (field.type === 'foreign_key') {
				// Do a sanity check for invalid table names (in the off chance someone puts a bad table name here)
				if (field.foreign_key.table.match(/[^a-zA-Z0-9_]/)) {
					throw new Error(
						`Foreign key field '${fieldName}' has an invalid table name '${field.foreign_key.table}'. Table names can only contain alphanumeric characters and underscores.`,
					);
				}
				if (field.foreign_key.column.match(/[^a-zA-Z0-9_]/)) {
					throw new Error(
						`Foreign key field '${fieldName}' has an invalid column name '${field.foreign_key.column}'. Column names can only contain alphanumeric characters and underscores.`,
					);
				}
				// Quoted like every other identifier the DDL emits, so a reserved
				// word (`transaction`, `order`, …) is a usable table name. Both
				// names are already validated as [a-zA-Z0-9_] above, so a plain
				// double quote is safe with no escaping.
				sqliteColumnDef += ` REFERENCES "${field.foreign_key.table}"("${field.foreign_key.column}")`;
				if (field.foreign_key.on_update) {
					sqliteColumnDef += ` ON UPDATE ${field.foreign_key.on_update}`;
				}
				if (field.foreign_key.on_delete) {
					sqliteColumnDef += ` ON DELETE ${field.foreign_key.on_delete}`;
				}
				foreign_keys[fieldName] = {
					type: field.foreign_key.type,
					table: field.foreign_key.table,
					column: field.foreign_key.column,
					on_update: field.foreign_key.on_update,
					on_delete: field.foreign_key.on_delete,
				};
			}
			// Non-scalar fields (objects, arrays, vectors, geopoints, file
			// references) get a column of their own holding the value as JSON text,
			// so raw SQL reads `SELECT field_schema FROM document` instead of
			// digging it out of a shared blob. The column is always nullable:
			// SQLite can only ADD a column to a populated table that way, and
			// parse() enforces presence. `json_valid` keeps raw writes honest.
			// (These used to share the internal `json` overflow column; rows
			// written that way are moved over in the background — see
			// db.server.ts "JSON columns".)
			const is_json_field =
				field.type === 'object' ||
				field.type === 'array' ||
				field.type === 'vector' ||
				field.type === 'file' ||
				field.type === 'geopoint';
			if (is_json_field) {
				json_fields.push(fieldName);
				table_definition[fieldName] = `TEXT CHECK (json_valid("${fieldName}"))`;
			} else {
				table_definition[fieldName] = sqliteColumnDef;
			}

			// Build the search schema
			const built_schema = recursivelyBuildSearchSchema(
				field,
				fieldName,
				searchable_fields,
				sortable_fields,
				carried_fields,
				file_fields,
				server_indexed_fields,
				search_options,
			);
			if (built_schema) {
				index_schema[fieldName] = built_schema;
			}

			// Build the form field properties
			recursivelyBuildFormFieldProps(field, fieldName, {}, form_field);
		}

		// Auto-index FK columns that derived fields depend on. Every write to a
		// referenced entity triggers a cascade reindex that runs
		// `WHERE <fk_column> = ?` against this table — without an index that is
		// a full-table scan on every such write.
		const derived_fk_columns = new Set<string>();
		for (const meta of Object.values(derived_fields)) {
			for (const fk of meta.foreign_keys ?? []) derived_fk_columns.add(fk);
		}
		for (const fk_column of derived_fk_columns) {
			if (!(fk_column in foreign_keys)) continue;
			// Skip when an index already has this column in the leading position,
			// or the column is UNIQUE (SQLite creates an implicit index for those)
			if (indexes.some((index) => index.columns[0]?.column === fk_column)) continue;
			if (unique_fields.includes(fk_column)) continue;
			indexes.push({
				name: `idx_${tableName}_${fk_column}`,
				table: tableName,
				columns: [{ column: fk_column, direction: 'ASC' }],
				unique: false,
			});
		}

		// Add auto-managed timestamp columns to the SQLite table definition
		table_definition['created_at'] = 'INTEGER NOT NULL';
		table_definition['updated_at'] = 'INTEGER NOT NULL';

		// Table-level indexes (`options.indexes`): several columns, enums,
		// partial. Validated here so a typo'd column fails at definition time
		// rather than as a CREATE INDEX error inside a Durable Object's
		// constructor, where it would take the whole tenant down.
		for (const declared of options?.indexes ?? []) {
			const columns = (declared?.columns ?? []).map((entry) =>
				typeof entry === 'string'
					? { column: entry, direction: 'ASC' as const }
					: {
							column: entry.column,
							direction: (entry.direction === 'DESC' ? 'DESC' : 'ASC') as 'ASC' | 'DESC',
						},
			);
			if (!columns.length) {
				throw new DelightError({
					message: `An index on table '${tableName}' declares no columns.`,
					status: 400,
				});
			}
			for (const { column } of columns) {
				if (!(column in table_definition) && column !== primary_key) {
					throw new DelightError({
						message: `Index on table '${tableName}' names column '${column}', which the table does not have.`,
						status: 400,
					});
				}
			}
			const name =
				declared.name ?? `idx_${tableName}_${columns.map((c) => c.column).join('_')}`;
			if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
				throw new DelightError({
					message: `Index name '${name}' on table '${tableName}' must be letters, numbers and underscores.`,
					status: 400,
				});
			}
			if (indexes.some((index) => index.name === name)) {
				throw new DelightError({
					message: `Table '${tableName}' declares the index '${name}' twice.`,
					status: 400,
				});
			}
			const where = declared.where?.trim();
			if (where !== undefined && (!where || /;/.test(where))) {
				throw new DelightError({
					message: `The partial-index condition on '${name}' must be one non-empty SQL expression.`,
					status: 400,
				});
			}
			indexes.push({
				name,
				table: tableName,
				columns,
				unique: declared.unique === true,
				...(where ? { where } : {}),
			});
		}

		// Add timestamps to the search schema as sortable numbers (epoch ms)
		index_schema['updated_at'] = 'number';
		index_schema['created_at'] = 'number';
		// updated_at should be sortable (needed for sync/change detection)
		sortable_fields.push('updated_at');

		// At this point primary_key is guaranteed to be set (either user-defined or auto-injected)
		if (!primary_key) throw new Error('Table must have a primary key defined');

		// Validate that FK-derived fields reference actual foreign key fields
		for (const [fieldName, meta] of Object.entries(derived_fields)) {
			if (!meta.foreign_keys) continue;
			for (const fk_name of meta.foreign_keys) {
				if (!(fk_name in foreign_keys)) {
					throw new Error(
						`Derived field '${fieldName}' declares '${fk_name}' as a foreign key dependency, but '${fk_name}' is not a foreign key field in table '${tableName}'.`,
					);
				}
			}
		}

		// Precomputed per-table so the per-row hot paths (parse() on every write,
		// toSparse() on every indexed write and sparse search hit) never re-split
		// paths or re-scan the whole config. Safe to build eagerly: the config is
		// finalized above, just like table_definition/indexes.

		// Non-derived fields for parse() — derived fields are computed in
		// toSparse(), not stored
		const parse_fields: Array<[string, DatabaseField]> = Object.entries(table_config)
			.filter(([, fieldDef]) => !fieldDef._.derived)
			.map(([fieldName, fieldDef]) => [fieldName, fieldDef['_'] as DatabaseField]);

		// Searchable paths, pre-split; FK-derived fields are excluded up front —
		// they don't exist in entity data and are computed in db.server.ts
		const searchable_paths: string[][] = searchable_fields
			.map((field_dot_notation) => field_dot_notation.split('.'))
			.filter((field_path) => !(field_path[0] in derived_fields));

		// Carried paths are copied by `toSparse` exactly like searchable ones —
		// the tiers differ in what enters `index_schema`, not in how the value is
		// projected — so the projection walks one combined list.
		const carried_paths: string[][] = carried_fields.map((field_dot_notation) =>
			field_dot_notation.split('.'),
		);
		const sparse_paths: string[][] = [...searchable_paths, ...carried_paths];

		// Same-table derived functions (FK-derived skipped — they need DB access
		// and are computed in db.server.ts); empty for most tables
		const same_table_derived: Array<[string, (data: unknown) => unknown]> = [];
		for (const [fieldName, fieldDef] of Object.entries(table_config)) {
			const field: {
				derived?: boolean;
				derived_fn?: (data: unknown) => unknown;
				derived_foreign_keys?: string[];
			} = fieldDef._;
			if (!field.derived || typeof field.derived_fn !== 'function') continue;
			if (
				Array.isArray(field.derived_foreign_keys) &&
				field.derived_foreign_keys.length > 0
			) {
				continue;
			}
			same_table_derived.push([fieldName, field.derived_fn]);
		}

		/**
		 * The parse function to validate data against the table schema
		 * @throws a DelightError (status 400, with an `issues` array) if the data is invalid
		 */
		function parse(unsafe_data: unknown): InstanceEntity {
			// Not narrowed: a non-object input fails here exactly as it always has
			const data = unsafe_data as Record<string, unknown>;
			const parsedData: Record<string, unknown> = {};
			const issues: Array<{ path: string[]; message: string }> = [];
			for (const [fieldName, field] of parse_fields) {
				parsedData[fieldName] = recursivelyParseField(
					field,
					data[fieldName],
					[fieldName],
					issues,
				);
			}

			// Pass through auto-managed timestamp fields, coercing strings to epoch ms
			if (data.created_at !== undefined) parsedData.created_at = toEpoch(data.created_at);
			if (data.updated_at !== undefined) parsedData.updated_at = toEpoch(data.updated_at);

			// If there are any validation issues, throw an error with details
			if (issues.length) {
				throw Object.assign(
					new DelightError({ message: issues[0].message, status: 400 }),
					{ issues },
				);
			}
			return parsedData as InstanceEntity;
		}

		/**
		 * Converts the given entity data to a sparse search entity used by the search index.
		 * This only includes the fields defined as 'searchable' in the table schema.
		 */
		function toSparse(data: InstanceEntity): InstanceSearchEntity {
			const root: Record<string, unknown> = {};
			for (const field_path of sparse_paths) {
				let current: unknown = data;
				let sparse_data = root;
				for (let i = 0; i < field_path.length; i++) {
					if (current === undefined || current === null) break;
					const field = field_path[i];
					if (i === field_path.length - 1) {
						// Only materialize the key when a real value exists: an explicit
						// `field: undefined` is absence, not a value, and the index must
						// not carry a key for it.
						const value = (current as Record<string, unknown>)[field];
						if (value !== undefined && value !== null) sparse_data[field] = value;
					} else {
						if (!(field in sparse_data)) {
							sparse_data[field] = {};
						}
						sparse_data = sparse_data[field] as Record<string, unknown>;
						current = (current as Record<string, unknown>)[field];
					}
				}
			}

			// Compute same-table derived field values for search indexing
			for (const [fieldName, derived_fn] of same_table_derived) {
				try {
					const value = derived_fn(data);
					if (value !== undefined && value !== null) {
						root[fieldName] = value;
					} else {
						delete root[fieldName];
					}
				} catch {
					// Silently skip — don't let one bad derived function break indexing
					delete root[fieldName];
				}
			}

			// Always include timestamps for sorting/filtering, coercing to epoch if needed
			const entity = data as Record<string, unknown>;
			if (entity.updated_at !== undefined) root.updated_at = toEpoch(entity.updated_at);
			if (entity.created_at !== undefined) root.created_at = toEpoch(entity.created_at);

			return root as InstanceSearchEntity;
		}

		/**
		 * A Standard Schema (v1) validator over the table's form fields.
		 * Validates form data keyed by the same (dot-notation) field names as form.field,
		 * producing one human-readable issue per invalid field.
		 */
		const form_schema: FormStandardSchema = {
			'~standard': {
				version: 1,
				vendor: 'delightstack',
				validate: (value: unknown) => {
					const data = (value && typeof value === 'object' ? value : {}) as Record<
						string,
						unknown
					>;
					const issues: { message: string; path: string[] }[] = [];
					for (const [name, props] of Object.entries(form_field)) {
						if (props.readonly) continue;
						try {
							props.parse(getFormValueAtPath(data, name));
						} catch (error) {
							issues.push({ message: DelightError.from(error).message, path: [name] });
						}
					}
					if (issues.length) return { issues };
					return { value: data };
				},
			},
		};

		const instance = {
			_: table_config,
			name: tableName,
			parse,
			toSparse,
			config: {
				primary_key,
				primary_key_type,
				indexable_fields,
				searchable_fields,
				sortable_fields,
				carried_fields,
				server_indexed_fields,
				unique_fields,
				readonly_fields,
				foreign_keys,
				derived_fields,
				blob_fields,
				json_fields,
				file_fields,
				history,
				capture_raw_writes: options?.capture_raw_writes !== false,
				search_options,
				table_definition,
				indexes,
				index_schema,
			},
			form: {
				field: form_field,
				schema: form_schema,
			},
		} as unknown as Instance;

		// Durable Object SQLite caps a table at 100 columns. Over it, the table
		// can't be created or its search columns added, and that fails inside
		// the Durable Object on every wake instead of here.
		const generated_columns = planGeneratedColumns(
			whereContext(
				buildServerSearchTable(tableName, instance as unknown as SearchTableSource),
			),
		).length;
		// + `json` and the write marker `_w`, which the server adds to every table
		const real_columns = Object.keys(table_definition).length + 2;
		if (real_columns + generated_columns > MAX_TABLE_COLUMNS) {
			throw new DelightError({
				message:
					`Table '${tableName}' would need ${real_columns + generated_columns} columns ` +
					`(${real_columns} real + ${generated_columns} generated search columns), but SQLite ` +
					`in Durable Objects caps a table at ${MAX_TABLE_COLUMNS}. Reduce the fields, the ` +
					`searchable/sortable child paths, geopoint fields (2 columns each) or derived fields.`,
				status: 400,
				code: 'table_column_limit_exceeded',
			});
		}
		return instance;
	}
}

/** Top-level fields of `T` declared with `.default(...)`. */
type DefaultedKeys<T extends Database.Table> = {
	[K in keyof T['_']]: T['_'][K] extends { _: { has_default: true } } ? K : never;
}[keyof T['_']];

/**
 * What a create accepts: the entity without the server-managed fields
 * (`id`, `created_at`, `updated_at`), with every `.default(...)` field
 * optional (the server fills it in). `.optional()` fields are already optional
 * on the entity.
 */
export type CreateInput<T extends Database.Table> = {
	[K in keyof Omit<
		Database.Entity<T>,
		'id' | 'created_at' | 'updated_at' | DefaultedKeys<T>
	>]: Database.Entity<T>[K];
} & {
	[K in Exclude<DefaultedKeys<T>, 'id' | 'created_at' | 'updated_at'> &
		keyof Database.Entity<T>]?: Database.Entity<T>[K];
};
