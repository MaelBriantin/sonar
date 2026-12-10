<script lang="ts">
	import { onMount } from 'svelte';
	import type { Obstacles, Rect } from './sonar/placement';
	import { SonarScene, type BadgeBox } from './sonar/scene';
	import type { Stack } from './types/Stack';

	let {
		stack,
		selected,
		tracked,
		pointed,
		cover,
		onselect,
		onanchors
	}: {
		stack: Stack;
		selected: string | null;
		tracked: string[];
		pointed: string | null;
		/** Where the open card is on screen, if one is. */
		cover: Rect | null;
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

	$effect(() => {
		scene?.show(stack);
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
</script>

<div class="sonar" bind:this={host}></div>

<style>
	.sonar {
		position: fixed;
		inset: 0;
	}
</style>
