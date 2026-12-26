export default defineAppConfig({
  ui: {
    colors: { primary: "emerald", neutral: "zinc" },
  },
  ntplatform: {
    title: "NTPlatform",
    // The playground's admin token; an authentication layer switches it to `session`.
    auth: "token",
  },
});
