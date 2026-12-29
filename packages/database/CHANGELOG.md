# Changelog

## 0.1.0 (2026-12-29)


### ⚠ BREAKING CHANGES

* **http:** RequestAbilitiesShape.forRequest resolves with `{ ability, principal }` instead of the ability alone. RequestAbilities.bearerToken is unchanged for its callers.

### ✨ Features

* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **core:** Name the SQLSTATE of a failed migration ([5564224](https://github.com/NeoTamia/NTPlatform/commit/5564224542019decc9c4a2ac4da1ecc6b781fc84))
* **database:** Add the Drizzle adapters of the plugin database ([c56b6b8](https://github.com/NeoTamia/NTPlatform/commit/c56b6b8e9ce9f8d07ae06bbc20784d7bb405bf12))
* Give each plugin its own database schema and migrations ([4d935be](https://github.com/NeoTamia/NTPlatform/commit/4d935be6ca3b3696d91df4b55f66e1e35aba8ff6))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* **http:** Add the HTTP layer and turn the API into a playground host ([5d0cb58](https://github.com/NeoTamia/NTPlatform/commit/5d0cb582cb41599125891f9b7d066423f3bc975a))
* **http:** Identify the caller through the RequestAbilities port ([8907e1d](https://github.com/NeoTamia/NTPlatform/commit/8907e1de104902ce5c4b5a6e1def0c15705cd81a))
* Load the host's plugins with the loader, and retry transient failures ([efb5b50](https://github.com/NeoTamia/NTPlatform/commit/efb5b5027c30bb1752aa607c79d7a6ab6dc33ef0))


### 🐛 Bug Fixes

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


### 📚 Documentation

* Tidy what the host says about a plugin's errors ([7fc4df0](https://github.com/NeoTamia/NTPlatform/commit/7fc4df08b9debe9433cd37a6dfbb6b5588222b2a))


### 👷 Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-contracts bumped to 0.1.0
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
