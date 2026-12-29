import { describe, it, expect, assertType } from 'vitest';
import { Database } from './schema.js';

// ── Type-level tests ─────────────────────────────────────────────────────────
// These verify that Database.Entity<> produces the correct TypeScript type

const PERSON = Database.table('person', (schema) => ({ name: schema.string() }));
type Person = Database.Entity<typeof PERSON>;

// Auto-id: 'id' should be present when no primary key is defined
assertType<Person>(
	{} as {
		readonly id: string;
		name: string;
		readonly created_at: number;
		readonly updated_at: number;
	},
);

const POST = Database.table('post', (schema) => ({
	slug: schema.primaryKey(),
	title: schema.string(),
}));
type Post = Database.Entity<typeof POST>;

// Explicit PK: 'slug' should be present, no extra 'id'
assertType<Post>(
	{} as {
		readonly slug: string;
		title: string;
		readonly created_at: number;
		readonly updated_at: number;
	},
);

// Derived fields should NOT appear in Entity type
const PERSON_WITH_DERIVED = Database.table('person_derived', (schema) => ({
	first_name: schema.string().searchable(),
	last_name: schema.string().searchable(),
	name: schema
		.string()
		.derived((data) => `${data.first_name} ${data.last_name}`)
		.sortable(),
}));
type PersonWithDerived = Database.Entity<typeof PERSON_WITH_DERIVED>;

// Entity should have first_name, last_name, auto-id, timestamps — but NOT name
assertType<PersonWithDerived>(
	{} as {
		readonly id: string;
		first_name: string;
		last_name: string;
		readonly created_at: number;
		readonly updated_at: number;
	},
);

describe('Schema: Database.table()', () => {
	it('should create a table with basic fields', () => {
		const table = Database.table('posts', (schema) => ({
			id: schema.primaryKey(),
			title: schema.string(),
			body: schema.string().textarea(),
			views: schema.number().int(),
			published: schema.boolean(),
		}));

		expect(table.name).toBe('posts');
		expect(table.config.primary_key).toBe('id');
		expect(table.config.primary_key_type).toBe('string');
		expect(table.config.table_definition).toHaveProperty('id');
		expect(table.config.table_definition).toHaveProperty('title');
		expect(table.config.table_definition).toHaveProperty('body');
		expect(table.config.table_definition).toHaveProperty('views');
		expect(table.config.table_definition).toHaveProperty('published');
	});

	it('should detect searchable fields', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().searchable(),
			count: schema.number(),
		}));

		expect(table.config.searchable_fields).toContain('id');
		expect(table.config.searchable_fields).toContain('name');
		expect(table.config.searchable_fields).not.toContain('count');
	});

	it('should detect sortable fields', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().sortable(),
			count: schema.number(),
		}));

		expect(table.config.sortable_fields).toContain('name');
		expect(table.config.sortable_fields).not.toContain('count');
	});

	it('should handle nested object searchable fields with dot notation', () => {
		const table = Database.table('profiles', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().searchable(),
			address: schema.object({
				city: schema.string().searchable(),
				zip: schema.string(),
			}),
		}));

		expect(table.config.searchable_fields).toContain('id');
		expect(table.config.searchable_fields).toContain('name');
		expect(table.config.searchable_fields).toContain('address.city');
		expect(table.config.searchable_fields).not.toContain('address.zip');
	});

	it('should auto-inject id primary key when none is defined', () => {
		const table = Database.table('people', (schema) => ({
			name: schema.string(),
		}));

		expect(table.config.primary_key).toBe('id');
		expect(table.config.primary_key_type).toBe('string');
		expect(table.config.table_definition).toHaveProperty('id', 'TEXT PRIMARY KEY');
		expect(table.config.searchable_fields).toContain('id');
	});

	it('should not auto-inject id when a primary key is explicitly defined', () => {
		const table = Database.table('items', (schema) => ({
			slug: schema.primaryKey(),
			name: schema.string(),
		}));

		expect(table.config.primary_key).toBe('slug');
		// Should not have a separate 'id' field
		expect(table.config.table_definition).not.toHaveProperty('id');
	});

	it('should auto-add created_at and updated_at to table definition', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string(),
		}));

		expect(table.config.table_definition).toHaveProperty(
			'created_at',
			'INTEGER NOT NULL',
		);
		expect(table.config.table_definition).toHaveProperty(
			'updated_at',
			'INTEGER NOT NULL',
		);
	});

	it('should add updated_at to the search schema as a number', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string(),
		}));

		expect(table.config.index_schema).toHaveProperty('updated_at', 'number');
		expect(table.config.index_schema).toHaveProperty('created_at', 'number');
	});

	it('should make updated_at sortable for sync/change detection', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string(),
		}));

		expect(table.config.sortable_fields).toContain('updated_at');
	});

	it('should throw if created_at is used as a field name', () => {
		expect(() => {
			Database.table('bad', (schema) => ({
				id: schema.primaryKey(),
				// Reserved names are also rejected at the type level — cast to test the runtime throw
				created_at: schema.string() as any,
			}));
		}).toThrow('created_at');
	});

	it('should throw if updated_at is used as a field name', () => {
		expect(() => {
			Database.table('bad', (schema) => ({
				id: schema.primaryKey(),
				// Reserved names are also rejected at the type level — cast to test the runtime throw
				updated_at: schema.string() as any,
			}));
		}).toThrow('updated_at');
	});
});

describe('Schema: toSparse()', () => {
	it('should extract top-level searchable fields', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().searchable(),
			description: schema.string(),
		}));

		const sparse = table.toSparse({
			id: 'abc',
			name: 'Widget',
			description: 'A nice widget',
			created_at: 100,
			updated_at: 200,
		} as any);

		expect(sparse).toHaveProperty('id', 'abc');
		expect(sparse).toHaveProperty('name', 'Widget');
		expect(sparse).not.toHaveProperty('description');
	});

	it('should handle nested object searchable fields correctly', () => {
		const table = Database.table('profiles', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().searchable(),
			address: schema.object({
				city: schema.string().searchable(),
				zip: schema.string(),
			}),
		}));

		const sparse = table.toSparse({
			id: '123',
			name: 'Alice',
			address: { city: 'Portland', zip: '97201' },
			created_at: 100,
			updated_at: 200,
		} as any);

		// Top-level field should be at root
		expect(sparse).toHaveProperty('id', '123');
		expect(sparse).toHaveProperty('name', 'Alice');
		// Nested field should be under its parent
		expect(sparse).toHaveProperty('address');
		expect((sparse as any).address).toHaveProperty('city', 'Portland');
		expect((sparse as any).address).not.toHaveProperty('zip');
	});

	it('should not corrupt root when mixing nested and top-level fields', () => {
		const table = Database.table('profiles', (schema) => ({
			id: schema.primaryKey(),
			address: schema.object({
				city: schema.string().searchable(),
			}),
			name: schema.string().searchable(),
		}));

		const sparse = table.toSparse({
			id: '1',
			address: { city: 'NYC' },
			name: 'Bob',
			created_at: 100,
			updated_at: 200,
		} as any);

		// The bug was that after processing address.city, name would be
		// written to the address object instead of the root
		expect(sparse).toHaveProperty('name', 'Bob');
		expect(sparse).toHaveProperty('address');
		expect((sparse as any).address).toHaveProperty('city', 'NYC');
		// name should NOT be inside address
		expect((sparse as any).address).not.toHaveProperty('name');
	});

	it('omits missing/null searchable fields instead of materializing them', () => {
		// An explicit `field: undefined` is absence, not a value: materializing the
		// key would make the indexed document claim an empty array/string where the
		// entity has nothing at all.
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().searchable(),
			tags: schema.array(schema.string()).searchable().optional(),
			note: schema.string().searchable().optional(),
		}));

		const sparse = table.toSparse({
			id: '1',
			name: 'Widget',
			tags: null,
			created_at: 100,
			updated_at: 200,
		} as any);

		expect(sparse).toHaveProperty('name', 'Widget');
		expect(Object.keys(sparse)).not.toContain('tags');
		expect(Object.keys(sparse)).not.toContain('note');
	});

	it('should convert ISO string timestamps to epoch numbers', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().searchable(),
		}));

		const date = new Date('2024-01-15T12:00:00.000Z');
		const sparse = table.toSparse({
			id: '1',
			name: 'test',
			created_at: date.toISOString(),
			updated_at: date.toISOString(),
		} as any);

		expect(sparse).toHaveProperty('updated_at', date.getTime());
		expect(sparse).toHaveProperty('created_at', date.getTime());
	});

	it('should pass through numeric timestamps in toSparse', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().searchable(),
		}));

		const sparse = table.toSparse({
			id: '1',
			name: 'test',
			created_at: 1000,
			updated_at: 2000,
		} as any);

		expect(sparse).toHaveProperty('updated_at', 2000);
		expect(sparse).toHaveProperty('created_at', 1000);
	});
});

