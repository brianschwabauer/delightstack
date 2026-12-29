/**
 * Engine-neutral search types, owned by `@delightstack/database`.
 *
 * See `plans/database/Native Search Engine Plan.md` §6.
 */

/* -------------------------------------------------------------------------- */
/* Schema primitives                                                          */
/* -------------------------------------------------------------------------- */

/** A vector field declaration, e.g. `vector[768]` */
export type VectorType = `vector[${number}]`;

/** The searchable field types that hold a single value */
export type ScalarSearchableType = 'string' | 'number' | 'boolean' | 'enum' | 'geopoint';

/** The searchable field types that hold a list of values */
export type ArraySearchableType =
	| 'string[]'
	| 'number[]'
	| 'boolean[]'
	| 'enum[]'
	| VectorType;

/** Every field type the search index understands */
export type SearchableType = ScalarSearchableType | ArraySearchableType;

/** A latitude/longitude pair — the value of a `geopoint` field */
export interface GeoPoint {
	lat: number;
	lon: number;
}

/**
 * The shape of a search-index schema: a (possibly nested) map of field name to
 * field type.
 */
export type AnySearchSchema = {
	[key: PropertyKey]: SearchableType | AnySearchSchema;
};

/** Maps a declared field type to the JS value type stored for it */
export type SearchValueType<Value> = Value extends 'string'
	? string
	: Value extends 'string[]'
		? string[]
		: Value extends 'boolean'
			? boolean
			: Value extends 'boolean[]'
				? boolean[]
				: Value extends 'number'
					? number
					: Value extends 'number[]'
						? number[]
						: Value extends 'enum'
							? string
							: Value extends 'enum[]'
								? string[]
								: Value extends 'geopoint'
									? GeoPoint
									: Value extends VectorType
										? number[]
										: Value extends object
											? {
													[Key in keyof Value]: SearchValueType<Value[Key]>;
												} & {
													// Index signature preserved so consumers can
													// still read arbitrary keys off an indexed
													// document.
													[otherKeys: PropertyKey]: unknown;
												}
											: never;

/** The document shape produced by indexing an entity under `TSchema` */
export type IndexedDocument<TSchema> = TSchema extends AnySearchSchema
	? {
			id: string | number;
		} & {
			-readonly [Key in keyof TSchema]: SearchValueType<TSchema[Key]>;
		} & {
			[otherKeys: PropertyKey]: unknown;
		}
	: never;

/**
 * A union of the schema's own keys plus any string — keeps autocomplete for
 * declared fields without rejecting dot-notation child paths.
 */
export type SearchFieldName<TSchema> =
	| (keyof TSchema & string)
	| (string & Record<never, never>);

/* -------------------------------------------------------------------------- */
/* Where DSL                                                                  */
/* -------------------------------------------------------------------------- */

/** Numeric/ordered comparison operators */
export interface ComparisonOperator {
	gt?: number;
	gte?: number;
	lt?: number;
	lte?: number;
	eq?: number;
	between?: [number, number];
}

/** Operators available on scalar `enum` fields */
export interface EnumComparisonOperator {
	eq?: string | number | boolean;
	in?: (string | number | boolean)[];
	/** Value is present AND not in the list (missing/null does not match) */
	not_in?: (string | number | boolean)[];
}

/** Operators available on array (`enum[]`) fields */
export interface EnumArrComparisonOperator {
	/** Every listed value must be present in the array */
	contains_all?: (string | number | boolean)[];
	/** At least one listed value must be present in the array */
	contains_any?: (string | number | boolean)[];
}

/** Distance units accepted by the `radius` geo operator */
export type GeoDistanceUnit = 'cm' | 'm' | 'km' | 'ft' | 'yd' | 'mi';

/** Matches geopoints within (or outside) a radius of a coordinate */
export interface GeoRadiusOperator {
	radius: {
		coordinates: GeoPoint;
		value: number;
		/** @default 'm' */
		unit?: GeoDistanceUnit;
		/** @default true */
		inside?: boolean;
	};
}

