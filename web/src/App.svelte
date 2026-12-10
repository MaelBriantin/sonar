<script lang="ts">
	import { follow, isUp, type LiveView } from './lib/live';
	import ServiceCard from './lib/ServiceCard.svelte';
	import Sonar from './lib/Sonar.svelte';
	import { tooltip } from './lib/tooltip';
	import type { Rect } from './lib/sonar/placement';
	import type { BadgeBox } from './lib/sonar/scene';
	import type { Stack } from './lib/types/Stack';

	const stack: Promise<Stack> = fetch('/api/stack').then(async (response) => {
		if (!response.ok) throw new Error(await response.text());
		return response.json();
	});

	/** The service whose card is open: a click opens it, hovering only lights up its links. */
	let selected = $state<string | null>(null);
	let anchors = $state<BadgeBox[]>([]);
	let sonar = $state<Sonar>();
	let pointed = $state<string | null>(null);
	/** Where the open card is on screen. */
	let cover = $state<Rect | null>(null);
	const shown = $derived(selected === null ? [] : [selected]);
	/** What the containers are doing, as Docker says. */
	let live = $state.raw<LiveView | null>(null);
	const running = $derived(
		live?.available ? [...live.services.values()].filter((state) => isUp(state)).length : null
	);

	$effect(() => follow((view) => (live = view)));

	function select(name: string | null) {
		selected = name;
		pointed = null;
	}
</script>

{#await stack}
	<p class="status">Scanning…</p>
{:then stack}
	<Sonar
		bind:this={sonar}
		{stack}
		{selected}
		tracked={shown}
		{pointed}
		{cover}
		{live}
		onselect={select}
		onanchors={(boxes) => (anchors = boxes)}
	/>
	<p class="status">
		{stack.name} · {stack.services.length} services
		{#if running !== null}· {running} running{/if}
		{#if live && !live.available}
			<span class="muted" {@attach tooltip(live.reason)}>· docker unavailable</span>
		{/if}
	</p>
	<!-- The badge of a newly shown service is only known from the next frame on. -->
	{#each shown as name (name)}
		{@const service = stack.services.find((s) => s.name === name)}
		{@const anchor = anchors.find((box) => box.name === name)}
		{#if service && anchor}
			<ServiceCard
				{stack}
				{service}
				{anchor}
				{live}
				obstacles={() => sonar?.obstacles() ?? { links: [], points: [] }}
				onselect={select}
				onpoint={(point) => (pointed = point)}
				onclose={() => select(null)}
				oncover={(rect) => (cover = rect)}
			/>
		{/if}
	{/each}
{:catch error}
	<p class="status error">{error.message}</p>
{/await}

<style>
	.status {
		position: fixed;
		top: 1rem;
		left: 1.25rem;
		margin: 0;
		font-size: 0.9rem;
		opacity: 0.7;
	}

	.muted {
		color: var(--muted);
	}

	.error {
		color: var(--danger);
		opacity: 1;
	}
</style>
