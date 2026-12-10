<script lang="ts">
	import ServiceCard from './lib/ServiceCard.svelte';
	import ServiceDetails from './lib/ServiceDetails.svelte';
	import Sonar from './lib/Sonar.svelte';
	import type { BadgeBox } from './lib/sonar/scene';
	import type { Stack } from './lib/types/Stack';

	const stack: Promise<Stack> = fetch('/api/stack').then(async (response) => {
		if (!response.ok) throw new Error(await response.text());
		return response.json();
	});

	/** Hover a point this long before its card shows, so crossing a crowded area does not flicker. */
	const HOVER_DELAY = 60;

	let selected = $state<string | null>(null);
	let hovered = $state<string | null>(null);
	let anchor = $state<BadgeBox | null>(null);
	let pointed = $state<string | null>(null);
	/** The service whose details are open, over the whole map. */
	let details = $state<string | null>(null);
	let hoverTimer: ReturnType<typeof setTimeout> | undefined;

	/** A hovered point shows its card over the pinned one, which comes back once the pointer leaves. */
	const shown = $derived(hovered ?? selected);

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
		{stack}
		{selected}
		tracked={shown}
		{pointed}
		onselect={select}
		onhover={hover}
		onanchor={(box) => (anchor = box)}
	/>
	<p class="status">{stack.name} · {stack.services.length} services</p>
	{@const service = stack.services.find((s) => s.name === shown)}
	<!-- The badge of a newly shown service is only known from the next frame on. The details take
	     the place of the card while they are open. -->
	{#if service && anchor?.name === service.name && !details}
		{#key service.name}
			<ServiceCard
				{stack}
				{service}
				{anchor}
				pinned={service.name === selected}
				onselect={select}
				onpoint={(name) => (pointed = name)}
				ondetails={() => (details = service.name)}
				onclose={() => select(null)}
			/>
		{/key}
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
		font-size: 0.8rem;
		opacity: 0.7;
	}

	.error {
		color: var(--danger);
		opacity: 1;
	}
</style>
