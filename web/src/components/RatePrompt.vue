<script setup>
import { computed, ref } from 'vue';
import { KButton } from '@kindred/ui';
import { reviewOnStoryGraph, skipStoryGraphReview } from '../api/storygraph.js';

// Stars and a few words for a finished book, posted to StoryGraph.
const props = defineProps({ item: { type: Object, required: true }, compact: Boolean });
const emit = defineEmits(['done']);

const STEPS = [1, 2, 3, 4, 5];
const rating = ref(props.item.storygraphRating || 0);
const hover = ref(0);
const text = ref('');
const sending = ref(false);
const problem = ref('');
const sent = ref(Boolean(props.item.storygraphRating));
const shown = computed(() => hover.value || rating.value);
// Clicking the left half of a star gives a half star.
function pick(event, star) {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientX - box.left < box.width / 2 ? star - 0.5 : star;
}
const fill = star => (shown.value >= star ? 'full' : shown.value >= star - 0.5 ? 'half' : '');
const label = value => `${value} star${value === 1 ? '' : 's'}`;

async function send() {
  if (!rating.value) return;
  sending.value = true;
  problem.value = '';
  try {
    await reviewOnStoryGraph(props.item.id, { rating: rating.value, text: text.value.trim() });
    sent.value = true;
    emit('done', { rating: rating.value });
  } catch (error) {
    problem.value = error.message;
  } finally {
    sending.value = false;
  }
}
async function skip() {
  await skipStoryGraphReview(props.item.id).catch(() => {});
  emit('done', { skipped: true });
}
</script>

<template>
  <div class="rate" :class="{ compact }">
    <p v-if="sent" class="k-muted">You gave it {{ label(rating) }} on StoryGraph.</p>
    <template v-else>
      <div class="stars" role="radiogroup" :aria-label="`Stars for ${item.title}`" @mouseleave="hover = 0">
        <button
          v-for="star in STEPS" :key="star" type="button" role="radio" :class="fill(star)"
          :aria-checked="rating === star || rating === star - 0.5" :aria-label="label(star)"
          @mousemove="hover = pick($event, star)" @click="rating = pick($event, star)"
        ><span aria-hidden="true">★</span></button>
        <span class="k-muted value">{{ shown ? label(shown) : 'How was it?' }}</span>
      </div>
      <textarea v-if="rating" v-model="text" rows="2" :aria-label="`A few words about ${item.title}, optional`" placeholder="A few words, if you like" />
      <div class="actions">
        <KButton variant="primary" :disabled="!rating" :working="sending" @click="send">{{ sending ? 'Sending' : 'Send to StoryGraph' }}</KButton>
        <KButton variant="ghost" :disabled="sending" @click="skip">Not now</KButton>
      </div>
      <p v-if="problem" class="k-alarm" role="alert">{{ problem }}</p>
    </template>
  </div>
</template>

<style scoped>
.rate { display: grid; gap: 10px; }
.stars { display: flex; align-items: center; gap: 2px; }
.stars button { position: relative; width: 34px; height: 34px; padding: 0; border: 0; background: none; color: var(--k-line); font-size: 28px; line-height: 1; cursor: pointer; }
.stars button.full { color: var(--k-ink); }
.stars button.half span { background: linear-gradient(90deg, var(--k-ink) 50%, var(--k-line) 50%); -webkit-background-clip: text; background-clip: text; color: transparent; }
.stars .value { margin-left: 10px; font-size: 14px; }
textarea { width: 100%; max-width: 520px; padding: 8px 10px; border: 1px solid var(--k-line); border-radius: 6px; background: var(--k-paper); color: var(--k-ink); font: inherit; font-size: 15px; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
.compact .stars button { width: 28px; height: 28px; font-size: 22px; }
</style>
