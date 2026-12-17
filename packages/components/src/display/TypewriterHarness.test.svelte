<script lang="ts">
	import Typewriter from './Typewriter.svelte';

	let completed = $state(0);
</script>

<!-- The handler reads the state it writes, as an app's counter would -->
<Typewriter text="Welcome." oncomplete={() => completed++} />
<p class="completed">{completed}</p>
