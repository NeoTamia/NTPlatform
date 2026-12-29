# Changelog

## 0.1.0 (2026-12-29)


### ✨ Features

* Add the Jobs port with PostgreSQL and BullMQ backends ([acedb1d](https://github.com/NeoTamia/NTPlatform/commit/acedb1d05c3552d1bce11dc4620216c01319d5fb))
* **api:** Bound the memory cache in bytes with CACHE_MAX_BYTES ([ad91636](https://github.com/NeoTamia/NTPlatform/commit/ad91636111c6b1eecd264f7f07159068d5d8dec7))
* **api:** Choose the authentication backend with AUTH_BACKEND ([eaddaa1](https://github.com/NeoTamia/NTPlatform/commit/eaddaa1ca88c399e066870f3bbfc1d7d5b911175))
* **api:** Choose the cache backend with CACHE_BACKEND ([9458fce](https://github.com/NeoTamia/NTPlatform/commit/9458fcecf514c45444c740e59a871c4c6b2602ce))
* **api:** Choose the jobs backend with JOBS_BACKEND ([38e1580](https://github.com/NeoTamia/NTPlatform/commit/38e15807824fc0451436d3440323a2af677a3460))
* **api:** Fail clearly when the chosen cache backend is not installed ([bf82a21](https://github.com/NeoTamia/NTPlatform/commit/bf82a21e1f2f04368d84e0c877b1ff52c0cb417f))
* **api:** Load the plugins with the plugin loader ([da8fa4a](https://github.com/NeoTamia/NTPlatform/commit/da8fa4a386e4db0dc887a6a7d7a20ee22c5d238c))
* **api:** Show the loader's failures in the admin API ([d73cea8](https://github.com/NeoTamia/NTPlatform/commit/d73cea81ccebe39b4157ed9913009b74bf1faad9))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **cache-redis:** Warn when Redis may evict tag indexes ([eb47b9d](https://github.com/NeoTamia/NTPlatform/commit/eb47b9d465a4168f3d478e039c8acc0aa2aea627))
* **cache:** Add the Cache port with memory and Redis backends ([bd2cf9a](https://github.com/NeoTamia/NTPlatform/commit/bd2cf9a43964c90b1e946253e57b6fb263bafc66))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* **http:** Add the HTTP layer and turn the API into a playground host ([5d0cb58](https://github.com/NeoTamia/NTPlatform/commit/5d0cb582cb41599125891f9b7d066423f3bc975a))
* **http:** Reload a plugin's code through the admin API ([bec2f14](https://github.com/NeoTamia/NTPlatform/commit/bec2f14c812cdca99c70c03ce0ad974426390a43))
* Load the host's plugins with the loader, and retry transient failures ([efb5b50](https://github.com/NeoTamia/NTPlatform/commit/efb5b5027c30bb1752aa607c79d7a6ab6dc33ef0))
* Say whether a failed package still has an installed plugin ([e66b737](https://github.com/NeoTamia/NTPlatform/commit/e66b737bf3e27a4174741ccec7816eecaf318642))


### 🐛 Bug Fixes

* **api:** Apply the plugin development defaults only in development ([aef1932](https://github.com/NeoTamia/NTPlatform/commit/aef19321a395199214c6439e353ad40f3738c564))
* **api:** Bound the wait for the watcher when the host stops ([4c329f0](https://github.com/NeoTamia/NTPlatform/commit/4c329f0e16a4383f80ff1d76db90734ff1c04ee7))
* **api:** Check AUTH_TRUSTED_PROXIES when the environment is read ([14396bf](https://github.com/NeoTamia/NTPlatform/commit/14396bf12c1a79955f40c8f979bbe6a8e75b6870))
* **api:** Halt the plugin manager first when the host stops ([7ef27bc](https://github.com/NeoTamia/NTPlatform/commit/7ef27bcbf655a4a8067798f638426cf0b6273b44))
* **api:** Keep the admin token next to Better Auth sessions ([02ebd67](https://github.com/NeoTamia/NTPlatform/commit/02ebd6726914b526c2240b0810d3e9a6a7aa8372))
* **api:** Log startup and watcher failures by errorType ([4553677](https://github.com/NeoTamia/NTPlatform/commit/45536772d748c168bea3be8c4a2ecc26b74c334e))
* **api:** Require CACHE_MAX_BYTES of at least 4 MiB ([0134616](https://github.com/NeoTamia/NTPlatform/commit/0134616151142a7edf7a2155ebcd8bd45632a128))
* **api:** Stop clearly when the chosen jobs backend is missing ([9b4e74d](https://github.com/NeoTamia/NTPlatform/commit/9b4e74d1c589c46c04b7dd1f24c29184c95fbb91))
* **api:** Store plugin roles again on every registry change ([9697df8](https://github.com/NeoTamia/NTPlatform/commit/9697df8c24aacd131f46952f45f218b8da86639a))
* **api:** Warn when production turns the rate limit off ([406b960](https://github.com/NeoTamia/NTPlatform/commit/406b960d2e028c5b6079b247fc674d2678f6b9c7))
* **auth-better-auth:** Check the base URL on its parsed form ([be858a5](https://github.com/NeoTamia/NTPlatform/commit/be858a55a6a713898199d1d99c27dc2f53b5e4bd))
* **auth-better-auth:** Grant a plugin's roles on its own subjects only ([afd6074](https://github.com/NeoTamia/NTPlatform/commit/afd6074664126a966472370e1401b87922b8b48a))
* **auth-better-auth:** Log the plugin roles a sync rewrites ([4a9e205](https://github.com/NeoTamia/NTPlatform/commit/4a9e205e61868e314075edcfd64536c0abbab048))
* **auth-better-auth:** Rate limit per client address ([528a3f7](https://github.com/NeoTamia/NTPlatform/commit/528a3f7735ef223d6605eb2974cd6e01c4338c60))
* Bound the host shutdown and cancel the migrations it meets ([17131f2](https://github.com/NeoTamia/NTPlatform/commit/17131f26da18cabe0c35b1e59436fbaee4be931c))
* **core:** End a subject's contest when its claimant goes ([76406c0](https://github.com/NeoTamia/NTPlatform/commit/76406c0faff009ca7672e18e84dec81fe3c18035))
* **core:** Keep the retry delay a number, and the interval above zero ([3534a43](https://github.com/NeoTamia/NTPlatform/commit/3534a4336534bd84ed234272a466f0ef5002332a))
* **core:** Refuse a plugin for every subject it contests, not the first ([0807d3a](https://github.com/NeoTamia/NTPlatform/commit/0807d3abdca5fbd85429245e7ad20eded5d186a8))
* **core:** Settle subject conflicts by record, not by discovery order ([f690bae](https://github.com/NeoTamia/NTPlatform/commit/f690bae0f349de3c55b284d4c31c5d682e24f488))
* **core:** Start nothing from retryFailed while the plugins stop ([1ff7443](https://github.com/NeoTamia/NTPlatform/commit/1ff74434260436e8c990cd93212d17c4dc9991cf))
* **core:** Stop reloading a plugin that rewrites its package.json ([6b5ad39](https://github.com/NeoTamia/NTPlatform/commit/6b5ad39f1aadcbd4857c7583558410965ad6de35))
* **core:** Watch for a plugins directory that does not exist yet ([daf582d](https://github.com/NeoTamia/NTPlatform/commit/daf582d65a4317aacfba3d70593f21a02824f3f6))
* **http:** Address the review of the HTTP layer ([da07eb3](https://github.com/NeoTamia/NTPlatform/commit/da07eb342c0250db9213c4a4589e18b531f3f277))
* **http:** Address the second review of the HTTP layer ([561710d](https://github.com/NeoTamia/NTPlatform/commit/561710d8bc707c1faef53ca71014ea9ee0ebfa8c))
* **http:** Address the third review of the HTTP layer ([3b548bc](https://github.com/NeoTamia/NTPlatform/commit/3b548bca3346bbbdca54d51003d3cb0a3cbfae64))
* **http:** Cut a failed plugin stream without a runtime report ([043c2c8](https://github.com/NeoTamia/NTPlatform/commit/043c2c88c3ded3cc98aeb7b3794bb3f4533e6b9c))
* **http:** Never hand a plugin's stream error to the runtime ([02c388a](https://github.com/NeoTamia/NTPlatform/commit/02c388a68f395a1c836b2ec4c2a3009ab9ba313b))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* Mark a failure whose message is the host's own ([f1c5014](https://github.com/NeoTamia/NTPlatform/commit/f1c5014496fb55591b02ed798a93faa7de0c86ff))
* **release:** Share runtime dependencies with npm consumers ([43c8d67](https://github.com/NeoTamia/NTPlatform/commit/43c8d67bbc208a3a9f83cc4ccd100fec2a216904))


### 📚 Documentation

* **api:** Say that the process exit cuts background releases ([0a2146f](https://github.com/NeoTamia/NTPlatform/commit/0a2146fc62615f3959c6d3032d5df579c7321aed))


### ♻️ Code Refactoring

* **api:** Check CACHE_KEY_PREFIX with the Redis backend's pattern ([987261f](https://github.com/NeoTamia/NTPlatform/commit/987261fe8867c97ebf3fb82f3069d63e6afcae65))
* **api:** Listen with Bun's longest idle timeout ([dd02c02](https://github.com/NeoTamia/NTPlatform/commit/dd02c027eb1d0092698ab65c0b3f93b1900d3a4c))
* **api:** Load the jobs backend as the cache's ([3ace9a7](https://github.com/NeoTamia/NTPlatform/commit/3ace9a716f232ca2c3b934715c5a39bd9ce36ae3))


### 🧪 Tests

* **api:** Check that a package off the allowlist runs no code ([33880b1](https://github.com/NeoTamia/NTPlatform/commit/33880b14555d186eb51392ba111ac14dd98da57d))
* **api:** Check the backend release when the runtime alone is disposed ([0b57c3b](https://github.com/NeoTamia/NTPlatform/commit/0b57c3b102e1cd1ffb800f1b4096035091174f36))
* **api:** Keep a plugin's error text out of logs and admin API ([c6f52ce](https://github.com/NeoTamia/NTPlatform/commit/c6f52ced0aac79d56670c34b2740bc18eebc9cf4))
* **api:** Stop the real host during a job, and list what it resolves ([5241448](https://github.com/NeoTamia/NTPlatform/commit/5241448cd1d576406e244714eef66b28455a99cd))
* **auth-better-auth:** Check the base URL in linear time ([637502f](https://github.com/NeoTamia/NTPlatform/commit/637502fb290ad097fbb5de516325b3753de0412d))
* **http:** Cover the error handler outside the runner ([1b57363](https://github.com/NeoTamia/NTPlatform/commit/1b5736328c448f8ce8bfdeb637514f25c0f8984b))
* **modularity:** Cover the Better Auth backend ([deca59b](https://github.com/NeoTamia/NTPlatform/commit/deca59b7beaed614377ac810146a8ebe21c067d0))
* **modularity:** Cover the jobs backends ([171ea56](https://github.com/NeoTamia/NTPlatform/commit/171ea5623c57e06d0255929886b267e2d69373db))
* **modularity:** List what the API bundle inlines ([24d2ea7](https://github.com/NeoTamia/NTPlatform/commit/24d2ea7f4b0825efa8ece17b6eeb3b127c5e8616))
* **modularity:** Run the API bundle and refuse inlined backends ([dea3373](https://github.com/NeoTamia/NTPlatform/commit/dea3373b67f74316a3675dc5a88342e1eef2fc67))
* Sort without mutating in the subject contest tests ([c43b15e](https://github.com/NeoTamia/NTPlatform/commit/c43b15e5a11b69e1ff96a83863cfb99c2bcd5cf6))


### 🔧 Build System

* **api:** Install Better Auth in the image only when chosen ([0c1a258](https://github.com/NeoTamia/NTPlatform/commit/0c1a258138be367ef28a149e1210114f344b9acc))
* **api:** Ship only the chosen cache backends ([0f77e3f](https://github.com/NeoTamia/NTPlatform/commit/0f77e3ffe4133d9b67bc660014e5f7de78ffc8b0))
* **release:** Ship the cache backends ([d9fc996](https://github.com/NeoTamia/NTPlatform/commit/d9fc996ecdd0f0f6276d45228fa1a0bb215b8cf2))


### 👷 Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-auth-better-auth bumped to 0.1.0
    * @neotamia/ntplatform-cache-memory bumped to 0.1.0
    * @neotamia/ntplatform-cache-redis bumped to 0.1.0
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-database bumped to 0.1.0
    * @neotamia/ntplatform-http bumped to 0.1.0
    * @neotamia/ntplatform-jobs-bullmq bumped to 0.1.0
    * @neotamia/ntplatform-jobs-postgres bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
