export default defineAppConfig({
  // The admin client sends the session cookie instead of the development token.
  ntplatform: { auth: "session" },
});
