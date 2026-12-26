<script setup lang="ts">
  // Replaces the dashboard's empty account slot: who is signed in, and the way out.
  defineProps<{ readonly collapsed?: boolean }>();

  const session = useAuthSession();
  const signingOut = ref(false);

  async function signOut() {
    signingOut.value = true;
    await session.signOut();
  }
</script>

<template>
  <div v-if="session.principal.value" class="flex min-w-0 items-center gap-2">
    <div v-if="!collapsed" class="min-w-0 text-sm">
      <p class="truncate font-medium text-highlighted">{{ session.principal.value.displayName }}</p>
      <p v-if="session.principal.value.email" class="truncate text-muted">{{ session.principal.value.email }}</p>
    </div>
    <UTooltip text="Sign out">
      <UButton
        color="neutral"
        variant="ghost"
        icon="i-lucide-log-out"
        aria-label="Sign out"
        :loading="signingOut"
        @click="signOut()"
      />
    </UTooltip>
  </div>
</template>
