<script lang="ts">
	import { flushSync, untrack } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { serviceDetail } from './api';
	import { isOverridden } from './origins';
	import { techIcon } from './tech';
	import TechIcon from './TechIcon.svelte';
	import {
		cardRect,
		defaultOffset,
		isShifted,
		placeCard,
		type Obstacles,
		type Offset,
		type Rect
	} from './sonar/placement';
	import type { BadgeBox } from './sonar/scene';
	import { dependents, isActive, routes } from './stack';
	import type { Service } from './types/Service';
	import type { ServiceDetail } from './types/ServiceDetail';
	import type { Stack } from './types/Stack';

	let {
		stack,
		service,
		anchor,
		shown,
		others,
		obstacles,
		onplace,
		pinned,
		onselect,
		onpoint,
		ondetails,
		onclose
	}: {
		stack: Stack;
		service: Service;
		anchor: BadgeBox;
		/** The services with an open card. */
		shown: string[];
		/** Where the other open cards are. */
		others: Rect[];
		obstacles: () => Obstacles;
		onplace: (rect: Rect) => void;
		/** Clicked rather than hovered: it stays and takes clicks. */
		pinned: boolean;
		onselect: (name: string) => void;
		/** The service a chip is hovered for, to single it out on the map. */
		onpoint: (name: string | null) => void;
		ondetails: () => void;
		onclose: () => void;
	} = $props();

	const WIDTH = 340;
	const UNFOLD_MS = 160;

	// Read right away: the card must know its final place when it starts unfolding.
	let innerWidth = $state(window.innerWidth);
	let innerHeight = $state(window.innerHeight);
	let height = $state(0);

	const detail = $derived(serviceDetail(service.name));
	const active = $derived(isActive(service));
	const icon = $derived(techIcon(service.tech));
	const usedBy = $derived(dependents(stack, service.name));
	const urls = $derived(routes(service));
	const byName = $derived(new Map(stack.services.map((s) => [s.name, s])));

	/** Chosen as the card opens, then kept: a card moving around on its own would be hard to read. */
	// svelte-ignore state_referenced_locally
	let offset = $state<Offset>(defaultOffset(anchor, { width: WIDTH }));
	const rect = $derived(
		cardRect(anchor, offset, { width: WIDTH, height }, { width: innerWidth, height: innerHeight })
	);

	/**
	 * Opens where it hides the least of the map and of the other cards. The other cards
	 * are read, not followed: they move when this one does, which would place it again, and so on.
	 */
	function place(cardHeight: number) {
		const best = untrack(() =>
			placeCard(
				anchor,
				{ width: WIDTH, height: cardHeight },
				{ width: innerWidth, height: innerHeight },
				obstacles(),
				others,
				shown
			)
		);
		if (best.dx !== offset.dx || best.dy !== offset.dy) offset = best;
	}

	$effect(() => {
		onplace(rect);
	});

	// Zooming or panning can push the card off its badge: it then looks for a better place.
	$effect(() => {
		const size = { width: WIDTH, height };
		const screen = { width: innerWidth, height: innerHeight };
		if (height > 0 && isShifted(anchor, offset, size, screen)) place(height);
	});

	let unfolded = false;

	/**
	 * Grows the card out of the badge `from`, and folds it back into it on the way out. The content
	 * fades in once the card has room for it, through `--reveal`.
	 */
	function unfold(node: HTMLElement, from: BadgeBox) {
		// The card has its size by now: it settles on its place before unfolding towards it. Only
		// then: folding back runs while other parts update, which a flush would break.
		if (!unfolded) {
			unfolded = true;
			place(node.offsetHeight);
			flushSync();
		}
		const to = node.getBoundingClientRect();
		const lerp = (start: number, end: number, t: number) => start + (end - start) * t;
		return {
			duration: UNFOLD_MS,
			easing: cubicOut,
			css: (t: number) => `
				width: ${lerp(from.width, to.width, t)}px;
				height: ${lerp(from.height, to.height, t)}px;
				border-radius: ${lerp(from.height / 2, 10, t)}px;
				transform: translate(${(1 - t) * (from.x - to.left)}px, ${(1 - t) * (from.y - to.top)}px);
				--reveal: ${t};
			`
		};
	}

	/** Where `replicas: 0` was set: the alias line when it came through one. */
	function disabledAt(detail: ServiceDetail) {
		const origin = detail.entries.find((entry) => entry.section === 'deploy')?.origins.at(-1);
		return origin && `${origin.file}:${origin.via_line ?? origin.line}`;
	}

	function summary(detail: ServiceDetail) {
		const overridden = detail.entries.filter(isOverridden).length;
		const variables = detail.entries.filter((entry) => entry.section === 'environment').length;
		const unset = new Set(
			detail.entries.flatMap((entry) =>
				entry.origins.flatMap((origin) =>
					origin.variables.filter((v) => v.source.kind === 'unset').map((v) => v.name)
				)
			)
		).size;
		return { overridden, variables, unset };
	}
</script>

<svelte:window
	bind:innerWidth
	bind:innerHeight
	onkeydown={(e) => pinned && e.key === 'Escape' && onclose()}
/>

<article
	class="card"
	class:pinned
	style:left="{rect.x}px"
	style:top="{rect.y}px"
	transition:unfold|global={anchor}
