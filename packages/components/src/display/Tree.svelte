<script lang="ts" module>
	export interface TreeNode {
		/** Unique identifier for the node */
		id: string;
		/** Display text for the node */
		label: string;
		/** Icon component shown before the label */
		icon?: import('svelte').Component;
		/** Child nodes (presence makes this a branch node) */
		children?: TreeNode[];
		/** Whether this node is disabled (cannot be selected or expanded) */
		disabled?: boolean;
		/** Whether this node can be selected. When undefined, inherits from the tree's selectable prop. Set to false to make clicking expand/collapse instead. */
		selectable?: boolean;
		/** A node with no children: with `load_children`, it isn't offered as one to load. */
		leaf?: boolean;
		/** Whether this node can accept children via drag-and-drop (defaults to true if node has children array) */
		allow_children?: boolean;
		/** Arbitrary user data attached to the node (passed back in selection/drop callbacks) */
		data?: unknown;
	}

	export interface FlatTreeNode {
		/** Unique identifier for the node */
		id: string;
		/** The `id` of the parent node, or `null` for root-level nodes */
		parent_id: string | null;
		/** Display text for the node */
		label: string;
		/** Icon component shown before the label */
		icon?: import('svelte').Component;
		/** Whether this node is disabled (cannot be selected or expanded) */
		disabled?: boolean;
		/** Whether this node can be selected. When undefined, inherits from the tree's selectable prop. */
		selectable?: boolean;
		/** A node with no children: with `load_children`, it isn't offered as one to load. */
		leaf?: boolean;
		/** Arbitrary user data attached to the node (passed back in selection/drop callbacks) */
		data?: unknown;
	}

	/** Where a drag or a key puts nodes */
	export interface TreeDrop {
		/** The node that was dragged */
		node: TreeNode;
		/** Every node that moves, in order */
		nodes: TreeNode[];
		target: TreeNode;
		position: 'before' | 'after' | 'inside';
		/** The nodes stay, and copies of them go there (only with `drag_copies`) */
		copy: boolean;
	}
</script>

