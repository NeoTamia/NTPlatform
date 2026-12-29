# Changelog

## 0.1.0 (2026-12-29)


### ⚠ BREAKING CHANGES

* **http:** RequestAbilitiesShape.forRequest resolves with `{ ability, principal }` instead of the ability alone. RequestAbilities.bearerToken is unchanged for its callers.

### ✨ Features

* **api-client:** Call the admin API with a typed Eden client ([6ea8612](https://github.com/NeoTamia/NTPlatform/commit/6ea86122d7c6e26189c30907ae971bcb8dee4ec3))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **dashboard:** Typed Eden admin client and API versions on the Plugins page ([c0635ef](https://github.com/NeoTamia/NTPlatform/commit/c0635ef6c76408e2cdc1487498406d4ab1cb4ffb))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* **http:** Identify the caller through the RequestAbilities port ([8907e1d](https://github.com/NeoTamia/NTPlatform/commit/8907e1de104902ce5c4b5a6e1def0c15705cd81a))
* **http:** Reload a plugin's code through the admin API ([bec2f14](https://github.com/NeoTamia/NTPlatform/commit/bec2f14c812cdca99c70c03ce0ad974426390a43))
* **http:** Serve the plugin load failures to admins ([f1bee9b](https://github.com/NeoTamia/NTPlatform/commit/f1bee9bd92f1a43dd95f906914826b7893c3e287))
* Say whether a failed package still has an installed plugin ([e66b737](https://github.com/NeoTamia/NTPlatform/commit/e66b737bf3e27a4174741ccec7816eecaf318642))


### 🐛 Bug Fixes

* **api-client:** Create one timeout signal per request ([ca691d7](https://github.com/NeoTamia/NTPlatform/commit/ca691d71856879e65d698566287687ef29c3a3e8))
* **api-client:** Declare elysia and the http package as peers ([e35b9f0](https://github.com/NeoTamia/NTPlatform/commit/e35b9f05764b165bcb3d786a1d31dac61ed20edd))
* **api-client:** Hand a valid JSON answer to Eden untouched ([2111210](https://github.com/NeoTamia/NTPlatform/commit/211121015d447b461ac01b138aa86d3dacb57c11))
* **api-client:** Keep the status of a JSON answer that fails to parse ([658d144](https://github.com/NeoTamia/NTPlatform/commit/658d14465185a03d1708fa5831df9f8894d3186f))
* **api-client:** Rebuild a bodiless status with a null body ([28db1fe](https://github.com/NeoTamia/NTPlatform/commit/28db1fec456e83dd78038c7d9e5df5dcca920860))
* **core:** Stop reloading a plugin that rewrites its package.json ([6b5ad39](https://github.com/NeoTamia/NTPlatform/commit/6b5ad39f1aadcbd4857c7583558410965ad6de35))
* **http:** Support strict Bun consumers without DOM types ([01dc405](https://github.com/NeoTamia/NTPlatform/commit/01dc405eefa8ab99c0d9394ab9bdf8ae5c20de20))


### 📚 Documentation

* **api-client:** Say where the peer dependencies resolve from ([c028a43](https://github.com/NeoTamia/NTPlatform/commit/c028a43f01a4afaa8e0497a7f4bc0b6694126701))


### 🧪 Tests

* **api-client:** Run the client against the real host app ([dcc4bf8](https://github.com/NeoTamia/NTPlatform/commit/dcc4bf835af808bfdaeb419f191bc2750d221a65))


### 👷 Continuous Integration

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
