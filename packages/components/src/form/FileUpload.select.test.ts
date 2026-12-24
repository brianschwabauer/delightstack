// @vitest-environment happy-dom

/**
 * `onselect` gets the files just picked. It used to get the whole list, so an app
 * that uploads what it is handed uploaded the first pick again with the second.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import FileUpload from './FileUpload.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(() => {
	if (component) unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	const selected: string[][] = [];
	const target = document.body.appendChild(document.createElement('div'));
	component = mount(FileUpload, {
		target,
		props: {
			...props,
			onselect: ({ files }: { files: File[] }) => selected.push(files.map((f) => f.name)),
		},
	});
	flushSync();
	const input = target.querySelector<HTMLInputElement>('input[type="file"]')!;
	const pick = (...names: string[]) => {
		const transfer = new DataTransfer();
		for (const name of names)
			transfer.items.add(new File([name], name, { lastModified: 1 }));
		input.files = transfer.files;
		input.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
	};
	return { selected, pick };
}

describe('FileUpload onselect', () => {
	it('gets only the new files of a second pick', () => {
		const { selected, pick } = render({ multiple: true });
		pick('a.txt');
		pick('a.txt', 'b.txt', 'c.txt');
		expect(selected).toEqual([['a.txt'], ['b.txt', 'c.txt']]);
	});

	it('leaves out files over the limit', () => {
		const { selected, pick } = render({ multiple: true, max_files: 2 });
		pick('a.txt');
		pick('b.txt', 'c.txt');
		pick('d.txt');
		expect(selected).toEqual([['a.txt'], ['b.txt']]);
	});

	it('gets the replacement in a single upload', () => {
		const { selected, pick } = render({});
		pick('a.txt');
		pick('b.txt');
		expect(selected).toEqual([['a.txt'], ['b.txt']]);
	});
});
