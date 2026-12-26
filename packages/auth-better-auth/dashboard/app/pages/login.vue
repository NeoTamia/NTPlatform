<script setup lang="ts">
  import { redirectTarget } from "../utils/session";

  definePageMeta({ title: "Sign in", layout: false });

  const appConfig = useAppConfig();
  // Without the dashboard's layout, nothing else sets the window title.
  useHead({ title: () => windowTitle("Sign in", appConfig.ntplatform.title) });
  const route = useRoute();
  const session = useAuthSession();
  const state = reactive({ email: "", password: "" });
  const submitting = ref(false);
  const problem = ref<ProblemDocument>();

  async function submit() {
    submitting.value = true;
    problem.value = undefined;
    try {
      await session.signIn(state.email, state.password, redirectTarget(route.query.redirect));
    } catch (error) {
      problem.value = toProblem(error);
      submitting.value = false;
    }
  }
</script>

<template>
  <main class="flex min-h-svh items-center justify-center bg-default p-4">
    <UCard class="w-full max-w-sm">
      <template #header>
        <div class="flex items-center gap-2 font-semibold text-highlighted">
          <UIcon name="i-lucide-layers" class="size-5 shrink-0 text-primary" />
          <h1>Sign in to {{ appConfig.ntplatform.title }}</h1>
        </div>
      </template>

      <form class="flex flex-col gap-4" @submit.prevent="submit()">
        <UFormField label="Email" name="email" required>
          <UInput v-model="state.email" type="email" autocomplete="username" required class="w-full" />
        </UFormField>
        <UFormField label="Password" name="password" required>
          <UInput v-model="state.password" type="password" autocomplete="current-password" required class="w-full" />
        </UFormField>
        <UAlert
          v-if="problem"
          role="alert"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          :title="problem.code === 'INVALID_EMAIL_OR_PASSWORD' ? 'Wrong email or password' : problem.title"
          :description="describeProblem(problem)"
        />
        <UButton type="submit" block :loading="submitting">Sign in</UButton>
      </form>
    </UCard>
  </main>
</template>