/** Matches geopoints inside (or outside) a polygon */
export interface GeoPolygonOperator {
	polygon: {
		coordinates: GeoPoint[];
		/** @default true */
		inside?: boolean;
	};
}

/** Every geo filter shape */
export type GeoOperation = GeoRadiusOperator | GeoPolygonOperator;

/** The filter operand allowed for a given declared field type */
export type WhereOperator<Value> = Value extends 'string'
	? string | string[]
	: Value extends 'string[]'
		? string | string[]
		: Value extends 'boolean'
			? boolean
			: Value extends 'boolean[]'
				? boolean
				: Value extends 'number'
					? ComparisonOperator
					: Value extends 'number[]'
						? ComparisonOperator
						: Value extends 'enum'
							? string | string[] | EnumComparisonOperator
							: Value extends 'enum[]'
								? EnumArrComparisonOperator
								: Value extends 'geopoint'
									? GeoOperation
									: never;

/** The `where` filter DSL, typed against a search schema */
export type WhereCondition<TSchema> =
	| {
			[key in keyof TSchema]?: WhereOperator<TSchema[key]>;
	  }
	| { and?: WhereCondition<TSchema>[] }
	| { or?: WhereCondition<TSchema>[] }
	| { not?: WhereCondition<TSchema> };

/* -------------------------------------------------------------------------- */
/* Facets                                                                     */
/* -------------------------------------------------------------------------- */

/** Facet sort direction */
export type FacetSorting = 'asc' | 'desc';

/** Facet configuration for a string/enum field */
export interface StringFacetDefinition {
	limit?: number;
	offset?: number;
	sort?: FacetSorting;
}

/** Facet configuration for a number field */
export interface NumberFacetDefinition {
	ranges: { from: number; to: number }[];
}

/** Facet configuration for a boolean field — both buckets are always reported */
export type BooleanFacetDefinition = Record<never, never>;

/** Any facet configuration */
export type FacetDefinition =
	| StringFacetDefinition
	| NumberFacetDefinition
	| BooleanFacetDefinition;

/** The `facets` query parameter, typed against a search schema */
export type FacetsParams<TSchema> = Partial<
	Record<SearchFieldName<TSchema>, FacetDefinition>
>;

/** Facet counts returned alongside search results */
export type FacetResult = Record<
	string,
	{
		count: number;
		values: Record<string, number>;
	}
>;

/* -------------------------------------------------------------------------- */
/* Query                                                                      */
/* -------------------------------------------------------------------------- */

/** A single ordering instruction */
export interface SearchOrder<TSchema = unknown> {
	/** The field to sort by */
	field: SearchFieldName<TSchema>;
	/** The direction to sort by @default 'ASC' */
	direction?: 'ASC' | 'DESC';
}

/** Vector-similarity query parameters (server-only) */
export interface SearchVectorQuery<TSchema = unknown> {
	/** The query vector */
	value: number[];
	/** The vector field to compare against */
	field: SearchFieldName<TSchema>;
	/**
	 * The minimum cosine similarity a document must reach to be admitted
	 * (inclusive — a document scoring exactly this value matches). Applies to
	 * both vector and hybrid mode.
	 *
	 * It rides inside the existing `vector` JSON URL param, so encode/decode
	 * carry it for free.
	 *
	 * @default 0.8
	 */
	similarity?: number;
	/**
	 * The vector share of a **hybrid** query's fused score, `0..1` — text gets
	 * `1 - weight`. `0` returns exactly the pure-text result (membership and
	 * order), `1` exactly the pure-vector one; anything between fuses the two
	 * max-normalized score sets at these weights. Meaningless without a `term`
	 * (a vector-only query has nothing to weigh against) but still validated,
	 * so a caller wiring a slider learns about a bad value on every query
	 * shape. Rides inside the `vector` JSON URL param like `similarity`.
	 *
	 * @default 0.5
	 */
	weight?: number;
}

