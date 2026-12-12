<script setup>
import { KBookCover, KButton, KEmptyState, KPairMark } from '@kindred/ui';

const colours = ['screen', 'paper', 'line', 'mid', 'ink', 'mark', 'alarm'];
</script>

<template>
  <main>
    <h1>Kindred components</h1>
    <section><h2>Colours</h2><div class="row"><figure v-for="name in colours" :key="name"><div class="swatch" :style="{ background: `var(--k-${name})` }" /><figcaption class="k-data">--k-{{ name }}</figcaption></figure></div></section>
    <section><h2>Pair mark</h2><div class="row marks">
      <span><KPairMark shelf /> Shelf only</span><span><KPairMark kindle /> Kindle only</span><span><KPairMark shelf kindle /> Shelf and Kindle</span><span><KPairMark shelf working /> Copying</span><span><KPairMark shelf failed /> Did not send</span>
    </div></section>
    <section><h2>Buttons</h2><div class="row"><KButton variant="primary">Send to Kindle</KButton><KButton>Find details</KButton><KButton variant="ghost">Undo changes</KButton><KButton variant="danger">Remove</KButton><KButton working>Copying</KButton><KButton disabled>Save</KButton></div></section>
    <section><h2>Covers</h2><div class="row covers"><KBookCover title="The Time Machine" author="H. G. Wells" /><KBookCover title="Frankenstein" author="Mary Shelley" grey /><KBookCover class="tiny" thumb /></div></section>
    <section><h2>Fields</h2><div class="row"><input class="k-input" aria-label="Default field" value="Project Gutenberg"><input class="k-input is-changed" aria-label="Changed field" value="Gothic, Classics"><input class="k-input" aria-label="Empty field" placeholder="Not set"></div></section>
    <KEmptyState title="Your shelf is empty" description="Add EPUB files, or a ZIP of them."><template #actions><KButton variant="primary">Add books</KButton></template></KEmptyState>
  </main>
</template>

<style scoped>
main { max-width: 1100px; margin: 0 auto; padding: 48px 32px; }
section { margin-top: 32px; padding-top: 16px; border-top: 2px solid var(--k-ink); }
.row { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 16px 24px; margin-top: 16px; }
.marks > span { display: inline-flex; align-items: center; gap: 8px; }
.row .k-input { flex: 1 1 200px; }
figure { margin: 0; }
.swatch { width: 96px; height: 56px; margin-bottom: 6px; border-radius: 3px; box-shadow: inset 0 0 0 1px var(--k-mid); }
.covers > .k-cover { width: 148px; }
.covers > .tiny { width: 40px; }
</style>