describe('Schema: parse()', () => {
	it('should validate required fields', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string(),
		}));

		// Missing required 'name' should throw
		expect(() => table.parse({} as any)).toThrow();
	});

	it('should allow optional fields to be null', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string(),
			description: schema.string().optional(),
		}));

		const result = table.parse({ id: 'x', name: 'test', description: null } as any);
		expect(result).toHaveProperty('name', 'test');
	});

	it('should coerce ISO string timestamps to epoch numbers in parse', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string(),
		}));

		const date = new Date('2024-01-15T12:00:00.000Z');
		const result = table.parse({
			id: 'x',
			name: 'test',
			created_at: date.toISOString(),
			updated_at: date.toISOString(),
		} as any);
		expect(result).toHaveProperty('created_at', date.getTime());
		expect(result).toHaveProperty('updated_at', date.getTime());
	});

	it('should pass through numeric timestamps in parse', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string(),
		}));

		const result = table.parse({
			id: 'x',
			name: 'test',
			created_at: 1705320000000,
			updated_at: 1705320000000,
		} as any);
		expect(result).toHaveProperty('created_at', 1705320000000);
		expect(result).toHaveProperty('updated_at', 1705320000000);
	});

	it('should coerce Date objects to the declared column type', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string(),
			views: schema.number(),
			published_at: schema.string().datetime(),
			event_date: schema.string().date(),
			doors_open: schema.string().time(),
		}));

		const date = new Date('2024-01-15T12:30:45.500Z');
		const result = table.parse({
			id: 'x',
			name: 'test',
			views: date,
			published_at: date,
			event_date: date,
			doors_open: date,
			created_at: date,
			updated_at: date,
		} as any);
		expect(result).toHaveProperty('views', date.getTime());
		expect(result).toHaveProperty('published_at', '2024-01-15T12:30:45.500Z');
		expect(result).toHaveProperty('event_date', '2024-01-15');
		expect(result).toHaveProperty('doors_open', '12:30:45');
		expect(result).toHaveProperty('created_at', date.getTime());
		expect(result).toHaveProperty('updated_at', date.getTime());
	});

	it('should coerce URL objects, numeric strings, and boolean tokens', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			homepage: schema.string().url(),
			views: schema.number(),
			rating: schema.number(),
			published: schema.boolean(),
			featured: schema.boolean(),
		}));

		const result = table.parse({
			id: 'x',
			homepage: new URL('https://example.com/a?b=1'),
			views: '42',
			rating: ' 4.5 ',
			published: 'on',
			featured: 'false',
		} as any);
		expect(result).toHaveProperty('homepage', 'https://example.com/a?b=1');
		expect(result).toHaveProperty('views', 42);
		expect(result).toHaveProperty('rating', 4.5);
		expect(result).toHaveProperty('published', true);
		expect(result).toHaveProperty('featured', false);

		// Malformed numeric strings still fail
		expect(() => table.parse({ ...result, views: '42abc' } as any)).toThrow();
		expect(() => table.parse({ ...result, views: '' } as any)).toThrow();
		// URL objects don't coerce for non-.url() fields
		expect(() =>
			table.parse({
				...result,
				homepage: 'https://ok.com',
				views: new URL('https://x.com'),
			} as any),
		).toThrow();
	});

	it('should coerce typed arrays for vectors and lat/lon aliases for geopoints', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string(),
			embedding: schema.vector(3),
			location: schema.geopoint(),
		}));

		const result = table.parse({
			id: 'x',
			name: 'test',
			embedding: new Float32Array([0.5, -0.25, 1]),
			// GeolocationCoordinates-style input, out-of-range lat clamps
			location: { latitude: 95, longitude: '-122.5' },
		} as any);
		expect(result).toHaveProperty('embedding', [0.5, -0.25, 1]);
		expect(result).toHaveProperty('location', { lat: 90, lon: -122.5 });

		// Wrong dimensions still fail
		expect(() =>
			table.parse({
				id: 'x',
				name: 't',
				embedding: new Float32Array(2),
				location: { lat: 0, lon: 0 },
			} as any),
		).toThrow();
	});

	it('should apply the same coercions through the form standard schema', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			views: schema.number(),
			published: schema.boolean(),
		}));

		// Native FormData delivers strings — the form validator must accept them
		const result = table.form.schema['~standard'].validate({
			views: '7',
			published: 'on',
		}) as { issues?: unknown[] };
		expect(result.issues).toBeUndefined();
	});

	it('should reject Date objects for unformatted string fields and invalid Dates', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string(),
			count: schema.number(),
		}));

		// A Date is not a plain string — unformatted string fields stay strict
		expect(() => table.parse({ id: 'x', name: new Date(), count: 1 } as any)).toThrow();
		// An invalid Date can't be coerced to anything
		expect(() =>
			table.parse({ id: 'x', name: 'test', count: new Date('nonsense') } as any),
		).toThrow();
	});

	it('should parse tables with auto-injected id', () => {
		const table = Database.table('items', (schema) => ({
			name: schema.string(),
		}));

		const result = table.parse({ id: 'abc', name: 'test' } as any);
		expect(result).toHaveProperty('id', 'abc');
		expect(result).toHaveProperty('name', 'test');
	});
});

