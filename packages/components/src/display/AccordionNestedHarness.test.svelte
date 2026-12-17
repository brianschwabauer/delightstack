<!-- Test fixture: an accordion whose first item holds a nested accordion (excluded from the package) -->
<script lang="ts">
	import Accordion from './Accordion.svelte';
</script>

<Accordion>
	<Accordion title="Outer one">
		<Accordion>
			<Accordion title="Inner one">Inner</Accordion>
			<Accordion title="Inner two">Inner</Accordion>
		</Accordion>
	</Accordion>
	<Accordion title="Outer two">Two</Accordion>
</Accordion>
