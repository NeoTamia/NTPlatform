:robot: I have created a release *beep* *boop*
---


<details><summary>api: 0.1.0</summary>

## 0.1.0 (2026-12-29)


### ( Features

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


### = Bug Fixes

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


### =Ú Documentation

* **api:** Say that the process exit cuts background releases ([0a2146f](https://github.com/NeoTamia/NTPlatform/commit/0a2146fc62615f3959c6d3032d5df579c7321aed))


### { Code Refactoring

* **api:** Check CACHE_KEY_PREFIX with the Redis backend's pattern ([987261f](https://github.com/NeoTamia/NTPlatform/commit/987261fe8867c97ebf3fb82f3069d63e6afcae65))
* **api:** Listen with Bun's longest idle timeout ([dd02c02](https://github.com/NeoTamia/NTPlatform/commit/dd02c027eb1d0092698ab65c0b3f93b1900d3a4c))
* **api:** Load the jobs backend as the cache's ([3ace9a7](https://github.com/NeoTamia/NTPlatform/commit/3ace9a716f232ca2c3b934715c5a39bd9ce36ae3))


### >ê Tests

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


### =' Build System

* **api:** Install Better Auth in the image only when chosen ([0c1a258](https://github.com/NeoTamia/NTPlatform/commit/0c1a258138be367ef28a149e1210114f344b9acc))
* **api:** Ship only the chosen cache backends ([0f77e3f](https://github.com/NeoTamia/NTPlatform/commit/0f77e3ffe4133d9b67bc660014e5f7de78ffc8b0))
* **release:** Ship the cache backends ([d9fc996](https://github.com/NeoTamia/NTPlatform/commit/d9fc996ecdd0f0f6276d45228fa1a0bb215b8cf2))


### =w Continuous Integration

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
</details>

<details><summary>api-client: 0.1.0</summary>

## 0.1.0 (2026-12-29)


###   BREAKING CHANGES

* **http:** RequestAbilitiesShape.forRequest resolves with `{ ability, principal }` instead of the ability alone. RequestAbilities.bearerToken is unchanged for its callers.

### ( Features

* **api-client:** Call the admin API with a typed Eden client ([6ea8612](https://github.com/NeoTamia/NTPlatform/commit/6ea86122d7c6e26189c30907ae971bcb8dee4ec3))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **dashboard:** Typed Eden admin client and API versions on the Plugins page ([c0635ef](https://github.com/NeoTamia/NTPlatform/commit/c0635ef6c76408e2cdc1487498406d4ab1cb4ffb))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* **http:** Identify the caller through the RequestAbilities port ([8907e1d](https://github.com/NeoTamia/NTPlatform/commit/8907e1de104902ce5c4b5a6e1def0c15705cd81a))
* **http:** Reload a plugin's code through the admin API ([bec2f14](https://github.com/NeoTamia/NTPlatform/commit/bec2f14c812cdca99c70c03ce0ad974426390a43))
* **http:** Serve the plugin load failures to admins ([f1bee9b](https://github.com/NeoTamia/NTPlatform/commit/f1bee9bd92f1a43dd95f906914826b7893c3e287))
* Say whether a failed package still has an installed plugin ([e66b737](https://github.com/NeoTamia/NTPlatform/commit/e66b737bf3e27a4174741ccec7816eecaf318642))


### = Bug Fixes

* **api-client:** Create one timeout signal per request ([ca691d7](https://github.com/NeoTamia/NTPlatform/commit/ca691d71856879e65d698566287687ef29c3a3e8))
* **api-client:** Declare elysia and the http package as peers ([e35b9f0](https://github.com/NeoTamia/NTPlatform/commit/e35b9f05764b165bcb3d786a1d31dac61ed20edd))
* **api-client:** Hand a valid JSON answer to Eden untouched ([2111210](https://github.com/NeoTamia/NTPlatform/commit/211121015d447b461ac01b138aa86d3dacb57c11))
* **api-client:** Keep the status of a JSON answer that fails to parse ([658d144](https://github.com/NeoTamia/NTPlatform/commit/658d14465185a03d1708fa5831df9f8894d3186f))
* **api-client:** Rebuild a bodiless status with a null body ([28db1fe](https://github.com/NeoTamia/NTPlatform/commit/28db1fec456e83dd78038c7d9e5df5dcca920860))
* **core:** Stop reloading a plugin that rewrites its package.json ([6b5ad39](https://github.com/NeoTamia/NTPlatform/commit/6b5ad39f1aadcbd4857c7583558410965ad6de35))
* **http:** Support strict Bun consumers without DOM types ([01dc405](https://github.com/NeoTamia/NTPlatform/commit/01dc405eefa8ab99c0d9394ab9bdf8ae5c20de20))


### =Ú Documentation

* **api-client:** Say where the peer dependencies resolve from ([c028a43](https://github.com/NeoTamia/NTPlatform/commit/c028a43f01a4afaa8e0497a7f4bc0b6694126701))


### >ê Tests

* **api-client:** Run the client against the real host app ([dcc4bf8](https://github.com/NeoTamia/NTPlatform/commit/dcc4bf835af808bfdaeb419f191bc2750d221a65))


### =w Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-http bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
  * peerDependencies
    * @neotamia/ntplatform-http bumped to 0.1.0
</details>

<details><summary>auth-better-auth: 0.1.0</summary>

## 0.1.0 (2026-12-29)


### ( Features

* **auth-better-auth:** Add accounts, sessions and roles ([6c99c0a](https://github.com/NeoTamia/NTPlatform/commit/6c99c0ac3a6781ebb455f52865582208a68399f1))
* **auth-better-auth:** Disable accounts, revoke sessions, set passwords ([2831e26](https://github.com/NeoTamia/NTPlatform/commit/2831e2640c8ac1862b940f3eabb811ec5fb919f3))
* **auth-better-auth:** Limit sign-ins and password changes per account ([b828b67](https://github.com/NeoTamia/NTPlatform/commit/b828b67a25b8c693af65fa29a87cb0d5346d726c))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))


### = Bug Fixes

* **auth-better-auth:** Apply a plugin's denials after its grants ([cd0c9a4](https://github.com/NeoTamia/NTPlatform/commit/cd0c9a465b228e2fd1bec83df5d8ef65c17c9235))
* **auth-better-auth:** Check the base URL on its parsed form ([be858a5](https://github.com/NeoTamia/NTPlatform/commit/be858a55a6a713898199d1d99c27dc2f53b5e4bd))
* **auth-better-auth:** Close the Better Auth routes nobody needs ([39797c0](https://github.com/NeoTamia/NTPlatform/commit/39797c0940b1054f44e3d362a9e88367b588754d))
* **auth-better-auth:** Create the first administrator in one transaction ([f269034](https://github.com/NeoTamia/NTPlatform/commit/f269034a869ecd920c932315241c0666f57935de))
* **auth-better-auth:** Grant a plugin's roles on its own subjects only ([afd6074](https://github.com/NeoTamia/NTPlatform/commit/afd6074664126a966472370e1401b87922b8b48a))
* **auth-better-auth:** Log Better Auth's lines as fixed events ([bcd4790](https://github.com/NeoTamia/NTPlatform/commit/bcd479030dc553b32c35bf6bc458c2491c7e1e85))
* **auth-better-auth:** Log the plugin roles a sync rewrites ([4a9e205](https://github.com/NeoTamia/NTPlatform/commit/4a9e205e61868e314075edcfd64536c0abbab048))
* **auth-better-auth:** Name the HTTPS session cookie __Host- ([00cf3c1](https://github.com/NeoTamia/NTPlatform/commit/00cf3c17fb222414e3fd968e60cebfd0751ba606))
* **auth-better-auth:** Rate limit per client address ([528a3f7](https://github.com/NeoTamia/NTPlatform/commit/528a3f7735ef223d6605eb2974cd6e01c4338c60))
* **auth-better-auth:** Refuse Origin null on state-changing requests ([973acd9](https://github.com/NeoTamia/NTPlatform/commit/973acd94ad6c4de31df397c05dfe790c62f670d8))
* **auth-better-auth:** Refuse sessions created under old credentials ([f826e26](https://github.com/NeoTamia/NTPlatform/commit/f826e266aa8667e2e4b18a81f1947bc91aab91a5))
* **auth-better-auth:** Refuse the sessions of a disabled account ([0645fb8](https://github.com/NeoTamia/NTPlatform/commit/0645fb85e9db3cbbee17988b523bd85da3ab8432))
* **auth-better-auth:** Sign other sessions out on a password change ([8394eab](https://github.com/NeoTamia/NTPlatform/commit/8394eab87036b989f50677cce0e7a1d271aec676))
* **auth-better-auth:** Take the rightmost hop when every hop is trusted ([474ddfe](https://github.com/NeoTamia/NTPlatform/commit/474ddfe646e68fca2e64e48c5b08d0e7e1fa1673))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* Close review findings on cleanup and claim races ([83f5697](https://github.com/NeoTamia/NTPlatform/commit/83f56978db9f772ff9c3dd807ffb76f6ddb4b3be))
* **core:** End a subject's contest when its claimant goes ([76406c0](https://github.com/NeoTamia/NTPlatform/commit/76406c0faff009ca7672e18e84dec81fe3c18035))
* **core:** Refuse a plugin for every subject it contests, not the first ([0807d3a](https://github.com/NeoTamia/NTPlatform/commit/0807d3abdca5fbd85429245e7ad20eded5d186a8))
* **core:** Settle subject conflicts by record, not by discovery order ([f690bae](https://github.com/NeoTamia/NTPlatform/commit/f690bae0f349de3c55b284d4c31c5d682e24f488))


### ¡ Performance Improvements

* **auth-better-auth:** Keep a user's role rules a few seconds ([66c8e60](https://github.com/NeoTamia/NTPlatform/commit/66c8e6029d16bf157e84542f5bd19ca00aef157d))


### =Ú Documentation

* **auth-better-auth:** Say that a plugin's code owns its roles ([1189eb0](https://github.com/NeoTamia/NTPlatform/commit/1189eb0b2c3a9ed3b4d11bd50e9ac4c7ec25f3a5))
* **auth-better-auth:** Say when a session stops counting ([71c795b](https://github.com/NeoTamia/NTPlatform/commit/71c795b049e283d67f280723275ed18df1f27873))
* **auth-better-auth:** Say who installs Better Auth, and how to drop it ([70ba5ca](https://github.com/NeoTamia/NTPlatform/commit/70ba5ca402ea8fb1ddc252e211970e9755e9f5c0))


### >ê Tests

* **auth-better-auth:** Check the base URL in linear time ([637502f](https://github.com/NeoTamia/NTPlatform/commit/637502fb290ad097fbb5de516325b3753de0412d))


### =' Build System

* **api:** Install Better Auth in the image only when chosen ([0c1a258](https://github.com/NeoTamia/NTPlatform/commit/0c1a258138be367ef28a149e1210114f344b9acc))
* **auth-better-auth:** Declare the dashboard layer's optional peers ([14f566e](https://github.com/NeoTamia/NTPlatform/commit/14f566e34f0c0a89a9ee3762d763f502b63b30a0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-database bumped to 0.1.0
    * @neotamia/ntplatform-http bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
  * devDependencies
    * @neotamia/ntplatform-core bumped to 0.1.0
</details>

<details><summary>cache-memory: 0.1.0</summary>

## 0.1.0 (2026-12-29)


### ( Features

* **cache-memory:** Add the in-process cache backend ([adb5611](https://github.com/NeoTamia/NTPlatform/commit/adb561153ef2040656770b94a4ab585509a3fbed))
* **cache-memory:** Bound bytes and give each plugin a quota ([2951655](https://github.com/NeoTamia/NTPlatform/commit/2951655f04b660479598b850fa47ca21caa25158))
* **cache:** Add the Cache port with memory and Redis backends ([bd2cf9a](https://github.com/NeoTamia/NTPlatform/commit/bd2cf9a43964c90b1e946253e57b6fb263bafc66))


### = Bug Fixes

* **cache-memory:** Drop expired entries before evicting live ones ([37ad42e](https://github.com/NeoTamia/NTPlatform/commit/37ad42e27797573f3997d462bbfb80e62f09e81a))
* **cache-memory:** Evict from the biggest namespace first ([d1ec1af](https://github.com/NeoTamia/NTPlatform/commit/d1ec1af385e4cd1a1006c33495eaf371d5fdf500))
* **cache-memory:** Refuse an oversized entry before evicting ([b8d279e](https://github.com/NeoTamia/NTPlatform/commit/b8d279eda41e4787923cad9f6de98467211128bb))
* **cache:** Keep a value another version wrote since it was read ([fc925db](https://github.com/NeoTamia/NTPlatform/commit/fc925db8aeb36acac9b66adda8e51d8d60e36c12))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-sdk bumped to 0.1.0
</details>

<details><summary>cache-redis: 0.1.0</summary>

## 0.1.0 (2026-12-29)


### ( Features

* **cache-redis:** Add the Redis cache backend ([2280e69](https://github.com/NeoTamia/NTPlatform/commit/2280e691a748b348a54cf0011323de7ca0cbac3b))
* **cache-redis:** Warn when Redis may evict tag indexes ([eb47b9d](https://github.com/NeoTamia/NTPlatform/commit/eb47b9d465a4168f3d478e039c8acc0aa2aea627))
* **cache:** Add the Cache port with memory and Redis backends ([bd2cf9a](https://github.com/NeoTamia/NTPlatform/commit/bd2cf9a43964c90b1e946253e57b6fb263bafc66))


### = Bug Fixes

* **cache-redis:** Bound tag indexes with sorted sets ([34cd978](https://github.com/NeoTamia/NTPlatform/commit/34cd97884b45114776374d6d7e359bfe6d4bb4d4))
* **cache-redis:** Bound the batches of invalidateTag ([a4ece40](https://github.com/NeoTamia/NTPlatform/commit/a4ece4091626942e4217ac88ae542268a3fe5fba))
* **cache-redis:** Keep tag members that expire this millisecond ([07dd07f](https://github.com/NeoTamia/NTPlatform/commit/07dd07f1f5de8e9f928edd4d8ea7490972d5ecdd))
* **cache:** Bound TTLs before anything is written ([1d251cf](https://github.com/NeoTamia/NTPlatform/commit/1d251cf51662b9ad82e7376eb7f2927ac6c40196))
* **cache:** Keep a value another version wrote since it was read ([fc925db](https://github.com/NeoTamia/NTPlatform/commit/fc925db8aeb36acac9b66adda8e51d8d60e36c12))


### =Ú Documentation

* **cache-redis:** Document partial writes and full-database scans ([94fa577](https://github.com/NeoTamia/NTPlatform/commit/94fa57738da43d3ac815f1beacc68ee32f51526e))


### { Code Refactoring

* **api:** Check CACHE_KEY_PREFIX with the Redis backend's pattern ([987261f](https://github.com/NeoTamia/NTPlatform/commit/987261fe8867c97ebf3fb82f3069d63e6afcae65))
* **cache-redis:** Keep tag indexes under z: ([fcb2bb4](https://github.com/NeoTamia/NTPlatform/commit/fcb2bb4aa5b3846c97d01d78106017f6b7b4274d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-sdk bumped to 0.1.0
</details>

<details><summary>contracts: 0.1.0</summary>

## 0.1.0 (2026-12-29)


### ( Features

* **contracts:** Describe the packages the loader could not load ([deffbdd](https://github.com/NeoTamia/NTPlatform/commit/deffbdd66de55b1d6109764c97f1e0e5cff7cb36))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* **http:** Add the HTTP layer and turn the API into a playground host ([5d0cb58](https://github.com/NeoTamia/NTPlatform/commit/5d0cb582cb41599125891f9b7d066423f3bc975a))
* **http:** Map the migrating state and the migration failures ([26297cd](https://github.com/NeoTamia/NTPlatform/commit/26297cdb21b463b0b5cc6928207f5261766fae9b))
* Say whether a failed package still has an installed plugin ([e66b737](https://github.com/NeoTamia/NTPlatform/commit/e66b737bf3e27a4174741ccec7816eecaf318642))


### = Bug Fixes

* **core:** Log and report only the type of a plugin's error ([fa94bb8](https://github.com/NeoTamia/NTPlatform/commit/fa94bb8b6675241c4b920b7ae395e359b3d0d6e1))
* **http:** Address the review of the HTTP layer ([da07eb3](https://github.com/NeoTamia/NTPlatform/commit/da07eb342c0250db9213c4a4589e18b531f3f277))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* Mark a failure whose message is the host's own ([f1c5014](https://github.com/NeoTamia/NTPlatform/commit/f1c5014496fb55591b02ed798a93faa7de0c86ff))
* **release:** Share runtime dependencies with npm consumers ([43c8d67](https://github.com/NeoTamia/NTPlatform/commit/43c8d67bbc208a3a9f83cc4ccd100fec2a216904))


### =w Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-sdk bumped to 0.1.0
</details>

<details><summary>core: 0.1.0</summary>

## 0.1.0 (2026-12-29)


###   BREAKING CHANGES

* **core:** ReplaceFailed reports a reason and whether the previous version restarted
* **core:** PluginStatus.error is replaced by failure { reason, message }, and the new waiting state reports waitingFor.

### ( Features

* Add the plugin runtime ([63af5bc](https://github.com/NeoTamia/NTPlatform/commit/63af5bcfda31e7506c6bbae5374b30139c9b931c))
* Add the plugin runtime ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **core:** Add close, used by the layer to refuse operations after shutdown ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Add replace to upgrade a plugin in place, with rollback ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Add the plugin manager ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **core:** Date each failure the loader keeps ([b11c110](https://github.com/NeoTamia/NTPlatform/commit/b11c11021abf73138fbae89c15181527abe194f7))
* **core:** Discover plugins and install them while the host runs ([aafa18a](https://github.com/NeoTamia/NTPlatform/commit/aafa18aa18598f01222fa2209ff8656689d1e6c0))
* **core:** Discover plugins and install them while the host runs ([1ad9007](https://github.com/NeoTamia/NTPlatform/commit/1ad90077c55f1d363b0ae15eafa56adb06f042a1))
* **core:** Let the host provide services to plugins ([3758fe4](https://github.com/NeoTamia/NTPlatform/commit/3758fe48e3f59b5ff8bfe776d09d1877be176787))
* **core:** Migrate plugins before enabling them ([f969d06](https://github.com/NeoTamia/NTPlatform/commit/f969d06dc10b5663e8ad690ca5e91677f964ab3c))
* **core:** Name the SQLSTATE of a failed migration ([5564224](https://github.com/NeoTamia/NTPlatform/commit/5564224542019decc9c4a2ac4da1ecc6b781fc84))
* **core:** ReplaceFailed reports a reason and whether the previous version restarted ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Retry the plugins whose failure may pass, periodically ([42ed7b5](https://github.com/NeoTamia/NTPlatform/commit/42ed7b5cbb7ef2cc8c371b2693fb5f099dee9ca1))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* Give each plugin its own database schema and migrations ([4d935be](https://github.com/NeoTamia/NTPlatform/commit/4d935be6ca3b3696d91df4b55f66e1e35aba8ff6))
* Load the host's plugins with the loader, and retry transient failures ([efb5b50](https://github.com/NeoTamia/NTPlatform/commit/efb5b5027c30bb1752aa607c79d7a6ab6dc33ef0))
* **sdk:** Add definePlugin with services between plugins ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **sdk:** Describe the caller's principal and plugin roles ([e4faa88](https://github.com/NeoTamia/NTPlatform/commit/e4faa887a264bee55c2c8d2aa8bb043f17770a27))


### = Bug Fixes

* Address audit follow-ups ([b9cc841](https://github.com/NeoTamia/NTPlatform/commit/b9cc841fa01ca4c4703a9c36bc8459248044398a))
* Address audit follow-ups ([912c4b4](https://github.com/NeoTamia/NTPlatform/commit/912c4b463ca58040cc1c942202b6ed1eaee9efe0))
* Address the review of the plugin database ([c6b8cff](https://github.com/NeoTamia/NTPlatform/commit/c6b8cffbd42ae2145a1ffa71f07d151362ca86a2))
* **api:** Store plugin roles again on every registry change ([9697df8](https://github.com/NeoTamia/NTPlatform/commit/9697df8c24aacd131f46952f45f218b8da86639a))
* **auth-better-auth:** Grant a plugin's roles on its own subjects only ([afd6074](https://github.com/NeoTamia/NTPlatform/commit/afd6074664126a966472370e1401b87922b8b48a))
* Bound the host shutdown and cancel the migrations it meets ([17131f2](https://github.com/NeoTamia/NTPlatform/commit/17131f26da18cabe0c35b1e59436fbaee4be931c))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* Close review findings on cleanup and claim races ([83f5697](https://github.com/NeoTamia/NTPlatform/commit/83f56978db9f772ff9c3dd807ffb76f6ddb4b3be))
* **core:** A failing dependent no longer keeps the other waiting plugins waiting ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** A new version may not drop a service another plugin requires ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** A release that outlived its timeout is waited for once more, as documented ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Age plugin failures by the monotonic clock ([bfa9a82](https://github.com/NeoTamia/NTPlatform/commit/bfa9a828d0065169f4368bec782bbab8911b186c))
* **core:** An interrupted caller no longer marks the plugins after it as failed ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** An interruption outside the waits leaves the next plugin untouched ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Apply the fourth review follow-ups ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Back off the retries of a plugin that failed to start ([fe00a14](https://github.com/NeoTamia/NTPlatform/commit/fe00a145fa133a4b916fcfa9322664234c10f5e6))
* **core:** Bound the shutdown and cancel the migrations it meets ([c5f4ffc](https://github.com/NeoTamia/NTPlatform/commit/c5f4ffcd354dbda6eef1842af7aa5d2cc5e484eb))
* **core:** Catch ABA changes during an import, and retry a plugin that failed to start ([5128950](https://github.com/NeoTamia/NTPlatform/commit/51289508fb34fb38413f23c0410a0928bd19e253))
* **core:** Close is idempotent, register rejects a value that is not a definition ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Close the gaps found by the second review ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Close the gaps found by the third review ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Close the gaps found by the third review of plugin reloads ([9e94bcd](https://github.com/NeoTamia/NTPlatform/commit/9e94bcd9b7f20a8143c5d53e5838ef76162e4785))
* **core:** Date a failed upgrade by its outcome, not its reason ([f87910d](https://github.com/NeoTamia/NTPlatform/commit/f87910da6949087e03d8b7fddfb887a8768ffaa1))
* **core:** Date a load failure again when its message changes ([6afba50](https://github.com/NeoTamia/NTPlatform/commit/6afba50da4dee8b0464613a1d5a2c765f08cc336))
* **core:** Decide a watcher upgrade again under the lock, always ([e820072](https://github.com/NeoTamia/NTPlatform/commit/e8200727a392f42b1e027357f0e3fbcce1375fe8))
* **core:** Detect stale loads by fingerprinting before and after the import ([e4f249f](https://github.com/NeoTamia/NTPlatform/commit/e4f249f5266618b4cb17ec746d6757039fdce077))
* **core:** End a subject's contest when its claimant goes ([76406c0](https://github.com/NeoTamia/NTPlatform/commit/76406c0faff009ca7672e18e84dec81fe3c18035))
* **core:** Follow the stricter replace and manifest of the plugin runtime ([64c0a9b](https://github.com/NeoTamia/NTPlatform/commit/64c0a9ba9db3e4a0be554cc40605529b1bae387c))
* **core:** Follow up on the fifth review of plugin reloads ([6d49dd7](https://github.com/NeoTamia/NTPlatform/commit/6d49dd76bb5e88ddb42eda71690391bb78a3aacb))
* **core:** Forget a plugin's failure when it is uninstalled ([086e2bb](https://github.com/NeoTamia/NTPlatform/commit/086e2bb8566b0a5b980c64169cbc91e0ee2486b0))
* **core:** Forget load failures that no longer apply ([21c43e9](https://github.com/NeoTamia/NTPlatform/commit/21c43e917bf7e855e30102d65f40a55daa33e200))
* **core:** Give plugins only their own context, never the caller's ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Give the growing delay to code a failed version did not read ([9ed6328](https://github.com/NeoTamia/NTPlatform/commit/9ed63283af8b4b4dfe0514634ddeeadfaeea950a))
* **core:** Ignore package.json times while a stopped version runs ([aabc1cf](https://github.com/NeoTamia/NTPlatform/commit/aabc1cfa65c009c2f6142fe06440d2b6b620bd4e))
* **core:** Ignore roots started with a captured plugin context ([c722f06](https://github.com/NeoTamia/NTPlatform/commit/c722f06bdf198ea865195813d1f33cb00e7f0791))
* **core:** Ignore what a plugin writes before it fails to start ([b381002](https://github.com/NeoTamia/NTPlatform/commit/b381002af7709f208deffa8ad18c33ba53533a0b))
* **core:** Keep a disable that comes during the upgrade of a failed plugin ([01e9113](https://github.com/NeoTamia/NTPlatform/commit/01e9113500c6b23b0a8cba8dddd5f2c83f3be61c))
* **core:** Keep a new version's modules while its release still runs ([e0fd53b](https://github.com/NeoTamia/NTPlatform/commit/e0fd53b00bb2149d2f6bd0af0c8629a3ddbc25b8))
* **core:** Keep a refused replacement or a gone plugin from contesting ([a97a4e8](https://github.com/NeoTamia/NTPlatform/commit/a97a4e80930d01800861eb66e7b280cfaf1fd4ab))
* **core:** Keep a retry from holding the manager behind migrations ([f5ca671](https://github.com/NeoTamia/NTPlatform/commit/f5ca671d43fe52a93ec3df87c821bf3df67b2d60))
* **core:** Keep every field of a loaded plugin definition ([80679b7](https://github.com/NeoTamia/NTPlatform/commit/80679b727c9c36b85b9ab630f8cf600efdd5b6f1))
* **core:** Keep the host's fields of a log line last to be set ([c87309b](https://github.com/NeoTamia/NTPlatform/commit/c87309bc95b5692aafe7cd94cc12c399d6f93ff3))
* **core:** Keep the new version of an upgrade whose migrations started ([26825df](https://github.com/NeoTamia/NTPlatform/commit/26825df41cf075083cfefd927318ea1fb4e80e48))
* **core:** Keep the periodic retry going after a check dies ([b6a59c3](https://github.com/NeoTamia/NTPlatform/commit/b6a59c3eebb4de58045dcce50b1557da41e22d29))
* **core:** Keep the retry delay a number, and the interval above zero ([3534a43](https://github.com/NeoTamia/NTPlatform/commit/3534a4336534bd84ed234272a466f0ef5002332a))
* **core:** Let enable resume the retries after a stop ([f4c5350](https://github.com/NeoTamia/NTPlatform/commit/f4c5350a1d3364d853cbc4435a1aa12f57f4254c))
* **core:** Log and report only the type of a plugin's error ([fa94bb8](https://github.com/NeoTamia/NTPlatform/commit/fa94bb8b6675241c4b920b7ae395e359b3d0d6e1))
* **core:** Log failed plugin fibers ([eb71719](https://github.com/NeoTamia/NTPlatform/commit/eb71719a333f56b22bf9722ff91991aac972a174))
* **core:** Look plugins up when an operation runs ([08e7382](https://github.com/NeoTamia/NTPlatform/commit/08e7382a798401856e82914d0202361b3f9f1d1f))
* **core:** Make errorType total ([7bbe752](https://github.com/NeoTamia/NTPlatform/commit/7bbe75240adc131af9b226e40d18489a3bdf73e8))
* **core:** Make plugin reloads isolated, safe and quiet ([cdb08e1](https://github.com/NeoTamia/NTPlatform/commit/cdb08e11acb823da5c179a8a8e1d79374a4bd88e))
* **core:** Make the plugin lifecycle safe under interruption and failure ([fad0431](https://github.com/NeoTamia/NTPlatform/commit/fad04319a9a75a52c567bfb31e3a53b92be7aae8))
* **core:** Make the plugin watcher retry, follow and release safely ([b2107ff](https://github.com/NeoTamia/NTPlatform/commit/b2107ff4065f4ba04ca63a6f4ef6cc90d051a903))
* **core:** Never leak a plugin scope ([fad0431](https://github.com/NeoTamia/NTPlatform/commit/fad04319a9a75a52c567bfb31e3a53b92be7aae8))
* **core:** Never restart the previous version while the new one is still stopping ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Plugins and their finalizers run with the host runtime, never the caller's ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Plugins inherit only runtime References, never the host's services ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Quote an exported plugin id only when it is one ([d9f520b](https://github.com/NeoTamia/NTPlatform/commit/d9f520b4cab719784c6794fda6f592fdfe3b2563))
* **core:** Record a failed install or upgrade under the lock ([01c17c8](https://github.com/NeoTamia/NTPlatform/commit/01c17c8e31be6f8002ae35c09940dd2a103aa17c))
* **core:** Record what a failed attempt rewrote without reading it ([3a104c0](https://github.com/NeoTamia/NTPlatform/commit/3a104c03fd6b639a79c1a8a4e104b811cec9ea8e))
* **core:** Refuse a plugin for every subject it contests, not the first ([0807d3a](https://github.com/NeoTamia/NTPlatform/commit/0807d3abdca5fbd85429245e7ad20eded5d186a8))
* **core:** Reject an id that is not a string, keep suspendedBy across a replace ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Releases always complete, even during a shutdown driven by an interruption ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Reload a version whose file was written back during its import ([8e1b2da](https://github.com/NeoTamia/NTPlatform/commit/8e1b2da46b2b6f629cb294da2d3a09fe9e28f6a9)), refs [#12](https://github.com/NeoTamia/NTPlatform/issues/12)
* **core:** Replace is no longer interruptible, and rolls back a version that would wait ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Replace resumes the plugins waiting for a replaced provider ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Report a system watch the loader cannot set again ([571a2ff](https://github.com/NeoTamia/NTPlatform/commit/571a2ff1d85b43d120bce73f20a880fd867b6496))
* **core:** Retry a failed start for its code, not for the data it writes ([c6bf4f9](https://github.com/NeoTamia/NTPlatform/commit/c6bf4f93be6bc47ab1f047f2fa98efe28393017f))
* **core:** Retry a failed upgrade for code, not for what the old version writes ([7a5f9fe](https://github.com/NeoTamia/NTPlatform/commit/7a5f9fe7a51ade5920d5da513da865bee3336a20))
* **core:** Retry a plugin that failed to start once its package changes ([ba5196b](https://github.com/NeoTamia/NTPlatform/commit/ba5196b229fe97fbe81ec5be71df44e21e32d876)), refs [#13](https://github.com/NeoTamia/NTPlatform/issues/13)
* **core:** Retry what a plugin writes as it loads or starts with the growing delay ([47ad01f](https://github.com/NeoTamia/NTPlatform/commit/47ad01fb2bd48d7f57b6604626e36fe9053719ba))
* **core:** Say once that a plugin waits for its own migrations ([f8fe7ab](https://github.com/NeoTamia/NTPlatform/commit/f8fe7abf7825c84e68798caaab9db60192c7d0c0))
* **core:** Say once that an upgrade did not start, not that it upgraded ([af76b85](https://github.com/NeoTamia/NTPlatform/commit/af76b852f62ead5e0fab54232ef3bbcf011a4a23))
* **core:** Settle subject conflicts by record, not by discovery order ([f690bae](https://github.com/NeoTamia/NTPlatform/commit/f690bae0f349de3c55b284d4c31c5d682e24f488))
* **core:** Show a tag that reads as data as Error ([c75a3b9](https://github.com/NeoTamia/NTPlatform/commit/c75a3b98d673c520937b80c460999e0855e6bab5))
* **core:** Start a package the watcher adds unless it was disabled ([fee5573](https://github.com/NeoTamia/NTPlatform/commit/fee55736a5c38af47e0300771903ca5c00df1485))
* **core:** Start nothing from retryFailed while the plugins stop ([1ff7443](https://github.com/NeoTamia/NTPlatform/commit/1ff74434260436e8c990cd93212d17c4dc9991cf))
* **core:** Start nothing with unlessDisabled while the host stops ([19d4e07](https://github.com/NeoTamia/NTPlatform/commit/19d4e076cc83fbcaa4b492158c7051e1317c6cec))
* **core:** Stop an enable waiting for a release when the host halts ([443baff](https://github.com/NeoTamia/NTPlatform/commit/443bafff72fd41bc29acef48622586c9d7a9b2ef))
* **core:** Stop reloading a plugin that rewrites its package.json ([6b5ad39](https://github.com/NeoTamia/NTPlatform/commit/6b5ad39f1aadcbd4857c7583558410965ad6de35))
* **core:** Stop reloading a plugin that rewrites its package.json ([5f4529b](https://github.com/NeoTamia/NTPlatform/commit/5f4529bd27406ad0f554b485d7ec77dda0585d87)), refs [#22](https://github.com/NeoTamia/NTPlatform/issues/22)
* **core:** Tie the failed-start baseline and its warning to one failure ([2e763b8](https://github.com/NeoTamia/NTPlatform/commit/2e763b87dcbda72f0a89b151c14d558650fec8df))
* **core:** Track background cleanups and wait for them before reusing a provider ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Track background cleanups beyond unregister, and wait for each one once ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Validate hand-written definitions and fail cleanly on a non-Context result ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Wait the retry delay when the decision under the lock asks for it ([f06af2a](https://github.com/NeoTamia/NTPlatform/commit/f06af2adc3668d0e002aef5d9105b542a9ecf04b))
* **core:** Walk every object of a log's fields without its toJSON ([f5d4a28](https://github.com/NeoTamia/NTPlatform/commit/f5d4a284bb75831423c440b839ab0acc1e7b9eec))
* **core:** Watch for a plugins directory that does not exist yet ([daf582d](https://github.com/NeoTamia/NTPlatform/commit/daf582d65a4317aacfba3d70593f21a02824f3f6))
* **core:** Write an error among a log's fields as its type ([4d3a2db](https://github.com/NeoTamia/NTPlatform/commit/4d3a2db6e6bb2573327db51d6d93ff5598effb00))
* **http:** Name an import's cause only from known classes ([9221316](https://github.com/NeoTamia/NTPlatform/commit/9221316aa06fb509460a292129f02fdd6ff34ba9))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* Mark a failure whose message is the host's own ([f1c5014](https://github.com/NeoTamia/NTPlatform/commit/f1c5014496fb55591b02ed798a93faa7de0c86ff))
* **release:** Share runtime dependencies with npm consumers ([43c8d67](https://github.com/NeoTamia/NTPlatform/commit/43c8d67bbc208a3a9f83cc4ccd100fec2a216904))
* **sdk:** Keep the id pattern in the JSON Schema, refuse encoded or control characters in paths ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **sdk:** Manifest paths must stay inside the package, unknown keys and long ids are refused ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))


### ¡ Performance Improvements

* **core:** Explore each provider once when looking for a cycle ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))


### =Ú Documentation

* **core:** Count a waiting plugin's start among those the loader does not see ([4d2fa45](https://github.com/NeoTamia/NTPlatform/commit/4d2fa458ac72c06fd44d50e88281bccc426f0a19))
* **core:** Describe the limits of the loader's stale and failed-start checks ([26b22fe](https://github.com/NeoTamia/NTPlatform/commit/26b22fea2b15de5d2fb92bd1053c24de6e641d0c))
* **core:** Name every start the loader does not see ([4933917](https://github.com/NeoTamia/NTPlatform/commit/49339171478ad7b94192f810376ecc3fbae45c0a))
* **core:** Say what the loader logs of a failure ([eb7769f](https://github.com/NeoTamia/NTPlatform/commit/eb7769f8f3fd7a8811866b0e640465597a8a93d8))
* Say what reloads an installed plugin, and what enable does not ([5121f5f](https://github.com/NeoTamia/NTPlatform/commit/5121f5feea463b2a6576ab2fbf4db18e7b1eb3ab))
* Tidy what the host says about a plugin's errors ([7fc4df0](https://github.com/NeoTamia/NTPlatform/commit/7fc4df08b9debe9433cd37a6dfbb6b5588222b2a))


### { Code Refactoring

* **core:** Date load failures with the Clock ([0b6ea5b](https://github.com/NeoTamia/NTPlatform/commit/0b6ea5ba328f5491f92176c89b39ca2536381c88))
* **core:** Hoist the context membership check ([90be941](https://github.com/NeoTamia/NTPlatform/commit/90be9415cb863b42c23e831657d919a896485e8a))
* **core:** Share the manager's retryable failures with the loader ([4942736](https://github.com/NeoTamia/NTPlatform/commit/4942736081d8bc174535fdbb86eae0da44a37136))


### >ê Tests

* **core:** Check that enableAll lets the retries resume after a stop ([c985dba](https://github.com/NeoTamia/NTPlatform/commit/c985dbae81951e6afef40e3e2af1f79bd9e943e4))
* **core:** Check that the backoff starts over after a disable ([a2e3fee](https://github.com/NeoTamia/NTPlatform/commit/a2e3feeb37b917d3d0c2eb406d4dc73266c8cab0))
* **core:** Cover an upgrade after which the previous version did not restart ([90960f2](https://github.com/NeoTamia/NTPlatform/commit/90960f2886e49f82715f3d4ba1f81ec134cebbb8))
* **core:** Cover the stopping flag after halt, and a diamond ([a9c1cfa](https://github.com/NeoTamia/NTPlatform/commit/a9c1cfa47b08dc7aa1c4be1caf358b3fd376a8a5))
* **core:** Cover what does not retry a plugin that failed to start ([c3a6d2a](https://github.com/NeoTamia/NTPlatform/commit/c3a6d2a1238a9dc09b8e6444f5a205ef6a22449f))
* **core:** Fix the TOML file only once the failed attempt is recorded ([73fbf19](https://github.com/NeoTamia/NTPlatform/commit/73fbf190745334424d863e1ffcab27fc55059816))
* **core:** Give the release wait test room on a busy machine ([84b1251](https://github.com/NeoTamia/NTPlatform/commit/84b1251f0cd4605d5c0595be4605965ea78cb34c))
* **core:** Hoist the plugin of the loader upgrade test ([959df3e](https://github.com/NeoTamia/NTPlatform/commit/959df3e81cceaf675355e9d96bd148cfc5ade3c3))
* **core:** Pin down the failure identity the loader relies on ([692581b](https://github.com/NeoTamia/NTPlatform/commit/692581ba60d73a6640f62fa9ce3f365b55a36d8b))
* **core:** Race the periodic retry against an admin disable ([13c4227](https://github.com/NeoTamia/NTPlatform/commit/13c4227571e347a8833533efa02ba51889a4f8fe))
* **core:** Wait for the failed start before the next edit in [#13](https://github.com/NeoTamia/NTPlatform/issues/13) ([69b49ff](https://github.com/NeoTamia/NTPlatform/commit/69b49ffbe1f6ab8b91cf49af482858feac186102))
* **core:** Wait for the loader before counting the upgrade log ([febae65](https://github.com/NeoTamia/NTPlatform/commit/febae655af3effd82eb0df3b9c06a2278ba528c7))
* **core:** Wait for the loader before counting the upgrade log ([efe45d9](https://github.com/NeoTamia/NTPlatform/commit/efe45d91b2105db4fca21dff7e2bff7d0f3e6e22))
* Sort without mutating in the subject contest tests ([c43b15e](https://github.com/NeoTamia/NTPlatform/commit/c43b15e5a11b69e1ff96a83863cfb99c2bcd5cf6))


### =' Build System

* Add Effect 4 to the catalog and the new packages to Docker and Release Please ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))


### =w Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-sdk bumped to 0.1.0
</details>

<details><summary>dashboard: 0.1.0</summary>

## 0.1.0 (2026-12-29)


### ( Features

* Add the dashboard layer and make apps/web a thin host ([a763ce9](https://github.com/NeoTamia/NTPlatform/commit/a763ce9b73c2466bd42f4254208d0f9d61f50035))
* Add the dashboard layer and make apps/web a thin host ([c95364e](https://github.com/NeoTamia/NTPlatform/commit/c95364edbd225b9c187c61b55a05e0b7d7945ef1))
* **api-client:** Call the admin API with a typed Eden client ([6ea8612](https://github.com/NeoTamia/NTPlatform/commit/6ea86122d7c6e26189c30907ae971bcb8dee4ec3))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **core:** Retry the plugins whose failure may pass, periodically ([42ed7b5](https://github.com/NeoTamia/NTPlatform/commit/42ed7b5cbb7ef2cc8c371b2693fb5f099dee9ca1))
* **dashboard:** List the packages the host could not load ([6f965c3](https://github.com/NeoTamia/NTPlatform/commit/6f965c3210b9a90d0cc3240da23ad6b525d7939c))
* **dashboard:** Send the session cookie when a layer signs in ([68073a8](https://github.com/NeoTamia/NTPlatform/commit/68073a870aa79974d4cdbcccda77796d2cbf124a))
* **dashboard:** Show the API versions a plugin mounted ([831e1a1](https://github.com/NeoTamia/NTPlatform/commit/831e1a16b858072bb9757da058b7d755cc9f7077))
* **dashboard:** Show the failures the host retries as a retry ([298d82c](https://github.com/NeoTamia/NTPlatform/commit/298d82cfc9ca8929d32bfbdc3e1416adf4f9898b))
* **dashboard:** Typed Eden admin client and API versions on the Plugins page ([c0635ef](https://github.com/NeoTamia/NTPlatform/commit/c0635ef6c76408e2cdc1487498406d4ab1cb4ffb))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* Load the host's plugins with the loader, and retry transient failures ([efb5b50](https://github.com/NeoTamia/NTPlatform/commit/efb5b5027c30bb1752aa607c79d7a6ab6dc33ef0))
* Say whether a failed package still has an installed plugin ([e66b737](https://github.com/NeoTamia/NTPlatform/commit/e66b737bf3e27a4174741ccec7816eecaf318642))


### = Bug Fixes

* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* **dashboard:** Address the review of the dashboard layer ([a88e375](https://github.com/NeoTamia/NTPlatform/commit/a88e375a7ad65c41354a9830f8407b57cf6d6623))
* **dashboard:** Close the gaps found by the second review ([42ddd7a](https://github.com/NeoTamia/NTPlatform/commit/42ddd7ad0ea3d195ea6b832b8c3075ab2c59e80b))
* **dashboard:** Close the gaps found by the third review ([a5a9155](https://github.com/NeoTamia/NTPlatform/commit/a5a9155761f55424a5814b4631193a6a6339cc58))
* **dashboard:** Keep Eden's response types in the plugins client ([f761823](https://github.com/NeoTamia/NTPlatform/commit/f76182398d97d07b716ca06ba8558e3b8a7a9f78))
* **dashboard:** Key each package row uniquely ([ea9f720](https://github.com/NeoTamia/NTPlatform/commit/ea9f720e43d6f5271578ec1abd7d092c05c3dddf))
* **dashboard:** Name the packages section once ([b8ea095](https://github.com/NeoTamia/NTPlatform/commit/b8ea0952e3e5ee973ef70d2f8122dafad67388cb))
* **dashboard:** Resolve a relative API base URL against the page ([8ca5efc](https://github.com/NeoTamia/NTPlatform/commit/8ca5efc5996ec82639a6a467ace10bd37f23bd59))
* **dashboard:** Resolve only a path against the page's origin ([8549f78](https://github.com/NeoTamia/NTPlatform/commit/8549f78d4eeac0d9cace565f31b6d1a70305be75))
* **dashboard:** Say the list is what the host saw last ([a56ef2d](https://github.com/NeoTamia/NTPlatform/commit/a56ef2dde60f9affb7a51327035442abd44f4e68))
* **dashboard:** Share Nuxt UI and Tailwind CSS with the host ([1b5ee96](https://github.com/NeoTamia/NTPlatform/commit/1b5ee962aefcf558cd68adb93f65a704d5d4d890))
* **dashboard:** Share Nuxt UI and Tailwind CSS with the host ([b359ddc](https://github.com/NeoTamia/NTPlatform/commit/b359ddc6d5f2e711123d486da4aa64699da53b35))
* **dashboard:** Show a failure by its reason and error type ([2605cf7](https://github.com/NeoTamia/NTPlatform/commit/2605cf7510d1d54efbdca329ec7176e73874b3bf))
* **dashboard:** Show the host's failure message again ([4590e58](https://github.com/NeoTamia/NTPlatform/commit/4590e58453317cb70a5e1405eca357bebcb0f371))
* **dashboard:** Tell a deprecation announced for later ([da069bc](https://github.com/NeoTamia/NTPlatform/commit/da069bc6ea01c9c289d2ac0c1e387bcd326adba4))
* **dashboard:** Tell a failed upgrade from a package that never loaded ([28da996](https://github.com/NeoTamia/NTPlatform/commit/28da9965b94ca650550a1e482d7a08c12ef77966))
* **http:** Address the second review of the HTTP layer ([561710d](https://github.com/NeoTamia/NTPlatform/commit/561710d8bc707c1faef53ca71014ea9ee0ebfa8c))
* **http:** Address the third review of the HTTP layer ([3b548bc](https://github.com/NeoTamia/NTPlatform/commit/3b548bca3346bbbdca54d51003d3cb0a3cbfae64))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* Mark a failure whose message is the host's own ([f1c5014](https://github.com/NeoTamia/NTPlatform/commit/f1c5014496fb55591b02ed798a93faa7de0c86ff))
* **release:** Share runtime dependencies with npm consumers ([43c8d67](https://github.com/NeoTamia/NTPlatform/commit/43c8d67bbc208a3a9f83cc4ccd100fec2a216904))


### =Ú Documentation

* **dashboard:** Describe the Eden client and the version badges ([33812f0](https://github.com/NeoTamia/NTPlatform/commit/33812f0b9e934c125e06717f0dd4b3f7880130fe))
* **dashboard:** Say that the retry label assumes retryFailedPlugins ([2349a44](https://github.com/NeoTamia/NTPlatform/commit/2349a442f716e5f732a7b15b88d198a506d35a71))


### >ê Tests

* **dashboard:** Cover the stricter plugin manifest in layer discovery ([4858fff](https://github.com/NeoTamia/NTPlatform/commit/4858fff262fd76b0c98515f1407bfc8d2a812292))
* **web:** Run the e2e tests against the production build ([b33d7af](https://github.com/NeoTamia/NTPlatform/commit/b33d7af1f29013dad15d34ac13ca90d00e724d91))


### =w Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))
* Run nuxt typecheck after its build in the same package ([72e80b9](https://github.com/NeoTamia/NTPlatform/commit/72e80b95be17770993958e8b45289431cb7c651d))
* Run nuxt typecheck after its build in the same package ([b90cf45](https://github.com/NeoTamia/NTPlatform/commit/b90cf4580613afe027ea8f46746f97c4ec78107c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-api-client bumped to 0.1.0
    * @neotamia/ntplatform-contracts bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
</details>

<details><summary>database: 0.1.0</summary>

## 0.1.0 (2026-12-29)


###   BREAKING CHANGES

* **http:** RequestAbilitiesShape.forRequest resolves with `{ ability, principal }` instead of the ability alone. RequestAbilities.bearerToken is unchanged for its callers.

### ( Features

* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **core:** Name the SQLSTATE of a failed migration ([5564224](https://github.com/NeoTamia/NTPlatform/commit/5564224542019decc9c4a2ac4da1ecc6b781fc84))
* **database:** Add the Drizzle adapters of the plugin database ([c56b6b8](https://github.com/NeoTamia/NTPlatform/commit/c56b6b8e9ce9f8d07ae06bbc20784d7bb405bf12))
* Give each plugin its own database schema and migrations ([4d935be](https://github.com/NeoTamia/NTPlatform/commit/4d935be6ca3b3696d91df4b55f66e1e35aba8ff6))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* **http:** Add the HTTP layer and turn the API into a playground host ([5d0cb58](https://github.com/NeoTamia/NTPlatform/commit/5d0cb582cb41599125891f9b7d066423f3bc975a))
* **http:** Identify the caller through the RequestAbilities port ([8907e1d](https://github.com/NeoTamia/NTPlatform/commit/8907e1de104902ce5c4b5a6e1def0c15705cd81a))
* Load the host's plugins with the loader, and retry transient failures ([efb5b50](https://github.com/NeoTamia/NTPlatform/commit/efb5b5027c30bb1752aa607c79d7a6ab6dc33ef0))


### = Bug Fixes

* Address audit follow-ups ([b9cc841](https://github.com/NeoTamia/NTPlatform/commit/b9cc841fa01ca4c4703a9c36bc8459248044398a))
* Address audit follow-ups ([912c4b4](https://github.com/NeoTamia/NTPlatform/commit/912c4b463ca58040cc1c942202b6ed1eaee9efe0))
* Address the review of the plugin database ([c6b8cff](https://github.com/NeoTamia/NTPlatform/commit/c6b8cffbd42ae2145a1ffa71f07d151362ca86a2))
* Bound the host shutdown and cancel the migrations it meets ([17131f2](https://github.com/NeoTamia/NTPlatform/commit/17131f26da18cabe0c35b1e59436fbaee4be931c))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* Close review findings on cleanup and claim races ([83f5697](https://github.com/NeoTamia/NTPlatform/commit/83f56978db9f772ff9c3dd807ffb76f6ddb4b3be))
* **core:** Log and report only the type of a plugin's error ([fa94bb8](https://github.com/NeoTamia/NTPlatform/commit/fa94bb8b6675241c4b920b7ae395e359b3d0d6e1))
* **database:** Cancel a migration run through its signal ([31dc1ba](https://github.com/NeoTamia/NTPlatform/commit/31dc1baa8ff2f403156e6645783391fea221667f))
* **database:** End a cancelled session that cannot be terminated ([743fd30](https://github.com/NeoTamia/NTPlatform/commit/743fd3060c8cf6668f0ed106cafa0e97b8890224))
* **database:** Fail as locked when a migration waits too long for a table ([980d6d2](https://github.com/NeoTamia/NTPlatform/commit/980d6d253141417e540edd368b39fbd346ca14a8))
* **database:** Terminate only the session the run opened ([b12d38f](https://github.com/NeoTamia/NTPlatform/commit/b12d38f1c4b0f460b6512c78ea71892cb775c75e))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* Mark a failure whose message is the host's own ([f1c5014](https://github.com/NeoTamia/NTPlatform/commit/f1c5014496fb55591b02ed798a93faa7de0c86ff))
* **release:** Share runtime dependencies with npm consumers ([43c8d67](https://github.com/NeoTamia/NTPlatform/commit/43c8d67bbc208a3a9f83cc4ccd100fec2a216904))


### =Ú Documentation

* Tidy what the host says about a plugin's errors ([7fc4df0](https://github.com/NeoTamia/NTPlatform/commit/7fc4df08b9debe9433cd37a6dfbb6b5588222b2a))


### =w Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-contracts bumped to 0.1.0
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
</details>

<details><summary>http: 0.1.0</summary>

## 0.1.0 (2026-12-29)


###   BREAKING CHANGES

* **http:** RequestAbilitiesShape.forRequest resolves with `{ ability, principal }` instead of the ability alone. RequestAbilities.bearerToken is unchanged for its callers.

### ( Features

* Add the Jobs port with PostgreSQL and BullMQ backends ([acedb1d](https://github.com/NeoTamia/NTPlatform/commit/acedb1d05c3552d1bce11dc4620216c01319d5fb))
* **api:** Choose the jobs backend with JOBS_BACKEND ([38e1580](https://github.com/NeoTamia/NTPlatform/commit/38e15807824fc0451436d3440323a2af677a3460))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* **http:** Add the HTTP layer and turn the API into a playground host ([5d0cb58](https://github.com/NeoTamia/NTPlatform/commit/5d0cb582cb41599125891f9b7d066423f3bc975a))
* **http:** Identify the caller through the RequestAbilities port ([8907e1d](https://github.com/NeoTamia/NTPlatform/commit/8907e1de104902ce5c4b5a6e1def0c15705cd81a))
* **http:** Map the migrating state and the migration failures ([26297cd](https://github.com/NeoTamia/NTPlatform/commit/26297cdb21b463b0b5cc6928207f5261766fae9b))
* **http:** Never let the admin API be cached ([2a63cae](https://github.com/NeoTamia/NTPlatform/commit/2a63cae15a660bec9f2dd369e55e19d4b023019b))
* **http:** Reload a plugin's code through the admin API ([bec2f14](https://github.com/NeoTamia/NTPlatform/commit/bec2f14c812cdca99c70c03ce0ad974426390a43))
* **http:** Serve the plugin load failures to admins ([f1bee9b](https://github.com/NeoTamia/NTPlatform/commit/f1bee9bd92f1a43dd95f906914826b7893c3e287))
* Say whether a failed package still has an installed plugin ([e66b737](https://github.com/NeoTamia/NTPlatform/commit/e66b737bf3e27a4174741ccec7816eecaf318642))


### = Bug Fixes

* **api:** Keep the admin token next to Better Auth sessions ([02ebd67](https://github.com/NeoTamia/NTPlatform/commit/02ebd6726914b526c2240b0810d3e9a6a7aa8372))
* **auth-better-auth:** Rate limit per client address ([528a3f7](https://github.com/NeoTamia/NTPlatform/commit/528a3f7735ef223d6605eb2974cd6e01c4338c60))
* **core:** Log and report only the type of a plugin's error ([fa94bb8](https://github.com/NeoTamia/NTPlatform/commit/fa94bb8b6675241c4b920b7ae395e359b3d0d6e1))
* **core:** Stop reloading a plugin that rewrites its package.json ([6b5ad39](https://github.com/NeoTamia/NTPlatform/commit/6b5ad39f1aadcbd4857c7583558410965ad6de35))
* **http:** Address the review of the HTTP layer ([da07eb3](https://github.com/NeoTamia/NTPlatform/commit/da07eb342c0250db9213c4a4589e18b531f3f277))
* **http:** Address the second review of the HTTP layer ([561710d](https://github.com/NeoTamia/NTPlatform/commit/561710d8bc707c1faef53ca71014ea9ee0ebfa8c))
* **http:** Address the third review of the HTTP layer ([3b548bc](https://github.com/NeoTamia/NTPlatform/commit/3b548bca3346bbbdca54d51003d3cb0a3cbfae64))
* **http:** Cut a failed plugin stream without a runtime report ([043c2c8](https://github.com/NeoTamia/NTPlatform/commit/043c2c88c3ded3cc98aeb7b3794bb3f4533e6b9c))
* **http:** Describe a failed upgrade without the plugin's error ([93e223f](https://github.com/NeoTamia/NTPlatform/commit/93e223f86e967993b0668de346b64c72cb42cd78))
* **http:** End a failed stream even when the logger throws ([cbe2ea2](https://github.com/NeoTamia/NTPlatform/commit/cbe2ea2b44449ac05c2d722051a03c46b772ea9e))
* **http:** Fail an invalid deprecation with InvalidDeprecation ([ab99dfb](https://github.com/NeoTamia/NTPlatform/commit/ab99dfbaeed24efe6a0656beb5198dd906c60df8))
* **http:** Give no reason for an upgrade the manager did not explain ([e4d8586](https://github.com/NeoTamia/NTPlatform/commit/e4d85862c56eb1713f738cac78cc8bef65f431f2))
* **http:** Log only the type of what a plugin's handler throws ([574833b](https://github.com/NeoTamia/NTPlatform/commit/574833be75b9d4b77c8957da6882497e25595cf0))
* **http:** Name an import's cause only from known classes ([9221316](https://github.com/NeoTamia/NTPlatform/commit/9221316aa06fb509460a292129f02fdd6ff34ba9))
* **http:** Never hand a plugin's stream error to the runtime ([02c388a](https://github.com/NeoTamia/NTPlatform/commit/02c388a68f395a1c836b2ec4c2a3009ab9ba313b))
* **http:** Support strict Bun consumers without DOM types ([01dc405](https://github.com/NeoTamia/NTPlatform/commit/01dc405eefa8ab99c0d9394ab9bdf8ae5c20de20))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* Mark a failure whose message is the host's own ([f1c5014](https://github.com/NeoTamia/NTPlatform/commit/f1c5014496fb55591b02ed798a93faa7de0c86ff))
* **release:** Share runtime dependencies with npm consumers ([43c8d67](https://github.com/NeoTamia/NTPlatform/commit/43c8d67bbc208a3a9f83cc4ccd100fec2a216904))


### >ê Tests

* **http:** Cover the error handler outside the runner ([1b57363](https://github.com/NeoTamia/NTPlatform/commit/1b5736328c448f8ce8bfdeb637514f25c0f8984b))


### =w Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-contracts bumped to 0.1.0
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
</details>

<details><summary>jobs-bullmq: 0.1.0</summary>

## 0.1.0 (2026-12-29)


### ( Features

* Add the Jobs port with PostgreSQL and BullMQ backends ([acedb1d](https://github.com/NeoTamia/NTPlatform/commit/acedb1d05c3552d1bce11dc4620216c01319d5fb))
* **jobs-bullmq:** Add the BullMQ jobs backend ([49f5e1c](https://github.com/NeoTamia/NTPlatform/commit/49f5e1ccdb1e40983abf1cc3c5937338d8de9c1b))


### = Bug Fixes

* Address audit follow-ups ([b9cc841](https://github.com/NeoTamia/NTPlatform/commit/b9cc841fa01ca4c4703a9c36bc8459248044398a))
* Address audit follow-ups ([912c4b4](https://github.com/NeoTamia/NTPlatform/commit/912c4b463ca58040cc1c942202b6ed1eaee9efe0))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* **jobs-bullmq:** Count every rate limit on its key ([ba2da45](https://github.com/NeoTamia/NTPlatform/commit/ba2da459746c3048dba12379cce90d22b05bb85a))
* **jobs-bullmq:** Drop lost locks and bound the shutdown ([2dc774d](https://github.com/NeoTamia/NTPlatform/commit/2dc774debcbebf38eb51b275328a8ae9c698c7f2))
* **jobs-bullmq:** Let BullMQ keep a re-added flow ([c87c214](https://github.com/NeoTamia/NTPlatform/commit/c87c21420f591e6b762da53d7de1c5e3878c5191))
* **jobs:** Interrupt a holder cut from its backend before its lease ends ([782b5f1](https://github.com/NeoTamia/NTPlatform/commit/782b5f103a5c9a14de10ee24ac072dca5e783391))
* **jobs:** Log a silently lost lease, not a failed attempt ([2fc80ef](https://github.com/NeoTamia/NTPlatform/commit/2fc80ef77659cbbbbf1ffa2af4e46cb92d643332))
* **jobs:** Refuse a shared rate limit with two settings ([4dcc6e8](https://github.com/NeoTamia/NTPlatform/commit/4dcc6e883c92678b6a60f2ac431582f83f8cd15c))


### =Ú Documentation

* Document the jobs port and its backends ([5359ff3](https://github.com/NeoTamia/NTPlatform/commit/5359ff39d6fb0b70a98a6633e5ad03a91da50ea6))
* **jobs:** Say when BullMQ cancels a failed flow's siblings ([ac82ec9](https://github.com/NeoTamia/NTPlatform/commit/ac82ec9f1662b521d7d6aed370d7c53aaea7ec74))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
</details>

<details><summary>jobs-postgres: 0.1.0</summary>

## 0.1.0 (2026-12-29)


### ( Features

* Add the Jobs port with PostgreSQL and BullMQ backends ([acedb1d](https://github.com/NeoTamia/NTPlatform/commit/acedb1d05c3552d1bce11dc4620216c01319d5fb))
* **jobs-postgres:** Add the PostgreSQL jobs backend ([6153b6b](https://github.com/NeoTamia/NTPlatform/commit/6153b6b7149b3de46aef94a0a3e9fd2f5860612e))


### = Bug Fixes

* Address audit follow-ups ([b9cc841](https://github.com/NeoTamia/NTPlatform/commit/b9cc841fa01ca4c4703a9c36bc8459248044398a))
* Address audit follow-ups ([912c4b4](https://github.com/NeoTamia/NTPlatform/commit/912c4b463ca58040cc1c942202b6ed1eaee9efe0))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* Close review findings on cleanup and claim races ([83f5697](https://github.com/NeoTamia/NTPlatform/commit/83f56978db9f772ff9c3dd807ffb76f6ddb4b3be))
* **jobs-postgres:** Date a rate limit window when its jobs start ([4a2b7c1](https://github.com/NeoTamia/NTPlatform/commit/4a2b7c1a6489e1c966e0702721cb0b0a23b71881))
* **jobs-postgres:** Drop lost leases and harden flows and retention ([b5570fe](https://github.com/NeoTamia/NTPlatform/commit/b5570fe838751db279b6077848c5c925ea5d53a9))
* **jobs-postgres:** Keep unfinished flows out of retention ([6cc58c4](https://github.com/NeoTamia/NTPlatform/commit/6cc58c4786fa05c8249e6fbe47080330e174c81d))
* **jobs-postgres:** Keep unfinished flows out of retention ([b5b3834](https://github.com/NeoTamia/NTPlatform/commit/b5b38343e7aa7a962c1946218513c985f78a8ab5))
* **jobs-postgres:** Record the migrations next to the host's ([1326e88](https://github.com/NeoTamia/NTPlatform/commit/1326e886f5d988841066946cee7b53e85c62eda9))
* **jobs:** Interrupt a holder cut from its backend before its lease ends ([782b5f1](https://github.com/NeoTamia/NTPlatform/commit/782b5f103a5c9a14de10ee24ac072dca5e783391))
* **jobs:** Log a silently lost lease, not a failed attempt ([2fc80ef](https://github.com/NeoTamia/NTPlatform/commit/2fc80ef77659cbbbbf1ffa2af4e46cb92d643332))
* **jobs:** Refuse a shared rate limit with two settings ([4dcc6e8](https://github.com/NeoTamia/NTPlatform/commit/4dcc6e883c92678b6a60f2ac431582f83f8cd15c))


### =Ú Documentation

* Document the image's backends and the jobs limits ([815f34d](https://github.com/NeoTamia/NTPlatform/commit/815f34d785211ae742cb689351462d13f807a4fd))
* Document the jobs port and its backends ([5359ff3](https://github.com/NeoTamia/NTPlatform/commit/5359ff39d6fb0b70a98a6633e5ad03a91da50ea6))
* **jobs:** Say when BullMQ cancels a failed flow's siblings ([ac82ec9](https://github.com/NeoTamia/NTPlatform/commit/ac82ec9f1662b521d7d6aed370d7c53aaea7ec74))


### >ê Tests

* Clean up audit follow-up fixtures ([e904a1b](https://github.com/NeoTamia/NTPlatform/commit/e904a1bf3dc979b340b15c8997618fb5341c53b1))
* **jobs-postgres:** Cover completed roots and fresh descendants ([d6105a6](https://github.com/NeoTamia/NTPlatform/commit/d6105a646c6e45048aeb5adfb705b50099548176))
* **jobs-postgres:** Prove one host purges at a time ([c8e49b7](https://github.com/NeoTamia/NTPlatform/commit/c8e49b71959b28fb85497016875dbb87a7d9e719))
* **test-utils:** Cover crashes, several hosts and lost leases ([16bfa2f](https://github.com/NeoTamia/NTPlatform/commit/16bfa2f9ef3c8776010ff82f02bf6cb080f8f122))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-database bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
</details>

<details><summary>sdk: 0.1.0</summary>

## 0.1.0 (2026-12-29)


###   BREAKING CHANGES

* **core:** ReplaceFailed reports a reason and whether the previous version restarted
* **core:** PluginStatus.error is replaced by failure { reason, message }, and the new waiting state reports waitingFor.

### ( Features

* Add the Jobs port with PostgreSQL and BullMQ backends ([acedb1d](https://github.com/NeoTamia/NTPlatform/commit/acedb1d05c3552d1bce11dc4620216c01319d5fb))
* Add the plugin runtime ([63af5bc](https://github.com/NeoTamia/NTPlatform/commit/63af5bcfda31e7506c6bbae5374b30139c9b931c))
* Add the plugin runtime ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **cache:** Add the Cache port with memory and Redis backends ([bd2cf9a](https://github.com/NeoTamia/NTPlatform/commit/bd2cf9a43964c90b1e946253e57b6fb263bafc66))
* **core:** Add the plugin manager ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **core:** ReplaceFailed reports a reason and whether the previous version restarted ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* Give each plugin its own database schema and migrations ([4d935be](https://github.com/NeoTamia/NTPlatform/commit/4d935be6ca3b3696d91df4b55f66e1e35aba8ff6))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* **sdk:** Add definePlugin with services between plugins ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **sdk:** Add the Cache port for plugins ([228a8f5](https://github.com/NeoTamia/NTPlatform/commit/228a8f5b08ea4f4ddddb265eb5a562e27eca9069))
* **sdk:** Add the jobs port ([dea2962](https://github.com/NeoTamia/NTPlatform/commit/dea29623178e3583b9e89edec195456cc8ff08f9))
* **sdk:** Add the plugin manifest schema shared by the loader and the dashboard ([b4e20be](https://github.com/NeoTamia/NTPlatform/commit/b4e20bed66072c356258f409ea26f1e385024b29))
* **sdk:** Bound the size of a cached value ([a63c18e](https://github.com/NeoTamia/NTPlatform/commit/a63c18ee4f7546c1a4bf567521ab94ccd6030a76))
* **sdk:** Cap backoffs and share rate limits by key ([c52ce3c](https://github.com/NeoTamia/NTPlatform/commit/c52ce3cf681eb18c7c14771660331842150c30a3))
* **sdk:** Describe the caller's principal and plugin roles ([e4faa88](https://github.com/NeoTamia/NTPlatform/commit/e4faa887a264bee55c2c8d2aa8bb043f17770a27))
* **sdk:** Let plugins declare migrations and reach their database ([a0cbdb9](https://github.com/NeoTamia/NTPlatform/commit/a0cbdb934b1e8868abac0654d56a726c7af9257e))


### = Bug Fixes

* Address audit follow-ups ([b9cc841](https://github.com/NeoTamia/NTPlatform/commit/b9cc841fa01ca4c4703a9c36bc8459248044398a))
* Address audit follow-ups ([912c4b4](https://github.com/NeoTamia/NTPlatform/commit/912c4b463ca58040cc1c942202b6ed1eaee9efe0))
* Address the review of the plugin database ([c6b8cff](https://github.com/NeoTamia/NTPlatform/commit/c6b8cffbd42ae2145a1ffa71f07d151362ca86a2))
* **auth-better-auth:** Apply a plugin's denials after its grants ([cd0c9a4](https://github.com/NeoTamia/NTPlatform/commit/cd0c9a465b228e2fd1bec83df5d8ef65c17c9235))
* **auth-better-auth:** Close the Better Auth routes nobody needs ([39797c0](https://github.com/NeoTamia/NTPlatform/commit/39797c0940b1054f44e3d362a9e88367b588754d))
* **auth-better-auth:** Grant a plugin's roles on its own subjects only ([afd6074](https://github.com/NeoTamia/NTPlatform/commit/afd6074664126a966472370e1401b87922b8b48a))
* **cache:** Bound TTLs before anything is written ([1d251cf](https://github.com/NeoTamia/NTPlatform/commit/1d251cf51662b9ad82e7376eb7f2927ac6c40196))
* **cache:** Keep a value another version wrote since it was read ([fc925db](https://github.com/NeoTamia/NTPlatform/commit/fc925db8aeb36acac9b66adda8e51d8d60e36c12))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* **core:** A new version may not drop a service another plugin requires ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** A release that outlived its timeout is waited for once more, as documented ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** An interruption outside the waits leaves the next plugin untouched ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Apply the fourth review follow-ups ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Close is idempotent, register rejects a value that is not a definition ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Close the gaps found by the third review ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Make the plugin lifecycle safe under interruption and failure ([fad0431](https://github.com/NeoTamia/NTPlatform/commit/fad04319a9a75a52c567bfb31e3a53b92be7aae8))
* **core:** Never leak a plugin scope ([fad0431](https://github.com/NeoTamia/NTPlatform/commit/fad04319a9a75a52c567bfb31e3a53b92be7aae8))
* **core:** Never restart the previous version while the new one is still stopping ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Plugins and their finalizers run with the host runtime, never the caller's ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Plugins inherit only runtime References, never the host's services ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Reject an id that is not a string, keep suspendedBy across a replace ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Replace is no longer interruptible, and rolls back a version that would wait ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Replace resumes the plugins waiting for a replaced provider ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Show a tag that reads as data as Error ([c75a3b9](https://github.com/NeoTamia/NTPlatform/commit/c75a3b98d673c520937b80c460999e0855e6bab5))
* **core:** Track background cleanups beyond unregister, and wait for each one once ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Write an error among a log's fields as its type ([4d3a2db](https://github.com/NeoTamia/NTPlatform/commit/4d3a2db6e6bb2573327db51d6d93ff5598effb00))
* **http:** Address the review of the HTTP layer ([da07eb3](https://github.com/NeoTamia/NTPlatform/commit/da07eb342c0250db9213c4a4589e18b531f3f277))
* **http:** Address the second review of the HTTP layer ([561710d](https://github.com/NeoTamia/NTPlatform/commit/561710d8bc707c1faef53ca71014ea9ee0ebfa8c))
* **http:** Address the third review of the HTTP layer ([3b548bc](https://github.com/NeoTamia/NTPlatform/commit/3b548bca3346bbbdca54d51003d3cb0a3cbfae64))
* **http:** Fail an invalid deprecation with InvalidDeprecation ([ab99dfb](https://github.com/NeoTamia/NTPlatform/commit/ab99dfbaeed24efe6a0656beb5198dd906c60df8))
* **http:** Support strict Bun consumers without DOM types ([01dc405](https://github.com/NeoTamia/NTPlatform/commit/01dc405eefa8ab99c0d9394ab9bdf8ae5c20de20))
* **jobs:** Refuse a shared rate limit with two settings ([4dcc6e8](https://github.com/NeoTamia/NTPlatform/commit/4dcc6e883c92678b6a60f2ac431582f83f8cd15c))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* **sdk:** Keep the id pattern in the JSON Schema, refuse encoded or control characters in paths ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **sdk:** Manifest paths must stay inside the package, unknown keys and long ids are refused ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **sdk:** Refuse cache tags that are not an array and ill-formed strings ([a94b079](https://github.com/NeoTamia/NTPlatform/commit/a94b0794e6bd236af7ebd37ec9d5a663db9d3534))


### =Ú Documentation

* **jobs:** Say when BullMQ cancels a failed flow's siblings ([ac82ec9](https://github.com/NeoTamia/NTPlatform/commit/ac82ec9f1662b521d7d6aed370d7c53aaea7ec74))
* Say how a plugin explains a failure ([c41399c](https://github.com/NeoTamia/NTPlatform/commit/c41399c0d168006798daf36fd0b353e80e93ea02))
* **sdk:** Change the key when a cached value's schema changes ([f4a63cd](https://github.com/NeoTamia/NTPlatform/commit/f4a63cd050a4105e887de2ebec2465f70d67e54d))
* **sdk:** Report a job waiting for its backoff as delayed ([31fb706](https://github.com/NeoTamia/NTPlatform/commit/31fb706fab17926e8caff6cfc6d4ad75b730ae5f))
* **sdk:** Say what the cache's isolation protects from ([573e6bb](https://github.com/NeoTamia/NTPlatform/commit/573e6bb73bce103017201df1409affc47ad6a39a))


### >ê Tests

* **sdk:** Cover defineJob, flow keys and the services work requires ([ac53522](https://github.com/NeoTamia/NTPlatform/commit/ac53522af99ff15eee1a29517bf688191bfe41f8))


### =' Build System

* Add Effect 4 to the catalog and the new packages to Docker and Release Please ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))


### =w Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))
</details>

<details><summary>web: 0.1.0</summary>

## 0.1.0 (2026-12-29)


### ( Features

* Add the dashboard layer and make apps/web a thin host ([a763ce9](https://github.com/NeoTamia/NTPlatform/commit/a763ce9b73c2466bd42f4254208d0f9d61f50035))
* Add the dashboard layer and make apps/web a thin host ([c95364e](https://github.com/NeoTamia/NTPlatform/commit/c95364edbd225b9c187c61b55a05e0b7d7945ef1))
* **api-client:** Call the admin API with a typed Eden client ([6ea8612](https://github.com/NeoTamia/NTPlatform/commit/6ea86122d7c6e26189c30907ae971bcb8dee4ec3))
* **api:** Choose the authentication backend with AUTH_BACKEND ([eaddaa1](https://github.com/NeoTamia/NTPlatform/commit/eaddaa1ca88c399e066870f3bbfc1d7d5b911175))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **core:** Retry the plugins whose failure may pass, periodically ([42ed7b5](https://github.com/NeoTamia/NTPlatform/commit/42ed7b5cbb7ef2cc8c371b2693fb5f099dee9ca1))
* **dashboard:** List the packages the host could not load ([6f965c3](https://github.com/NeoTamia/NTPlatform/commit/6f965c3210b9a90d0cc3240da23ad6b525d7939c))
* **dashboard:** Show the API versions a plugin mounted ([831e1a1](https://github.com/NeoTamia/NTPlatform/commit/831e1a16b858072bb9757da058b7d755cc9f7077))
* **dashboard:** Typed Eden admin client and API versions on the Plugins page ([c0635ef](https://github.com/NeoTamia/NTPlatform/commit/c0635ef6c76408e2cdc1487498406d4ab1cb4ffb))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* Load the host's plugins with the loader, and retry transient failures ([efb5b50](https://github.com/NeoTamia/NTPlatform/commit/efb5b5027c30bb1752aa607c79d7a6ab6dc33ef0))
* Say whether a failed package still has an installed plugin ([e66b737](https://github.com/NeoTamia/NTPlatform/commit/e66b737bf3e27a4174741ccec7816eecaf318642))


### = Bug Fixes

* **dashboard:** Address the review of the dashboard layer ([a88e375](https://github.com/NeoTamia/NTPlatform/commit/a88e375a7ad65c41354a9830f8407b57cf6d6623))
* **dashboard:** Close the gaps found by the second review ([42ddd7a](https://github.com/NeoTamia/NTPlatform/commit/42ddd7ad0ea3d195ea6b832b8c3075ab2c59e80b))
* **dashboard:** Close the gaps found by the third review ([a5a9155](https://github.com/NeoTamia/NTPlatform/commit/a5a9155761f55424a5814b4631193a6a6339cc58))
* **dashboard:** Key each package row uniquely ([ea9f720](https://github.com/NeoTamia/NTPlatform/commit/ea9f720e43d6f5271578ec1abd7d092c05c3dddf))
* **dashboard:** Name the packages section once ([b8ea095](https://github.com/NeoTamia/NTPlatform/commit/b8ea0952e3e5ee973ef70d2f8122dafad67388cb))
* **dashboard:** Resolve a relative API base URL against the page ([8ca5efc](https://github.com/NeoTamia/NTPlatform/commit/8ca5efc5996ec82639a6a467ace10bd37f23bd59))
* **dashboard:** Say the list is what the host saw last ([a56ef2d](https://github.com/NeoTamia/NTPlatform/commit/a56ef2dde60f9affb7a51327035442abd44f4e68))
* **dashboard:** Share Nuxt UI and Tailwind CSS with the host ([1b5ee96](https://github.com/NeoTamia/NTPlatform/commit/1b5ee962aefcf558cd68adb93f65a704d5d4d890))
* **dashboard:** Share Nuxt UI and Tailwind CSS with the host ([b359ddc](https://github.com/NeoTamia/NTPlatform/commit/b359ddc6d5f2e711123d486da4aa64699da53b35))
* **dashboard:** Show a failure by its reason and error type ([2605cf7](https://github.com/NeoTamia/NTPlatform/commit/2605cf7510d1d54efbdca329ec7176e73874b3bf))
* **dashboard:** Show the host's failure message again ([4590e58](https://github.com/NeoTamia/NTPlatform/commit/4590e58453317cb70a5e1405eca357bebcb0f371))
* **dashboard:** Tell a deprecation announced for later ([da069bc](https://github.com/NeoTamia/NTPlatform/commit/da069bc6ea01c9c289d2ac0c1e387bcd326adba4))
* **dashboard:** Tell a failed upgrade from a package that never loaded ([28da996](https://github.com/NeoTamia/NTPlatform/commit/28da9965b94ca650550a1e482d7a08c12ef77966))
* **http:** Address the third review of the HTTP layer ([3b548bc](https://github.com/NeoTamia/NTPlatform/commit/3b548bca3346bbbdca54d51003d3cb0a3cbfae64))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* Mark a failure whose message is the host's own ([f1c5014](https://github.com/NeoTamia/NTPlatform/commit/f1c5014496fb55591b02ed798a93faa7de0c86ff))
* **release:** Share runtime dependencies with npm consumers ([43c8d67](https://github.com/NeoTamia/NTPlatform/commit/43c8d67bbc208a3a9f83cc4ccd100fec2a216904))


### >ê Tests

* **web:** Run the e2e tests against the production build ([b33d7af](https://github.com/NeoTamia/NTPlatform/commit/b33d7af1f29013dad15d34ac13ca90d00e724d91))


### =w Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* Run nuxt typecheck after its build in the same package ([72e80b9](https://github.com/NeoTamia/NTPlatform/commit/72e80b95be17770993958e8b45289431cb7c651d))
* Run nuxt typecheck after its build in the same package ([b90cf45](https://github.com/NeoTamia/NTPlatform/commit/b90cf4580613afe027ea8f46746f97c4ec78107c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-auth-better-auth bumped to 0.1.0
    * @neotamia/ntplatform-dashboard bumped to 0.1.0
</details>

---
This PR was generated with [Release Please](https://github.com/googleapis/release-please). See [documentation](https://github.com/googleapis/release-please#release-please).