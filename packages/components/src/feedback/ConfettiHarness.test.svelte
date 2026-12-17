<script lang="ts">
	import { onMount } from 'svelte';
	import Confetti from './Confetti.svelte';

	let { expose }: { expose: (set_count: (count: number) => void) => void } = $props();

	let particle_count = $state(50);
	onMount(() => expose((count) => (particle_count = count)));
</script>

<Confetti active preset="cannon" duration={10000} {particle_count} />
