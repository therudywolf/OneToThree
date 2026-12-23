# GLib 0.18.5 - GTK3 compatibility

Local source patch for [GHSA-wrw7-89jp-8q8g](https://github.com/advisories/GHSA-wrw7-89jp-8q8g) and [RUSTSEC-2024-0429](https://rustsec.org/advisories/RUSTSEC-2024-0429.html).

- Base: the unmodified crates.io glib 0.18.5 archive, SHA-256 233daaf6e83ae6a12a52055f568f9d7cf4671dabb78ff9560ab6da230ce00ee5.
- Fix: [gtk-rs-core PR 1343](https://github.com/gtk-rs/gtk-rs-core/pull/1343), merged commit 05dff0ee696f9bcd8617cd48c4b812d046d440cb.
- Only one production source file changes, src/variant_iter.rs. Its SHA-256 after the fix is a0f5ee8acb8faa089bcdfbc9a57372609fce7654026ccef7d9a224d05a654ccc. The upstream MIT license and copyright notices are included.
- For current Rust compilers the unit test test_into_strv in src/collections/strv.rs matches the same upstream revision. The five terminator assertions remain in place. No non-test code in that file has changed.
- Cargo selects the local source for GTK3. The version remains 0.18.5. Keep checking upstream advisories and do not suppress a version-based alert.
- Remove this override and its vendored files once every dependency accepts a fixed registry release. Regenerate Cargo.lock and run locked builds on Linux and Windows.
