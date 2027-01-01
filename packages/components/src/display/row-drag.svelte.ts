/**
 * Dragging a row of an outline: what `Tree` uses, and what a list of your own rows can. A mouse
 * picks a row up by moving it (or by holding it a moment), a finger by holding it, since moving a
 * finger scrolls the list; a grip needs no hold. The pressed row springs up into a copy that
 * follows the pointer (`RowDragLayer`), the other rows slide apart to show where it lands, and on
 * release it settles there. The data changes once, on drop. Escape, or letting go beside the list,
 * puts it back. With `copies`, holding Alt leaves the row where it is and drops a copy of it.
 *
 * In a tree the gap moves past every row, and resting on a section's middle goes inside it. With
 * `siblings` it moves among the rows around it only, each with all it holds.
 */
import { tick } from 'svelte';

const HOLD_MS = 240;
const MOUSE_SLOP_PX = 5;
const TOUCH_SLOP_PX = 8;
/** held over a closed section this long, it opens */
const OPEN_MS = 600;
/** near the list's top or bottom edge it scrolls */
const SCROLL_EDGE_PX = 36;
const SCROLL_STEP_PX = 9;
/** this far beside the list is off it: letting go there moves nothing */
const ASIDE_PX = 80;
/** how far a row leans sideways after the pointer: it is going up or down */
const LEAN_PX = 18;
export const SETTLE_MS = 280;
const SLIDE_MS = 200;
const SETTLE = 'cubic-bezier(0.2, 0.9, 0.25, 1)';

/** of a section's row, how far in "inside" starts, and where it is passed */
const INSIDE_FROM = 0.3;
const INSIDE_TO = 0.75;
/** a plain row is passed a little beyond its middle, so the gap doesn't flicker at it */
const PASS = 0.55;
/** between two rows of different depths: closer to one than this, the gap is at its depth */
const DEPTH_LEAN = 0.12;
/** pulled this far sideways, the gap is a level further out, or further in */
const LEVEL_PX = 20;

/** a row on screen, in order */
export interface DragRow {
	id: string;
	depth: number;
	/** the row it is nested in */
	parent?: string;
	/** other rows can go inside it */
	group?: boolean;
	/** its nested rows are showing */
	open?: boolean;
}

export interface DropSpot {
	target: string;
	position: 'before' | 'after' | 'inside';
}

/** what a drop would do; with a `problem` it can't be dropped there */
export interface DropOutcome {
	problem?: string;
}

export interface RowDragState<O extends DropOutcome> {
	id: string;
	/** a copy of the row, for `RowDragLayer` to show; `--depth` is how deep it is */
	copy: HTMLElement;
	/** the rows nested in it, which it takes along */
	holds: number;
	/** where the row was picked up, on the screen */
	box: { left: number; top: number; width: number; height: number };
	/** how far it has come */
	x: number;
	y: number;
	touch: boolean;
	/** the pointer has moved since the row was picked up */
	moved: boolean;
	/** Alt is held: a copy of the row is what lands */
	copying: boolean;
	/** where it would go; null: nowhere, or where it already is */
	spot: DropSpot | null;
	outcome: O | null;
	/** the section it would go into, or can't */
	over?: string;
	/** the gap between the rows, from the list's top */
	slot: { top: number; depth: number };
	/** let go: on its way to its place (or, with `away`, to a place out of sight) */
	landing?: { away: boolean };
}

export interface RowDragHost<O extends DropOutcome> {
	/** the list, which the gap is drawn in: a positioned element */
	list: () => HTMLElement | undefined;
	rows: () => DragRow[];
	/** a row's own element: the first child of one that also holds its nested rows */
	rowOf: (list: HTMLElement, id: string) => HTMLElement | null;
	/** rows move among the ones around them only */
	siblings?: boolean;
	/** Alt drops a copy */
	copies?: boolean;
	/** the rows that go with `id`: itself or the one it is nested in, and the others picked with it */
	along?: (id: string) => readonly string[];
	/** what each place would do, asked once per drag (and for its copy); null: it would change
	 * nothing */
	judge: (id: string, copying: boolean) => (spot: DropSpot) => O | null;
	/** show what a closed section holds; a promise when that has to load first */
	open?: (id: string) => void | Promise<void>;
	/** make the change. For a copy, the id of its row: without it, the first new row is taken */
	drop: (id: string, spot: DropSpot, copying: boolean) => string | void;
}