<script lang="ts">
	import { flushSync, setContext, tick, untrack, type Snippet } from 'svelte';
	import { ripple, tooltip } from '@delightstack/utilities';
	import RowDragLayer from './RowDragLayer.svelte';
	import {
		RowDrag,
		SETTLE_MS,
		slideRows,
		type DragRow,
		type DropSpot,
	} from './row-drag.svelte.js';
	import {
		applySelection,
		clearSelection,
		extendSelection,
		fromIDs,
		gestureOf,
		selectAll,
		type SelectionState,
	} from './selection.js';

	const propId = $props.id();

	let {
		/** Tree data — nested TreeNode[] or flat FlatTreeNode[] */
		data,

		/** Selected node IDs, bindable */
		selected = $bindable([]) as string[],

		/** Expanded node IDs, bindable */
		expanded = $bindable([]) as string[],

		/**
		 * The ID of the node the keyboard cursor is on, bindable. `null` while
		 * the tree does not have focus.
		 *
		 * Focus and selection are separate in a tree: the arrow keys move the
		 * cursor, and `Enter`/`Space` selects what it is on. Read this when an
		 * action outside the tree needs the node the user is *looking at* —
		 * "new sibling of the current node", a context menu, a rename.
		 */
		focused = $bindable(null) as string | null,

		/**
		 * The ID of the node the mouse is over, bindable. Set it to light a row up for something
		 * outside the tree, like the thing on a canvas that the row stands for.
		 */
		hovered = $bindable(null) as string | null,

		/** Enable node selection */
		selectable = false,

		/** Allow multiple selection */
		multi_select = false,

		/** Show checkboxes next to nodes */
		checkboxes = false,

		/** Show connecting lines between siblings */
		show_lines = false,

		/**
		 * Enable drag-and-drop reordering: between any two rows, or into a node that takes children.
		 * `'siblings'` moves a node within its own list only, along with all it holds.
		 * Alt with an arrow key does the same from the keyboard.
		 */
		draggable = false as boolean | 'siblings',

		/** Holding Alt while dragging drops a copy: `ondrop` says so with `copy` */
		drag_copies = false,

		/** Whether nodes can go somewhere. A place that answers `false` is shown as refused. */
		can_drop = undefined as ((drop: TreeDrop) => boolean) | undefined,

		/** Search/filter term */
		filter = undefined as string | undefined,

		/** Compact spacing */
		dense = false,

		/** Relaxed spacing */
		comfortable = false,

		/** Show loading skeleton */
		skeleton = false,

		/** Number of skeleton nodes */
		skeleton_count = 5,

		/** Skeleton nesting depth */
		skeleton_depth = 2,

		/** The ID of the element */
		id = propId,

		/** Specifies a custom class name */
		class: class_name = '',

		/** Lazy load children for a node */
		load_children = undefined as ((node: TreeNode) => Promise<TreeNode[]>) | undefined,

		/** Custom node content renderer */
		node_content = undefined as Snippet<[{ node: TreeNode; level: number }]> | undefined,

		/** Called when selection changes */
		onselect = undefined as
			| ((detail: { node: TreeNode; selected: string[] }) => void)
			| undefined,

		/** Called when a node is expanded/collapsed */
		onexpand = undefined as
			| ((detail: { node: TreeNode; expanded: boolean }) => void)
			| undefined,

		/**
		 * Called when a node is dropped in a new place: move it in your own data. `nodes` is every
		 * node that moves, in order: with `multi_select`, the selected ones when `node` is selected.
		 * For a `copy`, returning its ID lands the row on it; otherwise it lands on the first new row.
		 */
		ondrop = undefined as ((drop: TreeDrop) => unknown) | undefined,
	} = $props();

	/* ------------------------------------------------------------------ */
	/*  Detect flat vs nested data and build tree                         */
	/* ------------------------------------------------------------------ */

	function isFlat(d: TreeNode[] | FlatTreeNode[]): d is FlatTreeNode[] {
		return d.length > 0 && 'parent_id' in d[0];
	}

	function buildTreeFromFlat(flat: FlatTreeNode[]): TreeNode[] {
		const map = new Map<string, TreeNode>();
		const roots: TreeNode[] = [];

		for (const item of flat) {
			map.set(item.id, {
				id: item.id,
				label: item.label,
				icon: item.icon,
				disabled: item.disabled,
				selectable: item.selectable,
				leaf: item.leaf,
				data: item.data,
				children: [],
			});
		}

		for (const item of flat) {
			const node = map.get(item.id)!;
			if (item.parent_id === null) {
				roots.push(node);
			} else {
				const parent = map.get(item.parent_id);
				if (parent) {
					parent.children!.push(node);
				}
			}
		}

		return roots;
	}

	const tree = $derived(isFlat(data) ? buildTreeFromFlat(data) : data);

	/** Cache of lazily loaded children keyed by node ID */
	let lazy_cache = $state(new Map<string, TreeNode[]>());
	let loading_ids = $state(new Set<string>());
	/**
	 * Loading nodes the user collapsed again before their children arrived: the
	 * load finishes into the cache, but the node stays closed.
	 */
	let withdrawn_ids = $state(new Set<string>());
	function setWithdrawn(node_id: string, withdrawn: boolean) {
		if (withdrawn === withdrawn_ids.has(node_id)) return;
		const next = new Set(withdrawn_ids);
		if (withdrawn) next.add(node_id);
		else next.delete(node_id);
		withdrawn_ids = next;
	}
	/** Nodes whose `load_children` rejected; they show a retry row */
	let load_failed_ids = $state(new Set<string>());

	/**
	 * A node's children, lazily loaded ones included. Every walk over the tree
	 * goes through this, so a loaded branch is as navigable, filterable and
	 * selectable as one handed in with `data`.
	 */
	function childrenOf(node: TreeNode): TreeNode[] {
		return lazy_cache.get(node.id) ?? node.children ?? [];
	}

	/* ------------------------------------------------------------------ */
	/*  Node ID lookup map                                                */
	/* ------------------------------------------------------------------ */

	function buildNodeMap(nodes: TreeNode[], map: Map<string, TreeNode>) {
		for (const node of nodes) {
			map.set(node.id, node);
			buildNodeMap(childrenOf(node), map);
		}
	}

	const node_map = $derived.by(() => {
		const m = new Map<string, TreeNode>();
		buildNodeMap(tree, m);
		return m;
	});

	/* ------------------------------------------------------------------ */
	/*  Parent map                                                        */
	/* ------------------------------------------------------------------ */

	function buildParentMap(
		nodes: TreeNode[],
		parent: TreeNode | null,
		map: Map<string, TreeNode | null>,
	) {
		for (const node of nodes) {
			map.set(node.id, parent);
			buildParentMap(childrenOf(node), node, map);
		}
	}

	const parent_map = $derived.by(() => {
		const m = new Map<string, TreeNode | null>();
		buildParentMap(tree, null, m);
		return m;
	});

	/* ------------------------------------------------------------------ */
	/*  Filtering                                                         */
	/* ------------------------------------------------------------------ */

	function nodeMatchesFilter(node: TreeNode, term: string): boolean {
		return node.label.toLowerCase().includes(term);
	}

	function subtreeMatchesFilter(node: TreeNode, term: string): boolean {
		if (nodeMatchesFilter(node, term)) return true;
		return childrenOf(node).some((c) => subtreeMatchesFilter(c, term));
	}

	const filter_term = $derived(filter?.toLowerCase().trim() ?? '');
	const is_filtering = $derived(filter_term.length > 0);

	/** Set of IDs that pass the filter (node itself or a descendant matches) */
	const visible_ids = $derived.by(() => {
		if (!is_filtering) return null;
		const ids = new Set<string>();

		function collect(node: TreeNode): boolean {
			const matches = subtreeMatchesFilter(node, filter_term);
			if (matches) {
				ids.add(node.id);
				// Also include all ancestors
				let parent = parent_map.get(node.id) ?? null;
				while (parent) {
					ids.add(parent.id);
					parent = parent_map.get(parent.id) ?? null;
				}
				// Include matching children too
				for (const c of childrenOf(node)) collect(c);
			}
			return matches;
		}

		for (const node of tree) collect(node);
		return ids;
	});

	/** IDs of nodes whose children should be force-expanded during filter */
	const filter_expanded_ids = $derived.by(() => {
		if (!is_filtering || !visible_ids) return new Set<string>();
		const ids = new Set<string>();
		function walk(node: TreeNode) {
			if (!visible_ids!.has(node.id)) return;
			const children = childrenOf(node);
			if (children.some((c) => visible_ids!.has(c.id))) ids.add(node.id);
			for (const c of children) walk(c);
		}
		for (const n of tree) walk(n);
		return ids;
	});

	function isNodeVisible(node: TreeNode): boolean {
		if (!is_filtering || !visible_ids) return true;
		return visible_ids.has(node.id);
	}

	/* ------------------------------------------------------------------ */
	/*  Expand / Collapse                                                 */
	/* ------------------------------------------------------------------ */

	function isExpanded(node_id: string): boolean {
		if (is_filtering && filter_expanded_ids.has(node_id)) return true;
		return expanded.includes(node_id);
	}

	function hasChildren(node: TreeNode): boolean {
		// A load that found nothing makes the node a leaf, not an open branch
		const loaded = lazy_cache.get(node.id);
		if (loaded) return loaded.length > 0;
		return !!node.children && node.children.length > 0;
	}

	function hasLoadableChildren(node: TreeNode): boolean {
		return (
			!!load_children && !node.leaf && !node.children?.length && !lazy_cache.has(node.id)
		);
	}

	function getVisibleChildren(node: TreeNode): TreeNode[] {
		const cached = lazy_cache.get(node.id);
		const children = cached ?? node.children ?? [];
		if (!is_filtering) return children;
		return children.filter((c) => isNodeVisible(c));
	}

	/** Opens a node, loading its children first when they are lazy */
	async function expandNode(node: TreeNode) {
		if (node.disabled || isExpanded(node.id)) return;
		// A second ask while the first load is running must not load twice; it
		// asks again for an open a collapse withdrew
		if (loading_ids.has(node.id)) {
			setWithdrawn(node.id, false);
			return;
		}

		if (hasLoadableChildren(node)) {
			loading_ids = new Set(loading_ids).add(node.id);
			if (load_failed_ids.has(node.id)) {
				const failed = new Set(load_failed_ids);
				failed.delete(node.id);
				load_failed_ids = failed;
			}
			try {
				const children = await load_children!(node);
				lazy_cache = new Map(lazy_cache).set(node.id, children);
				// Nothing to show: the node is a leaf, not an open branch
				if (children.length === 0) return;
				// Collapsed while loading: the user's collapse wins
				if (withdrawn_ids.has(node.id)) return;
			} catch {
				// Stay collapsed and offer a retry under the node, unless the user
				// had already closed it again
				if (!withdrawn_ids.has(node.id)) {
					load_failed_ids = new Set(load_failed_ids).add(node.id);
				}
				return;
			} finally {
				setWithdrawn(node.id, false);
				const loading = new Set(loading_ids);
				loading.delete(node.id);
				loading_ids = loading;
			}
		}

		if (!expanded.includes(node.id)) expanded = [...expanded, node.id];
		onexpand?.({ node, expanded: true });
	}

	async function toggleExpand(node: TreeNode) {
		if (node.disabled) return;
		// Still loading: a toggle withdraws the open, or asks for it again
		if (loading_ids.has(node.id)) {
			setWithdrawn(node.id, !withdrawn_ids.has(node.id));
			return;
		}
		if (!isExpanded(node.id)) return expandNode(node);
		expanded = expanded.filter((id) => id !== node.id);
		onexpand?.({ node, expanded: false });
	}

	/* ------------------------------------------------------------------ */
	/*  Child mounting                                                    */
	/* ------------------------------------------------------------------ */

	/*
	 * A collapsed subtree is not rendered, so the number of elements in the
	 * document follows what is open rather than how much data was handed in.
	 *
	 * That has to be reconciled with the expand animation, which grows the
	 * child group's `grid-template-rows` from `0fr` to `1fr`: the rows must
	 * already exist, and the browser must have computed their collapsed state,
	 * before the open state is applied. Mounting and revealing are therefore
	 * two steps a style pass apart — `mounted_ids` puts the group in the
	 * document at `0fr`, and `shown_ids` flips it to `1fr` once that has been
	 * committed. Collapsing runs the same pair backwards, unmounting only
	 * after the closing transition has had its time.
	 */

	/** Matches the `.children` transition duration in the stylesheet below. */
	const EXPAND_DURATION = 200;

	/** Every open branch, walking only through branches that are themselves open. */
	function collectOpenIds(): Set<string> {
		const ids = new Set<string>();
		function walk(nodes: TreeNode[]) {
			for (const node of nodes) {
				if (!isNodeVisible(node)) continue;
				if (!hasChildren(node) || !isExpanded(node.id)) continue;
				ids.add(node.id);
				walk(getVisibleChildren(node));
			}
		}
		walk(tree);
		return ids;
	}

	/**
	 * The CSS drops the expand transition under reduced motion; the mount
	 * sequencing has to agree with it, so it asks the same question here.
	 */
	function prefersReducedMotion(): boolean {
		return (
			typeof window !== 'undefined' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches
		);
	}

	/** Branches whose child group is in the document. */
	let mounted_ids = $state(collectOpenIds());
	/** Branches whose child group is at full height. A subset of the above. */
	let shown_ids = $state(collectOpenIds());

	const unmount_timers = new Map<string, ReturnType<typeof setTimeout>>();

	function scheduleUnmount(node_id: string) {
		unmount_timers.set(
			node_id,
			setTimeout(
				() => {
					unmount_timers.delete(node_id);
					const next = new Set(mounted_ids);
					if (next.delete(node_id)) mounted_ids = next;
				},
				prefersReducedMotion() ? 0 : EXPAND_DURATION,
			),
		);
	}

	/**
	 * Settle a freshly mounted group's collapsed style.
	 *
	 * A group that has only just been put in the document has no computed style
	 * yet, so applying the open state in the same pass would land on full height
	 * with nothing to transition from. Reading a computed value settles the
	 * collapsed state, and that is where the transition then starts. It has to
	 * be read off the group itself — a read higher up the tree only brings that
	 * element's own ancestor chain up to date. `opacity` does not depend on
	 * layout, so this costs a style recalculation and no reflow. The value is
	 * returned so the read is not mistaken for a statement with no effect.
	 */
	function commitCollapsedStyle(group: Element): string {
		return getComputedStyle(group).opacity;
	}

	async function revealAfterMount(ids: string[]) {
		await tick();
		const next = new Set(shown_ids);
		for (const node_id of ids) {
			if (!mounted_ids.has(node_id)) continue;
			const group = tree_element?.querySelector(
				`[data-node-id="${node_id}"] > .children`,
			);
			if (group) commitCollapsedStyle(group);
			next.add(node_id);
		}
		shown_ids = next;
	}

	function reconcileMounts(open: Set<string>) {
		const next_mounted = new Set(mounted_ids);
		const next_shown = new Set(shown_ids);
		// A drag measures the rows, and a key slides them, so a branch either opens is open at once
		const reduced = prefersReducedMotion() || !!drag.state || sliding > 0;
		const fresh: string[] = [];

		for (const node_id of open) {
			const pending = unmount_timers.get(node_id);
			if (pending !== undefined) {
				clearTimeout(pending);
				unmount_timers.delete(node_id);
			}
			if (next_mounted.has(node_id)) {
				// Still in the document from a collapse that has not finished —
				// its collapsed height is already committed, so it can open now.
				next_shown.add(node_id);
			} else {
				next_mounted.add(node_id);
				if (reduced) next_shown.add(node_id);
				else fresh.push(node_id);
			}
		}

		// Deleting the entry the loop is currently on is safe in a Set.
		for (const node_id of next_shown) {
			if (open.has(node_id)) continue;
			next_shown.delete(node_id);
			scheduleUnmount(node_id);
		}

		// A branch mounted for an expand that was undone before it opened.
		for (const node_id of next_mounted) {
			if (open.has(node_id)) continue;
			if (next_shown.has(node_id) || unmount_timers.has(node_id)) continue;
			scheduleUnmount(node_id);
		}

		mounted_ids = next_mounted;
		shown_ids = next_shown;
		if (fresh.length > 0) revealAfterMount(fresh);
	}

	$effect(() => {
		const open = collectOpenIds();
		untrack(() => reconcileMounts(open));
	});

	$effect(() => () => {
		for (const timer of unmount_timers.values()) clearTimeout(timer);
		unmount_timers.clear();
	});

	/* ------------------------------------------------------------------ */
	/*  Selection                                                         */
	/* ------------------------------------------------------------------ */

	function getAllDescendantIds(node: TreeNode): string[] {
		const ids: string[] = [];
		for (const c of childrenOf(node)) {
			if (!c.disabled) {
				ids.push(c.id);
				ids.push(...getAllDescendantIds(c));
			}
		}
		return ids;
	}

	function getCheckState(node: TreeNode): 'checked' | 'unchecked' | 'indeterminate' {
		const descendant_ids = getAllDescendantIds(node);
		if (descendant_ids.length === 0) {
			return selected.includes(node.id) ? 'checked' : 'unchecked';
		}
		const self_checked = selected.includes(node.id);
		const all_checked =
			descendant_ids.every((id) => selected.includes(id)) && self_checked;
		const some_checked =
			descendant_ids.some((id) => selected.includes(id)) || self_checked;
		if (all_checked) return 'checked';
		if (some_checked) return 'indeterminate';
		return 'unchecked';
	}

	function isNodeSelectable(node: TreeNode): boolean {
		if (node.selectable !== undefined) return node.selectable;
		return selectable;
	}

	/* Per-node check animation flags, mirroring Checkbox.svelte's
	   'check'/'uncheck' animation states (350ms elastic draw / 50ms retract) */
	let check_anim = $state(new Map<string, 'check' | 'uncheck'>());
	const check_anim_timeouts = new Map<string, ReturnType<typeof setTimeout>>();

	function getAncestorIds(node: TreeNode): string[] {
		return idsAbove(node.id);
	}

	function idsAbove(node_id: string): string[] {
		const ids: string[] = [];
		let parent = parent_map.get(node_id) ?? null;
		while (parent) {
			ids.push(parent.id);
			parent = parent_map.get(parent.id) ?? null;
		}
		return ids;
	}

	/** Flag every affected node whose check state actually changed so its
	 *  checkbox runs the same check/uncheck animation as Checkbox.svelte. */
	function runCheckAnimations(
		ids: string[],
		before: Map<string, 'checked' | 'unchecked' | 'indeterminate'>,
	) {
		const next = new Map(check_anim);
		let changed = false;
		for (const anim_id of ids) {
			const n = node_map.get(anim_id);
			if (!n) continue;
			const prev = before.get(anim_id);
			const now = getCheckState(n);
			if (prev === now) continue;
			let anim: 'check' | 'uncheck' | null = null;
			if (now === 'checked') anim = 'check';
			else if (prev === 'checked' && now === 'unchecked') anim = 'uncheck';
			if (!anim) continue;
			next.set(anim_id, anim);
			changed = true;
			const pending = check_anim_timeouts.get(anim_id);
			if (pending) clearTimeout(pending);
			check_anim_timeouts.set(
				anim_id,
				setTimeout(
					() => {
						check_anim.delete(anim_id);
						check_anim = new Map(check_anim);
						check_anim_timeouts.delete(anim_id);
					},
					anim === 'check' ? 350 : 50,
				),
			);
		}
		if (changed) check_anim = next;
	}

	function selectNode(node: TreeNode, e?: MouseEvent | KeyboardEvent) {
		if (!isNodeSelectable(node) || node.disabled) return;

		if (checkboxes) {
			const state = getCheckState(node);
			const descendant_ids = getAllDescendantIds(node);
			const all_ids = [node.id, ...descendant_ids];

			// Capture before-states so changed nodes can animate afterwards
			const affected_ids = [...all_ids, ...getAncestorIds(node)];
			const before = new Map(
				affected_ids
					.filter((aid) => node_map.has(aid))
					.map((aid) => [aid, getCheckState(node_map.get(aid)!)] as const),
			);

			if (state === 'checked') {
				// Uncheck this node and all descendants
				selected = selected.filter((id) => !all_ids.includes(id));
			} else {
				// Check this node and all descendants
				const new_selected = new Set(selected);
				for (const id of all_ids) new_selected.add(id);
				selected = [...new_selected];
			}

			// Walk up: sync parent check states
			syncParentCheckState(node);

			runCheckAnimations(affected_ids, before);

			onselect?.({ node, selected });
			return;
		}

		if (multi_select) {
			commitSelection(
				applySelection(selectionState(), node.id, getSelectableOrder(), gestureOf(e)),
			);
		} else {
			commitSelection({ ids: [node.id], anchor: node.id, lead: node.id });
		}

		onselect?.({ node, selected });
	}

	function syncParentCheckState(node: TreeNode) {
		let parent = parent_map.get(node.id) ?? null;
		while (parent) {
			if (parent.disabled) break;
			const descendant_ids = getAllDescendantIds(parent);
			const all_descendants_checked = descendant_ids.every((id) => selected.includes(id));

			if (all_descendants_checked && !selected.includes(parent.id)) {
				selected = [...selected, parent.id];
			} else if (!all_descendants_checked && selected.includes(parent.id)) {
				selected = selected.filter((id) => id !== parent!.id);
			}

			parent = parent_map.get(parent.id) ?? null;
		}
	}

	/* ------------------------------------------------------------------ */
	/*  Visible node ordering (for keyboard navigation & shift-select)    */
	/* ------------------------------------------------------------------ */

	function getVisibleNodeOrder(): string[] {
		const order: string[] = [];
		function walk(nodes: TreeNode[]) {
			for (const node of nodes) {
				if (!isNodeVisible(node)) continue;
				order.push(node.id);
				if (isExpanded(node.id)) {
					const children = getVisibleChildren(node);
					walk(children);
				}
			}
		}
		walk(tree);
		return order;
	}

	/**
	 * The rows a selection gesture can reach — visible, and selectable.
	 *
	 * A range is measured over this rather than over every visible row, so
	 * shift-clicking across a disabled separator selects what is on either side
	 * of it and not the separator itself.
	 */
	function getSelectableOrder(): string[] {
		return getVisibleNodeOrder().filter((id) => {
			const node = node_map.get(id);
			return !!node && !node.disabled && isNodeSelectable(node);
		});
	}

	/* ------------------------------------------------------------------ */
	/*  Multi-select                                                      */
	/* ------------------------------------------------------------------ */

	/**
	 * The anchor and the far end of the current range.
	 *
	 * `selected` is the bindable array and stays the source of truth for *what*
	 * is selected; these two say what the next `shift`-click or `shift+↑` means,
	 * which the array cannot — "the last id in the array" is not the anchor, and
	 * treating it as one is what makes a second shift-click ratchet outward
	 * instead of re-ranging. See `selection.ts`.
	 */
	let anchor_id = $state<string | null>(null);
	let lead_id = $state<string | null>(null);

	/**
	 * A copy of the ids this component last produced.
	 *
	 * Compared by *contents* to tell our own write apart from an assignment made
	 * by the consumer. Ours carries an anchor; theirs does not, and the model is
	 * rebuilt around what they set.
	 *
	 * By contents rather than by identity because identity does not survive the
	 * round trip: `selected` is a `$bindable`, so writing it hands the array to
	 * the consumer's `$state`, which deep-proxies it — and the proxy that comes
	 * back is never `===` the array that went out. An identity check would
	 * therefore fail on every gesture and re-derive the anchor from the last id
	 * in the array, which is exactly the ratchet this model exists to prevent.
	 */
	let own_selection: string[] = [];

	function sameSelection(ids: readonly string[]): boolean {
		if (ids.length !== own_selection.length) return false;
		for (let i = 0; i < ids.length; i++) {
			if (ids[i] !== own_selection[i]) return false;
		}
		return true;
	}

	function selectionState(): SelectionState {
		if (sameSelection(selected)) {
			return { ids: [...selected], anchor: anchor_id, lead: lead_id };
		}
		return fromIDs(selected, getSelectableOrder());
	}

	function commitSelection(next: SelectionState) {
		selected = next.ids;
		own_selection = [...next.ids];
		anchor_id = next.anchor;
		lead_id = next.lead;
	}

	/**
	 * `shift+↑` / `shift+↓` — extend the range and take the cursor with it.
	 *
	 * With nothing selected the extension starts from the cursor rather than
	 * from the top of the tree: the row the user is looking at is the one they
	 * mean, and starting anywhere else selects rows that are not on screen.
	 */
	function extendSelectionByKey(step: -1 | 1) {
		const order = getSelectableOrder();
		if (order.length === 0) return;
		let state = selectionState();
		if (state.ids.length === 0 && focused && order.includes(focused)) {
			state = { ids: [focused], anchor: focused, lead: focused };
		}
		const next = extendSelection(state, step, order);
		commitSelection(next);
		if (next.lead) focusNode(next.lead);
		const node = next.lead ? node_map.get(next.lead) : undefined;
		if (node) onselect?.({ node, selected });
	}

	/* ------------------------------------------------------------------ */
	/*  Adjacent-highlighted corner flattening                            */
	/* ------------------------------------------------------------------ */

	/** The hovered row whose label is cut off, which shows whole in a tooltip */
	let cut_label_id = $state<string | null>(null);

	/** Selected + hovered nodes — any two adjacent highlighted nodes flatten their touching corners */
	const highlighted_set = $derived.by(() => {
		const s = new Set(selected);
		if (hovered) s.add(hovered);
		return s;
	});

	const adj_top = $derived.by(() => {
		const s = new Set<string>();
		const order = getVisibleNodeOrder();
		for (let i = 1; i < order.length; i++) {
			if (highlighted_set.has(order[i]) && highlighted_set.has(order[i - 1])) {
				s.add(order[i]);
			}
		}
		return s;
	});

	const adj_bottom = $derived.by(() => {
		const s = new Set<string>();
		const order = getVisibleNodeOrder();
		for (let i = 0; i < order.length - 1; i++) {
			if (highlighted_set.has(order[i]) && highlighted_set.has(order[i + 1])) {
				s.add(order[i]);
			}
		}
		return s;
	});

	/* ------------------------------------------------------------------ */
	/*  Focus management                                                  */
	/* ------------------------------------------------------------------ */

	let keyboard_nav = $state(false);
	/* True while the current focus was driven by a pointer press. Chromium
	   matches :focus-visible on a modifier-held click (ctrl/shift), which would
	   otherwise flash the container focus ring during multi-select — gate the
	   ring on this so it only shows for keyboard (Tab) focus. */
	let pointer_focus = $state(false);
	let tree_element: HTMLElement | undefined = $state(undefined);

	/**
	 * A click focuses the chevron or checkbox it lands on; hand focus to the tree,
	 * whose cursor the keys move and whose `aria-activedescendant` names the row.
	 * Those buttons are `aria-hidden`, so focus left on one gave a screen reader
	 * nothing, and the keys went on from the row the cursor was on before.
	 */
	function focusTreeInstead(node_id: string) {
		focusNode(node_id);
		tree_element?.focus({ preventScroll: true });
	}

	function focusNode(node_id: string) {
		focused = node_id;
		// Scroll the focused element into view
		if (tree_element) {
			const el = tree_element.querySelector(`[data-node-id="${node_id}"]`) as HTMLElement;
			el?.scrollIntoView({ block: 'nearest' });
		}
	}

	/* ------------------------------------------------------------------ */
	/*  Keyboard navigation                                               */
	/* ------------------------------------------------------------------ */

	/**
	 * Whether a keystroke was typed into a control rather than at the tree.
	 *
	 * A `node_content` snippet may render an input — an inline rename is the
	 * usual reason — and inside one every key the tree binds means something
	 * else: `ArrowLeft` moves the caret, `Home` goes to the start of the line,
	 * `Enter` commits. Claiming them there would make the control unusable, so
	 * the tree lets anything typed into one through untouched.
	 */
	function isFromEditable(e: Event): boolean {
		const target = e.target as HTMLElement | null;
		if (!target || target === tree_element) return false;
		const tag = target.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
		return target.isContentEditable === true;
	}

	/* ------------------------------------------------------------------ */
	/*  Type-ahead                                                        */
	/* ------------------------------------------------------------------ */

	/** How long typed characters accumulate into one search before it resets. */
	const TYPEAHEAD_TIMEOUT = 700;

	let typeahead_buffer = '';
	let typeahead_timer: ReturnType<typeof setTimeout> | undefined;

	/**
	 * Jump the cursor to the next visible node whose label starts with what has
	 * been typed, wrapping past the current one.
	 *
	 * Repeating a single character cycles through the nodes starting with it,
	 * which is what every native tree does and what makes the feature usable
	 * without looking at a search box that isn't there.
	 */
	function typeAhead(char: string) {
		clearTimeout(typeahead_timer);
		typeahead_timer = setTimeout(() => {
			typeahead_buffer = '';
		}, TYPEAHEAD_TIMEOUT);

		const repeat =
			typeahead_buffer.length > 0 && typeahead_buffer.split('').every((c) => c === char);
		typeahead_buffer = repeat ? char : typeahead_buffer + char;

		const visible = getVisibleNodeOrder();
		if (visible.length === 0) return;
		const start = focused ? visible.indexOf(focused) : -1;
		const term = typeahead_buffer.toLowerCase();
		// A continued search re-tests the node the cursor is already on, so
		// typing "re" after "r" refines rather than skipping to the next match.
		const offset = repeat || typeahead_buffer.length === 1 ? 1 : 0;

		for (let step = offset; step < visible.length + offset; step++) {
			const candidate = visible[(start + step + visible.length) % visible.length];
			const node = node_map.get(candidate);
			if (!node || node.disabled) continue;
			if (node.label.toLowerCase().startsWith(term)) {
				focusNode(candidate);
				return;
			}
		}
	}

	const MOVES: Record<string, 'up' | 'down' | 'in' | 'out'> = {
		ArrowUp: 'up',
		ArrowDown: 'down',
		ArrowRight: 'in',
		ArrowLeft: 'out',
	};

	function handleTreeKeyDown(e: KeyboardEvent) {
		if (isFromEditable(e)) return;
		// A lone modifier press (holding Ctrl/Shift before a multi-select click)
		// isn't keyboard navigation — leave the modality untouched, or the
		// focus-visible ring would flash between pressing the modifier and the
		// click landing.
		if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') {
			return;
		}
		keyboard_nav = true;
		pointer_focus = false;
		const visible = getVisibleNodeOrder();
		if (visible.length === 0) return;

		// A cursor inside a branch the app closed (a bound `expanded`) is out of
		// sight: carry on from its nearest open ancestor, not from the top.
		let cursor = focused;
		while (cursor && !visible.includes(cursor))
			cursor = parent_map.get(cursor)?.id ?? null;
		const current_idx = cursor ? visible.indexOf(cursor) : -1;
		const current_node = cursor ? node_map.get(cursor) : null;

		if (
			draggable &&
			MOVES[e.key] &&
			e.altKey &&
			!e.ctrlKey &&
			!e.metaKey &&
			!e.shiftKey
		) {
			// (Alt+← would leave the page)
			e.preventDefault();
			if (current_node) moveNode(current_node.id, MOVES[e.key]);
			return;
		}

		switch (e.key) {
			case 'ArrowDown': {
				e.preventDefault();
				if (multi_select && e.shiftKey && !checkboxes) {
					extendSelectionByKey(1);
					break;
				}
				const next = current_idx + 1;
				if (next < visible.length) {
					focusNode(visible[next]);
				}
				break;
			}
			case 'ArrowUp': {
				e.preventDefault();
				if (multi_select && e.shiftKey && !checkboxes) {
					extendSelectionByKey(-1);
					break;
				}
				const prev = current_idx - 1;
				if (prev >= 0) {
					focusNode(visible[prev]);
				}
				break;
			}
			case 'Escape': {
				// Claimed only when there is a selection to drop, so Escape still
				// reaches whatever the tree is inside of — a drawer, a modal — the
				// rest of the time.
				//
				// When it *is* claimed it is stopped here, and that is the universal
				// rule rather than a preference: Escape closes the topmost layer,
				// and while a selection is up the selection is the topmost layer.
				// Letting it through as well would clear the selection and close the
				// drawer on one press, which is one press too few to see what
				// happened. The second press finds nothing selected and propagates.
				if (!multi_select || selected.length === 0) break;
				e.preventDefault();
				e.stopPropagation();
				commitSelection(clearSelection());
				break;
			}
			case 'a':
			case 'A': {
				if (!multi_select || !(e.ctrlKey || e.metaKey) || e.altKey) break;
				e.preventDefault();
				commitSelection(selectAll(selectionState(), getSelectableOrder()));
				break;
			}
			case 'ArrowRight': {
				e.preventDefault();
				if (!current_node) break;
				if (
					(hasChildren(current_node) || hasLoadableChildren(current_node)) &&
					!isExpanded(current_node.id)
				) {
					// Not a toggle: a second → while the children load keeps them coming
					expandNode(current_node);
				} else if (isExpanded(current_node.id)) {
					const children = getVisibleChildren(current_node);
					if (children.length > 0) {
						focusNode(children[0].id);
					}
				}
				break;
			}
			case 'ArrowLeft': {
				e.preventDefault();
				if (!current_node) break;
				if (isExpanded(current_node.id)) {
					toggleExpand(current_node);
				} else if (
					loading_ids.has(current_node.id) &&
					!withdrawn_ids.has(current_node.id)
				) {
					// Opening, but not open yet: ← closes it, as it would an open node
					setWithdrawn(current_node.id, true);
				} else {
					const parent = parent_map.get(current_node.id);
					if (parent) {
						focusNode(parent.id);
					}
				}
				break;
			}
			case 'Enter':
			case ' ': {
				e.preventDefault();
				if (current_node) {
					if (isNodeSelectable(current_node)) {
						selectNode(current_node, e);
					} else if (hasChildren(current_node) || hasLoadableChildren(current_node)) {
						toggleExpand(current_node);
					}
				}
				break;
			}
			case 'Home': {
				e.preventDefault();
				if (visible.length > 0) {
					focusNode(visible[0]);
				}
				break;
			}
			case 'End': {
				e.preventDefault();
				if (visible.length > 0) {
					focusNode(visible[visible.length - 1]);
				}
				break;
			}
			case '*': {
				e.preventDefault();
				// Expand all siblings of current node
				if (current_node) {
					const parent = parent_map.get(current_node.id);
					const siblings = parent ? getVisibleChildren(parent) : tree;
					// Through expandNode, so lazy siblings load instead of opening empty
					for (const sibling of siblings) {
						if (hasChildren(sibling) || hasLoadableChildren(sibling)) expandNode(sibling);
					}
				}
				break;
			}
			default: {
				// Type-ahead. Modified keystrokes belong to the page's shortcuts,
				// not to the tree, and only single characters are text.
				if (e.ctrlKey || e.metaKey || e.altKey) break;
				if ([...e.key].length !== 1 || e.key === ' ') break;
				e.preventDefault();
				typeAhead(e.key.toLowerCase());
			}
		}
	}

	/* ------------------------------------------------------------------ */
	/*  Drag-and-drop                                                     */
	/* ------------------------------------------------------------------ */

	/** Pressing one of these types, picks or clicks; it doesn't drag the row */
	const CONTROLS =
		'input, textarea, select, button, a[href], [contenteditable]:not([contenteditable="false"]), [data-no-drag]';

	function takesChildren(node: TreeNode): boolean {
		return !node.disabled && (node.allow_children ?? !!node.children);
	}

	function dragRows(nodes: TreeNode[], parent?: DragRow): DragRow[] {
		return nodes.filter(isNodeVisible).flatMap((node) => {
			const children = isExpanded(node.id) ? getVisibleChildren(node) : [];
			const row: DragRow = {
				id: node.id,
				depth: parent ? parent.depth + 1 : 0,
				parent: parent?.id,
				group: takesChildren(node),
				open: children.length > 0,
			};
			return [row, ...dragRows(children, row)];
		});
	}

	function listOf(parent: TreeNode | null | undefined): string[] {
		return (parent ? childrenOf(parent) : tree).map((node: TreeNode) => node.id);
	}

	/**
	 * The nodes a drag of `node_id` moves: the selected ones when it is one of them, without those
	 * inside another (they come with it). `'siblings'` keeps to the ones in its own list.
	 */
	function draggedWith(node_id: string): string[] {
		if (!multi_select || checkboxes || !selected.includes(node_id)) return [node_id];
		if (draggable === 'siblings') {
			return listOf(parent_map.get(node_id)).filter(
				(id) => selected.includes(id) && !node_map.get(id)!.disabled,
			);
		}
		const picked = getVisibleNodeOrder()
			.map((id) => node_map.get(id)!)
			.filter((node) => selected.includes(node.id) && !node.disabled);
		const ids = new Set(picked.map((node) => node.id));
		return picked
			.filter((node) => !getAncestorIds(node).some((id) => ids.has(id)))
			.map((node) => node.id);
	}

	/** Whether the nodes would be where they already are */
	function staysPut(ids: string[], { target, position }: DropSpot): boolean {
		const inside = position === 'inside';
		const list = listOf(inside ? node_map.get(target) : parent_map.get(target));
		const rest = list.filter((id) => !ids.includes(id));
		const at = inside
			? rest.length
			: rest.indexOf(target) + (position === 'after' ? 1 : 0);
		rest.splice(at, 0, ...ids);
		return rest.length === list.length && rest.every((id, i) => id === list[i]);
	}

	function dropOf(
		node_id: string,
		ids: string[],
		{ target, position }: DropSpot,
		copy: boolean,
	): TreeDrop {
		return {
			node: node_map.get(node_id)!,
			nodes: ids.map((id) => node_map.get(id)!),
			target: node_map.get(target)!,
			position,
			copy,
		};
	}

	const row_host = {
		list: () => tree_element,
		rows: () => dragRows(tree),
		rowOf: (list: HTMLElement, node_id: string) =>
			list.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(node_id)}"] > .row`),
	};

	const drag = new RowDrag({
		...row_host,
		get siblings() {
			return draggable === 'siblings';
		},
		get copies() {
			return drag_copies;
		},
		along: draggedWith,
		judge: (node_id, copying) => {
			const ids = draggedWith(node_id);
			/** A copy can't go in what it is a copy of */
			const within = ({ target, position }: DropSpot) =>
				[...(position === 'inside' ? [target] : []), ...idsAbove(target)].some((id) =>
					ids.includes(id),
				);
			return (spot) => {
				if (copying ? within(spot) : staysPut(ids, spot)) return null;
				const fine = can_drop?.(dropOf(node_id, ids, spot, copying)) ?? true;
				return fine ? {} : { problem: "Can't go here" };
			};
		},
		open: (node_id) => expandNode(node_map.get(node_id)!),
		drop: (node_id, spot, copying) => {
			const returned = ondrop?.(dropOf(node_id, draggedWith(node_id), spot, copying));
			const made = copying && typeof returned === 'string' ? returned : undefined;
			// The keys go on from the row that moved
			if (tree_element?.contains(document.activeElement)) focused = made ?? node_id;
			return made;
		},
	});
	$effect(() => () => drag.cancel());

	/** Rows sliding to where a key put them */
	let sliding = $state(0);

	/**
	 * Moves a node one step, as `Alt` with an arrow key does: `'up'` and `'down'` among the nodes
	 * around it, `'in'` to the node above it when that takes children, `'out'` after the node it is
	 * in. Selected nodes in the same list move with it. It reports through `ondrop`, like a drag,
	 * and returns whether there was anywhere to go.
	 */
	export function moveNode(
		node_id: string,
		direction: 'up' | 'down' | 'in' | 'out',
	): boolean {
		const node = node_map.get(node_id);
		if (!node || node.disabled || drag.state) return false;
		const parent = parent_map.get(node_id) ?? null;
		const list: TreeNode[] = (parent ? getVisibleChildren(parent) : tree).filter(
			isNodeVisible,
		);
		const picked = draggedWith(node_id);
		const ids = list.map((n) => n.id).filter((id) => picked.includes(id));
		const rest = list.filter((n) => !ids.includes(n.id));
		/** How many of the ones that stay come before the first that moves */
		const at = list.findIndex((n) => n.id === ids[0]);
		const above = rest[at - 1];
		let spot: DropSpot | undefined;
		if (direction === 'up' && above) spot = { target: above.id, position: 'before' };
		if (direction === 'down' && rest[at])
			spot = { target: rest[at].id, position: 'after' };
		if (draggable !== 'siblings') {
			if (direction === 'in' && above && takesChildren(above))
				spot = { target: above.id, position: 'inside' };
			if (direction === 'out' && parent) spot = { target: parent.id, position: 'after' };
		}
		if (!spot) return false;
		const drop = dropOf(node_id, ids, spot, false);
		if (can_drop && !can_drop(drop)) return false;

		sliding++;
		setTimeout(() => sliding--, SETTLE_MS);
		const had_focus = tree_element?.contains(document.activeElement);
		void slideRows(row_host, () => {
			ondrop?.(drop);
			// It stays in sight
			if (direction === 'in' && !isExpanded(above.id)) void expandNode(above);
		}).then(() => {
			if (had_focus) focusNode(node_id);
		});
		return true;
	}

	function handleRowPress(e: PointerEvent, node: TreeNode) {
		if (!draggable || node.disabled) return;
		if ((e.target as Element).closest(CONTROLS)) return;
		drag.press(e, node.id);
	}

	/* ------------------------------------------------------------------ */
	/*  Filter text highlighting                                          */
	/* ------------------------------------------------------------------ */

	function highlightMatch(
		label: string,
		term: string,
	): { text: string; bold: boolean }[] {
		if (!term) return [{ text: label, bold: false }];
		const lower = label.toLowerCase();
		const idx = lower.indexOf(term);
		if (idx === -1) return [{ text: label, bold: false }];
		const parts: { text: string; bold: boolean }[] = [];
		if (idx > 0) parts.push({ text: label.slice(0, idx), bold: false });
		parts.push({ text: label.slice(idx, idx + term.length), bold: true });
		if (idx + term.length < label.length) {
			parts.push({ text: label.slice(idx + term.length), bold: false });
		}
		return parts;
	}

	/* ------------------------------------------------------------------ */
	/*  Context for potential sub-components                              */
	/* ------------------------------------------------------------------ */

	setContext('tree', {
		get selectable() {
			return selectable;
		},
		get checkboxes() {
			return checkboxes;
		},
		get dense() {
			return dense;
		},
		get comfortable() {
			return comfortable;
		},
	});

	/* ------------------------------------------------------------------ */
	/*  Skeleton helpers                                                  */
	/* ------------------------------------------------------------------ */

	function generateSkeletonNodes(
		count: number,
		depth: number,
	): { level: number; width: number }[] {
		const nodes: { level: number; width: number }[] = [];
		let current_level = 0;

		for (let i = 0; i < count; i++) {
			// Pseudo-random width between 40% and 80%
			const width = 40 + ((i * 37 + 13) % 41);
			nodes.push({ level: current_level, width });

			// Vary the nesting level
			if (i < count - 1) {
				if (current_level < depth - 1 && i % 3 !== 2) {
					current_level = Math.min(current_level + 1, depth - 1);
				} else if (current_level > 0) {
					current_level = Math.max(current_level - 1, 0);
				}
			}
		}
		return nodes;
	}

	const skeleton_nodes = $derived(generateSkeletonNodes(skeleton_count, skeleton_depth));
