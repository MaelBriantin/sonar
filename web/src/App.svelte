<script lang="ts">
	import ServiceCard from './lib/ServiceCard.svelte';
	import ServiceDetails from './lib/ServiceDetails.svelte';
	import Sonar from './lib/Sonar.svelte';
	import type { Rect } from './lib/sonar/placement';
	import type { BadgeBox } from './lib/sonar/scene';
	import type { Stack } from './lib/types/Stack';

	const stack: Promise<Stack> = fetch('/api/stack').then(async (response) => {
		if (!response.ok) throw new Error(await response.text());
		return response.json();
	});

	/** Hover a point this long before its card shows, so crossing a crowded area does not flicker. */
	const HOVER_DELAY = 600;

	let selected = $state<string | null>(null);
	let hovered = $state<string | null>(null);
	let anchors = $state<BadgeBox[]>([]);
	/** Where each open card is, so the next one keeps clear of it. */
	let cards = $state<Record<string, Rect>>({});
	let sonar = $state<Sonar>();
	let pointed = $state<string | null>(null);
	/** The service whose details are open, over the whole map. */
	let details = $state<string | null>(null);
	let hoverTimer: ReturnType<typeof setTimeout> | undefined;

	/** The pinned card stays open: a hovered point shows its own card next to it, on top. */
	const shown = $derived([...new Set([selected, hovered])].filter((name) => name !== null));

	function select(name: string | null) {
		selected = name;
		pointed = null;
	}

	function hover(name: string | null) {
		clearTimeout(hoverTimer);
		if (name) hoverTimer = setTimeout(() => (hovered = name), HOVER_DELAY);
		else hovered = null;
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
		onselect={select}
		onhover={hover}
		onanchors={(boxes) => (anchors = boxes)}
	/>
	<p class="status">{stack.name} · {stack.services.length} services</p>
	<!-- The badge of a newly shown service is only known from the next frame on. The details take
	     the place of the cards while they are open. -->
	{#if !details}
		{#each shown as name (name)}
			{@const service = stack.services.find((s) => s.name === name)}
			{@const anchor = anchors.find((box) => box.name === name)}
			{#if service && anchor}
				<ServiceCard
					{stack}
					{service}
					{anchor}
					{shown}
					others={Object.entries(cards)
						.filter(([other]) => other !== name && shown.includes(other))
						.map(([, rect]) => rect)}
					obstacles={() => sonar?.obstacles() ?? { links: [], points: [] }}
					onplace={(rect) => (cards[name] = rect)}
					pinned={name === selected}
					onselect={select}
					onpoint={(point) => (pointed = point)}
					ondetails={() => (details = name)}
					onclose={() => select(null)}
				/>
			{/if}
		{/each}
	{/if}
	{@const opened = stack.services.find((s) => s.name === details)}
	{#if opened}
		<ServiceDetails service={opened} onclose={() => (details = null)} />
	{/if}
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

	.error {
		color: var(--danger);
		opacity: 1;
	}
</style>
