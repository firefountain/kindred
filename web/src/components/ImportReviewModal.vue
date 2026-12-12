<script setup>
import { BookOpen, UploadCloud, X } from 'lucide-vue-next';

// `drafts` are edited in place (v-model on each draft's fields); the array holds
// reactive objects owned by the parent, so nested edits propagate back.
defineProps({
  drafts: { type: Array, required: true },
  busy: { type: Boolean, default: false },
  formatBytes: { type: Function, required: true },
});
const emit = defineEmits(['cancel', 'send']);
</script>

<template>
  <div class="scrim import-scrim">
    <section class="import-review" role="dialog" aria-modal="true" aria-labelledby="import-review-title">
      <header class="drawer-header">
        <div>
          <span>Review before transfer</span>
          <h2 id="import-review-title">Add books to Kindle</h2>
          <p>Embedded metadata was read first. Free providers only filled missing fields.</p>
        </div>
        <button class="icon" type="button" aria-label="Cancel book import" @click="emit('cancel')"><X /></button>
      </header>
      <div class="import-list">
        <article v-for="draft in drafts" :key="draft.clientId" class="import-book">
          <div class="import-cover" :style="draft.coverUrl ? { backgroundImage: `url(${draft.coverUrl})` } : {}">
            <BookOpen v-if="!draft.coverUrl" :size="28" />
            <span>{{ draft.format }}</span>
          </div>
          <div class="import-fields">
            <small>{{ draft.fileName }} · {{ formatBytes(draft.size) }}</small>
            <label>Title<input v-model="draft.title" /></label>
            <label>Authors<input :value="draft.authors?.join(', ')" @input="draft.authors = $event.target.value.split(',').map(x => x.trim()).filter(Boolean)" /></label>
            <div class="two">
              <label>Series<input v-model="draft.series" /></label>
              <label>Number<input v-model.number="draft.seriesIndex" type="number" step="0.1" /></label>
            </div>
            <div class="two">
              <label>ISBN<input v-model="draft.isbn" /></label>
              <label>Language<input v-model="draft.language" /></label>
            </div>
            <label>Publisher<input v-model="draft.publisher" /></label>
            <label>Tags<input :value="draft.tags?.join(', ')" @input="draft.tags = $event.target.value.split(',').map(x => x.trim()).filter(Boolean)" /></label>
            <label>Description<textarea v-model="draft.description" rows="3" /></label>
            <p v-if="draft.inspectionWarning" class="import-warning">{{ draft.inspectionWarning }}</p>
          </div>
        </article>
      </div>
      <footer class="drawer-footer">
        <button class="secondary" type="button" @click="emit('cancel')">Cancel</button>
        <button class="primary" type="button" :disabled="busy" @click="emit('send')">
          <UploadCloud :size="17" /> {{ busy ? 'Sending…' : `Send ${drafts.length} to Kindle` }}
        </button>
      </footer>
    </section>
  </div>
</template>
