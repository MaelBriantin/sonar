<script lang="ts">
	import {
		CONDITION_COLOR,
		CONDITION_LABEL,
		CONDITIONS,
		conditionOf,
		follow,
		followFlows,
		keptObserved,
		observe,
		type Observed,
		type Condition,
		type LiveView
	} from './lib/live';
	import { isActive } from './lib/stack';
	import ServiceCard from './lib/ServiceCard.svelte';
	import Sonar from './lib/Sonar.svelte';
	import { tooltip } from './lib/tooltip';
	import type { Rect } from './lib/sonar/placement';
	import type { BadgeBox, Chain } from './lib/sonar/scene';
	import type { Flow } from './lib/types/Flow';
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
	/** The condition the legend singles out on the map. */
	let picked = $state<Condition | null>(null);

	$effect(() => follow((view) => (live = view)));

	/** The traffic between services over the last second. */
	let flows = $state.raw<Flow[]>([]);
	/** Which chains of the pinned service light up, as its card switches them. */
	let chain = $state<Chain>({ down: true, up: false });
	/** The services seen talking, on this visit and earlier ones, once the stack is known. */
	let observed = $state.raw<Observed[]>([]);
	let stackName: string | null = null;
	stack.then((stack) => {
		stackName = stack.name;
		observed = keptObserved(stack.name);
	});
	$effect(() =>
		followFlows((links) => {
			flows = links;
			if (stackName) observed = observe(stackName, observed, links);
		})
	);

	function select(name: string | null) {
		selected = name;
		pointed = null;
	}
</script>

{#await stack}
	<p class="status">Scanning…</p>
{:then stack}
	{@const conditions = live?.available
		? stack.services.map((service) => ({
				name: service.name,
				condition: conditionOf(live, service.name, isActive(service))
			}))
		: null}
	{@const singled =
		picked === null ? [] : (conditions?.filter(({ condition }) => condition === picked) ?? [])}
	<Sonar
		bind:this={sonar}
		{stack}
		{selected}
		tracked={shown}
		{pointed}
		{cover}
		{live}
		{flows}
		{observed}
		{chain}
		highlighted={singled.length > 0 ? singled.map(({ name }) => name) : null}
		onselect={select}
		onanchors={(boxes) => (anchors = boxes)}
	/>
	<div class="status">
		<span>{stack.name} · {stack.services.length} services</span>
		<!-- A legend of the map, which singles out the services of a condition on a click. -->
		{#each CONDITIONS as condition (condition)}
			{@const count = conditions?.filter((entry) => entry.condition === condition).length ?? 0}
			{#if count > 0}
				<button
					class="condition"
					class:picked={picked === condition}
					style:--star={CONDITION_COLOR[condition]}
					onclick={() => (picked = picked === condition ? null : condition)}
				>
					<span class="mark" class:hollow={condition === 'stopped'}></span>
					{count}
					{CONDITION_LABEL[condition]}
				</button>
			{/if}
		{/each}
		{#if live && !live.available}
			<span class="muted" {@attach tooltip(live.reason)}>docker unavailable</span>
		{/if}
	</div>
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
				{observed}
				{chain}
				onchain={(switched) => (chain = switched)}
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
		display: flex;
		align-items: center;
		gap: 14px;
		margin: 0;
		font-size: 0.9rem;
		opacity: 0.7;
	}

	.condition {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 2px 8px;
		border: 1px solid transparent;
		border-radius: 999px;
	}

	.condition:hover,
	.condition.picked {
		border-color: var(--star);
	}

	/* The star of the condition, as on the map. */
	.mark {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--star);
		box-shadow: 0 0 6px var(--star);
	}

	.mark.hollow {
		background: none;
		box-shadow: inset 0 0 0 1.5px var(--star);
	}

	.muted {
		color: var(--muted);
	}

	.error {
		color: var(--danger);
		opacity: 1;
	}
</style>
