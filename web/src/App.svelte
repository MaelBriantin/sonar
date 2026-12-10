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

	/** The service whose card is open: a click opens it, hovering only lights up its links. */
	let selected = $state<string | null>(null);
	let anchors = $state<BadgeBox[]>([]);
	let sonar = $state<Sonar>();
	let pointed = $state<string | null>(null);
	/** Where the open card is on screen. */
	let cover = $state<Rect | null>(null);
	/** Where the card was when its details opened: they grow out of it and fold back into it. */
	let origin = $state<{ card: Rect | null; badge: BadgeBox | null }>({ card: null, badge: null });
	/** The service whose details are open, over the whole map. */
	let details = $state<string | null>(null);
	const shown = $derived(selected === null ? [] : [selected]);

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
		onselect={select}
		onanchors={(boxes) => (anchors = boxes)}
	/>
	<p class="status">{stack.name} · {stack.services.length} services</p>
	<!-- The badge of a newly shown service is only known from the next frame on. The details hide
	     the card while they are open. -->
	{#each shown as name (name)}
		{@const service = stack.services.find((s) => s.name === name)}
		{@const anchor = anchors.find((box) => box.name === name)}
		{#if service && anchor}
			<ServiceCard
				{stack}
				{service}
				{anchor}
				obstacles={() => sonar?.obstacles() ?? { links: [], points: [] }}
				onselect={select}
				onpoint={(point) => (pointed = point)}
				ondetails={() => {
					origin = { card: cover, badge: anchor };
					details = name;
				}}
				onclose={() => select(null)}
				oncover={(rect) => (cover = rect)}
				hidden={details !== null}
			/>
		{/if}
	{/each}
	{@const opened = stack.services.find((s) => s.name === details)}
	{#if opened}
		<ServiceDetails
			service={opened}
			from={origin.card}
			badge={origin.badge}
			onclose={() => (details = null)}
			ondismiss={() => {
				details = null;
				select(null);
			}}
		/>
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
