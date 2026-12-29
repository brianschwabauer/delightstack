<script>
	import { Input } from '@delightstack/components/form';

	let selectedCity = $state('');

	const cities = [
		{ value: 'New York, NY', label: 'New York' },
		{ value: 'Los Angeles, CA', label: 'Los Angeles' },
		{ value: 'Chicago, IL', label: 'Chicago' },
		{ value: 'Houston, TX', label: 'Houston' },
		{ value: 'Phoenix, AZ', label: 'Phoenix' },
		{ value: 'Philadelphia, PA', label: 'Philadelphia' },
		{ value: 'San Antonio, TX', label: 'San Antonio' },
		{ value: 'San Diego, CA', label: 'San Diego' },
	];
</script>

<Input
	label="City"
	options={cities}
	bind:value={selectedCity}
	placeholder="Search cities..." />
