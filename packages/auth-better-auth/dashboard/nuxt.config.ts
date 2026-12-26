// Nuxt layer of the Better Auth backend: the sign-in page, the signed-in account and sign-out, and
// the rights of the signed-in user. A host extends it before `@neotamia/ntplatform-dashboard`, and
// only when its API runs `AUTH_BACKEND=better-auth`: the dashboard works without it (development
// token). It loads no Better Auth code in the browser, only calls the API's `/api/auth/*`.
export default defineNuxtConfig({});