describe('Schema: EnumFieldGenerator', () => {
	it('should throw on empty enum options', () => {
		expect(() => {
			Database.table('bad', (schema) => ({
				id: schema.primaryKey(),
				status: schema.enum([]),
			}));
		}).toThrow('schema.enum() requires at least one option');
	});

	it('should validate enum values', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			status: schema.enum(['active', 'inactive']),
		}));

		// Valid enum value
		const result = table.parse({ id: 'x', status: 'active' } as any);
		expect(result).toHaveProperty('status', 'active');

		// Invalid enum value should throw
		expect(() => table.parse({ id: 'x', status: 'bad_value' } as any)).toThrow();
	});
});

describe('Schema: BooleanFieldGenerator', () => {
	it('should mark readonly in Zod schema', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			locked: schema.boolean().readonly(),
		}));

		// readonly fields should reject updates
		expect(table._['locked']._['readonly']).toBe(true);
	});
});

describe('Schema: VectorFieldGenerator', () => {
	it('should set dimensions and schema', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			embedding: schema.vector(128),
		}));

		expect(table._['embedding']._['dimensions']).toBe(128);
		expect(table._['embedding']._['schema']).toBeDefined();
	});

	it('should update schema when size() is called', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			embedding: schema.vector(64).size(128),
		}));

		expect(table._['embedding']._['dimensions']).toBe(128);
	});

	it('should allow optional vectors', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			embedding: schema.vector(128).optional(),
		}));

		expect(table._['embedding']._['optional']).toBe(true);
		expect(table._['embedding']._['schema']).toBeDefined();
	});
});

describe('Schema: GeopointFieldGenerator', () => {
	it('should create a geopoint with lat/lon schema', () => {
		const table = Database.table('places', (schema) => ({
			id: schema.primaryKey(),
			location: schema.geopoint(),
		}));

		expect(table._['location']._['type']).toBe('geopoint');
		expect(table._['location']._['searchable']).toBe(true);
	});

	it('should allow optional geopoints with schema update', () => {
		const table = Database.table('places', (schema) => ({
			id: schema.primaryKey(),
			location: schema.geopoint().optional(),
		}));

		expect(table._['location']._['optional']).toBe(true);
		// Schema should allow null/undefined after optional()
		const schema = table._['location']._['schema'];
		expect(schema).toBeDefined();
	});
});

describe('Schema: ObjectFieldGenerator', () => {
	it('should create nested object schema', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			meta: schema.object({
				color: schema.string(),
				count: schema.number(),
			}),
		}));

		expect(table._['meta']._['type']).toBe('object');
		expect(table._['meta']._['properties']).toBeDefined();
	});

	it('should allow optional objects', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			meta: schema.object({ tag: schema.string() }).optional(),
		}));

		expect(table._['meta']._['optional']).toBe(true);
	});
});

describe('Schema: ArrayFieldGenerator', () => {
	it('should create array schema', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			tags: schema.array(schema.string()),
		}));

		expect(table._['tags']._['type']).toBe('array');
	});

	it('should allow optional arrays', () => {
		const table = Database.table('items', (schema) => ({
			id: schema.primaryKey(),
			tags: schema.array(schema.string()).optional(),
		}));

		expect(table._['tags']._['optional']).toBe(true);
	});
});

describe('Schema: derived() modifier', () => {
	it('should NOT include derived fields in table_definition', () => {
		const table = Database.table('person_d1', (schema) => ({
			id: schema.primaryKey(),
			first_name: schema.string(),
			last_name: schema.string(),
			name: schema.string().derived((data) => `${data.first_name} ${data.last_name}`),
		}));

		expect(table.config.table_definition).toHaveProperty('id');
		expect(table.config.table_definition).toHaveProperty('first_name');
		expect(table.config.table_definition).toHaveProperty('last_name');
		expect(table.config.table_definition).not.toHaveProperty('name');
	});

	it('should automatically include derived fields in searchable_fields', () => {
		const table = Database.table('person_d2', (schema) => ({
			id: schema.primaryKey(),
			first_name: schema.string(),
			name: schema.string().derived((data) => data.first_name),
		}));

		expect(table.config.searchable_fields).toContain('name');
	});

	it('should include derived fields in sortable_fields when marked sortable', () => {
		const table = Database.table('person_d3', (schema) => ({
			id: schema.primaryKey(),
			first_name: schema.string(),
			name: schema
				.string()
				.derived((data) => data.first_name)
				.sortable(),
		}));

		expect(table.config.sortable_fields).toContain('name');
	});

	it('should include derived fields in the search schema', () => {
		const table = Database.table('person_d4', (schema) => ({
			id: schema.primaryKey(),
			first_name: schema.string(),
			name: schema.string().derived((data) => data.first_name),
		}));

		expect(table.config.index_schema).toHaveProperty('name', 'string');
	});

	it('should NOT include derived fields in parse output', () => {
		const table = Database.table('person_d5', (schema) => ({
			id: schema.primaryKey(),
			first_name: schema.string(),
			name: schema.string().derived((data) => data.first_name),
		}));

		const result = table.parse({ id: 'x', first_name: 'Alice' } as any);
		expect(result).toHaveProperty('first_name', 'Alice');
		expect(result).not.toHaveProperty('name');
	});

	it('should compute string derived values in toSparse', () => {
		const table = Database.table('person_d6', (schema) => ({
			id: schema.primaryKey(),
			first_name: schema.string().searchable(),
			last_name: schema.string().searchable(),
			name: schema.string().derived((data) => `${data.first_name} ${data.last_name}`),
		}));

		const sparse = table.toSparse({
			id: '1',
			first_name: 'Alice',
			last_name: 'Smith',
			created_at: 100,
			updated_at: 200,
		} as any);

		expect(sparse).toHaveProperty('name', 'Alice Smith');
		expect(sparse).toHaveProperty('first_name', 'Alice');
		expect(sparse).toHaveProperty('last_name', 'Smith');
	});

	it('should compute number derived values in toSparse', () => {
		const table = Database.table('stats_d', (schema) => ({
			id: schema.primaryKey(),
			width: schema.number().searchable(),
			height: schema.number().searchable(),
			area: schema.number().derived((data) => data.width * data.height),
		}));

		const sparse = table.toSparse({
			id: '1',
			width: 10,
			height: 20,
			created_at: 100,
			updated_at: 200,
		} as any);

		expect(sparse).toHaveProperty('area', 200);
	});

	it('should compute boolean derived values in toSparse', () => {
		const table = Database.table('items_d', (schema) => ({
			id: schema.primaryKey(),
			age: schema.number().searchable(),
			is_adult: schema.boolean().derived((data) => data.age >= 18),
		}));

		const sparse = table.toSparse({
			id: '1',
			age: 25,
			created_at: 100,
			updated_at: 200,
		} as any);

		expect(sparse).toHaveProperty('is_adult', true);
	});

	it('should compute enum derived values in toSparse', () => {
		const table = Database.table('items_de', (schema) => ({
			id: schema.primaryKey(),
			score: schema.number().searchable(),
			grade: schema.enum(['A', 'B', 'C', 'F']).derived((data) => {
				if (data.score >= 90) return 'A';
				if (data.score >= 80) return 'B';
				if (data.score >= 70) return 'C';
				return 'F';
			}),
		}));

		const sparse = table.toSparse({
			id: '1',
			score: 95,
			created_at: 100,
			updated_at: 200,
		} as any);

		expect(sparse).toHaveProperty('grade', 'A');
	});

	it('should NOT include derived fields in form field props', () => {
		const table = Database.table('person_d7', (schema) => ({
			id: schema.primaryKey(),
			first_name: schema.string(),
			name: schema.string().derived((data) => data.first_name),
		}));

		expect(table.form.field).not.toHaveProperty('name');
		expect(table.form.field).toHaveProperty('first_name');
	});

	it('should silently handle errors in derived functions during toSparse', () => {
		const table = Database.table('person_d9', (schema) => ({
			id: schema.primaryKey(),
			first_name: schema.string().searchable(),
			bad_field: schema.string().derived(() => {
				throw new Error('oops');
			}),
		}));

		const sparse = table.toSparse({
			id: '1',
			first_name: 'Alice',
			created_at: 100,
			updated_at: 200,
		} as any);

		expect(sparse).toHaveProperty('first_name', 'Alice');
		expect(sparse).not.toHaveProperty('bad_field');
	});

	it('should set derived flag on field metadata', () => {
		const table = Database.table('person_d10', (schema) => ({
			id: schema.primaryKey(),
			first_name: schema.string(),
			name: schema.string().derived((data) => data.first_name),
		}));

		expect((table._['name']._ as any)['derived']).toBe(true);
		expect((table._['first_name']._ as any)['derived']).toBeUndefined();
	});
});

