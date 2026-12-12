<script setup>
import { nextTick, ref } from 'vue';
import { KBookCover, KButton } from '@kindred/ui';
import { hideSuggestion } from '../api/settings.js';
import { authorsLine } from '../library/books.js';

// `byline` is off where the heading already names the author.
defineProps({ books: { type: Array, required: true }, byline: Boolean });
const emit = defineEmits(['store']);

// A hidden book keeps its place until the page is next opened, so Undo is right
// where the click was and nothing jumps.
const hidden = ref({});
const failed = ref({});
const grid = ref(null);
async function setHidden(book, on) {
  failed.value[book.id] = '';
  try {
    await hideSuggestion(book, on);
    hidden.value[book.id] = on;
    await nextTick();
    grid.value?.querySelector(`[data-book="${CSS.escape(book.id)}"] .toggle`)?.focus();
  } catch (error) { failed.value[book.id] = error.message; }
}
</script>

<template>
  <ul ref="grid" class="suggestions">
    <li v-for="book in books" :key="book.id" :data-book="book.id">
      <template v-if="hidden[book.id]">
        <span class="cover gone" aria-hidden="true" />
        <p role="status">“{{ book.title }}” won’t be suggested again.</p>
        <KButton class="toggle" :aria-label="`Undo hiding ${book.title}`" @click="setHidden(book, false)">Undo</KButton>
      </template>
      <template v-else>
        <a :href="book.url" target="_blank" rel="noreferrer">
          <span class="cover"><KBookCover :src="book.coverUrl" :title="book.title" :author="authorsLine(book)" /></span>
          <span class="k-book-title">{{ book.title }}</span>
        </a>
        <p v-if="byline">{{ authorsLine(book) }}</p>
        <p v-if="book.why" class="k-muted">{{ book.why }}</p>
        <p v-if="book.because" class="k-muted">Because you have {{ book.because.join(' and ') }}</p>
        <KButton :aria-label="`Find ${book.title} in the Store`" @click="emit('store', `${book.title} ${book.authors[0] || ''}`.trim())">Find in Store</KButton>
        <KButton class="toggle" variant="ghost" :aria-label="`Hide ${book.title}: already read, or not for me`" title="Already read, or not for me" @click="setHidden(book, true)">Hide</KButton>
      </template>
      <p v-if="failed[book.id]" class="k-alarm" role="alert">{{ failed[book.id] }}</p>
    </li>
  </ul>
</template>

<style scoped>
.suggestions { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 28px 24px; }
li { display: flex; flex-direction: column; gap: 4px; min-width: 0; font-size: 14px; overflow-wrap: anywhere; }
a { display: flex; flex-direction: column; gap: 10px; color: inherit; text-decoration: none; font-size: 16px; line-height: 1.25; }
a:hover .k-book-title { text-decoration: underline; text-underline-offset: 4px; }
.cover { display: flex; align-items: flex-end; height: 210px; border-bottom: 2px solid var(--k-ink); font-size: 13px; }
.cover .k-cover { max-width: 136px; max-height: 208px; }
li p:last-of-type { margin-bottom: 6px; }
.k-button { align-self: flex-start; }
li p:last-of-type + .k-button { margin-top: auto; }
li .gone ~ p + .k-button { margin-top: 0; }
.gone { border-bottom-style: dashed; }
</style>
