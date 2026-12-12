<script setup>
import { ref } from 'vue';
import { KButton } from '@kindred/ui';

const dialog = ref(null);
const question = ref({});
let answer = null;

// ask({ title, body, yes, no, danger }) resolves to true or false. Escape is no.
function ask(next) {
  question.value = next;
  dialog.value.returnValue = '';
  dialog.value.showModal();
  return new Promise(resolve => { answer = resolve; });
}
function closed() {
  answer?.(dialog.value.returnValue === 'yes');
  answer = null;
}
defineExpose({ ask });
</script>

<template>
  <dialog ref="dialog" class="confirm" aria-labelledby="confirm-title" @close="closed">
    <h2 id="confirm-title">{{ question.title }}</h2>
    <p>{{ question.body }}</p>
    <form method="dialog">
      <KButton type="submit" variant="ghost" value="no" autofocus>{{ question.no || 'Cancel' }}</KButton>
      <KButton type="submit" :variant="question.danger ? 'danger' : 'primary'" value="yes">{{ question.yes }}</KButton>
    </form>
  </dialog>
</template>

<style scoped>
.confirm { width: min(440px, calc(100vw - 32px)); padding: 24px; border: 2px solid var(--k-ink); border-radius: var(--k-radius); background: var(--k-paper); color: var(--k-ink); }
.confirm::backdrop { background: rgb(22 25 23 / .55); }
h2 { font-size: 19px; line-height: 1.3; overflow-wrap: anywhere; }
p { margin: 8px 0 22px; overflow-wrap: anywhere; }
form { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
</style>