/** the list as it is without the drag */
interface Measured {
	/** the dragged row (or, of the ones that move, the one it is nested in), and where it is */
	row: DragRow;
	row_top: number;
	height: number;
	/** what the gap takes: one row, and the space to the next */
	pitch: number;
	/** what stays, in order, and how many of them come before the dragged row */
	units: Unit[];
	home: number;
	/** each row that moves with all nested in it: the units before it, and the room it leaves */
	blocks: { before: number; span: number; dragged: boolean }[];
	/** the elements of those */
	moving: HTMLElement[];
	list_top: number;
}

/** what the gap moves past in one step: a row, or with `siblings` a row and all nested in it */
interface Unit {
	row: DragRow;
	top: number;
	size: number;
	elements: HTMLElement[];
}

/** Escape, or an undo, which would change the rows under the drag */
const cancels = (e: KeyboardEvent) =>
	e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z');

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export class RowDrag<O extends DropOutcome = DropOutcome> {
	state = $state.raw<RowDragState<O> | null>(null);
	#host: RowDragHost<O>;
	/** lets go of the press or drag under way */
	#release: (() => void) | null = null;
	/** ends the landing under way */
	#land: (() => void) | null = null;

	constructor(host: RowDragHost<O>) {
		this.#host = host;
	}

	/** a row is held: it moves with the pointer */
	get active(): boolean {
		return !!this.state && !this.state.landing;
	}

	press(event: PointerEvent, id: string, grip = false) {
		if (event.button !== 0 || !event.isPrimary) return;
		this.#release?.();
		this.#land?.();
		if (grip) event.preventDefault();
		const touch = event.pointerType === 'touch';
		const from = { x: event.clientX, y: event.clientY };
		let at = from;
		let alt = event.altKey;
		let frame = 0;
		let open_timer = 0;
		let gap: Gap<O> | undefined;

		const lift = () => {
			clearTimeout(hold);
			const list = this.#host.list();
			const row = list && this.#host.rowOf(list, id);
			if (this.state || !list || !row) return;
			gap = new Gap(this.#host, list, id);
			const { left, top } = row.parentElement!.getBoundingClientRect();
			this.state = {
				id,
				copy: copyOf(row),
				holds: gap.holds,
				box: { left, top, width: row.offsetWidth, height: row.offsetHeight },
				x: 0,
				y: 0,
				touch,
				moved: false,
				copying: false,
				spot: null,
				outcome: null,
				slot: gap.slot(),
			};
			if (touch) navigator.vibrate?.(8);
			frame = requestAnimationFrame(scroll);
		};
		const hold = window.setTimeout(lift, grip ? 0 : HOLD_MS);

		const place = () => {
			const was = this.state;
			if (!was || was.landing || !gap) return;
			const x = at.x - from.x;
			const y = at.y - from.y;
			const copying = alt && !!this.#host.copies;
			gap.copying = copying;
			const found = gap.moveTo(at.x, was.box.top + y + was.box.height / 2);
			if (!found) return end(false);
			if (found.over !== was.over) {
				clearTimeout(open_timer);
				const over = found.over;
				if (over && found.spot && this.#host.open)
					open_timer = window.setTimeout(() => {
						let opening: void | Promise<void>;
						void slideRows(this.#host, () => (opening = this.#host.open!(over)))
							.then(() => opening)
							.then(place);
					}, OPEN_MS);
			}
			this.state = {
				...was,
				x: LEAN_PX * Math.tanh(x / 120),
				y,
				moved: true,
				copying,
				over: undefined,
				...found,
			};
			setDepth(was.copy, found.slot.depth);
		};
		/** a long list scrolls while the row is held at its edge */
		const scroll = () => {
			frame = requestAnimationFrame(scroll);
			const list = scrollerOf(this.#host.list());
			if (!list || !this.state?.moved) return;
			const box = viewOf(list);
			const up = Math.max(0, box.top + SCROLL_EDGE_PX - at.y);
			const down = Math.max(0, at.y - (box.bottom - SCROLL_EDGE_PX));
			const step =
				Math.min(1, (down || up) / SCROLL_EDGE_PX) * SCROLL_STEP_PX * (down ? 1 : -1);
			const before = list.scrollTop;
			list.scrollTop += step;
			if (list.scrollTop !== before) place();
		};

		const move = (e: PointerEvent) => {
			if (e.pointerId !== event.pointerId) return;
			at = { x: e.clientX, y: e.clientY };
			alt = e.altKey;
			const far = Math.hypot(at.x - from.x, at.y - from.y);
			if (!this.state) {
				if (far <= (touch ? TOUCH_SLOP_PX : MOUSE_SLOP_PX)) return;
				// (a finger that moves before the hold is up is scrolling)
				if (touch && !grip) return end(false);
				lift();
			}
			// (a phone's sheet, which follows a finger too, listens after this and stays put)
			e.stopImmediatePropagation();
			// (held, not moved yet: letting go is still a click)
			if (this.state?.moved || far > 3) place();
		};
		const end = (drop: boolean) => {
			clearTimeout(hold);
			clearTimeout(open_timer);
			cancelAnimationFrame(frame);
			listening.abort();
			this.#release = null;
			const was = this.state;
			if (!was || !gap) return;
			if (was.moved) swallowClick();
			const spot = drop && was.moved && !was.outcome?.problem ? was.spot : null;
			void this.#settle(was, gap, spot);
		};

		const listening = new AbortController();
		const { signal } = listening;
		this.#release = () => end(false);
		window.addEventListener('pointermove', move, { signal, capture: true });
		window.addEventListener(
			'pointerup',
			(e) => e.pointerId === event.pointerId && end(true),
			{
				signal,
			},
		);
		window.addEventListener(
			'pointercancel',
			(e) => e.pointerId === event.pointerId && end(false),
			{
				signal,
			},
		);
		window.addEventListener('blur', () => end(false), { signal });
		window.addEventListener(
			'keydown',
			(e) => {
				if (!this.state || !cancels(e)) return;
				e.preventDefault();
				e.stopPropagation();
				end(false);
				window.addEventListener('pointerup', swallowClick, { once: true });
			},
			{ signal, capture: true },
		);
		// (pressed or let go without the pointer moving)
		const turn = (e: KeyboardEvent) => {
			if (e.key !== 'Alt' || !this.state || !this.#host.copies) return;
			// (on Windows it would take the keys to the browser's menu)
			e.preventDefault();
			alt = e.type === 'keydown';
			if (this.state.moved) place();
		};
		window.addEventListener('keydown', turn, { signal, capture: true });
		window.addEventListener('keyup', turn, { signal, capture: true });
		// a finger held still long enough opens the row's menu, as before; one that has moved the
		// row is dragging
		window.addEventListener(
			'contextmenu',
			(e) => {
				if (!this.state?.moved) return end(false);
				e.preventDefault();
				e.stopImmediatePropagation();
			},
			{ signal, capture: true },
		);
	}

	/** for the list: a finger that has picked a row up moves it, and the list stays put */
	holdScroll = (list: HTMLElement) => {
		const hold = (e: TouchEvent) => {
			if (this.active && e.cancelable) e.preventDefault();
		};
		list.addEventListener('touchmove', hold, { passive: false });
		return () => list.removeEventListener('touchmove', hold);
	};

	/** let go without moving anything (the list is going away) */
	cancel() {
		this.#release?.();
		this.#land?.();
	}

	/** the change, and everything sliding from where it is on the screen to where it belongs */
	async #settle(was: RowDragState<O>, gap: Gap<O>, spot: DropSpot | null) {
		const known = new Set(was.copying ? this.#host.rows().map((r) => r.id) : []);
		let made: string | void;
		const landsOn = () =>
			was.copying
				? (made ?? this.#host.rows().find((r) => !known.has(r.id))?.id)
				: was.id;
		const row = () => {
			const list = this.#host.list();
			const id = landsOn();
			return list && id !== undefined ? this.#host.rowOf(list, id) : null;
		};
		let hidden: HTMLElement | null = null;
		let timer = 0;
		const done = () => {
			clearTimeout(timer);
			this.#land = null;
			this.state = null;
			if (hidden) hidden.style.opacity = '';
		};
		this.#land = done;
		this.state = {
			...was,
			spot: null,
			outcome: null,
			over: undefined,
			landing: { away: false },
		};
		await slideRows(
			this.#host,
			() => {
				gap.close();
				if (spot) made = this.#host.drop(was.id, spot, was.copying);
			},
			landsOn,
		);
		// (another press has ended this landing already)
		if (this.#land !== done) return;
		const id = landsOn();
		const depth = this.#host.rows().find((r) => r.id === id)?.depth;
		if (depth !== undefined) setDepth(was.copy, depth);
		hidden = row();
		if (reducedMotion()) return done();
		if (!hidden) {
			// it went into a section that is closed, or is a copy that wasn't dropped: it fades where
			// it was let go
			this.state = { ...this.state!, landing: { away: true } };
			timer = window.setTimeout(done, SETTLE_MS);
			return;
		}
		hidden.style.opacity = '0';
		const { left, top } = hidden.parentElement!.getBoundingClientRect();
		const scroller = scrollerOf(this.#host.list());
		const view = scroller && viewOf(scroller);
		this.state = {
			...this.state!,
			x: left - was.box.left,
			y: top - was.box.top,
			landing: { away: !!view && (top + was.box.height < view.top || top > view.bottom) },
		};
		timer = window.setTimeout(done, SETTLE_MS);
	}
}

interface Place {
	spot: DropSpot;
	depth: number;
}

/** the gap a dragged row leaves and moves: where it is, and the rows slid apart around it */
class Gap<O extends DropOutcome> {
	#host: RowDragHost<O>;
	#list: HTMLElement;
	#id: string;
	#copying = false;
	#judge: (spot: DropSpot) => O | null;
	/** the units before the gap; undefined: it is where the row came from */
	#at: number | undefined;
	/** between rows of different depths, the one it goes with; undefined: where it came from */
	#side: 'above' | 'below' | undefined;
	/** the pointer's x when the gap got to where it is: a pull sideways counts from there */
	#from_x: number | undefined;
	/** the rows slid or hidden */
	#touched = new Set<HTMLElement>();

	constructor(host: RowDragHost<O>, list: HTMLElement, id: string) {
		this.#host = host;
		this.#list = list;
		this.#id = id;
		this.#judge = host.judge(id, false);
	}

	/** a copy lands: the row stays, and the gap starts over */
	set copying(copying: boolean) {
		if (copying === this.#copying) return;
		this.#copying = copying;
		this.#judge = this.#host.judge(this.#id, copying);
		this.#at = this.#side = this.#from_x = undefined;
	}

	get holds(): number {
		return this.#measure()!.moving.length - 1;
	}

	slot(): RowDragState<O>['slot'] {
		const now = this.#measure()!;
		this.#slide(now);
		return { top: this.#top(now) - now.list_top, depth: now.row.depth };
	}

	/** every row back in its own place, at once */
	close() {
		for (const el of this.#touched) {
			el.style.transition = 'none';
			el.style.translate = '';
			el.style.scale = '';
			el.style.opacity = '';
		}
		// (or their own transition, which a press has, would take them there)
		void this.#list.offsetHeight;
		for (const el of this.#touched) el.style.transition = '';
		this.#touched.clear();
	}

	/** move the gap under a row whose middle is at `y`; undefined when the row is gone */
	moveTo(
		x: number,
		y: number,
	): Pick<RowDragState<O>, 'spot' | 'outcome' | 'over' | 'slot'> | undefined {
		const now = this.#measure();
		if (!now) return undefined;
		const { units, home, pitch, height, row } = now;
		const nothing = { spot: null, outcome: null };
		const slotAt = (depth: number) => ({ top: this.#top(now) - now.list_top, depth });

		const { left, right } = this.#list.getBoundingClientRect();
		if (x < left - ASIDE_PX || x > right + ASIDE_PX) {
			this.#at = this.#side = this.#from_x = undefined;
			this.#slide(now, !this.#copying);
			return { ...nothing, slot: slotAt(row.depth) };
		}

		let at = this.#at ?? home;
		const was_at = at;
		let off = y - (this.#top(now) + height / 2);
		const takes = (unit: Unit) => !this.#host.siblings && !!unit.row.group;
		const passes = (unit: Unit) => unit.size * (takes(unit) ? INSIDE_TO : PASS);
		while (off > 0 && units[at] && off > passes(units[at]!)) off -= units[at++]!.size;
		while (off < 0 && units[at - 1] && -off > passes(units[at - 1]!))
			off += units[--at]!.size;
		this.#at = at;
		if (at !== was_at) this.#from_x = x;
		const levels = Math.trunc((x - (this.#from_x ??= x)) / LEVEL_PX);
		if (at !== was_at) this.#side = off < 0 ? 'above' : 'below';
		else if (Math.abs(off) > (this.#side ? DEPTH_LEAN : INSIDE_FROM) * pitch)
			this.#side = off < 0 ? 'above' : 'below';

		const above = units[at - 1]?.row;
		const below = units[at]?.row;
		const next = off < 0 ? units[at - 1] : units[at];
		if (next && takes(next) && levels >= 0 && Math.abs(off) > INSIDE_FROM * next.size) {
			const spot: DropSpot = { target: next.row.id, position: 'inside' };
			const outcome = this.#judge(spot);
			if (outcome) {
				this.#slide(now);
				return { spot, outcome, over: next.row.id, slot: slotAt(next.row.depth + 1) };
			}
		}
		const at_home = at === home && !this.#copying;
		const found = this.#host.siblings
			? this.#beside(above, below, at_home)
			: this.#between(above, below, levels, at_home ? row : undefined);
		const outcome = found && this.#judge(found.spot);
		// (the gap a row leaves stays; a copy that has nowhere to go needs none)
		this.#slide(now, !!outcome || !this.#copying);
		if (!found || !outcome) return { ...nothing, slot: slotAt(row.depth) };
		return { spot: found.spot, outcome, slot: slotAt(found.depth) };
	}

	/** the place between two rows of one list */
	#beside(
		above: DragRow | undefined,
		below: DragRow | undefined,
		home: boolean,
	): Place | undefined {
		if (home && this.#side === undefined) return undefined;
		if (above)
			return { spot: { target: above.id, position: 'after' }, depth: above.depth };
		return (
			below && { spot: { target: below.id, position: 'before' }, depth: below.depth }
		);
	}

	/** the place between two rows of a tree, which can be at several levels: in the section over it,
	 * after it, or after any section that ends there. `home` is the row when it is where it was. */
	#between(
		above: DragRow | undefined,
		below: DragRow | undefined,
		levels: number,
		home: DragRow | undefined,
	): Place | undefined {
		if (!above || below?.parent === above.id)
			return (
				below && { spot: { target: below.id, position: 'before' }, depth: below.depth }
			);
		const rows = new Map(this.#host.rows().map((row) => [row.id, row]));
		// from the innermost out
		const places: Place[] = [];
		// (open with nothing in it: what it held is the row that moves)
		if (above.open)
			places.push({
				spot: { target: above.id, position: 'inside' },
				depth: above.depth + 1,
			});
		const out_to = below?.depth ?? 0;
		for (let at: DragRow | undefined = above; at && at.depth >= out_to; ) {
			places.push({ spot: { target: at.id, position: 'after' }, depth: at.depth });
			at = at.parent === undefined ? undefined : rows.get(at.parent);
		}
		let depth = above.depth;
		if (this.#side === 'below') depth = out_to;
		else if (home && this.#side === undefined) depth = home.depth;
		depth = Math.max(places.at(-1)!.depth, Math.min(places[0]!.depth, depth + levels));
		return places.find((place) => place.depth === depth);
	}

	/** the rows as they are without the drag (they are slid by `translate`, which the elements
	 * around them don't have) */
	#measure(): Measured | undefined {
		const rows = this.#host.rows();
		const row = rows.find((r) => r.id === this.#id);
		const el = row && this.#host.rowOf(this.#list, row.id);
		if (!row || !el) return undefined;
		const parents = new Map(rows.map((r) => [r.id, r.parent]));
		/** the row itself or one it is nested in, when that is in `ids` */
		const rootIn = (r: DragRow, ids: ReadonlySet<string>) => {
			for (let p: string | undefined = r.id; p !== undefined; p = parents.get(p))
				if (ids.has(p)) return p;
			return undefined;
		};
		const elementOf = (r: DragRow) => this.#host.rowOf(this.#list, r.id);
		const gap =
			parseFloat(getComputedStyle(el.parentElement!.parentElement!).rowGap) || 0;
		const roots = new Set(this.#host.along?.(row.id) ?? [row.id]);
		// (a row picked along with the one it is nested in goes with that one)
		const root = rootIn(row, roots);
		const anchor = rows.find((r) => r.id === root) ?? row;
		const units: Unit[] = [];
		const blocks: Measured['blocks'] = [];
		const moving: HTMLElement[] = [];
		let home = 0;
		for (const r of rows) {
			const own = elementOf(r);
			if (!own) continue;
			const box = own.parentElement!.getBoundingClientRect();
			if (!this.#copying && rootIn(r, roots)) {
				moving.push(own);
				if (!roots.has(r.id)) continue;
				const dragged = r.id === anchor.id;
				if (dragged) home = units.length;
				blocks.push({ before: units.length, span: box.height + gap, dragged });
				continue;
			}
			if (this.#host.siblings && r.parent !== anchor.parent) continue;
			const nested = this.#host.siblings
				? rows.filter((other) => rootIn(other, new Set([r.id])))
				: [r];
			units.push({
				row: r,
				top: box.top,
				size: (this.#host.siblings ? box.height : own.offsetHeight) + gap,
				elements: nested.flatMap((other) => elementOf(other) ?? []),
			});
			// a copy's gap starts under the row
			if (this.#copying && rootIn(r, new Set([anchor.id]))) home = units.length;
		}
		return {
			row: anchor,
			row_top: (elementOf(anchor) ?? el).parentElement!.getBoundingClientRect().top,
			height: el.offsetHeight,
			pitch: el.offsetHeight + gap,
			units,
			home,
			blocks,
			moving,
			list_top: this.#list.getBoundingClientRect().top,
		};
	}

	/** how far unit `i` is from its own place with the rows that move out of the list and no gap
	 * yet: what is above the dragged row closes up downwards, so the gap opens where that row was */
	#closed({ blocks }: Measured, i: number): number {
		const at = blocks.findIndex((block) => block.dragged);
		let by = 0;
		blocks.forEach((block, n) => {
			if (n < at && block.before > i) by += block.span;
			if (n >= at && block.before <= i) by -= block.span;
		});
		return by;
	}

	/** the gap's top on the screen */
	#top(now: Measured): number {
		const { units, home, row_top } = now;
		const at = this.#at ?? home;
		if (at === home && !this.#copying) return row_top;
		if (at < home || (this.#copying && units[at]))
			return units[at]!.top + this.#closed(now, at);
		const last = units[at - 1]!;
		return last.top + last.size + this.#closed(now, at - 1);
	}

	/** slide the rows apart around the gap; not `open`, back together */
	#slide(now: Measured, open = true) {
		const { units, home, pitch, moving } = now;
		const at = this.#at ?? home;
		const slides = reducedMotion()
			? 'none'
			: `translate ${SLIDE_MS}ms ${SETTLE}, scale ${SLIDE_MS}ms ${SETTLE}`;
		const starting = !this.#touched.size;
		for (const el of moving) {
			// (still there for a press that turns out to be a click)
			el.style.opacity = '0';
			el.style.translate = '';
			this.#touched.add(el);
		}
		units.forEach((unit, i) => {
			const by = this.#closed(now, i) + (open && i >= at ? pitch : 0);
			for (const el of unit.elements) {
				// (rows of a section that has just opened start where they belong)
				el.style.transition = starting || this.#touched.has(el) ? slides : 'none';
				el.style.translate = `0 ${by}px`;
				el.style.opacity = '';
				// (a row whose copy is out is still pressed)
				el.style.scale = 'none';
				this.#touched.add(el);
			}
		});
	}
}

/** make `change`, and slide every row from where it was on the screen to where it is then.
 * Rows that weren't there fade in. `apart`: the row that gets there by itself, if one does */
export async function slideRows<O extends DropOutcome>(
	{ list, rows, rowOf }: Pick<RowDragHost<O>, 'list' | 'rows' | 'rowOf'>,
	change: () => void,
	apart?: () => string | undefined,
): Promise<void> {
	// (the middle, which a row's press or lift doesn't move)
	const middles = () => {
		const el = list();
		const out = new Map<string, { row: HTMLElement; y: number }>();
		if (!el) return out;
		for (const { id } of rows()) {
			const row = rowOf(el, id);
			if (!row || row.style.opacity === '0') continue;
			const { top, height } = row.getBoundingClientRect();
			out.set(id, { row, y: top + height / 2 });
		}
		return out;
	};
	const still = reducedMotion();
	const before = still ? undefined : middles();
	change();
	await tick();
	if (!before) return;
	const apart_id = apart?.();
	for (const [id, { row }] of middles()) {
		for (const running of row.getAnimations())
			if (running.id === 'slide') running.cancel();
		if (id === apart_id) continue;
		const was = before.get(id);
		if (!was) {
			row.animate({ opacity: [0, 1] }, { duration: SLIDE_MS, easing: 'ease-out' });
			continue;
		}
		const { top, height } = row.getBoundingClientRect();
		const by = was.y - (top + height / 2);
		if (Math.abs(by) < 1) continue;
		row.animate(
			{ translate: [`0 ${by}px`, '0 0'] },
			{ id: 'slide', duration: SETTLE_MS, easing: SETTLE, composite: 'add' },
		);
	}
}

/** a row's likeness, in a likeness of what is around it (a list styles its rows by both), without
 * what other code finds rows by */
function copyOf(row: HTMLElement): HTMLElement {
	const copy = row.parentElement!.cloneNode(false) as HTMLElement;
	copy.append(row.cloneNode(true));
	for (const el of [copy, ...Array.from(copy.querySelectorAll('*'))]) {
		for (const { name } of Array.from(el.attributes))
			if (name === 'id' || name === 'role' || name.startsWith('data-'))
				el.removeAttribute(name);
	}
	// the press it was caught in
	copy.querySelectorAll('.ripple').forEach((el) => el.remove());
	copy.inert = true;
	return copy;
}

/** a row is indented by `--depth`, which it or what is around it has */
function setDepth(copy: HTMLElement, depth: number) {
	for (const el of [copy, copy.firstElementChild as HTMLElement])
		el.style.setProperty('--depth', String(depth));
}

/** the click a drag ends with is not a click on the row */
function swallowClick() {
	const swallow = (e: MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
	};
	window.addEventListener('click', swallow, { capture: true, once: true });
	setTimeout(() => window.removeEventListener('click', swallow, true), 0);
}

/** what scrolls the list: an element around it, or else the page */
function scrollerOf(el: HTMLElement | undefined): HTMLElement | null {
	for (let at = el?.parentElement; at; at = at.parentElement) {
		const { overflowY, position } = getComputedStyle(at);
		if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(overflowY)) return at;
		// (the page is behind it)
		if (position === 'fixed') return null;
	}
	return document.scrollingElement as HTMLElement | null;
}

/** the part of the screen it shows the list in */
function viewOf(scroller: HTMLElement): { top: number; bottom: number } {
	if (scroller === document.scrollingElement) return { top: 0, bottom: innerHeight };
	return scroller.getBoundingClientRect();
}
