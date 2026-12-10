<script module lang="ts">
	type Size = { width: number; height: number };

	const SIZE_KEY = 'sonar:card-size:';

	/** The size the grown card of `service` was last given by hand, kept by the browser. */
	function keptSize(service: string): Size | null {
		try {
			const size = JSON.parse(localStorage.getItem(SIZE_KEY + service) ?? 'null');
			return Number.isFinite(size?.width) && Number.isFinite(size?.height) ? size : null;
		} catch {
			return null;
		}
	}

	function keepSize(service: string, size: Size) {
		localStorage.setItem(SIZE_KEY + service, JSON.stringify(size));
	}
</script>

<script lang="ts">
	import GripVertical from '@lucide/svelte/icons/grip-vertical';
	import Minus from '@lucide/svelte/icons/minus';
	import Plus from '@lucide/svelte/icons/plus';
	import X from '@lucide/svelte/icons/x';
	import { flushSync, untrack } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { fade } from 'svelte/transition';
	import { serviceDetail } from './api';
	import {
		CONDITION_COLOR,
		conditionOf,
		describe,
		isHollow,
		signal,
		type LiveView,
		type Observed
	} from './live';
	import { isOverridden } from './origins';
	import ServiceDetails from './ServiceDetails.svelte';
	import { techIcon } from './tech';
	import TechIcon from './TechIcon.svelte';
	import { tooltip } from './tooltip';
	import {
		cardRect,
		besides,
		clamp,
		hides,
		pointOf,
		defaultOffset,
		isShifted,
		placeCard,
		type Obstacles,
		type Offset,
		type Rect
	} from './sonar/placement';
	import type { BadgeBox, Chain } from './sonar/scene';
	import { dependents, isActive, routes } from './stack';
	import type { Service } from './types/Service';
	import type { ServiceDetail } from './types/ServiceDetail';
	import type { Stack } from './types/Stack';

	let {
		stack,
		service,
		anchor,
		live,
		observed,
		chain,
		onchain,
		obstacles,
		onselect,
		onpoint,
		onclose,
		oncover
	}: {
		stack: Stack;
		service: Service;
		anchor: BadgeBox;
		/** What the containers are doing, once the live feed has spoken. */
		live: LiveView | null;
		/** The services seen talking, on this visit and earlier ones. */
		observed: Observed[];
		/** Which chains of the service light up on the map: its sections switch them. */
		chain: Chain;
		onchain: (chain: Chain) => void;
		obstacles: () => Obstacles;
		onselect: (name: string) => void;
		/** The service a chip is hovered for, to single it out on the map. */
		onpoint: (name: string | null) => void;
		onclose: () => void;
		/** Where the card is on screen while it shows, for the map to keep badges out from under it. */
		oncover: (rect: Rect | null) => void;
	} = $props();

	const WIDTH = 340;
	/** The sides and corners of the grown card, which resize it. */
	const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
	type Edge = (typeof EDGES)[number];
	/** The border of the card, inside its width: grown or not, its sides stay in place. */
	const BORDER = 1;
	const UNFOLD_MS = 160;
	const GROW_MS = 220;
	/** How often the time since the last change of the containers moves on. */
	const TICK_MS = 15_000;
	/** How long the card takes to slide over to a new place, as zooming or panning pushed it. */
	const SLIDE_MS = 250;
	/** Room left between the star and the line that ties a moved card to it. */
	const TETHER_GAP = 7;
	/** Room kept between the card and the edges of the window, as when it is placed. */
	const MARGIN = 16;
	/** The size of the grown card at most, until it is given another by hand. */
	const SIZE = { width: 720, height: 520, share: 0.65 };

	// Read right away: the card must know its final place when it starts unfolding.
	let innerWidth = $state(window.innerWidth);
	let innerHeight = $state(window.innerHeight);
	/** The height of the card as it is, not grown: the one it is placed by. */
	let height = $state(0);
	let measured = $state(0);
	/** Grown to show the details of the service. */
	let expanded = $state(false);
	let card: HTMLElement;
	let body: HTMLElement;
	let growing: Animation[] = [];
	/** Folding back from grown: the content follows the card as it narrows, as when it grows. */
	let shrinking = $state(false);
	/** Moved by hand: it then stays where it was put, and a line ties it to its point. */
	let moved = $state(false);
	/** Whether the card grew to the right of its point, and keeps to that side while it is grown. */
	let right = $state(true);
	/** The size of the grown card, chosen as it grows, then by hand. */
	let size = $state({ width: 0, height: 0 });

	const detail = $derived(serviceDetail(service.name));
	/** What the containers of the service are doing, when Docker says. */
	const running = $derived(live?.available ? live.services.get(service.name) : undefined);
	/** Ticks, for how long ago a change was to stay true. */
	let now = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), TICK_MS);
		return () => clearInterval(timer);
	});
	const active = $derived(isActive(service));
	/** How the service stands, as its star on the map shows it. */
	const condition = $derived(conditionOf(live, service.name, active));
	/** The color of how the service stands: its border and its tether take it, as its star does. */
	const tint = $derived(condition ? CONDITION_COLOR[condition] : 'var(--muted)');
	const icon = $derived(techIcon(service.tech));
	const usedBy = $derived(dependents(stack, service.name));
	/** The services it was seen talking with, though Compose does not link them. */
	const talksWith = $derived.by(() => {
		const declared = new Set([
			...service.depends_on.map((dependency) => dependency.service),
			...usedBy.map((dependent) => dependent.name)
		]);
		const partners = observed.flatMap(([from, to]) =>
			from === service.name ? [to] : to === service.name ? [from] : []
		);
		return [...new Set(partners)].filter((name) => name !== service.name && !declared.has(name));
	});
	const urls = $derived(routes(service));
	const byName = $derived(new Map(stack.services.map((s) => [s.name, s])));

	/** Chosen as the card opens, then kept: a card moving around on its own would be hard to read. */
	// svelte-ignore state_referenced_locally
	let offset = $state<Offset>(defaultOffset(anchor, { width: WIDTH }));
	/** What is left of the way from its last place to its new one, while the card slides over. */
	let slide = $state<Offset>({ dx: 0, dy: 0 });
	let sliding = 0;
	const rect = $derived(
		cardRect(
			anchor,
			{ dx: offset.dx + slide.dx, dy: offset.dy + slide.dy },
			{ width: WIDTH, height },
			{ width: innerWidth, height: innerHeight }
		)
	);

	/** Slides the card over to its new place from `start` away, still following its point. */
	function slideFrom(start: Offset) {
		cancelAnimationFrame(sliding);
		const at = performance.now();
		const step = (now: number) => {
			const progress = Math.min(1, (now - at) / SLIDE_MS);
			const left = (1 - progress) ** 3;
			slide = { dx: start.dx * left, dy: start.dy * left };
			if (progress < 1) sliding = requestAnimationFrame(step);
		};
		step(at);
	}

	$effect(() => () => cancelAnimationFrame(sliding));

	/** Opens where it hides the least of the map, and slides over there later on, unless `jump`. */
	function place(cardHeight: number, jump = false) {
		const best = untrack(() =>
			placeCard(
				anchor,
				{ width: WIDTH, height: cardHeight },
				{ width: innerWidth, height: innerHeight },
				obstacles(),
				service.name
			)
		);
		if (best.dx === offset.dx && best.dy === offset.dy) return;
		if (!jump)
			slideFrom({ dx: offset.dx + slide.dx - best.dx, dy: offset.dy + slide.dy - best.dy });
		offset = best;
	}

	// Zooming or panning can push the card off its badge: it then looks for a better place.
	$effect(() => {
		const size = { width: WIDTH, height };
		const screen = { width: innerWidth, height: innerHeight };
		if (!moved && height > 0 && isShifted(anchor, offset, size, screen)) place(height);
	});

	$effect(() => {
		if (!expanded && !shrinking) height = measured;
	});

	/** The point of the service on screen, next to its badge. */
	const point = $derived(pointOf(anchor));

	/**
	 * The card grown: down from its top, so that the header stays where it was, and on the side
	 * away from the point of the service, so that the point stays in sight. Grown over the point
	 * all the same, as when the card sits right above it, it moves aside. Kept on screen.
	 */
	const grown = $derived.by(() => {
		const { width } = size;
		const y = clamp(rect.y, MARGIN, innerHeight - size.height - MARGIN);
		let x = right ? rect.x : rect.x + WIDTH - width;
		if (hides({ x, y, ...size }, point)) {
			const fits = (at: number) => at >= MARGIN && at + width <= innerWidth - MARGIN;
			const away = besides(point, width, right);
			x = fits(away) ? away : besides(point, width, !right);
		}
		return { x: clamp(x, MARGIN, innerWidth - width - MARGIN), y, ...size };
	});
	const box = $derived(expanded ? grown : { x: rect.x, y: rect.y, width: WIDTH, height });

	/** From the point to the nearest side of a card moved away from it, a little off the star. */
	const tether = $derived.by(() => {
		if (!moved) return null;
		const x = clamp(point.x, box.x, box.x + box.width);
		const y = clamp(point.y, box.y, box.y + box.height);
		const length = Math.hypot(x - point.x, y - point.y);
		if (length <= TETHER_GAP) return null;
		const t = TETHER_GAP / length;
		return { x1: point.x + (x - point.x) * t, y1: point.y + (y - point.y) * t, x2: x, y2: y };
	});

	/** The room the window leaves the grown card at `from`, on its side. */
	function room(from: { x: number; y: number; width: number }) {
		return {
			width: right ? innerWidth - MARGIN - from.x : from.x + from.width - MARGIN,
			height: innerHeight - MARGIN - from.y
		};
	}

	/** The size the card grows to: the one last given to it by hand, else as large as there is room. */
	function growth() {
		right = rect.x + WIDTH / 2 >= point.x;
		const kept = keptSize(service.name);
		const wanted = kept ?? {
			width: SIZE.width,
			height: Math.min(SIZE.height, SIZE.share * innerHeight)
		};
		// A size given by hand is kept whole, the card moving over to fit it on screen. Otherwise the
		// card grows as far as it can without moving its header.
		const space = kept
			? { width: innerWidth - 2 * MARGIN, height: innerHeight - 2 * MARGIN }
			: room({ x: rect.x, y: rect.y, width: WIDTH });
		size = {
			width: clamp(wanted.width, WIDTH, space.width),
			height: clamp(wanted.height, height, space.height)
		};
	}

	/** Calls `move` with how far the pointer went, until it is released, then `done`. */
	function follow(
		event: PointerEvent,
		move: (dx: number, dy: number) => void,
		done: () => void = () => {}
	) {
		if (event.button !== 0) return;
		event.preventDefault();
		const target = event.currentTarget as HTMLElement;
		target.setPointerCapture(event.pointerId);
		const start = { x: event.clientX, y: event.clientY };
		const onmove = (e: PointerEvent) => move(e.clientX - start.x, e.clientY - start.y);
		const onup = () => {
			target.removeEventListener('pointermove', onmove);
			target.removeEventListener('pointerup', onup);
			target.removeEventListener('pointercancel', onup);
			done();
		};
		target.addEventListener('pointermove', onmove);
		target.addEventListener('pointerup', onup);
		target.addEventListener('pointercancel', onup);
	}

	/**
	 * Puts the card at `target`, kept on screen, and grown to its size. It still follows its point
	 * around the map from there.
	 */
	function put(target: Rect) {
		const x = clamp(target.x, MARGIN, innerWidth - target.width - MARGIN);
		const y = clamp(target.y, MARGIN, innerHeight - target.height - MARGIN);
		if (expanded) size = { width: target.width, height: target.height };
		// Back from the grown card to the card it grew from, which the offset is for.
		const from = expanded && !right ? x + target.width - WIDTH : x;
		cancelAnimationFrame(sliding);
		slide = { dx: 0, dy: 0 };
		offset = { dx: from - anchor.x, dy: y - anchor.y };
		moved = true;
	}

	/** Moves the card by its grip. */
	function drag(event: PointerEvent) {
		const start = { ...box };
		follow(event, (dx, dy) => put({ ...start, x: start.x + dx, y: start.y + dy }));
	}

	/**
	 * Resizes the grown card by `edge`, a side or a corner, as the compass names it: the opposite
	 * sides stay where they are. No smaller than the card, no larger than the window.
	 */
	function resize(event: PointerEvent, edge: Edge) {
		const start = { ...box };
		const end = { x: start.x + start.width, y: start.y + start.height };
		follow(
			event,
			(dx, dy) => {
				let { x, y, width, height: tall } = start;
				if (edge.includes('w')) {
					x = clamp(start.x + dx, MARGIN, end.x - WIDTH);
					width = end.x - x;
				}
				if (edge.includes('e')) width = clamp(start.width + dx, WIDTH, innerWidth - MARGIN - x);
				if (edge.includes('n')) {
					y = clamp(start.y + dy, MARGIN, end.y - height);
					tall = end.y - y;
				}
				if (edge.includes('s')) tall = clamp(start.height + dy, height, innerHeight - MARGIN - y);
				put({ x, y, width, height: tall });
			},
			() => keepSize(service.name, { width: size.width, height: size.height })
		);
	}

	$effect(() => {
		oncover(height === 0 ? null : box);
		return () => oncover(null);
	});

	/**
	 * Grows the card into its details, or shrinks it back: the same card changes size from where it
	 * is, and what it shows fades in once there is room for it.
	 */
	function grow(to: boolean) {
		const from = card.getBoundingClientRect();
		if (to) growth();
		expanded = to;
		shrinking = false;
		flushSync();
		const end = card.getBoundingClientRect();
		for (const animation of growing) animation.cancel();
		if (!to) {
			shrinking = true;
			flushSync();
		}
		const options = { duration: GROW_MS, easing: 'cubic-bezier(0.33, 1, 0.68, 1)' };
		const frame = (r: DOMRect) => ({
			left: `${r.left}px`,
			top: `${r.top}px`,
			width: `${r.width}px`,
			height: `${r.height}px`
		});
		const resizing = card.animate([frame(from), frame(end)], options);
		resizing.onfinish = () => (shrinking = false);
		growing = [
			resizing,
			body.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], options)
		];
	}

	/** Escape shrinks the grown card first, then closes it. */
	function escape() {
		if (expanded) grow(false);
		else onclose();
	}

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
			place(node.offsetHeight, true);
			flushSync();
		}
		const to = node.getBoundingClientRect();
		const lerp = (start: number, end: number, t: number) => start + (end - start) * t;
		return {
			duration: UNFOLD_MS,
			easing: cubicOut,
			css: (t: number) => `
				overflow: hidden;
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

<svelte:window bind:innerWidth bind:innerHeight onkeydown={(e) => e.key === 'Escape' && escape()} />

{#if tether}
	<svg class="tether" style:--state={tint} transition:fade={{ duration: 150 }} aria-hidden="true">
		<line x1={tether.x1} y1={tether.y1} x2={tether.x2} y2={tether.y2} />
	</svg>
{/if}

<article
	class="card"
	class:expanded
	bind:this={card}
	style:left="{box.x}px"
	style:top="{box.y}px"
	style:width={expanded ? `${box.width}px` : null}
	style:height={expanded ? `${box.height}px` : null}
	style:--state={tint}
	transition:unfold|global={anchor}
>
	<div
		class="content"
		style:width={expanded || shrinking ? null : `${WIDTH - 2 * BORDER}px`}
		bind:offsetHeight={measured}
	>
		<header>
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<!-- Moving the card is for the pointer only, as is moving the map it sits on. -->
			<span class="grip" onpointerdown={drag} {@attach tooltip('Move')}>
				<GripVertical size={14} />
			</span>
			<span
				class="dot"
				class:off={!condition}
				class:hollow={condition && isHollow(live, service.name)}
				style:--star={condition && CONDITION_COLOR[condition]}
			></span>
			{#if icon}<TechIcon {icon} size={15} />{/if}
			<h2>{service.name}</h2>
			{#if expanded}
				<!-- An enabled service says so by the color of its dot alone. -->
				{#if service.profiles.length > 0}
					<span class="muted">profile {service.profiles.join(', ')}</span>
				{:else if service.replicas === 0}
					<span class="muted">disabled</span>
				{/if}
				<span class="muted image">
					{#if service.image}image {service.image}{:else if service.build}build {service.build}{/if}
				</span>
			{/if}
			<button
				class="more"
				onclick={() => grow(!expanded)}
				aria-label={expanded ? 'See less' : 'See more'}
				{@attach tooltip(expanded ? 'See less' : 'See more')}
			>
				{#if expanded}<Minus size={16} />{:else}<Plus size={16} />{/if}
			</button>
			<button class="close" onclick={onclose} aria-label="Close"><X size={16} /></button>
		</header>

		<div class="body" bind:this={body}>
			{#if expanded}
				<ServiceDetails {detail} />
			{:else}
				<!-- A service turned off in Compose has no containers to speak of, unless some remain. -->
				{#if live?.available && (active || running)}
					{@const alert = signal(running)}
					<p class="state" class:trouble={alert === 'trouble'} class:waiting={alert === 'waiting'}>
						{describe(running, now)}
					</p>
				{/if}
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
					<h3>
						<button
							class="chain"
							class:on={chain.down}
							aria-pressed={chain.down}
							onclick={() => onchain({ ...chain, down: !chain.down })}
							{@attach tooltip(
								chain.down ? 'Hide the chain on the map' : 'Show the chain on the map'
							)}
						>
							depends on
						</button>
					</h3>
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
					<h3>
						<button
							class="chain"
							class:on={chain.up}
							aria-pressed={chain.up}
							onclick={() => onchain({ ...chain, up: !chain.up })}
							{@attach tooltip(
								chain.up ? 'Hide the chain on the map' : 'Show the chain on the map'
							)}
						>
							used by
						</button>
					</h3>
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

				{#if talksWith.length > 0}
					<h3 {@attach tooltip('Seen in the traffic, without depends_on in Compose')}>
						talks with
					</h3>
					<div class="chips">
						{#each talksWith as name (name)}
							{@const partner = byName.get(name)}
							<button
								class="chip observed"
								class:off={partner && !isActive(partner)}
								onclick={() => onselect(name)}
								onmouseenter={() => onpoint(name)}
								onmouseleave={() => onpoint(null)}
							>
								{name}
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
			{/if}
		</div>
	</div>

	{#if expanded}
		{#each EDGES as edge (edge)}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div class="edge {edge}" onpointerdown={(e) => resize(e, edge)}></div>
		{/each}
	{/if}
</article>

<style>
	.card {
		/* The unfolding sets its size from measured boxes, which include the border. */
		box-sizing: border-box;
		position: fixed;
		overflow: hidden;
		background: rgb(8 12 22 / 0.82);
		border: 1px solid color-mix(in srgb, var(--state) 30%, transparent);
		transition: border-color 300ms;
		border-radius: 10px;
		box-shadow: 0 12px 40px rgb(0 0 0 / 0.55);
		backdrop-filter: blur(8px);
		font-size: 13px;
	}

	.content {
		box-sizing: border-box;
		opacity: clamp(0, calc((var(--reveal, 1) - 0.6) * 2.5), 1);
	}

	header {
		display: flex;
		align-items: baseline;
		gap: 8px;
		padding: 14px 16px 0 10px;
	}

	.grip {
		display: flex;
		align-self: center;
		margin-right: -4px;
		color: var(--muted);
		cursor: grab;
		touch-action: none;
	}

	.grip:hover {
		color: var(--accent);
	}

	.grip:active {
		cursor: grabbing;
	}

	/* Under the card, over the map. */
	.tether {
		position: fixed;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
	}

	/* Dashed, so that it does not pass for a link between services. */
	.tether line {
		stroke: color-mix(in srgb, var(--state) 40%, transparent);
		transition: stroke 300ms;
		stroke-width: 1;
		stroke-dasharray: 3 4;
	}

	/*
	 * Grown, the card lets its grips stick out of it, astride its border: easy to catch, and clear
	 * of the scrollbar. Its content clips itself instead.
	 */
	.card.expanded {
		overflow: visible;
	}

	.expanded .content {
		overflow: hidden;
		border-radius: 9px;
	}

	.edge {
		position: absolute;
	}

	.n,
	.s {
		left: 10px;
		right: 10px;
		height: 10px;
		cursor: ns-resize;
	}

	.e,
	.w {
		top: 10px;
		bottom: 10px;
		width: 10px;
		cursor: ew-resize;
	}

	.n {
		top: -5px;
	}

	.s {
		bottom: -5px;
	}

	.e {
		right: -5px;
	}

	.w {
		left: -5px;
	}

	.ne,
	.nw,
	.se,
	.sw {
		width: 18px;
		height: 18px;
	}

	.ne {
		top: -7px;
		right: -7px;
		cursor: nesw-resize;
	}

	.sw {
		bottom: -7px;
		left: -7px;
		cursor: nesw-resize;
	}

	.nw {
		top: -7px;
		left: -7px;
		cursor: nwse-resize;
	}

	.se {
		bottom: -7px;
		right: -7px;
		cursor: nwse-resize;
	}

	/* Text lines up on its baseline, which would lift the rest: it centers itself instead. */
	header > :global(svg),
	header > button,
	.dot {
		align-self: center;
	}

	.body {
		padding: 0 16px 12px;
	}

	/* Grown, the details fill the card, and scroll inside it. */
	.expanded .content {
		display: flex;
		flex-direction: column;
		height: 100%;
	}

	.expanded .body {
		flex: 1;
		min-height: 0;
		margin-top: 12px;
		padding: 0;
	}

	.expanded h2 {
		flex: none;
	}

	.image {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--star);
		box-shadow: 0 0 8px var(--star);
	}

	/* Its service runs nothing: an outline, as its star on the map. */
	.dot.hollow {
		background: none;
		box-shadow: inset 0 0 0 1.5px var(--star);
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

	.more {
		display: flex;
		color: var(--muted);
	}

	.more:hover {
		color: var(--accent);
	}

	.close {
		display: flex;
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

	.state.trouble {
		color: var(--danger);
	}

	.state.waiting {
		color: #fbbf24;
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

	/* A section that switches its chain on the map: lit while the chain is. */
	.chain {
		font: inherit;
		letter-spacing: inherit;
		text-transform: inherit;
		color: inherit;
	}

	.chain:hover,
	.chain.on {
		color: var(--accent);
	}

	/* Seen in the traffic only: dashed and violet, as its link on the map. */
	.chip.observed {
		border-style: dashed;
		border-color: rgb(196 181 253 / 0.5);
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

	.warning {
		color: var(--danger);
	}
</style>