// FK-derived fields should NOT appear in Entity type
const BOOK_WITH_FK_DERIVED = Database.table('book_fk', (schema) => ({
	title: schema.string().searchable(),
	author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
	author_name: schema
		.string()
		.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
}));
type BookWithFkDerived = Database.Entity<typeof BOOK_WITH_FK_DERIVED>;

// Entity should have title, author_id, auto-id, timestamps — but NOT author_name
assertType<BookWithFkDerived>(
	{} as {
		readonly id: string;
		title: string;
		author_id: string;
		readonly created_at: number;
		readonly updated_at: number;
	},
);

describe('Schema: FK-derived fields', () => {
	it('should store derived_foreign_keys metadata on the field', () => {
		const table = Database.table('book_fk1', (schema) => ({
			title: schema.string(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
			author_name: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
		}));

		expect((table._['author_name']._ as any)['derived']).toBe(true);
		expect((table._['author_name']._ as any)['derived_foreign_keys']).toEqual([
			'author_id',
		]);
	});

	it('should automatically include FK-derived fields in searchable_fields', () => {
		const table = Database.table('book_fk2', (schema) => ({
			title: schema.string(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
			author_name: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
		}));

		expect(table.config.searchable_fields).toContain('author_name');
	});

	it('should include FK-derived fields in the search schema', () => {
		const table = Database.table('book_fk3', (schema) => ({
			title: schema.string(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
			author_name: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
		}));

		expect(table.config.index_schema).toHaveProperty('author_name', 'string');
	});

	it('should auto-create an index on FK columns used by derived fields', () => {
		// Cascade reindex queries `WHERE author_id = ?` on every write to the
		// referenced table — without an index that is a full-table scan
		const table = Database.table('book_fk_idx', (schema) => ({
			title: schema.string(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
			author_name: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
		}));

		expect(table.config.indexes).toContainEqual({
			name: 'idx_book_fk_idx_author_id',
			table: 'book_fk_idx',
			columns: [{ column: 'author_id', direction: 'ASC' }],
			unique: false,
		});
	});

	it('should create only one index when multiple derived fields share an FK dependency', () => {
		const table = Database.table('book_fk_idx2', (schema) => ({
			title: schema.string(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
			author_name: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
			author_email: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.email ?? ''),
		}));

		const author_indexes = table.config.indexes.filter(
			(index) => index.columns[0]?.column === 'author_id',
		);
		expect(author_indexes).toHaveLength(1);
	});

	it('should NOT auto-index FK columns that no derived field depends on', () => {
		const table = Database.table('book_fk_idx3', (schema) => ({
			title: schema.string(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
		}));

		expect(
			table.config.indexes.some((index) => index.columns[0]?.column === 'author_id'),
		).toBe(false);
	});

	it('should NOT include FK-derived fields in table_definition', () => {
		const table = Database.table('book_fk4', (schema) => ({
			title: schema.string(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
			author_name: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
		}));

		expect(table.config.table_definition).not.toHaveProperty('author_name');
		expect(table.config.table_definition).toHaveProperty('title');
		expect(table.config.table_definition).toHaveProperty('author_id');
	});

	it('should store derived_fields config with FK dependencies', () => {
		const table = Database.table('book_fk5', (schema) => ({
			title: schema.string(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
			author_name: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
		}));

		expect(table.config.derived_fields).toEqual({
			author_name: { foreign_keys: ['author_id'] },
		});
	});

	it('should NOT compute FK-derived fields in toSparse', () => {
		const table = Database.table('book_fk6', (schema) => ({
			title: schema.string().searchable(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
			author_name: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
		}));

		const sparse = table.toSparse({
			id: '1',
			title: 'Test Book',
			author_id: 'author-1',
			created_at: 100,
			updated_at: 200,
		} as any);

		// FK-derived field should NOT be computed by toSparse (db.server handles it)
		expect(sparse).not.toHaveProperty('author_name');
		expect(sparse).toHaveProperty('title', 'Test Book');
	});

	it('should still compute same-table derived fields in toSparse', () => {
		const table = Database.table('book_fk7', (schema) => ({
			title: schema.string().searchable(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
			title_upper: schema.string().derived((data) => data.title.toUpperCase()),
			author_name: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
		}));

		const sparse = table.toSparse({
			id: '1',
			title: 'Test Book',
			author_id: 'author-1',
			created_at: 100,
			updated_at: 200,
		} as any);

		expect(sparse).toHaveProperty('title_upper', 'TEST BOOK');
		expect(sparse).not.toHaveProperty('author_name');
	});

	it('should NOT include FK-derived fields in form field props', () => {
		const table = Database.table('book_fk8', (schema) => ({
			title: schema.string(),
			author_id: schema.foreignKey({ type: 'string', table: 'authors', column: 'id' }),
			author_name: schema
				.string()
				.derived(['author_id'], (data, refs) => refs.author_id?.name ?? 'Unknown'),
		}));

		expect(table.form.field).not.toHaveProperty('author_name');
		expect(table.form.field).toHaveProperty('title');
	});

	it('should throw if FK dep references a non-FK field', () => {
		expect(() =>
			Database.table('book_fk9', (schema) => ({
				title: schema.string(),
				author_name: schema
					.string()
					.derived(['title'], (data, refs) => refs.title?.name ?? 'Unknown'),
			})),
		).toThrow(/not a foreign key field/);
	});

	it('should support multiple FK dependencies', () => {
		const table = Database.table('review_fk', (schema) => ({
			book_id: schema.foreignKey({ type: 'string', table: 'books', column: 'id' }),
			reviewer_id: schema.foreignKey({ type: 'string', table: 'users', column: 'id' }),
			summary: schema
				.string()
				.derived(
					['book_id', 'reviewer_id'],
					(data, refs) => `${refs.reviewer_id?.name} reviewed ${refs.book_id?.title}`,
				),
		}));

		expect(table.config.derived_fields).toEqual({
			summary: { foreign_keys: ['book_id', 'reviewer_id'] },
		});
		expect((table._['summary']._ as any)['derived_foreign_keys']).toEqual([
			'book_id',
			'reviewer_id',
		]);
	});

	it('should support number FK-derived fields', () => {
		const table = Database.table('item_fk', (schema) => ({
			category_id: schema.foreignKey({
				type: 'string',
				table: 'categories',
				column: 'id',
			}),
			category_priority: schema
				.number()
				.derived(['category_id'], (data, refs) => refs.category_id?.priority ?? 0),
		}));

		expect((table._['category_priority']._ as any)['derived']).toBe(true);
		expect(table.config.index_schema).toHaveProperty('category_priority', 'number');
	});
});

// ── Regression tests: storage + validation fixes ────────────────────────────

describe('non-scalar field storage', () => {
	it('gives object/array/vector/geopoint fields JSON text columns of their own', () => {
		const table = Database.table('storage_test', (schema) => ({
			name: schema.string(),
			address: schema.object({ city: schema.string() }),
			tags: schema.array(schema.string()),
			embedding: schema.vector(3),
			location: schema.geopoint(),
		}));
		expect(table.config.table_definition).toHaveProperty('name', 'TEXT NOT NULL');
		for (const field of ['address', 'tags', 'embedding', 'location']) {
			// Nullable (addable to a populated table) and guarded by json_valid
			expect(table.config.table_definition).toHaveProperty(
				field,
				`TEXT CHECK (json_valid("${field}"))`,
			);
		}
		expect(table.config.json_fields).toEqual([
			'address',
			'tags',
			'embedding',
			'location',
		]);
	});
});

describe('array validation', () => {
	it('enforces length constraints declared on the array itself', () => {
		const table = Database.table('array_len', (schema) => ({
			tags: schema.array(schema.string()).min(2).max(3),
		}));
		const base = { id: 'a', created_at: 1, updated_at: 1 };
		expect(() => table.parse({ ...base, tags: ['one'] })).toThrow(/between 2 and 3/);
		expect(() => table.parse({ ...base, tags: ['1', '2', '3', '4'] })).toThrow(
			/at most 3|between 2 and 3/,
		);
		expect(() => table.parse({ ...base, tags: ['one', 'two'] })).not.toThrow();
	});

	it('does not misread item-level numeric bounds as array length constraints', () => {
		const table = Database.table('array_items', (schema) => ({
			nums: schema.array(schema.number().min(5).max(10)),
		}));
		const base = { id: 'a', created_at: 1, updated_at: 1 };
		// 2 items, each within [5, 10] — valid even though 2 < 5
		expect(() => table.parse({ ...base, nums: [7, 8] })).not.toThrow();
		// item out of range must still fail
		expect(() => table.parse({ ...base, nums: [3] })).toThrow();
	});
});

describe('searchable arrays', () => {
	it('includes searchable array fields in searchable_fields and toSparse output', () => {
		const table = Database.table('searchable_array', (schema) => ({
			title: schema.string().searchable(),
			tags: schema.array(schema.string()).searchable(),
		}));
		expect(table.config.searchable_fields).toContain('tags');
		expect(table.config.index_schema).toHaveProperty('tags', 'string[]');
		const sparse = table.toSparse({
			id: 'a',
			title: 'hello',
			tags: ['x', 'y'],
			created_at: 1,
			updated_at: 1,
		} as any);
		expect((sparse as any).tags).toEqual(['x', 'y']);
	});

	it('declares an enum item array as `enum[]` in the index schema', () => {
		const table = Database.table('searchable_enum_array', (schema) => ({
			title: schema.string().searchable(),
			label_ids: schema.array(schema.enum(['l_red', 'l_green'])).searchable(),
		}));
		expect(table.config.searchable_fields).toContain('label_ids');
		expect(table.config.index_schema).toHaveProperty('label_ids', 'enum[]');
		// Arrays live in the internal `json` overflow column, never their own column
		// Its own JSON column, but never term-indexed (see index_schema above)
		expect(table.config.table_definition).toHaveProperty('label_ids');
		const sparse = table.toSparse({
			id: 'a',
			title: 'hello',
			label_ids: ['l_red', 'l_green'],
			created_at: 1,
			updated_at: 1,
		} as any);
		expect((sparse as any).label_ids).toEqual(['l_red', 'l_green']);
	});

	it('keeps an enum array out of the index schema when not marked searchable', () => {
		const table = Database.table('unsearchable_enum_array', (schema) => ({
			title: schema.string().searchable(),
			label_ids: schema.array(schema.enum(['l_red', 'l_green'])),
		}));
		expect(table.config.searchable_fields).not.toContain('label_ids');
		expect(table.config.index_schema).not.toHaveProperty('label_ids');
	});

	it('ignores .searchable() on an array of an unsupported item type', () => {
		const table = Database.table('searchable_object_array', (schema) => ({
			rows: schema.array(schema.object({ city: schema.string() })).searchable(),
		}));
		expect(table.config.searchable_fields).not.toContain('rows');
		expect(table.config.index_schema).not.toHaveProperty('rows');
	});

	it('parses and validates enum array items against the declared options', () => {
		const table = Database.table('enum_array_parse', (schema) => ({
			label_ids: schema.array(schema.enum(['l_red', 'l_green'])),
		}));
		const parsed = table.parse({
			id: 'a',
			label_ids: ['l_red'],
			created_at: 1,
			updated_at: 1,
		} as any) as any;
		expect(parsed.label_ids).toEqual(['l_red']);
		expect(() =>
			table.parse({
				id: 'a',
				label_ids: ['nope'],
				created_at: 1,
				updated_at: 1,
			} as any),
		).toThrow();
	});
});

describe('field defaults', () => {
	it('applies .default() when the field is omitted', () => {
		const table = Database.table('with_default', (schema) => ({
			status: schema.string().default('active'),
			count: schema.number().default(0),
		}));
		const parsed = table.parse({ id: 'a', created_at: 1, updated_at: 1 }) as any;
		expect(parsed.status).toBe('active');
		expect(parsed.count).toBe(0);
	});

	it('applies .default() on optional fields and keeps provided values', () => {
		const table = Database.table('with_optional_default', (schema) => ({
			status: schema.string().optional().default('active'),
		}));
		expect((table.parse({ id: 'a', created_at: 1, updated_at: 1 }) as any).status).toBe(
			'active',
		);
		expect(
			(table.parse({ id: 'a', status: 'archived', created_at: 1, updated_at: 1 }) as any)
				.status,
		).toBe('archived');
	});

	it('does not apply a default for an explicit null on an optional field', () => {
		const table = Database.table('null_no_default', (schema) => ({
			status: schema.string().optional().default('active'),
		}));
		const parsed = table.parse({
			id: 'a',
			status: null,
			created_at: 1,
			updated_at: 1,
		}) as any;
		expect(parsed.status).toBeUndefined();
	});
});

describe('readonly fields', () => {
	it('collects readonly fields into config.readonly_fields', () => {
		const table = Database.table('with_readonly', (schema) => ({
			owner_id: schema.string().readonly(),
			name: schema.string(),
		}));
		expect(table.config.readonly_fields).toEqual(['owner_id']);
	});
});

describe('Schema: form field props', () => {
	const table = Database.table('form_props_person', (schema) => ({
		id: schema.primaryKey(),
		name: schema.string().min(1).max(100).label('Full name').placeholder('Jane Doe'),
		email: schema.string().email().optional(),
		bio: schema.string().textarea().optional(),
		website: schema.string().url().description('Include the https://').optional(),
		relationship: schema.enum(['parent', 'aunt-uncle']).optional(),
		is_public: schema.boolean().default(false),
		tags: schema.array(schema.string()).optional(),
		scores: schema.array(schema.number()).min(1).max(3),
		address: schema
			.object({ city: schema.string(), zip: schema.string().optional() })
			.optional(),
	}));
	const field = table.form.field as Record<string, any>;

	it('should use the field name (without []) as the key and name for array fields', () => {
		expect(field).toHaveProperty('tags');
		expect(field).not.toHaveProperty('tags[]');
		expect(field.tags.name).toBe('tags');
	});

	it('should mark array fields as multiple', () => {
		expect(field.tags.multiple).toBe(true);
		expect(field.scores.multiple).toBe(true);
		expect(field.name.multiple).toBeUndefined();
	});

	it('should derive required for arrays from the array field itself', () => {
		expect(field.tags.required).toBe(false); // .optional() array
		expect(field.scores.required).toBe(true);
	});

	it('should mark fields with a .default() as not required', () => {
		expect(field.is_public.required).toBe(false);
	});

	it('should not require fields nested inside an optional object', () => {
		expect(field['address.city'].required).toBe(false);
		expect(field['address.zip'].required).toBe(false);
	});

	it('should emit type textarea for .textarea() without a format', () => {
		expect(field.bio.type).toBe('textarea');
	});

	it('should auto-derive a label from the field name when .label() is not used', () => {
		expect(field.email.label).toBe('Email');
		expect(field.is_public.label).toBe('Is Public');
		expect(field['address.city'].label).toBe('City');
	});

	it('should use the explicit label and placeholder when provided', () => {
		expect(field.name.label).toBe('Full name');
		expect(field.name.placeholder).toBe('Jane Doe');
	});

	it('should emit description text from .description()', () => {
		expect(field.website.description).toBe('Include the https://');
		expect(field.email.description).toBeUndefined();
	});

	it('should emit enum options as { value, label } pairs', () => {
		expect(field.relationship.options).toEqual([
			{ value: 'parent', label: 'Parent' },
			{ value: 'aunt-uncle', label: 'Aunt Uncle' },
		]);
	});

	it('should map string formats to input types', () => {
		expect(field.email.type).toBe('email');
		expect(field.website.type).toBe('url');
	});

	it('should mark optional non-defaulted booleans as tristate', () => {
		const booleans = Database.table('form_props_booleans', (schema) => ({
			id: schema.primaryKey(),
			answered: schema.boolean(),
			maybe: schema.boolean().optional(),
			opted_in: schema.boolean().default(true),
		}));
		const props = booleans.form.field as Record<string, any>;
		expect(props.maybe.tristate).toBe(true);
		expect(props.maybe.default_checked).toBeUndefined();
		expect(props.opted_in.tristate).toBeUndefined();
		expect(props.opted_in.default_checked).toBe(true);
		expect(props.answered.tristate).toBeUndefined();
		expect(props.answered.default_checked).toBeUndefined();
		expect(props.answered.required).toBe(true);
		// Defaulted booleans resolve empty input to the default
		expect(props.opted_in.parse(undefined)).toBe(true);
	});

	it('should accept enum options as { value, label } pairs', () => {
		const labeled = Database.table('form_props_enum_labels', (schema) => ({
			id: schema.primaryKey(),
			relationship: schema.enum([
				{ value: 'aunt-uncle', label: 'Aunt/Uncle' },
				{ value: 'parent', label: 'Parent' },
			]),
		}));
		const labeled_field = labeled.form.field as Record<string, any>;
		expect(labeled_field.relationship.options).toEqual([
			{ value: 'aunt-uncle', label: 'Aunt/Uncle' },
			{ value: 'parent', label: 'Parent' },
		]);
		// Validation still works against the values
		expect(labeled_field.relationship.parse('parent')).toBe('parent');
		expect(() => labeled_field.relationship.parse('nope')).toThrowError();
		// Entity type/value union still derives from the values
		assertType<'aunt-uncle' | 'parent'>(
			undefined as unknown as Database.Entity<typeof labeled>['relationship'],
		);
	});
});

describe('Schema: form field parse()', () => {
	const table = Database.table('form_parse_person', (schema) => ({
		id: schema.primaryKey(),
		name: schema.string().min(1).label('Full name'),
		email: schema.string().email().optional(),
		scores: schema.array(schema.number()).min(1).max(3),
		is_public: schema.boolean().default(false),
	}));
	const field = table.form.field as Record<string, any>;

	it('should return the parsed value', () => {
		expect(field.name.parse('Alice')).toBe('Alice');
		expect(field.email.parse('a@b.co')).toBe('a@b.co');
	});

	it('should treat empty values on optional fields as undefined', () => {
		expect(field.email.parse('')).toBeUndefined();
		expect(field.email.parse(null)).toBeUndefined();
		expect(field.email.parse(undefined)).toBeUndefined();
	});

	it('should throw a friendly required message for empty required fields', () => {
		expect(() => field.name.parse('')).toThrowError('Full name is required');
		expect(() => field.name.parse(undefined)).toThrowError('Full name is required');
	});

	it('should throw a friendly message (not a JSON dump) for invalid values', () => {
		try {
			field.email.parse('not-an-email');
			expect.unreachable();
		} catch (error) {
			const message = (error as Error).message;
			expect(message).not.toContain('{');
			expect(message.toLowerCase()).toContain('email');
		}
	});

	it('should resolve empty input on defaulted fields to the default value', () => {
		expect(field.is_public.parse(undefined)).toBe(false);
		expect(field.is_public.parse('')).toBe(false);
		expect(field.is_public.parse(null)).toBe(false);
		expect(field.is_public.parse(true)).toBe(true);
	});

	it('should validate each item and the length constraints of array fields', () => {
		expect(field.scores.parse([1, 2])).toEqual([1, 2]);
		expect(() => field.scores.parse([])).toThrowError('Scores is required');
		expect(() => field.scores.parse([1, 2, 3, 4])).toThrowError(
			'Scores must have at most 3 items',
		);
		expect(() => field.scores.parse(['nope'])).toThrowError();
	});
});

describe('Schema: form.schema (Standard Schema)', () => {
	const table = Database.table('form_schema_person', (schema) => ({
		id: schema.primaryKey(),
		name: schema.string().min(1),
		email: schema.string().email().optional(),
		locked: schema.string().readonly().optional(),
	}));

	it('should expose a standard schema v1 interface', () => {
		expect(table.form.schema['~standard'].version).toBe(1);
		expect(table.form.schema['~standard'].vendor).toBe('delightstack');
	});

	it('should return the value when the data is valid', () => {
		const result = table.form.schema['~standard'].validate({ name: 'Bob' }) as any;
		expect(result.issues).toBeUndefined();
		expect(result.value).toEqual({ name: 'Bob' });
	});

	it('should produce one issue per invalid field with the field name as the path', () => {
		const result = table.form.schema['~standard'].validate({
			email: 'nope',
		}) as any;
		expect(result.issues).toHaveLength(2);
		const paths = result.issues.map((issue: any) => issue.path.join('.'));
		expect(paths).toContain('name');
		expect(paths).toContain('email');
	});

	it('should not validate readonly fields', () => {
		const result = table.form.schema['~standard'].validate({
			name: 'Bob',
			locked: 123,
		}) as any;
		expect(result.issues).toBeUndefined();
	});

	it('should not validate the primary key', () => {
		const result = table.form.schema['~standard'].validate({ name: 'Bob' }) as any;
		expect(result.issues).toBeUndefined();
	});

	it('should resolve dot-notation paths against nested entity values', () => {
		const nested = Database.table('form_schema_nested', (schema) => ({
			id: schema.primaryKey(),
			address: schema.object({
				city: schema.string(),
				zip: schema.string().optional(),
			}),
		}));
		const validate = nested.form.schema['~standard'].validate;
		// Nested shape (an entity's value)
		expect(
			(validate({ address: { city: 'Springfield' } }) as any).issues,
		).toBeUndefined();
		// Flat shape (a Form data record keyed by field name)
		expect((validate({ 'address.city': 'Springfield' }) as any).issues).toBeUndefined();
		// Missing required nested field reports the dot-notation path
		const bad = validate({ address: {} }) as any;
		expect(bad.issues).toHaveLength(1);
		expect(bad.issues[0].path.join('.')).toBe('address.city');
	});
});

describe('Schema: string validators (startsWith/endsWith/includes)', () => {
	it('should accept strings that satisfy startsWith', () => {
		const table = Database.table('str_starts', (schema) => ({
			id: schema.primaryKey(),
			slug: schema.string().startsWith('post-'),
		}));
		const result = table.parse({ id: 'x', slug: 'post-hello' } as any);
		expect(result).toHaveProperty('slug', 'post-hello');
	});

	it('should reject strings that fail startsWith with a clear message', () => {
		const table = Database.table('str_starts_bad', (schema) => ({
			id: schema.primaryKey(),
			slug: schema.string().startsWith('post-'),
		}));
		expect(() => table.parse({ id: 'x', slug: 'hello' } as any)).toThrow(
			'Must start with "post-"',
		);
	});

	it('should accept strings that satisfy endsWith', () => {
		const table = Database.table('str_ends', (schema) => ({
			id: schema.primaryKey(),
			file: schema.string().endsWith('.png'),
		}));
		const result = table.parse({ id: 'x', file: 'logo.png' } as any);
		expect(result).toHaveProperty('file', 'logo.png');
	});

	it('should reject strings that fail endsWith with a clear message', () => {
		const table = Database.table('str_ends_bad', (schema) => ({
			id: schema.primaryKey(),
			file: schema.string().endsWith('.png'),
		}));
		expect(() => table.parse({ id: 'x', file: 'logo.jpg' } as any)).toThrow(
			'Must end with ".png"',
		);
	});

	it('should accept strings that satisfy includes', () => {
		const table = Database.table('str_includes', (schema) => ({
			id: schema.primaryKey(),
			handle: schema.string().includes('@'),
		}));
		const result = table.parse({ id: 'x', handle: 'a@b' } as any);
		expect(result).toHaveProperty('handle', 'a@b');
	});

	it('should reject strings that fail includes with a clear message', () => {
		const table = Database.table('str_includes_bad', (schema) => ({
			id: schema.primaryKey(),
			handle: schema.string().includes('@'),
		}));
		expect(() => table.parse({ id: 'x', handle: 'ab' } as any)).toThrow(
			'Must include "@"',
		);
	});

	it('should store the constraints on the field definition', () => {
		const table = Database.table('str_constraint_defs', (schema) => ({
			id: schema.primaryKey(),
			a: schema.string().startsWith('a').endsWith('z').includes('m'),
		}));
		const field = table._['a']._ as any;
		expect(field.starts_with).toBe('a');
		expect(field.ends_with).toBe('z');
		expect(field.includes).toBe('m');
	});
});

describe('Schema: string transforms (trim/toLowerCase/toUpperCase/normalize)', () => {
	it('should trim the value during parse and persist the trimmed result', () => {
		const table = Database.table('str_trim', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().trim(),
		}));
		const result = table.parse({ id: 'x', name: '  hello  ' } as any);
		expect(result).toHaveProperty('name', 'hello');
	});

	it('should run transforms BEFORE validators (.trim().min(1) rejects whitespace-only)', () => {
		const table = Database.table('str_trim_min', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().trim().min(1),
		}));
		expect(() => table.parse({ id: 'x', name: '  ' } as any)).toThrow(
			'Must be at least 1 character',
		);
		const result = table.parse({ id: 'x', name: ' a ' } as any);
		expect(result).toHaveProperty('name', 'a');
	});

	it('should lowercase the value during parse', () => {
		const table = Database.table('str_lower', (schema) => ({
			id: schema.primaryKey(),
			email: schema.string().toLowerCase(),
		}));
		const result = table.parse({ id: 'x', email: 'Foo@Bar.COM' } as any);
		expect(result).toHaveProperty('email', 'foo@bar.com');
	});

	it('should uppercase the value during parse', () => {
		const table = Database.table('str_upper', (schema) => ({
			id: schema.primaryKey(),
			code: schema.string().toUpperCase(),
		}));
		const result = table.parse({ id: 'x', code: 'abc' } as any);
		expect(result).toHaveProperty('code', 'ABC');
	});

	it('should normalize the value during parse (default NFC)', () => {
		const table = Database.table('str_norm', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().normalize(),
		}));
		// 'e' + combining acute accent (NFD input) should normalize to the composed char
		const result = table.parse({ id: 'x', name: 'e\u0301' } as any);
		expect(result).toHaveProperty('name', '\u00e9');
	});

	it('should normalize to an explicit form (NFD decomposes)', () => {
		const table = Database.table('str_norm_nfd', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().normalize('NFD'),
		}));
		const result = table.parse({ id: 'x', name: '\u00e9' } as any);
		expect(result).toHaveProperty('name', 'e\u0301');
	});

	it('should apply transforms in declaration order', () => {
		const table = Database.table('str_transform_order', (schema) => ({
			id: schema.primaryKey(),
			code: schema.string().trim().toUpperCase(),
		}));
		const result = table.parse({ id: 'x', code: '  abc  ' } as any);
		expect(result).toHaveProperty('code', 'ABC');
		const field = table._['code']._ as any;
		expect(field.transforms).toEqual([{ type: 'trim' }, { type: 'uppercase' }]);
	});

	it('should run transforms before startsWith/endsWith/includes validators', () => {
		const table = Database.table('str_transform_validators', (schema) => ({
			id: schema.primaryKey(),
			slug: schema.string().trim().toLowerCase().startsWith('post-'),
		}));
		const result = table.parse({ id: 'x', slug: '  POST-Hello ' } as any);
		expect(result).toHaveProperty('slug', 'post-hello');
	});

	it('should run .check() AFTER transforms (check sees the transformed value)', () => {
		const seen: string[] = [];
		const table = Database.table('str_transform_check', (schema) => ({
			id: schema.primaryKey(),
			name: schema
				.string()
				.trim()
				.toLowerCase()
				.check((value) => {
					seen.push(value);
					if (value === 'forbidden') return 'That name is forbidden';
				}),
		}));
		const result = table.parse({ id: 'x', name: '  Hello ' } as any);
		expect(result).toHaveProperty('name', 'hello');
		expect(seen).toContain('hello');
		expect(() => table.parse({ id: 'x', name: '  FORBIDDEN ' } as any)).toThrow(
			'That name is forbidden',
		);
	});

	it('should apply defaults without running transforms (zod v4 short-circuit)', () => {
		const table = Database.table('str_default_transform', (schema) => ({
			id: schema.primaryKey(),
			name: schema.string().trim().default('  keep  '),
		}));
		const result = table.parse({ id: 'x' } as any);
		// Defaults short-circuit the pipeline (matching zod v4) — returned as-is
		expect(result).toHaveProperty('name', '  keep  ');
	});
});

describe('Schema: number validators (gt/lt/step)', () => {
	it('should accept values strictly greater than gt', () => {
		const table = Database.table('num_gt', (schema) => ({
			id: schema.primaryKey(),
			price: schema.number().gt(0),
		}));
		const result = table.parse({ id: 'x', price: 0.01 } as any);
		expect(result).toHaveProperty('price', 0.01);
	});

	it('should reject the gt bound itself (exclusive, unlike min)', () => {
		const table = Database.table('num_gt_bad', (schema) => ({
			id: schema.primaryKey(),
			price: schema.number().gt(0),
		}));
		expect(() => table.parse({ id: 'x', price: 0 } as any)).toThrow(
			'Must be greater than 0',
		);
		expect(() => table.parse({ id: 'x', price: -1 } as any)).toThrow(
			'Must be greater than 0',
		);
	});

	it('should accept values strictly less than lt', () => {
		const table = Database.table('num_lt', (schema) => ({
			id: schema.primaryKey(),
			discount: schema.number().lt(100),
		}));
		const result = table.parse({ id: 'x', discount: 99.999 } as any);
		expect(result).toHaveProperty('discount', 99.999);
	});

	it('should reject the lt bound itself (exclusive, unlike max)', () => {
		const table = Database.table('num_lt_bad', (schema) => ({
			id: schema.primaryKey(),
			discount: schema.number().lt(100),
		}));
		expect(() => table.parse({ id: 'x', discount: 100 } as any)).toThrow(
			'Must be less than 100',
		);
	});

	it('should keep min/max inclusive while gt/lt stay exclusive', () => {
		const inclusive = Database.table('num_inclusive', (schema) => ({
			id: schema.primaryKey(),
			n: schema.number().min(0).max(10),
		}));
		expect(inclusive.parse({ id: 'x', n: 0 } as any)).toHaveProperty('n', 0);
		expect(inclusive.parse({ id: 'x', n: 10 } as any)).toHaveProperty('n', 10);

		const exclusive = Database.table('num_exclusive', (schema) => ({
			id: schema.primaryKey(),
			n: schema.number().gt(0).lt(10),
		}));
		expect(() => exclusive.parse({ id: 'x', n: 0 } as any)).toThrow();
		expect(() => exclusive.parse({ id: 'x', n: 10 } as any)).toThrow();
		expect(exclusive.parse({ id: 'x', n: 5 } as any)).toHaveProperty('n', 5);
	});

	it('should validate divisibility via step with float tolerance', () => {
		const table = Database.table('num_step', (schema) => ({
			id: schema.primaryKey(),
			price: schema.number().step(0.01),
		}));
		// 19.99 % 0.01 !== 0 in raw floats — the decimal-aware check must accept it
		expect(table.parse({ id: 'x', price: 19.99 } as any)).toHaveProperty('price', 19.99);
		expect(table.parse({ id: 'x', price: 100 } as any)).toHaveProperty('price', 100);
		expect(() => table.parse({ id: 'x', price: 19.995 } as any)).toThrow(
			'Must be a multiple of 0.01',
		);
	});

	it('should validate integer steps', () => {
		const table = Database.table('num_step_int', (schema) => ({
			id: schema.primaryKey(),
			qty: schema.number().step(5),
		}));
		expect(table.parse({ id: 'x', qty: 15 } as any)).toHaveProperty('qty', 15);
		expect(() => table.parse({ id: 'x', qty: 7 } as any)).toThrow(
			'Must be a multiple of 5',
		);
	});

	it('should still store step on the field for form inputs', () => {
		const table = Database.table('num_step_attr', (schema) => ({
			id: schema.primaryKey(),
			price: schema.number().step(0.01),
		}));
		expect((table._['price']._ as any).step).toBe(0.01);
	});

	it('should store exclusive bounds on the field definition', () => {
		const table = Database.table('num_bounds_defs', (schema) => ({
			id: schema.primaryKey(),
			n: schema.number().gt(0).lt(10),
		}));
		const field = table._['n']._ as any;
		expect(field.exclusive_min).toBe(0);
		expect(field.exclusive_max).toBe(10);
	});
});

describe('Database.table() column limit', () => {
	/** `count` top-level string fields named f0, f1, ... */
	function strings(
		schema: Parameters<Parameters<typeof Database.table>[1]>[0],
		count: number,
	) {
		return Object.fromEntries(
			Array.from({ length: count }, (_, i) => [`f${i}`, schema.string()]),
		);
	}

	it('allows a table of exactly 100 columns', () => {
		// id + 95 fields + created_at + updated_at + json + _w = 100
		expect(() =>
			Database.table('wide_ok', (schema) => ({
				id: schema.primaryKey(),
				...strings(schema, 95),
			})),
		).not.toThrow();
	});

	it('throws at definition for a table over 100 columns, naming it and the count', () => {
		expect(() =>
			Database.table('too_wide', (schema) => ({
				id: schema.primaryKey(),
				...strings(schema, 96),
			})),
		).toThrow(/'too_wide' would need 101 columns \(101 real \+ 0 generated/);
	});

	it('counts the generated search columns too', () => {
		const child = (schema: Parameters<Parameters<typeof Database.table>[1]>[0]) =>
			schema.object(
				Object.fromEntries(
					Array.from({ length: 6 }, (_, i) => [`c${i}`, schema.string().searchable()]),
				),
			);
		// 1 + 90 + 1 (the object's own column) + 4 = 96 real columns
		expect(() =>
			Database.table('wide_plain', (schema) => ({
				id: schema.primaryKey(),
				...strings(schema, 90),
				address: schema.object({ c0: schema.string() }),
			})),
		).not.toThrow();
		// + 6 searchable child paths, each a generated column
		expect(() =>
			Database.table('wide_searchable', (schema) => ({
				id: schema.primaryKey(),
				...strings(schema, 90),
				address: child(schema),
			})),
		).toThrow(/would need 102 columns \(96 real \+ 6 generated search columns\)/);
	});
});