/**
 * The engine-neutral search query.
 *
 * `mode` and `sortBy` are deliberately absent — they are derived internally.
 */
export interface SearchQuery<TSchema = unknown> {
	/** The term, sentence, or word to search for */
	term?: string;

	/** Filter conditions applied before scoring */
	where?: Partial<WhereCondition<TSchema>>;

	/** How results should be ordered. Multiple orderings determine precedence. */
	order?: SearchOrder<TSchema>[];

	/** The maximum number of matched documents to return */
	limit?: number;

	/** The number of matched documents to skip */
	offset?: number;

	/** Facet configuration, keyed by field */
	facets?: FacetsParams<TSchema>;

	/** Per-field score multipliers applied during term matching */
	boost?: Partial<Record<SearchFieldName<TSchema>, number>>;

	/** Which fields to search in. Use `'*'` for all. @default '*' */
	fields?: '*' | SearchFieldName<TSchema>[];

	/**
	 * Typo tolerance: the most edits between a query word and an indexed word.
	 * By default it scales with the word: none under 5 characters, 1 from 5, 2
	 * from 9, and none for words with a digit. `0` turns typos off. Typo
	 * matches count less than exact and prefix matches.
	 */
	tolerance?: number;

	/**
	 * Controls how multi-token terms are combined.
	 *
	 * `0` returns only documents matching *every* token; `1` (the default)
	 * returns every document matching *any* token; a fractional value returns
	 * all-token matches plus that top fraction (by score) of the partial
	 * matches.
	 */
	threshold?: number;

	/** Whether to match the term exactly: no prefixes, plurals or typos */
	exact?: boolean;

	/**
	 * Return a snippet of each matching field on every hit, with the matched
	 * words' offsets (`hit.highlights`). `true` covers every searched field;
	 * `{ fields, length }` narrows it and sets the snippet length (default
	 * 160 characters). Only meaningful with a `term`.
	 */
	highlight?: boolean | { fields?: SearchFieldName<TSchema>[]; length?: number };

	/** Keep only the first result per distinct value of this field */
	distinct_on?: SearchFieldName<TSchema>;

	/** Vector-similarity search configuration (server-only) */
	vector?: SearchVectorQuery<TSchema>;

	/**
	 * Whether only the sparse 'searchable' fields should be returned.
	 * If false, all fields from sqlite are returned (including those stored in
	 * the 'json' column).
	 * @default true
	 */
	sparse?: boolean;

	/**
	 * A cursor to continue fetching results from a previous query.
	 * If provided, all other query parameters are ignored.
	 */
	cursor?: string;
}

/* -------------------------------------------------------------------------- */
/* Results                                                                    */
/* -------------------------------------------------------------------------- */

/** How long a search took */
export interface ElapsedTime {
	raw: number;
	formatted: string;
}

/** A single search result */
export interface SearchHit<Document> {
	/** The id of the document */
	id: string;
	/** The score of the document in the search */
	score: number;
	/** The document */
	document: Document;
	/**
	 * When the query asked for `highlight`: each matching field's snippet and
	 * the `[start, end)` offsets of the matched words in it.
	 */
	highlights?: Record<string, { text: string; ranges: [number, number][] }>;
}

/** The result set returned by a search */
export interface SearchQueryResults<Document> {
	/** The number of all the matched documents */
	count: number;
	/** The matched documents, taking `limit`/`offset` into account */
	hits: SearchHit<Document>[];
	/** The time taken to search */
	elapsed: ElapsedTime;
	/** Facet counts, when facets were requested */
	facets?: FacetResult;
}

/**
 * Per-field search options declared in the schema (`.searchable({ weight,
 * max_tokens })`), keyed by dot path. Every driver reads the same map, so a
 * field ranks and indexes identically on the server and the client.
 */
export interface SearchFieldOptions {
	/** Default ranking weight of a match in this field; a query's `boost` overrides it. */
	weight?: number;
	/** The most distinct words indexed from one value. */
	max_tokens?: number;
}
