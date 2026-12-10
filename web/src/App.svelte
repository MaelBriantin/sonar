<script lang="ts">
	import Sonar from './lib/Sonar.svelte';
	import type { Stack } from './lib/types/Stack';

	const stack: Promise<Stack> = fetch('/api/stack').then(async (response) => {
		if (!response.ok) throw new Error(await response.text());
		return response.json();
	});
</script>

{#await stack}
	<p class="status">Scanning…</p>
{:then stack}
	<Sonar {stack} />
	<p class="status">{stack.name} · {stack.services.length} services</p>
{:catch error}
	<p class="status error">{error.message}</p>
{/await}

<style>
	.status {
		position: fixed;
		top: 1rem;
		left: 1.25rem;
		margin: 0;
		font-size: 0.85rem;
		opacity: 0.7;
	}

	.error {
		color: #f87171;
		opacity: 1;
	}
</style>