</script>

{#if skeleton}
	<!-- Skeleton loading state -->
	<div
		class={['tree skeleton', class_name].filter(Boolean).join(' ')}
		class:dense
		class:comfortable
		{id}
		aria-hidden="true">
		{#each skeleton_nodes as skel, i}
			<div
				class="skeleton-node"
				style:padding-left="calc({skel.level} * var(--_indent))"
				style:--shimmer-delay="{i * 120}ms">
				<div class="skeleton-chevron"></div>
				<div class="skeleton-bar" style:width="{skel.width}%"></div>
			</div>
		{/each}
	</div>
{:else}
	<!-- Tree -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<ul
		class={['tree', class_name].filter(Boolean).join(' ')}
		class:dense
		class:comfortable
		class:show-lines={show_lines}
		class:dragging={drag.state}
		class:sliding
		class:moving={drag.state?.moved}
		class:pointer-focus={pointer_focus}
		{id}
		role="tree"
		aria-activedescendant={focused ? `${id}-node-${focused}` : undefined}
		aria-multiselectable={multi_select || undefined}
		aria-keyshortcuts={draggable
			? `Alt+ArrowUp Alt+ArrowDown${draggable === 'siblings' ? '' : ' Alt+ArrowRight Alt+ArrowLeft'}`
			: undefined}
		tabindex="0"
		bind:this={tree_element}
		{@attach drag.holdScroll}
		onkeydown={handleTreeKeyDown}
		onpointerdown={() => {
			keyboard_nav = false;
			pointer_focus = true;
		}}
		onfocusin={() => {
			if (!focused) {
				const visible = getVisibleNodeOrder();
				if (visible.length > 0) focused = visible[0];
			}
		}}
		onfocusout={(e) => {
			if (!tree_element?.contains(e.relatedTarget as Node)) {
				focused = null;
				pointer_focus = false;
			}
		}}>
		{#each tree as node, root_index (node.id)}
			{@render treeNode(node, 1, root_index)}
		{/each}
		{#if is_filtering && !tree.some(isNodeVisible)}
			<li role="none" class="no-matches">No matches</li>
		{/if}
		{#if draggable}
			<li role="none" class="drag-layer">
				<RowDragLayer {drag} indent="var(--_indent)" />
			</li>
		{/if}
	</ul>
{/if}

{#snippet treeNode(node: TreeNode, level: number, index: number)}
	{#if isNodeVisible(node)}
		{@const node_expanded = isExpanded(node.id)}
		{@const children = getVisibleChildren(node)}
		{@const has_kids = hasChildren(node) || hasLoadableChildren(node)}
		{@const is_loading = loading_ids.has(node.id) && !withdrawn_ids.has(node.id)}
		{@const is_selected = selected.includes(node.id)}
		{@const is_focused = focused === node.id}
		{@const check_state = checkboxes ? getCheckState(node) : null}
		<li
			role="treeitem"
			aria-expanded={has_kids ? node_expanded : undefined}
			aria-selected={selectable ? is_selected : undefined}
			aria-level={level}
			aria-disabled={node.disabled || undefined}
			id="{id}-node-{node.id}"
			data-node-id={node.id}
			class="node"
			class:expanded={node_expanded}
			class:selected={is_selected}
			class:focused={is_focused && keyboard_nav}
			class:disabled={node.disabled}
			class:drop-inside={drag.state?.over === node.id}
			class:drop-refused={drag.state?.over === node.id && !!drag.state.outcome?.problem}
			style:--i={index}
			style:--depth={level - 1}>
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="row"
				class:hovered={hovered === node.id}
				class:adj-top={!drag.state && adj_top.has(node.id)}
				class:adj-bottom={!drag.state && adj_bottom.has(node.id)}
				style:padding-left="calc(var(--depth) * var(--_indent))"
				onpointerenter={(e) => {
					// A tap would leave the row looking hovered until something else is touched
					if (e.pointerType !== 'touch') hovered = node.id;
					// A cut-off label shows whole in a tooltip. Attached now, before the
					// pointer reaches the label inside, so this hover already shows it.
					const label = e.currentTarget.querySelector<HTMLElement>('.label');
					const cut = !!label && label.scrollWidth > label.clientWidth;
					if (cut !== (cut_label_id === node.id)) {
						cut_label_id = cut ? node.id : null;
						flushSync();
					}
				}}
				onpointerleave={() => {
					if (hovered === node.id) hovered = null;
				}}
				onpointerdowncapture={(e) => handleRowPress(e, node)}
				onpointerdown={() => {
					keyboard_nav = false;
				}}
				onclick={(e) => {
					// A control the `node_content` snippet rendered owns its own
					// clicks — reaching into a rename field should not also
					// re-select the row it is in.
					if (isFromEditable(e)) return;
					// the clicked row becomes the active one, so keys act on it next
					// (focusing the tree by pointer makes the first row active)
					focused = node.id;
					if (isNodeSelectable(node)) {
						selectNode(node, e);
					} else if (has_kids || hasLoadableChildren(node)) {
						toggleExpand(node);
					}
				}}
				onkeydown={(e) => {
					if (isFromEditable(e)) return;
					// A clicked chevron or checkbox keeps focus after the arrows have
					// moved the cursor to another row; the tree's own handler then acts
					// on the cursor's row, not on this one.
					if (focused !== node.id) return;
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						e.stopPropagation();
						if (isNodeSelectable(node)) selectNode(node, e);
						else if (has_kids) toggleExpand(node);
					}
				}}
				onfocusin={() => focusNode(node.id)}
				{@attach ripple({ enabled: !node.disabled })}>
				<!-- Chevron / Expand toggle -->
				<button
					class="chevron"
					class:has-children={has_kids || hasLoadableChildren(node)}
					tabindex={-1}
					type="button"
					aria-hidden="true"
					onfocus={() => focusTreeInstead(node.id)}
					onclick={(e) => {
						e.stopPropagation();
						if (has_kids || hasLoadableChildren(node)) toggleExpand(node);
					}}>
					{#if is_loading}
						<svg class="spinner" width="16" height="16" viewBox="0 0 16 16" fill="none">
							<circle
								cx="8"
								cy="8"
								r="6"
								stroke="currentColor"
								stroke-width="1.5"
								stroke-dasharray="28"
								stroke-dashoffset="8"
								stroke-linecap="round" />
						</svg>
					{:else if has_kids || hasLoadableChildren(node)}
						<svg
							class="chevron-icon"
							class:rotated={node_expanded}
							width="16"
							height="16"
							viewBox="0 0 16 16"
							fill="none">
							<path
								d="M6 3L11 8L6 13"
								stroke="currentColor"
								stroke-width="1.5"
								stroke-linecap="round"
								stroke-linejoin="round" />
						</svg>
					{/if}
				</button>

				<!-- Checkbox -->
				{#if checkboxes}
					<button
						class="checkbox"
						tabindex={-1}
						type="button"
						aria-hidden="true"
						onfocus={() => focusTreeInstead(node.id)}
						onclick={(e) => {
							e.stopPropagation();
							focused = node.id;
							selectNode(node);
						}}>
						<svg
							class="indicator"
							class:checked={check_state === 'checked'}
							class:indeterminate={check_state === 'indeterminate'}
							class:animating-check={check_anim.get(node.id) === 'check'}
							class:animating-uncheck={check_anim.get(node.id) === 'uncheck'}
							viewBox="0 0 24 24"
							width="18"
							height="18"
							fill="none">
							<rect
								class="box"
								x="2"
								y="2"
								width="20"
								height="20"
								rx="3"
								stroke-width="2" />
							{#if check_state === 'indeterminate'}
								<line
									class="dash"
									x1="7"
									y1="12"
									x2="17"
									y2="12"
									stroke-width="2.5"
									stroke-linecap="round" />
							{:else}
								<path
									class="mark"
									d="M6 12.5 L10 16.5 L18 8"
									stroke-width="2.5"
									stroke-linecap="round"
									stroke-linejoin="round" />
							{/if}
						</svg>
					</button>
				{/if}

				<!-- Node content -->
				{#if node_content}
					{@render node_content({ node, level })}
				{:else}
					<span class="content">
						{#if node.icon}
							<span class="icon">
								<node.icon />
							</span>
						{/if}
						<span
							class="label"
							{@attach tooltip(cut_label_id === node.id ? node.label : '')}>
							{#if is_filtering}
								{#each highlightMatch(node.label, filter_term) as part}
									{#if part.bold}<mark>{part.text}</mark>{:else}{part.text}{/if}
								{/each}
							{:else}
								{node.label}
							{/if}
						</span>
					</span>
				{/if}
			</div>

			{#if load_failed_ids.has(node.id)}
				<div
					class="load-error"
					role="alert"
					style:padding-left="calc({level} * var(--_indent))">
					<span>Couldn't load</span>
					<!-- Its own Enter/Space: the tree's key handler would claim them -->
					<button
						type="button"
						class="retry"
						onclick={() => expandNode(node)}
						{@attach ripple({ opacity: 0.12 })}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
						}}>
						Retry
					</button>
				</div>
			{/if}

			<!-- Children container with grid expand animation -->
			{#if has_kids && children.length > 0 && mounted_ids.has(node.id)}
				<div class="children" class:show={shown_ids.has(node.id)}>
					<ul role="group" style:--line-offset="calc({level - 1} * var(--_indent))">
						{#each children as child, child_index (child.id)}
							{@render treeNode(child, level + 1, child_index)}
						{/each}
					</ul>
				</div>
			{/if}
		</li>
	{/if}
{/snippet}

<style>
	/* Registered so the active-path tint can ease out as an interpolated
	   color (unsupported browsers degrade to a discrete switch) */
	@property --_tree-rail {
		syntax: '<color>';
		inherits: true;
		initial-value: transparent;
	}

	/* ========== Tree Container ========== */
	.tree {
		/* Per-level indentation step — override with --tree-indent. 20px: at the
		   old 12px a nested level barely registered against its parent. */
		--_indent: var(--tree-indent, 1.25rem);
		width: 100%;
		/* Inline-size container so the row press can compute a fixed-pixel scale
		   from 100cqi (see .row:active). Safe: width is explicitly 100%, so the
		   intrinsic sizing that containment disables is never used. */
		container-type: inline-size;
		list-style: none;
		margin: 0;
		padding: 0;
		outline: none;
		color: light-dark(var(--color-text, #1a1a1a), var(--color-text, #f5f5f5));
		font-size: 0.875rem;
		-webkit-user-select: none;
		user-select: none;
		/* The gap of a drag is placed from here */
		position: relative;

		/* Only surface the ring for keyboard (Tab) focus — :not(.pointer-focus)
		   suppresses Chromium's modifier-held-click :focus-visible match so
		   ctrl/shift multi-select clicks don't flash the container outline. */
		&:focus-visible:not(.pointer-focus) {
			box-shadow: inset 0 0 0 2px var(--focus-ring-color, var(--color-action, #1976d2));
			border-radius: 8px;
			@supports (corner-shape: squircle) {
				corner-shape: squircle;
				border-radius: calc(8px * var(--squircle-ratio, 2));
			}
		}
	}

	/* ========== Tree Node ========== */
	.node {
		list-style: none;
		position: relative;
	}

	/* ========== Node Row ========== */
	.row {
		display: flex;
		align-items: center;
		gap: 0.125rem;
		padding: 0.25rem 0.5rem 0.25rem 0;
		cursor: pointer;
		border-radius: 8px;
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(8px * var(--squircle-ratio, 2));
		}
		position: relative;
		/* Keeps the ripple (z-index -1) above the row's own background */
		isolation: isolate;
		min-height: 1.75rem;
		transition:
			background-color 100ms ease,
			translate 200ms ease,
			scale 200ms ease;

		@media (hover: hover) {
			&:is(:hover, .hovered) {
				background: light-dark(
					rgb(from var(--color-text, #000) r g b / 0.06),
					rgb(from var(--color-text, #fff) r g b / 0.08)
				);
				transition:
					translate 200ms ease,
					scale 200ms ease;
			}
		}

		&:active {
			translate: 0px 2px;
			/* Two-axis press: x gives up --press-shrink of width regardless of
			   row width (tan∘atan2 divides the two lengths; 100cqi is the .tree
			   container); y squashes by Button's press ratio, which is what makes
			   the press read as a press. Plain fallback first for engines without
			   trig/cqi. */
			scale: 0.98 var(--press-scale-y, 0.85);
			scale: clamp(0.9, 1 - tan(atan2(var(--press-shrink, 20px), 100cqi)), 1)
				var(--press-scale-y, 0.85);
		}
	}

	.node.disabled > .row:active {
		translate: none;
		scale: none;
	}

	.node.selected > .row {
		background: light-dark(
			rgb(from var(--color-action, #1976d2) r g b / 0.1),
			rgb(from var(--color-action, #5c9ce6) r g b / 0.15)
		);
	}

	/* Flatten touching corners between visually adjacent highlighted nodes */
	.node.selected > .row.adj-bottom {
		border-bottom-left-radius: 0;
		border-bottom-right-radius: 0;
	}

	.node.selected > .row.adj-top {
		border-top-left-radius: 0;
		border-top-right-radius: 0;
	}

	@media (hover: hover) {
		.row:is(:hover, .hovered).adj-bottom {
			border-bottom-left-radius: 0;
			border-bottom-right-radius: 0;
		}

		.row:is(:hover, .hovered).adj-top {
			border-top-left-radius: 0;
			border-top-right-radius: 0;
		}
	}

	@media (hover: hover) {
		.node.selected > .row:is(:hover, .hovered) {
			background: light-dark(
				rgb(from var(--color-action, #1976d2) r g b / 0.15),
				rgb(from var(--color-action, #5c9ce6) r g b / 0.22)
			);
			transition: translate 200ms ease;
		}
	}

	.node.focused > .row {
		outline: 2px solid var(--color-action, #1976d2);
		outline-offset: -2px;
		border-radius: var(--radius-md, 4px);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-md, 4px) * var(--squircle-ratio, 2));
		}
	}

	.node.disabled > .row {
		opacity: 0.5;
		pointer-events: none;
	}

	/* ========== Dense / Comfortable ========== */
	.tree.dense .row {
		padding-top: 0.0625rem;
		padding-bottom: 0.0625rem;
		min-height: 1.375rem;
		font-size: 0.8125rem;
	}

	.tree.comfortable .row {
		padding-top: 0.5rem;
		padding-bottom: 0.5rem;
		min-height: 2.25rem;
	}

	/* ========== Chevron Button ========== */
	.chevron {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 1.25rem;
		height: 1.25rem;
		flex-shrink: 0;
		padding: 0;
		margin: 0;
		border: none;
		background: none;
		cursor: pointer;
		color: light-dark(var(--color-text-muted, #888), var(--color-text-muted, #999));
		border-radius: var(--radius-md, 4px);
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(var(--radius-md, 4px) * var(--squircle-ratio, 2));
		}

		transition: background-color 300ms ease;

		&:not(.has-children) {
			visibility: hidden;
		}

		@media (hover: hover) {
			&:hover {
				background: light-dark(
					rgb(from var(--color-text, #000) r g b / 0.08),
					rgb(from var(--color-text, #fff) r g b / 0.1)
				);
				transition: none;
			}
		}
	}

	.chevron-icon {
		transition: transform 200ms ease;

		&.rotated {
			transform: rotate(90deg);
		}
	}

	/* ========== Spinner ==========
	 * Combines a non-linear rotation with a dasharray sweep to mimic the
	 * easing used by <Progress />. The rotation uses cubic-bezier for an
	 * organic pace; the stroke offset/length animation gives the typical
	 * "elastic chase" look found on Material-style indeterminate spinners. */
	.spinner {
		color: light-dark(var(--color-action, #1976d2), var(--color-action, #5c9ce6));
		animation: tree-spin 1.4s cubic-bezier(0.4, 0, 0.2, 1) infinite;

		circle {
			transform-origin: center;
			animation: tree-spinner-dash 1.4s ease-in-out infinite;
		}
	}

	@keyframes tree-spin {
		0% {
			transform: rotate(0deg);
		}
		100% {
			transform: rotate(360deg);
		}
	}
	@keyframes tree-spinner-dash {
		0% {
			stroke-dasharray: 1, 38;
			stroke-dashoffset: 0;
		}
		50% {
			stroke-dasharray: 22, 38;
			stroke-dashoffset: -9;
		}
		100% {
			stroke-dasharray: 22, 38;
			stroke-dashoffset: -28;
		}
	}

	/* ========== Checkbox ========== */
	.checkbox {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 1.25rem;
		height: 1.25rem;
		padding: 0;
		margin: 0 0.125rem;
		border: none;
		background: none;
		cursor: pointer;
		color: light-dark(var(--color-text, #1a1a1a), var(--color-text, #f5f5f5));
	}

	/* Same animation technique as form/Checkbox.svelte: the check path is
	   always rendered and drawn via stroke-dashoffset; the animating-* classes
	   add the elastic draw + box pulse on check and the fast retract on uncheck. */
	.indicator {
		flex-shrink: 0;

		.box {
			stroke: light-dark(var(--color-text-muted, #999), var(--color-text-muted, #777));
			fill: transparent;
			transition:
				stroke 150ms ease,
				fill 150ms ease;
		}

		.mark {
			stroke: transparent;
			fill: none;
			stroke-dasharray: 28;
			stroke-dashoffset: 28;
			transition:
				stroke-dashoffset 250ms ease,
				stroke 150ms ease;
		}

		.dash {
			stroke: transparent;
			transition: stroke 150ms ease;
		}

		&.checked {
			.box {
				stroke: var(--color-action, #1976d2);
				fill: var(--color-action, #1976d2);
			}
			.mark {
				stroke: var(--color-bg, #fff);
				stroke-dashoffset: 0;
			}
		}

		&.indeterminate {
			.box {
				stroke: var(--color-action, #1976d2);
				fill: var(--color-action, #1976d2);
			}
			.dash {
				stroke: var(--color-bg, #fff);
			}
		}

		/* Check-in: elastic checkmark draw with overshoot + scale pulse */
		&.animating-check {
			animation: box-pulse 350ms var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));

			.mark {
				stroke-dashoffset: 0;
				transition: stroke-dashoffset 300ms
					var(--ease-spring, cubic-bezier(0.34, 1.56, 0.64, 1));
			}
		}

		/* Uncheck: visible stroke retraction, box holds fill then fades */
		&.animating-uncheck {
			.mark {
				stroke: var(--color-bg, #fff);
				stroke-dashoffset: 28;
				transition: stroke-dashoffset 50ms cubic-bezier(0.4, 0, 0.2, 1);
			}
			.box {
				stroke: var(--color-action, #1976d2);
				fill: var(--color-action, #1976d2);
			}
		}
	}

	@keyframes box-pulse {
		0% {
			transform: scale(1);
		}
		40% {
			transform: scale(1.1);
		}
		100% {
			transform: scale(1);
		}
	}

	/* ========== Node Content ========== */
	.content {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		flex: 1;
		min-width: 0;
		overflow: hidden;
	}

	.icon {
		display: flex;
		align-items: center;
		flex-shrink: 0;
		color: light-dark(var(--color-text-muted, #666), var(--color-text-muted, #aaa));
	}

	.label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;

		/* No hover to show a cut-off label in a tooltip: wrap it instead */
		@media (hover: none) {
			white-space: normal;
			overflow-wrap: anywhere;
		}

		mark {
			background: light-dark(
				rgb(from var(--color-action, #1976d2) r g b / 0.2),
				rgb(from var(--color-action, #5c9ce6) r g b / 0.3)
			);
			color: inherit;
			border-radius: 2px;
			padding: 0 1px;
		}
	}

	/* ========== Children Container (Expand Animation) ========== */
	.children {
		display: grid;
		grid-template-rows: min-content 0fr;
		transition:
			grid-template-rows 200ms ease,
			opacity 150ms;
		opacity: 0;

		&::before {
			content: '';
		}

		> :global(ul) {
			overflow: hidden;
			visibility: hidden;
			transition-behavior: allow-discrete;
			transition: visibility 0ms 200ms;
			list-style: none;
			margin: 0;
			padding: 0;
		}

		&.show {
			grid-template-rows: min-content 1fr;
			opacity: 1;

			> :global(ul) {
				visibility: visible;
				transition: visibility 0ms;
			}
		}
	}

	/* ========== Connecting Lines ========== */
	/* Each group's rail color lives in --_tree-rail on its ul; the pseudo
	   elements below just borrow it via var(). Every ul sets its own value,
	   so a tinted group never leaks into nested groups. The transition here
	   governs the OUT fade of the active-path tint (the IN snaps, below). */
	.tree.show-lines .children > :global(ul) {
		position: relative;
		--_tree-rail: light-dark(
			rgb(from var(--color-text, #000) r g b / 0.22),
			rgb(from var(--color-text, #fff) r g b / 0.26)
		);
		transition: --_tree-rail 200ms ease;
	}

	/*
	 * Guides are drawn per child: every node but the last carries a vertical
	 * segment spanning its full height (subtree included), and the last
	 * child carries an L running from its top to the vertical center of its
	 * own row before curving toward the label — so the foot stays centered
	 * on the text no matter how tall the row renders. clip-path reveals
	 * each segment top-to-bottom with a per-row stagger (--i) on expand.
	 */
	.tree.show-lines .node > .children > :global(ul > .node:not(:last-child))::before,
	.tree.show-lines .node > .children > :global(ul > .node:last-child > .row)::before {
		content: '';
		position: absolute;
		top: 0;
		left: calc(0.625rem + var(--line-offset, 0px));
		border-left: 1.5px solid var(--_tree-rail);
		pointer-events: none;
		clip-path: inset(0 0 100% 0);
		/* governs the retract on collapse */
		transition: clip-path 150ms ease;
	}

	.tree.show-lines .node > .children > :global(ul > .node:not(:last-child))::before {
		bottom: 0;
	}

	.tree.show-lines .node > .children > :global(ul > .node:last-child > .row)::before {
		height: 50%;
		/* The foot reaches most of the way to the child's label. */
		width: calc(var(--_indent) * 0.6);
		border-bottom: 1.5px solid var(--_tree-rail);
		border-bottom-left-radius: 0.375rem;
	}

	/* Soften where a multi-row rail emerges from its parent row */
	.tree.show-lines
		.node
		> .children
		> :global(ul > .node:first-child:not(:last-child))::before {
		/* Eased (smoothstep, 13 stops): a linear fade ends in a visible step */
		mask-image: linear-gradient(
			to bottom,
			rgb(0 0 0 / 0) 0rem,
			rgb(0 0 0 / 0.0197) 0.0417rem,
			rgb(0 0 0 / 0.0741) 0.0833rem,
			rgb(0 0 0 / 0.1563) 0.125rem,
			rgb(0 0 0 / 0.2593) 0.1667rem,
			rgb(0 0 0 / 0.3762) 0.2083rem,
			rgb(0 0 0 / 0.5) 0.25rem,
			rgb(0 0 0 / 0.6238) 0.2917rem,
			rgb(0 0 0 / 0.7407) 0.3333rem,
			rgb(0 0 0 / 0.8438) 0.375rem,
			rgb(0 0 0 / 0.9259) 0.4167rem,
			rgb(0 0 0 / 0.9803) 0.4583rem,
			rgb(0 0 0 / 1) 0.5rem
		);
	}

	.tree.show-lines .node > .children.show > :global(ul > .node:not(:last-child))::before,
	.tree.show-lines
		.node
		> .children.show
		> :global(ul > .node:last-child > .row)::before {
		clip-path: inset(0 0 0 0);
		transition: clip-path 200ms ease-out calc(min(80ms + var(--i, 0) * 40ms, 400ms));
	}

	/* Active path: tint the rail of the group containing the hovered,
	   selected, or keyboard-focused row — snap in (transition: none here),
	   ease out (the --_tree-rail transition on the base ul rule above) */
	.tree.show-lines .children > :global(ul:has(> .node.selected)),
	.tree.show-lines .children > :global(ul:has(> .node.focused)) {
		--_tree-rail: light-dark(
			rgb(from var(--color-action, #1976d2) r g b / 0.5),
			rgb(from var(--color-action, #5c9ce6) r g b / 0.55)
		);
		transition: none;
	}
	@media (hover: hover) {
		.tree.show-lines .children > :global(ul:has(> .node > .row:hover)) {
			--_tree-rail: light-dark(
				rgb(from var(--color-action, #1976d2) r g b / 0.5),
				rgb(from var(--color-action, #5c9ce6) r g b / 0.55)
			);
			transition: none;
		}
	}

	/* Shown under a node whose load_children rejected */
	.load-error {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding-block: 0.25rem;
		font-size: var(--text-sm, 0.875rem);
		color: var(--color-text-muted, #6b7280);

		.retry {
			border: none;
			background: none;
			padding: 0;
			font: inherit;
			color: var(--color-action, #1976d2);
			text-decoration: underline;
			cursor: pointer;
			/* Holds the ripple (z-index -1) above its own hover tint */
			position: relative;
			isolation: isolate;
			border-radius: 4px;
			transition:
				background-color 300ms ease,
				translate 200ms ease,
				scale 200ms ease;

			@media (hover: hover) {
				&:hover {
					background: rgb(from var(--color-action, #1976d2) r g b / 0.1);
					transition:
						translate 200ms ease,
						scale 200ms ease;
				}
			}

			&:active {
				translate: 0 0.95px;
				scale: 0.952;
			}

			&:focus-visible {
				outline: 2px solid var(--focus-ring-color, var(--color-action, #1976d2));
				outline-offset: 2px;
			}
		}
	}

	/* ========== Drag-and-Drop ========== */
	/* The node a drag goes into */
	.node.drop-inside > .row {
		outline: 2px solid var(--color-action, #1976d2);
		outline-offset: -2px;
		border-radius: 8px;
		@supports (corner-shape: squircle) {
			corner-shape: squircle;
			border-radius: calc(8px * var(--squircle-ratio, 2));
		}
		background: light-dark(
			rgb(from var(--color-action, #1976d2) r g b / 0.08),
			rgb(from var(--color-action, #5c9ce6) r g b / 0.12)
		);
		/* Or can't */
		.node.drop-refused > & {
			outline-color: rgb(from var(--color-error, #d32f2f) r g b / 0.6);
			background: none;
		}
	}

	/* The rows slide past a group's end, and light up only where the drag says */
	.tree.moving .row {
		pointer-events: none;
	}

	.tree:is(.dragging, .sliding) {
		.children {
			transition: none;
		}

		.children.show > :global(ul) {
			overflow: visible;
		}
	}

	/* The guides don't match the rows while those move; they fade back in when it's done */
	.tree.show-lines:is(.dragging, .sliding) .children > :global(ul) {
		--_tree-rail: transparent !important;
		transition: none;
	}

	/* The drag's grip takes the place of the arrow */
	.drag-layer {
		list-style: none;

		.chevron {
			visibility: hidden;
		}
	}

	/* ========== Skeleton ========== */
	.tree.skeleton {
		pointer-events: none;
	}

	/* Mirrors .row metrics (incl. dense/comfortable) so each placeholder
	   row is exactly the height of the real row it stands in for. */
	.skeleton-node {
		display: flex;
		align-items: center;
		gap: 0.125rem;
		padding: 0.25rem 0.5rem 0.25rem 0;
		min-height: 1.75rem;
	}

	.tree.dense .skeleton-node {
		padding-top: 0.0625rem;
		padding-bottom: 0.0625rem;
		min-height: 1.375rem;
		font-size: 0.8125rem;
	}

	.tree.comfortable .skeleton-node {
		padding-top: 0.5rem;
		padding-bottom: 0.5rem;
		min-height: 2.25rem;
	}

	.skeleton-chevron,
	.skeleton-bar {
		position: relative;
		overflow: hidden;
		background: var(--skeleton-bg, rgb(from var(--color-text, #888) r g b / 0.1));

		&::after {
			content: '';
			position: absolute;
			inset: 0;
			transform: translateX(-100%);
			background-image: linear-gradient(
				105deg,
				transparent 25%,
				var(--skeleton-sheen, rgb(from var(--color-text, #888) r g b / 0.12)) 50%,
				transparent 75%
			);
			animation: delight-skeleton-shimmer var(--skeleton-duration, 2.4s) ease-in-out
				infinite;
			animation-delay: var(--shimmer-delay, 0s);
		}
	}

	/* The real chevron button occupies a 1.25rem slot; the visible placeholder
	   is the icon-sized square centered inside it. */
	.skeleton-chevron {
		width: 0.875rem;
		height: 0.875rem;
		margin: 0.1875rem;
		flex-shrink: 0;
		border-radius: var(--radius-sm, 2px);
	}

	/* The bar is padded out to 1lh by its margins so the placeholder row grows
	   with the inherited line-height exactly like the real label's line box. */
	.skeleton-bar {
		height: 0.7em;
		margin-block: calc((1lh - 0.7em) / 2);
		border-radius: var(--radius-full, 1e5px);
	}

	@keyframes -global-delight-skeleton-shimmer {
		0% {
			transform: translateX(-100%);
		}
		55%,
		100% {
			transform: translateX(100%);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.skeleton-chevron::after,
		.skeleton-bar::after {
			animation: none;
		}
		.chevron-icon {
			transition: none;
		}
		.indicator {
			animation: none;
			.mark {
				transition: none;
			}
		}
		.children {
			transition: none;
		}
		.spinner {
			animation: none;
		}
		.tree.show-lines .node > .children > :global(ul > .node:not(:last-child))::before,
		.tree.show-lines .node > .children > :global(ul > .node:last-child > .row)::before,
		.tree.show-lines
			.node
			> .children.show
			> :global(ul > .node:not(:last-child))::before,
		.tree.show-lines
			.node
			> .children.show
			> :global(ul > .node:last-child > .row)::before {
			clip-path: none;
			transition: none;
		}
	}

	.no-matches {
		list-style: none;
		padding: 0.5em 0.75em;
		color: light-dark(var(--color-text-muted, #666), var(--color-text-muted, #aaa));
	}
</style>
