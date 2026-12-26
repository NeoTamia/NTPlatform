import { redirectTarget } from "../utils/session";

// Every page but the sign-in page needs a session. The API stays the authority: this only spares
// a signed-out user pages whose every request would be refused.
export default defineNuxtRouteMiddleware(async to => {
  const session = useAuthSession();
  try {
    await session.ensureLoaded();
  } catch {
    // The API is unreachable or answers nonsense: the sign-in page says so when it is used.
  }
  const signedIn = session.principal.value !== null;
  if (to.path === "/login") return signedIn ? navigateTo(redirectTarget(to.query.redirect)) : undefined;
  if (signedIn) return undefined;
  return navigateTo({ path: "/login", query: to.fullPath === "/" ? {} : { redirect: to.fullPath } });
});
