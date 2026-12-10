<script lang="ts">
	import { onMount } from 'svelte';
	import { SonarScene } from './sonar/scene';
	import type { Stack } from './types/Stack';

	let { stack }: { stack: Stack } = $props();

	let host: HTMLDivElement;
	let scene = $state<SonarScene>();

	onMount(() => {
		let unmounted = false;
		SonarScene.create(host).then((created) => {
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
</script>

<div class="sonar" bind:this={host}></div>

<style>
	.sonar {
		position: fixed;
		inset: 0;
	}
</style>
