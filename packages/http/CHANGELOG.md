# Changelog

## 0.1.0 (2026-12-29)


### ⚠ BREAKING CHANGES

* **http:** RequestAbilitiesShape.forRequest resolves with `{ ability, principal }` instead of the ability alone. RequestAbilities.bearerToken is unchanged for its callers.

### ✨ Features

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


### 🐛 Bug Fixes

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


### 🧪 Tests

* **http:** Cover the error handler outside the runner ([1b57363](https://github.com/NeoTamia/NTPlatform/commit/1b5736328c448f8ce8bfdeb637514f25c0f8984b))


### 👷 Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-contracts bumped to 0.1.0
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