>
	<div class="content" style:width="{WIDTH}px" bind:offsetHeight={height}>
		<header>
			<span class="dot" class:off={!active}></span>
			{#if icon}<TechIcon {icon} size={15} />{/if}
			<h2>{service.name}</h2>
			{#if pinned}
				<button class="details" onclick={ondetails}>details</button>
				<button class="close" onclick={onclose} aria-label="Close">×</button>
			{:else}
				<span class="hint">click to pin</span>
			{/if}
		</header>

		<!-- An enabled service says so by the color of its dot alone. -->
		{#if service.profiles.length > 0}
			<p class="state">profile {service.profiles.join(', ')}</p>
		{:else if service.replicas === 0}
			<p class="state">
				disabled
				{#await detail then detail}
					{@const at = disabledAt(detail)}
					{#if at}<span class="muted">in {at}</span>{/if}
				{/await}
			</p>
		{/if}

		<dl>
			{#if service.image}
				<dt>image</dt>
				<dd>{service.image}</dd>
			{:else if service.build}
				<dt>build</dt>
				<dd>{service.build}</dd>
			{/if}
			{#each urls as url (url)}
				<dt>route</dt>
				<dd>
					<a href={url} target="_blank" rel="noreferrer">{url.replace(/^https?:\/\//, '')}</a>
				</dd>
			{/each}
		</dl>

		{#if service.depends_on.length > 0}
			<h3>depends on</h3>
			<div class="chips">
				{#each service.depends_on as dependency (dependency.service)}
					{@const target = byName.get(dependency.service)}
					<button
						class="chip"
						class:off={target && !isActive(target)}
						onclick={() => onselect(dependency.service)}
						onmouseenter={() => onpoint(dependency.service)}
						onmouseleave={() => onpoint(null)}
					>
						{dependency.service}
					</button>
				{/each}
			</div>
		{/if}

		{#if usedBy.length > 0}
			<h3>used by</h3>
			<div class="chips">
				{#each usedBy as dependent (dependent.name)}
					<button
						class="chip"
						class:off={!isActive(dependent)}
						onclick={() => onselect(dependent.name)}
						onmouseenter={() => onpoint(dependent.name)}
						onmouseleave={() => onpoint(null)}
					>
						{dependent.name}
					</button>
				{/each}
			</div>
		{/if}

		<footer>
			{#await detail}
				<span class="muted">reading files…</span>
			{:then detail}
				{@const { overridden, variables, unset } = summary(detail)}
				<span>{overridden} overridden</span>
				<span>{variables} variables</span>
				{#if unset > 0}<span class="warning">{unset} unset</span>{/if}
			{:catch error}
				<span class="warning">{error.message}</span>
			{/await}
		</footer>
	</div>
</article>

<style>
	.card {
		/* The unfolding sets its size from measured boxes, which include the border. */
		box-sizing: border-box;
		position: fixed;
		overflow: hidden;
		background: rgb(8 12 22 / 0.82);
		border: 1px solid var(--line);
		border-radius: 10px;
		box-shadow: 0 12px 40px rgb(0 0 0 / 0.55);
		backdrop-filter: blur(8px);
		font-size: 13px;
		pointer-events: none;
	}

	.content {
		box-sizing: border-box;
		padding: 14px 16px 12px;
		opacity: clamp(0, calc((var(--reveal, 1) - 0.6) * 2.5), 1);
	}

	.card.pinned {
		border-color: rgb(125 211 252 / 0.3);
		pointer-events: auto;
	}

	header {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--accent);
		box-shadow: 0 0 8px var(--accent);
	}

	.dot.off {
		background: var(--muted);
		box-shadow: none;
	}

	/* Centered on the lowercase letters of the name, which sit below the middle of its line. */
	header > :global(svg),
	.dot {
		translate: 0 1px;
	}

	h2 {
		flex: 1;
		margin: 0;
		font-size: 16px;
		color: var(--accent);
		overflow-wrap: anywhere;
	}

	.details {
		padding: 1px 8px;
		border: 1px solid var(--line);
		border-radius: 999px;
		font-size: 12px;
		color: var(--accent);
	}

	.details:hover {
		border-color: var(--accent);
	}

	.close {
		font-size: 18px;
		line-height: 1;
		color: var(--muted);
	}

	.close:hover {
		color: inherit;
	}

	/* The detail fills it in later: one line, so the card keeps its size when it arrives. */
	.state {
		margin: 4px 0 0 15px;
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 4px 12px;
		margin: 12px 0 0;
	}

	dt {
		color: var(--muted);
	}

	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}

	a {
		color: var(--accent);
		text-decoration: none;
	}

	a:hover {
		text-decoration: underline;
	}

	h3 {
		margin: 14px 0 6px;
		font-size: 11px;
		font-weight: 400;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--muted);
	}

	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	.chip {
		padding: 2px 8px;
		border: 1px solid var(--line);
		border-radius: 999px;
		font-size: 12px;
	}

	.chip:hover {
		border-color: var(--accent);
		color: var(--accent);
	}

	.chip.off {
		opacity: 0.5;
	}

	/*
	 * One line, whether the detail has arrived or not, and that line from the start: the card measures
	 * itself to unfold before even the pending text is in.
	 */
	footer {
		display: flex;
		gap: 12px;
		white-space: nowrap;
		overflow: hidden;
		line-height: 18px;
		min-height: 18px;
		margin-top: 14px;
		padding-top: 10px;
		border-top: 1px solid rgb(255 255 255 / 0.06);
		font-size: 12px;
	}

	.muted {
		color: var(--muted);
	}

	.hint {
		flex-shrink: 0;
		font-size: 12px;
		color: var(--muted);
	}

	.warning {
		color: var(--danger);
	}
</style>
