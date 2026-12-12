<script setup>
import { ref } from 'vue';
import { BookOpen, Check, RefreshCw, Send, Sparkles, Trash2, X } from 'lucide-vue-next';
import MetadataInspector from './MetadataInspector.vue';

// `item` is the selected book (a reactive object owned by the parent); its
// fields are edited in place through v-model, mirroring the previous drawer.
const props = defineProps({
  item: { type: Object, required: true },
  types: { type: Array, required: true },
  saving: { type: Boolean, default: false },
  metadataLoading: { type: Boolean, default: false },
  inspectorOpen: { type: Boolean, default: false },
  libraryId: { type: String, default: '' },
  canSend: { type: Boolean, default: false },
  sending: { type: Boolean, default: false },
  canRemove: { type: Boolean, default: false },
  removing: { type: Boolean, default: false },
});
const emit = defineEmits(['close', 'save', 'refresh-metadata', 'open-inspector', 'close-inspector', 'apply-inspector', 'send', 'remove']);

const tagInput = ref('');

function addTag() {
  const value = tagInput.value.trim();
  if (!value) return;
  props.item.tags = [...new Set([...(props.item.tags || []), value])];
  tagInput.value = '';
}
function removeTag(tag) {
  props.item.tags = (props.item.tags || []).filter(value => value !== tag);
}
function sourceLabel(field) {
  return props.item?.metadataSource?.[field] || 'not available';
}
</script>

<template>
  <div class="scrim" @click.self="emit('close')">
    <section class="drawer" role="dialog" aria-modal="true" aria-labelledby="edit-drawer-title">
      <header class="drawer-header">
        <div>
          <span>{{ item.type }} · {{ item.format }} · {{ item.fileName }}</span>
          <h2 id="edit-drawer-title">Edit metadata</h2>
        </div>
        <button class="icon" type="button" aria-label="Close editor" @click="emit('close')"><X /></button>
      </header>
      <div class="drawer-body">
        <div class="editor">
          <div class="cover-column">
            <div class="cover-large" :style="item.coverUrl ? { backgroundImage: `url(${item.coverUrl})` } : {}">
              <BookOpen v-if="!item.coverUrl" :size="42" />
            </div>
            <button class="secondary" type="button" :disabled="metadataLoading" @click="emit('refresh-metadata')">
              <RefreshCw :size="15" :class="{ spin: metadataLoading }" /> {{ metadataLoading ? 'Matching…' : 'Auto-match metadata' }}
            </button>
            <button class="secondary" type="button" @click="emit('open-inspector')"><Sparkles :size="15" /> Inspect provider decisions</button>
            <small>Inspect before accepting. Saving remains a separate explicit action.</small>
          </div>
          <div class="fields">
            <label>Type<select v-model="item.type"><option v-for="type in types" :key="type.id" :value="type.id">{{ type.label }}</option></select></label>
            <label>Title <small>{{ sourceLabel('title') }}</small><input v-model="item.title" /></label>
            <label>Authors <small>{{ sourceLabel('authors') }}</small><input :value="item.authors?.join(', ')" @input="item.authors = $event.target.value.split(',').map(x => x.trim()).filter(Boolean)" /></label>
            <div class="two">
              <label>Series<input v-model="item.series" /></label>
              <label>Number<input v-model.number="item.seriesIndex" type="number" step="0.1" /></label>
            </div>
            <div class="two">
              <label>ISBN<input v-model="item.isbn" /></label>
              <label>ASIN <small>{{ sourceLabel('asin') }}</small><input v-model="item.asin" /></label>
            </div>
            <div class="two">
              <label>Language<input v-model="item.language" /></label>
              <label>Publisher<input v-model="item.publisher" /></label>
            </div>
            <label>Description<textarea v-model="item.description" rows="5" /></label>
            <label>Tags<div class="tag-editor">
              <span v-for="tag in item.tags" :key="tag">{{ tag }} <button type="button" @click="removeTag(tag)">×</button></span>
              <input v-model="tagInput" placeholder="Add tag…" @keydown.enter.prevent="addTag" />
            </div></label>
          </div>
        </div>
        <MetadataInspector v-if="inspectorOpen" :book="item" :library-id="libraryId" @apply="payload => emit('apply-inspector', payload)" @close="emit('close-inspector')" />
      </div>
      <footer class="drawer-footer">
        <button v-if="canSend" class="secondary" type="button" :disabled="sending" @click="emit('send')"><Send :size="17" /> {{ sending ? 'Sending…' : 'Send to Kindle' }}</button>
        <button v-if="canRemove" class="secondary danger" type="button" :disabled="removing" @click="emit('remove')"><Trash2 :size="17" /> {{ removing ? 'Removing…' : 'Remove from Kindle' }}</button>
        <button class="secondary" type="button" @click="emit('close')">Cancel</button>
        <button class="primary" type="button" :disabled="saving" @click="emit('save')"><Check :size="17" /> {{ saving ? 'Saving…' : 'Save changes' }}</button>
      </footer>
    </section>
  </div>
</template>
