<script setup lang="ts">
  // The signed-in account in the sidebar footer. The dashboard has no accounts of its own: an
  // authentication layer (such as `@neotamia/ntplatform-auth-better-auth/dashboard`), extended
  // before this one, ships a component of the same name that takes precedence.
  defineProps<{ readonly collapsed?: boolean }>();
</script>

<template>
  <span class="hidden" />
</template>
