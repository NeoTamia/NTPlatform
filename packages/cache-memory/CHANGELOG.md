# Changelog

## 0.1.0 (2026-12-29)


### ✨ Features

* **cache-memory:** Add the in-process cache backend ([adb5611](https://github.com/NeoTamia/NTPlatform/commit/adb561153ef2040656770b94a4ab585509a3fbed))
* **cache-memory:** Bound bytes and give each plugin a quota ([2951655](https://github.com/NeoTamia/NTPlatform/commit/2951655f04b660479598b850fa47ca21caa25158))
* **cache:** Add the Cache port with memory and Redis backends ([bd2cf9a](https://github.com/NeoTamia/NTPlatform/commit/bd2cf9a43964c90b1e946253e57b6fb263bafc66))


### 🐛 Bug Fixes

* **cache-memory:** Drop expired entries before evicting live ones ([37ad42e](https://github.com/NeoTamia/NTPlatform/commit/37ad42e27797573f3997d462bbfb80e62f09e81a))
* **cache-memory:** Evict from the biggest namespace first ([d1ec1af](https://github.com/NeoTamia/NTPlatform/commit/d1ec1af385e4cd1a1006c33495eaf371d5fdf500))
* **cache-memory:** Refuse an oversized entry before evicting ([b8d279e](https://github.com/NeoTamia/NTPlatform/commit/b8d279eda41e4787923cad9f6de98467211128bb))
* **cache:** Keep a value another version wrote since it was read ([fc925db](https://github.com/NeoTamia/NTPlatform/commit/fc925db8aeb36acac9b66adda8e51d8d60e36c12))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-sdk bumped to 0.1.0
