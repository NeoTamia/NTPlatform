# Changelog

## 0.1.0 (2026-12-29)


### ✨ Features

* **cache-redis:** Add the Redis cache backend ([2280e69](https://github.com/NeoTamia/NTPlatform/commit/2280e691a748b348a54cf0011323de7ca0cbac3b))
* **cache-redis:** Warn when Redis may evict tag indexes ([eb47b9d](https://github.com/NeoTamia/NTPlatform/commit/eb47b9d465a4168f3d478e039c8acc0aa2aea627))
* **cache:** Add the Cache port with memory and Redis backends ([bd2cf9a](https://github.com/NeoTamia/NTPlatform/commit/bd2cf9a43964c90b1e946253e57b6fb263bafc66))


### 🐛 Bug Fixes

* **cache-redis:** Bound tag indexes with sorted sets ([34cd978](https://github.com/NeoTamia/NTPlatform/commit/34cd97884b45114776374d6d7e359bfe6d4bb4d4))
* **cache-redis:** Bound the batches of invalidateTag ([a4ece40](https://github.com/NeoTamia/NTPlatform/commit/a4ece4091626942e4217ac88ae542268a3fe5fba))
* **cache-redis:** Keep tag members that expire this millisecond ([07dd07f](https://github.com/NeoTamia/NTPlatform/commit/07dd07f1f5de8e9f928edd4d8ea7490972d5ecdd))
* **cache:** Bound TTLs before anything is written ([1d251cf](https://github.com/NeoTamia/NTPlatform/commit/1d251cf51662b9ad82e7376eb7f2927ac6c40196))
* **cache:** Keep a value another version wrote since it was read ([fc925db](https://github.com/NeoTamia/NTPlatform/commit/fc925db8aeb36acac9b66adda8e51d8d60e36c12))


### 📚 Documentation

* **cache-redis:** Document partial writes and full-database scans ([94fa577](https://github.com/NeoTamia/NTPlatform/commit/94fa57738da43d3ac815f1beacc68ee32f51526e))


### ♻️ Code Refactoring

* **api:** Check CACHE_KEY_PREFIX with the Redis backend's pattern ([987261f](https://github.com/NeoTamia/NTPlatform/commit/987261fe8867c97ebf3fb82f3069d63e6afcae65))
* **cache-redis:** Keep tag indexes under z: ([fcb2bb4](https://github.com/NeoTamia/NTPlatform/commit/fcb2bb4aa5b3846c97d01d78106017f6b7b4274d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-sdk bumped to 0.1.0
