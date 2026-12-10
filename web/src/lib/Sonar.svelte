<script lang="ts">
	import { onMount } from 'svelte';
	import { untrack } from 'svelte';
	import type { LiveView, Observed } from './live';
	import type { Flow } from './types/Flow';
	import type { Obstacles, Rect } from './sonar/placement';
	import { SonarScene, type BadgeBox, type Chain } from './sonar/scene';
	import type { Stack } from './types/Stack';

	let {
		stack,
		selected,
		tracked,
		pointed,
		cover,
		live,
		flows,
		observed,
		chain,
		highlighted,
		onselect,
		onanchors
	}: {
		stack: Stack;
		selected: string | null;
		tracked: string[];
		pointed: string | null;
		/** Where the open card is on screen, if one is. */
		cover: Rect | null;
		/** What the containers are doing, once the live feed has spoken. */
		live: LiveView | null;
		/** The traffic between services over the last second. */
		flows: Flow[];
		/** The services seen talking, on this visit and earlier ones. */
		observed: Observed[];
		/** Which chains of the pinned service light up. */
		chain: Chain;
		/** The services the legend singles out, if it does. */
		highlighted: string[] | null;
		onselect: (name: string | null) => void;
		onanchors: (boxes: BadgeBox[]) => void;
	} = $props();

	let host: HTMLDivElement;
	let scene = $state<SonarScene>();

	/** The links and points on screen, for a card to keep in sight. */
	export function obstacles(): Obstacles {
		return scene?.obstacles() ?? { links: [], points: [] };
	}

	onMount(() => {
		let unmounted = false;
		SonarScene.create(host, {
			onSelect: (name) => onselect(name),
			onAnchors: (boxes) => onanchors(boxes)
		}).then((created) => {
			if (unmounted) created.destroy();
			else scene = created;
		});
		return () => {
			unmounted = true;
			scene?.destroy();
		};
	});

	// Laid out once with the services seen talking so far: those seen later join the map as they are.
	$effect(() => {
		scene?.show(
			stack,
			untrack(() => observed)
		);
	});

	$effect(() => {
		scene?.observe(observed);
	});

	$effect(() => {
		scene?.showChain(chain);
	});

	$effect(() => {
		scene?.select(selected);
	});

	$effect(() => {
		scene?.track(tracked);
	});

	$effect(() => {
		scene?.point(pointed);
	});

	$effect(() => {
		scene?.cover(cover);
	});

	$effect(() => {
		if (live) scene?.showLive(live);
	});

	$effect(() => {
		scene?.highlight(highlighted);
	});

	$effect(() => {
		scene?.showFlows(flows);
	});
</script>

<div class="sonar" bind:this={host}></div>

<style>
	.sonar {
		position: fixed;
		inset: 0;
	}
</style>
