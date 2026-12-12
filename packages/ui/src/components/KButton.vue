<script setup>
defineProps({
  variant: { type: String, default: 'secondary' }, // primary | secondary | ghost | danger
  working: Boolean,
  disabled: Boolean,
  type: { type: String, default: 'button' },
});
</script>

<template>
  <button :type="type" :class="['k-button', `k-button--${variant}`, { 'is-working': working }]" :disabled="disabled || working">
    <slot />
  </button>
</template>

<style scoped>
.k-button { min-height: 44px; padding: 0 17px; border: 1px solid var(--k-ink); border-radius: var(--k-radius); background: none; font-weight: 600; }
.k-button:hover:enabled { background: var(--k-paper); }
.k-button--primary { background: var(--k-ink); color: var(--k-screen); }
.k-button--primary:hover:enabled { background: color-mix(in srgb, var(--k-ink) 86%, var(--k-screen)); }
.k-button--ghost { padding: 0 12px; border-color: transparent; }
.k-button--danger { border-color: var(--k-alarm); color: var(--k-alarm); }
.k-button:disabled { opacity: .5; }
.k-button.is-working { border-color: var(--k-on-mark); background: var(--k-mark); color: var(--k-on-mark); opacity: 1; }
</style>
