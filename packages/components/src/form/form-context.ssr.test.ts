/**
 * A control that takes its value from the Form has it in its first render, the
 * server's HTML included. Read only in an effect, it drew its default first and
 * then moved: a slider glided from its minimum, a radio's dot animated in.
 */
import { describe, expect, it } from 'vitest';
import type { Component } from 'svelte';
import { render } from 'svelte/server';
import type { FormContext } from './Form.svelte';
import Checkbox from './Checkbox.svelte';
import Input from './Input.svelte';
import Range from './Range.svelte';
import Rating from './Rating.svelte';
import Select from './Select.svelte';
import Toggle from './Toggle.svelte';
import RadioGroupHarness from './RadioGroupHarness.test.svelte';

function fakeForm(data: Record<string, unknown>): FormContext {
	return {
		data,
		errors: {},
		touched: {},
		is_dirty: false,
		is_submitting: false,
		is_valid: true,
		disabled: false,
		validate_on: 'blur',
		register() {},
		unregister() {},
		setValue(name, value) {
			data[name] = value;
		},
		getValue: (name) => data[name],
		setTouched() {},
		validateField() {},
	};
}

const context = (data: Record<string, unknown>) => new Map([['form', fakeForm(data)]]);

describe('Form values in the server render', () => {
	it("draws a Range at the form's value", () => {
		const { body } = render(Range, {
			props: { name: 'volume', label: 'Volume' },
			context: context({ volume: 70 }),
		});
		expect(body).toMatch(/aria-valuenow="70"/);
	});

	it("checks the RadioGroup's radio from the form", () => {
		const { body } = render(RadioGroupHarness, {
			props: {},
			context: context({ choice: 'c' }),
		});
		const checked =
			body.match(/aria-checked="true"[^>]*>|<[^>]*aria-checked="true"/g) ?? [];
		expect(checked).toHaveLength(1);
		expect(body).toMatch(/value="c"[^>]*checked|checked[^>]*value="c"/);
	});

	it("fills an Input with the form's value, its label already up", () => {
		const { body } = render(Input, {
			props: { name: 'city', label: 'City' },
			context: context({ city: 'Lisbon' }),
		});
		expect(body).toMatch(/<input[^>]*value="Lisbon"/);
		expect(body).toMatch(/class="[^"]*\bfloated\b/);
	});

	it('checks a Checkbox from the form', () => {
		const { body } = render(Checkbox, {
			props: { name: 'agree', label: 'Agree' },
			context: context({ agree: true }),
		});
		expect(body).toMatch(/aria-checked="true"/);
	});

	it('turns a Toggle on from the form', () => {
		// Toggle is generic over its three-state mode, which render() can't infer
		const TwoStateToggle = Toggle as unknown as Component<{
			name: string;
			label: string;
		}>;
		const { body } = render(TwoStateToggle, {
			props: { name: 'alerts', label: 'Alerts' },
			context: context({ alerts: true }),
		});
		expect(body).toMatch(/<input[^>]*checked/);
	});

	it("fills a Rating's stars from the form", () => {
		const { body } = render(Rating, {
			props: { name: 'score', label: 'Score' },
			context: context({ score: 3 }),
		});
		expect(body).toMatch(/aria-valuenow="3"/);
	});

	it("shows a Select's choice from the form, its label already up", () => {
		const { body } = render(Select, {
			props: { name: 'fruit', label: 'Fruit', options: [{ value: 'fig', label: 'Fig' }] },
			context: context({ fruit: 'fig' }),
		});
		expect(body).toMatch(/class="single-value[^"]*">Fig</);
		expect(body).toMatch(/<label[^>]*class="[^"]*\bfloated\b/);
	});
});
