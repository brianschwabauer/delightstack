<script>
	import { ButtonGroup, Button } from '@delightstack/components/actions';

	let view = $state('day');
</script>

<div style="display: grid; gap: 12px; width: 100%">
	<ButtonGroup stretch bind:value={view} aria-label="Calendar view">
		<Button value="day">Day</Button>
		<Button value="week">Week</Button>
		<Button value="month">Month</Button>
	</ButtonGroup>
	<ButtonGroup stretch outline aria-label="Reply actions">
		<Button>Reply</Button>
		<Button>Forward</Button>
	</ButtonGroup>
</div>
