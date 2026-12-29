/** A timestamp based on the epoch ms */
export type MetaDate = number;

/** A globally unique ID in the database that encodes a timestamp in it for chronological ordering */
export type MetaId = string;

/** Metadata added to most entities */
export interface Meta {
	/** The globally unique ID of the entity */
	id: MetaId;
	/** The ID of the user that created the entity */
	creator_id?: string;
	/** The timestamp when the entity was created */
	created_at: MetaDate;
	/** The ID of the user that laste updated the entity */
	updator_id?: string;
	/** The timestamp when the entity was last updated */
	updated_at: MetaDate;
}
