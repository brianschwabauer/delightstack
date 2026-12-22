<script>
	import { Button, Popover } from '@delightstack/components/actions';

	let refElement = $state(undefined);
</script>

<Button bind:button_element={refElement}>Toggle popover</Button>
<Popover ref_element={refElement} open_on_click>
	<h2>Popover title</h2>
	<p>Flips and shifts to stay on screen.</p>
	<p>Click outside to dismiss.</p>
</Popover>
