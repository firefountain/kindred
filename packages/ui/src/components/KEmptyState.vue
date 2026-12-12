<script setup>
defineProps({
  title: { type: String, required: true },
  description: String,
});
</script>

<template>
  <section class="k-empty">
    <div class="k-empty__line" aria-hidden="true">
      <slot name="art"><span style="width: 44px; height: 92px" /><span style="width: 38px; height: 104px" /><span style="width: 50px; height: 84px" /></slot>
    </div>
    <h2>{{ title }}</h2>
    <p v-if="description">{{ description }}</p>
    <div v-if="$slots.actions" class="k-empty__actions"><slot name="actions" /></div>
  </section>
</template>

<style scoped>
.k-empty { max-width: 520px; padding: 32px 0; }
.k-empty__line { display: flex; align-items: flex-end; gap: 6px; height: 120px; border-bottom: 2px solid var(--k-ink); }
.k-empty__line > span { border: 1.5px dashed var(--k-mid); border-bottom: 0; border-radius: 1px 3px 0 0; }
h2 { margin-top: 18px; font-size: 19px; }
p { max-width: 44ch; margin-top: 4px; color: var(--k-mid); }
.k-empty__actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 18px; }
</style>
